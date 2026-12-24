"""Body panels of the bus: a smooth outer skin, and pieces cut out of it.

The skin is one surface over two numbers: `a` runs around the body (0 = middle of the front, positive over the right
side to the middle of the rear, negative over the left side), `t` runs up (height in metres, above the eaves the way
over the rounded roof edge). A panel is an outline in (a, t) with holes; its points and normals come from the skin
itself, so neighbouring panels reflect the light like one sheet of metal. Metres, +x front, +y up, +z right.
"""

from __future__ import annotations

import math
import sys
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "furniture"))

import bpy  # noqa: E402, F401  (makes mathutils importable)
from kit import Piece, join  # noqa: E402
from mathutils import Vector  # noqa: E402
from mathutils.geometry import delaunay_2d_cdt  # noqa: E402

Outline = Sequence[Sequence[float]]


def curve(points: Outline) -> Callable[[np.ndarray], np.ndarray]:
    """Smooth function through the points (x ascending)."""
    x, y = np.array(points, dtype=float).T
    slope = np.gradient(y, x)

    def at(q: np.ndarray) -> np.ndarray:
        q = np.clip(q, x[0], x[-1])
        i = np.clip(np.searchsorted(x, q, side="right") - 1, 0, len(x) - 2)
        h = x[i + 1] - x[i]
        s = (q - x[i]) / h
        return ((1 + 2 * s) * (1 - s) ** 2 * y[i] + s * (1 - s) ** 2 * h * slope[i]
                + s * s * (3 - 2 * s) * y[i + 1] + s * s * (s - 1) * h * slope[i + 1])

    return at


EAVES = 2.70                 # from here on the side bends over into the roof
EDGE = 0.25                  # radius of that bend
TOP = EAVES + EDGE * math.pi / 2
FRONT = curve([(0.28, 3.91), (0.42, 3.975), (0.62, 4.0), (0.9, 3.99), (1.2, 3.95), (1.7, 3.87), (2.2, 3.765), (EAVES, 3.63)])
REAR = curve([(0.28, -3.90), (0.45, -3.98), (0.9, -4.0), (1.5, -3.985), (2.1, -3.955), (EAVES, -3.90)])
HALF = curve([(0.28, 1.165), (0.5, 1.195), (0.8, 1.2), (1.2, 1.2), (1.8, 1.185), (2.3, 1.158), (EAVES, 1.125)])
BOW, STERN = math.radians(12), math.radians(6)          # how far front and rear are bent, as an angle
R_BOW, R_STERN = 0.30, 0.20                             # radius of the corners between them and the sides


def _frame(t: np.ndarray) -> dict[str, np.ndarray]:
    """Sizes of the horizontal cut at t."""
    phi = np.clip((t - EAVES) / EDGE, 0, math.pi / 2)
    low = np.minimum(t, EAVES)
    inset = EDGE * (1 - np.cos(phi))
    w, xf, xr = HALF(low) - inset, FRONT(low) - inset, REAR(low) + inset
    rc = R_BOW * (1 - 0.3 * phi)
    rr = R_STERN * (1 - 0.3 * phi)
    r1 = (w - rc * (1 - math.sin(BOW))) / math.sin(BOW)
    r2 = (w - rr * (1 - math.sin(STERN))) / math.sin(STERN)
    return {"y": low + EDGE * np.sin(phi), "w": w, "xf": xf, "xr": xr, "rc": rc, "rr": rr, "r1": r1, "r2": r2,
            "xc": xf - r1 * (1 - math.cos(BOW)) - rc * math.cos(BOW),
            "xd": xr + r2 * (1 - math.cos(STERN)) + rr * math.cos(STERN)}


_ref = {k: float(v) for k, v in _frame(np.array(1.2)).items()}
A1 = _ref["r1"] * BOW                                   # end of the bent front
A2 = A1 + _ref["rc"] * (math.pi / 2 - BOW)              # end of the corner: here the side begins
A3 = A2 + _ref["xc"] - _ref["xd"]                       # end of the side
A4 = A3 + _ref["rr"] * (math.pi / 2 - STERN)
A5 = A4 + _ref["r2"] * STERN                            # middle of the rear


def point(a: np.ndarray, t: np.ndarray) -> np.ndarray:
    a, t = np.broadcast_arrays(np.asarray(a, dtype=float), np.asarray(t, dtype=float))
    f, s = _frame(t), np.abs(a)
    bow = BOW * s / A1
    corner = BOW + (math.pi / 2 - BOW) * (s - A1) / (A2 - A1)
    back = math.pi / 2 - (math.pi / 2 - STERN) * (s - A3) / (A4 - A3)
    stern = STERN * (A5 - s) / (A5 - A4)
    where = [s < A1, s < A2, s < A3, s < A4]
    x = np.select(where, [f["xf"] - f["r1"] * (1 - np.cos(bow)), f["xc"] + f["rc"] * np.cos(corner),
                          f["xc"] + (f["xd"] - f["xc"]) * (s - A2) / (A3 - A2), f["xd"] - f["rr"] * np.cos(back)],
                  f["xr"] + f["r2"] * (1 - np.cos(stern)))
    z = np.select(where, [f["r1"] * np.sin(bow), f["w"] - f["rc"] + f["rc"] * np.sin(corner), f["w"],
                          f["w"] - f["rr"] + f["rr"] * np.sin(back)], f["r2"] * np.sin(stern))
    return np.stack([x, f["y"], np.where(a < 0, -z, z)], -1)


def normal(a: np.ndarray, t: np.ndarray, e: float = 1e-4) -> np.ndarray:
    n = np.cross(point(a, t + e) - point(a, t - e), point(a + e, t) - point(a - e, t))
    return n / (np.linalg.norm(n, axis=-1, keepdims=True) + 1e-15)


def around(x: float, y: float, side: int = 1) -> float:
    """The `a` of a place on the side of the body that is given by its distance x from the middle."""
    f = {k: float(v) for k, v in _frame(np.array(y)).items()}
    if x > f["xc"]:
        corner = math.acos(min(1.0, (x - f["xc"]) / f["rc"]))
        return side * (A1 + (corner - BOW) / (math.pi / 2 - BOW) * (A2 - A1))
    return side * (A2 + (A3 - A2) * (f["xc"] - x) / (f["xc"] - f["xd"]))


# ---------------------------------------------------------------- outlines

def fine(outline: Outline, step: float = 0.12) -> list[tuple[float, float]]:
    """The same outline with points no further apart than `step`."""
    out = []
    pts = [tuple(map(float, p)) for p in outline]
    for (a0, b0), (a1, b1) in zip(pts, pts[1:] + pts[:1], strict=True):
        n = max(1, math.ceil(math.hypot(a1 - a0, b1 - b0) / step))
        out += [(a0 + (a1 - a0) * i / n, b0 + (b1 - b0) * i / n) for i in range(n)]
    return out


def soft(corners: Outline, r: float | Sequence[float], seg: int = 4) -> list[tuple[float, float]]:
    """Polygon with round corners; r for all of them or one each."""
    p = [np.array(c, dtype=float) for c in corners]
    n = len(p)
    rs = [float(r)] * n if isinstance(r, (int, float)) else list(r)
    out: list[tuple[float, float]] = []
    for i in range(n):
        b = p[i]
        u, w = p[i - 1] - b, p[(i + 1) % n] - b
        lu, lw = np.linalg.norm(u), np.linalg.norm(w)
        u, w = u / lu, w / lw
        half = math.acos(float(np.clip(u @ w, -1, 1))) / 2
        cut = min(rs[i] / max(1e-6, math.tan(half)), 0.49 * lu, 0.49 * lw)
        if cut < 1e-6:
            out.append(tuple(b))
            continue
        rad = cut * math.tan(half)
        mid = b + (u + w) / np.linalg.norm(u + w) * rad / math.sin(half)
        start, end = b + u * cut - mid, b + w * cut - mid
        a0 = math.atan2(start[1], start[0])
        turn = (math.atan2(end[1], end[0]) - a0 + math.pi) % (2 * math.pi) - math.pi
        out += [(mid[0] + rad * math.cos(a0 + turn * k / seg), mid[1] + rad * math.sin(a0 + turn * k / seg))
                for k in range(seg + 1)]
    return out


def box(a0: float, t0: float, a1: float, t1: float, r: float = 0.0, seg: int = 4) -> list[tuple[float, float]]:
    return soft([(a0, t0), (a1, t0), (a1, t1), (a0, t1)], r, seg)


def grow(outline: Outline, by: float) -> list[tuple[float, float]]:
    """Outline moved outwards (or inwards, by < 0)."""
    p = np.array(outline, dtype=float)
    if area(p) < 0:
        p = p[::-1]
    e = np.roll(p, -1, 0) - p
    n = np.stack([e[:, 1], -e[:, 0]], 1)
    n /= np.linalg.norm(n, axis=1)[:, None] + 1e-12
    before = np.roll(n, 1, 0)
    miter = (n + before) / np.maximum(0.35, 1 + (n * before).sum(1))[:, None]
    return [tuple(q) for q in p + miter * by]


def ribbon(path: Outline, width: float) -> list[tuple[float, float]]:
    """Thin closed outline along a line: a gap between two panels."""
    p = np.array(path, dtype=float)
    d = np.gradient(p, axis=0)
    d /= np.linalg.norm(d, axis=1)[:, None]
    n = np.stack([-d[:, 1], d[:, 0]], 1) * width / 2
    return [tuple(q) for q in np.concatenate([p + n, (p - n)[::-1]])]


def area(p: np.ndarray) -> float:
    return float((p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]).sum()) / 2


def inside(outline: Outline, q: np.ndarray) -> np.ndarray:
    """Which of the points q (n, 2) lie in the polygon."""
    p = np.array(outline, dtype=float)
    a, b = p, np.roll(p, -1, 0)
    x, y = q[:, None, 0], q[:, None, 1]
    cross = (a[None, :, 1] > y) != (b[None, :, 1] > y)
    with np.errstate(divide="ignore", invalid="ignore"):
        at = (b[None, :, 0] - a[None, :, 0]) * (y - a[None, :, 1]) / (b[None, :, 1] - a[None, :, 1]) + a[None, :, 0]
    return (np.sum(cross & (x < at), axis=1) % 2) == 1


def reach(outline: Outline, q: np.ndarray) -> np.ndarray:
    """Distance of the points q to the line of the outline."""
    a = np.array(outline, dtype=float)
    d = np.roll(a, -1, 0) - a
    v = q[:, None] - a[None]
    k = np.clip((v * d[None]).sum(2) / np.maximum(1e-12, (d * d).sum(1))[None], 0, 1)
    return np.linalg.norm(v - k[..., None] * d[None], axis=2).min(1)


# ---------------------------------------------------------------- panels

def mesh2d(outline: Outline, holes: Sequence[Outline] = (), inner: np.ndarray | None = None,
           clear: float = 0.02) -> tuple[np.ndarray, list[tuple[int, ...]]]:
    """Triangles that fill an outline with holes; `inner`: further points to use where they are free."""
    loops = [np.array(outline, dtype=float), *(np.array(h, dtype=float) for h in holes)]
    pts, edges, n = [], [], 0
    for loop in loops:
        pts.append(loop)
        edges += [(n + i, n + (i + 1) % len(loop)) for i in range(len(loop))]
        n += len(loop)
    if inner is not None and len(inner):
        ok = inside(loops[0], inner)
        for loop in loops[1:]:
            ok &= ~inside(loop, inner)
        for loop in loops:
            ok &= reach(loop, inner) > clear
        pts.append(inner[ok])
    flat = np.concatenate(pts)
    v, _, f, *_ = delaunay_2d_cdt([Vector(p) for p in flat], edges, [], 0, 1e-7)
    v = np.array([(p.x, p.y) for p in v])
    mid = np.array([v[list(t)].mean(0) for t in f])
    keep = inside(loops[0], mid)
    for loop in loops[1:]:
        keep &= ~inside(loop, mid)
    return v, [tuple(t) for t, k in zip(f, keep, strict=True) if k]


def panel(outline: Outline, holes: Sequence[Outline] = (), rows: Sequence[float] = (), cols: Sequence[float] = (),
          out: float = 0.0, clear: float = 0.025) -> Piece:
    """Piece of the skin; rows and cols: where it needs points to follow the bend. out: lifted off the skin."""
    grid = np.array([(a, t) for a in cols for t in rows], dtype=float).reshape(-1, 2)
    v, f = mesh2d(outline, holes, grid, clear)
    return lay(v, f, out)


def lay(v: np.ndarray, f: Sequence[Sequence[int]], out: float = 0.0) -> Piece:
    """Flat triangles in (a, t) bent onto the skin."""
    n = normal(v[:, 0], v[:, 1])
    p = point(v[:, 0], v[:, 1]) + n * out
    faces = []
    for tri in f:
        q = p[list(tri)]
        up = np.cross(q[1] - q[0], q[2] - q[0]) @ n[list(tri)].sum(0) > 0
        faces.append(tuple(tri) if up else tuple(tri[::-1]))
    piece = Piece(p, faces, [[(float(v[i, 0]), float(v[i, 1])) for i in tri] for tri in faces])
    piece.nrm = n
    return piece


def rim(outline: Outline, out0: float, out1: float, flip: bool = False,
        keep: Callable[[float, float], bool] | None = None) -> Piece:
    """Narrow wall along an outline between two heights above the skin: the edge of a sheet or of an opening.

    It faces away from the outline's inside (an edge); with flip it faces inwards (an opening). keep(a, t) of the
    middle of an edge says whether it is wanted.
    """
    p = np.array(outline, dtype=float)
    if area(p) < 0:
        p = p[::-1]
    n = normal(p[:, 0], p[:, 1])
    base = point(p[:, 0], p[:, 1])
    m = len(p)
    v = np.concatenate([base + n * out0, base + n * out1])
    e = np.roll(base, -1, 0) - np.roll(base, 1, 0)
    side = np.cross(e, n)
    side /= np.linalg.norm(side, axis=1)[:, None] + 1e-12
    # (a, t) is seen mirrored from outside, so "outwards" has to be measured, not assumed.
    if (side * (point(*np.array(grow(p, 0.004)).T) - base)).sum() < 0:
        side = -side
    if flip:
        side = -side
    faces = []
    for i in range(m):
        j = (i + 1) % m
        if keep is not None and not keep(*((p[i] + p[j]) / 2)):
            continue
        q = (i, j, m + j, m + i)
        turn = np.cross(v[j] - v[i], v[m + i] - v[i]) @ side[i]
        faces.append(q if turn > 0 else q[::-1])
    piece = Piece(v, faces, [[(0.0, 0.0)] * 4 for _ in faces])
    piece.nrm = np.concatenate([side, side])
    return piece


def around_edge(rows: Sequence[float], cols: Sequence[float], closed: bool = True) -> Piece:
    """Band around the whole body: rows of t, columns of a."""
    n = len(cols)
    v = np.array([(a, t) for t in rows for a in cols])
    f = []
    for k in range(len(rows) - 1):
        for i in range(n if closed else n - 1):
            j = (i + 1) % n
            f += [(k * n + i, k * n + j, (k + 1) * n + j), (k * n + i, (k + 1) * n + j, (k + 1) * n + i)]
    return lay(v, f)


__all__ = ["A1", "A2", "A3", "A4", "A5", "EAVES", "EDGE", "FRONT", "HALF", "REAR", "TOP", "Piece", "around",
           "around_edge", "box", "curve", "fine", "grow", "join", "lay", "mesh2d", "normal", "panel", "point",
           "ribbon", "rim", "soft"]
