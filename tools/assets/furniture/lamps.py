"""Lamps: floor lamp, desk lamp and the chandelier. Shades glow by a picture, so they fade toward the rims."""

from __future__ import annotations

import math

import numpy as np
from joinery import BRASS, PLAIN
from kit import Model, Piece, far, lathe, spline, tube
from pictures import save_picture
from registry import model

METAL = "p:metal"
SHADE = "t:abajur.webp;r=0.9;e=0.62;d"
GLASS = "c:#fff0d8;r=0.3;e=0.62"
BULB = "c:#ffe2b0;r=0.4;e=3.2"
WARM = 0xFFD7A3


def shade_picture() -> None:
    """Linen lit from inside: brightest at the height of the bulb, darker at both hems, with the uneven threads."""
    rng = np.random.default_rng(12)
    h, w = 256, 256
    v = np.linspace(1, 0, h)[:, None]           # 1 on top
    glow = 0.66 + 0.34 * np.exp(-((v - 0.46) / 0.34) ** 2)
    threads = 1 + 0.018 * _slub(rng, h, w) + 0.018 * _slub(rng, w, h).T
    hems = 1 - 0.16 * (np.abs(v - 0.98) < 0.02) - 0.16 * (np.abs(v - 0.02) < 0.02)
    light = np.clip(glow * threads * hems, 0, 1)[..., None]
    warm = np.array([1.0, 0.8, 0.56]) * (1 - light) + np.array([1.0, 0.95, 0.86]) * light
    save_picture("abajur", np.clip(light ** 0.8 * warm, 0, 1), quality=82)


def _slub(rng: np.random.Generator, rows: int, cols: int) -> np.ndarray:
    """Threads across the picture that grow thicker and thinner along their way."""
    along = np.linspace(0, 6, cols)
    knots = rng.normal(0, 1, (rows, 8))
    return np.stack([np.interp(along, np.arange(8), k) for k in knots]) * 0.6 + rng.normal(0, 0.7, (rows, 1))


def drum(r0: float, r1: float, y0: float, y1: float) -> Piece:
    """Open shade with an outer and an inner side; the picture runs once from hem to hem."""
    n = 14 if far() else 32
    a = np.linspace(0, 2 * math.pi, n + 1)
    v: list[tuple[float, float, float]] = []
    f: list[tuple[int, ...]] = []
    uv: list[list[tuple[float, float]]] = []
    for inset, order in ((0.0, 1), (0.003, -1)):
        base = len(v)
        for r, y in ((r0 - inset, y0), (r1 - inset, y1)):
            v += [(r * math.sin(t), y, r * math.cos(t)) for t in a]
        for i in range(n):
            q = [base + i, base + i + 1, base + n + 1 + i + 1, base + n + 1 + i]
            c = [(i / n * 4, 0.0), ((i + 1) / n * 4, 0.0), ((i + 1) / n * 4, 1.0), (i / n * 4, 1.0)]
            f.append(tuple(q[::order]))
            uv.append(c[::order])
    return Piece(v, f, uv)


@model("lamba", reach=0.5, light={"x": 0, "y": 1.42, "z": 0, "color": WARM, "intensity": 6, "distance": 7})
def floor_lamp(m: Model) -> None:
    top = m.h
    m.add(lathe([(0.0, 0.0), (0.135, 0.0), (0.138, 0.004), (0.136, 0.012), (0.12, 0.018), (0.05, 0.024), (0.028, 0.032),
                 (0.018, 0.05), (0.0125, 0.075), (0.0085, 0.076)], 36), METAL)
    m.add(lathe([(0.0088, 0.07), (0.0088, 0.62), (0.013, 0.628), (0.015, 0.64), (0.013, 0.652), (0.0088, 0.66),
                 (0.0088, top - 0.36), (0.014, top - 0.352),
                 (0.016, top - 0.335), (0.013, top - 0.32), (0.009, top - 0.315), (0.009, top - 0.27)], 16), METAL)
    y0, y1 = top - 0.29, top - 0.01
    m.add(drum(0.215, 0.165, y0, y1), SHADE, wander=False)
    for r, y in ((0.2155, y0), (0.1655, y1)):
        ring = [(r * math.sin(2 * math.pi * i / 32), y, r * math.cos(2 * math.pi * i / 32)) for i in range(32)]
        if not far():
            m.add(tube(ring, 0.0028, 5, closed=True), PLAIN, "#c9b48c")
    m.add(lathe([(0.0, top - 0.262), (0.02, top - 0.26), (0.03, top - 0.235), (0.032, top - 0.205),
                 (0.026, top - 0.175), (0.012, top - 0.16), (0.0, top - 0.158)], 14), BULB)
    # Spider that carries the shade, and the pull chain.
    if not far():
        for i in range(3):
            a = math.radians(120 * i + 30)
            m.add(tube([(0, y1 - 0.012, 0), (0.16 * math.sin(a), y1 - 0.004, 0.16 * math.cos(a))], 0.0022, 5,
                       caps=False), METAL)
        m.add(lathe([(0.0, y1 - 0.02), (0.008, y1 - 0.018), (0.01, y1 - 0.006), (0.006, y1 + 0.004), (0.0, y1 + 0.008)],
                    12), METAL)
        m.add(tube([(0.018, top - 0.33, 0.02), (0.045, top - 0.345, 0.05), (0.05, top - 0.44, 0.055)], 0.0012, 4),
              METAL)
        m.add(lathe([(0.0, 0.0), (0.005, 0.004), (0.006, 0.012), (0.002, 0.022)], 8).at(0.05, top - 0.462, 0.055),
              METAL)
        m.add(tube(spline([(0, 0.006, -0.12), (0.01, 0.005, -0.16), (0.05, 0.005, -0.19), (0.09, 0.005, -0.2)], 10),
                   0.0032, 5), PLAIN, "#2a2624")
    shade_picture()


@model("lamba-masa", reach=0.3, light={"x": 0, "y": 0.3, "z": 0.03, "color": WARM, "intensity": 2.2, "distance": 3.5},
       shadow=48)
def desk_lamp(m: Model) -> None:
    """Round foot, bent stem, dome shade that tips toward the reader."""
    m.add(lathe([(0.0, 0.0), (0.074, 0.0), (0.076, 0.003), (0.075, 0.012), (0.066, 0.018), (0.03, 0.022), (0.016, 0.03),
                 (0.0095, 0.044), (0.0058, 0.0448)], 30).at(0, 0, -0.045), METAL)
    stem = spline([(0, 0.035, -0.045), (0, 0.2, -0.062), (0, 0.33, -0.066), (0, 0.405, -0.034), (0, 0.418, 0.012)], 20)
    m.add(tube(stem, 0.0062, 10), METAL)
    tip = 14
    outer = [(0.121, 0.0), (0.1195, 0.012), (0.112, 0.036), (0.095, 0.063), (0.07, 0.083), (0.04, 0.095),
             (0.021, 0.099), (0.021, 0.116), (0.014, 0.121), (0.0, 0.122)]
    inner = [(0.0, 0.092), (0.04, 0.09), (0.069, 0.079), (0.0935, 0.06), (0.1105, 0.034), (0.118, 0.011), (0.121, 0.0)]
    m.add(lathe(outer, 32).rx(tip).at(0, 0.318, 0.016), METAL)
    m.add(lathe(inner, 32).rx(tip).at(0, 0.318, 0.016), "c:#fff3dd;r=0.6;e=0.55")
    m.add(lathe([(0.0, 0.012), (0.016, 0.016), (0.023, 0.032), (0.021, 0.05), (0.013, 0.066),
                 (0.012, 0.09)], 14).rx(tip).at(0, 0.318, 0.016), BULB)
    if not far():
        m.add(lathe([(0.0065, 0.0), (0.0065, 0.007), (0.0045, 0.01), (0.0, 0.0105)], 10).at(0.0, 0.0175, 0.008), PLAIN,
              "#1c1b1a")


@model("ek-avize", size=(0.72, 0.72, 0.75), stands="ceiling", shadow=0, reach=0.4,
       light={"x": 0, "y": -0.62, "z": 0, "color": WARM, "intensity": 11, "distance": 10})
def chandelier(m: Model) -> None:
    """Brass chandelier with six arms and opal glass cups. Its origin is the point where it hangs from the ceiling."""
    m.add(lathe([(0.0, -0.05), (0.012, -0.048), (0.02, -0.035), (0.05, -0.022), (0.062, -0.008), (0.063, 0.0)], 24),
          BRASS)
    m.add(lathe([(0.0055, -0.43), (0.0055, -0.045)], 10), BRASS)
    body = [(0.0, -0.735), (0.006, -0.73), (0.012, -0.715), (0.009, -0.7), (0.02, -0.685), (0.045, -0.66),
            (0.058, -0.63), (0.05, -0.6), (0.026, -0.575),
            (0.016, -0.55), (0.022, -0.52), (0.034, -0.495), (0.03, -0.465), (0.014, -0.44), (0.009, -0.42)]
    m.add(lathe(body, 24), BRASS)
    for i in range(6):
        a = 60 * i
        arm = spline([(0.045, -0.64, 0), (0.12, -0.69, 0), (0.21, -0.685, 0), (0.268, -0.62, 0), (0.275, -0.575, 0)],
                     16)
        m.add(tube(arm, 0.0062, 8).ry(a), BRASS)
        if not far():
            curl = [(0.06, -0.6, 0), (0.12, -0.585, 0), (0.15, -0.615, 0), (0.135, -0.645, 0), (0.113, -0.632, 0)]
            m.add(tube(spline(curl, 12), 0.0036, 6).ry(a), BRASS)
        x, z = 0.275 * math.cos(math.radians(a)), -0.275 * math.sin(math.radians(a))
        m.add(lathe([(0.0, -0.58), (0.01, -0.578), (0.034, -0.568), (0.036, -0.563), (0.014, -0.56), (0.014, -0.545),
                     (0.022, -0.54)], 14).at(x, 0, z), BRASS)
        cup = [(0.0, -0.542), (0.02, -0.541), (0.045, -0.528), (0.062, -0.5), (0.064, -0.47), (0.056, -0.44),
               (0.052, -0.425), (0.058, -0.408)]
        if not far():
            cup += [(0.054, -0.409), (0.048, -0.425), (0.05, -0.44)]
        m.add(lathe(cup, 20).at(x, 0, z), GLASS)
