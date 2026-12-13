"""A stand-in for the CAD kernel, for testing the build pipeline where the real one is not installed.

It only knows boxes lined up with the axes, which is enough to exercise every
check, file and picture the pipeline produces. It is never shipped or imported
outside the tests.
"""
import numpy as np

__version__ = "fake"


class V:
    def __init__(self, x, y, z):
        self.X, self.Y, self.Z = float(x), float(y), float(z)


class BB:
    def __init__(self, lo, hi):
        self.min, self.max = V(*lo), V(*hi)
        self.size = V(*(np.array(hi) - np.array(lo)))


class Align:
    CENTER, MIN, MAX = "c", "min", "max"


class Shape:
    wrapped = True
    label = ""
    color = None
    parent = None

    def __init__(self, boxes):
        self.boxes = [(np.array(lo, dtype=float), np.array(hi, dtype=float)) for lo, hi in boxes]

    def moved(self, d):
        return Shape([(lo + d, hi + d) for lo, hi in self.boxes])

    def tessellate(self, tol, ang=0.1):
        verts, tris = [], []
        quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
        for lo, hi in self.boxes:
            base = len(verts)
            verts += [V(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
            for q in quads:
                tris += [(base + q[0], base + q[1], base + q[2]), (base + q[0], base + q[2], base + q[3])]
        return verts, tris

    @property
    def volume(self):
        return float(sum(np.prod(hi - lo) for lo, hi in self.boxes))

    @property
    def is_valid(self):
        return True

    def solids(self):
        return [Shape([b]) for b in self.boxes]

    def bounding_box(self):
        return BB(np.min([b[0] for b in self.boxes], axis=0), np.max([b[1] for b in self.boxes], axis=0))

    def intersect(self, other):
        out = []
        for alo, ahi in self.boxes:
            for blo, bhi in other.boxes:
                lo, hi = np.maximum(alo, blo), np.minimum(ahi, bhi)
                if (hi > lo).all():
                    out.append((lo, hi))
        return Shape(out) if out else None

    def distance_to(self, other):
        best = np.inf
        for alo, ahi in self.boxes:
            for blo, bhi in other.boxes:
                gap = np.maximum(0, np.maximum(alo - bhi, blo - ahi))
                best = min(best, float(np.linalg.norm(gap)))
        return best

    def faces(self):
        return []


def Box(length, width, height, align=(Align.CENTER, Align.CENTER, Align.CENTER)):
    size = np.array([length, width, height], dtype=float)
    lo = np.array([{"c": -s / 2, "min": 0.0, "max": -s}[a] for s, a in zip(size, align)])
    return Shape([(lo, lo + size)])


class Pos:
    def __init__(self, x=0, y=0, z=0):
        self.d = np.array([x, y, z], dtype=float)

    def __mul__(self, shape):
        return shape.moved(self.d)


class Compound(Shape):
    def __init__(self, obj=None, children=None):
        kids = list(children or obj or [])
        super().__init__([b for k in kids for b in k.boxes])
        self.children = kids
        if children:
            for k in kids:
                k.parent = self


def export_step(shape, path):
    if shape.parent is not None:
        raise RuntimeError("Failed to write STEP file")
    with open(path, "w") as fh:
        fh.write(f"FAKE STEP {getattr(shape, 'label', '')} {len(shape.boxes)} boxes\n")
    return True
