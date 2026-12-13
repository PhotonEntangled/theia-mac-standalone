"""Starter model: a small box with a lid that drops into it. Replace it with the real thing.

Rules of the house (GUIDE.md has the rest):
  - every size that matters is a named parameter in PARAMS, in millimetres
  - build(p) returns the parts where they sit in the finished assembly
  - nothing is typed twice: derive sizes from parameters
  - the outside is one rounded body in two or three colours; the front faces -y
"""
from build123d import *

from jarvis_cad import fit, hardware, part, shapes

PARAMS = {
    "inner_length": {"value": 60.0, "note": "inside the box, along x"},
    "inner_width": {"value": 40.0, "note": "inside the box, along y"},
    "inner_height": {"value": 25.0, "note": "inside the box, floor to rim"},
    "wall": {"value": 2.0, "note": "walls, floor and lid"},
    "lip": {"value": 4.0, "note": "how far the lid's lip reaches down into the box"},
    "lid_gap": {"value": 0.25, "note": "clearance per side between the lid's lip and the box walls"},
    "corner": {"value": 4.0, "note": "radius of the upright outside corners"},
    "lid_lift": {"value": 0.0, "note": "how far the lid is raised; 0 is closed"},
}

LOW = (Align.CENTER, Align.CENTER, Align.MIN)  # centred in x and y, sitting on z = 0


def make_box(p):
    outer = shapes.rounded_box(p.inner_length + 2 * p.wall, p.inner_width + 2 * p.wall, p.inner_height + p.wall, p.corner)
    cavity = Pos(0, 0, p.wall) * Box(p.inner_length, p.inner_width, p.inner_height, align=LOW)
    return outer - cavity


def make_lid(p):
    top = p.inner_height + p.wall + p.lid_lift  # the rim of the box, or above it when the lid is lifted
    plate = Pos(0, 0, top) * shapes.rounded_box(p.inner_length + 2 * p.wall, p.inner_width + 2 * p.wall, p.wall, p.corner)
    lip_l = p.inner_length - 2 * p.lid_gap
    lip_w = p.inner_width - 2 * p.lid_gap
    ring = Box(lip_l, lip_w, p.lip, align=LOW) - Box(lip_l - 2 * p.wall, lip_w - 2 * p.wall, p.lip, align=LOW)
    return plate + Pos(0, 0, top - p.lip) * ring


def build(p):
    return [
        part("box", make_box(p), print_up="+z", color="graphite"),
        part("lid", make_lid(p), print_up="-z", color="orange", note="printed upside down, flat face on the bed"),
    ]


# Clearances that must hold, at the closest point between two parts: fit("a", "b", gap=(least, most)).
# The lid rests on the rim here, so its gap to the box is zero by design.
FITS = [fit("lid", "box", gap=(0.0, 0.0), note="the lid sits on the rim")]


def check(p, parts):
    """The requirements, as tests. Each entry: (what must be true, whether it is, the numbers)."""
    size = parts["box"].bounding_box().size
    return [
        ("box is the size asked for outside", abs(size.X - (p.inner_length + 2 * p.wall)) < 0.01, f"{size.X:.2f} mm long"),
        ("the lid's lip is shorter than the box is deep", p.lip < p.inner_height, f"lip {p.lip}, depth {p.inner_height}"),
    ]


# Build order, for the instruction pictures: each step adds parts to what is already together.
STEPS = [
    {"title": "Set the box down", "add": ["box"], "text": "Open side up."},
    {"title": "Drop the lid in", "add": ["lid"], "text": "The lip goes inside the walls."},
]

# Positions of anything that moves, as parameter values. Each is built, checked for collisions, and drawn beside the rest position.
POSES = {"lid lifting off": {"lid_lift": 3.0}}

# A cut drawn on every build; the first one is also the cutaway in the presentation pictures.
SECTIONS = [("x", 0.0)]

PRINTER = {"bed": [256, 256, 256], "nozzle": 0.4, "overhang": 45}
