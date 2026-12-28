#!/usr/bin/env python3
"""
Jarvis's local voice: hearing and speaking, on this computer.

    microphone → voice detector → speech-to-text ─┐
                                                   ├─ the Jarvis window (which does the thinking)
    speakers  ←  Pocket TTS  ←  sentences to say ─┘

The Electron main process starts this and tells the window where to find it.
The window streams microphone audio in, gets back what the person said, sends
back the sentences of the reply, and receives audio as it is made. Deciding
what to say (the LLM and Jarvis's tools) stays in the window.

  * Voice detector: Silero VAD. Decides when the person starts and stops.
  * Speech-to-text: Whisper (faster-whisper), local.
  * Voice: Kyutai Pocket TTS with the public weights and a saved Jarvis voice
    file, so no gated download and no account is needed on a user's machine.
  * Talking while Jarvis is busy stops him: an "interrupt" event goes out and
    anything still being voiced is dropped.

Talks HTTP on 127.0.0.1 only, on a port it picks, and every request must carry
the per-launch secret from JARVIS_VOICE_SECRET.

Environment:
  JARVIS_VOICE_SECRET   required: the bearer secret the window presents
  JARVIS_VOICE_ASSETS   folder holding jarvis_voice.safetensors
  JARVIS_VOICE_MODELS   folder model downloads are kept in
  JARVIS_STT_MODEL      Whisper model (default base.en)
                        The app can switch between two while running: "accurate"
                        (base.en) and "fast" (tiny.en, quicker and less exact).
  JARVIS_VOICE_MOCK=1   fake models, for testing the plumbing
"""

from __future__ import annotations

import asyncio
import base64
import io
import contextlib
import json
import os
import re
import socket
import sys
import threading
import time
import wave
from collections import deque
from pathlib import Path

HERE = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
MOCK = os.environ.get("JARVIS_VOICE_MOCK") == "1"
SECRET = os.environ.get("JARVIS_VOICE_SECRET", "")
ASSETS = Path(os.environ.get("JARVIS_VOICE_ASSETS") or HERE / "voice")
MODELS = Path(os.environ.get("JARVIS_VOICE_MODELS") or Path.home() / ".jarvis" / "voice-models")
STT_MODEL = os.environ.get("JARVIS_STT_MODEL", "base.en")
TTS_ENGINE = os.environ.get("JARVIS_TTS_ENGINE", "kokoro").strip().lower()
STT_ENGINE = os.environ.get("JARVIS_STT_ENGINE", "parakeet").strip().lower()
PARAKEET_MODEL_ID = os.environ.get("JARVIS_PARAKEET_MODEL", "nemo-parakeet-tdt-0.6b-v2").strip()
DEFAULT_KOKORO_VOICE = os.environ.get("JARVIS_DEFAULT_VOICE", "af_heart").strip()
KOKORO_PERSONA_MAP = {
    "friday": "af_heart",
    "theia": "af_heart",
    "karen": "af_bella",
    "edith": "bf_emma",
    "jarvis": "bm_george",
}

# Model downloads go to Jarvis's own folder, never the user's general cache. Must be set
# before the libraries that read it are imported.
MODELS.mkdir(parents=True, exist_ok=True)
os.environ["HF_HOME"] = str(MODELS)

# Models shipped inside the installer (electron-scripts/fetch_voice_models.py). When
# they are all there, nothing is downloaded and Hugging Face is never contacted.
BUNDLED = ASSETS / "models"
KOKORO_DIR = Path(os.environ.get("JARVIS_KOKORO_DIR") or (MODELS / "kokoro"))
if not (KOKORO_DIR / "voices-v1.0.bin").is_file() and (BUNDLED / "kokoro" / "voices-v1.0.bin").is_file():
    KOKORO_DIR = BUNDLED / "kokoro"
KOKORO_MODEL_PATH = next(
    (p for p in [KOKORO_DIR / "kokoro-v1.0.onnx", KOKORO_DIR / "kokoro-v1.0.int8.onnx"] if p.is_file()),
    KOKORO_DIR / "kokoro-v1.0.onnx",
)
KOKORO_INT8_PATH = KOKORO_DIR / "kokoro-v1.0.int8.onnx"
KOKORO_VOICES_PATH = KOKORO_DIR / "voices-v1.0.bin"
BUNDLED_POCKET = BUNDLED / "pocket"
BUNDLED_WHISPER = BUNDLED / f"whisper-{STT_MODEL}"
HAVE_BUNDLED_POCKET = (BUNDLED_POCKET / "model.safetensors").is_file() and (BUNDLED_POCKET / "tokenizer.json").is_file()
HAVE_BUNDLED_WHISPER = (BUNDLED_WHISPER / "model.bin").is_file()
if HAVE_BUNDLED_POCKET and HAVE_BUNDLED_WHISPER:
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("MKL_NUM_THREADS", "4")
os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")
if sys.platform == "win32":
    # The Xet download backend can stall on Windows; plain HTTPS downloads are reliable.
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    # PyTorch (voice detector, Pocket) and CTranslate2 (Whisper) each bring an Intel
    # OpenMP runtime. Two in one process aborts or deadlocks on Windows unless allowed.
    os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
    # Expose pip-installed nvidia CUDA/cuDNN DLLs so ONNX Runtime CUDAExecutionProvider loads cleanly.
    with contextlib.suppress(Exception):
        for site_dir in sys.path:
            nv_root = Path(site_dir) / "nvidia"
            if nv_root.is_dir():
                bins = [str(b) for b in nv_root.glob("*/bin") if b.is_dir()]
                if bins:
                    os.environ["PATH"] = os.pathsep.join(bins) + os.pathsep + os.environ.get("PATH", "")
                    for b in bins:
                        os.add_dll_directory(b)
                break

import numpy as np  # noqa: E402
import uvicorn  # noqa: E402
from starlette.applications import Starlette  # noqa: E402
from starlette.middleware import Middleware  # noqa: E402
from starlette.middleware.cors import CORSMiddleware  # noqa: E402
from starlette.responses import JSONResponse, Response, StreamingResponse  # noqa: E402
from starlette.routing import Route  # noqa: E402

SAVED_VOICE = ASSETS / "jarvis_voice.safetensors"

MIC_RATE = 16000
FRAME = 512                       # samples per voice-detector frame (32 ms at 16 kHz)
FRAME_MS = FRAME * 1000 / MIC_RATE


def say(event: str, **fields) -> None:
    """One JSON line to the Electron main process."""
    print(json.dumps({"event": event, **fields}), flush=True)


_STARTED = time.monotonic()


def log(message: str) -> None:
    """A plain line for the Jarvis Trace (stderr is shown there as the engine's output)."""
    print(f"[{time.monotonic() - _STARTED:6.1f}s] {message}", file=sys.stderr, flush=True)


def _folder_mb(folder: Path) -> float:
    total = 0
    for root, _dirs, files in os.walk(folder):
        for name in files:
            with contextlib.suppress(OSError):
                total += os.path.getsize(os.path.join(root, name))
    return total / 1_048_576


@contextlib.contextmanager
def progress(part: "Part", doing: str, folder: Path | None = None, every: float = 5.0):
    """While a slow step runs, report every few seconds that it is still going (and, for a
    download, how much has arrived), so a stall is visible instead of silent."""
    done = threading.Event()
    started = time.monotonic()
    start_mb = _folder_mb(folder) if folder else 0.0

    def tick() -> None:
        while not done.wait(every):
            took = time.monotonic() - started
            if folder is not None:
                got = _folder_mb(folder) - start_mb
                detail = f"{doing} ({got:.0f} MB, {took:.0f}s)"
            else:
                detail = f"{doing} ({took:.0f}s)"
            part.detail = detail
            say("status", part=part.name, state=part.state, detail=detail)
            log(detail)

    log(f"{doing}…")
    threading.Thread(target=tick, daemon=True).start()
    try:
        yield
    finally:
        done.set()
        log(f"{doing}: done in {time.monotonic() - started:.1f}s")


# ─────────────────────────────── the voice ───────────────────────────────

def _mock_wave(seconds: float, sr: int = 24000) -> np.ndarray:
    t = np.arange(int(sr * seconds)) / sr
    envelope = 0.5 + 0.5 * np.sin(2 * np.pi * 3.1 * t)
    wave = np.sin(2 * np.pi * (140 + 40 * np.sin(2 * np.pi * 0.7 * t)) * t)
    return (0.25 * envelope * wave).astype(np.float32)


class Part:
    """One loadable piece of the pipeline, with a state the window can show."""

    name = "part"

    def __init__(self) -> None:
        self.state = "loading"      # loading | ready | error
        self.detail = "Waiting to load"

    def load(self) -> None:
        try:
            self._load()
            self.state = "ready"
            log(f"{self.name}: ready ({self.detail})")
        except Exception as err:  # noqa: BLE001
            self.state = "error"
            self.detail = f"{type(err).__name__}: {err}"
            import traceback
            log(f"{self.name}: FAILED\n{traceback.format_exc()}")
        say("status", part=self.name, state=self.state, detail=self.detail)

    def _load(self) -> None:
        raise NotImplementedError

    def status(self) -> dict:
        return {"state": self.state, "detail": self.detail}


class Voice(Part):
    """Pocket TTS: the public weights plus the saved Jarvis voice."""

    name = "voice"
    PIECE_SECONDS = 0.24   # audio is handed over in pieces of about this length

    # An optional guard, switched off. Pocket decides how fast to speak afresh for every
    # sentence. With CHECK_PACE_UP_TO_CHARS above 0, a sentence up to that length is made
    # in full before any of it plays and made again if it is far from this voice's usual
    # pace. Off, every sentence is streamed as made and an off-pace one is only logged.
    CHECK_PACE_UP_TO_CHARS = 0   # 0 = off: every sentence streams as it is made, as in the demo
    PACE_BAND = (0.62, 1.45)   # acceptable length, as a multiple of the expected length
    PACE_ATTEMPTS = 3
    PACE_PADDING = 0.25        # seconds of near-silence around every sentence, whatever its length
    CALIBRATION = "All systems are online and standing by, sir. Shall I run a full diagnostic?"

    def __init__(self) -> None:
        super().__init__()
        self.sr = 24000
        self.seconds_per_char = 0.062   # replaced by a measurement of this voice at load
        self._lock = threading.Lock()
        self.voice_name = "friday"
        self._wanted = "friday"
        self._states: dict = {}
        self._kokoro = None
        self._kokoro_voices: set[str] = set()
        self._kokoro_voice = DEFAULT_KOKORO_VOICE
        self._cue_cache: list[tuple[str, str, int]] = []
        self._cue_idx = 0

    BACKCHANNEL_CUES = (
        "Take your time.",
        "I'll let you finish your thoughts.",
        "Still with you.",
        "Go on when you're ready.",
    )

    def warm_cues(self) -> None:
        if MOCK or self._kokoro is None or self._cue_cache:
            return
        with self._lock:
            for phrase in self.BACKCHANNEL_CUES:
                try:
                    samples, sr = self._kokoro.create(phrase, voice=self._kokoro_voice, speed=1.0, lang="en-us")
                    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
                    self._cue_cache.append((phrase, pcm16_b64(arr), int(sr or self.sr)))
                except Exception as err:  # noqa: BLE001
                    log(f"voice: cue warm failed for {phrase!r}: {err}")

    def next_cue(self, requested: str | None = None) -> tuple[str, str, int] | None:
        if MOCK:
            phrase = requested or self.BACKCHANNEL_CUES[0]
            return phrase, pcm16_b64(_mock_wave(0.45)), 24000
        if not self._cue_cache:
            self.warm_cues()
        if not self._cue_cache:
            return None
        if requested:
            low = requested.strip().lower()
            for item in self._cue_cache:
                if item[0].lower() == low:
                    return item
        item = self._cue_cache[self._cue_idx % len(self._cue_cache)]
        self._cue_idx += 1
        return item

    def _resolve_kokoro_voice(self, name: str) -> str:
        key = re.sub(r"[^a-z0-9_-]", "", str(name).lower())[:32]
        if key in self._kokoro_voices:
            return key
        mapped = KOKORO_PERSONA_MAP.get(key)
        if mapped and (not self._kokoro_voices or mapped in self._kokoro_voices):
            return mapped
        if DEFAULT_KOKORO_VOICE and (not self._kokoro_voices or DEFAULT_KOKORO_VOICE in self._kokoro_voices):
            return DEFAULT_KOKORO_VOICE
        return "af_heart"

    def _load(self) -> None:
        if MOCK:
            time.sleep(0.3)
            self.detail = "Mock voice"
            return

        if TTS_ENGINE != "pocket" and KOKORO_MODEL_PATH.is_file() and KOKORO_VOICES_PATH.is_file():
            try:
                import onnxruntime as ort
                from kokoro_onnx import Kokoro
                self.detail = "Loading Kokoro-82M voice"
                say("status", part=self.name, state=self.state, detail=self.detail)
                with progress(self, "Loading Kokoro-82M voice"):
                    with contextlib.suppress(Exception):
                        if hasattr(ort, "preload_dlls"):
                            ort.preload_dlls(directory="")
                    avail = ort.get_available_providers()
                    use_cuda = (
                        "CUDAExecutionProvider" in avail
                        and os.environ.get("JARVIS_VOICE_FORCE_CPU") != "1"
                    )
                    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if use_cuda else ["CPUExecutionProvider"]
                    model_path = (
                        KOKORO_MODEL_PATH
                        if use_cuda or not KOKORO_INT8_PATH.is_file()
                        else KOKORO_INT8_PATH
                    )
                    so = ort.SessionOptions()
                    so.intra_op_num_threads = min(6, max(2, (os.cpu_count() or 8) // 2))
                    so.inter_op_num_threads = 1
                    with contextlib.suppress(Exception):
                        so.add_session_config_entry("session.intra_op.allow_spinning", "0")
                    sess = ort.InferenceSession(str(model_path), sess_options=so, providers=providers)
                    active_prov = sess.get_providers()[0] if sess.get_providers() else "CPUExecutionProvider"
                    self._kokoro = Kokoro.from_session(sess, str(KOKORO_VOICES_PATH))
                    self._kokoro_voices = set(self._kokoro.get_voices())
                    self._kokoro_voice = self._resolve_kokoro_voice(self._wanted)
                    self.sr = 24000
                    self._kokoro.create("Ready.", voice=self._kokoro_voice, speed=1.0, lang="en-us")
                self.voice_name = self._wanted
                self.seconds_per_char = 0.058
                self.detail = f"Kokoro-82M ({self._kokoro_voice} · {active_prov.replace('ExecutionProvider', '')})"
                self.warm_cues()
                log(f"voice: Kokoro-82M ready with {self._kokoro_voice} on {active_prov} ({len(self._kokoro_voices)} voices, {len(self._cue_cache)} cues)")
                return
            except Exception as err:  # noqa: BLE001
                self._kokoro = None
                log(f"voice: Kokoro-82M load failed ({err}); falling back to Pocket TTS")

        if not SAVED_VOICE.exists():
            raise RuntimeError(f"The Jarvis voice file is missing: {SAVED_VOICE}")

        from pocket_tts import TTSModel
        from pocket_tts.models import tts_model as pocket_module

        # Pocket's stock config names the gated voice-cloning weights first. Jarvis ships a
        # voice that was prepared ahead of time, so it only ever needs the public ones:
        # the copies inside the installer when present, otherwise a download.
        self.detail = "Loading the voice model" if HAVE_BUNDLED_POCKET else "Getting the voice model (about 220 MB the first time)"
        say("status", part=self.name, state=self.state, detail=self.detail)
        source = (Path(pocket_module.CONFIGS_DIR) / "english.yaml").read_text(encoding="utf-8")
        public = re.search(r"^weights_path_without_voice_cloning:\s*(\S+)\s*$", source, re.M)
        if not public:
            raise RuntimeError("This Pocket TTS version does not name separate public weights.")
        weights = public.group(1)
        if HAVE_BUNDLED_POCKET:
            def local(path: Path) -> str:
                return "'" + path.resolve().as_posix().replace("'", "''") + "'"
            weights = local(BUNDLED_POCKET / "model.safetensors")
            source = re.sub(r"^(\s*tokenizer_path:\s*).*$", lambda m: m.group(1) + local(BUNDLED_POCKET / "tokenizer.json"),
                            source, count=1, flags=re.M)
            log(f"Using the voice model shipped with Jarvis: {BUNDLED_POCKET}")
        config = re.sub(r"^weights_path_without_voice_cloning:.*\n", "", source, flags=re.M)
        config = re.sub(r"^weights_path:.*$", lambda _m: f"weights_path: {weights}", config, count=1, flags=re.M)
        config_path = MODELS / "pocket_public_weights.yaml"
        config_path.write_text(config, encoding="utf-8")

        with progress(self, "Loading the voice model" if HAVE_BUNDLED_POCKET else "Getting the voice model", None if HAVE_BUNDLED_POCKET else MODELS):
            self._model = TTSModel.load_model(config=config_path)
        with progress(self, "Preparing the Jarvis voice"):
            self._state = self._model.get_state_for_audio_prompt(SAVED_VOICE)
            self._states["jarvis"] = self._state
            self.sr = int(self._model.sample_rate)
            for _ in self._generate("Ready.", threading.Event()):   # warm up
                pass
        # How fast does this voice normally talk? Two sentences of ordinary length, measured.
        rates = []
        for _ in range(2):
            samples = sum(len(wav) for wav, _sr, _s in self._generate(self.CALIBRATION, threading.Event()))
            rates.append((samples / self.sr - self.PACE_PADDING) / len(self.CALIBRATION))
        self.seconds_per_char = min(0.09, max(0.045, sum(rates) / len(rates)))
        say("status", part=self.name, state=self.state, detail=f"pace {self.seconds_per_char * 1000:.0f} ms per character")
        self.detail = "Pocket TTS"
        if self._wanted != "jarvis":   # asked for while the model was still loading
            self.use(self._wanted)

    def use(self, name: str) -> str:
        """Switches to another prepared voice. Returns the voice now in use."""
        name = re.sub(r"[^a-z0-9_-]", "", str(name).lower())[:32] or "friday"
        self._wanted = name
        if self._kokoro is not None:
            resolved = self._resolve_kokoro_voice(name)
            self._kokoro_voice = resolved
            self.voice_name = name
            self.detail = f"Kokoro-82M ({resolved})"
            log(f"Speaking with Kokoro-82M voice {resolved} (persona={name}).")
            say("status", part=self.name, state=self.state, detail=self.detail)
            return self.voice_name
        if MOCK or getattr(self, "_model", None) is None:
            return self.voice_name   # applied when loading finishes
        path = ASSETS / f"{name}_voice.safetensors"
        if name != "jarvis" and not path.is_file():
            log(f"No {name} voice in {ASSETS}; speaking with the Jarvis voice.")
            name = "jarvis"
        if name != self.voice_name:
            try:
                if name not in self._states:
                    self._states[name] = self._model.get_state_for_audio_prompt(path)
                self._state = self._states[name]
                self.voice_name = name
                log(f"Speaking with the {name} voice.")
            except Exception as error:   # a damaged file must not take the voice down
                log(f"The {name} voice could not be loaded ({error}); keeping the {self.voice_name} voice.")
        return self.voice_name

    def _stream(self, text: str, cancel: threading.Event):
        if MOCK or len(text) > self.CHECK_PACE_UP_TO_CHARS:
            total = 0
            for wav, sr, seconds in self._generate(text, cancel):
                total += len(wav)
                yield wav, sr, seconds
            if not MOCK and not cancel.is_set():
                self._note_pace(text, total / self.sr, streamed=True)
            return

        # Short sentence: make it, check its pace, and only then let it be heard.
        expected = max(0.45, len(text) * self.seconds_per_char)
        best: tuple[float, np.ndarray, float] | None = None
        for attempt in range(self.PACE_ATTEMPTS):
            started = time.perf_counter()
            pieces = [wav for wav, _sr, _s in self._generate(text, cancel)]
            if cancel.is_set() or not pieces:
                return
            audio = np.concatenate(pieces)
            ratio = max(0.05, len(audio) / self.sr - self.PACE_PADDING) / expected
            off = abs(np.log(ratio))
            if best is None or off < best[0]:
                best = (off, audio, time.perf_counter() - started)
            if self.PACE_BAND[0] <= ratio <= self.PACE_BAND[1]:
                break
            say("pace", text=text[:60], ratio=round(ratio, 2), attempt=attempt + 1, action="made again")
        _off, audio, seconds = best
        step = int(self.sr * self.PIECE_SECONDS)
        share = seconds * step / max(1, len(audio))
        for at in range(0, len(audio), step):
            if cancel.is_set():
                return
            yield audio[at:at + step], self.sr, share

    def _note_pace(self, text: str, seconds: float, *, streamed: bool) -> None:
        """Records a long sentence that came out far from this voice's usual pace."""
        ratio = max(0.05, seconds - self.PACE_PADDING) / max(0.45, len(text) * self.seconds_per_char)
        if not self.PACE_BAND[0] <= ratio <= self.PACE_BAND[1]:
            say("pace", text=text[:60], ratio=round(ratio, 2), action="played as made" if streamed else "kept")

    def _generate(self, text: str, cancel: threading.Event):
        """The model itself: yields audio in pieces as it is made."""
        if MOCK:
            seconds = max(0.6, len(text) * 0.065)
            for _ in range(max(1, round(seconds / self.PIECE_SECONDS))):
                if cancel.is_set():
                    return
                time.sleep(self.PIECE_SECONDS / 5)
                yield _mock_wave(self.PIECE_SECONDS), 24000, self.PIECE_SECONDS / 5
            return
        if self._kokoro is not None:
            for clause in _speak_clauses(text):
                if cancel.is_set():
                    return
                mark = time.perf_counter()
                samples, sr = self._kokoro.create(clause, voice=self._kokoro_voice, speed=1.0, lang="en-us")
                arr = np.asarray(samples, dtype=np.float32).reshape(-1)
                sr = int(sr or self.sr)
                elapsed = time.perf_counter() - mark
                step = max(1, int(sr * self.PIECE_SECONDS))
                for at in range(0, len(arr), step):
                    if cancel.is_set():
                        return
                    chunk = arr[at:at + step]
                    share = elapsed * len(chunk) / max(1, len(arr))
                    yield chunk, sr, share
            return
        want = int(self.sr * self.PIECE_SECONDS)
        held: list[np.ndarray] = []
        held_samples = 0
        mark = time.perf_counter()
        for chunk in self._model.generate_audio_stream(self._state, text, stop=cancel):
            piece = chunk.detach().cpu().numpy().astype(np.float32).reshape(-1)
            held.append(piece)
            held_samples += len(piece)
            if held_samples >= want:
                now = time.perf_counter()
                yield np.concatenate(held), self.sr, now - mark
                held, held_samples, mark = [], 0, now
        if held:
            yield np.concatenate(held), self.sr, time.perf_counter() - mark

    def stream(self, text: str, cancel: threading.Event):
        """Yields (float32 mono samples, sample rate, seconds of compute) as audio becomes available."""
        with self._lock:
            yield from self._stream(text, cancel)


# ───────────────────────────── hearing: STT and VAD ─────────────────────────────

class Ears(Part):
    """Whisper, running locally, turns one utterance into text."""

    name = "ears"

    # What the app's Hearing setting asks for, and the Whisper model each one means.
    # "fast" is a smaller model: quicker on a slow processor, and it mishears more.
    CHOICES = {"accurate": "base.en", "fast": "tiny.en"}

    def __init__(self) -> None:
        super().__init__()
        self._model = None
        self._models: dict = {}        # Whisper model name -> loaded model; one stays loaded once used
        self._parakeet = None
        self._backend = "whisper"
        self._using = STT_MODEL
        self._switching = threading.Lock()

    def _open(self, model_name: str, announce: bool):
        """Loads one Whisper model: from the installer if it shipped, else downloaded once."""
        from faster_whisper import WhisperModel
        from faster_whisper.utils import download_model

        bundled = BUNDLED / f"whisper-{model_name}"
        if (bundled / "model.bin").is_file():
            model_dir = str(bundled)
            log(f"Using the speech recognition model shipped with Jarvis: {model_dir}")
        elif announce:
            with progress(self, f"Downloading speech recognition (Whisper {model_name})", MODELS):
                model_dir = download_model(model_name)
        else:
            model_dir = download_model(model_name)
        log(f"Whisper files: {model_dir}")
        threads = max(1, min(8, (os.cpu_count() or 4) // 2))
        if announce:
            with progress(self, "Loading speech recognition into memory"):
                return WhisperModel(model_dir, device="cpu", compute_type="int8", cpu_threads=threads)
        return WhisperModel(model_dir, device="cpu", compute_type="int8", cpu_threads=threads)

    def _load(self) -> None:
        if MOCK:
            self.detail = "Mock speech-to-text"
            return
        if STT_ENGINE != "whisper":
            try:
                import onnxruntime as ort
                import onnx_asr
                so = ort.SessionOptions()
                so.intra_op_num_threads = min(6, max(2, (os.cpu_count() or 8) // 2))
                so.inter_op_num_threads = 1
                with contextlib.suppress(Exception):
                    so.add_session_config_entry("session.intra_op.allow_spinning", "0")
                with progress(self, "Loading speech recognition (Parakeet-TDT 0.6B v2)", MODELS):
                    self._parakeet = onnx_asr.load_model(
                        PARAKEET_MODEL_ID,
                        quantization="int8",
                        providers=["CPUExecutionProvider"],
                        sess_options=so,
                    )
                with progress(self, "Testing speech recognition"):
                    self._parakeet.recognize(np.zeros(MIC_RATE // 2, dtype=np.float32), sample_rate=MIC_RATE)
                self._backend = "parakeet"
                self.detail = "Speech recognition · Parakeet-TDT 0.6B v2"
                log("ears: Parakeet-TDT 0.6B v2 ready")
                return
            except Exception as err:  # noqa: BLE001
                self._parakeet = None
                log(f"ears: Parakeet-TDT load failed ({err}); falling back to Whisper {STT_MODEL}")
        # Three separate steps, each reported, so the trace shows which one is slow.
        self._backend = "whisper"
        self._model = self._models[STT_MODEL] = self._open(STT_MODEL, announce=True)
        with progress(self, "Testing speech recognition"):
            self.transcribe(np.zeros(MIC_RATE // 2, dtype=np.int16))   # warm up
        self.detail = f"Whisper {STT_MODEL}"

    def choice(self) -> str:
        """Which of the app's two choices is in use now."""
        return "fast" if self._using == self.CHOICES["fast"] else "accurate"

    def use(self, choice: str) -> str:
        """
        Switches between the accurate and the fast recogniser. When Parakeet-TDT
        is active it handles both presets at higher accuracy and speed.
        """
        wanted = self.CHOICES.get(choice)
        if MOCK or wanted is None or self.state != "ready":
            return self.choice()
        if self._backend == "parakeet" and self._parakeet is not None:
            self._using = wanted
            return self.choice()
        with self._switching:
            if wanted == self._using:
                return self.choice()
            try:
                model = self._models.get(wanted)
                if model is None:
                    model = self._open(wanted, announce=False)
                    list(model.transcribe(np.zeros(MIC_RATE // 2, dtype=np.float32), language="en", beam_size=1)[0])   # warm up
                    self._models[wanted] = model
                self._model, self._using = model, wanted
                self.detail = f"Whisper {wanted}"
                log(f"ears: now using Whisper {wanted}")
                say("status", part=self.name, state=self.state, detail=self.detail)
            except Exception as err:  # noqa: BLE001
                log(f"ears: could not switch to Whisper {wanted}: {type(err).__name__}: {err}")
        return self.choice()

    def transcribe(self, pcm: np.ndarray) -> tuple[str, float]:
        started = time.perf_counter()
        if MOCK:
            time.sleep(0.15)
            return "This is what the mock heard.", time.perf_counter() - started
        audio = pcm.astype(np.float32) / 32768.0
        if self._backend == "parakeet" and self._parakeet is not None:
            text = str(self._parakeet.recognize(audio, sample_rate=MIC_RATE) or "")
            return re.sub(r"\s+", " ", text).strip(), time.perf_counter() - started
        model = self._model   # one model for the whole utterance, even if the choice changes meanwhile
        segments, _ = model.transcribe(
            audio,
            language="en",
            beam_size=1,
            condition_on_previous_text=False,
            without_timestamps=True,
            initial_prompt="Jarvis.",
        )
        # Whisper invents polite phrases for noise; its own "no speech" score catches most of them.
        text = " ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.6)
        return re.sub(r"\s+", " ", text).strip(), time.perf_counter() - started


class Detector:
    """Says how likely one 32 ms frame of microphone audio is to be speech."""

    def __init__(self) -> None:
        self.kind = "loudness"
        self._model = None

    def load(self) -> None:
        if MOCK:
            return
        try:
            import torch
            from silero_vad import load_silero_vad

            self._torch = torch
            try:
                self._model = load_silero_vad(onnx=True)
            except Exception:
                self._model = load_silero_vad()
            self.prob(np.zeros(FRAME, dtype=np.int16))
            self.kind = "Silero VAD"
        except Exception as err:  # noqa: BLE001 - fall back to a plain loudness gate
            self._model = None
            say("status", part="detector", state="ready", detail=f"Silero VAD unavailable ({err}); using loudness")

    def prob(self, frame: np.ndarray) -> float:
        samples = frame.astype(np.float32) / 32768.0
        if self._model is None:
            return 1.0 if float(np.sqrt(np.mean(samples * samples))) > 0.02 else 0.0
        with self._torch.no_grad():
            return float(self._model(self._torch.from_numpy(samples), MIC_RATE).item())

    def reset(self) -> None:
        if self._model is not None:
            self._model.reset_states()


VOICE = Voice()
EARS = Ears()
DETECTOR = Detector()


def load_everything() -> None:
    log(f"Voice engine starting on {sys.platform}, Python {sys.version.split()[0]}; models in {MODELS}")
    if not MOCK:
        # Load CTranslate2 (Whisper) before PyTorch so its OpenMP runtime is the first one in.
        with contextlib.suppress(Exception):
            import faster_whisper  # noqa: F401
    with progress(EARS, "Loading the voice detector"):
        DETECTOR.load()
    VOICE.load()
    EARS.load()
    if HUB.loop is not None:
        HUB.emit_from_thread({"type": "status", **overall_status()})


def overall_status() -> dict:
    return {
        "ready": VOICE.state == "ready" and EARS.state == "ready",
        "failed": VOICE.state == "error" or EARS.state == "error",
        "voice": VOICE.status(),
        "ears": EARS.status(),
        "detector": DETECTOR.kind,
    }


def pcm16_b64(wav: np.ndarray) -> str:
    clipped = np.clip(wav, -1.0, 1.0)
    return base64.b64encode((clipped * 32767.0).astype("<i2").tobytes()).decode("ascii")


# ─────────────────────────────── the session ───────────────────────────────

class Hub:
    """
    Listens for the person and speaks for Jarvis. One window at a time.

    Hearing: microphone frames arrive continuously; the detector marks where the
    person starts and stops; each finished utterance is transcribed and sent on.
    Speaking: sentences arrive in order and are voiced one after another.
    If the person starts talking while Jarvis is busy, speaking stops at once.
    """

    # Thresholds while Jarvis is quiet / while he is thinking or talking. Interrupting takes a
    # clearer, longer sound, so that a cough or his own voice in the room does not cut him off.
    START_QUIET = (0.5, 3)      # (probability, consecutive frames): about 0.1 s
    START_BUSY = (0.86, 15)     # about 0.48 s sustained speech to interrupt playback
    KEEP_GOING = 0.35           # below this, a frame inside an utterance counts as silence
    MIN_SPEECH_MS = 250
    MAX_UTTERANCE_MS = 30_000
    # Joining a sentence to the half before it (see _frame) is only for someone who paused
    # for breath. A room that never goes quiet must not put off being heard for ever.
    JOIN_WITHIN_MS = 1_500      # the next words must start this soon after the last ones ended
    JOIN_AT_MOST = 3            # halves joined in a row before one is let through
    JOIN_UP_TO_MS = 20_000      # audio held back, in total
    STUCK_AFTER_S = 45

    def __init__(self) -> None:
        self.loop: asyncio.AbstractEventLoop | None = None
        self.listeners: set[asyncio.Queue] = set()
        self.settings = {"pause_ms": 850, "interruptions": True, "muted": False, "hearing": "accurate"}
        self.busy = False                    # the window says Jarvis is thinking or audio is playing
        # speaking
        self._cancel = threading.Event()     # replaced every time speech is stopped
        self._to_say: asyncio.Queue | None = None
        self._speaking = False
        # hearing
        self._rest = np.zeros(0, dtype=np.int16)
        self._lead: deque[np.ndarray] = deque(maxlen=12)   # audio just before speech was noticed
        self._frames: list[np.ndarray] = []
        self._in_speech = False
        self._voiced = 0
        self._quiet = 0
        self._speech_frames = 0
        self._utterance = 0
        self._transcribing: tuple[int, np.ndarray] | None = None
        self._carried: np.ndarray | None = None
        self._joined = 0                     # halves joined in a row
        self._since_end_ms = 0.0             # listening time since the last utterance ended
        self._dropped: set[int] = set()      # utterances that became part of a longer one
        self._one_at_a_time: asyncio.Lock | None = None

    # -- events to the window --

    def emit(self, event: dict) -> None:
        for queue in list(self.listeners):
            queue.put_nowait(event)

    def emit_from_thread(self, event: dict) -> None:
        self.loop.call_soon_threadsafe(self.emit, event)

    # -- speaking --

    def speak(self, reply: int, index: int, text: str) -> None:
        self._to_say.put_nowait((self._cancel, reply, index, text))

    def stop_speaking(self) -> None:
        self._cancel.set()
        self._cancel = threading.Event()

    async def speaker(self) -> None:
        """Voices queued sentences one at a time, for as long as the helper runs."""
        while True:
            cancel, reply, index, text = await self._to_say.get()
            if cancel.is_set():
                continue
            self._speaking = True
            try:
                await asyncio.to_thread(self._voice_one, cancel, reply, index, text)
            except Exception as err:  # noqa: BLE001
                self.emit({"type": "error", "message": f"Voice: {type(err).__name__}: {err}"})
            finally:
                self._speaking = not self._to_say.empty()

    def _voice_one(self, cancel: threading.Event, reply: int, index: int, text: str) -> None:
        part = 0
        for wav, sr, seconds in VOICE.stream(text, cancel):
            if cancel.is_set():
                return
            self.emit_from_thread({
                "type": "audio", "reply": reply, "i": index, "part": part, "sr": sr,
                "gen_ms": round(seconds * 1000), "audio_ms": round(len(wav) / sr * 1000),
                "pcm": pcm16_b64(wav),
            })
            part += 1
        if not cancel.is_set():
            self.emit_from_thread({"type": "sentence_done", "reply": reply, "i": index})

    # -- hearing --

    def reset_hearing(self) -> None:
        self._rest = np.zeros(0, dtype=np.int16)
        self._lead.clear()
        self._frames = []
        self._in_speech = False
        self._voiced = self._quiet = self._speech_frames = 0
        self._carried = None
        self._joined = 0
        DETECTOR.reset()

    def hear(self, pcm: np.ndarray) -> None:
        if self.settings["muted"]:
            return
        data = np.concatenate([self._rest, pcm]) if len(self._rest) else pcm
        whole = len(data) // FRAME
        for i in range(whole):
            self._frame(data[i * FRAME:(i + 1) * FRAME])
        self._rest = data[whole * FRAME:]

    def _frame(self, frame: np.ndarray) -> None:
        p = DETECTOR.prob(frame)
        if not self._in_speech:
            self._lead.append(frame)
            self._since_end_ms += FRAME_MS
            busy = self.busy or self._speaking
            if busy and not self.settings["interruptions"]:
                self._voiced = 0
                return
            threshold, needed = self.START_BUSY if busy else self.START_QUIET
            self._voiced = self._voiced + 1 if p >= threshold else 0
            if self._voiced < needed:
                return
            self._in_speech = True
            self._frames = list(self._lead)
            self._speech_frames = self._voiced
            self._voiced = self._quiet = 0
            if self._transcribing is not None:
                number, held = self._transcribing
                breath = (
                    self._since_end_ms <= self.JOIN_WITHIN_MS
                    and self._joined < self.JOIN_AT_MOST
                    and len(held) * 1000 / MIC_RATE <= self.JOIN_UP_TO_MS
                )
                if breath:
                    # The person paused mid-sentence and carried on before the first half had
                    # even been transcribed. Keep that half and hear the whole sentence as one.
                    self._carried = held
                    self._joined += 1
                    self._dropped.add(number)
                    self._transcribing = None
                    self.emit({"type": "speech_joined"})
                # Otherwise that half is on its way to being heard by itself. Before this limit,
                # a television, music or a second voice restarted this on every pause, and
                # nothing said in that room was ever heard.
            if busy:
                self.stop_speaking()
                self.emit({"type": "interrupt"})
            self.emit({"type": "speech_start"})
            return

        self._frames.append(frame)
        if p >= self.KEEP_GOING:
            self._quiet = 0
            self._speech_frames += 1
        else:
            self._quiet += 1
        pause_frames = max(4, round(self.settings["pause_ms"] / FRAME_MS))
        too_long = len(self._frames) * FRAME_MS >= self.MAX_UTTERANCE_MS
        if self._quiet < pause_frames and not too_long:
            return

        # The person has stopped. Keep a little of the trailing silence; drop the rest.
        keep = len(self._frames) - max(0, self._quiet - 6)
        audio = np.concatenate(self._frames[:keep])
        waited_ms = round(self._quiet * FRAME_MS)
        spoke_ms = self._speech_frames * FRAME_MS
        self._in_speech = False
        self._frames = []
        self._lead.clear()
        self._quiet = self._speech_frames = 0
        self._since_end_ms = 0.0
        DETECTOR.reset()
        if spoke_ms < self.MIN_SPEECH_MS and self._carried is None:
            self.emit({"type": "speech_ignored"})
            return
        if self._carried is not None:
            # Even if this part was only a cough, the half it was joined to still has to be heard.
            audio = np.concatenate([self._carried, audio])
            self._carried = None
        self._utterance += 1
        self._transcribing = (self._utterance, audio)
        (self.loop or asyncio.get_running_loop()).create_task(self._transcribe(self._utterance, audio, waited_ms))

    async def _transcribe(self, number: int, audio: np.ndarray, waited_ms: int) -> None:
        if self._one_at_a_time is None:
            self._one_at_a_time = asyncio.Lock()
        queued = time.perf_counter()
        # One at a time and in order: two at once only make both slower on a small processor.
        async with self._one_at_a_time:
            if number in self._dropped:
                self._dropped.discard(number)
                return      # joined to what came next before its turn; not worth the processor
            # Whisper is many times faster than speech even on a slow processor. One that has
            # not answered by now is stuck; say so and let the next utterance have its turn.
            limit = max(self.STUCK_AFTER_S, len(audio) / MIC_RATE * 3)
            try:
                text, seconds = await asyncio.wait_for(asyncio.to_thread(EARS.transcribe, audio), limit)
            except asyncio.TimeoutError:
                self.emit({"type": "error", "message": f"Hearing: no answer after {round(limit)} s"})
                text, seconds = "", limit
            except Exception as err:  # noqa: BLE001
                self.emit({"type": "error", "message": f"Hearing: {type(err).__name__}: {err}"})
                text, seconds = "", 0.0
        if number in self._dropped:
            self._dropped.discard(number)
            return      # the person carried on talking; this half is now part of a longer sentence
        if self._transcribing is not None and self._transcribing[0] == number:
            self._transcribing = None
            self._joined = 0
        if not text:
            self.emit({"type": "nothing_heard"})
            return
        floats = audio.astype(np.float32) / 32768.0
        rms = float(np.sqrt(np.mean(floats * floats))) if len(floats) else 0.0
        rms_db = round(float(20.0 * np.log10(max(rms, 1e-6))), 1)
        peak = round(float(np.max(np.abs(floats))) if len(floats) else 0.0, 3)
        speech_ms = round(len(audio) * 1000 / MIC_RATE)
        self.emit({
            "type": "heard", "id": number, "text": text,
            "stt_ms": round(seconds * 1000), "waited_ms": waited_ms,
            "queued_ms": round((time.perf_counter() - queued - seconds) * 1000),
            "rms_db": rms_db, "peak": peak, "speech_ms": speech_ms,
        })


HUB = Hub()


# ──────────────────────────────── routes ────────────────────────────────

def allowed(request) -> bool:
    presented = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    return bool(SECRET) and presented == SECRET


DENIED = JSONResponse({"error": "This helper is not for you."}, status_code=401)


async def status(request):
    if not allowed(request):
        return DENIED
    return JSONResponse({**overall_status(), "settings": HUB.settings})


async def events(request):
    """One long response: every event, one JSON object per line."""
    if not allowed(request):
        return DENIED
    queue: asyncio.Queue = asyncio.Queue()
    # A new window replaces the old one: two listeners would both act on what was heard.
    HUB.listeners.clear()
    HUB.listeners.add(queue)

    async def stream():
        try:
            yield json.dumps({"type": "status", **overall_status()}) + "\n"
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=10)
                except asyncio.TimeoutError:
                    event = {"type": "ping"}
                yield json.dumps(event) + "\n"
        finally:
            HUB.listeners.discard(queue)

    return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


async def mic(request):
    """Raw 16 kHz, 16-bit, mono microphone audio, a fraction of a second at a time."""
    if not allowed(request):
        return DENIED
    HUB.busy = request.headers.get("x-busy") == "1"
    body = await request.body()
    if EARS.state == "ready" and len(body) >= 2:
        HUB.hear(np.frombuffer(body[: len(body) // 2 * 2], dtype="<i2"))
    return Response(status_code=204)


async def speak(request):
    if not allowed(request):
        return DENIED
    body = await request.json()
    text = str(body.get("text") or "").strip()
    if VOICE.state != "ready":
        return JSONResponse({"error": f"The voice is not ready: {VOICE.detail}"}, status_code=503)
    if text:
        HUB.speak(int(body.get("reply") or 0), int(body.get("i") or 0), text)
    return JSONResponse({"ok": True})


SYNTH_MAX_CHARS = 5000


def _speak_clauses(text: str) -> list[str]:
    """Splits a long sentence into natural spoken clauses so first-chunk latency stays low."""
    clean = text.strip()
    if len(clean) <= 85:
        return [clean] if clean else []
    clauses: list[str] = []
    buf = ""
    for part in re.split(r"(?<=[,;:—–])\s+", clean):
        candidate = f"{buf} {part}".strip() if buf else part.strip()
        if len(candidate) >= 38:
            while len(candidate) > 125:
                cut = candidate.rfind(" ", 0, 115)
                cut = cut if cut > 35 else 115
                clauses.append(candidate[:cut].strip())
                candidate = candidate[cut:].strip()
            if candidate:
                clauses.append(candidate)
            buf = ""
        else:
            buf = candidate
    if buf:
        if clauses and len(buf) < 20:
            clauses[-1] = f"{clauses[-1]} {buf}".strip()
        else:
            clauses.append(buf)
    return clauses


def _sentences(text: str) -> list[str]:
    """Splits a script into pieces the voice handles well: whole sentences, none too long."""
    pieces: list[str] = []
    for part in re.split(r"(?<=[.!?…])\s+|\n+", text):
        part = part.strip()
        while len(part) > 300:
            cut = part.rfind(",", 0, 300)
            cut = cut if cut > 80 else part.rfind(" ", 0, 300)
            cut = cut if cut > 0 else 300
            pieces.append(part[:cut + 1].strip())
            part = part[cut + 1:].strip()
        if part:
            pieces.append(part)
    return pieces


def _synth_wav(text: str) -> bytes:
    """A whole script spoken in the Jarvis voice, as one WAV file."""
    cancel = threading.Event()
    audio: list[np.ndarray] = []
    for sentence in _sentences(text):
        for wav, _sr, _seconds in VOICE.stream(sentence, cancel):
            audio.append(wav)
    samples = np.concatenate(audio) if audio else np.zeros(1, dtype=np.float32)
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
    out = io.BytesIO()
    with wave.open(out, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(VOICE.sr)
        f.writeframes(pcm)
    return out.getvalue()


async def synth(request):
    """Text in, a WAV file out. For scripted lines and the Audio Lab: nothing is queued
    behind the conversation, and nothing leaves this computer."""
    if not allowed(request):
        return DENIED
    body = await request.json()
    text = str(body.get("text") or "").strip()
    if not text:
        return JSONResponse({"error": "There is nothing to say."}, status_code=400)
    if len(text) > SYNTH_MAX_CHARS:
        return JSONResponse({"error": f"Keep it under {SYNTH_MAX_CHARS} characters."}, status_code=400)
    if VOICE.state != "ready":
        return JSONResponse({"error": f"The voice is not ready: {VOICE.detail}", "loading": VOICE.state == "loading"}, status_code=503)
    try:
        data = await asyncio.to_thread(_synth_wav, text)
    except Exception as err:  # noqa: BLE001
        return JSONResponse({"error": f"Voice: {type(err).__name__}: {err}"}, status_code=500)
    return Response(data, media_type="audio/wav", headers={"Cache-Control": "no-store"})


async def transcribe_once(request):
    """Raw 16 kHz, 16-bit, mono PCM bytes in -> transcribed text out, without queuing on HUB."""
    if not allowed(request):
        return DENIED
    if EARS.state != "ready":
        return JSONResponse({"error": f"Hearing is not ready: {EARS.detail}", "loading": EARS.state == "loading"}, status_code=503)
    body = await request.body()
    if len(body) < 640:
        return JSONResponse({"ok": True, "text": "", "stt_ms": 0})
    pcm = np.frombuffer(body[: len(body) // 2 * 2], dtype="<i2")
    if HUB._one_at_a_time is None:
        HUB._one_at_a_time = asyncio.Lock()
    try:
        async with HUB._one_at_a_time:
            text, seconds = await asyncio.to_thread(EARS.transcribe, pcm)
    except Exception as err:  # noqa: BLE001
        return JSONResponse({"error": f"Hearing: {type(err).__name__}: {err}"}, status_code=500)
    return JSONResponse({"ok": True, "text": text, "stt_ms": round(seconds * 1000)}, headers={"Cache-Control": "no-store"})


async def stop(request):
    if not allowed(request):
        return DENIED
    HUB.stop_speaking()
    return JSONResponse({"ok": True})


async def play_cue(request):
    """Plays a pre-cached local backchannel clip without touching LLM replies or history."""
    if not allowed(request):
        return DENIED
    body = await request.json().catch(lambda: {}) if False else {}
    with contextlib.suppress(Exception):
        body = await request.json()
    requested = str(body.get("cue") or "").strip() if isinstance(body, dict) else ""
    if VOICE.state != "ready":
        return JSONResponse({"ok": False, "reason": "voice not ready"}, status_code=503)
    item = await asyncio.to_thread(VOICE.next_cue, requested or None)
    if not item:
        return JSONResponse({"ok": False, "reason": "no cached cues"}, status_code=200)
    phrase, pcm_b64, sr = item
    HUB.emit({"type": "cue_audio", "text": phrase, "sr": sr, "pcm": pcm_b64})
    return JSONResponse({"ok": True, "text": phrase})


async def settings(request):
    if not allowed(request):
        return DENIED
    body = await request.json()
    if isinstance(body.get("pause_ms"), (int, float)):
        HUB.settings["pause_ms"] = int(min(3000, max(200, body["pause_ms"])))
    if isinstance(body.get("interruptions"), bool):
        HUB.settings["interruptions"] = body["interruptions"]
    if isinstance(body.get("muted"), bool):
        HUB.settings["muted"] = body["muted"]
        HUB.reset_hearing()
    if isinstance(body.get("busy"), bool):
        HUB.busy = body["busy"]
    if isinstance(body.get("voice"), str):
        HUB.settings["voice"] = await asyncio.to_thread(VOICE.use, body["voice"])
    if isinstance(body.get("hearing"), str):
        HUB.settings["hearing"] = await asyncio.to_thread(EARS.use, body["hearing"])
    return JSONResponse(HUB.settings)


@contextlib.asynccontextmanager
async def lifespan(_app):
    HUB.loop = asyncio.get_running_loop()
    HUB._to_say = asyncio.Queue()
    speaker = asyncio.create_task(HUB.speaker())
    say("ready", port=PORT)
    yield
    speaker.cancel()


app = Starlette(
    lifespan=lifespan,
    routes=[
        Route("/status", status),
        Route("/events", events),
        Route("/mic", mic, methods=["POST"]),
        Route("/speak", speak, methods=["POST"]),
        Route("/play-cue", play_cue, methods=["POST"]),
        Route("/synth", synth, methods=["POST"]),
        Route("/transcribe", transcribe_once, methods=["POST"]),
        Route("/stop", stop, methods=["POST"]),
        Route("/settings", settings, methods=["POST"]),
    ],
    middleware=[
        # The window is served from another local port. The secret is what protects this.
        Middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"]),
    ],
)

PORT = 0


def quit_with_parent() -> None:
    """Exit when Jarvis does.

    On macOS and Linux, Jarvis holds this process's stdin open and its closing is the
    signal. Not on Windows: there a thread blocked reading a pipe stops other threads
    from touching that pipe at all, and library code that starts a subprocess (which
    copies the standard handles) freezes behind it. That froze model loading inside
    the app while the same engine run by hand was fine. On Windows this waits on
    Jarvis's process handle instead, which involves no pipe.
    """
    if sys.platform == "win32":
        parent = int(os.environ.get("JARVIS_PARENT_PID") or 0)
        if not parent:
            return   # nothing safe to watch; Jarvis kills this process when it quits
        import ctypes

        SYNCHRONIZE = 0x00100000
        INFINITE = 0xFFFFFFFF
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(SYNCHRONIZE, False, parent)
        if not handle:
            return
        kernel32.WaitForSingleObject(handle, INFINITE)
        os._exit(0)
    try:
        while sys.stdin.read(1024):
            pass
    except Exception:  # noqa: BLE001
        pass
    os._exit(0)


def main() -> None:
    global PORT
    if not SECRET and not MOCK:
        sys.exit("JARVIS_VOICE_SECRET is not set.")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        PORT = probe.getsockname()[1]
    if os.environ.get("JARVIS_VOICE_STANDALONE") != "1":
        threading.Thread(target=quit_with_parent, daemon=True).start()
    threading.Thread(target=load_everything, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")


if __name__ == "__main__":
    # Must come first. In the packaged app this file is the executable, and a
    # library that starts a helper process (multiprocessing's resource tracker,
    # spawned on macOS and Windows) runs that executable again. Without this the
    # child is a whole second voice engine: it announces its own port on the
    # shared stdout, Jarvis switches to it, and the chain repeats every ~12 s
    # during "Testing speech recognition", so the voice never finishes loading.
    import multiprocessing

    multiprocessing.freeze_support()
    main()
