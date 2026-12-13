"""Colours and finishes parts can be given, by name."""
from __future__ import annotations

# As they look on screen. A model reads as one object when its parts share two or three of these.
COLORS = {
    "graphite": (0.43, 0.45, 0.47), "charcoal": (0.52, 0.53, 0.56), "slate": (0.61, 0.66, 0.72),
    "bone": (0.93, 0.93, 0.91), "white": (0.97, 0.97, 0.96), "silver": (0.86, 0.87, 0.88),
    "orange": (0.98, 0.67, 0.32), "red": (0.90, 0.41, 0.43), "yellow": (0.97, 0.86, 0.35),
    "green": (0.43, 0.79, 0.60), "teal": (0.26, 0.73, 0.74), "blue": (0.38, 0.67, 0.89),
    "navy": (0.35, 0.46, 0.61), "black": (0.26, 0.26, 0.28), "clear": (0.90, 0.96, 0.98),
}

# finish: (how strongly it shines, how tight the highlight is, how much it mirrors the sky)
FINISHES = {
    "plastic": (0.25, 40.0, 0.30),
    "matte": (0.06, 12.0, 0.10),
    "gloss": (0.55, 110.0, 0.55),
    "metal": (0.75, 85.0, 0.90),
    "rubber": (0.04, 8.0, 0.05),
    "clear": (0.9, 200.0, 1.0),
}


def color_of(value) -> tuple | None:
    """A colour given as a name from COLORS, or as three numbers (0 to 1, or 0 to 255)."""
    if value is None:
        return None
    if isinstance(value, str):
        key = value.strip().lower()
        if key not in COLORS:
            raise ValueError(f'No colour "{value}". Known: {", ".join(COLORS)}; or give (r, g, b) from 0 to 1.')
        return COLORS[key]
    c = tuple(float(x) for x in value)[:3]
    if len(c) != 3:
        raise ValueError("A colour is a name or three numbers from 0 to 1.")
    return tuple(x / 255.0 for x in c) if max(c) > 1.0 else c
