"""Beds: a wooden frame with mattress, a duvet and a folded blanket that really hang over the edges, and pillows."""

from __future__ import annotations

import math
from collections.abc import Sequence

import numpy as np
from joinery import square_leg
from kit import Model, Piece, board, far
from registry import model
from soft import Cloth, Folds, Panel, blur, box_cushion, grid_faces, normals, pick, pillow, simulate

WOOD = "p:wood;frame"
SHEET = "m:fabric.linen#f6f3ec"
LINING = "m:fabric.linen#c9bda8"
DUVET = Cloth(slack=0.012, gravity=1.0, frames=60, quality=8, mass=0.12, stiff=60, bend=8, damping=5, air=2.0,
              gap=0.012, grip=80)
THROW = Cloth(slack=0.01, gravity=1.0, frames=60, quality=8, mass=0.12, stiff=40, bend=1.5, damping=5, air=2.0,
              gap=0.006, grip=60)
FILL = Cloth(pressure=4.5, slack=0.03, gather=0.05, frames=30, quality=5)
SPRUNG = Cloth(pressure=1.2, slack=0.004, gather=0.012, frames=24, quality=5, stiff=28, crease=0.6)


def draped(w: float, z0: float, z1: float, y: float, solids: Sequence[Piece], cloth: Cloth, puff: float, seed: int,
           limit: tuple[float, float], corner: float, rumple: float, turn: float = 0.0,
           tuck: float = 0.0) -> tuple[Panel, Piece]:
    """Sheet that falls on what lies below; z0: its edge at the foot, z1: toward the pillows.

    puff: how thick the filling is; limit: half width and front end of the bed, which the folds do not leave; corner:
    radius of the corners; rumple: how much spare fabric there is, which settles as wrinkles; turn: degrees it lies
    askew; tuck: how deep the edge toward the pillows turns under. Returns the outer side and, as something to lay the
    next sheet on, its rough shape.
    """
    nx, nz = round(w / 0.018), round((z0 - z1) / 0.018)
    xs, zs = np.linspace(-w / 2, w / 2, nx + 1), np.linspace(z0, z1, nz + 1)
    across, along = np.meshgrid(xs, zs)
    gx, gz = _round_corners(across, along, corner)
    rng = np.random.default_rng(seed)
    wave = np.zeros_like(gx)
    for _ in range(16):
        length, a = rng.uniform(0.16, 0.62), rng.uniform(0, math.pi)
        wave += 0.017 * length * np.sin((np.cos(a) * gx + np.sin(a) * gz) * 2 * math.pi / length + rng.uniform(0, 6.3))
    flat = np.stack([gx, y + 0.05 + rumple * wave, gz], 2)
    a, middle = math.radians(turn), (z0 + z1) / 2
    flat[:, :, 0], flat[:, :, 2] = (gx * math.cos(a) + (gz - middle) * math.sin(a),
                                    middle + (gz - middle) * math.cos(a) - gx * math.sin(a))
    ids = np.arange(gx.size).reshape(gx.shape)
    done = blur(simulate(flat.reshape(-1, 3), grid_faces(ids), cloth, solids=solids).reshape(flat.shape), 0.8)
    rim = np.clip(np.minimum(_border(nz + 1)[:, None], _border(nx + 1)[None, :]), 0, 1)
    out = done + normals(blur(done, 1.5)) * (puff * (1 - (1 - rim) ** 2) ** 0.5)[:, :, None]
    side, front = limit
    out[:, :, 0] = _soft_limit(out[:, :, 0], side)
    out[:, :, 2] = np.where(out[:, :, 2] > 0, _soft_limit(out[:, :, 2], front), out[:, :, 2])
    if tuck:
        k = np.clip(np.arange(nz + 1) - (nz - 4), 0, 4) / 4
        out[:, :, 1] -= tuck * (1 - np.sqrt(1 - k ** 2))[:, None]
    rough = out[::3, ::3]
    faces = grid_faces(np.arange(rough.shape[0] * rough.shape[1]).reshape(rough.shape[:2]))
    return Panel(out, np.stack([gx, -gz], 2)), Piece(rough.reshape(-1, 3), faces)


def _round_corners(x: np.ndarray, z: np.ndarray, r: float) -> tuple[np.ndarray, np.ndarray]:
    """Squares a grid into a rectangle with round corners."""
    x1, z0, z1 = x.max() - r, z.min() + r, z.max() - r
    px, pz = np.maximum(np.abs(x) - x1, 0) / r, np.maximum(np.maximum(z - z1, z0 - z), 0) / r
    k = np.where((px > 0) & (pz > 0), np.maximum(px, pz) / (np.hypot(px, pz) + 1e-9), 1.0)
    across = np.sign(x) * (np.minimum(np.abs(x), x1) + px * r * k)
    return across, np.clip(z, z0, z1) + np.sign(z - (z0 + z1) / 2) * pz * r * k


def _border(n: int) -> np.ndarray:
    """0 at both ends of a line of n points, 1 at the sixth point and more behind it."""
    i = np.arange(n)
    return np.minimum(i, n - 1 - i) / 5


def _soft_limit(v: np.ndarray, limit: float) -> np.ndarray:
    """Values that come closer to the limit the larger they are, without a kink."""
    soft = 0.03
    over = np.maximum(0, np.abs(v) - (limit - soft))
    return np.sign(v) * (np.minimum(np.abs(v), limit - soft) + soft * (1 - np.exp(-over / soft)))


class Bed:
    MATTRESS_Y = 0.22     # underside
    TOP = 0.42
    RAIL = (0.17, 0.3)    # lower and upper edge

    def __init__(self, m: Model, picture: int):
        w, d = m.w - 0.02, m.d - 0.03
        self.m, self.w, self.d = m, w, d
        self.body = w - 0.085           # the duvet hangs in front of the rails, inside the footprint
        self.back, self.front = -d / 2, d / 2 - 0.045
        head, foot = self.back + 0.05, self.front - 0.014
        wide, long, mid = self.body - 0.03, foot - head, (foot + head) / 2
        t = self.TOP - self.MATTRESS_Y
        mattress = box_cushion(wide, long, t, SPRUNG, 0.028, 0.05, 0.012)
        solids = [board((wide - 0.01, t, long - 0.01), 0.035).at(0, self.TOP - t / 2, mid),
                  board((self.body, self.RAIL[1], d - 0.05), 0.006).at(0, self.RAIL[1] / 2, -0.0225)]
        limit = (w / 2 + 0.014, d / 2 + 0.01)
        fold = head + 0.47
        duvet, bed = draped(wide + 0.42, foot + 0.215, fold + 0.03, self.TOP, solids, DUVET, 0.034, 3, limit, 0.13, 1.5)
        band, bed2 = draped(wide + 0.41, fold + 0.3, fold - 0.075, self.TOP + 0.05, [*solids, bed], DUVET, 0.026, 5,
                            limit, 0.05, 0.9, 0, 0.05)
        throw, _ = draped(wide + 0.36, foot - 0.2, foot - 0.72, self.TOP + 0.06, [*solids, bed, bed2], THROW, 0.008, 8,
                          (w / 2 + 0.018, d / 2), 0.02, 1.5, 3)
        self.pieces = {"duvet": duvet, "band": band, "throw": throw,
                       **{f"mattress.{k}": mattress[k] for k in ("top", "front", "back", "left", "right")},
                       **{f"pillow.{k}": p for k, p in pillow(0.64, 0.44, 0.15, FILL, 0.016).items()},
                       **{f"cushion.{k}": p for k, p in pillow(0.36, 0.36, 0.12, FILL, 0.015).items()}}
        self.f = Folds(m, self.pieces, picture, SHEET)
        self.head, self.mid = head, mid

    def soft_parts(self, columns: int) -> None:
        f, m = self.f, self.m
        y = (self.TOP + self.MATTRESS_Y) / 2
        for name, rows, cols in (("top", 6, 4), ("front", 1, 4), ("back", 1, 4), ("left", 2, 6), ("right", 2, 6)):
            p = f.piece(f"mattress.{name}", rows, cols, 0.2)
            if far():  # stays below the wide cells of the duvet
                p.v *= (0.965, 1, 0.97)
            m.add(p.at(0, y, self.mid), f.slot, wander=False)
        for name, rows, slot, thick in (("duvet", 24, f.slot, 0.045), ("band", 6, f.on(LINING), 0.036),
                                        ("throw", 9, f.on("p:fabric"), 0.014)):
            panel = f.panels[name]
            if far():  # with wide cells, sheets that lie close would cut through each other
                assert panel.nrm is not None
                panel.hi = panel.hi + panel.nrm * {"duvet": 0, "band": 0.012, "throw": 0.03}[name]
            rs, cs = (pick(n, (round(k * 0.36) if far() else k) + 1, 0.12)
                      for k, n in zip((rows, columns), panel.hi.shape, strict=False))
            m.add(f.piece(name, rs, cs), slot, wander=False)
            m.add(f.plain(hem(panel, thick, rs, cs)), slot, wander=False)

    def lay(self, name: str, slot: str, h: float, t: float, at: tuple[float, float, float], turn: float, lean: float,
            flipped: bool = False) -> None:
        """Pillow that leans back from upright by `lean` degrees; at: its middle, with the height of what it lies on."""
        a = math.radians(lean)
        x, base, z = at
        for side in ("front", "back"):
            p = self.f.piece(f"{name}.{side}", *((7, 9) if name == "pillow" else (6, 6)), 0.5)
            p = p.mirror(0) if flipped else p
            self.m.add(p.rx(-lean).ry(turn).at(x, base + (h * math.cos(a) + t * math.sin(a)) / 2 - 0.018, z), slot,
                       wander=False)

    def pillows(self, x: float, turn: float, lean: float, flipped: bool = False) -> None:
        self.lay("pillow", self.f.slot, 0.44, 0.15, (x, self.TOP, self.head + 0.2), turn, lean, flipped)

    def cushion(self, x: float, z: float, turn: float, lean: float) -> None:
        self.lay("cushion", self.f.on("p:fabric"), 0.36, 0.12, (x, self.TOP + 0.03, self.head + z), turn, lean)

    def frame(self) -> None:
        """Head board with slats, side rails and square legs."""
        m, w, h, body, back, front = self.m, self.w, self.m.h, self.body, self.back, self.front
        t, low, high = 0.028, *self.RAIL
        for s in (-1, 1):
            m.add(square_leg((s * (w / 2 - 0.026), h - 0.03, back + 0.026), (s * (w / 2 - 0.024), 0, back + 0.022),
                             0.052, 0.036, 0.004), WOOD)
            m.add(square_leg((s * (body / 2 - 0.026), high, front - 0.026), (s * (body / 2 - 0.022), 0, front - 0.02),
                             0.052, 0.034, 0.004), WOOD)
            rail = board((t, high - low, front - back - 0.08), 0.004, "z", [0.04])
            m.add(rail.at(s * (body / 2 - 0.018), (high + low) / 2, (front + back) / 2), WOOD)
        m.add(board((body - 0.08, high - low, t), 0.004, "x", [0.04]).at(0, (high + low) / 2, front - 0.018), WOOD)
        slats = board((body - 0.03, 0.02, front - back - 0.05), 0, "x", skip="-y")
        m.add(slats.at(0, self.MATTRESS_Y - 0.012, (front + back) / 2), WOOD)
        m.add(board((w - 0.004, 0.034, 0.06), 0.008, "x", [0.05]).at(0, h - 0.017, back + 0.03), WOOD)
        m.add(board((w - 0.09, 0.07, 0.022), 0.003, "x", [0.04]).at(0, 0.36, back + 0.026), WOOD)
        n = max(5, round((w - 0.1) / 0.105))
        step = (w - 0.1) / n
        for i in range(n):
            slat = board((step - 0.03, h - 0.42, 0.014), 0.003, "y", [0.03])
            m.add(slat.at((i - (n - 1) / 2) * step, (h + 0.36) / 2 - 0.01, back + 0.026), WOOD)


def hem(p: Panel, thick: float, rs: Sequence[int], cs: Sequence[int]) -> Piece:
    """The edge that turns under in a half circle, so a sheet shows its thickness. rs, cs: grid lines of the sheet."""
    rows, cols = p.hi.shape[:2]
    loop = [(0, c) for c in cs[:-1]] + [(r, cols - 1) for r in rs[:-1]]
    loop += [(rows - 1, c) for c in cs[:0:-1]] + [(r, 0) for r in rs[:0:-1]]
    edge = np.array([p.hi[i] for i in loop])
    inside = np.array([p.hi[min(max(r, 3), rows - 4), min(max(c, 3), cols - 4)] for r, c in loop])
    assert p.nrm is not None
    down = -np.array([p.nrm[min(max(r, 2), rows - 3), min(max(c, 2), cols - 3)] for r, c in loop])
    out = edge - inside
    out -= down * (out * down).sum(1)[:, None]
    out /= np.linalg.norm(out, axis=1)[:, None] + 1e-9
    n, arc = len(loop), [0, 180] if far() else [0, 35, 80, 125, 180]
    rings = [edge + (down * (1 - math.cos(a)) + out * math.sin(a) * 0.8) * thick / 2 for a in map(math.radians, arc)]
    f = [(k * n + i, (k + 1) * n + i, (k + 1) * n + (i + 1) % n, k * n + (i + 1) % n) for k in range(len(arc) - 1)
         for i in range(n)]
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(np.concatenate([edge, edge[:1]]), axis=0), axis=1))])
    at = [thick * math.pi / 2 * a / 180 for a in arc]
    uv = [[(run[i], at[k]), (run[i], at[k + 1]), (run[i + 1], at[k + 1]), (run[i + 1], at[k])]
          for k in range(len(arc) - 1) for i in range(n)]
    return Piece(np.concatenate(rings), f, uv)


def edge_seats(w: float, z: float) -> list[dict]:
    """One sits on the long sides, with the legs beside the bed."""
    return [{"x": round(s * (w / 2 - 0.2), 3), "z": z, "yaw": round(s * math.pi / 2, 4), "height": 0.43, "kind": "bed"}
            for s in (1, -1)]


@model("yatak-tek", reach=0.6, seats=edge_seats(1.0, 0.1))
def single_bed(m: Model) -> None:
    b = Bed(m, 896)
    b.frame()
    b.soft_parts(20)
    b.pillows(0.0, 2, 76)
    b.cushion(0.1, 0.45, -14, 74)
    b.f.save()


@model("yatak-cift", reach=0.6, seats=edge_seats(1.8, 0.1))
def double_bed(m: Model) -> None:
    b = Bed(m, 1024)
    b.frame()
    b.soft_parts(27)
    for s in (-1, 1):
        b.pillows(s * 0.42, s * 2, 69, s < 0)
    b.cushion(-0.22, 0.43, 9, 62)
    b.cushion(0.2, 0.42, -7, 64)
    b.f.save()
