#!/usr/bin/env python3
"""
Single-task computer use agent for Jarvis / THEIA (OpenRouter Chat Completions Vision).

Usage: python3 computer_use.py <task|--check|--help>
Credentials come from OPENAI_API_KEY / OPENAI_BASE_URL in the environment.
Outputs a single JSON result line to stdout at exit; logs go to stderr.
"""

import base64
import datetime
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import warnings

import mss
import pyautogui
from openai import OpenAI
from PIL import Image

warnings.filterwarnings("ignore", category=DeprecationWarning, module="mss")

IS_MACOS = sys.platform == "darwin"
IS_WINDOWS = sys.platform == "win32"
IS_LINUX = sys.platform.startswith("linux")

if IS_WINDOWS:
    import ctypes
    from ctypes import wintypes

_LOCAL_OWNER = os.environ.get("JARVIS_LOCAL_OWNER_MODE", "").strip().lower() == "true"
MODEL = os.environ.get("JARVIS_COMPUTER_USE_MODEL") or (
    "qwen/qwen4-max" if _LOCAL_OWNER else "gpt-6.1-terra"
)
try:
    MAX_TURNS = max(1, int(os.environ.get("JARVIS_COMPUTER_USE_MAX_TURNS", "30")))
except ValueError:
    MAX_TURNS = 30

pyautogui.FAILSAFE = True
pyautogui.PAUSE = 0.05

SCREEN_W, SCREEN_H = pyautogui.size()

MAX_EDGE = 1280
JPEG_QUALITY = 60


def _target_size() -> tuple[int, int, float, float]:
    long_edge = max(SCREEN_W, SCREEN_H)
    if long_edge <= MAX_EDGE or long_edge <= 0:
        return SCREEN_W, SCREEN_H, 1.0, 1.0
    ratio = MAX_EDGE / long_edge
    width = max(1, round(SCREEN_W * ratio))
    height = max(1, round(SCREEN_H * ratio))
    return width, height, SCREEN_W / width, SCREEN_H / height


TARGET_W, TARGET_H, SCALE_X, SCALE_Y = _target_size()

_capture: mss.MSS | None = None

KEY_MAP = {
    "CTRL": "ctrl",
    "CONTROL": "ctrl",
    "ALT": "alt",
    "META": "command" if IS_MACOS else "win",
    "CMD": "command",
    "COMMAND": "command",
    "SUPER": "command" if IS_MACOS else "win",
    "SHIFT": "shift",
    "RETURN": "enter",
    "ENTER": "enter",
    "ESC": "escape",
    "ESCAPE": "escape",
    "TAB": "tab",
    "SPACE": "space",
    "BACKSPACE": "backspace",
    "DELETE": "delete",
    "ARROWLEFT": "left",
    "ARROWRIGHT": "right",
    "ARROWUP": "up",
    "ARROWDOWN": "down",
    "LEFT": "left",
    "RIGHT": "right",
    "UP": "up",
    "DOWN": "down",
    "HOME": "home",
    "END": "end",
    "PAGEUP": "pageup",
    "PAGEDOWN": "pagedown",
    "WIN": "win",
    "WINDOWS": "win",
}

BUTTONS = {"left": "left", "right": "right", "wheel": "middle", "middle": "middle"}


def normalize_key(key: str) -> str:
    return KEY_MAP.get(str(key).strip().upper(), str(key).strip().lower())


def capture() -> mss.MSS:
    global _capture
    if _capture is None:
        _capture = mss.MSS()
    return _capture


def screen_xy(x, y) -> tuple[int, int]:
    """Scale normalized 0..1000 model coordinates to real screen pixels, clamped off (0,0) failsafe."""
    rx = int(round((float(x) / 1000.0) * SCREEN_W))
    ry = int(round((float(y) / 1000.0) * SCREEN_H))
    clamped_x = max(1, min(max(1, SCREEN_W - 2), rx))
    clamped_y = max(1, min(max(1, SCREEN_H - 2), ry))
    return clamped_x, clamped_y


def take_screenshot() -> str:
    """Capture primary monitor as a base64 JPEG with long edge capped at MAX_EDGE."""
    sct = capture()
    raw = sct.grab(sct.monitors[1])
    img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
    if img.size != (TARGET_W, TARGET_H):
        img = img.resize((TARGET_W, TARGET_H), Image.BILINEAR)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=JPEG_QUALITY)
    return base64.b64encode(buf.getvalue()).decode()


def _get_clipboard_text() -> str:
    """Read text from the OS clipboard using Win32 CF_UNICODETEXT with tkinter fallback."""
    if IS_WINDOWS:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        cf_unicodetext = 13

        user32.OpenClipboard.argtypes = [wintypes.HWND]
        user32.OpenClipboard.restype = wintypes.BOOL
        user32.GetClipboardData.argtypes = [wintypes.UINT]
        user32.GetClipboardData.restype = wintypes.HANDLE
        user32.CloseClipboard.argtypes = []
        user32.CloseClipboard.restype = wintypes.BOOL
        kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalUnlock.restype = wintypes.BOOL

        for _ in range(5):
            if user32.OpenClipboard(None):
                try:
                    handle = user32.GetClipboardData(cf_unicodetext)
                    if not handle:
                        return ""
                    ptr = kernel32.GlobalLock(handle)
                    if not ptr:
                        return ""
                    try:
                        return ctypes.wstring_at(ptr) or ""
                    finally:
                        kernel32.GlobalUnlock(handle)
                finally:
                    user32.CloseClipboard()
            time.sleep(0.05)

    if IS_LINUX:
        for cmd in (["xclip", "-selection", "clipboard", "-o"], ["xsel", "--clipboard", "--output"]):
            if shutil.which(cmd[0]):
                try:
                    res = subprocess.run(cmd, capture_output=True, text=True, timeout=3)
                    if res.returncode == 0:
                        return res.stdout
                except Exception:
                    pass

    import tkinter as tk

    root = tk.Tk()
    root.withdraw()
    try:
        return root.clipboard_get()
    except tk.TclError:
        return ""
    finally:
        root.destroy()


def _set_clipboard_text(text: str) -> bool:
    """Write text to the OS clipboard for reliable non-ASCII or multi-line paste."""
    if IS_WINDOWS:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        cf_unicodetext = 13
        gmem_moveable = 0x0002

        user32.OpenClipboard.argtypes = [wintypes.HWND]
        user32.OpenClipboard.restype = wintypes.BOOL
        user32.EmptyClipboard.argtypes = []
        user32.EmptyClipboard.restype = wintypes.BOOL
        user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
        user32.SetClipboardData.restype = wintypes.HANDLE
        user32.CloseClipboard.argtypes = []
        user32.CloseClipboard.restype = wintypes.BOOL
        kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
        kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
        kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalUnlock.restype = wintypes.BOOL

        data = text.encode("utf-16-le") + b"\x00\x00"
        if user32.OpenClipboard(None):
            try:
                user32.EmptyClipboard()
                hmem = kernel32.GlobalAlloc(gmem_moveable, len(data))
                if not hmem:
                    return False
                ptr = kernel32.GlobalLock(hmem)
                if not ptr:
                    return False
                try:
                    ctypes.memmove(ptr, data, len(data))
                finally:
                    kernel32.GlobalUnlock(hmem)
                user32.SetClipboardData(cf_unicodetext, hmem)
                return True
            finally:
                user32.CloseClipboard()
    if IS_LINUX:
        for cmd in (["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
            if shutil.which(cmd[0]):
                try:
                    res = subprocess.run(cmd, input=text, text=True, capture_output=True, timeout=3)
                    if res.returncode == 0:
                        return True
                except Exception:
                    pass
    return False


def _focus_window_windows(title_contains: str) -> str:
    """Bring the first visible window whose title contains title_contains to the foreground."""
    needle = title_contains.strip().lower()
    if not needle:
        return "focus_window skipped: empty title_contains"

    if IS_LINUX:
        if shutil.which("xdotool"):
            try:
                res = subprocess.run(
                    ["xdotool", "search", "--name", title_contains.strip()],
                    capture_output=True,
                    text=True,
                    timeout=3,
                )
                wids = [w.strip() for w in res.stdout.splitlines() if w.strip()]
                if wids:
                    subprocess.run(["xdotool", "windowactivate", wids[0]], capture_output=True, timeout=3)
                    return f"Focused Linux window matching '{title_contains}' (id {wids[0]})"
                return f"focus_window: no visible window matched '{title_contains}'"
            except Exception as exc:
                return f"focus_window xdotool error: {exc}"
        if shutil.which("wmctrl"):
            try:
                res = subprocess.run(["wmctrl", "-a", title_contains.strip()], capture_output=True, text=True, timeout=3)
                if res.returncode == 0:
                    return f"Focused Linux window matching '{title_contains}'"
            except Exception as exc:
                return f"focus_window wmctrl error: {exc}"
        return "focus_window on Linux requires xdotool or wmctrl"

    if not IS_WINDOWS:
        return f"focus_window unsupported on {sys.platform}"

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32

    matches: list[tuple[int, str]] = []
    enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def callback(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value
        if needle in title.lower():
            matches.append((hwnd, title))
        return True

    user32.EnumWindows(enum_proc(callback), 0)
    if not matches:
        return f"focus_window: no visible window matched '{title_contains}'"

    hwnd, title = matches[0]
    sw_restore = 9
    sw_show = 5
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, sw_restore)
    else:
        user32.ShowWindow(hwnd, sw_show)

    fg_hwnd = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg_hwnd, None) if fg_hwnd else 0
    cur_tid = kernel32.GetCurrentThreadId()
    target_tid = user32.GetWindowThreadProcessId(hwnd, None)

    attached_fg = False
    attached_target = False
    try:
        if fg_tid and fg_tid != cur_tid:
            attached_fg = bool(user32.AttachThreadInput(cur_tid, fg_tid, True))
        if target_tid and target_tid != cur_tid:
            attached_target = bool(user32.AttachThreadInput(cur_tid, target_tid, True))
        user32.BringWindowToTop(hwnd)
        ok = bool(user32.SetForegroundWindow(hwnd))
    finally:
        if attached_fg:
            user32.AttachThreadInput(cur_tid, fg_tid, False)
        if attached_target:
            user32.AttachThreadInput(cur_tid, target_tid, False)

    time.sleep(0.2)
    return f"focus_window({'ok' if ok else 'attempted'}): '{title}'"


def mouse_button(action: dict) -> str:
    name = str(action.get("button") or "left").lower()
    mapped = BUTTONS.get(name)
    if mapped:
        return mapped
    print(f"  [skip] unsupported button: {name}", file=sys.stderr)
    return "left"


def point_xy(point) -> tuple[int, int]:
    if isinstance(point, dict):
        return screen_xy(point["x"], point["y"])
    if isinstance(point, (list, tuple)) and len(point) >= 2:
        return screen_xy(point[0], point[1])
    raise ValueError(f"Unsupported drag point: {point!r}")


def scroll_clicks(delta: float, positive_is_up: bool) -> int:
    if not delta:
        return 0
    pixels = abs(float(delta)) * ((SCALE_X + SCALE_Y) / 2)
    clicks = max(1, round(pixels / 100))
    if positive_is_up:
        return clicks if float(delta) < 0 else -clicks
    return clicks if float(delta) > 0 else -clicks


def with_modifiers(keys, run) -> None:
    pressed: list[str] = []
    try:
        for key in keys or []:
            name = normalize_key(key)
            pyautogui.keyDown(name)
            pressed.append(name)
        run()
    finally:
        for name in reversed(pressed):
            pyautogui.keyUp(name)


def execute_action(action: dict, captured_chunks: list[dict], clipboard_state: dict) -> str | None:
    """Execute one action dict from the vision model and return optional feedback text."""
    action_type = str(action.get("type") or "").strip().lower()
    keys = action.get("keys")

    if action_type == "screenshot":
        return None

    if action_type == "focus_window":
        title_contains = str(action.get("title_contains") or action.get("title") or "")
        return _focus_window_windows(title_contains)

    if action_type == "click":
        button = mouse_button(action)
        x, y = screen_xy(action["x"], action["y"])
        with_modifiers(keys, lambda: pyautogui.click(x, y, button=button))
        return None

    if action_type == "double_click":
        button = mouse_button(action)
        x, y = screen_xy(action["x"], action["y"])
        with_modifiers(keys, lambda: pyautogui.doubleClick(x, y, button=button))
        return None

    if action_type == "move":
        x, y = screen_xy(action["x"], action["y"])
        with_modifiers(keys, lambda: pyautogui.moveTo(x, y, duration=0.1))
        return None

    if action_type == "type":
        text = str(action.get("text") or "")
        if text:
            is_ascii_short = text.isascii() and len(text) <= 120 and "\n" not in text
            if is_ascii_short:
                pyautogui.write(text, interval=0.02)
            elif _set_clipboard_text(text):
                pyautogui.hotkey("ctrl", "v")
            else:
                pyautogui.write(text, interval=0.02)
        if action.get("press_enter"):
            pyautogui.press("enter")
        return None

    if action_type in ("hotkey", "keypress"):
        mapped = [normalize_key(k) for k in (keys or []) if str(k).strip()]
        if len(mapped) == 1:
            pyautogui.press(mapped[0])
        elif mapped:
            pyautogui.hotkey(*mapped)
        if "c" in mapped and ("ctrl" in mapped or "command" in mapped):
            time.sleep(0.15)
            text = _get_clipboard_text()
            if text.strip() and text != clipboard_state.get("last", ""):
                clipboard_state["last"] = text
                if not captured_chunks or captured_chunks[-1]["text"] != text:
                    label = f"clipboard-copy-{len(captured_chunks) + 1}"
                    captured_chunks.append({"label": label, "chars": len(text), "text": text})
                return f"auto_clipboard: captured {len(text)} chars. Preview:\n{text[:400]}"
            return (
                "auto_clipboard: clipboard UNCHANGED (Ctrl+A/Ctrl+C did not select new text in this app — "
                "use record_capture to transcribe visible text directly from the screenshot, or drag-select before Ctrl+C)."
            )
        return None

    if action_type == "scroll":
        scroll_x = action.get("scroll_x", action.get("scrollX", 0)) or 0
        scroll_y = action.get("scroll_y", action.get("scrollY", 0)) or 0
        x, y = screen_xy(action.get("x", TARGET_W // 2), action.get("y", TARGET_H // 2))

        def do_scroll() -> None:
            pyautogui.moveTo(x, y)
            vertical = scroll_clicks(scroll_y, positive_is_up=True)
            horizontal = scroll_clicks(scroll_x, positive_is_up=False)
            if vertical:
                pyautogui.scroll(vertical)
            if horizontal:
                pyautogui.hscroll(horizontal)

        with_modifiers(keys, do_scroll)
        return None

    if action_type == "drag":
        path = [point_xy(p) for p in (action.get("path") or [])]
        if len(path) < 2:
            return "drag skipped: path needs at least 2 points"

        def do_drag() -> None:
            pyautogui.moveTo(*path[0])
            pyautogui.mouseDown()
            for x, y in path[1:]:
                pyautogui.moveTo(x, y, duration=0.05)
            pyautogui.mouseUp()

        with_modifiers(keys, do_drag)
        return None

    if action_type == "record_capture":
        label = str(action.get("label") or f"capture-{len(captured_chunks) + 1}").strip()
        text = str(action.get("text") or "").strip()
        if not text:
            return f"record_capture({label}): empty text skipped."
        if captured_chunks and captured_chunks[-1]["text"] == text:
            return (
                f"record_capture({label}): duplicate of previous chunk ({len(text)} chars); "
                "click neutral whitespace in the message pane and press hotkey ['pageup'] twice, "
                "OR if at the top ('Welcome to #...'), set done=true."
            )
        overlap_warn = ""
        if captured_chunks:
            prev_lines = {ln.strip().lower() for ln in captured_chunks[-1]["text"].splitlines() if ln.strip()}
            cur_lines = [ln.strip().lower() for ln in text.splitlines() if ln.strip()]
            if prev_lines and cur_lines:
                overlap_ratio = sum(1 for ln in cur_lines if ln in prev_lines) / len(cur_lines)
                if overlap_ratio >= 0.75:
                    overlap_warn = (
                        " HIGH OVERLAP (>=75% identical to previous screen): click neutral whitespace in the message pane "
                        "and press hotkey ['pageup'] twice to jump a full viewport, OR if you see 'Welcome to #...' at the very top, set done=true!"
                    )
        captured_chunks.append({"label": label, "chars": len(text), "text": text})
        return f"record_capture({label}): saved {len(text)} chars (total chunks: {len(captured_chunks)}).{overlap_warn}"

    if action_type == "read_clipboard":
        label = str(action.get("label") or f"chunk-{len(captured_chunks) + 1}").strip()
        text = _get_clipboard_text()
        if not text.strip():
            return f"read_clipboard({label}): clipboard is empty."
        if captured_chunks and captured_chunks[-1]["text"] == text:
            return (
                f"read_clipboard({label}): duplicate of previous chunk "
                f"({len(text)} chars); scroll or select new content before copying."
            )
        captured_chunks.append({"label": label, "chars": len(text), "text": text})
        head = text[:800]
        tail = text[-300:] if len(text) > 1100 else ""
        preview = f"{head}\n...\n{tail}" if tail else head
        return f"read_clipboard({label}): captured {len(text)} chars. Preview:\n{preview}"

    if action_type == "wait":
        secs = float(action.get("seconds", 1.5) or 1.5)
        time.sleep(max(0.1, min(5.0, secs)))
        return None

    print(f"  [skip] unknown action: {action_type}", file=sys.stderr)
    return f"unknown action '{action_type}'"


def _extract_json_object(raw_text: str) -> dict:
    """Strip markdown fences and parse the first balanced JSON object from model output."""
    cleaned = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.IGNORECASE)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    start = cleaned.find("{")
    if start == -1:
        raise ValueError("No JSON object found in response")

    depth = 0
    in_str = False
    escape = False
    for idx in range(start, len(cleaned)):
        ch = cleaned[idx]
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                candidate = cleaned[start : idx + 1]
                parsed = json.loads(candidate)
                if isinstance(parsed, dict):
                    return parsed
                break

    raise ValueError("Could not parse balanced JSON object from response")


def _is_capture_task(task: str) -> bool:
    low = task.lower()
    if "read-only" in low or "send to friday" in low or "paste receiver" in low:
        return False
    return bool(re.search(r"\b(capture|copy|scrape|transcribe|extract|clipboard|record_capture)\b", task, re.IGNORECASE))


def _flush_captured_chunks(captured_chunks: list[dict], out_path: Path | None) -> tuple[Path, str, int] | None:
    if not captured_chunks:
        return None
    if out_path is None:
        out_dir = Path.home() / ".aletheia" / "computer-use-captures"
        out_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        out_path = out_dir / f"capture-{stamp}.txt"

    sections: list[str] = []
    total_chars = 0
    for chunk in captured_chunks:
        total_chars += len(chunk["text"])
        sections.append(f"=== [{chunk['label']}] ({chunk['chars']} chars) ===\n{chunk['text']}")

    full_text = "\n\n".join(sections)
    out_path.write_text(full_text, encoding="utf-8")
    return out_path, full_text, total_chars


def _system_prompt() -> str:
    return (
        "You are a precise desktop UI automation agent. Look at the latest screenshot and output ONLY one valid JSON object "
        "(no markdown fences, no prose outside JSON).\n"
        "Coordinate system: ALL x and y coordinates MUST be normalized integers from 0 to 1000 relative to the full screenshot (0,0 = top-left; 500,500 = exact center; 1000,1000 = bottom-right).\n\n"
        "Response JSON schema:\n"
        "{\n"
        '  "thought": "brief observation of what is on screen and next step",\n'
        '  "actions": [ ... ],\n'
        '  "done": false,\n'
        '  "result": "concise final summary when done=true"\n'
        "}\n\n"
        "Supported action objects inside `actions`:\n"
        '- {"type": "focus_window", "title_contains": "substring"}\n'
        '- {"type": "click", "x": int, "y": int, "button": "left"|"right"|"middle", "keys": ["ctrl"]}\n'
        '- {"type": "double_click", "x": int, "y": int, "button": "left"}\n'
        '- {"type": "move", "x": int, "y": int}\n'
        '- {"type": "type", "text": "string", "press_enter": false}\n'
        '- {"type": "hotkey", "keys": ["ctrl", "c"]}\n'
        '- {"type": "scroll", "x": int, "y": int, "scroll_y": int, "scroll_x": int}  (positive scroll_y scrolls DOWN, negative scrolls UP)\n'
        '- {"type": "drag", "path": [{"x": int, "y": int}, {"x": int, "y": int}]}\n'
        '- {"type": "read_clipboard", "label": "channel-or-section-name"}\n'
        '- {"type": "record_capture", "label": "#channel-name scroll-1", "text": "verbatim messages, authors, timestamps, quotes, URLs visible on screen"}\n'
        '- {"type": "wait", "seconds": 1.5}\n\n'
        "Rules:\n"
        "- Batch deterministic steps in one turn (e.g., focus_window -> click -> hotkey) and stop before the screen needs re-reading.\n"
        "- Never click (0,0). Keep coordinates inside the visible UI target.\n"
        "- After clicking a Send/Submit button that clears an input box, set done: true in that SAME turn (do not re-paste into the cleared box).\n"
        "- When capturing content from web apps like Discord where Ctrl+A does not select messages, use record_capture to transcribe EVERY visible message on screen from top to bottom (author, timestamp, reply target, full verbatim quotes, URLs, embeds/PDF titles) — NEVER stop after just 1 message.\n"
        "- Single-turn capture+PageUp batching: when sweeping an entire Discord channel, first click neutral whitespace in the message pane (e.g., around 650,450), then in EACH turn emit record_capture for the current screen AND hotkey ['pageup'] + hotkey ['pageup'] + wait (0.7s) in the SAME turn to jump a full viewport cleanly without small mouse-wheel overlap.\n"
        "- Top-of-channel stop rule: continue scrolling up until you see the channel's opening header ('Welcome to #...' / beginning of channel) or repeated messages; transcribe that final screen with record_capture and immediately set done: true.\n"
        "- If the task says READ-ONLY or forbids mouse/keyboard input, return actions: [] and done: true immediately.\n"
        "- When finished, set done: true, actions: [], and put the verified outcome in result."
    )


def run_task(task: str, api_key: str, base_url: str | None = None) -> dict:
    client = OpenAI(api_key=api_key, base_url=base_url) if base_url else OpenAI(api_key=api_key)

    print(
        f"[computer-use] Task: \"{task}\" | Model: {MODEL} | Screen: {SCREEN_W}x{SCREEN_H} | "
        f"Sending: {TARGET_W}x{TARGET_H}",
        file=sys.stderr,
    )

    system_msg = {"role": "system", "content": _system_prompt()}
    task_msg = {"role": "user", "content": f"TASK:\n{task}"}
    history_summaries: list[dict] = []
    feedback_notes: list[str] = []
    captured_chunks: list[dict] = []
    clipboard_state: dict = {"last": _get_clipboard_text()}
    capture_path: Path | None = None
    is_capture = _is_capture_task(task)
    guardrail_rejections = 0
    trace: list[str] = []

    turn = 0
    result_text = ""
    parse_retries = 0
    latest_b64 = take_screenshot()

    while turn < MAX_TURNS:
        turn += 1
        feedback_block = (
            "Action feedback from previous turn:\n" + "\n".join(f"- {n}" for n in feedback_notes)
            if feedback_notes
            else "Initial screen attached."
        )
        current_user_msg = {
            "role": "user",
            "content": [
                {"type": "text", "text": f"Turn {turn}/{MAX_TURNS}. {feedback_block}"},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:image/jpeg;base64,{latest_b64}", "detail": "high"},
                },
            ],
        }

        messages = [system_msg, task_msg, *history_summaries[-6:], current_user_msg]
        try:
            resp = client.chat.completions.create(
                model=MODEL,
                messages=messages,
                temperature=0.1,
                max_tokens=8192,
                response_format={"type": "json_object"},
            )
        except Exception as req_exc:
            if "400" in str(req_exc) or "response_format" in str(req_exc).lower():
                resp = client.chat.completions.create(
                    model=MODEL,
                    messages=messages,
                    temperature=0.1,
                    max_tokens=8192,
                )
            else:
                raise
        raw_content = (resp.choices[0].message.content or "").strip() if resp.choices else ""

        try:
            plan = _extract_json_object(raw_content)
            parse_retries = 0
        except Exception as exc:
            parse_retries += 1
            print(
                f"[computer-use] Turn {turn} JSON parse error ({parse_retries}): {exc} | snippet={raw_content[:160]!r}",
                file=sys.stderr,
            )
            if parse_retries > 2:
                raise RuntimeError(f"Model failed to return valid JSON after retries: {raw_content[:300]}") from exc
            feedback_notes = [
                f"Your last response was not valid JSON ({exc}). Output ONLY a single JSON object matching the schema."
            ]
            continue

        actions = plan.get("actions") or []
        if not isinstance(actions, list):
            actions = []
        done = bool(plan.get("done"))
        thought = str(plan.get("thought") or "").strip()
        summary_note = str(plan.get("result") or "").strip()

        action_names = [str(a.get("type") or "?") for a in actions if isinstance(a, dict)]
        action_summary = [
            f"{a.get('type')}({a.get('x')},{a.get('y')})" if a.get("type") in ("click", "double_click") else str(a.get("type") or "?")
            for a in actions if isinstance(a, dict)
        ]
        print(
            f"[computer-use] Turn {turn}: actions={action_summary or ['none']} done={done}",
            file=sys.stderr,
        )
        trace.extend(action_names)

        prev_chunk_count = len(captured_chunks)
        feedback_notes = []
        for action in actions:
            if not isinstance(action, dict):
                continue
            note = execute_action(action, captured_chunks, clipboard_state)
            if note:
                feedback_notes.append(note)

        if len(captured_chunks) > prev_chunk_count:
            flushed = _flush_captured_chunks(captured_chunks, capture_path)
            if flushed:
                capture_path = flushed[0]

        history_summaries.append(
            {
                "role": "assistant",
                "content": json.dumps(
                    {
                        "thought": thought[:240],
                        "actions": action_names,
                        "done": done,
                    }
                ),
            }
        )

        if done and is_capture and len(captured_chunks) == 0 and guardrail_rejections < 2 and turn < MAX_TURNS:
            guardrail_rejections += 1
            print(f"[computer-use] Turn {turn}: capture guardrail rejected done=true (0 bytes saved)", file=sys.stderr)
            feedback_notes = [
                "CAPTURE GUARDRAIL REJECTED done=true: 0 bytes have been saved so far! "
                "Ctrl+A/Ctrl+C does NOT copy messages in apps like Discord web. On your VERY NEXT turn, you MUST emit "
                '{"type": "record_capture", "label": "<channel-or-section>", "text": "<verbatim messages, authors, dates, quotes, and URLs visible in the screenshot right now>"} '
                "BEFORE setting done=true!"
            ]
            time.sleep(0.2)
            latest_b64 = take_screenshot()
            continue

        if done and not actions:
            result_text = summary_note or thought or "Task completed."
            break

        if done and actions:
            result_text = summary_note or thought or "Task completed."
            break

        time.sleep(0.35)
        latest_b64 = take_screenshot()

    if not result_text and turn >= MAX_TURNS:
        result_text = f"Reached max turns ({MAX_TURNS}). Task may be incomplete."

    if is_capture and len(captured_chunks) == 0:
        print(f"[computer-use] Failed in {turn} turns: 0 saved bytes.", file=sys.stderr)
        return {
            "error": "Capture produced 0 saved bytes (clipboard unchanged and record_capture was not used). Do not claim the channel was captured.",
            "turns": turn,
            "trace": trace[:100],
        }

    flushed = _flush_captured_chunks(captured_chunks, capture_path)
    if flushed:
        final_path, full_text, captured_chars = flushed
        captured_path = str(final_path)
        _set_clipboard_text(full_text)
        result_text = (
            f"{result_text} Captured file: {captured_path} "
            f"({captured_chars} chars across {len(captured_chunks)} chunks). "
            "Full capture was also placed on the clipboard so research_ingest_clipboard can ingest it directly."
        )
        print(f"[computer-use] Done in {turn} turns. Saved {captured_chars} chars.", file=sys.stderr)
        return {
            "result": result_text,
            "turns": turn,
            "trace": trace[:100],
            "captured_file": captured_path,
            "captured_chars": captured_chars,
        }

    print(f"[computer-use] Done in {turn} turns.", file=sys.stderr)
    return {"result": result_text or "Task completed.", "turns": turn, "trace": trace[:100]}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: computer_use.py <task|--check|--help>"}))
        sys.exit(1)

    task = sys.argv[1]

    if task in ("--help", "-h"):
        print(
            json.dumps(
                {
                    "usage": "python computer_use.py <task|--check|--help>",
                    "api_mode": "chat_completions_vision",
                    "model": MODEL,
                    "local_owner_mode": _LOCAL_OWNER,
                }
            )
        )
        sys.exit(0)

    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    base_url = (os.environ.get("OPENAI_BASE_URL") or "").strip() or None

    if not api_key and _LOCAL_OWNER:
        base_url = base_url or (
            os.environ.get("JARVIS_AI_PROXY") or "http://127.0.0.1:30190/api/aletheia/v1"
        ).strip()
        api_key = (
            os.environ.get("JARVIS_AI_PROXY_SECRET")
            or os.environ.get("ALETHEIA_AUTH_TOKEN")
            or "aletheia-local-owner"
        ).strip()

    if not api_key and len(sys.argv) >= 3:
        api_key = sys.argv[2]

    if task == "--check":
        session_type = os.environ.get("XDG_SESSION_TYPE", "").strip().lower()
        wayland_warning = (
            "Wayland detected; switch to Xorg/X11 at the Linux login screen for Computer Use."
            if IS_LINUX and session_type == "wayland"
            else None
        )
        print(
            json.dumps(
                {
                    "ok": bool(api_key),
                    "mode": "check",
                    "api_mode": "chat_completions_vision",
                    "model": MODEL,
                    "local_owner_mode": _LOCAL_OWNER,
                    "base_url": base_url,
                    "api_key_configured": bool(api_key),
                    "screen": [SCREEN_W, SCREEN_H],
                    "target": [TARGET_W, TARGET_H],
                    **({"warning": wayland_warning} if wayland_warning else {}),
                }
            )
        )
        sys.exit(0 if api_key else 1)

    if not api_key:
        print(json.dumps({"error": "Jarvis is not signed in, so Computer Use cannot run."}))
        sys.exit(1)

    try:
        output = run_task(task, api_key, base_url)
    except Exception as e:
        output = {"error": str(e)}

    print(json.dumps(output))
