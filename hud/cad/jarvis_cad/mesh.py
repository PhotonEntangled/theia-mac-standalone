"""Triangle meshes in plain numpy: reading, measuring, slicing, comparing.

Nothing here needs the CAD kernel, so it works on any STL, OBJ or 3MF: a part
Jarvis made, or one downloaded from somewhere that has no source.
All lengths are millimetres.
"""
from __future__ import annotations

import io
import math
import os
import struct
import zipfile
from dataclasses import dataclass, field

import numpy as np

AXES = {"x": 0, "y": 1, "z": 2}


@dataclass
class Mesh:
    v: np.ndarray  # (n, 3) float64
    f: np.ndarray  # (m, 3) int64
    name: str = ""
    color: tuple = (0.72, 0.76, 0.82)
    meta: dict = field(default_factory=dict)

    def __post_init__(self):
        self.v = np.asarray(self.v, dtype=np.float64).reshape(-1, 3)
        self.f = np.asarray(self.f, dtype=np.int64).reshape(-1, 3)

    # ── basic measures ──────────────────────────────────────────────────────
    @property
    def tri(self) -> np.ndarray:
        return self.v[self.f]

    @property
    def bbox(self) -> tuple[np.ndarray, np.ndarray]:
        if not len(self.v):
            return np.zeros(3), np.zeros(3)
        used = self.v[np.unique(self.f)] if len(self.f) else self.v
        return used.min(axis=0), used.max(axis=0)

    @property
    def size(self) -> np.ndarray:
        lo, hi = self.bbox
        return hi - lo

    def cross(self) -> np.ndarray:
        t = self.tri
        return np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])

    def areas(self) -> np.ndarray:
        return 0.5 * np.linalg.norm(self.cross(), axis=1)

    def normals(self) -> np.ndarray:
        c = self.cross()
        n = np.linalg.norm(c, axis=1, keepdims=True)
        return c / np.where(n > 1e-30, n, 1.0)

    @property
    def area(self) -> float:
        return float(self.areas().sum())

    @property
    def volume(self) -> float:
        """Enclosed volume. Only meaningful when the mesh is watertight."""
        t = self.tri
        return float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum() / 6.0)

    @property
    def centroid(self) -> np.ndarray:
        t = self.tri
        vols = np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])) / 6.0
        total = vols.sum()
        if abs(total) < 1e-12:
            return self.v.mean(axis=0) if len(self.v) else np.zeros(3)
        return (vols[:, None] * t.sum(axis=1) / 4.0).sum(axis=0) / total

    # ── topology ────────────────────────────────────────────────────────────
    def edge_report(self) -> dict:
        """How the triangles join. A printable solid has every edge shared by exactly two."""
        if not len(self.f):
            return {"watertight": False, "open_edges": 0, "bad_edges": 0, "flipped_edges": 0}
        e = np.concatenate([self.f[:, [0, 1]], self.f[:, [1, 2]], self.f[:, [2, 0]]])
        key = np.sort(e, axis=1)
        _, inverse, counts = np.unique(key, axis=0, return_inverse=True, return_counts=True)
        inverse = inverse.reshape(-1)
        open_edges = int((counts == 1).sum())
        bad = int((counts > 2).sum())
        # Two faces sharing an edge must run along it in opposite directions.
        direction = np.where(e[:, 0] < e[:, 1], 1, -1)
        balance = np.bincount(inverse, weights=direction, minlength=len(counts))
        flipped = int(((counts == 2) & (balance != 0)).sum())
        return {
            "watertight": open_edges == 0 and bad == 0 and flipped == 0,
            "open_edges": open_edges,
            "bad_edges": bad,
            "flipped_edges": flipped,
        }

    def components(self) -> int:
        """How many separate bodies the mesh holds."""
        if not len(self.f):
            return 0
        parent = np.arange(len(self.v))

        def find(a):
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        for a, b, c in self.f:
            ra, rb, rc = find(a), find(b), find(c)
            parent[rb] = ra
            parent[find(rc)] = ra
        used = np.unique(self.f)
        return len({find(i) for i in used})

    # ── changing ────────────────────────────────────────────────────────────
    def transformed(self, rot: np.ndarray | None = None, move=None) -> "Mesh":
        v = self.v
        if rot is not None:
            v = v @ np.asarray(rot, dtype=np.float64).T
        if move is not None:
            v = v + np.asarray(move, dtype=np.float64)
        return Mesh(v.copy(), self.f.copy(), self.name, self.color, dict(self.meta))

    def welded(self, tol: float = 1e-5) -> "Mesh":
        """Joins vertices that sit on the same spot (an STL repeats every corner)."""
        if not len(self.v):
            return self
        q = np.round(self.v / tol).astype(np.int64)
        _, first, inverse = np.unique(q, axis=0, return_index=True, return_inverse=True)
        inverse = inverse.reshape(-1)
        f = inverse[self.f]
        keep = (f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])
        return Mesh(self.v[first], f[keep], self.name, self.color, dict(self.meta))

    def simplified(self, max_faces: int) -> "Mesh":
        """A lighter copy for drawing: snaps vertices to a grid until it is small enough."""
        m = self
        if len(m.f) <= max_faces:
            return m
        diag = float(np.linalg.norm(self.size)) or 1.0
        cell = diag / 600.0
        for _ in range(8):
            m = self.welded(cell)
            if len(m.f) <= max_faces:
                break
            cell *= 1.5
        return m


def merge(meshes: list[Mesh], name: str = "") -> Mesh:
    vs, fs, at = [], [], 0
    for m in meshes:
        vs.append(m.v)
        fs.append(m.f + at)
        at += len(m.v)
    if not vs:
        return Mesh(np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64), name)
    return Mesh(np.concatenate(vs), np.concatenate(fs), name)


# ── files ───────────────────────────────────────────────────────────────────

def _read_stl(data: bytes) -> Mesh:
    binary = False
    if len(data) >= 84:
        count = struct.unpack("<I", data[80:84])[0]
        binary = len(data) == 84 + count * 50
    if binary:
        rec = np.frombuffer(data, dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]), offset=84, count=count)
        v = rec["v"].reshape(-1, 3).astype(np.float64)
    else:
        text = data.decode("utf-8", errors="ignore")
        nums = [line.split()[1:4] for line in text.splitlines() if line.strip().startswith("vertex")]
        v = np.array(nums, dtype=np.float64).reshape(-1, 3)
        if len(v) % 3:
            raise ValueError("This STL is damaged: its corners do not come in threes.")
    f = np.arange(len(v)).reshape(-1, 3)
    return Mesh(v, f).welded()


def _read_obj(data: bytes) -> Mesh:
    v, f = [], []
    for line in data.decode("utf-8", errors="ignore").splitlines():
        p = line.split()
        if not p:
            continue
        if p[0] == "v" and len(p) >= 4:
            v.append([float(p[1]), float(p[2]), float(p[3])])
        elif p[0] == "f" and len(p) >= 4:
            idx = [int(tok.split("/")[0]) for tok in p[1:]]
            idx = [i - 1 if i > 0 else len(v) + i for i in idx]
            for k in range(1, len(idx) - 1):
                f.append([idx[0], idx[k], idx[k + 1]])
    return Mesh(np.array(v, dtype=np.float64), np.array(f, dtype=np.int64)).welded()


def _read_3mf(data: bytes) -> Mesh:
    """Reads the triangles of a 3MF. Placement of objects on the plate is ignored: every object is read where it was modelled."""
    import xml.etree.ElementTree as ET

    meshes = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for name in z.namelist():
            if not name.lower().endswith(".model"):
                continue
            root = ET.fromstring(z.read(name))
            for obj in root.iter():
                if not obj.tag.endswith("}mesh") and obj.tag != "mesh":
                    continue
                v, f = [], []
                for el in obj.iter():
                    tag = el.tag.rsplit("}", 1)[-1]
                    if tag == "vertex":
                        v.append([float(el.get("x")), float(el.get("y")), float(el.get("z"))])
                    elif tag == "triangle":
                        f.append([int(el.get("v1")), int(el.get("v2")), int(el.get("v3"))])
                if v and f:
                    meshes.append(Mesh(np.array(v), np.array(f)))
    if not meshes:
        raise ValueError("No triangles were found in this 3MF.")
    return merge(meshes).welded()


MESH_TYPES = (".stl", ".obj", ".3mf")


def load(path: str) -> Mesh:
    ext = os.path.splitext(path)[1].lower()
    with open(path, "rb") as fh:
        data = fh.read()
    if ext == ".stl":
        m = _read_stl(data)
    elif ext == ".obj":
        m = _read_obj(data)
    elif ext == ".3mf":
        m = _read_3mf(data)
    else:
        raise ValueError(f"Cannot read {ext} as a mesh. Meshes are .stl, .obj or .3mf.")
    m.name = os.path.splitext(os.path.basename(path))[0]
    return m


def write_stl(mesh: Mesh, path: str) -> None:
    t = mesh.tri.astype("<f4")
    n = mesh.normals().astype("<f4")
    rec = np.zeros(len(t), dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]))
    rec["n"] = n
    rec["v"] = t
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(b"Jarvis".ljust(80, b" "))
        fh.write(struct.pack("<I", len(t)))
        fh.write(rec.tobytes())


def write_glb(meshes: list[Mesh], path: str) -> None:
    """A GLB for the viewer: one mesh per part, each its own colour. glTF is metres with Y up; CAD is millimetres with Z up."""
    import json

    chunks, views, accessors, gl_meshes, materials, nodes = [], [], [], [], [], []
    offset = 0

    def push(arr: np.ndarray, target: int) -> int:
        nonlocal offset
        raw = arr.tobytes()
        pad = (-len(raw)) % 4
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw), "target": target})
        chunks.append(raw + b"\0" * pad)
        offset += len(raw) + pad
        return len(views) - 1

    for m in meshes:
        if not len(m.f):
            continue
        # Every triangle gets its own three corners; the normals are smooth across gentle bends and sharp at real edges.
        pos = m.tri.reshape(-1, 3).astype("<f4")
        try:
            from .hero import corner_normals

            nor = corner_normals(m).reshape(-1, 3).astype("<f4")
        except Exception:
            nor = np.repeat(m.normals(), 3, axis=0).astype("<f4")
        idx = np.arange(len(pos), dtype="<u4")
        pv, nv, iv = push(pos, 34962), push(nor, 34962), push(idx, 34963)
        base = len(accessors)
        accessors += [
            {"bufferView": pv, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": pos.min(axis=0).tolist(), "max": pos.max(axis=0).tolist()},
            {"bufferView": nv, "componentType": 5126, "count": len(nor), "type": "VEC3"},
            {"bufferView": iv, "componentType": 5125, "count": len(idx), "type": "SCALAR"},
        ]
        finish = m.meta.get("finish", "plastic")
        metallic, rough = {"metal": (0.85, 0.35), "gloss": (0.1, 0.25), "matte": (0.0, 0.9), "rubber": (0.0, 0.95), "clear": (0.0, 0.08)}.get(finish, (0.1, 0.6))
        rgb = [float(c) ** 2.2 for c in m.color[:3]]       # glTF wants linear light; colours are kept as they look on screen
        material = {"name": m.name or "part", "pbrMetallicRoughness": {"baseColorFactor": [*rgb, 0.28 if finish == "clear" else 1.0], "metallicFactor": metallic, "roughnessFactor": rough}}
        if finish == "clear":
            material.update(alphaMode="BLEND", doubleSided=True)
        materials.append(material)
        gl_meshes.append({"name": m.name or "part", "primitives": [{"attributes": {"POSITION": base, "NORMAL": base + 1}, "indices": base + 2, "material": len(materials) - 1}]})
        nodes.append({"name": m.name or "part", "mesh": len(gl_meshes) - 1})

    s = 0.001
    root = {"name": "assembly", "children": list(range(len(nodes))), "matrix": [s, 0, 0, 0, 0, 0, -s, 0, 0, s, 0, 0, 0, 0, 0, 1]}
    doc = {
        "asset": {"version": "2.0", "generator": "Jarvis"},
        "scene": 0,
        "scenes": [{"nodes": [len(nodes)]}],
        "nodes": nodes + [root],
        "meshes": gl_meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": offset}],
    }
    body = json.dumps(doc, separators=(",", ":")).encode()
    body += b" " * ((-len(body)) % 4)
    blob = b"".join(chunks)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body) + 8 + len(blob)))
        fh.write(struct.pack("<I4s", len(body), b"JSON") + body)
        fh.write(struct.pack("<I4s", len(blob), b"BIN\0") + blob)


# ── slicing ─────────────────────────────────────────────────────────────────

@dataclass
class Loop:
    pts: np.ndarray  # (k, 2) closed outline, first point not repeated
    area: float      # positive for an outline of material, negative for a hole in it
    closed: bool

    @property
    def perimeter(self) -> float:
        d = np.diff(np.vstack([self.pts, self.pts[:1]]), axis=0)
        return float(np.linalg.norm(d, axis=1).sum())

    @property
    def bbox(self):
        return self.pts.min(axis=0), self.pts.max(axis=0)

    def circle(self) -> dict | None:
        """The circle this outline is, if it is one."""
        if not self.closed or len(self.pts) < 8:
            return None
        x, y = self.pts[:, 0], self.pts[:, 1]
        a = np.column_stack([2 * x, 2 * y, np.ones(len(x))])
        sol, *_ = np.linalg.lstsq(a, x * x + y * y, rcond=None)
        cx, cy = sol[0], sol[1]
        r = math.sqrt(max(sol[2] + cx * cx + cy * cy, 0.0))
        if r < 1e-6:
            return None
        resid = np.abs(np.hypot(x - cx, y - cy) - r)
        if resid.max() > max(0.02 * r, 0.03):
            return None
        return {"center": (float(cx), float(cy)), "diameter": 2 * r, "roundness_error": float(resid.max())}


def section(mesh: Mesh, axis: str, at: float) -> list[Loop]:
    """Cuts the mesh with a plane and returns the outlines, in the plane's own 2D.

    The 2D axes are the other two in order: a cut across z gives (x, y), across x
    gives (y, z), across y gives (z, x).
    """
    k = AXES[axis.lower()]
    u, w = (k + 1) % 3, (k + 2) % 3
    t = mesh.tri
    d = t[:, :, k] - at
    # Corners exactly on the plane are nudged off it, so every crossing is clean.
    d = np.where(np.abs(d) < 1e-9, 1e-9, d)
    side = d > 0
    crossing = side.any(axis=1) & ~side.all(axis=1)
    t, d, side = t[crossing], d[crossing], side[crossing]
    if not len(t):
        return []
    normals = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    segs = np.zeros((len(t), 2, 2))
    filled = np.zeros(len(t), dtype=int)
    for i, j in ((0, 1), (1, 2), (2, 0)):
        hit = side[:, i] != side[:, j]
        frac = d[:, i] / (d[:, i] - d[:, j] + 1e-300)
        p = t[:, i] + frac[:, None] * (t[:, j] - t[:, i])
        rows = np.nonzero(hit)[0]
        segs[rows, filled[rows], 0] = p[rows, u]
        segs[rows, filled[rows], 1] = p[rows, w]
        filled[rows] += 1
    # Run each segment so the material is on its left: outlines of material then go counter-clockwise.
    dirs = segs[:, 1] - segs[:, 0]
    left = np.column_stack([-dirs[:, 1], dirs[:, 0]])
    outward = np.column_stack([normals[:, u], normals[:, w]])
    flip = np.einsum("ij,ij->i", left, outward) > 0
    segs[flip] = segs[flip][:, ::-1]

    scale = max(float(np.abs(segs).max()), 1.0)
    tol = scale * 1e-7 + 1e-7
    key = lambda p: (int(round(p[0] / tol)), int(round(p[1] / tol)))
    starts: dict = {}
    for n, s in enumerate(segs):
        starts.setdefault(key(s[0]), []).append(n)
    used = np.zeros(len(segs), dtype=bool)
    loops: list[Loop] = []
    for n in range(len(segs)):
        if used[n]:
            continue
        chain = [segs[n][0]]
        cur, closed = n, False
        first = key(segs[n][0])
        while True:
            used[cur] = True
            end = segs[cur][1]
            k_end = key(end)
            if k_end == first:
                closed = True
                break
            chain.append(end)
            nxt = [c for c in starts.get(k_end, []) if not used[c]]
            if not nxt:
                break
            cur = nxt[0]
        pts = np.array(chain)
        if len(pts) < 3:
            continue
        x, y = pts[:, 0], pts[:, 1]
        area = 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))
        loops.append(Loop(pts, area, closed))
    loops.sort(key=lambda l: -abs(l.area))
    return loops


def section_summary(mesh: Mesh, axis: str, at: float) -> dict:
    loops = section(mesh, axis, at)
    k = AXES[axis.lower()]
    names = "xyz"
    plane = names[(k + 1) % 3] + names[(k + 2) % 3]
    out = []
    for l in loops[:40]:
        lo, hi = l.bbox
        item = {
            "kind": "outline" if l.area > 0 else "hole",
            "area": round(abs(l.area), 3),
            "size": [round(float(hi[0] - lo[0]), 3), round(float(hi[1] - lo[1]), 3)],
            "center": [round(float((lo[0] + hi[0]) / 2), 3), round(float((lo[1] + hi[1]) / 2), 3)],
        }
        c = l.circle()
        if c:
            item["circle_diameter"] = round(c["diameter"], 3)
            item["center"] = [round(c["center"][0], 3), round(c["center"][1], 3)]
        if not l.closed:
            item["open"] = True
        out.append(item)
    return {
        "axis": axis.lower(),
        "at": at,
        "plane": plane,
        "material_area": round(sum(l.area for l in loops), 3),
        "loops": out,
    }


def profile(mesh: Mesh, axis: str, steps: int = 12) -> list[dict]:
    """The cross-section at evenly spaced levels: how the shape changes along an axis."""
    k = AXES[axis.lower()]
    lo, hi = mesh.bbox
    span = hi[k] - lo[k]
    if span <= 0:
        return []
    out = []
    for i in range(steps):
        at = lo[k] + span * (i + 0.5) / steps
        s = section_summary(mesh, axis, float(at))
        out.append({
            "at": round(float(at), 3),
            "material_area": s["material_area"],
            "outlines": sum(1 for l in s["loops"] if l["kind"] == "outline"),
            "holes": sum(1 for l in s["loops"] if l["kind"] == "hole"),
        })
    return out


def round_features(mesh: Mesh, steps: int = 24) -> list[dict]:
    """Round holes and round bosses, found by slicing along each axis and following circles from slice to slice."""
    found = []
    lo, hi = mesh.bbox
    names = "xyz"
    for axis in "xyz":
        k = AXES[axis]
        span = hi[k] - lo[k]
        if span <= 0:
            continue
        tracks: list[dict] = []
        for i in range(steps):
            at = float(lo[k] + span * (i + 0.5) / steps)
            for l in section(mesh, axis, at):
                c = l.circle()
                if not c:
                    continue
                kind = "hole" if l.area < 0 else "boss"
                for tr in tracks:
                    if tr["kind"] == kind and abs(tr["diameter"] - c["diameter"]) < max(0.05, 0.01 * c["diameter"]) and math.hypot(tr["center"][0] - c["center"][0], tr["center"][1] - c["center"][1]) < 0.1:
                        tr["levels"].append(at)
                        break
                else:
                    tracks.append({"kind": kind, "diameter": c["diameter"], "center": c["center"], "levels": [at]})
        step = span / steps
        for tr in tracks:
            if len(tr["levels"]) < 2:
                continue
            found.append({
                "kind": tr["kind"],
                "axis": axis,
                "diameter": round(tr["diameter"], 3),
                "center": {names[(k + 1) % 3]: round(tr["center"][0], 3), names[(k + 2) % 3]: round(tr["center"][1], 3)},
                "from": round(min(tr["levels"]) - step / 2, 2),
                "to": round(max(tr["levels"]) + step / 2, 2),
            })
    found.sort(key=lambda r: (r["kind"], r["axis"], -r["diameter"]))
    return found


def flat_faces(mesh: Mesh, limit: int = 12) -> list[dict]:
    """The big flat faces: which way each one points, where it sits, how large it is."""
    n = mesh.normals()
    a = mesh.areas()
    t = mesh.tri
    off = np.einsum("ij,ij->i", n, t[:, 0])
    key = np.column_stack([np.round(n, 3), np.round(off, 2)])
    _, inverse = np.unique(key, axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    total = np.bincount(inverse, weights=a)
    order = np.argsort(-total)[:limit]
    out = []
    for g in order:
        if total[g] < 1e-6:
            continue
        idx = np.nonzero(inverse == g)[0]
        nn = n[idx[0]]
        out.append({"normal": [round(float(x), 3) for x in nn], "offset": round(float(off[idx[0]]), 3), "area": round(float(total[g]), 2)})
    return out


# ── surface sampling, distances, wall thickness ─────────────────────────────

def sample(mesh: Mesh, count: int, seed: int = 7) -> tuple[np.ndarray, np.ndarray]:
    """Points spread evenly over the surface, and the face each one is on."""
    rng = np.random.default_rng(seed)
    a = mesh.areas()
    if a.sum() <= 0:
        return np.zeros((0, 3)), np.zeros(0, dtype=int)
    face = rng.choice(len(a), size=count, p=a / a.sum())
    r1 = np.sqrt(rng.random(count))
    r2 = rng.random(count)
    t = mesh.tri[face]
    pts = (1 - r1)[:, None] * t[:, 0] + (r1 * (1 - r2))[:, None] * t[:, 1] + (r1 * r2)[:, None] * t[:, 2]
    return pts, face


def _seg_dist(p, a, b):
    ab = b - a
    t = np.clip(np.einsum("...k,...k->...", p - a, ab) / np.maximum(np.einsum("...k,...k->...", ab, ab), 1e-30), 0, 1)
    return np.linalg.norm(p - (a + t[..., None] * ab), axis=-1)


def _point_tri_dist(p, tri):
    """Distance from points to triangles, pairwise. p: (..., 3); tri: (..., 3, 3)."""
    a, b, c = tri[..., 0, :], tri[..., 1, :], tri[..., 2, :]
    n = np.cross(b - a, c - a)
    nn = np.linalg.norm(n, axis=-1, keepdims=True)
    n = n / np.maximum(nn, 1e-30)
    off = np.einsum("...k,...k->...", p - a, n)
    q = p - off[..., None] * n
    inside = np.ones(off.shape, dtype=bool)
    for u, v in ((a, b), (b, c), (c, a)):
        inside &= np.einsum("...k,...k->...", np.cross(v - u, q - u), n) >= 0
    edge = np.minimum(np.minimum(_seg_dist(p, a, b), _seg_dist(p, b, c)), _seg_dist(p, c, a))
    return np.where(inside & (nn[..., 0] > 1e-30), np.abs(off), edge)


def _refined(tri: np.ndarray, max_edge: float) -> np.ndarray:
    """Splits long triangles until none has an edge over max_edge. For measuring against only: the pieces need not join up."""
    for _ in range(40):
        e = np.stack([np.linalg.norm(tri[:, (i + 1) % 3] - tri[:, i], axis=1) for i in range(3)], axis=1)
        longest = e.argmax(axis=1)
        big = e.max(axis=1) > max_edge
        if not big.any():
            break
        t = tri[big]
        i = longest[big]
        rows = np.arange(len(t))
        a, b, c = t[rows, i], t[rows, (i + 1) % 3], t[rows, (i + 2) % 3]
        mid = (a + b) / 2
        tri = np.concatenate([tri[~big], np.stack([a, mid, c], axis=1), np.stack([mid, b, c], axis=1)])
    return tri


def surface_distance(pts: np.ndarray, target: Mesh) -> np.ndarray:
    """How far each point is from a mesh's surface (the true surface, not a cloud of points on it)."""
    from scipy.spatial import cKDTree

    if not len(pts) or not len(target.f):
        return np.full(len(pts), np.inf)
    edge = max(float(np.linalg.norm(target.size)) / 80.0, 1e-6)
    tri = _refined(target.tri, edge)
    centers = tri.mean(axis=1)
    tree = cKDTree(centers)
    d0, nearest = tree.query(pts)
    out = np.empty(len(pts))
    # Far from the surface, the nearest few triangles settle it. Close to it, every triangle that could be nearer is measured.
    far = d0 > 3 * edge
    if far.any():
        _, idx = tree.query(pts[far], k=min(8, len(centers)))
        idx = idx.reshape(int(far.sum()), -1)
        out[far] = _point_tri_dist(pts[far][:, None, :], tri[idx]).min(axis=1)
    close = np.nonzero(~far)[0]
    for s in range(0, len(close), 4000):
        rows = close[s:s + 4000]
        lists = tree.query_ball_point(pts[rows], d0[rows] + 0.67 * edge)
        counts = np.array([len(l) for l in lists])
        owner = np.repeat(np.arange(len(rows)), counts)
        cand = np.concatenate([np.asarray(l, dtype=np.int64) for l in lists]) if counts.sum() else np.zeros(0, dtype=np.int64)
        best = np.full(len(rows), np.inf)
        np.minimum.at(best, owner, _point_tri_dist(pts[rows][owner], tri[cand]))
        out[rows] = best
    return out


def compare(a: Mesh, b: Mesh, count: int = 20000) -> dict:
    """How closely two shapes match, placed as they are (no aligning is done)."""
    pa, _ = sample(a, count, 1)
    pb, _ = sample(b, count, 2)
    da = surface_distance(pa, b)
    db = surface_distance(pb, a)
    both = np.concatenate([da, db])
    alo, ahi = a.bbox
    blo, bhi = b.bbox
    va, vb = a.volume, b.volume
    return {
        "size_a": [round(float(x), 3) for x in ahi - alo],
        "size_b": [round(float(x), 3) for x in bhi - blo],
        "size_difference": [round(float(x), 3) for x in (bhi - blo) - (ahi - alo)],
        "offset_between_centers": [round(float(x), 3) for x in ((blo + bhi) - (alo + ahi)) / 2],
        "volume_a": round(va, 2),
        "volume_b": round(vb, 2),
        "volume_difference_percent": round(100 * (vb - va) / va, 2) if abs(va) > 1e-9 else None,
        "surface_distance": {
            "mean": round(float(both.mean()), 3),
            "p95": round(float(np.percentile(both, 95)), 3),
            "max": round(float(both.max()), 3),
            "a_to_b_max": round(float(da.max()), 3),
            "b_to_a_max": round(float(db.max()), 3),
        },
    }


def _ray_hits(origins: np.ndarray, dirs: np.ndarray, tri: np.ndarray, chunk: int = 64) -> np.ndarray:
    """Distance from each ray's start to the first triangle it hits (inf if none)."""
    v0 = tri[:, 0]
    e1 = tri[:, 1] - v0
    e2 = tri[:, 2] - v0
    out = np.full(len(origins), np.inf)
    for s in range(0, len(origins), chunk):
        o = origins[s:s + chunk][:, None, :]
        d = dirs[s:s + chunk][:, None, :]
        p = np.cross(d, e2[None])
        det = np.einsum("rtk,tk->rt", p, e1)
        ok = np.abs(det) > 1e-12
        inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
        tv = o - v0[None]
        uu = np.einsum("rtk,rtk->rt", tv, p) * inv
        q = np.cross(tv, e1[None])
        vv = np.einsum("rtk,rtk->rt", np.broadcast_to(d, q.shape), q) * inv
        tt = np.einsum("rtk,tk->rt", q, e2) * inv
        hit = ok & (uu >= -1e-9) & (vv >= -1e-9) & (uu + vv <= 1 + 1e-9) & (tt > 1e-6)
        tt = np.where(hit, tt, np.inf)
        out[s:s + chunk] = tt.min(axis=1)
    return out


def _ray_count(origins: np.ndarray, direction: np.ndarray, tri: np.ndarray, chunk: int = 64) -> np.ndarray:
    """How many triangles a ray from each point crosses, all rays in one direction."""
    v0 = tri[:, 0]
    e1 = tri[:, 1] - v0
    e2 = tri[:, 2] - v0
    p = np.cross(direction, e2)
    det = np.einsum("tk,tk->t", e1, p)
    ok = np.abs(det) > 1e-12
    inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
    out = np.zeros(len(origins), dtype=int)
    for s in range(0, len(origins), chunk):
        tv = origins[s:s + chunk][:, None, :] - v0[None]
        uu = np.einsum("rtk,tk->rt", tv, p) * inv
        q = np.cross(tv, e1[None])
        vv = (q @ direction) * inv
        tt = np.einsum("rtk,tk->rt", q, e2) * inv
        hit = ok & (uu >= 0) & (vv >= 0) & (uu + vv <= 1) & (tt > 1e-9)
        out[s:s + chunk] = hit.sum(axis=1)
    return out


def inside(mesh: Mesh, pts: np.ndarray) -> np.ndarray:
    """Which points are inside a closed mesh."""
    if not len(pts) or not len(mesh.f):
        return np.zeros(len(pts), dtype=bool)
    lo, hi = mesh.bbox
    near = np.all((pts >= lo) & (pts <= hi), axis=1)
    out = np.zeros(len(pts), dtype=bool)
    if near.any():
        # An odd direction, so rays do not run along edges or faces of boxy parts.
        d = np.array([0.5377, 0.2113, 0.8162])
        d /= np.linalg.norm(d)
        out[near] = _ray_count(pts[near], d, mesh.tri) % 2 == 1
    return out


def overlap_probe(a: Mesh, b: Mesh, samples: int = 1500, skin: float = 0.05) -> dict:
    """Looks for places where two parts occupy the same space, by testing points just under each one's surface.

    Parts that only touch do not count; an overlap deeper than `skin` does.
    """
    hits = []
    for one, other in ((a, b), (b, a)):
        m1, m2 = one.simplified(40000), other.simplified(40000)
        pts, face = sample(m1, samples, 11)
        if not len(pts):
            continue
        under = pts - m1.normals()[face] * skin
        got = under[inside(m2, under)]
        if len(got):
            hits.append(got)
    if not hits:
        return {"overlaps": False, "points": 0}
    pts = np.concatenate(hits)
    return {
        "overlaps": True,
        "points": int(len(pts)),
        "around": [round(float(x), 2) for x in pts.mean(axis=0)],
        "region_min": [round(float(x), 2) for x in pts.min(axis=0)],
        "region_max": [round(float(x), 2) for x in pts.max(axis=0)],
    }


def gap_estimate(a: Mesh, b: Mesh, count: int = 12000) -> float:
    """The smallest distance between two parts' surfaces, from points spread over each (so within a fraction of a millimetre)."""
    pa, _ = sample(a, count, 21)
    pb, _ = sample(b, count, 22)
    if not len(pa) or not len(pb):
        return float("inf")
    pa = np.concatenate([pa, a.v[np.unique(a.f)]])
    pb = np.concatenate([pb, b.v[np.unique(b.f)]])
    return float(min(surface_distance(pa, b).min(), surface_distance(pb, a).min()))


def wall_thickness(mesh: Mesh, samples: int = 600) -> dict:
    """How thick the material is, measured straight through from points all over the surface."""
    m = mesh.simplified(60000)
    if len(m.f) > 30000:
        samples = min(samples, 300)
    pts, face = sample(m, samples, 3)
    if not len(pts):
        return {"samples": 0}
    n = m.normals()[face]
    hits = _ray_hits(pts - n * 1e-4, -n, m.tri)
    ok = np.isfinite(hits)
    t = hits[ok]
    if not len(t):
        return {"samples": 0}
    thin_at = pts[ok][int(np.argmin(t))]
    return {
        "samples": int(len(t)),
        "thinnest": round(float(t.min()), 3),
        "p05": round(float(np.percentile(t, 5)), 3),
        "typical": round(float(np.median(t)), 3),
        "thinnest_at": [round(float(x), 2) for x in thin_at],
    }


# ── printing ────────────────────────────────────────────────────────────────

UPS = {
    "+z": np.eye(3),
    "-z": np.array([[1, 0, 0], [0, -1, 0], [0, 0, -1]], dtype=float),
    "+x": np.array([[0, 0, -1], [0, 1, 0], [1, 0, 0]], dtype=float),
    "-x": np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0]], dtype=float),
    "+y": np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], dtype=float),
    "-y": np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], dtype=float),
}


def as_printed(mesh: Mesh, up: str = "+z") -> Mesh:
    """The part turned so `up` points at the ceiling, sitting on the bed with its corner at the origin."""
    rot = UPS.get(up.lower().replace(" ", ""))
    if rot is None:
        raise ValueError(f'Print direction "{up}" is not one of +z -z +x -x +y -y.')
    m = mesh.transformed(rot)
    lo, _ = m.bbox
    return m.transformed(move=-lo)


def print_report(mesh: Mesh, up: str = "+z", overhang_deg: float = 45.0, bed=(256.0, 256.0, 256.0)) -> dict:
    """What printing this way up would take: bed contact, overhangs that need support, whether it fits."""
    m = as_printed(mesh, up)
    n = m.normals()
    a = m.areas()
    t = m.tri
    zmin = t[:, :, 2].max(axis=1)
    on_bed = (zmin < 0.05) & (n[:, 2] < -0.99)
    down = -n[:, 2]
    # A face needs support when it leans further from upright than the limit and is not lying on the bed.
    needs = (down > math.cos(math.radians(90 - overhang_deg)) + 1e-9) & ~on_bed & (t[:, :, 2].min(axis=1) > 0.05)
    size = m.size
    fits_flat = bool(size[2] <= bed[2] and ((size[0] <= bed[0] and size[1] <= bed[1]) or (size[1] <= bed[0] and size[0] <= bed[1])))
    return {
        "up": up,
        "size": [round(float(x), 2) for x in size],
        "bed_contact_area": round(float(a[on_bed].sum()), 1),
        "overhang_area": round(float(a[needs].sum()), 1),
        "overhang_percent": round(100 * float(a[needs].sum()) / max(float(a.sum()), 1e-9), 1),
        "height": round(float(size[2]), 2),
        "fits_bed": fits_flat,
    }


def best_print_direction(mesh: Mesh, overhang_deg: float = 45.0, bed=(256.0, 256.0, 256.0)) -> list[dict]:
    """Every way up, best first: least support, then most bed contact, then lowest."""
    rows = [print_report(mesh, up, overhang_deg, bed) for up in UPS]
    rows.sort(key=lambda r: (not r["fits_bed"], r["overhang_area"] > 1.0, round(r["overhang_area"], 0), -r["bed_contact_area"], r["height"]))
    return rows


def describe(mesh: Mesh, deep: bool = True) -> dict:
    """Everything worth knowing about a mesh, as numbers."""
    lo, hi = mesh.bbox
    edges = mesh.edge_report()
    out = {
        "name": mesh.name,
        "triangles": int(len(mesh.f)),
        "size": [round(float(x), 3) for x in hi - lo],
        "min": [round(float(x), 3) for x in lo],
        "max": [round(float(x), 3) for x in hi],
        "surface_area": round(mesh.area, 2),
        "bodies": mesh.components(),
        **edges,
    }
    if edges["watertight"]:
        out["volume"] = round(mesh.volume, 2)
        out["center_of_mass"] = [round(float(x), 3) for x in mesh.centroid]
    else:
        out["volume"] = None
        out["note"] = "Not a closed solid, so volume and mass cannot be trusted. It needs repair before printing."
    if deep:
        out["flat_faces"] = flat_faces(mesh)
        out["round_features"] = round_features(mesh)
        out["profile_z"] = profile(mesh, "z")
    return out
