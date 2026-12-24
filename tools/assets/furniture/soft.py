"""Upholstery: cushions, pillows and blankets sewn from flat panels and shaped by Blender's cloth simulation.

A panel is a grid of points: the fine grid that comes out of the simulation carries the folds, the furniture model gets
a coarse grid cut from the same points, and `Relief` paints what is lost in between (direction and shade) into one
small picture per model, which lies under the weave of the fabric.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import TypeAlias

import bpy
import numpy as np
from kit import Model, Piece, fan, far, resample, tube
from pictures import save_picture
from registry import cache_dir

Grid: TypeAlias = np.ndarray  # [rows][columns][3]: rows go up, columns to the right, seen from outside


# ---------------------------------------------------------------- simulation

@dataclass
class Cloth:
    """How a piece of fabric behaves; the values are Blender's cloth settings."""

    pressure: float = 0.0     # air inside a closed cushion
    slack: float = 0.03       # how much larger the fabric is than its flat shape
    gather: float = 0.0       # how much the seams draw together
    gravity: float = 0.0
    frames: int = 40
    quality: int = 6
    mass: float = 0.3
    stiff: float = 15.0
    bend: float = 0.5
    damping: float = 5.0
    air: float = 1.0
    gap: float = 0.004        # distance to the things it lies on
    grip: float = 12.0        # friction on them (0..80)
    crease: float = 1.0       # share of the folds that stays (less where fabric is glued to a frame)


def simulate(v: np.ndarray, f: Sequence[Sequence[int]], cloth: Cloth, seams: Sequence[int] = (),
             solids: Sequence[Piece] = ()) -> np.ndarray:
    """Final positions of the vertices. Results are kept in the cache, as a simulation takes a while."""
    key = hashlib.sha1(repr((cloth, list(seams))).encode() + v.astype(np.float32).tobytes()
                       + b"".join(p.v.astype(np.float32).tobytes() for p in solids)).hexdigest()[:16]
    path = cache_dir() / "cloth" / f"{key}.npy"
    if path.exists():
        return np.load(path)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.gravity = (0, -9.81, 0)  # y is up here too
    scene.frame_start, scene.frame_end = 1, cloth.frames
    for p in solids:
        ob = solid(p)
        ob.modifiers.new("Collision", "COLLISION")
        ob.collision.thickness_outer = cloth.gap
        ob.collision.cloth_friction = cloth.grip
    mesh = bpy.data.meshes.new("cloth")
    mesh.from_pydata(v.tolist(), [], [list(x) for x in f])
    ob = bpy.data.objects.new("cloth", mesh)
    scene.collection.objects.link(ob)
    mod = ob.modifiers.new("Cloth", "CLOTH")
    s = mod.settings
    s.quality, s.mass, s.air_damping, s.time_scale = cloth.quality, cloth.mass, cloth.air, 1.0
    s.tension_stiffness = s.compression_stiffness = cloth.stiff
    s.shear_stiffness, s.bending_stiffness = cloth.stiff / 3, cloth.bend
    s.tension_damping = s.compression_damping = s.shear_damping = cloth.damping
    s.effector_weights.gravity = cloth.gravity
    s.shrink_min = s.shrink_max = -cloth.slack
    if seams:
        group = ob.vertex_groups.new(name="seams")
        group.add([int(i) for i in seams], 1.0, "REPLACE")
        s.vertex_group_shrink = "seams"
        s.shrink_max = cloth.gather
    if cloth.pressure:
        s.use_pressure, s.uniform_pressure_force = True, cloth.pressure
    c = mod.collision_settings
    c.use_collision, c.distance_min, c.friction = bool(solids), cloth.gap, cloth.grip
    mod.point_cache.frame_start, mod.point_cache.frame_end = 1, cloth.frames
    for i in range(1, cloth.frames + 1):
        scene.frame_set(i)
    done = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    out = np.empty(len(done.vertices) * 3)
    done.vertices.foreach_get("co", out)
    out = out.reshape(-1, 3)
    path.parent.mkdir(parents=True, exist_ok=True)
    np.save(path, out)
    return out


def hold(rest: np.ndarray, done: np.ndarray, faces: Sequence[Sequence[int]], swell: float, crease: float) -> np.ndarray:
    """Foam does not blow up like a balloon: keeps the folds of the fabric but limits how far the shape swells."""
    a = np.array([(x[i], x[(i + 1) % len(x)]) for x in faces for i in range(len(x))])
    count = np.bincount(a[:, 0], minlength=len(rest))[:, None] + np.bincount(a[:, 1], minlength=len(rest))[:, None]
    move = done - rest
    low = move.copy()
    for _ in range(90):
        near = np.zeros_like(low)
        for k in range(3):
            near[:, k] = np.bincount(a[:, 0], low[a[:, 1], k], len(rest))
            near[:, k] += np.bincount(a[:, 1], low[a[:, 0], k], len(rest))
        low = 0.5 * low + 0.5 * near / count
    most = float(np.linalg.norm(low, axis=1).max())
    return rest + (move - low) * crease + low * min(1.0, swell / most)


def solid(p: Piece) -> bpy.types.Object:
    mesh = bpy.data.meshes.new("solid")
    mesh.from_pydata(p.v.tolist(), [], [list(x) for x in p.f])
    ob = bpy.data.objects.new("solid", mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


# ---------------------------------------------------------------- panels

@dataclass
class Panel:
    """One cut of fabric after the simulation: points, directions, and where they lie on the flat fabric (metres)."""

    hi: Grid
    uv: np.ndarray
    nrm: np.ndarray | None = None

    def __post_init__(self) -> None:
        if self.nrm is None:
            self.nrm = normals(self.hi)

    def part(self, c0: int, c1: int) -> Panel:
        """The piece between two columns (both included)."""
        assert self.nrm is not None
        cols = slice(c0, c1 + 1)
        return Panel(self.hi[:, cols], self.uv[:, cols], self.nrm[:, cols])

    def line(self, side: str) -> np.ndarray:
        """Points along one side: "b"ottom, "t"op, "l"eft or "r"ight."""
        return {"b": self.hi[0], "t": self.hi[-1], "l": self.hi[:, 0], "r": self.hi[:, -1]}[side]


def pick(n: int, count: int, tight: float = 0.0) -> list[int]:
    """`count` grid lines out of n, closer together near both ends (tight 0 = even .. 1)."""
    t = np.linspace(0, 1, count)
    t = (1 - tight) * t + tight * (0.5 - 0.5 * np.cos(math.pi * t))
    return sorted({round(float(x) * (n - 1)) for x in t})


def rim_lines(n: int, corner: int, inner: int) -> list[int]:
    """Lines out of n for a panel with round corners: close together near the rims, where the outline bends."""
    ends = [0, corner // 2, corner] if far() else [0, *(round(corner * t) for t in (0.14, 0.34, 0.62)), corner]
    middle = np.linspace(corner, n - 1 - corner, (max(1, inner // 3) if far() else inner) + 1)[1:-1]
    return sorted({*ends, *(n - 1 - i for i in ends), *(round(float(x)) for x in middle)})


def normals(g: Grid) -> np.ndarray:
    n = np.cross(np.gradient(g, axis=1), np.gradient(g, axis=0))
    return n / (np.linalg.norm(n, axis=2)[:, :, None] + 1e-12)


def blur(g: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur over rows and columns; sigma in grid cells."""
    n = max(1, round(3 * sigma))
    k = np.exp(-0.5 * (np.arange(-n, n + 1) / sigma) ** 2)
    k /= k.sum()
    for axis in (0, 1):
        wide = np.pad(g, [(n, n) if a == axis else (0, 0) for a in range(g.ndim)], mode="reflect", reflect_type="odd")
        g = sum(w * np.take(wide, range(i, i + g.shape[axis]), axis) for i, w in enumerate(k))
    return g


def sample(g: np.ndarray, r: np.ndarray, c: np.ndarray) -> np.ndarray:
    """Bilinear values of a grid at fractional rows and columns."""
    r, c = np.clip(r, 0, g.shape[0] - 1.0001), np.clip(c, 0, g.shape[1] - 1.0001)
    i, j = r.astype(int), c.astype(int)
    a, b = (r - i)[..., None], (c - j)[..., None]
    return (g[i, j] * (1 - a) + g[i + 1, j] * a) * (1 - b) + (g[i, j + 1] * (1 - a) + g[i + 1, j + 1] * a) * b


# ---------------------------------------------------------------- cushions

def box_cushion(w: float, d: float, t: float, cloth: Cloth, cell: float = 0.014, r: float = 0.035, swell: float = 0.02,
                dent: tuple[float, float, float, float] | None = None, roll: float = 0.0,
                shape: Callable[[np.ndarray], np.ndarray] | None = None) -> dict[str, Panel]:
    """Cushion of two faces and a boxing strip between them, lying flat, its middle in the origin.

    swell: how far the faces stand out in the middle; dent: (x, z, radius, depth) of the place where people sit; roll:
    radius of the upper edge of moulded foam, which turns down into the strip; shape: moves all points at the end, e.g.
    to bend a flat back rest. Returns the panels "top" and "bottom" and the strip as "left", "front", "right", "back".
    """
    nx, nz, ny = (max(3, round(x / cell)) for x in (w, d, t))
    xs, zs = np.linspace(-w / 2, w / 2, nx + 1), np.linspace(-d / 2, d / 2, nz + 1)

    def outline(x: np.ndarray, z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Sewn corners are never sharp: squares the grid into a rectangle with round corners."""
        px, pz = np.maximum(np.abs(x) - (w / 2 - r), 0) / r, np.maximum(np.abs(z) - (d / 2 - r), 0) / r
        k = np.maximum(px, pz) / (np.hypot(px, pz) + 1e-9)
        k = np.where((px > 0) & (pz > 0), k, 1.0)
        return (np.sign(x) * (np.minimum(np.abs(x), w / 2 - r) + px * r * k),
                np.sign(z) * (np.minimum(np.abs(z), d / 2 - r) + pz * r * k))

    gx, gz = outline(*np.meshgrid(xs, zs[::-1]))  # rows go from the front (+z) to the back: "up" seen from above
    bulge = 0.02 * (1 - (2 * gx / w) ** 4) * (1 - (2 * gz / d) ** 4)
    top = np.stack([gx, t / 2 + bulge, gz], 2)
    bottom = np.stack([gx, -t / 2 - bulge, gz], 2)
    n_top = top.shape[0] * top.shape[1]
    ring = rim(nz + 1, nx + 1)
    v = [top.reshape(-1, 3), bottom.reshape(-1, 3)]
    mids = []
    for k in range(1, ny):
        y = -t / 2 + t * k / ny
        belly = 0.012 * math.sin(math.pi * k / ny)
        edge_pts = top.reshape(-1, 3)[ring].copy()
        edge_pts[:, 0] += np.sign(edge_pts[:, 0]) * belly * (np.abs(edge_pts[:, 0]) > w / 2 - r)
        edge_pts[:, 2] += np.sign(edge_pts[:, 2]) * belly * (np.abs(edge_pts[:, 2]) > d / 2 - r)
        edge_pts[:, 1] = y
        mids.append(edge_pts)
    n = len(ring)
    start = 2 * n_top
    strip = np.empty((ny + 1, n), dtype=int)
    strip[0], strip[ny] = np.array(ring) + n_top, ring
    for k in range(1, ny):
        strip[k] = np.arange(start + (k - 1) * n, start + k * n)
    verts = np.concatenate([*v, *mids])
    faces = grid_faces(np.arange(n_top).reshape(nz + 1, nx + 1))
    faces += [x[::-1] for x in grid_faces(np.arange(n_top, 2 * n_top).reshape(nz + 1, nx + 1))]
    faces += grid_faces(np.concatenate([strip, strip[:, :1]], 1))
    done = simulate(verts, faces, cloth, seams=[*ring, *(np.array(ring) + n_top)])
    flat = verts.copy()
    flat[:, 1] = np.clip(flat[:, 1], -t / 2, t / 2)
    done = hold(flat, done, faces, swell, cloth.crease)
    if dent:
        x0, z0, rad, deep = dent
        q = ((done[:, 0] - x0) ** 2 + (done[:, 2] - z0) ** 2) / rad ** 2
        done[:, 1] -= deep * np.exp(-q) * np.clip((done[:, 1] + t / 2) / t, 0, 1)
    if roll:
        qx, qz = np.abs(done[:, 0]) - (w / 2 - r), np.abs(done[:, 2]) - (d / 2 - r)
        # from the outline inward
        depth = r - np.hypot(np.maximum(qx, 0), np.maximum(qz, 0)) - np.minimum(np.maximum(qx, qz), 0)
        fall = roll - np.sqrt(np.maximum(0, roll ** 2 - np.clip(roll - depth, 0, roll) ** 2))
        fall[start:] = roll * np.clip((flat[start:, 1] + t / 2) / t, 0, 1)
        fall[ring] = roll
        fall[n_top:start] = 0
        done[:, 1] -= fall
    if shape:
        done = shape(done)
    uv_top = np.stack(np.meshgrid(xs, zs), 2)
    top_out = done[:n_top].reshape(nz + 1, nx + 1, 3)
    bottom_out = done[n_top:2 * n_top].reshape(nz + 1, nx + 1, 3)
    side = done[np.concatenate([strip, strip[:, :1]], 1)]
    around = verts[np.append(strip[ny], strip[ny][0])]
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(around, axis=0), axis=1))])
    uv_side = np.stack(np.broadcast_arrays(run[None, :], np.linspace(0, t, ny + 1)[:, None]), 2)
    # The strip starts in the middle of the back; taking it twice makes every side one stretch without a gap.
    twice = Panel(np.concatenate([side, side[:, 1:]], 1), np.concatenate([uv_side, uv_side[:, 1:] + [run[-1], 0]], 1))
    out, at = {"top": Panel(top_out, uv_top), "bottom": Panel(bottom_out[:, ::-1], uv_top)}, (nx + 1) // 2
    for name, cells in (("left", nz), ("front", nx), ("right", nz), ("back", nx)):
        out[name] = twice.part(at, at + cells)
        at += cells
    return out


def pillow(w: float, h: float, t: float, cloth: Cloth, cell: float = 0.014) -> dict[str, Panel]:
    """Two faces sewn together at the border and filled. It stands upright, its front toward +z."""
    nx, ny = max(4, round(w / cell)), max(4, round(h / cell))
    xs, ys = np.linspace(-w / 2, w / 2, nx + 1), np.linspace(-h / 2, h / 2, ny + 1)
    gx, gy = np.meshgrid(xs, ys)
    lift = 0.35 * t * (1 - (2 * gx / w) ** 4) * (1 - (2 * gy / h) ** 4)
    front = np.stack([gx, gy, lift], 2)
    count = (nx + 1) * (ny + 1)
    ids = np.arange(count).reshape(ny + 1, nx + 1)
    inner = np.zeros_like(ids, dtype=bool)
    inner[1:-1, 1:-1] = True
    back_ids = ids.copy()
    back_ids[inner] = count + np.arange(int(inner.sum()))
    back = front.copy()
    back[:, :, 2] *= -1
    verts = np.concatenate([front.reshape(-1, 3), back[inner]])
    faces = grid_faces(ids) + [x[::-1] for x in grid_faces(back_ids)]
    done = simulate(verts, faces, cloth, seams=rim(ny + 1, nx + 1))
    done = done * [1, 1, t / float(np.ptp(done[:, 2]))]
    uv = np.stack([gx, gy], 2)
    return {"front": Panel(done[ids], uv), "back": Panel(done[back_ids][:, ::-1], uv)}


def rim(rows: int, cols: int) -> list[int]:
    """Border of a grid, counter-clockwise seen from outside, from the middle of the last row."""
    at = np.arange(rows * cols).reshape(rows, cols)
    loop = [*at[0, :-1], *at[:-1, -1], *at[-1, :0:-1], *at[:0:-1, 0]]
    k = loop.index(at[-1, cols // 2])
    return [int(i) for i in loop[k:] + loop[:k]]


def grid_faces(ids: np.ndarray) -> list[tuple[int, int, int, int]]:
    return [(int(a), int(b), int(c), int(d)) for a, b, c, d in
            zip(ids[:-1, :-1].ravel(), ids[:-1, 1:].ravel(), ids[1:, 1:].ravel(), ids[1:, :-1].ravel(), strict=True)]


# ---------------------------------------------------------------- picture with the folds

class Folds:
    """Coarse pieces of the panels of one model, and the picture that gives them their folds back.

    Red and green hold the direction of the fine surface as seen from the coarse one, blue the shade in creases.
    """

    PAD = 3

    def __init__(self, model: Model, panels: dict[str, Panel], size: int = 512, slot: str = "p:fabric"):
        self.model, self.panels, self.size = model, panels, size
        self.slot = self.on(slot)
        self.rects = self._pack({k: (float(np.ptp(p.uv[:, :, 0])), float(np.ptp(p.uv[:, :, 1])))
                                 for k, p in panels.items()})
        self.picture = np.full((size, size, 3), (0.5, 0.5, 1.0))

    def _pack(self, sizes: dict[str, tuple[float, float]]) -> dict[str, tuple[int, int, int, int, bool]]:
        """Places the panels in rows, at the largest scale that fits. Long ones lie down."""
        order = sorted(sizes, key=lambda k: -min(sizes[k]))

        def fit(scale: float) -> dict[str, tuple[int, int, int, int, bool]] | None:
            shelves: list[list[int]] = []  # y, height, x of the next free place
            out = {}
            for k in order:
                w, h = sizes[k]
                turned = h > w
                pw, ph = (max(4, round(scale * v)) + 2 * self.PAD for v in ((h, w) if turned else (w, h)))
                shelf = next((s for s in shelves if s[2] + pw <= self.size and ph <= s[1]), None)
                if shelf is None:
                    y = shelves[-1][0] + shelves[-1][1] if shelves else 0
                    # the corner stays empty: plain parts of the model point there
                    shelf = [y, ph, 0 if shelves else 12]
                    shelves.append(shelf)
                    if shelf[2] + pw > self.size or y + ph > self.size:
                        return None
                out[k] = (shelf[2] + self.PAD, shelf[0] + self.PAD, pw - 2 * self.PAD, ph - 2 * self.PAD, turned)
                shelf[2] += pw
            return out

        low, high = 1.0, 4000.0
        while high - low > 0.5:
            mid = (low + high) / 2
            low, high = (mid, high) if fit(mid) else (low, mid)
        return fit(low) or {}

    def on(self, slot: str) -> str:
        """The same folds on another fabric."""
        return f"{slot};relief={self.model.name}-dolgu.webp"

    def plain(self, piece: Piece) -> Piece:
        """A part without folds (piping, frame) that shares the material."""
        piece.uv1 = [[(4 / self.size, 1 - 4 / self.size)] * len(x) for x in piece.f]
        return piece

    def piece(self, name: str, rows: int | Sequence[int], cols: int | Sequence[int], tight: float = 0.35) -> Piece:
        """The panel as rows x columns of quads (fewer in the far version), or cut at given lines of the fine grid."""
        p = self.panels[name]
        nr, nc = p.hi.shape[:2]
        rs, cs = (list(k) if isinstance(k, Sequence) else pick(n, (max(1, round(k * 0.42)) if far() else k) + 1, tight)
                  for k, n in ((rows, nr), (cols, nc)))
        inside = np.minimum.outer(border(nr), border(nc))[:, :, None]
        coarse = p.hi * (1 - inside) + blur(p.hi, 1.6) * inside
        soft = normals(blur(p.hi, 2.2))
        v, nrm = coarse[np.ix_(rs, cs)], fitted(soft, rs, cs) if far() else soft[np.ix_(rs, cs)]
        r_grid, c_grid = np.meshgrid(rs, cs, indexing="ij")
        uv1 = self._place(name, r_grid / (nr - 1), c_grid / (nc - 1))
        out = Piece(v.reshape(-1, 3), grid_faces(np.arange(len(rs) * len(cs)).reshape(len(rs), len(cs))))
        flat, flat1 = p.uv[np.ix_(rs, cs)].reshape(-1, 2), uv1.reshape(-1, 2)
        out.uv = [[tuple(flat[i]) for i in f] for f in out.f]
        out.uv1 = [[tuple(flat1[i]) for i in f] for f in out.f]
        out.nrm = nrm.reshape(-1, 3).copy()
        if far():
            return outward(out)
        self._paint(name, np.array(rs), np.array(cs), v, nrm)
        return out

    def _place(self, name: str, up: np.ndarray, right: np.ndarray) -> np.ndarray:
        """Picture coordinates of a point of the panel; up and right run 0..1."""
        x, y, w, h, turned = self.rects[name]
        a, b = (up, 1 - right) if turned else (right, up)
        return np.stack([(x + a * w) / self.size, 1 - (y + h - b * h) / self.size], -1)

    def _paint(self, name: str, rs: np.ndarray, cs: np.ndarray, v: np.ndarray, nrm: np.ndarray) -> None:
        p = self.panels[name]
        nr, nc = p.hi.shape[:2]
        x, y, w, h, turned = self.rects[name]
        px, py = np.meshgrid(np.arange(x - self.PAD, x + w + self.PAD), np.arange(y - self.PAD, y + h + self.PAD))
        a, b = np.clip((px + 0.5 - x) / w, 0, 1), np.clip((y + h - py - 0.5) / h, 0, 1)
        right, up = (1 - b, a) if turned else (a, b)
        r, c = up * (nr - 1), right * (nc - 1)
        fine = sample(p.nrm, r, c)
        k = np.clip(np.searchsorted(rs, r, "right") - 1, 0, len(rs) - 2)
        j = np.clip(np.searchsorted(cs, c, "right") - 1, 0, len(cs) - 2)
        s, t = (r - rs[k]) / (rs[k + 1] - rs[k]), (c - cs[j]) / (cs[j + 1] - cs[j])
        ids = [(k, j), (k, j + 1), (k + 1, j + 1), (k + 1, j)]
        q = [v[i] for i in ids]
        first = ((q[0] - q[2]) ** 2).sum(-1) <= ((q[1] - q[3]) ** 2).sum(-1) + 1e-12  # diagonal as in kit.fan
        low, high = np.where(first, t >= s, s + t <= 1), first
        weight = [np.where(high, np.where(low, 1 - t, 1 - s), np.where(low, 1 - s - t, 0)),
                  np.where(high, np.where(low, t - s, 0), np.where(low, t, 1 - s)),
                  np.where(high, np.where(low, s, t), np.where(low, 0, s + t - 1)),
                  np.where(high, np.where(low, 0, s - t), np.where(low, s, 1 - t))]
        base = sum(we[..., None] * nrm[i] for we, i in zip(weight, ids, strict=True))
        base = base / np.linalg.norm(base, axis=-1)[..., None]
        # Corners of the triangle that this pixel lies in, as (first, second, third).
        tri = [(np.where(high, 0, np.where(low, 0, 1))), np.where(high, np.where(low, 1, 2), np.where(low, 1, 2)),
               np.where(high, np.where(low, 2, 3), 3)]
        pos = np.stack(q)
        uv = np.stack([self._place(name, rs[i[0]] / (nr - 1), cs[i[1]] / (nc - 1)) for i in ids])
        gy, gx = np.indices(k.shape)
        p0, p1, p2 = (pos[m, gy, gx] for m in tri)
        u0, u1, u2 = (uv[m, gy, gx] for m in tri)
        e1, e2, d1, d2 = p1 - p0, p2 - p0, u1 - u0, u2 - u0
        # The same frame that three.js builds in the shader (getTangentFrame).
        a1, a2 = np.cross(e2, base), np.cross(base, e1)
        tan = a1 * d1[..., :1] + a2 * d2[..., :1]
        bit = a1 * d1[..., 1:] + a2 * d2[..., 1:]
        size = np.sqrt(np.maximum((tan ** 2).sum(-1), (bit ** 2).sum(-1)))[..., None] + 1e-15
        frame = np.stack([tan / size, bit / size, base], -1)
        local = np.linalg.solve(frame + 1e-9 * np.eye(3), fine[..., None])[..., 0]
        local /= np.linalg.norm(local, axis=-1)[..., None] + 1e-12
        depth = ((blur(p.hi, 2.5) - p.hi) * p.nrm).sum(-1)  # > 0 in a valley
        shade = 1 - 0.36 * np.clip(sample(depth[..., None], r, c)[..., 0] / 0.006, -0.2, 1)
        self.picture[py, px] = np.stack([local[..., 0] * 0.5 + 0.5, local[..., 1] * 0.5 + 0.5, np.clip(shade, 0, 1)],
                                        -1)

    def save(self) -> None:
        if not far():
            save_picture(f"{self.model.name}-dolgu", self.picture, quality=84)


def fitted(field: np.ndarray, rs: Sequence[int], cs: Sequence[int]) -> np.ndarray:
    """Directions at the crossings of these lines whose linear blend comes closest to the whole field.

    With those of the crossings alone, the wide cells of a light version would take the look of a seam far inward.
    """
    inverse = [np.linalg.pinv(np.stack([np.interp(np.arange(n), at, one) for one in np.eye(len(at))], 1))
               for n, at in zip(field.shape, (rs, cs), strict=False)]
    out = np.einsum("ir,rck,jc->ijk", inverse[0], field, inverse[1])
    return out / np.linalg.norm(out, axis=2)[:, :, None]


def outward(piece: Piece) -> Piece:
    """The same in triangles that all look to the side of their normals.

    A narrow fold that is caught by too few points can turn a face over, and one would look through the cloth there.
    """
    assert piece.nrm is not None and piece.uv1 is not None
    f, uv, uv1 = [], [], []
    for ids, a, b in zip(piece.f, piece.uv, piece.uv1, strict=True):
        for t in fan(piece.v, ids):
            p = piece.v[[ids[k] for k in t]]
            if np.cross(p[1] - p[0], p[2] - p[0]) @ piece.nrm[[ids[k] for k in t]].sum(0) < 0:
                t = (t[0], t[2], t[1])
            f.append(tuple(ids[k] for k in t))
            uv.append([a[k] for k in t])
            uv1.append([b[k] for k in t])
    out = Piece(piece.v, f, uv)
    out.uv1, out.nrm = uv1, piece.nrm
    return out


def border(n: int) -> np.ndarray:
    """0 at both ends of a line of n points, 1 from the fifth point inward."""
    i = np.arange(n)
    return np.clip(np.minimum(i, n - 1 - i) / 4, 0, 1)


def piping(line: np.ndarray, r: float = 0.0048, step: float = 0.06, closed: bool = False) -> Piece:
    """Cord sewn into a seam. Nobody sees it from afar."""
    if far():
        return Piece()
    n = max(3, round(float(np.linalg.norm(np.diff(line, axis=0), axis=1).sum()) / step) + 1)
    pts = resample(line, n + 1 if closed else n)
    return tube(pts[:-1] if closed else pts, r, 5, closed=closed, caps=False)
