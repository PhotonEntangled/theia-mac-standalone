"""Shapes that make a design look finished, written so they cannot break a build.

Rounded corners are what separates a product from a jig, and they are also the
operation a CAD kernel fails at most. Everything here falls back to the plain
shape when the kernel refuses, so using them never costs a passing build.
"""
from __future__ import annotations


def _ok(shape, like=None) -> bool:
    try:
        if shape is None or not shape.is_valid or shape.volume <= 1e-6:
            return False
        if like is not None and len(shape.solids()) != len(like.solids()):
            return False
        return True
    except Exception:
        return False


def rounded_box(length: float, width: float, height: float, radius: float):
    """A box sitting on z = 0, centred in x and y, with its four upright corners rounded."""
    from build123d import Align, Box

    plain = Box(length, width, height, align=(Align.CENTER, Align.CENTER, Align.MIN))
    radius = min(float(radius), length / 2 - 0.01, width / 2 - 0.01)
    if radius <= 0.05:
        return plain
    try:
        from build123d import RectangleRounded, extrude

        made = extrude(RectangleRounded(length, width, radius), amount=height)
        return made if _ok(made) else plain
    except Exception:
        return plain


def shell_box(length: float, width: float, height: float, wall: float, radius: float = 0.0, floor: float | None = None):
    """An open-topped enclosure: outside length x width x height, rounded upright corners, walls and floor of the given thickness."""
    from build123d import Pos

    floor = wall if floor is None else floor
    outer = rounded_box(length, width, height, radius)
    inner = rounded_box(length - 2 * wall, width - 2 * wall, height, max(radius - wall, 0.0))
    return outer - Pos(0, 0, floor) * inner


def soften(shape, radius: float = 1.0, which: str = "upright"):
    """Rounds a solid's edges, and hands back the solid unchanged if that fails.

    which  "upright" for the edges that run along z (the safest, and what the eye notices most),
           "top" for the outline of the highest face, "all" for every edge.
    Falls back from a round to a bevel to nothing, so it is always safe to call last.
    """
    try:
        from build123d import Axis, chamfer, fillet

        if which == "upright":
            edges = shape.edges().filter_by(Axis.Z)
        elif which == "top":
            edges = shape.faces().sort_by(Axis.Z)[-1].edges()
        else:
            edges = shape.edges()
        if not len(edges):
            return shape
    except Exception:
        return shape
    for tool, amount in ((fillet, radius), (chamfer, radius), (fillet, radius / 2), (chamfer, radius / 2)):
        try:
            made = tool(edges, amount)
            if _ok(made, shape):
                return made
        except Exception:
            continue
    return shape
