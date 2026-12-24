"""Curtains and the waste paper bin."""

from __future__ import annotations

import math

import bmesh
import numpy as np
from foliage import lighter
from joinery import BRASS, PLAIN
from kit import Model, Piece, far, lathe, panel, sheet, tube
from registry import model


def pleats(top: float, hem: float, height: float, seed: int) -> Piece:
    """Hanging cloth, upper edge at y = 0: even pinched pleats at the band run together into fewer, uneven folds."""
    rng = np.random.default_rng(seed)
    narrow, wide = 8, 5                                  # folds at the band and at the hem
    n, rows = (21, 3) if far() else (57, 8)
    s = np.linspace(0, 1, n)
    ends = np.concatenate([[0], np.cumsum(rng.uniform(0.65, 1.35, wide))])
    uneven = np.interp(s, ends / ends[-1], np.arange(wide + 1))
    size = np.interp(uneven, np.arange(wide + 1), rng.uniform(0.75, 1.15, wide + 1))
    drift = np.interp(uneven, np.arange(wide + 1), rng.uniform(-0.02, 0.02, wide + 1))
    grid = np.zeros((rows + 1, n, 3))
    down = np.linspace(0, 1, rows + 1) ** 1.35           # rows are closer at the band, where the shape changes
    for r, t in enumerate(down):
        k = float(np.clip((t - 0.02) / 0.42, 0, 1))
        k = k * k * (3 - 2 * k)
        width = top + (hem - top) * t ** 1.5
        pinched, loose = 2 * math.pi * narrow * s, 2 * math.pi * uneven
        deep = 0.019 + 0.021 * min(1.0, t * 5)
        z = deep * ((1 - k) * np.cos(pinched) + k * size * (np.cos(loose) + 0.16 * np.cos(2 * loose + 1.1)))
        # The cloth doubles back a little at each turn, so folds are fuller than a wave.
        x = (s - 0.5) * width + 0.1 * width * ((1 - k) * np.sin(2 * pinched) / narrow + k * np.sin(2 * loose) / wide)
        x += drift * t + 0.01 * np.sin(4 * t + 5 * s)
        grid[r] = np.stack([x, np.full(n, -height * t), z + 0.006 * np.sin(5 * t + 3 * s)], 1)
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(grid[-1], axis=0), axis=1))])
    uv = np.stack(np.broadcast_arrays(along[None, :], -height * down[::-1, None]), 2)
    return sheet(grid[::-1], uv=uv)


@model("ek-perde", size=(1.9, 0.16, 2.72), stands="floor", shadow=0, reach=0.3)
def curtains(m: Model) -> None:
    """Pair of curtains on a brass rod for a window of 1.15 m, floor to above the lintel. Wall: z = -depth / 2."""
    w, d, h = m.w, m.d, m.h
    y, z = h - 0.05, 0.012
    m.add(tube([(-w / 2 + 0.05, y, z), (w / 2 - 0.05, y, z)], 0.0145, 12), BRASS)
    for s in (-1, 1):
        knob = lathe([(0.0, 0.0), (0.017, 0.002), (0.019, 0.01), (0.013, 0.016), (0.027, 0.032), (0.026, 0.048),
                      (0.01, 0.06), (0.0, 0.062)], 14)
        m.add(knob.rz(-90 * s).at(s * (w / 2 - 0.062), y, z), BRASS)
        m.add(tube([(s * (w / 2 - 0.13), y, -d / 2), (s * (w / 2 - 0.13), y, z)], 0.008, 8), BRASS)
        m.add(lathe([(0.0, 0.0), (0.026, 0.0), (0.026, 0.006), (0.014, 0.01), (0.0, 0.01)],
                    14).rx(90).at(s * (w / 2 - 0.13), y, -d / 2), BRASS)
        cloth = pleats(0.37, 0.42, h - 0.081, 3 if s > 0 else 4).at(s * (w / 2 - 0.27), y - 0.028, z)
        for side in (cloth, cloth.copy().flip()):  # both sides in the same place, so that no gap shows at the turns
            m.add(side, "p:fabric", crease=80)
        # A lining behind the folds: where a fold is seen exactly edge-on, the bright wall must not flash through.
        m.add(panel(0.32, h - 0.12, (0, 0, 0.32, h - 0.12)).at(s * (w / 2 - 0.27), y - 0.028 - (h - 0.081) / 2, -0.048),
              "p:fabric")
        if not far():
            for i in range(8):
                ring = [(0.0, 0.021 * math.sin(a) - 0.007, 0.021 * math.cos(a))
                        for a in np.linspace(0, 2 * math.pi, 9, endpoint=False)]
                m.add(tube(ring, 0.0028, 4, closed=True).at(s * (w / 2 - 0.27) + (i - 3.5) * 0.047, y, z), BRASS)


@model("ek-cop", size=(0.28, 0.28, 0.32), reach=0.3, shadow=48)
def paper_bin(m: Model) -> None:
    """Steel bin with a rolled rim and some crumpled paper."""
    wall = [(0.0, 0.0), (0.1, 0.0), (0.102, 0.004), (0.1355, 0.31), (0.138, 0.314), (0.1385, 0.318), (0.136, 0.32),
            (0.133, 0.317), (0.0995, 0.008), (0.0, 0.007)]
    m.add(lathe(wall, 28), PLAIN, "#3a3d41")
    rng = np.random.default_rng(6)
    for i, (x, y, z, r) in enumerate(((-0.04, 0.2, 0.02, 0.05), (0.045, 0.215, 0.035, 0.046),
                                      (0.01, 0.23, -0.05, 0.052), (0.0, 0.15, 0.0, 0.085))):
        m.add(crumpled(r, rng).ry(70 * i).at(x, y, z), PLAIN, "#efece3" if i != 1 else "#e8dfb9", crease=18)


def crumpled(r: float, rng: np.random.Generator) -> Piece:
    """Ball of paper: a fine sphere folded in random directions, then thinned out so that its edges lie on the folds."""
    ball = bmesh.new()
    bmesh.ops.create_icosphere(ball, subdivisions=6, radius=1)
    v = np.array([p.co for p in ball.verts])
    f = np.array([[p.index for p in t.verts] for t in ball.faces])
    ball.free()
    dent = np.zeros(len(v))
    for folds in (0.7, 0.9, 1.3, 1.6, 2.2, 2.6, 3.4, 3.8):
        across = rng.normal(size=3)
        dent += np.abs((v @ across / np.linalg.norm(across) * folds + rng.uniform()) % 1 - 0.5) / folds
    v *= (r * (1.0 + 0.55 * (dent.mean() - dent)))[:, None]
    v, f, _ = lighter(v, np.zeros((len(v), 2)), f, 36 if far() else 420)
    return Piece(v, f, [[(0, 0)] * 3 for _ in f])
