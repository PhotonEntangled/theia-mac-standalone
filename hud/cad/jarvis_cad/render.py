"""Pictures of parts and assemblies, drawn in plain numpy.

No graphics card, window or display is needed, so this runs anywhere Jarvis
does. The pictures are for checking a design by eye (does it look like the
thing asked for, do parts sit where they should) and for build instructions.
"""
from __future__ import annotations

import math

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .mesh import AXES, Mesh

PALETTE = [
    (0.36, 0.62, 0.90), (0.95, 0.62, 0.25), (0.45, 0.78, 0.52), (0.86, 0.42, 0.46),
    (0.64, 0.55, 0.86), (0.36, 0.76, 0.78), (0.90, 0.80, 0.35), (0.72, 0.52, 0.42),
    (0.55, 0.60, 0.68), (0.88, 0.56, 0.78),
]
BG = (248, 249, 251)
INK = (30, 34, 42)

# Looking direction (from the part towards the eye) and which way is up, for each named view.
VIEWS = {
    "iso": ((1.0, -1.0, 0.8), (0, 0, 1)),
    "iso_back": ((-1.0, 1.0, 0.8), (0, 0, 1)),
    "iso_under": ((1.0, -1.0, -0.8), (0, 0, 1)),
    "front": ((0, -1, 0), (0, 0, 1)),
    "back": ((0, 1, 0), (0, 0, 1)),
    "right": ((1, 0, 0), (0, 0, 1)),
    "left": ((-1, 0, 0), (0, 0, 1)),
    "top": ((0, 0, 1), (0, 1, 0)),
    "bottom": ((0, 0, -1), (0, -1, 0)),
}


def _font(size: int):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _camera(view: str):
    eye, up = VIEWS[view]
    z = np.array(eye, dtype=float)
    z /= np.linalg.norm(z)
    x = np.cross(np.array(up, dtype=float), z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    return np.stack([x, y, z])  # rows: screen right, screen up, towards the eye


def _raster(sx, sy, depth, shade_rgb, ids, clipd, w, h):
    """Fills triangles into colour, depth and id buffers. Nearest to the eye wins."""
    zbuf = np.full(h * w, -np.inf)
    color = np.zeros((h * w, 3), dtype=np.float32)
    idbuf = np.full(h * w, -1, dtype=np.int32)

    x0 = np.clip(np.floor(sx.min(axis=1)).astype(int), 0, w - 1)
    x1 = np.clip(np.ceil(sx.max(axis=1)).astype(int), 0, w - 1)
    y0 = np.clip(np.floor(sy.min(axis=1)).astype(int), 0, h - 1)
    y1 = np.clip(np.ceil(sy.max(axis=1)).astype(int), 0, h - 1)
    span = np.maximum(x1 - x0, y1 - y0) + 1
    area = (sx[:, 1] - sx[:, 0]) * (sy[:, 2] - sy[:, 0]) - (sx[:, 2] - sx[:, 0]) * (sy[:, 1] - sy[:, 0])
    alive = np.abs(area) > 1e-9

    def fill(idx, size):
        # Every triangle in this batch is tested against a size x size block of pixels at once.
        gx = x0[idx][:, None, None] + np.arange(size)[None, None, :]
        gy = y0[idx][:, None, None] + np.arange(size)[None, :, None]
        px = gx + 0.5
        py = gy + 0.5
        ax, ay = sx[idx, 0][:, None, None], sy[idx, 0][:, None, None]
        bx, by = sx[idx, 1][:, None, None], sy[idx, 1][:, None, None]
        cx, cy = sx[idx, 2][:, None, None], sy[idx, 2][:, None, None]
        ar = area[idx][:, None, None]
        w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / ar
        w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / ar
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6) & (gx < w) & (gy < h)
        z = w0 * depth[idx, 0][:, None, None] + w1 * depth[idx, 1][:, None, None] + w2 * depth[idx, 2][:, None, None]
        if clipd is not None:
            cd = w0 * clipd[idx, 0][:, None, None] + w1 * clipd[idx, 1][:, None, None] + w2 * clipd[idx, 2][:, None, None]
            inside &= cd <= 0
        tri_i, yy, xx = np.nonzero(inside)
        if not len(tri_i):
            return
        pix = gy[tri_i, yy, 0] * w + gx[tri_i, 0, xx]
        zz = z[tri_i, yy, xx]
        # Keep, for each pixel, only the nearest of this batch; then keep it if it beats what is there.
        order = np.lexsort((-zz, pix))
        pix, zz, tri_i = pix[order], zz[order], tri_i[order]
        first = np.ones(len(pix), dtype=bool)
        first[1:] = pix[1:] != pix[:-1]
        pix, zz, tri_i = pix[first], zz[first], tri_i[first]
        win = zz > zbuf[pix]
        pix, zz, tri_i = pix[win], zz[win], tri_i[win]
        zbuf[pix] = zz
        color[pix] = shade_rgb[idx[tri_i]]
        idbuf[pix] = ids[idx[tri_i]]

    for size in (2, 4, 8, 16, 32, 64, 128):
        batch = np.nonzero(alive & (span <= size) & (span > size // 2 if size > 2 else span <= 2))[0]
        per = max(1, 3_000_000 // (size * size))
        for s in range(0, len(batch), per):
            fill(batch[s:s + per], size)
    for i in np.nonzero(alive & (span > 128))[0]:
        fill(np.array([i]), int(span[i]))
    return color.reshape(h, w, 3), zbuf.reshape(h, w), idbuf.reshape(h, w)


def render_view(meshes: list[Mesh], view: str = "iso", size: int = 720, section: tuple[str, float] | None = None,
                title: str | None = None, frame: tuple[np.ndarray, np.ndarray] | None = None, max_faces: int = 120_000) -> Image.Image:
    """One picture of the meshes from a named direction.

    `section=("x", 12.0)` cuts everything away on the + side of that plane, to look inside.
    `frame` fixes what the picture covers, so a set of pictures all share one scale.
    """
    meshes = [m for m in meshes if len(m.f)]
    ss = 2
    w = h = size * ss
    img_bg = Image.new("RGB", (size, size), BG)
    if not meshes:
        return img_bg
    budget = max(2000, max_faces // len(meshes))
    light = [m.simplified(budget) for m in meshes]
    tri = np.concatenate([m.tri for m in light])
    part = np.concatenate([np.full(len(m.f), i, dtype=np.int32) for i, m in enumerate(light)])
    base = np.concatenate([np.tile(np.array(m.color[:3], dtype=np.float32), (len(m.f), 1)) for m in light])

    cam = _camera(view)
    p = tri @ cam.T  # (m, 3, 3): right, up, towards the eye
    if frame is None:
        allv = np.concatenate([m.v[np.unique(m.f)] for m in meshes]) @ cam.T
        lo, hi = allv.min(axis=0), allv.max(axis=0)
    else:
        corners = np.array([[frame[i][0], frame[j][1], frame[k][2]] for i in (0, 1) for j in (0, 1) for k in (0, 1)]) @ cam.T
        lo, hi = corners.min(axis=0), corners.max(axis=0)
    extent = max(hi[0] - lo[0], hi[1] - lo[1], 1e-6)
    scale = (w * 0.86) / extent
    cx, cy = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2
    sx = (p[:, :, 0] - cx) * scale + w / 2
    sy = h / 2 - (p[:, :, 1] - cy) * scale
    depth = p[:, :, 2]

    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    n = n / np.where(ln > 1e-30, ln, 1.0)
    facing = n @ cam[2]
    key = np.array([0.35, 0.45, 0.82])
    key = (cam.T @ key) / np.linalg.norm(key)
    lit = 0.38 + 0.62 * np.clip(np.abs(n @ key), 0, 1)
    shade = base * lit[:, None]
    clipd = None
    if section is not None:
        k = AXES[section[0].lower()]
        clipd = tri[:, :, k] - float(section[1])
        # What shows of a face from behind is the inside of a cut part: draw it dark so cuts read clearly.
        shade = np.where((facing < 0)[:, None], base * 0.42, shade)
    else:
        shade = np.where((facing < 0)[:, None], shade * 0.8, shade)

    color, zbuf, idbuf = _raster(sx, sy, depth, shade.astype(np.float32), part, clipd, w, h)
    out = np.empty((h, w, 3), dtype=np.float32)
    out[:] = np.array(BG, dtype=np.float32) / 255.0
    hitm = idbuf >= 0
    out[hitm] = color[hitm]

    # Outlines: where one part ends and another begins, and where the surface steps back sharply.
    edge = np.zeros((h, w), dtype=bool)
    zf = np.where(hitm, zbuf, lo[2] - extent)
    for dy, dx in ((0, 1), (1, 0)):
        a_id, b_id = idbuf[: h - dy, : w - dx], idbuf[dy:, dx:]
        a_z, b_z = zf[: h - dy, : w - dx], zf[dy:, dx:]
        e = (a_id != b_id) | (np.abs(a_z - b_z) > extent * 0.012)
        edge[: h - dy, : w - dx] |= e
        edge[dy:, dx:] |= e
    out[edge] = out[edge] * 0.25

    img = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)
    draw = ImageDraw.Draw(img)
    label = title if title is not None else view.replace("_", " ")
    if section is not None:
        label += f"  ·  cut at {section[0].lower()} = {section[1]:g}"
    draw.text((12, 10), label, fill=INK, font=_font(max(13, size // 42)))
    # A scale bar, so sizes can be read off the picture.
    mm_per_px = extent / (size * 0.86)
    target = mm_per_px * size * 0.22
    nice = 10 ** math.floor(math.log10(max(target, 1e-9)))
    bar = next((m * nice for m in (5, 2, 1) if m * nice <= target), nice)
    px = bar / mm_per_px
    y = size - 18
    draw.line([(14, y), (14 + px, y)], fill=INK, width=2)
    draw.line([(14, y - 4), (14, y + 4)], fill=INK, width=2)
    draw.line([(14 + px, y - 4), (14 + px, y + 4)], fill=INK, width=2)
    draw.text((20 + px, y - 8), f"{bar:g} mm", fill=INK, font=_font(max(12, size // 48)))
    return img


def colorize(meshes: list[Mesh]) -> list[Mesh]:
    """Gives each part its own colour unless it already has one of its own."""
    out = []
    for i, m in enumerate(meshes):
        c = m.meta.get("color") or {"hardware": (0.62, 0.64, 0.68), "space": (0.95, 0.85, 0.45)}.get(m.meta.get("kind")) or PALETTE[i % len(PALETTE)]
        out.append(Mesh(m.v, m.f, m.name, tuple(c), dict(m.meta)))
    return out


def legend(meshes: list[Mesh], width: int) -> Image.Image:
    font = _font(15)
    rows = (len(meshes) + 2) // 3
    img = Image.new("RGB", (width, 14 + rows * 24), BG)
    draw = ImageDraw.Draw(img)
    col = width // 3
    for i, m in enumerate(meshes):
        x, y = 16 + (i % 3) * col, 8 + (i // 3) * 24
        rgb = tuple(int(255 * c) for c in m.color[:3])
        draw.rectangle([x, y + 2, x + 14, y + 16], fill=rgb, outline=INK)
        s = m.size
        draw.text((x + 22, y), f"{m.name}  {s[0]:.0f} x {s[1]:.0f} x {s[2]:.0f} mm", fill=INK, font=font)
    return img


def contact_sheet(meshes: list[Mesh], views=("iso", "front", "right", "top"), size: int = 560,
                  section: tuple[str, float] | None = None, title: str = "", with_legend: bool = True) -> Image.Image:
    """Several views on one sheet: the picture to look at after every build."""
    meshes = colorize(meshes)
    if section is not None and tuple(views) == ("iso", "front", "right", "top"):
        # Look at the cut face, not away from it.
        views = {"x": ("iso", "right"), "y": ("iso_back", "back"), "z": ("iso", "top")}[section[0].lower()]
    cols = 2 if len(views) > 1 else 1
    rows = (len(views) + cols - 1) // cols
    tiles = [render_view(meshes, v, size, section) for v in views]
    head = 40 if title else 0
    leg = legend(meshes, cols * size) if with_legend and len(meshes) > 1 else None
    sheet = Image.new("RGB", (cols * size, head + rows * size + (leg.height if leg else 0)), BG)
    if title:
        ImageDraw.Draw(sheet).text((14, 10), title, fill=INK, font=_font(20))
    for i, t in enumerate(tiles):
        sheet.paste(t, ((i % cols) * size, head + (i // cols) * size))
    if leg:
        sheet.paste(leg, (0, head + rows * size))
    return sheet


def exploded(meshes: list[Mesh], factor: float = 0.6, offsets: dict | None = None) -> list[Mesh]:
    """Parts pushed apart from the middle of the assembly (or by the offsets given), to show how it goes together."""
    if not meshes:
        return []
    los = np.array([m.bbox[0] for m in meshes])
    his = np.array([m.bbox[1] for m in meshes])
    center = (los.min(axis=0) + his.max(axis=0)) / 2
    out = []
    for m in meshes:
        if offsets and m.name in offsets:
            move = np.array(offsets[m.name], dtype=float)
        else:
            lo, hi = m.bbox
            move = ((lo + hi) / 2 - center) * factor
        out.append(m.transformed(move=move))
    return out


def step_images(meshes: list[Mesh], steps: list[dict], size: int = 720, view: str = "iso") -> list[Image.Image]:
    """One picture per build step: what is already together in grey, what this step adds in colour.

    Every picture shares one frame, so the assembly stays put while parts arrive.
    """
    by_name = {m.name: m for m in colorize(meshes)}
    los = np.array([m.bbox[0] for m in by_name.values()])
    his = np.array([m.bbox[1] for m in by_name.values()])
    frame = (los.min(axis=0), his.max(axis=0))
    done: list[str] = []
    out = []
    for n, step in enumerate(steps, 1):
        adds = [p for p in step.get("add", []) if p in by_name]
        shown = []
        for name in done:
            m = by_name[name]
            shown.append(Mesh(m.v, m.f, m.name, (0.80, 0.82, 0.85)))
        shown += [by_name[name] for name in adds]
        out.append(render_view(shown, step.get("view", view), size, title=f"Step {n}: {step.get('title', '')}", frame=frame))
        done += [a for a in adds if a not in done]
    return out
