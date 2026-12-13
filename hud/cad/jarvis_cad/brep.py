"""The CAD kernel side: running a model.py, turning its solids into meshes, exact checks, STEP files.

Everything that touches build123d is in this one file, behind small functions,
so a change in that library is fixed in one place.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import traceback
import types

import numpy as np

from .mesh import Mesh
from .model import Part

FINE = (0.02, 0.15)     # linear (mm) and angular (rad) tolerance for files that get printed
COARSE = (0.12, 0.35)   # for pictures and checks


class ModelError(Exception):
    """The model.py could not be run or handed back something unusable. The message is for the modeler to act on."""


def kernel_version() -> str:
    import build123d

    return getattr(build123d, "__version__", "unknown")


# ── shapes ──────────────────────────────────────────────────────────────────

def as_shape(obj):
    """Accepts what people naturally return: a solid, a builder, or a list of solids."""
    if obj is None:
        raise ModelError("a part's shape is None. A function probably forgot to return its result.")
    if hasattr(obj, "wrapped"):
        return obj
    for attr in ("part", "sketch", "line"):  # BuildPart and friends
        inner = getattr(obj, attr, None)
        if inner is not None and hasattr(inner, "wrapped"):
            if attr != "part":
                raise ModelError("a part is a 2D sketch or a line, not a solid. Extrude it first.")
            return inner
    if isinstance(obj, (list, tuple)):
        from build123d import Compound

        return Compound([as_shape(o) for o in obj])
    raise ModelError(f"a part's shape is a {type(obj).__name__}, which is not a solid.")


def tessellate(shape, quality=COARSE) -> Mesh:
    verts, tris = shape.tessellate(quality[0], quality[1])
    v = np.array([[p.X, p.Y, p.Z] for p in verts], dtype=np.float64).reshape(-1, 3)
    f = np.array(tris, dtype=np.int64).reshape(-1, 3)
    return Mesh(v, f).welded(1e-5)


def is_valid(shape) -> bool:
    v = getattr(shape, "is_valid", True)
    return bool(v() if callable(v) else v)


def volume(shape) -> float:
    return float(getattr(shape, "volume", 0.0) or 0.0)


def solid_count(shape) -> int:
    try:
        return len(shape.solids())
    except Exception:
        return 1


def bounds(shape) -> tuple[list, list]:
    bb = shape.bounding_box()
    return [bb.min.X, bb.min.Y, bb.min.Z], [bb.max.X, bb.max.Y, bb.max.Z]


def overlap_volume(a, b) -> float | None:
    """The volume two solids share, exactly. None when the kernel could not work it out."""
    try:
        common = a.intersect(b)
    except Exception:
        try:
            common = a & b
        except Exception:
            return None
    if common is None:
        return 0.0
    try:
        if isinstance(common, (list, tuple)):
            return float(sum(volume(c) for c in common))
        return volume(common)
    except Exception:
        return None


def min_distance(a, b) -> float | None:
    """The smallest gap between two solids, exactly. None when the kernel could not work it out."""
    for name in ("distance_to", "distance"):
        fn = getattr(a, name, None)
        if fn is None:
            continue
        try:
            return float(fn(b))
        except Exception:
            continue
    return None


def face_features(shape) -> dict:
    """What an exact solid is made of: its cylinders (holes, pins, bosses) by diameter, and its flat faces."""
    cylinders: dict[float, dict] = {}
    planes = other = 0
    try:
        faces = list(shape.faces())
    except Exception:
        return {}
    for f in faces:
        kind = str(getattr(f, "geom_type", "")).split(".")[-1].upper()
        if kind == "PLANE":
            planes += 1
        elif kind == "CYLINDER":
            try:
                r = float(f.radius)
            except Exception:
                other += 1
                continue
            d = round(2 * r, 3)
            item = cylinders.setdefault(d, {"diameter": d, "faces": 0, "area": 0.0})
            item["faces"] += 1
            item["area"] = round(item["area"] + float(getattr(f, "area", 0.0) or 0.0), 2)
        else:
            other += 1
    return {
        "faces": len(faces),
        "flat_faces": planes,
        "curved_faces_other": other,
        "cylinders": sorted(cylinders.values(), key=lambda c: c["diameter"]),
    }


def read_cad(path: str):
    """Opens a STEP or BREP file as exact geometry."""
    ext = os.path.splitext(path)[1].lower()
    if ext in (".step", ".stp"):
        from build123d import import_step

        return import_step(path)
    if ext == ".brep":
        from build123d import import_brep

        return import_brep(path)
    raise ModelError(f"{ext} is not an exact CAD file. Exact files are .step, .stp or .brep.")


def _labelled_copy(p: Part):
    """A copy of a part's solid carrying its name and colour, for writing out.

    Always a copy: putting a solid into an assembly makes it that assembly's child,
    and the kernel then refuses to write it on its own. The model's own solids are
    never touched.
    """
    import copy

    s = copy.copy(p.shape)
    try:
        s.label = p.name
    except Exception:
        pass
    if p.color:
        try:
            from build123d import Color

            s.color = Color(*p.color[:3])
        except Exception:
            pass
    return s


def write_step(parts: list[Part], path: str, name: str) -> None:
    """One STEP holding every part given, by name, placed as assembled. Opens as an assembly in any CAD program."""
    from build123d import Compound, export_step

    kids = [_labelled_copy(p) for p in parts]
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    if len(kids) == 1:
        export_step(kids[0], path)
        return
    try:
        asm = Compound(children=kids)
        asm.label = name
        export_step(asm, path)
    except Exception:
        # Without the named tree: every part still there and in place, as one body list.
        export_step(Compound([_labelled_copy(p) for p in parts]), path)


# ── running a model.py ──────────────────────────────────────────────────────

def _plain(value):
    return value["value"] if isinstance(value, dict) and "value" in value else value


def read_params(module, folder: str, overrides: dict | None = None) -> tuple[dict, dict]:
    """The model's parameters: its own defaults, then params.json, then anything given for this one run.

    Returns the values and, for each, where it came from and any note the model wrote about it.
    """
    declared = getattr(module, "PARAMS", {}) or {}
    if not isinstance(declared, dict):
        raise ModelError("PARAMS must be a dict of name: value (or name: {'value': …, 'note': …}).")
    values = {k: _plain(v) for k, v in declared.items()}
    info = {k: {"default": _plain(v), "from": "default", **({kk: vv for kk, vv in v.items() if kk != "value"} if isinstance(v, dict) else {})} for k, v in declared.items()}
    saved = {}
    file = os.path.join(folder, "params.json")
    if os.path.exists(file):
        try:
            with open(file) as fh:
                saved = json.load(fh)
        except Exception as err:
            raise ModelError(f"params.json is not valid JSON: {err}")
    for source, layer in (("params.json", saved), ("this run", overrides or {})):
        for k, v in layer.items():
            if k not in values:
                raise ModelError(f'"{k}" ({source}) is not a parameter of this model. Its parameters: {", ".join(values) or "none"}.')
            want = type(values[k])
            if isinstance(values[k], bool):
                if not isinstance(v, bool):
                    raise ModelError(f'"{k}" must be true or false.')
            elif isinstance(values[k], (int, float)) and not isinstance(v, (int, float)):
                raise ModelError(f'"{k}" must be a number, not {v!r}.')
            elif isinstance(values[k], int) and not isinstance(values[k], bool) and isinstance(v, float) and v != int(v):
                raise ModelError(f'"{k}" is a whole number in this model; {v} is not.')
            values[k] = want(v) if isinstance(values[k], (int, float)) and not isinstance(values[k], bool) else v
            info[k]["from"] = source
    for k in info:
        info[k]["value"] = values[k]
    return values, info


def load_module(folder: str):
    file = os.path.join(folder, "model.py")
    if not os.path.exists(file):
        raise ModelError(f"There is no model.py in {folder}.")
    name = f"jarvis_model_{abs(hash(os.path.abspath(file)))}"
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    sys.path.insert(0, os.path.abspath(folder))
    try:
        spec.loader.exec_module(module)
    except ModelError:
        raise
    except Exception:
        raise ModelError("model.py failed while loading:\n" + _short_trace(file))
    finally:
        sys.path.pop(0)
    return module


def _short_trace(file: str) -> str:
    """The traceback, cut down to the frames inside the model itself."""
    etype, err, tb = sys.exc_info()
    frames = traceback.extract_tb(tb)
    mine = [f for f in frames if os.path.abspath(f.filename) == os.path.abspath(file)]
    lines = [f"  line {f.lineno}, in {f.name}: {f.line}" for f in (mine or frames[-3:])]
    return "\n".join(lines + [f"  {etype.__name__}: {err}"])


def run_model(folder: str, overrides: dict | None = None):
    """Runs model.py and returns (module, parts, parameter info)."""
    from . import hardware

    hardware.USED_NOMINAL.clear()
    module = load_module(folder)
    build = getattr(module, "build", None)
    if not callable(build):
        raise ModelError("model.py has no build(p) function.")
    values, info = read_params(module, folder, overrides)
    p = types.SimpleNamespace(**values)
    file = os.path.join(folder, "model.py")
    try:
        made = build(p)
    except ModelError:
        raise
    except Exception:
        raise ModelError("build(p) failed:\n" + _short_trace(file))
    if isinstance(made, dict):
        made = [v if isinstance(v, Part) else Part(str(k), v) for k, v in made.items()]
    elif isinstance(made, Part):
        made = [made]
    elif hasattr(made, "wrapped") or hasattr(made, "part"):
        made = [Part(os.path.basename(os.path.abspath(folder)) or "part", made)]
    if not isinstance(made, (list, tuple)) or not made:
        raise ModelError("build(p) must return a list of part(...) entries (or a dict of name: solid).")
    parts: list[Part] = []
    seen = set()
    for item in made:
        if not isinstance(item, Part):
            raise ModelError("build(p) returned something that is not a part(...). Wrap each solid: part('lid', lid).")
        if item.name in seen:
            raise ModelError(f'two parts are both called "{item.name}". Names must be unique (use qty= for copies that share a file).')
        seen.add(item.name)
        try:
            item.shape = as_shape(item.shape)
        except ModelError as err:
            raise ModelError(f'part "{item.name}": {err}')
        parts.append(item)
    return module, parts, info
