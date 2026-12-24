"""Modelling kit for the furniture: real construction parts (boards, table tops, turned legs, bent tubes, lofts).

Units are metres, y is up, +z is the front of the furniture. Every part carries UVs in metres with u along the wood
grain, so library textures show at their real size. `Model` collects the parts of one level of detail, works out
area-weighted normals (a one-step bevel then looks like a rounded edge) and ambient occlusion, and hands plain arrays
to the .glb writer. Runs inside Blender's Python (needs `mathutils`).
"""

from __future__ import annotations

import json
import math
import struct
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence

import bpy  # noqa: F401  (makes mathutils importable)
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import tessellate_polygon
from mathutils.interpolate import poly_3d_calc

Point = Sequence[float]


class Detail:
    """Level of detail that the part functions build for: 0 = near, 1 = far (no bevels, few segments)."""

    lod = 0
    fine = 1.0      # how much of the usual tolerance the far version of the model may use


def far() -> bool:
    return Detail.lod > 0


def srgb(color: str) -> tuple[float, float, float]:
    """'#rrggbb' to linear RGB."""
    v = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    r, g, b = (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v)
    return r, g, b


class Piece:
    """Polygons with one UV per corner. Corners run counter-clockwise seen from outside."""

    def __init__(self, v: Iterable[Point] = (), f: Iterable[Sequence[int]] = (), uv: Iterable[Sequence[Point]] = ()):
        self.v = np.array(list(v), dtype=float).reshape(-1, 3)
        self.f = [tuple(x) for x in f]
        self.uv = [list(x) for x in uv]
        self.uv1: list[list[Point]] | None = None
        # per vertex, for surfaces whose shading is known better than their few polygons tell
        self.nrm: np.ndarray | None = None
        self.col: np.ndarray | None = None  # linear RGB per vertex, multiplied with the colour of the part

    def copy(self) -> Piece:
        p = Piece(self.v, self.f, self.uv)
        p.uv1 = None if self.uv1 is None else [list(x) for x in self.uv1]
        p.nrm = None if self.nrm is None else self.nrm.copy()
        p.col = None if self.col is None else self.col.copy()
        return p

    def at(self, x: float = 0, y: float = 0, z: float = 0) -> Piece:
        self.v = self.v + np.array([x, y, z])
        return self

    def _turn(self, deg: float, a: int, b: int) -> Piece:
        c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        for v in (self.v, self.nrm):
            if v is not None:
                va, vb = v[:, a].copy(), v[:, b].copy()
                v[:, a], v[:, b] = va * c - vb * s, va * s + vb * c
        return self

    def rx(self, deg: float) -> Piece:
        return self._turn(deg, 1, 2)

    def ry(self, deg: float) -> Piece:
        return self._turn(deg, 2, 0)

    def rz(self, deg: float) -> Piece:
        return self._turn(deg, 0, 1)

    def turn(self, rows: Sequence[Point]) -> Piece:
        """Other axes: the rows say what becomes x, y and z."""
        m = np.array(rows, dtype=float)
        self.v = self.v @ m.T
        if self.nrm is not None:
            self.nrm = self.nrm @ m.T
        return self.flip() if np.linalg.det(m) < 0 else self

    def scale(self, x: float, y: float | None = None, z: float | None = None) -> Piece:
        k = np.array([x, x if y is None else y, x if z is None else z])
        self.v = self.v * k
        if self.nrm is not None:
            self.nrm = self.nrm / k
            self.nrm /= np.linalg.norm(self.nrm, axis=1)[:, None] + 1e-12
        return self.flip() if np.prod(k) < 0 else self

    def flip(self) -> Piece:
        """Other winding order (after mirroring)."""
        self.f = [x[::-1] for x in self.f]
        self.uv = [x[::-1] for x in self.uv]
        if self.uv1 is not None:
            self.uv1 = [x[::-1] for x in self.uv1]
        return self

    def mirror(self, axis: int = 0) -> Piece:
        k = [1.0, 1.0, 1.0]
        k[axis] = -1.0
        return self.scale(*k)

    def bend(self, fn: Callable[[np.ndarray], np.ndarray]) -> Piece:
        """Moves every vertex: fn gets and returns an (n, 3) array."""
        self.v = np.asarray(fn(self.v.copy()), dtype=float)
        self.nrm = None
        return self

    def shift_uv(self, u: float, v: float = 0.0) -> Piece:
        self.uv = [[(a + u, b + v) for a, b in x] for x in self.uv]
        return self

    def turn_uv(self) -> Piece:
        """Grain across instead of along."""
        self.uv = [[(b, -a) for a, b in x] for x in self.uv]
        return self

    def fit_uv(self, u0: float, v0: float, u1: float, v1: float) -> Piece:
        """Stretches the UVs onto a rectangle of a texture (for labels, book spines, pictures)."""
        flat = np.array([p for x in self.uv for p in x])
        lo, hi = flat.min(0), flat.max(0)
        k = np.where(hi - lo > 1e-9, hi - lo, 1)
        self.uv = [[(u0 + (a - lo[0]) / k[0] * (u1 - u0), v0 + (b - lo[1]) / k[1] * (v1 - v0)) for a, b in x]
                   for x in self.uv]
        return self


def join(pieces: Iterable[Piece]) -> Piece:
    out = Piece()
    verts, n = [out.v], 0
    pieces = list(pieces)
    for p in pieces:
        verts.append(p.v)
        out.f += [tuple(i + n for i in x) for x in p.f]
        out.uv += p.uv
        n += len(p.v)
    out.v = np.concatenate(verts)
    if any(p.uv1 is not None for p in pieces):
        for p in pieces:
            out.uv1 = (out.uv1 or []) + (p.uv1 if p.uv1 is not None else [[(0.0, 0.0)] * len(x) for x in p.f])
    if any(p.nrm is not None for p in pieces):
        # zero = work it out
        out.nrm = np.concatenate([p.nrm if p.nrm is not None else np.zeros_like(p.v) for p in pieces])
    if any(p.col is not None for p in pieces):
        out.col = np.concatenate([p.col if p.col is not None else np.ones_like(p.v) for p in pieces])
    return out


# ---------------------------------------------------------------- boards

def board(size: Point, bevel: float = 0.003, grain: str = "", loops: Sequence[float] = (), skip: str = "") -> Piece:
    """Sawn board with softened edges, centred on the origin.

    grain: axis of the wood grain (default: the longest side). loops: extra cuts, as distances from both ends along the
    grain, so that shade can change close to a joint. skip: sides nobody sees, e.g. "-y" for the underside.
    """
    axis = "xyz".index(grain) if grain else int(np.argmax(size))
    ax = [axis, (axis + 1) % 3, (axis + 2) % 3]  # along the grain, and the two others (right-handed)
    hl, ha, hb = (size[i] / 2 for i in ax)
    b = 0.0 if far() else min(bevel, 0.45 * min(hl, ha, hb) * 2)
    ends = {("+" if s > 0 else "-") + "xyz"[i]: (k, s) for k, i in enumerate(ax) for s in (1, -1)}
    skipped = {ends[s] for s in skip.split()}
    cuts = sorted({c for d in ([] if far() else loops) for c in (-hl + d, hl - d) if abs(c) < hl - b - 1e-4})
    # An end that nobody sees has no bevel, so the board reaches what it stands against.
    ls = [-hl + b * ((0, -1) not in skipped), *cuts, hl - b * ((0, 1) not in skipped)]
    if b:
        ring = [(ha, -hb + b), (ha, hb - b), (ha - b, hb), (-ha + b, hb), (-ha, hb - b), (-ha, -hb + b),
                (-ha + b, -hb), (ha - b, -hb)]
        side = [(1, 1), None, (2, 1), None, (1, -1), None, (2, -1), None]
    else:
        ring = [(ha, -hb), (ha, hb), (-ha, hb), (-ha, -hb)]
        side = [(1, 1), (2, 1), (1, -1), (2, -1)]
    n = len(ring)
    along = [0.0]
    for i in range(n):
        (a0, b0), (a1, b1) = ring[i], ring[(i + 1) % n]
        along.append(along[-1] + math.hypot(a1 - a0, b1 - b0))
    v: list[Point] = [(x, a, c) for x in ls for a, c in ring]
    f: list[Sequence[int]] = []
    uv: list[Sequence[Point]] = []
    for k in range(len(ls) - 1):
        for i in range(n):
            if side[i] in skipped:
                continue
            j = (i + 1) % n
            f.append((k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i))
            uv.append([(ls[k], along[i]), (ls[k], along[i + 1]), (ls[k + 1], along[i + 1]), (ls[k + 1], along[i])])
    for s in (-1, 1):
        if (0, s) in skipped:
            continue
        base = 0 if s < 0 else (len(ls) - 1) * n
        lx = s * hl
        if b:
            cap0 = len(v)
            cap = [(ha - b, -hb + b), (ha - b, hb - b), (-ha + b, hb - b), (-ha + b, -hb + b)]
            v += [(lx, a, c) for a, c in cap]
            for i in range(4):
                p, q = 2 * i, 2 * i + 1
                quad = (base + p, base + q, cap0 + (i + 1) % 4, cap0 + i)
                tri = (base + q, base + (q + 1) % n, cap0 + (i + 1) % 4)
                cq = [(ls[0 if s < 0 else -1], along[p]), (ls[0 if s < 0 else -1], along[q]),
                      (lx, along[q]), (lx, along[p])]
                ct = [cq[1], (cq[1][0], along[q + 1]), cq[2]]
                f += [quad if s > 0 else quad[::-1], tri if s > 0 else tri[::-1]]
                uv += [cq if s > 0 else cq[::-1], ct if s > 0 else ct[::-1]]
            face = tuple(cap0 + i for i in range(4))
        else:
            cap, face = ring, tuple(base + i for i in range(4))
        # Veneer folds over the end: the face continues the pattern of the +a side.
        cu = [(lx + s * (ha - a), c + along[1] / 2) for a, c in cap]
        f.append(face if s > 0 else face[::-1])
        uv.append(cu if s > 0 else cu[::-1])
    done = Piece(v, f, uv)
    turned = np.empty_like(done.v)
    for k, i in enumerate(ax):
        turned[:, i] = done.v[:, k]
    done.v = turned
    return done


# ---------------------------------------------------------------- plates with a free outline (table tops, seats)

def round_rect(w: float, d: float, r: float, seg: int = 6) -> list[Point]:
    """Outline (x, z) of a rectangle with round corners."""
    if far():
        seg = max(2, seg // 2) if r > 0.012 else 0
    out: list[Point] = []
    for cx, cz, a0 in ((w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, 90), (-w / 2 + r, -d / 2 + r, 180),
                       (w / 2 - r, -d / 2 + r, 270)):
        if not seg:
            out.append((math.copysign(w / 2, cx), math.copysign(d / 2, cz)))
            continue
        for i in range(seg + 1):
            a = math.radians(a0 + 90 * i / seg)
            out.append((cx + r * math.cos(a), cz + r * math.sin(a)))
    return out


def edge(r: float, t: float, steps: int = 2, under: float | None = None) -> list[Point]:
    """Edge profile of a plate of thickness t: round-over of radius r at the top, smaller chamfer below."""
    if far():
        return [(0, 0), (0, t)]
    u = r * 0.6 if under is None else under
    top = [(r * (1 - math.sin(a)), r * (1 - math.cos(a))) for a in (math.pi / 2 * i / steps for i in range(steps + 1))]
    return [*top, (0, t - u), (u, t)]


def slab(outline: Sequence[Point], profile: Sequence[Point], grain: str = "x", bottom: bool = True) -> Piece:
    """Plate with its upper side at y = 0. profile: (inset, depth) from the upper edge down to the lower one."""
    if far():
        profile = [(float(a), float(b)) for a, b in simplify(np.array(profile, dtype=float), 0.006 * Detail.fine)]
    pts = np.array(outline, dtype=float)
    if float((pts[:, 0] * np.roll(pts[:, 1], -1) - np.roll(pts[:, 0], -1) * pts[:, 1]).sum()) < 0:
        pts = pts[::-1]
    n = len(pts)
    e = np.roll(pts, -1, 0) - pts
    nrm = np.stack([e[:, 1], -e[:, 0]], 1)
    nrm /= np.linalg.norm(nrm, axis=1)[:, None] + 1e-12
    prev = np.roll(nrm, 1, 0)
    miter = (nrm + prev) / np.maximum(0.35, 1 + (nrm * prev).sum(1))[:, None]
    rings = [pts - miter * i for i, _ in profile]
    v = [(x, -d, z) for ring, (_, d) in zip(rings, profile, strict=True) for x, z in ring]
    f: list[Sequence[int]] = []
    uv: list[Sequence[Point]] = []
    run = [0.0]
    for (i0, d0), (i1, d1) in zip(profile, profile[1:], strict=False):
        run.append(run[-1] + math.hypot(i1 - i0, d1 - d0))

    def flat(p: Point) -> Point:
        return (p[0], p[1]) if grain == "x" else (p[1], -p[0])

    for k in range(len(profile) - 1):
        for i in range(n):
            j = (i + 1) % n
            f.append((k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i))
            c = [rings[0][i] + nrm[i] * run[k], rings[0][j] + nrm[i] * run[k],
                 rings[0][j] + nrm[i] * run[k + 1], rings[0][i] + nrm[i] * run[k + 1]]
            uv.append([flat(p) for p in c])
    caps = [(0, False)] + ([(len(profile) - 1, True)] if bottom else [])
    for k, down in caps:
        ring = rings[k]
        for tri in tessellate_polygon([[Vector((x, z, 0)) for x, z in ring]]):
            a, b, c = (ring[i] for i in tri)
            area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if abs(area) < 1e-12:
                continue
            # x to the right and z toward the viewer: a triangle that turns clockwise in (x, z) looks up.
            order = tri if (area < 0) != down else tri[::-1]
            f.append(tuple(k * n + i for i in order))
            uv.append([flat(ring[i]) for i in order])
    return Piece(v, f, uv)


def stack(outline: Sequence[Point], levels: Sequence[tuple[float, float]], bottom: bool = False) -> Piece:
    """Plate whose upper side is hollowed or domed: the outline at several sizes (scale, y) from the middle outward."""
    pts = np.array(outline, dtype=float)
    if float((pts[:, 0] * np.roll(pts[:, 1], -1) - np.roll(pts[:, 0], -1) * pts[:, 1]).sum()) < 0:
        pts = pts[::-1]
    mid, n = pts.mean(0), len(pts)
    rings = [mid + (pts - mid) * k for k, _ in levels]
    v = [(mid[0], levels[0][1], mid[1])]
    v += [(x, y, z) for ring, (_, y) in zip(rings, levels, strict=True) for x, z in ring]
    size = float(np.linalg.norm(pts - mid, axis=1).mean())
    down = [0.0]
    for (k0, y0), (k1, y1) in zip(levels, levels[1:], strict=False):
        down.append(down[-1] + max(0.0, math.hypot((k1 - k0) * size, y1 - y0) - abs(k1 - k0) * size))
    f: list[Sequence[int]] = []
    uv: list[Sequence[Point]] = []

    def at(k: int, i: int) -> Point:
        p, out = rings[k][i % n], (pts[i % n] - mid) / size
        return float(p[0] + out[0] * down[k]), float(p[1] + out[1] * down[k])

    for i in range(n):
        f.append((0, 1 + (i + 1) % n, 1 + i))
        uv.append([(float(mid[0]), float(mid[1])), at(0, i + 1), at(0, i)])
        for k in range(len(levels) - 1):
            a, b = 1 + k * n, 1 + (k + 1) * n
            f.append((a + i, a + (i + 1) % n, b + (i + 1) % n, b + i))
            uv.append([at(k, i), at(k, i + 1), at(k + 1, i + 1), at(k + 1, i)])
    if bottom:
        last = 1 + (len(levels) - 1) * n
        f.append(tuple(last + i for i in range(n)))
        uv.append([at(len(levels) - 1, i) for i in range(n)])
    return Piece(v, f, uv)


# ---------------------------------------------------------------- turned, bent and lofted parts

def simplify(points: np.ndarray, tol: float) -> np.ndarray:
    """Douglas-Peucker on a polyline."""
    if len(points) < 3:
        return points
    a, b = points[0], points[-1]
    ab = b - a
    t = np.clip(((points - a) @ ab) / max(1e-12, ab @ ab), 0, 1)
    dist = np.linalg.norm(points - (a + t[:, None] * ab), axis=1)
    i = int(np.argmax(dist))
    if dist[i] < tol:
        return np.array([a, b])
    return np.concatenate([simplify(points[:i + 1], tol)[:-1], simplify(points[i:], tol)])


def lathe(profile: Sequence[Point], seg: int = 20, grain: str = "u") -> Piece:
    """Turned part around the y axis. profile: (radius, y) from the bottom up; the outside is on its right."""
    prof = np.array(profile, dtype=float)
    if far():
        seg = max(6, round(seg * 0.4))
        prof = simplify(prof, 0.006 * Detail.fine)
    rmax = prof[:, 0].max()
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(prof, axis=0), axis=1))])
    v: list[Point] = []
    rows: list[list[int]] = []
    for r, y in prof:
        if r < 1e-6:
            rows.append([len(v)] * seg)
            v.append((0, y, 0))
        else:
            rows.append(list(range(len(v), len(v) + seg)))
            v += [(r * math.sin(2 * math.pi * i / seg), y, r * math.cos(2 * math.pi * i / seg)) for i in range(seg)]
    f, uv = [], []
    for k in range(len(prof) - 1):
        for i in range(seg):
            j = (i + 1) % seg
            ids = [rows[k][i], rows[k][j], rows[k + 1][j], rows[k + 1][i]]
            u0, u1 = 2 * math.pi * rmax * i / seg, 2 * math.pi * rmax * (i + 1) / seg
            c = [(u0, run[k]), (u1, run[k]), (u1, run[k + 1]), (u0, run[k + 1])]
            keep = [q for q in range(4) if ids[q] != ids[(q + 1) % 4]]
            if len(keep) < 3:
                continue
            f.append(tuple(ids[q] for q in keep))
            uv.append([c[q] for q in keep])
    p = Piece(v, f, uv)
    return p.turn_uv() if grain == "y" else p


def spline(points: Sequence[Point], n: int) -> np.ndarray:
    """Smooth curve through the points (centripetal Catmull-Rom), n samples evenly spaced by length."""
    p = np.array(points, dtype=float)
    p = np.concatenate([2 * p[:1] - p[1:2], p, 2 * p[-1:] - p[-2:-1]])
    out = []
    for i in range(1, len(p) - 2):
        p0, p1, p2, p3 = p[i - 1:i + 3]
        t = np.cumsum([0] + [max(1e-6, np.linalg.norm(b - a) ** 0.5) for a, b in ((p0, p1), (p1, p2), (p2, p3))])
        s = np.linspace(t[1], t[2], 24, endpoint=False)[:, None]
        a1 = (t[1] - s) / (t[1] - t[0]) * p0 + (s - t[0]) / (t[1] - t[0]) * p1
        a2 = (t[2] - s) / (t[2] - t[1]) * p1 + (s - t[1]) / (t[2] - t[1]) * p2
        a3 = (t[3] - s) / (t[3] - t[2]) * p2 + (s - t[2]) / (t[3] - t[2]) * p3
        b1 = (t[2] - s) / (t[2] - t[0]) * a1 + (s - t[0]) / (t[2] - t[0]) * a2
        b2 = (t[3] - s) / (t[3] - t[1]) * a2 + (s - t[1]) / (t[3] - t[1]) * a3
        out.append((t[2] - s) / (t[2] - t[1]) * b1 + (s - t[1]) / (t[2] - t[1]) * b2)
    return resample(np.concatenate([*out, p[-2:-1]]), n)


def resample(points: np.ndarray, n: int) -> np.ndarray:
    points = np.asarray(points, dtype=float)
    d = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))])
    t = np.linspace(0, d[-1], n)
    return np.stack([np.interp(t, d, points[:, k]) for k in range(points.shape[1])], 1)


def rounded(points: Sequence[Point], r: float, seg: int = 4) -> np.ndarray:
    """Polyline whose inner corners are bent with radius r (like tube or rod)."""
    p = np.array(points, dtype=float)
    seg = 1 if far() else seg
    out = [p[0]]
    for a, b, c in zip(p, p[1:], p[2:], strict=False):
        u, w = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
        half = math.acos(float(np.clip(u @ w, -1, 1))) / 2
        cut = min(r / max(1e-6, math.tan(half)), 0.48 * np.linalg.norm(a - b), 0.48 * np.linalg.norm(c - b))
        for i in range(seg + 1):
            t = i / seg
            out.append((1 - t) ** 2 * (b + u * cut) + 2 * t * (1 - t) * b + t ** 2 * (b + w * cut))
    out.append(p[-1])
    return np.array(out)


def frames(path: np.ndarray, closed: bool = False, up: Point = (0, 1, 0)) -> list[tuple[np.ndarray, np.ndarray]]:
    """Two directions across the path at every point, carried along without twist."""
    n = len(path)
    if closed:
        tan = np.roll(path, -1, 0) - np.roll(path, 1, 0)
    else:
        tan = np.gradient(path, axis=0)
    tan = tan / (np.linalg.norm(tan, axis=1)[:, None] + 1e-12)
    ref = np.array(up, dtype=float)
    if abs(tan[0] @ ref) > 0.95:
        ref = np.array([1.0, 0, 0])
    a = np.cross(tan[0], ref)
    a /= np.linalg.norm(a)
    out = []
    for i in range(n):
        if i:
            axis = np.cross(tan[i - 1], tan[i])
            s, c = np.linalg.norm(axis), float(tan[i - 1] @ tan[i])
            if s > 1e-9:
                axis /= s
                a = a * c + np.cross(axis, a) * s + axis * (axis @ a) * (1 - c)
        a = a - tan[i] * (a @ tan[i])
        a /= np.linalg.norm(a)
        out.append((a.copy(), np.cross(tan[i], a)))
    return out


def loft(rings: Sequence[np.ndarray], caps: bool | tuple[bool, bool] = True, closed: bool = False) -> Piece:
    """Skin over closed cross-sections with equal point counts, each counter-clockwise seen from the far end.

    u runs along, v around.
    """
    rs = np.array(rings, dtype=float)
    m, n = rs.shape[:2]
    mids = rs.mean(1)
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(mids, axis=0), axis=1))])
    around = np.concatenate([[0], np.cumsum(np.linalg.norm(np.roll(rs, -1, 1) - rs, axis=2).mean(0))])
    f, uv = [], []
    for k in range(m if closed else m - 1):
        k2 = (k + 1) % m
        a0 = along[k]
        a1 = along[k + 1] if k + 1 < m else along[-1] + float(np.linalg.norm(mids[0] - mids[-1]))
        for i in range(n):
            j = (i + 1) % n
            f.append((k * n + i, k * n + j, k2 * n + j, k2 * n + i))
            uv.append([(a0, around[i]), (a0, around[i + 1]), (a1, around[i + 1]), (a1, around[i])])
    p = Piece(rs.reshape(-1, 3), f, uv)
    cap = caps if isinstance(caps, tuple) else (caps, caps)
    if not closed:
        for on, k, s in ((cap[0], 0, -1), (cap[1], m - 1, 1)):
            if on:
                ring = rs[k]
                c = ring.mean(0)
                x = ring[0] - c
                x = x / (np.linalg.norm(x) + 1e-12)
                nn = np.cross(ring[0] - c, ring[max(1, n // 4)] - c)
                y = np.cross(nn / (np.linalg.norm(nn) + 1e-12), x)
                face = tuple(k * n + i for i in range(n))
                fu: list[Point] = [(float((q - c) @ x), float((q - c) @ y)) for q in ring]
                p.f.append(face[::-1] if s < 0 else face)
                p.uv.append(fu[::-1] if s < 0 else fu)
    return p


def circle(r: float, n: int) -> list[Point]:
    return [(r * math.cos(2 * math.pi * i / n), r * math.sin(2 * math.pi * i / n)) for i in range(n)]


def tube(path: Sequence[Point] | np.ndarray, r: float | Sequence[float] = 0.01, sides: int = 8,
         section: Sequence[Point] | None = None, caps: bool = True, closed: bool = False,
         up: Point = (0, 1, 0)) -> Piece:
    """Rod or moulding along a path. r may change along it; section: own cross-section (a, b), scaled by r."""
    pts = np.array(path, dtype=float)
    rad = np.full(len(pts), r, dtype=float) if np.isscalar(r) else np.asarray(r, dtype=float)
    if far():
        sides = max(4, sides // 2)
        if len(pts) > 3 and not closed:
            keep = simplify(np.concatenate([pts, rad[:, None]], 1), 0.008 * Detail.fine)
            pts, rad = keep[:, :3], keep[:, 3]
    sec = np.array(section if section is not None else circle(1, sides))
    rings = [p + rr * (sec[:, :1] * a + sec[:, 1:] * b)
             for p, rr, (a, b) in zip(pts, rad, frames(pts, closed, up), strict=True)]
    return loft(rings, caps, closed)


def sheet(grid: np.ndarray, thickness: float = 0.0, uv: np.ndarray | None = None) -> Piece:
    """Surface over a grid [rows][columns] of points (rows go up, columns to the right, seen from outside).

    UVs follow the length of the middle row and column. With a thickness the sheet gets a back side and rims.
    """
    g = np.asarray(grid, dtype=float)
    nr, nc = g.shape[:2]
    if uv is None:
        us = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(g[nr // 2], axis=0), axis=1))])
        vs = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(g[:, nc // 2], axis=0), axis=1))])
        uv = np.stack(np.broadcast_arrays(us[None, :], vs[:, None]), 2)
    v = g.reshape(-1, 3)
    f, c = [], []

    def quad(a: int, b: int, d: int, e: int, off: int = 0, back: bool = False) -> None:
        ids, cs = [a, b, d, e], [tuple(uv[i // nc][i % nc]) for i in (a, b, d, e)]
        ids = [i + off for i in ids]
        f.append(tuple(ids[::-1] if back else ids))
        c.append(cs[::-1] if back else cs)

    for i in range(nr - 1):
        for j in range(nc - 1):
            quad(i * nc + j, i * nc + j + 1, (i + 1) * nc + j + 1, (i + 1) * nc + j)
    if thickness:
        du, dv = np.gradient(g, axis=1), np.gradient(g, axis=0)
        nn = np.cross(du, dv)
        nn /= np.linalg.norm(nn, axis=2)[:, :, None] + 1e-12
        v = np.concatenate([v, (g - nn * thickness).reshape(-1, 3)])
        off = nr * nc
        for i in range(nr - 1):
            for j in range(nc - 1):
                quad(i * nc + j, i * nc + j + 1, (i + 1) * nc + j + 1, (i + 1) * nc + j, off, True)
        rim = [j for j in range(nc)] + [i * nc + nc - 1 for i in range(1, nr)]
        rim += [(nr - 1) * nc + j for j in range(nc - 2, -1, -1)] + [i * nc for i in range(nr - 2, 0, -1)]
        for a, b in zip(rim, rim[1:] + rim[:1], strict=True):
            f.append((a, a + off, b + off, b))
            ua, ub = tuple(uv[a // nc][a % nc]), tuple(uv[b // nc][b % nc])
            c.append([ua, (ua[0], ua[1] - thickness), (ub[0], ub[1] - thickness), ub])
    return Piece(v, f, c)


def panel(w: float, h: float, rect: Sequence[float] = (0, 0, 1, 1)) -> Piece:
    """Single upright rectangle that looks toward +z, with a rectangle (u0, v0, u1, v1) of a texture on it."""
    u0, v0, u1, v1 = rect
    return Piece([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [(0, 1, 2, 3)],
                 [[(u0, v0), (u1, v0), (u1, v1), (u0, v1)]])


# ---------------------------------------------------------------- model

class Model:
    """Parts of one furniture model at one level of detail."""

    def __init__(self, name: str, size: Point, stands: str = "floor"):
        self.name = name
        self.w, self.d, self.h = size
        self.stands = stands  # "floor", "table", "wall" or "ceiling" (then it hangs down from y = 0)
        self.parts: list[tuple[Piece, str, tuple[float, float, float], str, float]] = []
        self.occluders: list[Piece] = []  # things beside the model that take its light but do not belong to it
        self.rng = np.random.default_rng(abs(hash_name(name)))

    def add(self, piece: Piece, slot: str, color: str | None = None, name: str = "", crease: float = 50,
            wander: bool = True) -> Piece:
        """slot: material name (see furniture-models.js). color: '#rrggbb' painted into the vertices.

        name: own mesh that the program can find ("ekran", "pano-yuz"). wander: start the texture somewhere else than
        the neighbours do, as if each part was cut from another place of the plank.
        """
        if not piece.f:
            return piece
        if wander and slot[:2] in ("p:", "m:"):
            piece.shift_uv(*(round(float(x), 3) for x in self.rng.uniform(0, 1.7, 2)))
        self.parts.append((piece, slot, srgb(color) if color else (1.0, 1.0, 1.0), name, crease))
        return piece

    def bounds(self) -> tuple[np.ndarray, np.ndarray]:
        pts = np.concatenate([p.v for p, *_ in self.parts if len(p.v)])
        return pts.min(0), pts.max(0)

    def meshes(self, ao: AO | TakenOver | None = None) -> list[dict]:
        """Triangles by material slot: positions, normals, uv, uv1, colour (with ambient occlusion), the light that
        this occlusion leaves, and indices."""
        groups: dict[tuple[str, str], list] = defaultdict(list)
        for part in self.parts:
            groups[(part[3], part[1])].append(part)
        out = []
        for (name, slot), parts in groups.items():
            chunks = [corners(piece, color, crease) for piece, _, color, _, crease in parts]
            pos, nrm, uv, col = (np.concatenate([c[k] for c in chunks]) for k in (0, 1, 2, 4))
            uv1 = None
            if any(c[3] is not None for c in chunks):
                uv1 = np.concatenate([np.zeros_like(c[2]) if c[3] is None else c[3] for c in chunks])
            key = np.concatenate([np.round(pos / 2e-5), np.round(nrm * 200), np.round(uv * 5e3), np.round(col * 255)]
                                 + ([np.round(uv1 * 8192)] if uv1 is not None else []), 1).astype(np.int64)
            _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
            mesh = {"name": name, "slot": slot, "pos": pos[first], "nrm": nrm[first], "uv": uv[first],
                    "uv1": None if uv1 is None else uv1[first], "col": col[first], "idx": inverse.reshape(-1, 3)}
            tri = mesh["idx"]
            mesh["idx"] = tri[(tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 2] != tri[:, 0])]
            out.append(mesh)
        if ao is not None:
            for mesh in out:
                mesh["lit"] = ao.shade(mesh["pos"], mesh["nrm"], mesh["idx"])
                mesh["col"] = mesh["col"] * mesh["lit"][:, None]
        return out

    def triangles(self) -> int:
        return sum(len(x) - 2 for p, *_ in self.parts for x in p.f)


def hash_name(name: str) -> int:
    h = 2166136261
    for ch in name.encode():
        h = ((h ^ ch) * 16777619) & 0xFFFFFFFF
    return h


def corners(piece: Piece, color: tuple[float, float, float], crease: float):
    """Per triangle corner: position, normal (weighted by area, split at sharp edges), uv, uv1, colour."""
    v = piece.v
    key = np.round(v / 1e-5).astype(np.int64)
    _, weld = np.unique(key, axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    fn, tri_of = [], []
    for ids in piece.f:
        p = v[list(ids)]
        n = np.cross(p - p[0], np.roll(p, -1, 0) - p[0]).sum(0) / 2  # Newell: length = area
        fn.append(n)
    fn_arr = np.array(fn).reshape(-1, 3)
    area = np.linalg.norm(fn_arr, axis=1)
    unit = fn_arr / (area[:, None] + 1e-15)
    at: dict[int, list[int]] = defaultdict(list)
    for fi, ids in enumerate(piece.f):
        for i in ids:
            at[weld[i]].append(fi)
    limit = math.cos(math.radians(crease))
    pos, nrm, uv, uv1, own = [], [], [], [], []
    for fi, ids in enumerate(piece.f):
        if area[fi] < 1e-13:
            continue
        cn = []
        for i in ids:
            if piece.nrm is not None and piece.nrm[i].any():
                cn.append(piece.nrm[i])
                continue
            near = at[weld[i]]
            keep = [g for g in near if unit[g] @ unit[fi] > limit]
            s = fn_arr[keep].sum(0)
            ln = np.linalg.norm(s)
            cn.append(s / ln if ln > 1e-12 else unit[fi])
        for tri in fan(v, ids):
            tri_of.append(fi)
            for k in tri:
                pos.append(v[ids[k]])
                own.append(ids[k])
                nrm.append(cn[k])
                uv.append(piece.uv[fi][k])
                if piece.uv1 is not None:
                    uv1.append(piece.uv1[fi][k])
    pos_a = np.array(pos).reshape(-1, 3)
    return (pos_a, np.array(nrm).reshape(-1, 3), np.array(uv, dtype=float).reshape(-1, 2),
            np.array(uv1, dtype=float).reshape(-1, 2) if piece.uv1 is not None else None,
            np.array(color) * (np.ones_like(pos_a) if piece.col is None else piece.col[own]))


def fan(v: np.ndarray, ids: Sequence[int]) -> list[tuple[int, int, int]]:
    """Triangles of a polygon: the shorter diagonal for quads, ear clipping above that."""
    n = len(ids)
    if n == 3:
        return [(0, 1, 2)]
    if n == 4:
        a, b, c, d = (v[i] for i in ids)
        if np.sum((a - c) ** 2) <= np.sum((b - d) ** 2) + 1e-12:
            return [(0, 1, 2), (0, 2, 3)]
        return [(0, 1, 3), (1, 2, 3)]
    tris = tessellate_polygon([[Vector(v[i]) for i in ids]])
    p = v[list(ids)]
    nn = np.cross(p - p[0], np.roll(p, -1, 0) - p[0]).sum(0)
    return [t if np.cross(p[t[1]] - p[t[0]], p[t[2]] - p[t[0]]) @ nn > 0 else t[::-1] for t in map(tuple, tris)]


# ---------------------------------------------------------------- shade

def hemisphere(n: int) -> np.ndarray:
    """n directions around +z, more of them near the axis (cosine weighted), evenly spread."""
    i = np.arange(n) + 0.5
    phi = i * math.pi * (3 - math.sqrt(5))
    r = np.sqrt(i / n)
    return np.stack([r * np.cos(phi), r * np.sin(phi), np.sqrt(np.maximum(0, 1 - r * r))], 1)


class AO:
    """How much of the room light reaches a point, from rays against the model and what it stands on."""

    def __init__(self, model: Model, reach: float = 0.8, rays: int = 96, strength: float = 0.9, falloff: float = 1.3):
        verts, polys, n = [], [], 0
        lo, hi = model.bounds()
        span = 3.0
        if model.stands == "wall":
            back = float(lo[2])
            ground = Piece([(-span, -span, back), (span, -span, back), (span, span, back), (-span, span, back)],
                           [(0, 1, 2, 3)],
                           [[(0, 0)] * 4])
        else:
            ground = Piece([(-span, 0, -span), (-span, 0, span), (span, 0, span), (span, 0, -span)], [(0, 1, 2, 3)],
                           [[(0, 0)] * 4])
            if model.stands == "ceiling":
                ground.flip()
        # light passes glass
        for p in [q for q, slot, *_ in model.parts if slot[:2] != "g:"] + [ground, *model.occluders]:
            verts += [tuple(x) for x in p.v]
            polys += [tuple(i + n for i in x) for x in p.f]
            n += len(p.v)
        self.tree = BVHTree.FromPolygons(verts, polys)
        self.dirs = hemisphere(rays)
        self.reach, self.strength, self.falloff = reach, strength, falloff

    def light(self, pos: np.ndarray, nrm: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Light 0..1 per point, and whether the point is buried inside another part."""
        out, inside = np.ones(len(pos)), np.zeros(len(pos), dtype=bool)
        cast, reach = self.tree.ray_cast, self.reach
        for i, (p, n) in enumerate(zip(pos, nrm, strict=True)):
            t = np.cross(n, (0, 1, 0) if abs(n[1]) < 0.9 else (1, 0, 0))
            t = t / (np.linalg.norm(t) + 1e-12)
            dirs = self.dirs @ np.stack([t, np.cross(n, t), n])
            o = Vector(p + n * 0.0015)
            occ, back = 0.0, 0
            for d in dirs.tolist():
                hit, hn, _, dist = cast(o, d, reach)
                if hit is not None:
                    occ += (1 - dist / reach) ** self.falloff
                    if hn[0] * d[0] + hn[1] * d[1] + hn[2] * d[2] > 0 and dist < 0.25:
                        back += 1
            out[i] = 1 - self.strength * occ / len(dirs)
            inside[i] = back > 0.55 * len(dirs)
        return out, inside

    def shade(self, pos: np.ndarray, nrm: np.ndarray, idx: np.ndarray) -> np.ndarray:
        light, inside = self.light(pos, nrm)
        if inside.any():
            # A joint hides its end inside the other part; its shade must not bleed along the visible length.
            total, count = np.zeros(len(pos)), np.zeros(len(pos))
            for a, b in ((0, 1), (1, 2), (2, 0)):
                for x, y in ((idx[:, a], idx[:, b]), (idx[:, b], idx[:, a])):
                    ok = inside[x] & ~inside[y]
                    np.add.at(total, x[ok], light[y[ok]])
                    np.add.at(count, x[ok], 1)
            light = np.where(inside, np.where(count > 0, total / np.maximum(count, 1), 0.55), light)
        return np.clip(light, 0.12, 1)


class TakenOver:
    """Shade of a light version: that of the near version at the same places, so that nothing jumps when they change.

    The corners of its large faces mostly lie in a niche, whose own shade would cover the whole face. So the shade is
    looked up at points all over the faces, and the corners get the values that come closest to it (least squares).
    """

    def __init__(self, near: list[dict], own: AO):
        self.own = own
        first = np.cumsum([0] + [len(mesh["pos"]) for mesh in near])
        self.pos = np.concatenate([mesh["pos"] for mesh in near]).astype(float)
        self.lit = np.concatenate([mesh["lit"] for mesh in near])
        self.tri = np.concatenate([mesh["idx"] + k for mesh, k in zip(near, first, strict=False)])
        self.tree = BVHTree.FromPolygons(self.pos.tolist(), self.tri.tolist())
        size = np.ptp(self.pos, axis=0).max()
        self.reach = min(0.03, 0.08 * float(size))

    def look_up(self, pos: np.ndarray, nrm: np.ndarray) -> np.ndarray:
        """Shade of the closest surface that faces the same way; the own light where there is none."""
        out = np.full(len(pos), np.nan)
        for i, (p, n) in enumerate(zip(pos.tolist(), nrm.tolist(), strict=True)):
            around = [(dist, k, at) for at, hn, k, dist in self.tree.find_nearest_range(p, self.reach)
                      if hn[0] * n[0] + hn[1] * n[1] + hn[2] * n[2] > 0.6]
            if around:
                _, k, at = min(around, key=lambda x: x[0])
                out[i] = np.dot(poly_3d_calc(self.pos[self.tri[k]].tolist(), at), self.lit[self.tri[k]])
        alone = np.isnan(out)
        out[alone] = self.own.light(pos[alone], nrm[alone])[0]
        return np.clip(out, 0.12, 1)

    def shade(self, pos: np.ndarray, nrm: np.ndarray, idx: np.ndarray) -> np.ndarray:
        a, b, c = (pos[idx[:, k]] for k in range(3))
        area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
        count = np.clip(np.ceil(area / 0.002), 4, 48).astype(int)
        tri = np.repeat(np.arange(len(idx)), count)
        turn = np.arange(len(tri)) - np.repeat(np.cumsum(count) - count, count)
        u, v = (0.5 + turn * 0.7549) % 1, (0.5 + turn * 0.5698) % 1  # spreads evenly for any number of points
        u, v = np.where(u + v > 1, 1 - u, u), np.where(u + v > 1, 1 - v, v)
        share, at = np.stack([1 - u - v, u, v], 1), idx[tri]
        n = (nrm[at] * share[..., None]).sum(1)
        light = self.look_up((pos[at] * share[..., None]).sum(1), n / (np.linalg.norm(n, axis=1)[:, None] + 1e-12))
        # Dark places count less, as other parts mostly hide them.
        weight = area[tri] / count[tri] * np.minimum(1, (light / 0.4) ** 2)
        matrix, right = np.zeros((len(pos), len(pos))), np.zeros(len(pos))
        around, bright = np.full(len(pos), 1e-12), np.zeros(len(pos))
        for i in range(3):
            np.add.at(right, at[:, i], weight * share[:, i] * light)
            np.add.at(around, at[:, i], weight)
            np.add.at(bright, at[:, i], weight * light)
            for j in range(3):
                np.add.at(matrix, (at[:, i], at[:, j]), weight * share[:, i] * share[:, j])
        # A small pull toward the mean of the faces around a corner keeps thin ones from swinging.
        matrix[np.diag_indices(len(pos))] += 0.02 * around
        return np.clip(np.linalg.solve(matrix, right + 0.02 * bright), 0.12, 1)


def contact_shadow(model: Model, res: int = 96) -> tuple[np.ndarray, tuple[float, ...]]:
    """Soft shade that the model throws on what it stands on: darkness 0..1 [rows][columns], and its rectangle.

    Rectangle: (min x, max x, min z, max z) on the floor, or (min x, max x, min y, max y) on the wall. Row 0 is min z or
    max y.
    """
    lo, hi = model.bounds()
    wall = model.stands == "wall"
    tall = float(hi[2] - lo[2]) * 3 if wall else float(hi[1])
    ao = AO(model, reach=min(1.3, 0.12 + 1.6 * tall), rays=72, strength=1.0, falloff=0.8)
    margin = min(0.3, 0.02 + 0.35 * tall)
    a0, a1 = lo[0] - margin, hi[0] + margin
    b0, b1 = (lo[1] - margin, hi[1] + margin) if wall else (lo[2] - margin, hi[2] + margin)
    xs = a0 + (np.arange(res) + 0.5) / res * (a1 - a0)
    ys = b0 + (np.arange(res) + 0.5) / res * (b1 - b0)
    gx, gy = np.meshgrid(xs, ys[::-1] if wall else ys)
    if wall:
        pos = np.stack([gx.ravel(), gy.ravel(), np.full(gx.size, lo[2] + 0.0005)], 1)
        nrm = np.broadcast_to([0.0, 0.0, 1.0], pos.shape)
    else:
        pos = np.stack([gx.ravel(), np.full(gx.size, 0.0005), gy.ravel()], 1)
        nrm = np.broadcast_to([0.0, 1.0, 0.0], pos.shape)
    light, inside = ao.light(pos, nrm)
    dark = np.where(inside, 1.0, 1 - light).reshape(res, res)
    # Fade to nothing at the border of the picture, so that no edge shows.
    ramp = np.clip(np.minimum(np.arange(res), np.arange(res)[::-1]) / (res * 0.09), 0, 1)
    return dark * np.minimum.outer(ramp, ramp), (a0, a1, b0, b1)


# ---------------------------------------------------------------- .glb

def write_glb(path: str, lods: dict[str, list[dict]]) -> None:
    """Uncompressed .glb: one node per level of detail, below it one mesh per material slot."""
    blob = bytearray()
    views: list[dict] = []
    accessors: list[dict] = []
    meshes: list[dict] = []
    nodes: list[dict] = []
    materials: list[dict] = []
    slot_index: dict[str, int] = {}

    def accessor(arr: np.ndarray, kind: str, component: int, target: int, bounds: bool = False) -> int:
        data = arr.astype(np.uint32 if component == 5125 else np.float32).tobytes()
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob.extend(data)
        acc = {"bufferView": len(views) - 1, "componentType": component, "count": len(arr), "type": kind}
        if bounds:
            f32 = arr.astype(np.float32)
            acc |= {"min": [float(x) for x in f32.min(0)], "max": [float(x) for x in f32.max(0)]}
        accessors.append(acc)
        return len(accessors) - 1

    roots = []
    for lod, parts in lods.items():
        children = []
        for m in parts:
            if not len(m["idx"]):
                continue
            if m["slot"] not in slot_index:
                slot_index[m["slot"]] = len(materials)
                materials.append({"name": m["slot"]})
            attrs = {"POSITION": accessor(m["pos"], "VEC3", 5126, 34962, True),
                     "NORMAL": accessor(m["nrm"], "VEC3", 5126, 34962),
                     "TEXCOORD_0": accessor(m["uv"], "VEC2", 5126, 34962),
                     "COLOR_0": accessor(m["col"], "VEC3", 5126, 34962)}
            if m["uv1"] is not None:
                attrs["TEXCOORD_1"] = accessor(m["uv1"], "VEC2", 5126, 34962)
            prim = {"attributes": attrs, "indices": accessor(m["idx"].reshape(-1), "SCALAR", 5125, 34963),
                    "material": slot_index[m["slot"]]}
            meshes.append({"primitives": [prim], "name": m["name"] or m["slot"]})
            nodes.append({"mesh": len(meshes) - 1, "name": m["name"] or m["slot"]})
            children.append(len(nodes) - 1)
        nodes.append({"name": lod, "children": children})
        roots.append(len(nodes) - 1)
    while len(blob) % 4:
        blob.append(0)
    doc = {"asset": {"version": "2.0", "generator": "distRA furniture kit"}, "scene": 0, "scenes": [{"nodes": roots}],
           "nodes": nodes, "meshes": meshes, "materials": materials, "accessors": accessors, "bufferViews": views,
           "buffers": [{"byteLength": len(blob)}]}
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
        fh.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        fh.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
