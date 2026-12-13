"""What a model.py hands back: its parts, and the fits that must hold between them."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

KINDS = ("print", "hardware", "space")


@dataclass
class Part:
    name: str
    shape: Any
    kind: str = "print"
    print_up: str | None = None
    color: tuple | None = None
    material: str = "PLA"
    qty: int = 1
    note: str = ""
    overlaps: list = field(default_factory=list)
    finish: str = ""


def part(name: str, shape: Any, kind: str = "print", print_up: str | None = None, color: tuple | str | None = None,
         material: str = "PLA", qty: int = 1, note: str = "", overlaps: list | tuple = (), finish: str = "") -> Part:
    """One part of the model, placed where it sits in the finished assembly.

    kind      "print" for something to be made, "hardware" for a bought item (a servo, a can, a screw),
              "space" for room that must stay empty (the path a can falls through, the sweep of an arm).
    print_up  which of the part's directions should point at the ceiling on the printer: "+z", "-x", …
              Leave it out and the build picks the direction that needs the least support.
    overlaps  names of parts this one is allowed to intersect (a self-tapping screw biting into a boss).
    color     a name from looks.COLORS ("graphite", "bone", "orange", …) or (r, g, b) from 0 to 1.
    finish    how it looks in the pictures: "plastic" (the default for printed parts), "matte", "gloss",
              "metal", "rubber", or "clear" for something you see through (an acrylic window).
    """
    from .looks import FINISHES, color_of

    if kind not in KINDS:
        raise ValueError(f'part "{name}": kind must be one of {", ".join(KINDS)}, not "{kind}".')
    finish = str(finish or "").strip().lower()
    if finish and finish not in FINISHES:
        raise ValueError(f'part "{name}": finish must be one of {", ".join(FINISHES)}, not "{finish}".')
    try:
        rgb = color_of(color) if color is not None and color != () else None
    except ValueError as err:
        raise ValueError(f'part "{name}": {err}') from None
    return Part(str(name), shape, kind, print_up, rgb, material, int(qty), note, list(overlaps), finish)


def fit(a: str, b: str, gap: tuple[float, float], note: str = "") -> dict:
    """The clearance that must hold between two parts: gap=(least, most) in mm, measured at their closest point."""
    lo, hi = float(gap[0]), float(gap[1])
    if lo > hi:
        raise ValueError(f"fit {a}/{b}: the least gap ({lo}) is larger than the most ({hi}).")
    return {"a": a, "b": b, "min": lo, "max": hi, "note": note}
