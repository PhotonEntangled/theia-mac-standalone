"""The commands: python cad.py <command>. See GUIDE.md for how they fit together."""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import time

from . import mesh as M

HERE = os.path.dirname(os.path.abspath(__file__))
DENSITY = {"PLA": 1.24, "PETG": 1.27, "ABS": 1.04, "ASA": 1.07, "TPU": 1.21, "PC": 1.20, "NYLON": 1.14, "RESIN": 1.15}
OVERLAP_TOLERANCE = 0.5  # mm³ two parts may share before it counts as a clash (rounding in the kernel)
HERO_QUALITY = (0.04, 0.18)  # linear (mm) and angular (rad) tolerance for the pictures people are shown
CUT_VIEW = {"x": "side", "y": "back", "z": "top"}


def _clashes(parts, meshes, allowed, where: str = "") -> tuple[list[str], list[str], int]:
    """Every pair of parts that occupy the same space, unless the model says the pair is meant to."""
    from . import brep

    problems, warnings, checked = [], [], 0
    live = [p for p in parts if p.name in meshes and len(meshes[p.name].f)]
    for i, a in enumerate(live):
        alo, ahi = meshes[a.name].bbox
        for b in live[i + 1:]:
            blo, bhi = meshes[b.name].bbox
            if (alo > bhi + 0.01).any() or (blo > ahi + 0.01).any():
                continue
            checked += 1
            if frozenset((a.name, b.name)) in allowed:
                continue
            vol = brep.overlap_volume(a.shape, b.shape)
            if vol is not None and vol <= OVERLAP_TOLERANCE:
                continue
            probe = M.overlap_probe(meshes[a.name], meshes[b.name])
            spot = f" around ({dims(probe['around'])})" if probe.get("overlaps") else ""
            if vol is None:
                if probe["overlaps"]:
                    problems.append(f"{where}{a.name} and {b.name} occupy the same space{spot}.")
                else:
                    warnings.append(f"{where}{a.name} and {b.name}: the exact overlap check failed; a sampled check found no clash.")
            else:
                problems.append(f"{where}{a.name} and {b.name} occupy the same space: {fmt(vol)} mm³{spot}. Move one, cut clearance, or list the pair in overlaps= if it is meant (a screw in its boss).")
    return problems, warnings, checked


def _allowed(module, parts) -> set:
    allowed = {frozenset(pair) for pair in (getattr(module, "ALLOW_OVERLAP", None) or [])}
    for p in parts:
        for other in p.overlaps:
            allowed.add(frozenset((p.name, other)))
    return allowed


def _dress_meta(m: M.Mesh, p) -> M.Mesh:
    m.name = p.name
    m.meta["kind"] = p.kind
    if p.color:
        m.meta["color"] = p.color
    if getattr(p, "finish", ""):
        m.meta["finish"] = p.finish
    return m


def _show_meshes(parts, fallback: dict | None = None, fine: bool = True) -> list[M.Mesh]:
    """The parts as they are drawn for people: finely faceted, each knowing its colour and finish. Empty room is left out."""
    from . import brep

    out = []
    for p in parts:
        if p.kind == "space":
            continue
        m = None
        if fine:
            try:
                m = brep.tessellate(p.shape, HERO_QUALITY)
            except Exception:
                m = None
        if m is None or not len(m.f):
            base = (fallback or {}).get(p.name)
            if base is None:
                try:
                    base = brep.tessellate(p.shape)
                except Exception:
                    continue
            m = M.Mesh(base.v, base.f, p.name, base.color, dict(base.meta))
        out.append(_dress_meta(m, p))
    return out


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "model"


def fmt(x: float) -> str:
    return f"{x:.1f}" if abs(x) >= 100 else f"{x:.2f}".rstrip("0").rstrip(".")


def dims(v) -> str:
    return " x ".join(fmt(float(x)) for x in v)


def parse_sets(pairs: list[str]) -> dict:
    out = {}
    for item in pairs or []:
        if "=" not in item:
            raise SystemExit(f'"{item}" is not name=value.')
        k, v = item.split("=", 1)
        try:
            out[k.strip()] = json.loads(v)
        except Exception:
            out[k.strip()] = v
    return out


def parse_section(text: str | None):
    if not text:
        return None
    m = re.fullmatch(r"\s*([xyzXYZ])\s*=\s*(-?[\d.]+)\s*", text)
    if not m:
        raise SystemExit(f'A cut is written like x=12.5, not "{text}".')
    return m.group(1).lower(), float(m.group(2))


# ── build ───────────────────────────────────────────────────────────────────

def source_of(folder: str) -> str:
    """The folder that holds model.py. Commands are run from the model's folder, where the source is one level down in source/."""
    folder = os.path.abspath(folder)
    inner = os.path.join(folder, "source")
    if not os.path.isfile(os.path.join(folder, "model.py")) and os.path.isdir(inner):
        return inner
    return folder


class Layout:
    """Where a model's files go.

    A model's source lives in a folder called `source`. What people open goes
    beside it, one level up, where it is seen first:

        <model>/<name>.step  <name>.glb     the whole thing
        <model>/print/                      one STL per printed part, ready to slice
        <model>/parts/                      one STEP per printed part
        <model>/renders/                    pictures
        <model>/MODEL.md                    what was asked for and decided
        <model>/source/                     model.py, params.json, report.json, reference/, working files

    A model.py in a folder not called `source` (older models) keeps everything
    inside that folder, under out/ and renders/.
    """

    def __init__(self, folder: str):
        self.source = source_of(folder)
        self.split = os.path.basename(self.source).lower() == "source"
        self.base = os.path.dirname(self.source) if self.split else self.source
        self.name = slug(os.path.basename(self.base))
        top = self.base if self.split else os.path.join(self.base, "out")
        self.top = top
        self.parts = os.path.join(top, "parts")
        self.print = os.path.join(top, "print")
        self.renders = os.path.join(self.base, "renders")
        self.report = os.path.join(self.source if self.split else top, "report.json")
        self.notes = os.path.join(self.base, "MODEL.md")

    def rel(self, path: str) -> str:
        return os.path.relpath(path, self.base).replace(os.sep, "/")


def _previous_files(layout: Layout) -> set[str]:
    try:
        with open(layout.report) as fh:
            saved = json.load(fh)
            return set(saved.get("files") or []) | set(saved.get("kept_files") or [])
    except Exception:
        return set()


def build(folder: str, overrides: dict | None = None, quick: bool = False, pictures: bool = True) -> dict:
    """Runs the model, measures and checks every part, and writes the files and pictures. Returns the report."""
    from . import brep, hardware, render

    t0 = time.time()
    layout = Layout(folder)
    folder = layout.source
    name = layout.name
    module, parts, params = brep.run_model(folder, overrides)
    printer = {"bed": [256, 256, 256], "nozzle": 0.4, "overhang": 45, **(getattr(module, "PRINTER", None) or {})}
    bed = tuple(float(x) for x in printer["bed"])
    min_wall = float(printer.get("min_wall", 2 * float(printer["nozzle"])))

    problems: list[str] = []
    warnings: list[str] = []
    rows: list[dict] = []
    meshes: dict[str, M.Mesh] = {}

    for p in parts:
        row: dict = {"name": p.name, "kind": p.kind, "qty": p.qty}
        if p.note:
            row["note"] = p.note
        try:
            m = brep.tessellate(p.shape)
        except Exception as err:
            problems.append(f'{p.name}: could not be turned into a surface ({err}). The solid is probably broken.')
            rows.append(row)
            continue
        _dress_meta(m, p)
        meshes[p.name] = m
        vol = brep.volume(p.shape)
        lo, hi = m.bbox
        row.update(size=[round(float(x), 3) for x in hi - lo], min=[round(float(x), 3) for x in lo], max=[round(float(x), 3) for x in hi], volume_mm3=round(vol, 1))
        if not len(m.f) or vol <= 1e-6:
            problems.append(f"{p.name}: is empty. A cut probably removed everything, or a sketch was never extruded.")
            rows.append(row)
            continue
        if not brep.is_valid(p.shape):
            problems.append(f"{p.name}: the solid is broken (the kernel calls it invalid). A fillet, shell or cut usually did it; rebuild that step more simply.")
        if p.kind == "print":
            bodies = brep.solid_count(p.shape)
            pieces = m.components()
            if max(bodies, 1) > 1 or pieces > 1:
                problems.append(f"{p.name}: is {max(bodies, pieces)} separate pieces. A printed part must be one piece: join them, or make them separate parts.")
            edges = m.edge_report()
            if not edges["watertight"]:
                warnings.append(f"{p.name}: its surface has gaps ({edges['open_edges']} open edges). Slicers may refuse it.")
            ranked = M.best_print_direction(m, float(printer["overhang"]), bed)
            up = (p.print_up or ranked[0]["up"]).lower()
            if up not in M.UPS:
                problems.append(f'{p.name}: print_up "{p.print_up}" is not one of +z -z +x -x +y -y.')
                up = ranked[0]["up"]
            pr = M.print_report(m, up, float(printer["overhang"]), bed)
            row["print"] = {**pr, "chosen_by": "model" if p.print_up else "build"}
            if not pr["fits_bed"]:
                problems.append(f"{p.name}: is {dims(pr['size'])} mm printed {up}-up and does not fit the {dims(bed)} mm printer. Split it, or turn it.")
            if pr["overhang_area"] > 30:
                better = ranked[0]
                hint = f" Printed {better['up']}-up it would need {fmt(better['overhang_area'])} mm²." if better["up"] != up and better["overhang_area"] < pr["overhang_area"] * 0.6 else ""
                warnings.append(f"{p.name}: {fmt(pr['overhang_area'])} mm² overhangs more than {printer['overhang']}° printed {up}-up and needs support.{hint}")
            if pr["bed_contact_area"] < 20:
                warnings.append(f"{p.name}: only {fmt(pr['bed_contact_area'])} mm² touches the bed printed {up}-up. It may come loose; give it a flat face or a brim.")
            if not quick:
                wt = M.wall_thickness(m)
                row["wall"] = wt
                if wt.get("samples") and wt["thinnest"] < min_wall - 1e-6:
                    warnings.append(f"{p.name}: is as thin as {fmt(wt['thinnest'])} mm near ({dims(wt['thinnest_at'])}); under {fmt(min_wall)} mm prints weak or not at all. Cut a section there to look.")
            dens = DENSITY.get(p.material.upper(), 1.24)
            row["material"] = p.material
            row["mass_g_solid"] = round(vol / 1000 * dens, 1)
        rows.append(row)

    # Parts must not occupy the same space, unless the model says a pair is meant to.
    allowed = _allowed(module, parts)
    found, warned, pair_checks = _clashes(parts, meshes, allowed)
    problems += found
    warnings += warned

    # The same again with the mechanism moved: POSES = {"dispensing": {"gate_angle": 110}} builds the model at each and checks it.
    poses_out, pose_parts = [], {}
    for pose_name, values in (getattr(module, "POSES", None) or {}).items() if not quick else []:
        entry = {"name": str(pose_name), "set": dict(values)}
        try:
            _, moved, _ = brep.run_model(folder, {**(overrides or {}), **dict(values)})
            moved_meshes = {}
            for p in moved:
                try:
                    moved_meshes[p.name] = _dress_meta(brep.tessellate(p.shape), p)
                except Exception as err:
                    problems.append(f'In pose "{pose_name}": {p.name} could not be turned into a surface ({err}).')
            found, warned, n = _clashes(moved, moved_meshes, _allowed(module, moved), where=f'In pose "{pose_name}": ')
            problems += found
            warnings += warned
            pair_checks += n
            entry.update(clashes=len(found), pairs_checked=n)
            pose_parts[str(pose_name)] = (moved, moved_meshes)
        except brep.ModelError as err:
            problems.append(f'Pose "{pose_name}" could not be built: {err}')
            entry.update(error=str(err))
        poses_out.append(entry)

    fits_out = []
    by_name = {p.name: p for p in parts}
    for f in getattr(module, "FITS", None) or []:
        a, b = by_name.get(f["a"]), by_name.get(f["b"])
        if not a or not b:
            problems.append(f'FITS names a part that does not exist: {f["a"]} / {f["b"]}.')
            continue
        d = brep.min_distance(a.shape, b.shape)
        exact = d is not None
        if d is None and a.name in meshes and b.name in meshes:
            d = M.gap_estimate(meshes[a.name], meshes[b.name])
        ok = d is not None and f["min"] - 1e-6 <= d <= f["max"] + (1e-6 if exact else 0.15)
        fits_out.append({**f, "gap": None if d is None else round(d, 3), "exact": exact, "ok": ok})
        if not ok:
            problems.append(f'{a.name} to {b.name}: the gap is {"unknown" if d is None else fmt(d)} mm; it must be {fmt(f["min"])} to {fmt(f["max"])} mm.{" " + f["note"] if f.get("note") else ""}')

    custom = []
    check = getattr(module, "check", None)
    if callable(check):
        import types

        values = types.SimpleNamespace(**{k: v["value"] for k, v in params.items()})
        try:
            results = check(values, {p.name: p.shape for p in parts}) or []
        except Exception as err:
            results = [("check() itself", False, f"it raised {type(err).__name__}: {err}")]
        for item in results:
            label, ok, detail = (list(item) + [""])[:3] if isinstance(item, (list, tuple)) else (item.get("name"), item.get("ok"), item.get("detail", ""))
            custom.append({"name": str(label), "ok": bool(ok), "detail": str(detail)})
            if not ok:
                problems.append(f"{label}: not met. {detail}".strip())

    for item in sorted(hardware.USED_NOMINAL):
        warnings.append(f"Uses catalogue sizes for {item}. Makers differ by tenths of a millimetre: measure the real one before printing.")

    # Files. Written even when checks fail, so the pictures can show what is wrong.
    out = layout.top
    pics = layout.renders
    for d in (out, layout.parts, layout.print, pics):
        os.makedirs(d, exist_ok=True)
    # Files are written over the old ones, never deleted and remade: a folder that is being
    # synced (iCloud, Dropbox) answers delete-then-create with "name 2" copies.
    before = _previous_files(layout)
    files: list[str] = []

    def wrote(path: str) -> None:
        files.append(layout.rel(path))

    ordered = [meshes[p.name] for p in parts if p.name in meshes]
    coloured = render.colorize(ordered)
    # Each file on its own, so one that fails is named and the rest are still written.
    for p in parts:
        if p.kind != "print":
            continue
        path = os.path.join(layout.parts, f"{slug(p.name)}.step")
        try:
            brep.write_step([p], path, p.name)
            wrote(path)
        except Exception as err:
            problems.append(f"{p.name}: its STEP file could not be written ({type(err).__name__}: {err}).")
    path = os.path.join(out, f"{name}.step")
    try:
        brep.write_step([p for p in parts if p.kind != "space"], path, name)
        wrote(path)
    except Exception as err:
        problems.append(f"The assembly STEP file could not be written ({type(err).__name__}: {err}).")
    for p, row in zip(parts, rows):
        if p.kind != "print" or "print" not in row:
            continue
        try:
            fine = brep.tessellate(p.shape, brep.FINE)
            path = os.path.join(layout.print, f"{slug(p.name)}.stl")
            M.write_stl(M.as_printed(fine, row["print"]["up"]), path)
            wrote(path)
        except Exception as err:
            problems.append(f"{p.name}: its STL could not be written: {err}")
    real = [m for m, p in zip(coloured, [q for q in parts if q.name in meshes]) if p.kind != "space"]
    shown: list[M.Mesh] = []
    if real:
        from . import hero

        # What people are shown (the turning model in Jarvis and the presentation pictures) is faceted finely and dressed in the parts' own looks.
        try:
            shown = hero.dress(_show_meshes([p for p in parts if p.name in meshes], meshes, fine=not quick))
        except Exception as err:
            warnings.append(f"The finely faceted meshes for the pictures could not be made ({type(err).__name__}: {err}); the plain ones were used.")
            shown = []
        path = os.path.join(out, f"{name}.glb")
        M.write_glb(shown or real, path)
        wrote(path)

    if pictures and coloured:
        title = f"{name}   {dims(_overall(real or coloured))} mm"
        path = os.path.join(pics, "assembly.png")
        render.contact_sheet(coloured, title=title).save(path)
        wrote(path)
        if len(real) > 1:
            path = os.path.join(pics, "exploded.png")
            offsets = getattr(module, "EXPLODE", None)
            render.contact_sheet(render.exploded(real, offsets=offsets), views=("iso", "iso_back"), title=f"{name}   exploded").save(path)
            wrote(path)
        for cut in getattr(module, "SECTIONS", None) or []:
            axis, at = str(cut[0]).lower(), float(cut[1])
            path = os.path.join(pics, f"section_{axis}_{fmt(at).replace('-', 'm').replace('.', '_')}.png")
            render.contact_sheet(coloured, section=(axis, at), title=f"{name}   cut at {axis} = {fmt(at)}").save(path)
            wrote(path)
        printable = [m for m, p in zip(coloured, [q for q in parts if q.name in meshes]) if p.kind == "print"]
        if not quick and 1 < len(printable) <= 24:
            os.makedirs(os.path.join(pics, "parts"), exist_ok=True)
            for m in printable:
                path = os.path.join(pics, "parts", f"{slug(m.name)}.png")
                render.contact_sheet([m], size=420, title=f"{m.name}   {dims(m.size)} mm", with_legend=False).save(path)
                wrote(path)
        steps = getattr(module, "STEPS", None) or []
        if steps and not quick:
            os.makedirs(os.path.join(pics, "steps"), exist_ok=True)
            missing = sorted({a for s in steps for a in s.get("add", [])} - set(meshes))
            if missing:
                problems.append(f"STEPS adds parts that do not exist: {', '.join(missing)}.")
            unplaced = [m.name for m in real if m.name not in {a for s in steps for a in s.get('add', [])}]
            if unplaced:
                warnings.append(f"STEPS never adds: {', '.join(unplaced)}.")
            for n, img in enumerate(render.step_images(real, steps), 1):
                path = os.path.join(pics, "steps", f"step_{n:02d}.png")
                img.save(path)
                wrote(path)

        # The pictures a person is shown. They never decide whether a build passes: a failure here is only a warning.
        if shown:
            try:
                for path in _hero_pictures(module, name, pics, shown, pose_parts, quick):
                    wrote(path)
            except Exception as err:
                warnings.append(f"The presentation pictures could not be drawn ({type(err).__name__}: {err}). The checking pictures are unaffected.")

    report = {
        "model": name,
        "status": "failed" if problems else "passed",
        "problems": problems,
        "warnings": warnings,
        "parameters": params,
        "overall_size": [round(float(x), 2) for x in _overall(real or coloured)] if coloured else None,
        "parts": rows,
        "checks": {"pairs_checked_for_overlap": pair_checks, "fits": fits_out, "custom": custom, "poses": poses_out},
        "steps": getattr(module, "STEPS", None) or [],
        "printer": printer,
        "files": files,
        "kernel": brep.kernel_version(),
        "seconds": round(time.time() - t0, 1),
    }
    # What an earlier full build wrote and this one did not (a part renamed or removed, a pose dropped) is cleared away.
    # Only files this tool wrote itself, as listed in its last report: nothing of the user's is touched.
    if not quick and pictures:
        for stale in before - set(files):
            target = os.path.normpath(os.path.join(layout.base, stale))
            if target.startswith(layout.base + os.sep) and os.path.isfile(target):
                try:
                    os.remove(target)
                except OSError:
                    pass
    else:
        # A quick build writes less. What the last full build wrote is still there, and still this tool's to clear later.
        report["kept_files"] = sorted(before - set(files))
    with open(layout.report, "w") as fh:
        json.dump(report, fh, indent=1, default=str)
    report["_layout"] = layout  # for the printed summary; not saved
    return report


def _hero_pictures(module, name: str, pics: str, shown: list[M.Mesh], pose_parts: dict, quick: bool) -> list[str]:
    """Draws renders/hero*.png, and the mechanism at rest beside each pose. Returns the paths written."""
    from . import hero, render

    cfg = dict(getattr(module, "HERO", None) or {})
    size = tuple(cfg.get("size", (1000, 1250)))
    if quick:
        size = (max(320, size[0] // 2), max(400, size[1] // 2))
    written = []

    def save(img, file):
        path = os.path.join(pics, file)
        img.save(path)
        written.append(path)

    save(hero.render_hero(shown, cfg.get("view", "front"), size), "hero.png")
    if quick:
        return written
    save(hero.render_hero(shown, cfg.get("back_view", "back"), size), "hero_back.png")
    if len(shown) > 1:
        save(hero.render_hero(render.exploded(shown, offsets=getattr(module, "EXPLODE", None)), cfg.get("view", "front"), size), "hero_exploded.png")
    cut = cfg.get("cut") or next(iter(getattr(module, "SECTIONS", None) or []), None)
    keep = cfg.get("keep_whole")
    cut_view = None
    if cut:
        cut = (str(cut[0]).lower(), float(cut[1]))
        cut_view = cfg.get("cut_view", CUT_VIEW[cut[0]])
        save(hero.render_hero(shown, cut_view, size, section=cut, keep_whole=keep), "hero_cut.png")
    if pose_parts:
        import numpy as np

        frame = (np.array([m.bbox[0] for m in shown]).min(axis=0), np.array([m.bbox[1] for m in shown]).max(axis=0))
        view = cut_view or cfg.get("view", "front")
        tiles = [hero.render_hero(shown, view, size, section=cut, keep_whole=keep, caption="at rest", frame=frame)]
        for pose_name, (moved, moved_meshes) in pose_parts.items():
            posed = hero.dress(_show_meshes([p for p in moved if p.name in moved_meshes], moved_meshes))
            tile = hero.render_hero(posed, view, size, section=cut, keep_whole=keep, caption=str(pose_name), frame=frame)
            save(tile, f"pose_{slug(str(pose_name))}.png")
            tiles.append(tile)
        save(hero.side_by_side(tiles), "mechanism.png")
    return written


def _overall(meshes: list[M.Mesh]):
    import numpy as np

    lo = np.array([m.bbox[0] for m in meshes]).min(axis=0)
    hi = np.array([m.bbox[1] for m in meshes]).max(axis=0)
    return hi - lo


def print_report(r: dict) -> None:
    made = [p for p in r["parts"] if p["kind"] == "print"]
    bought = [p for p in r["parts"] if p["kind"] == "hardware"]
    print(f"BUILD {r['status'].upper()} · {r['model']} · {len(made)} to print, {len(bought)} bought · {r['seconds']} s")
    if r.get("overall_size"):
        print(f"Overall {dims(r['overall_size'])} mm")
    changed = [f"{k}={v['value']}" for k, v in r["parameters"].items()]
    if changed:
        print("Parameters: " + "  ".join(changed))
    print("Parts")
    for p in r["parts"]:
        line = f"  {p['name']:<22} {p['kind']:<8}"
        if "size" in p:
            line += f" {dims(p['size']):<26} mm"
        if p.get("qty", 1) > 1:
            line += f"  x{p['qty']}"
        if "print" in p:
            pr = p["print"]
            line += f"  up {pr['up']}  support {fmt(pr['overhang_area'])} mm²"
            if p.get("wall", {}).get("samples"):
                line += f"  thinnest {fmt(p['wall']['thinnest'])}"
            line += f"  ~{fmt(p['mass_g_solid'])} g solid {p['material']}"
        print(line)
    if r["problems"]:
        print("Problems (the model is not done until these are gone)")
        for x in r["problems"]:
            print(f"  ✗ {x}")
    if r["warnings"]:
        print("Warnings (fix, or say why each is acceptable)")
        for x in r["warnings"]:
            print(f"  ! {x}")
    c = r["checks"]
    ok_fits = sum(1 for f in c["fits"] if f["ok"])
    ok_custom = sum(1 for f in c["custom"] if f["ok"])
    print(f"Checked: {c['pairs_checked_for_overlap']} neighbouring pairs for overlap; fits {ok_fits}/{len(c['fits'])}; own checks {ok_custom}/{len(c['custom'])}")
    for f in c["fits"]:
        print(f"  fit {f['a']} / {f['b']}: {f['gap']} mm (wanted {f['min']}–{f['max']}){'' if f['exact'] else ' ~estimated'}")
    for f in c["custom"]:
        print(f"  {'✓' if f['ok'] else '✗'} {f['name']}{': ' + f['detail'] if f['detail'] else ''}")
    for pose in c.get("poses") or []:
        state = pose.get("error") or (f"{pose.get('clashes', 0)} clashes" if pose.get("clashes") else "clear")
        print(f"  pose {pose['name']} ({', '.join(f'{k}={v}' for k, v in pose['set'].items())}): {state}")
    layout = r.get("_layout")
    tidy = layout is not None and layout.split
    pics = [f for f in r["files"] if f.endswith(".png") and "/parts/" not in f and "/steps/" not in f]
    where = f"in the model's folder: {r['model']}.step, {r['model']}.glb, print/, parts/, renders/" if tidy else "under out/ and renders/"
    print(f"Files: {len(r['files'])} written {where}. Full numbers: {'source/report.json' if tidy else 'out/report.json'}")
    if pics:
        first = sorted(pics, key=lambda f: (not f.endswith("/hero.png"), not f.endswith("/hero_cut.png"), f))
        print("Look at: " + ", ".join(first))


# ── targets: a model folder, a mesh file, or an exact CAD file ──────────────

def resolve(target: str, part: str | None = None) -> list[M.Mesh]:
    """The meshes a command should work on."""
    from . import brep
    if os.path.isdir(target):
        _, parts, _ = brep.run_model(source_of(target))
        if part:
            parts = [p for p in parts if p.name == part]
            if not parts:
                raise SystemExit(f'No part called "{part}" in this model.')
        out = []
        for p in parts:
            m = brep.tessellate(p.shape)
            m.name = p.name
            out.append(m)
        return out
    if not os.path.exists(target):
        raise SystemExit(f"{target} does not exist.")
    if target.lower().endswith(M.MESH_TYPES):
        return [M.load(target)]
    shape = brep.read_cad(target)
    m = brep.tessellate(shape)
    m.name = os.path.splitext(os.path.basename(target))[0]
    return [m]


def cmd_inspect(args) -> int:
    from . import render

    target = args.target
    meshes = resolve(target, args.part)
    whole = M.merge(meshes, meshes[0].name) if len(meshes) > 1 else meshes[0]
    whole.name = meshes[0].name if len(meshes) == 1 else os.path.basename(os.path.abspath(target))
    info = M.describe(whole)
    info["print_directions"] = M.best_print_direction(whole)[:3]
    info["wall"] = M.wall_thickness(whole)
    if not os.path.isdir(target) and not target.lower().endswith(M.MESH_TYPES):
        from . import brep

        info["exact"] = brep.face_features(brep.read_cad(target))
    if os.path.isdir(target):
        lay = Layout(target)
        default = os.path.join(lay.source, "work", "inspect") if lay.split else os.path.join(lay.source, "inspect")
    else:
        default = os.path.join(os.path.dirname(os.path.abspath(target)), "inspect")
    out = args.out or default
    os.makedirs(out, exist_ok=True)
    stem = slug(whole.name)
    pic = os.path.join(out, f"{stem}.png")
    render.contact_sheet(meshes, views=("iso", "iso_back", "front", "right", "top", "bottom"), title=f"{whole.name}   {dims(whole.size)} mm").save(pic)
    with open(os.path.join(out, f"{stem}.json"), "w") as fh:
        json.dump(info, fh, indent=1)
    print(json.dumps(info, indent=1))
    print(f"\nPicture: {pic}\nNumbers: {os.path.join(out, stem + '.json')}")
    return 0


def cmd_section(args) -> int:
    meshes = resolve(args.target, args.part)
    out = []
    for m in meshes:
        s = M.section_summary(m, args.axis, args.at)
        if s["loops"]:
            out.append({"part": m.name, **s})
    print(json.dumps(out if len(meshes) > 1 else (out[0] if out else {"loops": [], "note": "The plane misses the part."}), indent=1))
    return 0


def cmd_compare(args) -> int:
    a = resolve(args.a, args.part_a)
    b = resolve(args.b, args.part_b)
    ma, mb = M.merge(a), M.merge(b)
    r = M.compare(ma, mb)
    print(json.dumps(r, indent=1))
    sd = r["surface_distance"]
    close = sd["p95"] <= args.tolerance
    print(f"\n{'MATCH' if close else 'DIFFERENT'}: 95% of the surface is within {sd['p95']} mm (asked for {args.tolerance}); furthest point {sd['max']} mm.")
    if any(abs(x) > 0.5 for x in r["offset_between_centers"]):
        print("The two are not in the same place. Compare does not move anything: put the copy where the original is first.")
    return 0 if close else 1


def cmd_gap(args) -> int:
    from . import brep

    _, parts, _ = brep.run_model(source_of(args.folder))
    by = {p.name: p for p in parts}
    for n in (args.a, args.b):
        if n not in by:
            raise SystemExit(f'No part called "{n}". Parts: {", ".join(by)}.')
    a, b = by[args.a], by[args.b]
    ma, mb = brep.tessellate(a.shape), brep.tessellate(b.shape)
    out = {"a": a.name, "b": b.name, "gap_mm": brep.min_distance(a.shape, b.shape), "shared_volume_mm3": brep.overlap_volume(a.shape, b.shape)}
    if out["gap_mm"] is None:
        out["gap_mm_estimate"] = round(M.gap_estimate(ma, mb), 3)
    probe = M.overlap_probe(ma, mb)
    if probe["overlaps"]:
        out["overlap_region"] = {"around": probe["around"], "min": probe["region_min"], "max": probe["region_max"]}
    print(json.dumps(out, indent=1))
    return 0


def _hero_render(args, cut) -> "object":
    """One presentation picture (or several side by side): perspective, shadows, clear parts, filled cut faces."""
    from . import brep, hero, render

    views = [v.strip() for v in args.views.split(",")] if args.views else ["front"]
    bad = [v for v in views if v not in hero.HERO_VIEWS]
    if bad:
        raise SystemExit(f'Unknown presentation view {bad[0]}. Views: {", ".join(hero.HERO_VIEWS)}.')
    if os.path.isdir(args.target):
        _, parts, _ = brep.run_model(source_of(args.target), parse_sets(args.set))
        if args.part:
            parts = [p for p in parts if p.name == args.part]
            if not parts:
                raise SystemExit(f'No part called "{args.part}" in this model.')
        shown = hero.dress(_show_meshes(parts))
    else:
        if args.set:
            raise SystemExit("--set only works on a model folder, where there are parameters to set.")
        shown = hero.dress(resolve(args.target, args.part))
    if args.explode:
        shown = render.exploded(shown)
    keep = [k.strip() for k in args.keep_whole.split(",") if k.strip()] if args.keep_whole else None
    width = args.size or 1000
    size = (width, int(width * 1.25))
    tiles = [hero.render_hero(shown, v, size, section=cut, keep_whole=keep, caption=args.title) for v in views]
    return tiles[0] if len(tiles) == 1 else hero.side_by_side(tiles)


def cmd_render(args) -> int:
    from . import render

    cut = parse_section(args.section)
    if os.path.isdir(args.target):
        default = os.path.join(Layout(args.target).renders, f"view_{int(time.time())}.png")
    else:
        default = os.path.join(os.path.dirname(os.path.abspath(args.target)), "inspect", f"view_{int(time.time())}.png")
    out = args.out or default
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    if args.hero:
        _hero_render(args, cut).save(out)
        print(out)
        return 0
    if args.set or args.keep_whole:
        raise SystemExit("--set and --keep-whole go with --hero.")
    meshes = resolve(args.target, args.part)
    if args.explode:
        meshes = render.exploded(meshes)
    views = tuple(v.strip() for v in args.views.split(",")) if args.views else ("iso", "front", "right", "top")
    bad = [v for v in views if v not in render.VIEWS]
    if bad:
        raise SystemExit(f'Unknown view {bad[0]}. Views: {", ".join(render.VIEWS)}. (Presentation views such as front_left go with --hero.)')
    render.contact_sheet(meshes, views=views, size=args.size or 560, section=cut, title=args.title or "").save(out)
    print(out)
    return 0


def cmd_params(args) -> int:
    from . import brep

    folder = source_of(args.folder)
    module = brep.load_module(folder)
    _, info = brep.read_params(module, folder)
    for k, v in info.items():
        mark = "" if v["from"] == "default" else f"   (default {v['default']})"
        note = f"   — {v['note']}" if v.get("note") else ""
        print(f"  {k} = {v['value']}{mark}{note}")
    return 0


def cmd_set(args) -> int:
    from . import brep

    folder = source_of(args.folder)
    module = brep.load_module(folder)
    file = os.path.join(folder, "params.json")
    saved = {}
    if os.path.exists(file):
        with open(file) as fh:
            saved = json.load(fh)
    for k in args.reset or []:
        saved.pop(k, None)
    saved.update(parse_sets(args.pairs))
    try:
        # Checked against the model before anything is written: unknown names and wrong types are refused.
        brep.read_params(module, os.path.join(folder, ".no-saved-values"), saved)
    except brep.ModelError as err:
        print(f"Not saved: {err}")
        return 2
    with open(file + ".tmp", "w") as fh:
        json.dump(saved, fh, indent=1)
    os.replace(file + ".tmp", file)
    print(f"Saved to params.json: {saved or 'nothing (all defaults)'}. Run build to see the result.")
    return 0


def cmd_new(args) -> int:
    layout = Layout(args.folder)
    folder = layout.source
    os.makedirs(folder, exist_ok=True)
    made = []
    for f in ("model.py", "MODEL.md"):
        dst = layout.notes if f == "MODEL.md" else os.path.join(folder, f)
        if not os.path.exists(dst):
            shutil.copyfile(os.path.join(HERE, "..", "template", f), dst)
            made.append(f)
    print(f"{folder}: " + (f"wrote {', '.join(made)}" if made else "already a model; nothing overwritten"))
    return 0


def cmd_doctor(_args) -> int:
    """Proves the whole chain works on this computer by building the starter model."""
    import numpy
    import PIL
    import scipy

    try:
        from . import brep

        print(f"python {sys.version.split()[0]} · build123d {brep.kernel_version()} · numpy {numpy.__version__} · scipy {scipy.__version__} · pillow {PIL.__version__}")
    except Exception as err:
        print(f"The CAD kernel (build123d) is not usable here: {type(err).__name__}: {err}")
        return 2
    with tempfile.TemporaryDirectory() as tmp:
        folder = os.path.join(tmp, "starter-box")
        os.makedirs(folder)
        shutil.copyfile(os.path.join(HERE, "..", "template", "model.py"), os.path.join(folder, "model.py"))
        try:
            r = build(folder)
        except Exception as err:
            import traceback

            traceback.print_exc()
            print(f"DOCTOR FAILED: the starter model did not build: {err}")
            return 2
        print_report(r)
        printed = [f for f in r["files"] if f.startswith("out/print/") and f.endswith(".stl")]
        need = ["out/starter-box.step", "out/starter-box.glb", "renders/assembly.png"]
        missing = [f for f in need if not os.path.exists(os.path.join(folder, f))] + ([] if printed else ["out/print/*.stl"])
        back = M.load(os.path.join(folder, printed[0])) if printed else None
        if r["status"] != "passed" or missing or not back.edge_report()["watertight"]:
            why = "; ".join(r["problems"]) or (f"files missing: {', '.join(missing)}" if missing else "a printed part's STL is not a closed solid")
            print(f"DOCTOR FAILED: {why}")
            return 2
        name = os.path.splitext(os.path.basename(printed[0]))[0]
        want = next((p["volume_mm3"] for p in r["parts"] if slug(p["name"]) == name), None)
        if want and abs(back.volume - want) > 0.01 * want:
            print(f"DOCTOR FAILED: the STL's volume ({back.volume:.1f}) does not match the solid's ({want}).")
            return 2
        # The two exact checks the build leans on, shown working: a known clash and a known gap.
        from build123d import Box, Pos

        a, b = Box(10, 10, 10), Pos(8, 0, 0) * Box(10, 10, 10)
        clash = brep.overlap_volume(a, b)
        gap = brep.min_distance(a, Pos(12.5, 0, 0) * Box(10, 10, 10))
        if clash is None or abs(clash - 200) > 1 or gap is None or abs(gap - 2.5) > 0.01:
            print(f"DOCTOR FAILED: exact checks are off (shared volume {clash}, wanted 200; gap {gap}, wanted 2.5).")
            return 2
    print("DOCTOR OK")
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv[:1] == ["python"]:
        os.execv(sys.executable, [sys.executable] + argv[1:])
    ap = argparse.ArgumentParser(prog="cad", description="Jarvis's 3D modeling tools. Read GUIDE.md first.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("doctor", help="check the tools work on this computer")
    s.set_defaults(fn=cmd_doctor)

    s = sub.add_parser("new", help="start a model in a folder")
    s.add_argument("folder")
    s.set_defaults(fn=cmd_new)

    s = sub.add_parser("build", help="run model.py, check everything, write files and pictures")
    s.add_argument("folder", nargs="?", default=".")
    s.add_argument("--set", action="append", default=[], metavar="name=value", help="try a parameter for this run only")
    s.add_argument("--quick", action="store_true", help="skip the slow checks and per-part pictures while iterating")
    s.add_argument("--no-pictures", action="store_true")

    s = sub.add_parser("params", help="list the model's parameters")
    s.add_argument("folder", nargs="?", default=".")
    s.set_defaults(fn=cmd_params)

    s = sub.add_parser("set", help="save parameter values to params.json")
    s.add_argument("pairs", nargs="*", metavar="name=value")
    s.add_argument("--folder", default=".")
    s.add_argument("--reset", action="append", metavar="name", help="go back to the model's default")
    s.set_defaults(fn=cmd_set)

    s = sub.add_parser("inspect", help="measure any model: a .stl/.obj/.3mf, a .step, or a model folder")
    s.add_argument("target")
    s.add_argument("--part")
    s.add_argument("--out")
    s.set_defaults(fn=cmd_inspect)

    s = sub.add_parser("section", help="cut with a plane and list the outlines and holes, with sizes")
    s.add_argument("target")
    s.add_argument("--axis", required=True, choices=["x", "y", "z"])
    s.add_argument("--at", required=True, type=float)
    s.add_argument("--part")
    s.set_defaults(fn=cmd_section)

    s = sub.add_parser("gap", help="exact clearance and shared volume between two parts of a model")
    s.add_argument("a")
    s.add_argument("b")
    s.add_argument("--folder", default=".")
    s.set_defaults(fn=cmd_gap)

    s = sub.add_parser("compare", help="how closely two shapes match (a copy against its original)")
    s.add_argument("a")
    s.add_argument("b")
    s.add_argument("--part-a")
    s.add_argument("--part-b")
    s.add_argument("--tolerance", type=float, default=0.2)
    s.set_defaults(fn=cmd_compare)

    s = sub.add_parser("render", help="draw a model, a part or a file from chosen directions, optionally cut open")
    s.add_argument("target", nargs="?", default=".")
    s.add_argument("--part")
    s.add_argument("--views", help="comma list: iso, iso_back, iso_under, front, back, left, right, top, bottom")
    s.add_argument("--section", metavar="x=0", help="cut away everything beyond this plane")
    s.add_argument("--explode", action="store_true")
    s.add_argument("--hero", action="store_true", help="a presentation picture (perspective, shadows, clear parts) instead of a checking sheet; views: front, front_left, back, back_left, side, side_left, top, low")
    s.add_argument("--set", action="append", default=[], metavar="name=value", help="with --hero on a model folder: draw it with these parameters (a mechanism mid-move)")
    s.add_argument("--keep-whole", help="with --hero and --section: comma list of parts to leave uncut")
    s.add_argument("--size", type=int)
    s.add_argument("--title")
    s.add_argument("--out")
    s.set_defaults(fn=cmd_render)

    args = ap.parse_args(argv)
    from .brep import ModelError

    try:
        if args.cmd == "build":
            r = build(args.folder, parse_sets(args.set), quick=args.quick, pictures=not args.no_pictures)
            print_report(r)
            return 1 if r["problems"] else 0
        return args.fn(args)
    except ModelError as err:
        print(f"MODEL ERROR\n{err}")
        return 2
