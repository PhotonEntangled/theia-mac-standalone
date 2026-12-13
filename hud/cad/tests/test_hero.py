"""The presentation pictures, the looks parts can be given, and poses, against the stand-in kernel."""
import os
import sys
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "fake"))
sys.path.insert(0, os.path.join(HERE, ".."))

from jarvis_cad import cli, hero, part  # noqa: E402
from jarvis_cad.mesh import Mesh  # noqa: E402


def box(lo, hi, name="box", **meta):
    c = np.array([[x, y, z] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])], dtype=float)
    q = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return Mesh(c, np.array([t for a, b, cc, d in q for t in ((a, b, cc), (a, cc, d))]), name, meta=meta)


def tube(r=10.0, h=30.0, n=48):
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    v = np.concatenate([np.c_[r * np.cos(a), r * np.sin(a), np.zeros(n)], np.c_[r * np.cos(a), r * np.sin(a), np.full(n, h)]])
    f = [t for i in range(n) for t in ((i, (i + 1) % n, n + i), ((i + 1) % n, n + (i + 1) % n, n + i))]
    return Mesh(v, np.array(f), "tube")


def test_normals_are_sharp_on_a_box_and_smooth_on_a_tube():
    b = box((0, 0, 0), (1, 2, 3))
    n = hero.corner_normals(b)
    assert np.allclose(n, np.repeat(b.normals()[:, None, :], 3, axis=1), atol=1e-9)      # every corner keeps its own face's normal
    t = tube()
    n = hero.corner_normals(t)
    radial = t.tri[:, :, :2] / np.linalg.norm(t.tri[:, :, :2], axis=2, keepdims=True)
    assert np.abs((n[:, :, :2] * radial).sum(axis=2)).min() > 0.999                        # along the radius, not the flat facet
    flat = np.abs((np.repeat(t.normals()[:, None, :2], 3, axis=1) * radial).sum(axis=2)).min()
    assert flat < 0.999


def test_colors_and_finishes_by_name():
    p = part("lid", object(), color="orange", finish="gloss")
    assert p.color == hero.COLORS["orange"] and p.finish == "gloss"
    assert part("x", object(), color=(255, 128, 0)).color == (1.0, 128 / 255, 0.0)
    for bad in ({"color": "mauve"}, {"finish": "shiny"}):
        try:
            part("x", object(), **bad)
            raise AssertionError("should have refused")
        except ValueError as err:
            assert '"x"' in str(err)


def test_dress_gives_a_family_one_tone_and_knows_bought_parts():
    ms = [box((0, 0, 0), (9, 9, 9), "hopper_upper"), box((0, 0, 0), (9, 9, 9), "hopper_lower"), box((0, 0, 0), (1, 1, 1), "gate"),
          box((0, 0, 0), (1, 1, 1), "can_1", kind="hardware"), box((0, 0, 0), (1, 1, 1), "front_window", kind="hardware"),
          box((0, 0, 0), (1, 1, 1), "knob", color=(0.1, 0.2, 0.3), finish="gloss")]
    d = {m.name: m for m in hero.dress(ms)}
    assert d["hopper_upper"].color == d["hopper_lower"].color != d["gate"].color
    assert d["can_1"].meta["finish"] == "metal" and d["front_window"].meta["finish"] == "clear"
    assert d["knob"].color == (0.1, 0.2, 0.3) and d["knob"].meta["finish"] == "gloss"


def test_picture_shows_the_part_its_shadow_and_the_cut_face():
    base = box((-40, -30, 0), (40, 30, 20), "base", color=(0.9, 0.2, 0.2))
    img = np.asarray(hero.render_hero([base], "front", (240, 300)), dtype=float)
    assert img.shape == (300, 240, 3)
    red = (img[:, :, 0] > img[:, :, 1] * 1.6)
    assert 0.03 < red.mean() < 0.6                                   # the part is there, and the camera framed it
    corner = img[:20, :20].mean()
    grey = (np.abs(img[:, :, 0] - img[:, :, 1]) < 12) & (img.mean(axis=2) < corner - 40)
    assert grey.mean() > 0.01                                        # something grey and darker than the backdrop lies beside it: its shadow
    # Cut in half and seen from the cut side, the opening is filled with the part's colour, not seen through.
    cut = np.asarray(hero.render_hero([base], "side", (240, 300), section=("x", 0.0)), dtype=float)
    cy, cx = np.argwhere(cut[:, :, 0] > cut[:, :, 1] * 1.6).mean(axis=0).astype(int)
    assert cut[cy, cx, 0] > cut[cy, cx, 1] * 1.6
    # A clear part leaves what is behind it visible.
    pane = box((-40, -40, 0), (40, -38, 40), "window", kind="hardware")
    seen = np.asarray(hero.render_hero([base, pane], "front", (240, 300)), dtype=float)
    assert (seen[:, :, 0] > seen[:, :, 1] * 1.4).mean() > 0.5 * red.mean()


MODEL = '''
from build123d import *
from jarvis_cad import part

PARAMS = {"slide": 0.0}
LOW = (Align.CENTER, Align.CENTER, Align.MIN)

def build(p):
    base = Box(80, 60, 5, align=LOW)
    post = Pos(30, 0, 5) * Box(10, 10, 30, align=LOW)
    slider = Pos(p.slide, 0, 5.5) * Box(20, 20, 10, align=LOW)
    return [part("base", base, color="graphite"), part("post", post, color="bone"),
            part("slider", slider, color="orange", finish="gloss"),
            part("window", Pos(0, -29, 6) * Box(60, 2, 30, align=LOW), kind="hardware", finish="clear")]

SECTIONS = [("x", 0.0)]
POSES = {"out": {"slide": %s}}
'''


def build_with(pose_at):
    tmp = tempfile.mkdtemp()
    folder = os.path.join(tmp, "Slider")
    os.makedirs(folder)
    with open(os.path.join(folder, "model.py"), "w") as fh:
        fh.write(MODEL % pose_at)
    return folder, cli.build(folder)


def test_build_draws_presentation_pictures_and_checks_poses():
    folder, r = build_with(8.0)
    assert r["status"] == "passed", r["problems"]
    for f in ["renders/hero.png", "renders/hero_back.png", "renders/hero_exploded.png", "renders/hero_cut.png", "renders/pose_out.png", "renders/mechanism.png"]:
        assert f in r["files"] and os.path.exists(os.path.join(folder, f)), f
    assert r["checks"]["poses"] == [{"name": "out", "set": {"slide": 8.0}, "clashes": 0, "pairs_checked": r["checks"]["poses"][0]["pairs_checked"]}]
    assert not [w for w in r["warnings"] if "presentation" in w or "faceted" in w], r["warnings"]
    quick = cli.build(folder, quick=True)
    assert "renders/hero.png" in quick["files"] and "renders/hero_back.png" not in quick["files"]


def test_a_pose_that_collides_fails_the_build():
    _, r = build_with(22.0)                                           # the slider runs into the post
    assert r["status"] == "failed"
    assert any(p.startswith('In pose "out": ') and "post" in p and "slider" in p for p in r["problems"]), r["problems"]


def test_a_broken_presentation_picture_is_only_a_warning(monkeypatch=None):
    keep = hero.render_hero
    hero.render_hero = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no"))
    try:
        _, r = build_with(8.0)
    finally:
        hero.render_hero = keep
    assert r["status"] == "passed" and any("presentation pictures" in w for w in r["warnings"])
