"""Presentation pictures: the ones a person is shown.

render.py draws flat, labelled sheets for checking a design. This draws the
finished thing the way a product photo would: a perspective camera, smooth
surfaces, a soft shadow on the ground, shading in the corners, clear parts
you can see through, and cutaways with the cut faces filled in. Plain numpy
and scipy, so it runs wherever the build does.
"""
from __future__ import annotations

import math
import re

import numpy as np
from PIL import Image, ImageDraw

from .looks import COLORS, FINISHES, color_of  # noqa: F401
from .mesh import AXES, Mesh
from .render import INK, _font

# Where the eye is, as a direction from the model. The front of a model faces -y.
HERO_VIEWS = {
    "front": (0.42, -1.0, 0.50),
    "front_left": (-0.42, -1.0, 0.50),
    "back": (0.55, 1.0, 0.50),
    "back_left": (-0.55, 1.0, 0.50),
    "side": (1.0, -0.30, 0.32),
    "side_left": (-1.0, -0.30, 0.32),
    "top": (0.25, -0.55, 1.0),
    "low": (0.50, -1.0, 0.18),
}

BODY_TONES = [COLORS["graphite"], COLORS["bone"], COLORS["orange"], COLORS["slate"]]
CAN_TONES = [COLORS["red"], COLORS["blue"], COLORS["green"], COLORS["yellow"]]
_SIDE_WORDS = {"left", "right", "upper", "lower", "top", "bottom", "front", "back", "rear", "inner", "outer", "a", "b", "c", "d"}


def _stem(name: str) -> str:
    words = [w for w in re.split(r"[\s_\-]+", name.lower()) if w]
    while len(words) > 1 and (words[-1] in _SIDE_WORDS or words[-1].isdigit()):
        words.pop()
    return "_".join(words)


def dress(meshes: list[Mesh]) -> list[Mesh]:
    """Decides how each part looks: its own colour and finish when the model gave them, a sensible one when not.

    Printed parts with no colour share a small palette (parts with the same
    name stem, like hopper_upper and hopper_lower, get the same tone). Bought
    parts are recognised by name: cans, screws, servos, boards, windows.
    """
    stems: dict[str, float] = {}
    for m in meshes:
        if m.meta.get("kind", "print") == "print" and not m.meta.get("color"):
            stems[_stem(m.name)] = stems.get(_stem(m.name), 0.0) + float(np.prod(np.maximum(m.size, 1e-6)))
    tone = {s: BODY_TONES[i % len(BODY_TONES)] for i, s in enumerate(sorted(stems, key=lambda s: -stems[s]))}
    out, cans = [], 0
    for m in meshes:
        kind = m.meta.get("kind", "print")
        finish = (m.meta.get("finish") or "").lower()
        color = m.meta.get("color")
        low = m.name.lower()
        if kind == "print":
            color = color or tone[_stem(m.name)]
            finish = finish or "plastic"
        elif kind == "space":
            color, finish = color or (0.98, 0.93, 0.70), finish or "matte"
        else:
            guess_c, guess_f = (0.83, 0.84, 0.86), "metal"
            if re.search(r"window|acrylic|glass|pane|lens|glazing|perspex|polycarbonate", low):
                guess_c, guess_f = COLORS["clear"], "clear"
            elif re.search(r"(^|[_\-\s])can([_\-\s\d]|$)|bottle", low):
                guess_c, guess_f = CAN_TONES[cans % len(CAN_TONES)], "metal"
                cans += 1
            elif re.search(r"servo|motor|stepper", low) and "horn" not in low:
                guess_c, guess_f = (0.30, 0.31, 0.34), "plastic"
            elif re.search(r"uno|arduino|pcb|board|raspberry|esp32|pico", low):
                guess_c, guess_f = (0.20, 0.66, 0.69), "plastic"
            elif re.search(r"belt|tyre|tire|o-?ring|gasket|foot|feet|pad", low):
                guess_c, guess_f = (0.28, 0.28, 0.30), "rubber"
            color = color or guess_c
            finish = finish or guess_f
        if finish not in FINISHES:
            finish = "plastic"
        meta = dict(m.meta)
        meta.update(color=tuple(color[:3]), finish=finish, kind=kind)
        out.append(Mesh(m.v, m.f, m.name, tuple(color[:3]), meta))
    return out


def corner_normals(mesh: Mesh, crease_deg: float = 38.0) -> np.ndarray:
    """A normal for every corner of every triangle: smooth across gentle bends, sharp across real edges."""
    from scipy import sparse

    f = mesh.f
    nf = len(f)
    cross = mesh.cross()
    ln = np.linalg.norm(cross, axis=1, keepdims=True)
    unit = cross / np.where(ln > 1e-30, ln, 1.0)
    if nf == 0:
        return np.zeros((0, 3, 3))
    corners = f.reshape(-1)
    face_of = np.repeat(np.arange(nf), 3)
    inc = sparse.csr_matrix((np.ones(len(corners), dtype=np.float32), (np.arange(len(corners)), corners)), shape=(len(corners), len(mesh.v)))
    pairs = (inc @ inc.T).tocoo()            # corners that share a vertex
    i, j = pairs.row, pairs.col
    keep = np.einsum("ij,ij->i", unit[face_of[i]], unit[face_of[j]]) > math.cos(math.radians(crease_deg))
    w = sparse.csr_matrix((np.ones(int(keep.sum()), dtype=np.float64), (i[keep], face_of[j[keep]])), shape=(len(corners), nf))
    n = w @ cross                            # area-weighted
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.where(ln > 1e-30, n / np.where(ln > 1e-30, ln, 1.0), unit[face_of])
    return n.reshape(nf, 3, 3)


def _gbuffer(sx, sy, near, q, clipd, w, h):
    """Which triangle is nearest at every pixel, and where on it.

    near: per corner, larger is nearer (1/depth for a perspective camera).
    q:    per corner weight that undoes perspective (1/depth, or ones for a parallel view).
    Returns the triangle index (-1 for none), two corrected barycentric weights, and the nearness.
    """
    zbuf = np.full(h * w, -np.inf, dtype=np.float32)
    tbuf = np.full(h * w, -1, dtype=np.int32)
    b0 = np.zeros(h * w, dtype=np.float32)
    b1 = np.zeros(h * w, dtype=np.float32)

    x0 = np.clip(np.floor(sx.min(axis=1)).astype(int), 0, w - 1)
    x1 = np.clip(np.ceil(sx.max(axis=1)).astype(int), 0, w - 1)
    y0 = np.clip(np.floor(sy.min(axis=1)).astype(int), 0, h - 1)
    y1 = np.clip(np.ceil(sy.max(axis=1)).astype(int), 0, h - 1)
    span = np.maximum(x1 - x0, y1 - y0) + 1
    area = (sx[:, 1] - sx[:, 0]) * (sy[:, 2] - sy[:, 0]) - (sx[:, 2] - sx[:, 0]) * (sy[:, 1] - sy[:, 0])
    alive = (np.abs(area) > 1e-9) & (sx.max(axis=1) >= 0) & (sx.min(axis=1) < w) & (sy.max(axis=1) >= 0) & (sy.min(axis=1) < h)

    # Each weight is a plane over the screen: w = a*x + b*y + c, worked out once per triangle.
    safe = np.where(alive, area, 1.0)
    e0 = np.stack([(sy[:, 1] - sy[:, 2]) / safe, (sx[:, 2] - sx[:, 1]) / safe, (sx[:, 1] * sy[:, 2] - sx[:, 2] * sy[:, 1]) / safe], axis=1).astype(np.float32)
    e1 = np.stack([(sy[:, 2] - sy[:, 0]) / safe, (sx[:, 0] - sx[:, 2]) / safe, (sx[:, 2] * sy[:, 0] - sx[:, 0] * sy[:, 2]) / safe], axis=1).astype(np.float32)
    near = near.astype(np.float32)
    q = q.astype(np.float32)
    if clipd is not None:
        clipd = clipd.astype(np.float32)

    def settle(pix, zz, tri_i, p0, p1):
        # Keep, for each pixel, only the nearest of this batch; then keep it if it beats what is there.
        order = np.lexsort((-zz, pix))
        pix, zz, tri_i, p0, p1 = pix[order], zz[order], tri_i[order], p0[order], p1[order]
        first = np.ones(len(pix), dtype=bool)
        first[1:] = pix[1:] != pix[:-1]
        pix, zz, tri_i, p0, p1 = pix[first], zz[first], tri_i[first], p0[first], p1[first]
        win = zz > zbuf[pix]
        pix = pix[win]
        zbuf[pix] = zz[win]
        tbuf[pix] = tri_i[win]
        b0[pix] = p0[win]
        b1[pix] = p1[win]

    def weigh(t, px, py):
        """For pixel centres (px, py) of triangles t: inside or not, nearness, and the two corrected weights."""
        px = px.astype(np.float32)
        py = py.astype(np.float32)
        w0 = e0[t, 0] * px + e0[t, 1] * py + e0[t, 2]
        w1 = e1[t, 0] * px + e1[t, 1] * py + e1[t, 2]
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        z = w0 * near[t, 0] + w1 * near[t, 1] + w2 * near[t, 2]
        p0, p1, p2 = w0 * q[t, 0], w1 * q[t, 1], w2 * q[t, 2]
        tot = p0 + p1 + p2
        tot = np.where(np.abs(tot) > 1e-30, tot, 1.0)
        p0, p1 = p0 / tot, p1 / tot
        if clipd is not None:
            inside &= (p0 * clipd[t, 0] + p1 * clipd[t, 1] + (1.0 - p0 - p1) * clipd[t, 2]) <= 0
        return inside, z, p0, p1

    def fill_blocks(idx, size):
        # Small triangles: each is tested against a size x size block of pixels, all at once.
        n = len(idx)
        gx = (x0[idx][:, None, None] + np.arange(size)[None, None, :]) + np.zeros((1, size, 1), dtype=int)
        gy = (y0[idx][:, None, None] + np.arange(size)[None, :, None]) + np.zeros((1, 1, size), dtype=int)
        t = np.broadcast_to(idx[:, None, None], (n, size, size)).reshape(-1)
        gx, gy = gx.reshape(-1), gy.reshape(-1)
        ok = (gx < w) & (gy < h)
        t, gx, gy = t[ok], gx[ok], gy[ok]
        inside, z, p0, p1 = weigh(t, gx + 0.5, gy + 0.5)
        if inside.any():
            settle((gy * w + gx)[inside], z[inside], t[inside], p0[inside], p1[inside])

    def fill_rows(idx):
        # Large triangles: only the pixels between each row's left and right edge are visited.
        rows = y1[idx] - y0[idx] + 1
        t = np.repeat(idx, rows)
        yy = np.concatenate([np.arange(a, b + 1) for a, b in zip(y0[idx], y1[idx])])
        py = yy + 0.5
        left = np.full(len(t), np.inf)
        rightmost = np.full(len(t), -np.inf)
        for a, b in ((0, 1), (1, 2), (2, 0)):
            ya, yb, xa, xb = sy[t, a], sy[t, b], sx[t, a], sx[t, b]
            dy = yb - ya
            crosses = (np.minimum(ya, yb) - 1.0 <= py) & (py <= np.maximum(ya, yb) + 1.0) & (np.abs(dy) > 1e-12)
            k = np.clip((py - ya) / np.where(np.abs(dy) > 1e-12, dy, 1.0), 0.0, 1.0)
            x = xa + k * (xb - xa)
            left = np.where(crosses, np.minimum(left, x), left)
            rightmost = np.where(crosses, np.maximum(rightmost, x), rightmost)
        flat = ~np.isfinite(left)                       # a row touching only a level edge
        left = np.where(flat, sx[t].min(axis=1), left)
        rightmost = np.where(flat, sx[t].max(axis=1), rightmost)
        xa = np.clip(np.floor(left - 1.0).astype(int), 0, w - 1)
        xb = np.clip(np.ceil(rightmost + 1.0).astype(int), 0, w - 1)
        count = np.maximum(xb - xa + 1, 0)
        step = max(1, int(np.searchsorted(np.cumsum(count), 3_000_000)))
        for s in range(0, len(t), step):
            c = count[s:s + step]
            if not c.sum():
                continue
            tt = np.repeat(t[s:s + step], c)
            gy = np.repeat(yy[s:s + step], c)
            start = np.repeat(xa[s:s + step], c)
            ends = np.cumsum(c)
            gx = start + (np.arange(ends[-1]) - np.repeat(ends - c, c))
            inside, z, p0, p1 = weigh(tt, gx + 0.5, gy + 0.5)
            if inside.any():
                settle((gy * w + gx)[inside], z[inside], tt[inside], p0[inside], p1[inside])

    for size in (2, 4, 8, 16):
        batch = np.nonzero(alive & (span <= size) & (span > size // 2 if size > 2 else span <= 2))[0]
        per = max(1, 2_000_000 // (size * size))
        for s in range(0, len(batch), per):
            fill_blocks(batch[s:s + per], size)
    big = np.nonzero(alive & (span > 16))[0]
    for s in range(0, len(big), 4000):
        fill_rows(big[s:s + 4000])
    return tbuf.reshape(h, w), b0.reshape(h, w), b1.reshape(h, w), zbuf.reshape(h, w)


def _basis(direction):
    back = np.array(direction, dtype=float)
    back /= np.linalg.norm(back)
    right = np.cross((0.0, 0.0, 1.0), back)
    if np.linalg.norm(right) < 1e-6:
        right = np.array([1.0, 0.0, 0.0])
    right /= np.linalg.norm(right)
    up = np.cross(back, right)
    return right, up, back


_POISSON = np.array([(-0.94, -0.40), (0.95, -0.77), (-0.09, -0.93), (0.34, 0.29), (-0.92, 0.46), (-0.82, 0.91), (-0.38, 0.28), (0.97, 0.16),
                     (0.44, -0.98), (0.54, 0.76), (0.15, -0.14), (-0.24, 1.00), (-0.81, -0.88), (-0.38, -0.37), (0.90, 0.61), (0.14, 0.99)])


def render_hero(meshes: list[Mesh], view="front", size=(1200, 1200), section: tuple[str, float] | None = None,
                keep_whole: set | list | None = None, caption: str | None = None, fov: float = 26.0,
                frame: tuple[np.ndarray, np.ndarray] | None = None, ground: bool = True) -> Image.Image:
    """A presentation picture of the meshes.

    view        a name from HERO_VIEWS, or the direction from the model to the eye as (x, y, z).
    section     ("x", 0.0) cuts away everything on the + side of that plane and fills the cut faces in.
    keep_whole  names of parts a section leaves uncut (cans shown whole inside a cut housing, say).
    frame       (low corner, high corner) to aim at, so a set of pictures shares one camera.
    """
    from scipy import ndimage

    meshes = [m for m in dress(meshes) if len(m.f)]
    W, H = (size, size) if isinstance(size, int) else (int(size[0]), int(size[1]))
    ss = 2
    w, h = W * ss, H * ss
    bg_top, bg_bot = np.array([0.94, 0.95, 0.97]), np.array([0.80, 0.82, 0.86])
    grad = (bg_bot[None, :] + (bg_top - bg_bot)[None, :] * np.linspace(1, 0, h)[:, None]).astype(np.float32)
    if not meshes:
        return Image.fromarray((np.repeat(grad[:, None, :], w, axis=1)[::ss, ::ss] ** (1 / 2.2) * 255).astype(np.uint8))

    if section is not None:
        axis = AXES[section[0].lower()]
        at = float(section[1])
        keep_whole = keep_whole or ()
        keep_whole = set(keep_whole)
    solid = [m for m in meshes if m.meta["finish"] != "clear"]
    clear = [m for m in meshes if m.meta["finish"] == "clear"]
    if section is not None:
        clear = [m for m in clear if m.name in keep_whole]   # a cut pane with no thickness to show is only clutter
    if not solid:
        solid, clear = clear, []

    # ── camera ──────────────────────────────────────────────────────────────
    direction = HERO_VIEWS[view] if isinstance(view, str) else view
    right, up, back = _basis(direction)
    pts = np.concatenate([m.v[np.unique(m.f)] for m in meshes])
    if section is not None:
        cut_pts = np.concatenate([m.v[np.unique(m.f)] for m in meshes if m.name not in keep_whole] or [pts])
        kept = cut_pts[cut_pts[:, axis] <= at + 1e-6]
        whole = [m.v[np.unique(m.f)] for m in meshes if m.name in keep_whole]
        pts = np.concatenate([kept] + whole) if len(kept) or whole else pts
    if frame is not None:
        pts = np.array([[frame[i][0], frame[j][1], frame[k][2]] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float)
    lo, hi = pts.min(axis=0), pts.max(axis=0)
    floor_z = float(min(m.bbox[0][2] for m in meshes))
    target = (lo + hi) / 2
    th = math.tan(math.radians(fov) / 2)
    rel = pts - target
    margin = 0.84
    need = np.maximum(np.abs(rel @ right) / (th * margin * w / h), np.abs(rel @ up) / (th * margin)) + rel @ back
    dist = float(need.max())
    eye = target + back * dist
    focal = (h / 2) / th

    def project(tri):
        r = tri - eye
        depth = -(r @ back)
        depth = np.maximum(depth, 1e-3)
        return w / 2 + focal * (r @ right) / depth, h / 2 - focal * (r @ up) / depth, depth

    def stack(group):
        tri = np.concatenate([m.tri for m in group])
        nrm = np.concatenate([corner_normals(m) for m in group])
        owner = np.concatenate([np.full(len(m.f), i, dtype=np.int32) for i, m in enumerate(group)])
        clip = None
        if section is not None:
            clip = np.concatenate([np.full((len(m.f), 3), -1.0) if m.name in keep_whole else m.tri[:, :, axis] - at for m in group])
        return tri, nrm, owner, clip

    tri, nrm, owner, clip = stack(solid)
    sx, sy, depth = project(tri)
    tbuf, b0, b1, zbuf = _gbuffer(sx, sy, 1.0 / depth, 1.0 / depth, clip, w, h)
    hit = tbuf >= 0
    t = tbuf[hit]
    wa, wb = b0[hit][:, None], b1[hit][:, None]
    wc = 1.0 - wa - wb

    # every pixel's ray
    uu = (np.arange(w) + 0.5 - w / 2) / focal
    vv = (h / 2 - (np.arange(h) + 0.5)) / focal
    rays = (-back)[None, None, :] + uu[None, :, None] * right[None, None, :] + vv[:, None, None] * up[None, None, :]
    rays /= np.linalg.norm(rays, axis=2, keepdims=True)
    rays = rays.astype(np.float32)

    P = np.zeros((h, w, 3), dtype=np.float32)
    N = np.zeros((h, w, 3), dtype=np.float32)
    A = np.zeros((h, w, 3), dtype=np.float32)       # colour of the surface
    S = np.zeros((h, w, 3), dtype=np.float32)       # shine, tightness, mirror
    valid = hit.copy()

    pos = tri[t, 0] * wa + tri[t, 1] * wb + tri[t, 2] * wc
    nor = nrm[t, 0] * wa + nrm[t, 1] * wb + nrm[t, 2] * wc
    nor /= np.linalg.norm(nor, axis=1, keepdims=True) + 1e-12
    face = np.cross(tri[t, 1] - tri[t, 0], tri[t, 2] - tri[t, 0])
    rd = rays[hit].astype(np.float64)
    behind = np.einsum("ij,ij->i", face, rd) > 0     # seen from its back: the inside of a solid
    colors = np.array([m.color[:3] for m in solid], dtype=np.float32) ** 2.2    # given as seen on screen; lit in linear light
    shines = np.array([FINISHES[m.meta["finish"]] for m in solid], dtype=np.float32)
    alb = colors[owner[t]]
    shn = shines[owner[t]]
    nor = np.where(behind[:, None], -nor, nor)
    if section is not None:
        # Looking into a cut solid, what is really nearest is the cut face itself: put the pixel there.
        cutm = behind & (clip[t, 0] != -1.0)
        if cutm.any():
            k = (at - eye[axis]) / np.where(np.abs(rd[cutm, axis]) > 1e-9, rd[cutm, axis], 1e-9)
            pos[cutm] = eye[None, :] + rd[cutm] * k[:, None]
            cap = np.zeros(3)
            cap[axis] = 1.0
            nor[cutm] = cap
            alb[cutm] = alb[cutm] * 0.62 + 0.03
            shn[cutm] = FINISHES["matte"]
    P[hit], N[hit], A[hit], S[hit] = pos, nor, alb, shn

    is_ground = np.zeros((h, w), dtype=bool)
    if ground:
        down = rays[:, :, 2] < -1e-6
        k = (floor_z - eye[2]) / np.where(down, rays[:, :, 2], -1.0)
        is_ground = down & ~hit & (k > 0)
        gp = eye[None, :] + rays[is_ground].astype(np.float64) * k[is_ground][:, None]
        P[is_ground] = gp
        N[is_ground] = (0, 0, 1)
        A[is_ground] = (0.90, 0.905, 0.915)
        S[is_ground] = FINISHES["matte"]
        valid |= is_ground

    # ── light and its shadow ────────────────────────────────────────────────
    light = 0.50 * back - 0.62 * right + 0.95 * np.array([0.0, 0.0, 1.0])
    light /= np.linalg.norm(light)
    lr, lu, _ = _basis(light)
    l32 = light.astype(np.float32)
    lv = tri.reshape(-1, 3)
    lx, ly, ld = lv @ lr, lv @ lu, lv @ light
    span_l = max(lx.max() - lx.min(), ly.max() - ly.min(), 1e-6)
    res = 2048
    scale = (res - 8) / span_l
    ox, oy = lx.min(), ly.min()
    smx = ((lx - ox) * scale + 4).reshape(-1, 3)
    smy = ((ly - oy) * scale + 4).reshape(-1, 3)
    snear = ld.reshape(-1, 3)
    _, _, _, smap = _gbuffer(smx, smy, snear, np.ones_like(snear), clip, res, res)
    vp = P[valid]
    vn = N[valid]
    px = (vp @ lr - ox) * scale + 4
    py = (vp @ lu - oy) * scale + 4
    pd = vp @ light
    ndl = np.clip(vn @ light, 0, 1)
    texel = 1.0 / scale
    bias = 0.35 + texel * (1.5 + 2.5 * np.sqrt(np.maximum(1 - ndl * ndl, 0)) / np.maximum(ndl, 0.15))
    lit = np.zeros(len(vp), dtype=np.float32)
    for dx, dy in _POISSON * 2.6:
        ix = np.clip((px + dx).astype(int), 0, res - 1)
        iy = np.clip((py + dy).astype(int), 0, res - 1)
        lit += (pd + bias >= smap[iy, ix])
    lit /= len(_POISSON)
    shadow = np.ones((h, w), dtype=np.float32)
    shadow[valid] = lit
    shadow = ndimage.gaussian_filter(shadow, 1.4)

    # ── shading in corners and where parts meet (screen-space ambient occlusion) ──
    Ph, Nh, Vh = P[::ss, ::ss], N[::ss, ::ss], valid[::ss, ::ss]
    hh, wh = Vh.shape
    med = float(np.median(depth)) if len(depth) else dist
    occ = np.zeros((hh, wh), dtype=np.float32)
    total = 0.0
    model_span = float(np.linalg.norm(hi - lo))
    for radius_mm, weight in ((model_span * 0.012, 1.0), (model_span * 0.035, 0.9), (model_span * 0.09, 0.7)):
        rpx = max(1.5, radius_mm * (focal / ss) / med)
        for a in range(8):
            ang = a * (math.pi / 4) + radius_mm
            dx, dy = int(round(math.cos(ang) * rpx)), int(round(math.sin(ang) * rpx))
            if dx == 0 and dy == 0:
                continue
            ys, yd = (slice(dy, hh), slice(0, hh - dy)) if dy >= 0 else (slice(0, hh + dy), slice(-dy, hh))
            xs, xd = (slice(dx, wh), slice(0, wh - dx)) if dx >= 0 else (slice(0, wh + dx), slice(-dx, wh))
            v = Ph[ys, xs] - Ph[yd, xd]
            d2 = np.einsum("ijk,ijk->ij", v, v)
            vn_ = np.einsum("ijk,ijk->ij", v, Nh[yd, xd])
            o = np.maximum(vn_ - 0.02 * radius_mm, 0) / (d2 + 1e-3) * radius_mm
            o *= (d2 < (radius_mm * 2.5) ** 2) & Vh[ys, xs] & Vh[yd, xd]
            occ[yd, xd] += weight * np.minimum(o, 1.0)
            total += weight
    ao = 1.0 - np.clip(occ / max(total, 1e-6) * 2.6, 0, 0.85)
    ao = ndimage.gaussian_filter(ao, 1.2)
    ao = np.asarray(Image.fromarray(ao).resize((w, h), Image.BILINEAR))

    # ── colour ──────────────────────────────────────────────────────────────
    col = np.repeat(grad[:, None, :], w, axis=1)
    back_col = col.copy()
    V = -rays
    ndl_full = np.clip(N @ l32, 0, 1) * shadow
    half = l32[None, None, :] + V
    half /= np.linalg.norm(half, axis=2, keepdims=True)
    ndh = np.clip((N * half).sum(axis=2), 0, 1)
    ndv = np.clip((N * V).sum(axis=2), 0, 1)
    sky = 0.5 + 0.5 * N[:, :, 2]
    spec = S[:, :, 0] * ndh ** np.maximum(S[:, :, 1], 1.0) * shadow
    rim = S[:, :, 0] * S[:, :, 2] * (1 - ndv) ** 4 * 0.45 * ao
    metal = S[:, :, 2] > 0.8
    env = 0.55 + 0.45 * np.clip(2 * ndv * N[:, :, 2] - V[:, :, 2], -1, 1)   # a bright sky over a darker floor
    amb = ao * (0.30 + 0.28 * sky)
    lit_col = A * (amb + 0.85 * ndl_full)[:, :, None] + (spec + rim)[:, :, None]
    lit_col = np.where(metal[:, :, None], A * (0.25 * amb + 0.45 * ndl_full + 0.55 * env * ao)[:, :, None] + (spec + rim)[:, :, None], lit_col)
    col[valid] = lit_col[valid]
    if ground:
        gd = np.hypot(P[:, :, 0] - np.float32(target[0]), P[:, :, 1] - np.float32(target[1]))
        fade = np.clip((gd - model_span * 0.75) / (model_span * 1.4), 0, 1)[:, :, None] ** 1.2
        gcol = A * (ao * 0.52 + 0.48 * shadow * 1.0)[:, :, None]
        col = np.where(is_ground[:, :, None], gcol * (1 - fade) + back_col * fade, col)

    # ── clear parts over the top ────────────────────────────────────────────
    if clear:
        ctri, cnrm, cowner, _ = stack(clear)
        csx, csy, cdepth = project(ctri)
        ct, cb0, cb1, cz = _gbuffer(csx, csy, 1.0 / cdepth, 1.0 / cdepth, None, w, h)
        seen = (ct >= 0) & (cz > np.where(hit, zbuf, -np.inf))
        if ground:
            # a pane below the floor line is never drawn in front of the floor
            below = np.zeros((h, w), dtype=bool)
            gdepth = -((P[is_ground].astype(np.float64) - eye[None, :]) @ back)
            below[is_ground] = cz[is_ground] < 1.0 / np.maximum(gdepth, 1e-3)
            seen &= ~below
        if seen.any():
            tt = ct[seen]
            a_, b_ = cb0[seen][:, None], cb1[seen][:, None]
            n = cnrm[tt, 0] * a_ + cnrm[tt, 1] * b_ + cnrm[tt, 2] * (1 - a_ - b_)
            n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
            v = V[seen]
            cosv = np.abs(np.einsum("ij,ij->i", n, v))
            n = np.where((np.einsum("ij,ij->i", n, v) < 0)[:, None], -n, n)
            fres = 0.03 + 0.45 * (1 - cosv) ** 3
            r = 2 * cosv[:, None] * n - v
            skyc = bg_top[None, :] * (0.78 + 0.22 * np.clip(r[:, 2:3], 0, 1))
            hv = light[None, :] + v
            hv /= np.linalg.norm(hv, axis=1, keepdims=True)
            glint = np.clip(np.einsum("ij,ij->i", n, hv), 0, 1) ** 200
            tint = (np.array([m.color[:3] for m in clear], dtype=np.float32) ** 2.2)[cowner[tt]]
            k = (0.13 + 0.45 * (1 - cosv) ** 2)[:, None]
            col[seen] = (col[seen] * (1 - k) + tint * k) * (1 - fres[:, None]) + skyc * fres[:, None] + glint[:, None] * 0.9

    img = np.clip(col, 0, 1).astype(np.float32) ** np.float32(1 / 2.2)
    img = img.reshape(H, ss, W, ss, 3).mean(axis=(1, 3))
    out = Image.fromarray((img * 255 + 0.5).astype(np.uint8))
    if caption:
        ImageDraw.Draw(out).text((18, H - 34), caption, fill=INK, font=_font(max(15, H // 60)))
    return out


def side_by_side(images: list[Image.Image], gap: int = 0) -> Image.Image:
    """Pictures of the same height next to each other (a mechanism before and after it moves)."""
    images = [i for i in images if i is not None]
    hgt = max(i.height for i in images)
    sheet = Image.new("RGB", (sum(i.width for i in images) + gap * (len(images) - 1), hgt), (255, 255, 255))
    x = 0
    for i in images:
        sheet.paste(i, (x, 0))
        x += i.width + gap
    return sheet
