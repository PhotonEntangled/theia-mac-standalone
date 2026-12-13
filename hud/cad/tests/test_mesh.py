"""Checks of the numpy side (no CAD kernel needed): python -m pytest cad/tests, or python cad/tests/test_mesh.py"""
import math
import os
import sys
import tempfile
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from jarvis_cad import mesh as M  # noqa: E402
from jarvis_cad import render as R  # noqa: E402


def box(sx, sy, sz, at=(0, 0, 0)):
    v = np.array([[x, y, z] for x in (0, sx) for y in (0, sy) for z in (0, sz)], dtype=float) + np.array(at)
    f = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
    return M.Mesh(v, np.array(f))


def plate_with_hole(sx=40.0, sy=30.0, sz=6.0, d=8.0, n=96):
    """A plate with a round hole through it along z, at its middle."""
    cx, cy, r = sx / 2, sy / 2, d / 2
    ang = np.linspace(0, 2 * math.pi, n, endpoint=False)
    # Outer rim, sampled around the square so it can be stitched to the circle.
    def rim(a):
        c, s = math.cos(a), math.sin(a)
        t = min((sx / 2) / abs(c) if abs(c) > 1e-12 else 1e18, (sy / 2) / abs(s) if abs(s) > 1e-12 else 1e18)
        return cx + c * t, cy + s * t
    outer = np.array([rim(a) for a in ang])
    inner = np.column_stack([cx + r * np.cos(ang), cy + r * np.sin(ang)])
    v = []
    for z in (0.0, sz):
        v += [[x, y, z] for x, y in outer] + [[x, y, z] for x, y in inner]
    v = np.array(v)
    ob, ib, ot, it = 0, n, 2 * n, 3 * n
    f = []
    for i in range(n):
        j = (i + 1) % n
        f += [[ot + i, ot + j, it + j], [ot + i, it + j, it + i]]          # top, facing +z
        f += [[ob + i, ib + j, ob + j], [ob + i, ib + i, ib + j]]          # bottom, facing -z
        f += [[ob + i, ob + j, ot + j], [ob + i, ot + j, ot + i]]          # outside wall
        f += [[ib + i, it + j, ib + j], [ib + i, it + i, it + j]]          # hole wall, facing the axis
    return M.Mesh(v, np.array(f))


def l_bracket(depth=20.0):
    """An L: a 40 x 4 foot with a 4 x 30 upright at one end, as one closed solid."""
    poly = [(0, 0), (40, 0), (40, 4), (4, 4), (4, 34), (0, 34)]  # in x, z
    n = len(poly)
    v = np.array([[x, 0.0, z] for x, z in poly] + [[x, depth, z] for x, z in poly])
    f = []
    for i in range(1, n - 1):
        f += [[0, i, i + 1], [n, n + i + 1, n + i]]
    for i in range(n):
        j = (i + 1) % n
        f += [[i, n + j, j], [i, n + i, n + j]]
    m = M.Mesh(v, np.array(f))
    if m.volume < 0:
        m = M.Mesh(v, m.f[:, ::-1])
    assert m.edge_report()["watertight"]
    return m


def test_box_measures():
    b = box(10, 20, 30, at=(5, 5, 5))
    assert np.allclose(b.size, [10, 20, 30])
    assert abs(b.volume - 6000) < 1e-6
    assert abs(b.area - 2 * (200 + 300 + 600)) < 1e-6
    assert np.allclose(b.centroid, [10, 15, 20])
    assert b.edge_report()["watertight"]
    assert b.components() == 1


def test_open_and_flipped_meshes_are_caught():
    b = box(10, 10, 10)
    holed = M.Mesh(b.v, b.f[1:])
    assert not holed.edge_report()["watertight"] and holed.edge_report()["open_edges"] == 3
    f = b.f.copy()
    f[0] = f[0][::-1]
    assert M.Mesh(b.v, f).edge_report()["flipped_edges"] > 0


def test_plate_with_hole():
    p = plate_with_hole()
    assert p.edge_report()["watertight"], p.edge_report()
    want = 40 * 30 * 6 - math.pi * 16 * 6
    assert abs(p.volume - want) / want < 0.002, (p.volume, want)
    s = M.section_summary(p, "z", 3.0)
    kinds = sorted(l["kind"] for l in s["loops"])
    assert kinds == ["hole", "outline"], s
    hole = next(l for l in s["loops"] if l["kind"] == "hole")
    assert abs(hole["circle_diameter"] - 8.0) < 0.02, hole
    assert np.allclose(hole["center"], [20, 15], atol=0.01)
    assert abs(s["material_area"] - p.volume / 6.0) < 0.01  # a prism: area x height = volume
    feats = M.round_features(p)
    holes = [f for f in feats if f["kind"] == "hole" and f["axis"] == "z"]
    assert len(holes) == 1 and abs(holes[0]["diameter"] - 8) < 0.02, feats
    assert holes[0]["from"] <= 0.3 and holes[0]["to"] >= 5.7


def test_stl_and_glb_round_trip():
    p = plate_with_hole()
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "plate.stl")
        M.write_stl(p, path)
        back = M.load(path)
        assert back.edge_report()["watertight"]
        assert abs(back.volume - p.volume) < 0.05
        ascii_path = os.path.join(d, "a.stl")
        with open(ascii_path, "w") as fh:
            fh.write("solid a\n")
            for t in box(1, 2, 3).tri:
                fh.write("facet normal 0 0 0\nouter loop\n" + "".join(f"vertex {x} {y} {z}\n" for x, y, z in t) + "endloop\nendfacet\n")
            fh.write("endsolid a\n")
        assert abs(M.load(ascii_path).volume - 6) < 1e-6
        glb = os.path.join(d, "a.glb")
        M.write_glb(R.colorize([p, box(5, 5, 5, at=(50, 0, 0))]), glb)
        import json, struct
        raw = open(glb, "rb").read()
        magic, version, total = struct.unpack("<4sII", raw[:12])
        assert magic == b"glTF" and version == 2 and total == len(raw)
        jlen = struct.unpack("<I", raw[12:16])[0]
        doc = json.loads(raw[20:20 + jlen])
        assert len(doc["meshes"]) == 2 and doc["buffers"][0]["byteLength"] == len(raw) - 20 - jlen - 8


def test_compare():
    a = plate_with_hole()
    same = M.compare(a, plate_with_hole())
    assert same["surface_distance"]["max"] < 1e-6, same
    bigger = M.compare(a, plate_with_hole(sz=8.0))
    assert abs(bigger["size_difference"][2] - 2.0) < 1e-6
    assert abs(bigger["surface_distance"]["max"] - 2.0) < 0.05, bigger
    assert abs(bigger["volume_difference_percent"] - 33.33) < 0.2


def test_wall_thickness():
    t = M.wall_thickness(box(40, 30, 2.0))
    assert abs(t["thinnest"] - 2.0) < 1e-6, t
    # Most of the surface is the two big faces, 2 mm apart.
    assert abs(t["typical"] - 2.0) < 1e-6


def test_print_directions():
    # An L bracket lying on its back prints clean; standing on the tip of one leg it overhangs.
    l = l_bracket()
    assert abs(l.volume - (160 + 120) * 20) < 1e-6
    flat = M.print_report(l, "+z")
    assert flat["overhang_area"] < 1e-6 and abs(flat["bed_contact_area"] - 800) < 1e-6
    tipped = M.print_report(l, "-z")
    assert tipped["overhang_area"] > 500, tipped
    best = M.best_print_direction(l)
    assert best[0]["overhang_area"] < 1e-6
    big = M.print_report(box(300, 10, 10), "+z")
    assert not big["fits_bed"]
    printed = M.as_printed(box(10, 20, 30, at=(5, 5, 5)), "+x")
    assert np.allclose(printed.bbox[0], 0) and np.allclose(printed.size, [30, 20, 10])
    assert abs(printed.volume - 6000) < 1e-6  # turned, not mirrored


def test_overlap_and_gap():
    a = box(20, 20, 20)
    assert M.inside(a, np.array([[10, 10, 10], [30, 10, 10], [10, 10, -1], [19.9, 19.9, 19.9]])).tolist() == [True, False, False, True]
    touching = M.overlap_probe(a, box(20, 20, 20, at=(20, 0, 0)))
    assert not touching["overlaps"], touching
    clash = M.overlap_probe(a, box(20, 20, 20, at=(18, 0, 0)))
    assert clash["overlaps"] and 18 <= clash["around"][0] <= 20, clash
    swallowed = M.overlap_probe(a, box(4, 4, 4, at=(8, 8, 8)))
    assert swallowed["overlaps"]
    assert not M.overlap_probe(plate_with_hole(), box(4, 4, 30, at=(18, 13, -10)))["overlaps"]  # a 4 mm peg through an 8 mm hole
    assert M.overlap_probe(plate_with_hole(), box(7, 7, 30, at=(16.5, 11.5, -10)))["overlaps"]  # a 7 mm square peg does not go
    g = M.gap_estimate(a, box(20, 20, 20, at=(20.5, 0, 0)))
    assert abs(g - 0.5) < 1e-6, g


def test_render():
    parts = [plate_with_hole(), box(10, 10, 20, at=(15, 10, 6))]
    parts[0].name, parts[1].name = "plate", "post"
    t0 = time.time()
    sheet = R.contact_sheet(parts, title="test")
    took = time.time() - t0
    assert sheet.size[0] == 1120
    arr = np.asarray(R.render_view(R.colorize(parts), "top", 300))
    # Looking down, the post covers the hole: the middle of the picture is the post's colour, not the background.
    mid = arr[150, 150].astype(int)
    assert abs(mid - np.array(R.BG)).sum() > 60, mid
    # Without the post, the hole shows the background through the plate.
    arr2 = np.asarray(R.render_view(R.colorize(parts[:1]), "top", 300))
    assert abs(arr2[150, 150].astype(int) - np.array(R.BG)).sum() < 12, arr2[150, 150]
    cut = np.asarray(R.render_view(R.colorize(parts), "front", 300, section=("y", 15.0)))
    assert cut.shape == (300, 300, 3)
    steps = R.step_images(parts, [{"title": "Plate", "add": ["plate"]}, {"title": "Post", "add": ["post"]}], size=240)
    assert len(steps) == 2
    ex = R.exploded(parts)
    assert ex[1].bbox[0][2] > parts[1].bbox[0][2]
    out = os.environ.get("CAD_TEST_OUT")
    if out:
        sheet.save(os.path.join(out, "sheet.png"))
        R.contact_sheet(parts, section=("y", 15.0), title="cut").save(os.path.join(out, "cut.png"))
        R.contact_sheet(ex, title="exploded").save(os.path.join(out, "exploded.png"))
    print(f"contact sheet in {took:.2f}s")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
