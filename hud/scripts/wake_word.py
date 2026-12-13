#!/usr/bin/env python3
"""
Wake word detection using openWakeWord.
Communicates with the Electron main process via stdin/stdout JSON.
Listens for "Jarvis" from the microphone and signals when detected.
"""

import json
import os
import sys
import threading
import time

import numpy as np
import sounddevice as sd
from openwakeword.model import Model

# ── Resolve model path ──────────────────────────────────────────────────
# When running as PyInstaller binary, the model is in _MEIPASS/wakeword_models/
# When running as script, it's next to this file
if getattr(sys, 'frozen', False):
    # PyInstaller bundle
    base = sys._MEIPASS
else:
    base = os.path.dirname(os.path.abspath(__file__))

MODEL_DIR = os.path.join(base, 'wakeword_models')
WAKE_MODEL_PATHS = [
    os.path.join(MODEL_DIR, 'hey_jarvis_v0.1.onnx'),
    os.path.join(MODEL_DIR, 'jarvis.onnx'),
]
# openwakeword>=0.6 no longer ships these feature models in the pip package.
MELSPEC_PATH = os.path.join(MODEL_DIR, 'melspectrogram.onnx')
EMBEDDING_PATH = os.path.join(MODEL_DIR, 'embedding_model.onnx')

# ── Audio settings ──────────────────────────────────────────────────────
SAMPLE_RATE = 16000
FRAME_SIZE = 1280  # 80ms at 16kHz

# ── State ───────────────────────────────────────────────────────────────
running = True
threshold = 0.5
mic_in_use = False
last_detect_time = 0.0
debounce_seconds = 1.5
# macOS feeds exact zeros, not an error, to a process without microphone permission.
SILENT_FRAMES_LIMIT = 50  # 4s

# Where the fix lives differs by system. The window recognises "returning silence" and shows
# the full steps for the computer it is on; this line is what a log or a report carries.
if sys.platform == "win32":
    SILENCE_HELP = ("Microphone is returning silence. In Windows Settings > Privacy & security > Microphone, "
                    "turn on Microphone access and \"Let desktop apps access your microphone\". "
                    "If both are on, pick another microphone in Jarvis under Settings > Jarvis > Microphone.")
elif sys.platform == "darwin":
    SILENCE_HELP = ("Microphone is returning silence. Allow microphone access for Jarvis "
                    "in System Settings > Privacy & Security > Microphone.")
else:
    SILENCE_HELP = ("Microphone is returning silence. Check that the input is not muted in your sound settings, "
                    "or pick another microphone in Jarvis under Settings > Jarvis > Microphone.")
# After the mic (re)opens, ignore detections for a moment. openWakeWord scores
# a ~1.5s window, so right after a pause the old "Hey Jarvis" (or Jarvis's own
# goodbye) can still be scored and fire again the instant the call ends.
WARMUP_SECONDS = 1.5
# A microphone that will not open is retried with a growing wait, never in a
# tight loop: one stuck computer once filed thousands of identical errors.
RETRY_FIRST_SECONDS = 0.5
RETRY_MAX_SECONDS = 30.0
# The same error is reported once, then at most this often while it lasts.
ERROR_REPEAT_SECONDS = 600.0
# The microphone chosen in Settings (its label), or None for the system default.
device_label = None
device_changed = False
_last_error = {"text": None, "at": 0.0}


def send(event: str, **kwargs):
    """Send a JSON message to stdout."""
    msg = {"event": event, **kwargs}
    print(json.dumps(msg), flush=True)


def report_error(message: str):
    """Send an error, but not the same one over and over."""
    now = time.time()
    # Numbers vary between otherwise identical failures (device ids, counts).
    key = "".join(ch for ch in message if not ch.isdigit())
    if key == _last_error["text"] and now - _last_error["at"] < ERROR_REPEAT_SECONDS:
        return
    _last_error["text"] = key
    _last_error["at"] = now
    send("error", message=message)


def clear_error():
    _last_error["text"] = None


def _norm(name: str) -> str:
    return "".join(ch for ch in name.lower() if ch.isalnum())


def find_device(label):
    """The input device that best matches a microphone label from Settings, or None for the default."""
    if not label:
        return None
    want = _norm(label)
    if not want:
        return None
    try:
        devices = sd.query_devices()
        default_api = sd.query_hostapis(sd.default.hostapi)["name"] if sd.default.hostapi >= 0 else None
    except Exception:
        return None
    best, best_score = None, 0
    for index, dev in enumerate(devices):
        if dev.get("max_input_channels", 0) < 1:
            continue
        have = _norm(dev.get("name", ""))
        if not have:
            continue
        # Some systems cut device names short, so a shared start counts as a match.
        if have == want:
            score = 100
        elif want.startswith(have) or have.startswith(want):
            score = 60 + min(len(have), len(want))
        elif have in want or want in have:
            score = 30 + min(len(have), len(want))
        else:
            continue
        try:
            if default_api and sd.query_hostapis(dev["hostapi"])["name"] == default_api:
                score += 5
        except Exception:
            pass
        if score > best_score:
            best, best_score = index, score
    return best


def stdin_listener():
    """Listen for commands on stdin from the parent process."""
    global running, threshold, mic_in_use, device_label, device_changed
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            continue

        command = cmd.get("command")
        if command == "stop":
            running = False
            break
        elif command == "set_threshold":
            threshold = max(0.0, min(1.0, float(cmd.get("value", 0.5))))
            send("status", threshold=threshold)
        elif command == "set_mic_in_use":
            new_val = bool(cmd.get("value", False))
            if new_val != mic_in_use:
                mic_in_use = new_val
                send("status", mic_in_use=mic_in_use)
        elif command == "set_device":
            label = cmd.get("label") or None
            if label != device_label:
                device_label = label
                device_changed = True


def main():
    global last_detect_time, device_changed

    # Start stdin listener thread
    listener_thread = threading.Thread(target=stdin_listener, daemon=True)
    listener_thread.start()

    # Load the model
    send("status", message=f"Loading models from {MODEL_DIR}")
    for path in (*WAKE_MODEL_PATHS, MELSPEC_PATH, EMBEDDING_PATH):
        if not os.path.exists(path):
            send("error", message=f"Model file not found: {path}")
            return

    try:
        model = Model(
            wakeword_models=WAKE_MODEL_PATHS,
            inference_framework="onnx",
            melspec_model_path=MELSPEC_PATH,
            embedding_model_path=EMBEDDING_PATH,
        )
    except Exception as e:
        send("error", message=f"Failed to load model: {e}")
        return

    def open_stream():
        def make(device):
            return sd.InputStream(
                samplerate=SAMPLE_RATE,
                channels=1,
                blocksize=FRAME_SIZE,
                dtype='int16',
                device=device,
            )

        chosen = find_device(device_label)
        try:
            audio_stream = make(chosen)
            audio_stream.start()
        except Exception:
            if chosen is None:
                raise
            # The chosen microphone is unplugged or busy: use the default one.
            audio_stream = make(None)
            audio_stream.start()
        send("status", message="Listening for 'Jarvis'...", listening=True, threshold=threshold)
        return audio_stream

    def close_stream(audio_stream):
        if audio_stream is None:
            return None
        try:
            audio_stream.stop()
            audio_stream.close()
        except Exception:
            pass  # a device that vanished cannot be closed cleanly
        # Drop the buffered audio and scores so nothing from before the pause
        # can trigger a detection once the mic comes back.
        model.reset()
        send("status", message="Wake word paused", listening=False)
        return None

    send("status", message="Model loaded, starting audio stream")

    # Start audio stream. A failure here is retried by the loop below, with a
    # growing wait, so a missing microphone does not end the process.
    stream = None
    stream_opened_at = 0.0
    retry_wait = RETRY_FIRST_SECONDS
    next_try = 0.0

    def failed(message):
        nonlocal retry_wait, next_try
        report_error(message)
        next_try = time.time() + retry_wait
        retry_wait = min(retry_wait * 2, RETRY_MAX_SECONDS)

    silent_frames = 0
    silence_reported = False

    # Main detection loop
    while running:
        if mic_in_use:
            stream = close_stream(stream)
            time.sleep(0.05)
            continue

        if device_changed:
            device_changed = False
            stream = close_stream(stream)
            retry_wait = RETRY_FIRST_SECONDS
            next_try = 0.0

        if stream is None:
            if time.time() < next_try:
                time.sleep(0.1)
                continue
            try:
                model.reset()
                stream = open_stream()
                stream_opened_at = time.time()
            except Exception as e:
                stream = None
                failed(f"Failed to start audio stream: {e}")
                continue

        try:
            frame, overflow = stream.read(FRAME_SIZE)
        except Exception as e:
            # The device went away (unplugged, sleep). Let go of it and reopen.
            stream = close_stream(stream)
            failed(f"Audio read error: {e}")
            continue

        if retry_wait != RETRY_FIRST_SECONDS:
            retry_wait = RETRY_FIRST_SECONDS
            clear_error()

        if not frame.any():
            silent_frames += 1
            if silent_frames >= SILENT_FRAMES_LIMIT and not silence_reported:
                silence_reported = True
                report_error(SILENCE_HELP)
        else:
            silent_frames = 0
            silence_reported = False

        # Predict
        try:
            prediction = model.predict(frame.flatten())
        except Exception as e:
            report_error(f"Prediction error: {e}")
            continue

        # Keys are the model file basenames without extension.
        if not prediction:
            continue
        name, score = max(prediction.items(), key=lambda kv: kv[1])
        if score > threshold:
            now = time.time()
            if now - stream_opened_at < WARMUP_SECONDS:
                continue
            if now - last_detect_time > debounce_seconds:
                last_detect_time = now
                send("detected", score=round(float(score), 4), model=name)
                # Clear the score window so one phrase yields one detection.
                model.reset()

    # Cleanup
    close_stream(stream)
    send("status", message="Stopped", listening=False)


if __name__ == "__main__":
    main()
