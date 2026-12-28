#!/usr/bin/env python3
"""
Surgically inject scripts/discord-dom-exporter.js into ONLY the Monitor-2 Discord Zen Browser
window (RECT.left < 0, title containing 'Discord' and 'Charitable Apostolic'), leaving
Monitor 1 (Ezra's movie window) completely untouched and restoring prior foreground focus.
"""

import argparse
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import sys
import time

import pyautogui

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


def find_monitor2_discord_hwnd() -> tuple[int, str, tuple[int, int, int, int]] | None:
    matches: list[tuple[int, str, tuple[int, int, int, int]]] = []
    enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _):
        if not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if n <= 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        title = buf.value
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        t = title.lower()
        is_zen = "zen browser" in t
        is_movie = "parks and recreation" in t or "flix" in t
        is_discord_tab = ("discord" in t and "charitable apostolic" in t) or "[theia-sweep" in t
        if r.left < 0 and is_zen and not is_movie and is_discord_tab:
            matches.append((hwnd, title, (r.left, r.top, r.right, r.bottom)))
        return True

    user32.EnumWindows(enum_proc(cb), 0)
    return matches[0] if matches else None


def get_title(hwnd: int) -> str:
    n = user32.GetWindowTextLengthW(hwnd)
    if n <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def focus_hwnd(hwnd: int) -> bool:
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, 9)
    else:
        user32.ShowWindow(hwnd, 5)
    for _ in range(5):
        fg = user32.GetForegroundWindow()
        if fg == hwnd:
            return True
        fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
        cur_tid = kernel32.GetCurrentThreadId()
        tgt_tid = user32.GetWindowThreadProcessId(hwnd, None)
        att_fg = bool(fg_tid and fg_tid != cur_tid and user32.AttachThreadInput(cur_tid, fg_tid, True))
        att_tgt = bool(tgt_tid and tgt_tid != cur_tid and user32.AttachThreadInput(cur_tid, tgt_tid, True))
        try:
            # Tap ALT (VK_MENU=0x12) to satisfy Windows foreground lock
            user32.keybd_event(0x12, 0, 0, 0)
            user32.keybd_event(0x12, 0, 2, 0)
            user32.BringWindowToTop(hwnd)
            user32.SetForegroundWindow(hwnd)
        finally:
            if att_fg:
                user32.AttachThreadInput(cur_tid, fg_tid, False)
            if att_tgt:
                user32.AttachThreadInput(cur_tid, tgt_tid, False)
        time.sleep(0.25)
        if user32.GetForegroundWindow() == hwnd:
            return True
    return user32.GetForegroundWindow() == hwnd


def set_clipboard(text: str) -> None:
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
    if not user32.OpenClipboard(None):
        raise RuntimeError("OpenClipboard failed")
    try:
        user32.EmptyClipboard()
        hmem = kernel32.GlobalAlloc(gmem_moveable, len(data))
        ptr = kernel32.GlobalLock(hmem)
        ctypes.memmove(ptr, data, len(data))
        kernel32.GlobalUnlock(hmem)
        user32.SetClipboardData(cf_unicodetext, hmem)
    finally:
        user32.CloseClipboard()


def main() -> int:
    parser = argparse.ArgumentParser(description="Inject Discord DOM exporter into Monitor-2 Zen Browser.")
    parser.add_argument("--channels", default="", help="Comma-separated channel name substrings to filter.")
    parser.add_argument("--max-messages", type=int, default=0, help="Max messages per channel.")
    parser.add_argument("--max-steps", type=int, default=0, help="Max scroll steps per channel.")
    parser.add_argument("--stall-limit", type=int, default=0, help="Consecutive stall steps before stopping.")
    parser.add_argument("--output", default="", help="Output JSON filename.")
    args = parser.parse_args()

    found = find_monitor2_discord_hwnd()
    if not found:
        print(json.dumps({"ok": False, "error": "Monitor-2 Discord window (RECT.left < 0) not found."}))
        return 1

    discord_hwnd, orig_title, (left, top, right, bottom) = found
    js_path = Path(__file__).with_name("discord-dom-exporter.js")
    js_code = js_path.read_text(encoding="utf-8")

    opts: dict[str, object] = {}
    if args.channels.strip():
        opts["channelFilter"] = [c.strip().lower() for c in args.channels.split(",") if c.strip()]
    if args.max_messages > 0:
        opts["maxMessages"] = args.max_messages
    if args.max_steps > 0:
        opts["maxSteps"] = args.max_steps
    if args.stall_limit > 0:
        opts["stallLimit"] = args.stall_limit
    if args.output.strip():
        opts["outputFilename"] = args.output.strip()
    if opts:
        js_code = f"window.__aletheiaSweepOpts = {json.dumps(opts)};\n" + js_code

    prev_fg = user32.GetForegroundWindow()
    orig_pos = pyautogui.position()
    cx = left + 850
    cy = top + 350
    assert cx < -50, f"Refusing non-Monitor-2 click coordinate cx={cx}"

    set_clipboard(js_code)

    if not focus_hwnd(discord_hwnd):
        print(json.dumps({
            "ok": False,
            "error": "Could not bring Monitor-2 Discord window to foreground.",
            "hwnd": discord_hwnd,
            "fgHwnd": user32.GetForegroundWindow(),
        }))
        return 4
    pyautogui.click(cx, cy)
    time.sleep(0.3)
    pyautogui.press("f12")
    time.sleep(1.8)
    pyautogui.press("escape")
    time.sleep(0.6)

    cur_title = get_title(discord_hwnd)
    cur_lower = cur_title.lower()
    if not ("discord" in cur_lower or "[theia-sweep" in cur_lower):
        pyautogui.moveTo(*orig_pos)
        if prev_fg and prev_fg != discord_hwnd:
            focus_hwnd(prev_fg)
        print(json.dumps({
            "ok": False,
            "error": "Monitor-2 Discord window lost expected title before typing.",
            "hwnd": discord_hwnd,
            "curTitle": cur_title,
        }))
        return 3

    pyautogui.write("allow pasting", interval=0.02)
    pyautogui.press("enter")
    time.sleep(0.5)
    pyautogui.hotkey("ctrl", "v")
    time.sleep(0.4)
    pyautogui.press("enter")
    time.sleep(1.5)
    pyautogui.press("f12")

    pyautogui.moveTo(*orig_pos)
    if prev_fg and prev_fg != discord_hwnd:
        focus_hwnd(prev_fg)

    time.sleep(3.5)
    new_title = get_title(discord_hwnd)
    started = ("[THEIA-SWEEP" in new_title) and (new_title != orig_title)
    print(json.dumps({
        "ok": started,
        "hwnd": discord_hwnd,
        "origTitle": orig_title,
        "newTitle": new_title,
    }))
    return 0 if started else 2


if __name__ == "__main__":
    raise SystemExit(main())
