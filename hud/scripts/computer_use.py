#!/usr/bin/env python3
"""
Single-task computer use agent for Jarvis.

Usage: python3 computer_use.py <task>
Credentials come from OPENAI_API_KEY / OPENAI_BASE_URL in the environment.
Outputs a JSON result line at the end.
"""

import base64
import io
import json
import os
import sys
import time
import warnings

import mss
import pyautogui
from openai import OpenAI
from PIL import Image

warnings.filterwarnings("ignore", category=DeprecationWarning, module="mss")

IS_MACOS = sys.platform == 'darwin'

# In Local Owner Mode use Gemini 3.8 Flash; otherwise Terra.
_LOCAL_OWNER = os.environ.get("JARVIS_LOCAL_OWNER_MODE", "").strip().lower() == "true"
MODEL = os.environ.get("JARVIS_COMPUTER_USE_MODEL") or ("google/gemini-3.8-flash" if _LOCAL_OWNER else "gpt-6.1-terra")
MAX_TURNS = 30
TOOL_DEFS = [{"type": "computer"}]

pyautogui.FAILSAFE = True
pyautogui.PAUSE = 0.05

SCREEN_W, SCREEN_H = pyautogui.size()

# The model sees a smaller image and returns coordinates in that image. Clicks
# are multiplied back up to the real screen. 1280 on the long edge is enough
# to read a desktop and far cheaper to upload and look at than a full screenshot.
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

# One capture device for the whole task. Opening mss per screenshot reinitializes
# the display each turn.
_capture: mss.MSS | None = None

KEY_MAP = {
    "CTRL":       "ctrl",
    "ALT":        "alt",
    "META":       "command" if IS_MACOS else "win",
    "CMD":        "command",
    "COMMAND":    "command",
    "SUPER":      "command" if IS_MACOS else "win",
    "SHIFT":      "shift",
    "RETURN":     "enter",
    "ENTER":      "enter",
    "ESC":        "escape",
    "ESCAPE":     "escape",
    "TAB":        "tab",
    "SPACE":      "space",
    "BACKSPACE":  "backspace",
    "DELETE":     "delete",
    "ARROWLEFT":  "left",
    "ARROWRIGHT": "right",
    "ARROWUP":    "up",
    "ARROWDOWN":  "down",
    "LEFT":       "left",
    "RIGHT":      "right",
    "UP":         "up",
    "DOWN":       "down",
    "HOME":       "home",
    "END":        "end",
    "PAGEUP":     "pageup",
    "PAGEDOWN":   "pagedown",
    "WIN":        "win",
    "WINDOWS":    "win",
}


def normalize_key(key: str) -> str:
    return KEY_MAP.get(key.upper(), key.lower())


def capture() -> mss.MSS:
    global _capture
    if _capture is None:
        _capture = mss.MSS()
    return _capture


def screen_xy(x, y) -> tuple[int, int]:
    """Model coordinates are in the shrunk screenshot. pyautogui wants the real screen."""
    return int(round(float(x) * SCALE_X)), int(round(float(y) * SCALE_Y))


def take_screenshot() -> str:
    """Screenshot as one base64 JPEG, long edge capped at MAX_EDGE.

    The grab can be Retina-sized. It is resized straight to the image the model
    sees, and screen_xy scales clicks back. One quality-60 encode, with no
    optimize pass: a vision model does not need a carefully compressed file.
    """
    sct = capture()
    raw = sct.grab(sct.monitors[1])
    img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
    if img.size != (TARGET_W, TARGET_H):
        img = img.resize((TARGET_W, TARGET_H), Image.BILINEAR)

    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=JPEG_QUALITY)
    return base64.b64encode(buf.getvalue()).decode()


BUTTONS = {"left": "left", "right": "right", "wheel": "middle", "middle": "middle"}


def mouse_button(action) -> str:
    name = str(getattr(action, "button", "left") or "left").lower()
    mapped = BUTTONS.get(name)
    if mapped:
        return mapped
    print(f"  [skip] unsupported button: {name}", file=sys.stderr)
    return "left"


def point_xy(point) -> tuple[int, int]:
    """Drag points arrive as SDK objects, {x, y} dicts, or [x, y] pairs."""
    if isinstance(point, dict):
        return screen_xy(point["x"], point["y"])
    if isinstance(point, (list, tuple)) and len(point) >= 2:
        return screen_xy(point[0], point[1])
    return screen_xy(point.x, point.y)


def scroll_clicks(delta, positive_is_up: bool) -> int:
    """API deltas are pixels of the screenshot. pyautogui wants a click count, and its vertical sign is flipped."""
    if not delta:
        return 0
    # Same scale as clicks, so a scroll keeps its size on the real screen.
    pixels = abs(delta) * ((SCALE_X + SCALE_Y) / 2)
    clicks = max(1, round(pixels / 100))
    if positive_is_up:
        return clicks if delta < 0 else -clicks
    return clicks if delta > 0 else -clicks


def field(action, name: str, legacy: str) -> float:
    value = getattr(action, name, None)
    if value is None:
        value = getattr(action, legacy, 0)
    return value or 0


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


def execute_action(action) -> None:
    """Runs one action from the GPT-6.1 Sol computer tool."""
    action_type = getattr(action, "type", None)
    keys = getattr(action, "keys", None)

    if action_type == "screenshot":
        return

    elif action_type == "click":
        button = mouse_button(action)
        x, y = screen_xy(action.x, action.y)
        with_modifiers(keys, lambda: pyautogui.click(x, y, button=button))

    elif action_type == "double_click":
        button = mouse_button(action)
        x, y = screen_xy(action.x, action.y)
        with_modifiers(keys, lambda: pyautogui.doubleClick(x, y, button=button))

    elif action_type == "move":
        x, y = screen_xy(action.x, action.y)
        with_modifiers(keys, lambda: pyautogui.moveTo(x, y, duration=0.1))

    elif action_type == "type":
        pyautogui.typewrite(action.text, interval=0.04)

    elif action_type == "keypress":
        mapped = [normalize_key(k) for k in (keys or [])]
        if len(mapped) == 1:
            pyautogui.press(mapped[0])
        elif mapped:
            pyautogui.hotkey(*mapped)

    elif action_type == "scroll":
        # Positive scroll_y moves the page down; positive scroll_x moves it right.
        scroll_x = field(action, "scroll_x", "scrollX")
        scroll_y = field(action, "scroll_y", "scrollY")

        def do_scroll() -> None:
            pyautogui.moveTo(*screen_xy(action.x, action.y))
            vertical = scroll_clicks(scroll_y, positive_is_up=True)
            horizontal = scroll_clicks(scroll_x, positive_is_up=False)
            if vertical:
                pyautogui.scroll(vertical)
            if horizontal:
                pyautogui.hscroll(horizontal)

        with_modifiers(keys, do_scroll)

    elif action_type == "drag":
        path = [point_xy(point) for point in (getattr(action, "path", None) or [])]
        if len(path) < 2:
            return

        def do_drag() -> None:
            pyautogui.moveTo(*path[0])
            pyautogui.mouseDown()
            for x, y in path[1:]:
                pyautogui.moveTo(x, y, duration=0.05)
            pyautogui.mouseUp()

        with_modifiers(keys, do_drag)

    elif action_type == "wait":
        time.sleep(2)

    else:
        print(f"  [skip] unknown action: {action_type}", file=sys.stderr)


# Appended to every task. The loop already runs every action in one response
# before it screenshots, but the model tends to return a single click.
BATCH_ACTIONS = (
    "Do as many actions as you can from what is already on screen before you look again. "
    "Type a whole string in one action, and click through anything you can already see. "
    "Take a screenshot only after the screen should have changed."
)


def run_task(task: str, api_key: str, base_url: str | None = None) -> dict:
    client = OpenAI(api_key=api_key, base_url=base_url) if base_url else OpenAI(api_key=api_key)

    print(
        f"[computer-use] Task: \"{task}\" | Screen: {SCREEN_W}×{SCREEN_H} | "
        f"Sending: {TARGET_W}×{TARGET_H}",
        file=sys.stderr,
    )

    response = client.responses.create(
        model=MODEL,
        tools=TOOL_DEFS,
        input=f"{task}\n\n{BATCH_ACTIONS}",
    )

    turn = 0
    result_text = ""
    # Action kinds only: no coordinates or typed text, which are specific to
    # this screen and may be private. Used to propose new skills.
    trace: list[str] = []

    while turn < MAX_TURNS:
        turn += 1

        computer_call = next(
            (item for item in response.output if item.type == "computer_call"),
            None,
        )

        if computer_call is None:
            for item in response.output:
                if item.type == "message":
                    content = item.content
                    if isinstance(content, list):
                        for block in content:
                            text = getattr(block, "text", None)
                            if text:
                                result_text += text
                    elif isinstance(content, str):
                        result_text += content
            break

        actions = getattr(computer_call, "actions", None) or [computer_call.action]
        action_names = [getattr(a, "type", "?") for a in actions]
        print(f"[computer-use] Turn {turn}: {', '.join(action_names)}", file=sys.stderr)
        trace.extend(str(name) for name in action_names if isinstance(name, str))

        for action in actions:
            execute_action(action)

        time.sleep(0.3)

        screenshot_b64 = take_screenshot()

        safety_checks = getattr(computer_call, "pending_safety_checks", []) or []
        acknowledged = [
            {"id": sc.id, "code": sc.code, "message": sc.message}
            for sc in safety_checks
        ]

        call_output = {
            "type": "computer_call_output",
            "call_id": computer_call.call_id,
            "output": {
                "type": "computer_screenshot",
                "image_url": f"data:image/jpeg;base64,{screenshot_b64}",
                "detail": "original",
            },
        }
        if acknowledged:
            call_output["acknowledged_safety_checks"] = acknowledged

        response = client.responses.create(
            model=MODEL,
            tools=TOOL_DEFS,
            previous_response_id=response.id,
            input=[call_output],
        )

    if turn >= MAX_TURNS:
        result_text = f"Reached max turns ({MAX_TURNS}). Task may be incomplete."

    print(f"[computer-use] Done in {turn} turns.", file=sys.stderr)
    return {"result": result_text or "Task completed.", "turns": turn, "trace": trace[:100]}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: computer_use.py <task|--check|--help>"}))
        sys.exit(1)

    task = sys.argv[1]

    if task in ("--help", "-h"):
        print(json.dumps({
            "usage": "python computer_use.py <task|--check|--help>",
            "model": MODEL,
            "local_owner_mode": _LOCAL_OWNER,
        }))
        sys.exit(0)

    # Credentials arrive through the environment. In Local Owner Mode, fall back
    # to the configured tailnet THEIA AI proxy so standalone CLI runs don't fail
    # waiting for a cloud Jarvis sign-in.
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

    # Tolerate the old signature so a stale bundled binary keeps working.
    if not api_key and len(sys.argv) >= 3:
        api_key = sys.argv[2]

    if task == "--check":
        print(json.dumps({
            "ok": bool(api_key),
            "mode": "check",
            "model": MODEL,
            "local_owner_mode": _LOCAL_OWNER,
            "base_url": base_url,
            "api_key_configured": bool(api_key),
            "screen": [SCREEN_W, SCREEN_H],
            "target": [TARGET_W, TARGET_H],
        }))
        sys.exit(0 if api_key else 1)

    if not api_key:
        print(json.dumps({"error": "Jarvis is not signed in, so Computer Use cannot run."}))
        sys.exit(1)

    try:
        output = run_task(task, api_key, base_url)
    except Exception as e:
        output = {"error": str(e)}

    # Only JSON goes to stdout — logs go to stderr
    print(json.dumps(output))
