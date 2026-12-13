"""The build pipeline end to end, against the stand-in kernel in tests/fake."""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "fake"))
sys.path.insert(0, os.path.join(HERE, ".."))

from jarvis_cad import cli  # noqa: E402
from jarvis_cad import mesh as M  # noqa: E402

MODEL = '''
from build123d import *
from jarvis_cad import part, fit, hardware

PARAMS = {"gap": {"value": 0.3, "note": "between tray and base"}, "tray_x": 0.0, "count": 2, "label": "a"}
LOW = (Align.CENTER, Align.CENTER, Align.MIN)

def build(p):
    base = Box(80, 60, 5, align=LOW)
    tray = Pos(p.tray_x, 0, 5 + p.gap) * Box(40, 30, 10, align=LOW)
    can = hardware.can("12oz")
    weight = Pos(0, 0, 15 + p.gap) * Box(20, 20, can["height"], align=LOW)
    return [part("base", base, print_up="+z"), part("tray", tray), part("weight", weight, kind="hardware")]

FITS = [fit("tray", "base", gap=(0.2, 0.5))]

def check(p, parts):
    return [("two of them", p.count == 2, f"count is {p.count}")]

STEPS = [{"title": "Base", "add": ["base"]}, {"title": "Tray", "add": ["tray"]}, {"title": "Weight", "add": ["weight"]}]
SECTIONS = [("y", 0.0)]
'''


def make(tmp, text=MODEL):
    folder = os.path.join(tmp, "Test Rig")
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, "model.py"), "w") as fh:
        fh.write(text)
    return folder


def test_passing_build_writes_everything():
    with tempfile.TemporaryDirectory() as tmp:
        folder = make(tmp)
        r = cli.build(folder)
        assert r["status"] == "passed", r["problems"]
        for f in ["out/test-rig.step", "out/test-rig.glb", "out/parts/base.step", "out/print/base.stl", "out/print/tray.stl", "out/report.json",
                  "renders/assembly.png", "renders/exploded.png", "renders/section_y_0.png", "renders/steps/step_03.png", "renders/parts/tray.png"]:
            assert os.path.exists(os.path.join(folder, f)), f
        assert not os.path.exists(os.path.join(folder, "out/print/weight.stl"))  # bought, not printed
        assert cli.build(folder)["status"] == "passed"                            # and again: nothing is left attached to an assembly
        stl = M.load(os.path.join(folder, "out/print/tray.stl"))
        assert abs(stl.volume - 12000) < 1 and abs(stl.bbox[0]).max() < 1e-6      # on the bed, at the origin
        assert r["checks"]["fits"][0]["gap"] == 0.3
        assert any("12oz" in w for w in r["warnings"])                            # catalogue size flagged
        base = next(p for p in r["parts"] if p["name"] == "base")
        assert base["print"]["up"] == "+z" and base["wall"]["thinnest"] == 5.0
        cli.print_report(r)
        assert cli.main(["build", folder, "--quick"]) == 0
        assert cli.main(["section", folder, "--axis", "z", "--at", "2", "--part", "base"]) == 0
        assert cli.main(["gap", "tray", "base", "--folder", folder]) == 0
        assert cli.main(["render", folder, "--section", "x=0", "--out", os.path.join(tmp, "v.png")]) == 0
        assert cli.main(["inspect", os.path.join(folder, "out/print/tray.stl")]) == 0
        assert cli.main(["compare", os.path.join(folder, "out/print/tray.stl"), os.path.join(folder, "out/print/tray.stl")]) == 0
        assert cli.main(["compare", os.path.join(folder, "out/print/tray.stl"), os.path.join(folder, "out/print/base.stl")]) == 1


def test_source_folder_layout_puts_deliverables_beside_it():
    with tempfile.TemporaryDirectory() as tmp:
        home = os.path.join(tmp, "Soda Dispenser")
        os.makedirs(os.path.join(home, "print"))
        with open(os.path.join(home, "print", "mine.stl"), "w") as fh:
            fh.write("the user's own file")
        source = make(home).replace("Test Rig", "source")
        os.rename(os.path.join(home, "Test Rig"), source)
        assert cli.main(["new", source]) == 0 and os.path.exists(os.path.join(home, "MODEL.md"))
        r = cli.build(home)                                   # commands are run from the model's folder
        assert r["status"] == "passed", r["problems"]
        assert cli.main(["params", home]) == 0 and cli.main(["gap", "tray", "base", "--folder", home]) == 0
        assert cli.main(["set", "gap=0.3", "--folder", home]) == 0 and os.path.exists(os.path.join(source, "params.json"))
        os.remove(os.path.join(source, "params.json"))
        for f in ["soda-dispenser.step", "soda-dispenser.glb", "print/tray.stl", "parts/tray.step", "renders/assembly.png", "renders/steps/step_01.png", "source/report.json"]:
            assert os.path.exists(os.path.join(home, f)), f
        assert sorted(f for f in os.listdir(source) if f != "__pycache__") == ["model.py", "report.json"]   # nothing else lands in the source
        assert not os.path.exists(os.path.join(home, "out"))
        # A part that goes away takes its files with it; the user's own file in the same folder stays.
        text = open(os.path.join(source, "model.py")).read().replace('part("tray", tray), ', "").replace('FITS = [fit("tray", "base", gap=(0.2, 0.5))]', "").replace('{"title": "Tray", "add": ["tray"]}, ', "")
        open(os.path.join(source, "model.py"), "w").write(text)
        r = cli.build(source)
        assert r["status"] == "passed", r["problems"]
        assert not os.path.exists(os.path.join(home, "print", "tray.stl")) and not os.path.exists(os.path.join(home, "parts", "tray.step"))
        assert os.path.exists(os.path.join(home, "print", "base.stl")) and os.path.exists(os.path.join(home, "print", "mine.stl"))
        cli.print_report(r)
        assert cli.main(["render", home, "--out", os.path.join(home, "renders", "close-up.png")]) == 0
        assert cli.main(["inspect", home]) == 0 and os.path.isdir(os.path.join(source, "work", "inspect"))
        assert sorted(f for f in os.listdir(home) if not f.startswith(".")) == ["MODEL.md", "parts", "print", "renders", "soda-dispenser.glb", "soda-dispenser.step", "source"]


def test_clash_bad_fit_and_failed_requirement_fail_the_build():
    with tempfile.TemporaryDirectory() as tmp:
        folder = make(tmp)
        r = cli.build(folder, {"gap": -2.0}, quick=True)
        assert r["status"] == "failed"
        text = " | ".join(r["problems"])
        assert "base and tray occupy the same space: 2400" in text, text
        assert "gap is 0 mm; it must be 0.2 to 0.5" in text, text
        r = cli.build(folder, {"gap": 3.0}, quick=True)
        assert any("gap is 3 mm" in p for p in r["problems"])
        r = cli.build(folder, {"count": 3}, quick=True)
        assert any("two of them: not met" in p for p in r["problems"])
        assert cli.main(["build", folder, "--set", "count=3", "--quick"]) == 1


def test_parameters_are_layered_and_checked():
    with tempfile.TemporaryDirectory() as tmp:
        folder = make(tmp)
        assert cli.main(["set", "gap=0.4", "--folder", folder]) == 0
        assert json.load(open(os.path.join(folder, "params.json"))) == {"gap": 0.4}
        r = cli.build(folder, quick=True)
        assert r["parameters"]["gap"] == {"default": 0.3, "from": "params.json", "note": "between tray and base", "value": 0.4}
        assert cli.build(folder, {"gap": 0.25}, quick=True)["parameters"]["gap"]["from"] == "this run"
        assert cli.main(["set", "nope=1", "--folder", folder]) == 2
        assert cli.main(["set", "gap=wide", "--folder", folder]) == 2
        assert cli.main(["set", "count=2.5", "--folder", folder]) == 2
        assert json.load(open(os.path.join(folder, "params.json"))) == {"gap": 0.4}
        assert cli.main(["set", "--reset", "gap", "--folder", folder]) == 0
        assert cli.main(["params", folder]) == 0


def test_model_mistakes_are_explained():
    with tempfile.TemporaryDirectory() as tmp:
        folder = make(tmp, "from build123d import *\nPARAMS = {}\ndef build(p):\n    x = Box(1, 1, 1)\n    return undefined_name\n")
        assert cli.main(["build", folder]) == 2
        folder = make(tmp, "from build123d import *\nfrom jarvis_cad import part\ndef build(p):\n    return [part('a', Box(300, 10, 10)), part('a2', Pos(0, 0, 50) * Box(5, 5, 5))]\n")
        r = cli.build(folder, quick=True)
        assert any("does not fit" in p for p in r["problems"]), r["problems"]
        folder = make(tmp, "from build123d import *\nfrom jarvis_cad import part\ndef build(p):\n    return [part('two', [Box(5, 5, 5), Pos(20, 0, 0) * Box(5, 5, 5)])]\n")
        r = cli.build(folder, quick=True)
        assert any("separate pieces" in p for p in r["problems"]), r["problems"]


def test_new_scaffolds_without_overwriting():
    with tempfile.TemporaryDirectory() as tmp:
        folder = os.path.join(tmp, "m")
        assert cli.main(["new", folder]) == 0
        with open(os.path.join(folder, "model.py"), "a") as fh:
            fh.write("# mine\n")
        assert cli.main(["new", folder]) == 0
        assert open(os.path.join(folder, "model.py")).read().endswith("# mine\n")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
