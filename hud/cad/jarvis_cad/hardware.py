"""Bought parts and standard sizes, so nobody types them from memory.

Sizes marked nominal vary between makers. A model that depends on one should
expose it as a parameter and say in MODEL.md that it wants measuring with
calipers before anything is printed. The build report repeats that warning.
"""
from __future__ import annotations

# ── fasteners (mm) ──────────────────────────────────────────────────────────
# Clearance holes are ISO 273 (close / normal / loose). Heads are ISO 4762 socket caps.
SCREWS = {
    "M2":   {"clearance": (2.2, 2.4, 2.6), "tap": 1.6,  "head_d": 3.8,  "head_h": 2.0, "nut_af": 4.0,  "nut_h": 1.6, "insert_hole": 3.2},
    "M2.5": {"clearance": (2.7, 2.9, 3.1), "tap": 2.05, "head_d": 4.5,  "head_h": 2.5, "nut_af": 5.0,  "nut_h": 2.0, "insert_hole": 4.0},
    "M3":   {"clearance": (3.2, 3.4, 3.6), "tap": 2.5,  "head_d": 5.5,  "head_h": 3.0, "nut_af": 5.5,  "nut_h": 2.4, "insert_hole": 4.0},
    "M4":   {"clearance": (4.3, 4.5, 4.8), "tap": 3.3,  "head_d": 7.0,  "head_h": 4.0, "nut_af": 7.0,  "nut_h": 3.2, "insert_hole": 5.6},
    "M5":   {"clearance": (5.3, 5.5, 5.8), "tap": 4.2,  "head_d": 8.5,  "head_h": 5.0, "nut_af": 8.0,  "nut_h": 4.7, "insert_hole": 6.4},
    "M6":   {"clearance": (6.4, 6.6, 7.0), "tap": 5.0,  "head_d": 10.0, "head_h": 6.0, "nut_af": 10.0, "nut_h": 5.2, "insert_hole": 8.0},
    "M8":   {"clearance": (8.4, 9.0, 10.0), "tap": 6.8, "head_d": 13.0, "head_h": 8.0, "nut_af": 13.0, "nut_h": 6.8, "insert_hole": 9.7},
}
NOMINAL_SCREW_FIELDS = ("insert_hole",)  # heat-set inserts differ by maker

# What a printer does to a designed size, per side, for a 0.4 mm nozzle. Starting points; a fit-test print settles it.
FDM = {
    "press": 0.0,      # parts hammered together
    "snug": 0.15,      # push together by hand, stay put
    "slide": 0.3,      # move freely
    "loose": 0.5,      # drop in
    "hole_growth": 0.2,   # add to the DIAMETER of a hole printed upright: they come out small
    "min_wall": 0.8,   # two passes of a 0.4 nozzle
    "strong_wall": 1.6,
    "layer": 0.2,
}


def screw(size: str) -> dict:
    key = size.upper().replace(" ", "")
    if key not in SCREWS:
        raise ValueError(f'No size "{size}" in the screw table. Known: {", ".join(SCREWS)}.')
    return dict(SCREWS[key])


def clearance_hole(size: str, fit: str = "normal", printed: bool = True) -> float:
    """Diameter of a hole a screw passes through. `printed` adds what an upright printed hole loses."""
    d = screw(size)["clearance"][("close", "normal", "loose").index(fit)]
    return round(d + (FDM["hole_growth"] if printed else 0.0), 2)


def self_tap_hole(size: str) -> float:
    """Diameter of a hole a screw cuts its own thread into, in plastic."""
    return round(screw(size)["tap"] + 0.1, 2)


# ── bought parts (mm) ───────────────────────────────────────────────────────
# Each has the box it occupies and what it mounts by. All nominal: makers differ by tenths.
CANS = {
    "12oz":      {"diameter": 66.2, "height": 122.2, "note": "US standard 12 fl oz / 355 ml"},
    "330ml":     {"diameter": 66.2, "height": 115.2, "note": "standard 330 ml"},
    "330sleek":  {"diameter": 58.0, "height": 146.0, "note": "sleek 330 ml"},
    "250slim":   {"diameter": 53.0, "height": 134.0, "note": "slim 250 ml"},
    "16oz":      {"diameter": 66.2, "height": 157.2, "note": "US 16 fl oz / 473 ml"},
}

SERVOS = {
    # body: length x width x height of the case. tabs: overall span, thickness, underside height above the case bottom.
    # holes: spacing along the length and across the width (0 = a single row), diameter.
    # shaft: distance of the output shaft from the middle of the case along its length; top = case bottom to top of the spline.
    "sg90":     {"body": (22.6, 12.2, 22.7), "tabs": (32.4, 2.5, 15.9), "holes": (27.8, 0.0, 2.2), "shaft_offset": 5.3, "top": 31.5,
                 "note": "9 g micro servo (SG90 / MG90S class)"},
    "standard": {"body": (40.5, 20.0, 37.5), "tabs": (54.5, 2.6, 27.5), "holes": (49.5, 10.0, 4.4), "shaft_offset": 10.2, "top": 43.5,
                 "note": "standard-size hobby servo (MG996R / S3003 / DS3218 class)"},
}
SERVOS["mg996r"] = SERVOS["standard"]
SERVOS["mg90s"] = SERVOS["sg90"]

BOARDS = {
    # size: length x width x thickness of the bare board. holes: from the corner by the USB socket, in the board's own x and y.
    # parts: (x0, x1, y0, y1, height) of what stands on the top face; negative x overhangs the board edge.
    "uno": {"size": (68.58, 53.34, 1.6), "holes": [(13.97, 2.54), (15.24, 50.80), (66.04, 7.62), (66.04, 35.56)], "hole_d": 3.2,
            "parts": [(-6.3, 10.0, 32.0, 44.0, 11.0), (-1.8, 12.0, 3.3, 12.3, 11.0), (18.0, 64.0, 49.5, 52.0, 8.5), (27.0, 64.0, 1.3, 3.8, 8.5), (30.0, 65.0, 9.0, 17.0, 4.0)],
            "under": 2.5, "note": "Arduino Uno R3 and clones"},
}
BOARDS["arduino_uno"] = BOARDS["uno"]

USED_NOMINAL: set[str] = set()


def can(kind: str = "12oz") -> dict:
    if kind not in CANS:
        raise ValueError(f'No can "{kind}". Known: {", ".join(CANS)}.')
    USED_NOMINAL.add(f"can {kind} ({CANS[kind]['note']})")
    return dict(CANS[kind])


def servo(kind: str = "standard") -> dict:
    key = kind.lower()
    if key not in SERVOS:
        raise ValueError(f'No servo "{kind}". Known: {", ".join(SERVOS)}.')
    USED_NOMINAL.add(f"servo {key} ({SERVOS[key]['note']})")
    return dict(SERVOS[key])


def board(kind: str = "uno") -> dict:
    """A circuit board's size, mounting holes, and the parts standing on it. `under` is the room its solder side needs."""
    key = kind.lower().replace(" ", "_")
    if key not in BOARDS:
        raise ValueError(f'No board "{kind}". Known: {", ".join(BOARDS)}.')
    USED_NOMINAL.add(f"board {key} ({BOARDS[key]['note']})")
    return {**BOARDS[key], "holes": list(BOARDS[key]["holes"]), "parts": list(BOARDS[key]["parts"])}


def board_hole_positions(kind: str = "uno") -> list[tuple[float, float]]:
    """Where the mounting screws go, measured from the board's corner by the USB socket."""
    return [tuple(h) for h in board(kind)["holes"]]


# ── solids of the bought parts, for checking that things fit around them ────

def board_solid(kind: str = "uno"):
    """A circuit board lying flat: its USB corner on the origin, length along +x, width along +y, underside at z = 0.

    Includes the tall parts (sockets, headers), so a case can be checked against them. The holes are left solid.
    """
    from build123d import Align, Box, Pos

    b = board(kind)
    low = (Align.MIN, Align.MIN, Align.MIN)
    length, width, thick = b["size"]
    solid = Box(length, width, thick, align=low)
    for x0, x1, y0, y1, height in b["parts"]:
        solid = solid + Pos(x0, y0, thick) * Box(x1 - x0, y1 - y0, height, align=low)
    return solid


def sheet_solid(length: float, width: float, thickness: float = 3.0):
    """A flat piece cut from bought sheet (clear acrylic for a window, plywood, aluminium): centred in x and y, sitting on z = 0.

    Use it with kind="hardware" and finish="clear" for a window, and say the cut size in the part's note.
    """
    from build123d import Align, Box

    return Box(length, width, thickness, align=(Align.CENTER, Align.CENTER, Align.MIN))




def can_solid(kind: str = "12oz"):
    """A can standing on the origin, its axis along +z."""
    from build123d import Align, Cylinder

    c = can(kind)
    return Cylinder(c["diameter"] / 2, c["height"], align=(Align.CENTER, Align.CENTER, Align.MIN))


def servo_solid(kind: str = "standard"):
    """A servo standing on the origin: case centred in x and y, bottom at z = 0, mounting tabs along x, shaft up.

    The mounting holes are left solid (screws go there), and the horn is not included.
    """
    from build123d import Align, Box, Cylinder, Pos

    s = servo(kind)
    length, width, height = s["body"]
    span, thick, under = s["tabs"]
    body = Box(length, width, height, align=(Align.CENTER, Align.CENTER, Align.MIN))
    tabs = Pos(0, 0, under) * Box(span, width, thick, align=(Align.CENTER, Align.CENTER, Align.MIN))
    boss_r = min(width / 2, 6.0)
    shaft = Pos(s["shaft_offset"], 0, height) * Cylinder(boss_r, s["top"] - height, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return body + tabs + shaft


def servo_hole_positions(kind: str = "standard") -> list[tuple[float, float]]:
    """Where the mounting screws go, in the servo's own x and y."""
    s = servo(kind)
    along, across, _ = s["holes"]
    ys = [0.0] if across == 0 else [-across / 2, across / 2]
    return [(x, y) for x in (-along / 2, along / 2) for y in ys]
