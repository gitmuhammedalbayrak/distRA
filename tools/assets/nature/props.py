"""Street furniture: lamps, bench, litter bin, planter, fountain with its roof, bus shelter, sign posts, a rowing boat
and stones.

    <blender python> tools/assets/nature/props.py <downloads/nature_ph> <raw.glb> [name ...]
    node tools/assets/nature/props.mjs <raw.glb> <downloads/nature_ph> distra/web/assets/nature

Uses the modelling kit of the furniture. Units are metres, y is up. Every prop exists twice: `<name>_near` with
bevels and round parts, `<name>_far` for the distance. Material slots: "paint" (iron, steel, enamel, lead; its
UVs carry roughness and metalness), "wood" and "stone" (UVs in metres), "glass", "print" (pictures drawn by
street.js, UVs on that picture), "rock" (picture of the scan). Shade is baked into the vertex colours.
"""

from __future__ import annotations

import math
import os
import sys
from pathlib import Path

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "furniture"))

import kit  # noqa: E402
from kit import (  # noqa: E402
    Model,
    Piece,
    board,
    far,
    join,
    lathe,
    loft,
    round_rect,
    rounded,
    slab,
    spline,
    stack,
    tube,
)

SCANS, OUT = sys.argv[1], sys.argv[2]
TAU = math.tau
IRON = ("#242c28", 0.5, 0.35)
GOLD = ("#94743a", 0.42, 0.7)
MILK = ("#f6ecd2", 0.22, 0.0)
STEEL = ("#8d9498", 0.42, 0.75)
DARK = ("#33393d", 0.45, 0.6)
LEAD = ("#767e82", 0.62, 0.35)
BRONZE = ("#7a5b34", 0.4, 0.8)
PLASTER, TURQUOISE, ROSY = ("#e9dfc8", 0.9, 0.0), ("#2f7377", 0.8, 0.0), ("#a04f3c", 0.8, 0.0)
MARBLE, SHADED, ROSE = "#e6e0d3", "#cfc7b6", "#b98a74"
WOOD, SOFFIT, GREYED = "#cfc0ae", "#d9b79a", "#a6bbdb"  # these multiply the picture of the wood, which is orange


def paint(m: Model, p: Piece, finish: tuple[str, float, float], crease: float = 45) -> Piece:
    """Untextured part: the UVs say how rough and how metallic it is."""
    p.uv = [[(finish[1], finish[2])] * len(f) for f in p.f]
    return m.add(p, "paint", finish[0], crease=crease, wander=False)


def textured(m: Model, p: Piece, slot: str, color: str, crease: float = 45) -> Piece:
    p.shift_uv(*(float(x) for x in m.rng.uniform(0, 1.7, 2)))
    k = m.rng.uniform(0.93, 1.05)
    r, g, b = (min(1.0, c * k) for c in kit.srgb(color))
    m.parts.append((p, slot, (r, g, b), "", crease))
    return p


def prism(points, z0: float, z1: float) -> Piece:
    """Polygon (x, y), counter-clockwise, pushed from z0 to z1."""
    n = len(points)
    v = [(x, y, z) for z in (z0, z1) for x, y in points]
    f: list = [tuple(range(n, 2 * n)), tuple(range(n))[::-1]]
    uv: list = [[(x, y) for x, y in points], [(-x, y) for x, y in points][::-1]]
    run = 0.0
    for i in range(n):
        j = (i + 1) % n
        size = math.dist(points[i], points[j])
        f.append((i, j, n + j, n + i))
        uv.append([(run, z0), (run + size, z0), (run + size, z1), (run, z1)])
        run += size
    return Piece(v, f, uv)


# ---------------------------------------------------------------- lamps

def lantern(m: Model, y: float, k: float = 1.0) -> None:
    """Six-sided lantern standing on y."""
    r0, r1, h = 0.112 * k, 0.176 * k, 0.37 * k
    if far():
        y += 0.045 * k
        paint(m, lathe([(0.02, y - 0.05 * k), (r0, y)], 6), IRON, 30)
        paint(m, lathe([(r0, y), (r1, y + h)], 6), IRON, 30)
        for i in range(6):  # panes a little in front of the dark frame
            a = TAU * (i + 0.5) / 6
            side, out = np.array([math.cos(a), 0, -math.sin(a)]), np.array([math.sin(a), 0, math.cos(a)])
            pane = [out * (r * math.cos(TAU / 12) + 0.005) + side * s * r * 0.44 + [0, y + h * u, 0] for r, u, s in ((r0, 0.03, -1), (r0, 0.03, 1), (r1, 0.98, 1), (r1, 0.98, -1))]
            paint(m, Piece(pane, [(0, 1, 2, 3)], [[(0, 0)] * 4]), MILK)
        paint(m, lathe([(0.212 * k, y + h), (0.11 * k, y + h + 0.12 * k), (0, y + h + 0.32 * k)], 6), IRON, 30)
        return
    paint(m, lathe([(0.018, y - 0.03), (0.05 * k, y), (0.118 * k, y + 0.03 * k), (0.128 * k, y + 0.045 * k), (0.1 * k, y + 0.05 * k)], 6), IRON, 30)
    y += 0.045 * k
    rings = [np.array([(r * math.sin(TAU * i / 6), yy, r * math.cos(TAU * i / 6)) for i in range(6)]) for r, yy in ((r0, y), (r1, y + h))]
    paint(m, loft(rings, False), MILK, 30)
    if not far():
        for i in range(6):
            a = TAU * i / 6
            paint(m, tube([(r0 * math.sin(a), y, r0 * math.cos(a)), (r1 * math.sin(a), y + h, r1 * math.cos(a))], 0.0075 * k, 5), IRON)
        for r, yy, t in ((r0, y, 0.009), ((r0 + r1 * 2.4) / 3.4, y + h * 0.72, 0.005)):
            paint(m, tube(rings[0] / r0 * r * [1, 0, 1] + [0, yy, 0], t * k, 5, closed=True), IRON)
    cap = [(0.17, 0), (0.212, 0.004), (0.212, 0.022), (0.165, 0.062), (0.11, 0.12), (0.062, 0.15), (0.058, 0.185), (0.074, 0.196), (0.04, 0.23), (0.014, 0.25)]
    paint(m, lathe([(r * k, y + h + q * k) for r, q in cap], 6), IRON, 30)
    top = y + h + 0.25 * k
    paint(m, lathe([(0.012 * k, top - 0.01), (0.026 * k, top + 0.02 * k), (0.02 * k, top + 0.045 * k), (0.005, top + 0.095 * k), (0, top + 0.1 * k)], 8), GOLD)


def post(m: Model, top: float) -> None:
    """Fluted cast-iron post with an eight-sided foot."""
    if far():
        paint(m, lathe([(0.17, 0), (0.145, 0.45), (0.06, 0.62), (0.044, top - 0.2), (0.05, top - 0.04), (0.03, top + 0.01)], 14), IRON)
        return
    paint(m, lathe([(0.185, 0), (0.185, 0.07), (0.17, 0.09), (0.148, 0.105), (0.142, 0.43), (0.165, 0.45), (0.165, 0.485), (0.12, 0.52), (0.112, 0.53)], 8), IRON, 30)
    paint(m, lathe([(0.112, 0.52), (0.1, 0.56), (0.072, 0.63), (0.062, 0.7), (0.08, 0.72), (0.082, 0.745), (0.062, 0.77)], 16), IRON)
    y0, y1 = 0.76, top - 0.2

    def ring(r: float, y: float) -> np.ndarray:
        return np.array([(r * (1 if i % 2 else 0.83) * math.sin(TAU * i / 20), y, r * (1 if i % 2 else 0.83) * math.cos(TAU * i / 20)) for i in range(20)])

    paint(m, loft([ring(0.059, y0), ring(0.056, y0 + 0.5), ring(0.046, (y0 + y1) / 2 + 0.3), ring(0.038, y1)], False), IRON, 38)
    paint(m, lathe([(0.04, y0 + 0.62), (0.066, y0 + 0.64), (0.066, y0 + 0.665), (0.04, y0 + 0.685)], 14), GOLD)
    paint(m, lathe([(0.037, y1 - 0.02), (0.058, y1 + 0.005), (0.058, y1 + 0.025), (0.04, y1 + 0.045), (0.05, y1 + 0.1), (0.068, y1 + 0.15), (0.05, y1 + 0.175), (0.03, y1 + 0.2)], 14), IRON)


def lamba(m: Model) -> None:
    post(m, 3.27)
    lantern(m, 3.27)


def lamba_cift(m: Model) -> None:
    """Post of the square: two scrolled arms with hanging lanterns."""
    post(m, 3.55)
    if far():
        paint(m, lathe([(0.04, 3.5), (0.04, 3.95), (0.0, 4.24)], 10), IRON)
        for s in (-1, 1):
            paint(m, prism([(0.02, 3.62), (0.3, 3.76), (0.5, 3.72), (0.5, 3.86), (0.36, 3.86), (0.02, 3.68)], -0.014, 0.014).ry(0 if s > 0 else 180), IRON)
            n0 = len(m.parts)
            lantern(m, 3.03, 0.94)
            for part in m.parts[n0:]:
                part[0].at(s * 0.45, 0, 0)
        return
    paint(m, lathe([(0.03, 3.54), (0.034, 3.9), (0.05, 3.92), (0.05, 3.94), (0.02, 3.98), (0.036, 4.04), (0.03, 4.1), (0.008, 4.22), (0, 4.24)], 10), IRON)
    for s in (-1, 1):
        arm = spline([(0.02, 3.6, 0), (0.14, 3.63, 0), (0.3, 3.78, 0), (0.46, 3.86, 0), (0.56, 3.78, 0), (0.55, 3.68, 0), (0.49, 3.67, 0), (0.475, 3.72, 0)], 22)
        paint(m, tube(arm * [s, 1, 1], np.linspace(0.021, 0.01, 22), 7), IRON)
        curl = spline([(0.03, 3.86, 0), (0.1, 3.88, 0), (0.17, 3.83, 0), (0.17, 3.76, 0), (0.12, 3.75, 0), (0.11, 3.79, 0)], 14)
        paint(m, tube(curl * [s, 1, 1], np.linspace(0.013, 0.007, 14), 6), IRON)
        n0 = len(m.parts)
        paint(m, tube([(0, 3.845, 0), (0, 3.76, 0)], 0.006, 5), IRON)
        lantern(m, 3.03, 0.94)
        for part in m.parts[n0:]:
            part[0].at(s * 0.45, 0, 0)


# ---------------------------------------------------------------- bench, bin, planter

def bank(m: Model) -> None:
    """Park bench: two cast frames with scrolls, wooden slats that follow the back. Looks toward +z."""
    if far():
        for x in (-0.72, 0.72):
            for p in (board((0.04, 0.42, 0.02)).rx(-6).at(x, 0.21, 0.24), board((0.04, 0.9, 0.02)).rx(-10).at(x, 0.44, -0.24), board((0.04, 0.02, 0.44)).at(x, 0.66, 0.0)):
                paint(m, p, IRON)
        for z in (-0.085, 0.06, 0.205):
            textured(m, board((1.7, 0.026, 0.126), grain="x", skip="-y").at(0, 0.436, z), "wood", WOOD)
        for y, z in ((0.562, -0.183), (0.69, -0.215), (0.818, -0.247)):
            textured(m, board((1.7, 0.026, 0.102), grain="x").rx(76).at(0, y, z), "wood", WOOD)
        return
    bar = [(0.0065, -0.021), (0.0065, 0.021), (-0.0065, 0.021), (-0.0065, -0.021)]

    def strap(points, n: int = 14) -> Piece:
        path = spline([(0, y, z) for y, z in points], n) if len(points) > 2 else np.array([(0, y, z) for y, z in points], dtype=float)
        return tube(path, 1.0, section=bar, up=(1, 0, 0))

    for x in (-0.72, 0.72):
        parts = [
            strap([(0.0, 0.3), (0.012, 0.25), (0.13, 0.2), (0.28, 0.225), (0.405, 0.255)]),
            strap([(0.0, -0.33), (0.012, -0.28), (0.14, -0.21), (0.3, -0.185), (0.44, -0.2), (0.66, -0.245), (0.86, -0.3), (0.885, -0.325)], 18),
            strap([(0.418, 0.262), (0.412, 0.1), (0.4, -0.06), (0.402, -0.19)], 8),
            strap([(0.655, -0.235), (0.672, -0.08), (0.668, 0.12), (0.63, 0.235), (0.56, 0.25), (0.53, 0.205), (0.56, 0.17), (0.59, 0.19)], 20),
            strap([(0.545, 0.25), (0.49, 0.262), (0.42, 0.25)], 6),
        ]
        parts += [
            strap([(0.05, 0.215), (0.2, 0.1), (0.24, 0.0), (0.19, -0.1), (0.06, -0.235)], 14),
            strap([(0.275, 0.06), (0.32, 0.02), (0.36, 0.06), (0.33, 0.11), (0.275, 0.06)], 10),
            strap([(0.275, -0.06), (0.32, -0.02), (0.36, -0.06), (0.33, -0.11), (0.275, -0.06)], 10),
        ]
        for p in parts:
            paint(m, p.at(x), IRON, 60)
        for z in (0.29, -0.32):
            paint(m, board((0.06, 0.012, 0.09), 0.003).at(x, 0.006, z), IRON)
    seat = [(0.43, 0.27, 24), (0.432, 0.205, 4), (0.426, 0.138, 5), (0.42, 0.071, 4), (0.417, 0.004, 1), (0.418, -0.063, -4), (0.424, -0.13, -8)]
    back = [(0.53, -0.197, 76), (0.612, -0.212, 77), (0.694, -0.231, 77), (0.776, -0.255, 75), (0.856, -0.283, 73)]
    for y, z, tilt in seat + back:
        s = board((1.7, 0.026, 0.056 if tilt < 60 else 0.062), 0.006, "x").rx(tilt)
        textured(m, s.at(0, y + (0.013 if tilt < 60 else 0), z + (0 if tilt < 60 else 0.02)), "wood", WOOD)


def cop(m: Model) -> None:
    """Litter bin with wooden staves."""
    if far():
        textured(m, lathe([(0.205, 0.12), (0.205, 0.74)], 30, "y"), "wood", WOOD)
        for profile in ([(0.23, 0.735), (0.23, 0.77), (0.15, 0.77), (0.15, 0.5), (0, 0.5)], [(0.165, 0), (0.15, 0.125), (0.2, 0.125)], [(0.215, 0.225), (0.215, 0.255)], [(0.215, 0.645), (0.215, 0.675)]):
            paint(m, lathe(profile, 30), IRON)
        return
    for i in range(16):
        textured(m, board((TAU * 0.205 / 16 * 0.86, 0.58, 0.016), 0.004, "y").at(0, 0.45, 0.203).ry(22.5 * i), "wood", WOOD)
    paint(m, lathe([(0.0, 0.13), (0.19, 0.13), (0.192, 0.74), (0.176, 0.74), (0.176, 0.3), (0, 0.3)], 18), IRON)
    for y in (0.24, 0.66):
        paint(m, lathe([(0.21, y - 0.014), (0.2165, y - 0.012), (0.2165, y + 0.012), (0.21, y + 0.014)], 22), IRON)
    paint(m, lathe([(0.17, 0.735), (0.222, 0.735), (0.228, 0.75), (0.222, 0.768), (0.16, 0.772), (0.156, 0.755), (0.17, 0.735)], 22), IRON)
    for i in range(3):
        a = TAU * (i + 0.5) / 3
        paint(m, tube(rounded([(0.14 * math.sin(a), 0.14, 0.14 * math.cos(a)), (0.17 * math.sin(a), 0.02, 0.17 * math.cos(a)), (0.21 * math.sin(a), 0.008, 0.21 * math.cos(a))], 0.03), 0.014, 6), IRON)


def saksi(m: Model) -> None:
    """Square stone planter."""
    profile = [(0.02, 0), (0, 0.018), (0, 0.06), (0.03, 0.085), (0.05, 0.1), (0.05, 0.37), (0.03, 0.385), (0.0, 0.41), (0.0, 0.5)]
    body = slab(round_rect(0.84, 0.84, 0.0 if far() else 0.03, 4), profile, bottom=False).at(0, 0.5, 0)
    textured(m, body, "stone", SHADED, 40)
    if not far():
        for i in range(4):  # a frame on each side
            for p in (board((0.56, 0.02, 0.014), 0.004).at(0, 0.355, 0), board((0.56, 0.02, 0.014), 0.004).at(0, 0.145, 0),
                      board((0.02, 0.21, 0.014), 0.004).at(-0.27, 0.25, 0), board((0.02, 0.21, 0.014), 0.004).at(0.27, 0.25, 0)):
                textured(m, p.at(0, 0, 0.372).ry(90 * i), "stone", SHADED)
    soil = stack(round_rect(0.7, 0.7, 0.03, 3), [(0.0, 0.055), (0.5, 0.045), (0.85, 0.02), (1, 0.0)] if not far() else [(0, 0.04), (1, 0)])
    paint(m, soil.at(0, 0.501, 0), ("#4a382a", 0.95, 0.0))


# ---------------------------------------------------------------- fountain

def ogive(half: float, rise: float, n: int) -> list[tuple[float, float]]:
    """Pointed arch from (-half, 0) over (0, rise) to (half, 0)."""
    r = (half * half + rise * rise) / (2 * half)
    side = [(-half + r - r * math.cos(t), r * math.sin(t)) for t in np.linspace(0, math.asin(min(1, rise / r)), n + 1)]
    return side + [(-x, y) for x, y in side[-2::-1]]


def stones(inner, outer, z0: float, z1: float, sides: str = "front back under over") -> list[Piece]:
    """Wedges between two lines that both run from left to right, one piece per step; only the named sides."""
    out = []
    run = 0.0
    for a, b, c, d in zip(inner, inner[1:], outer[1:], outer, strict=False):
        step = math.dist(a, b)
        faces = {
            "front": ([(*d, z1), (*a, z1), (*b, z1), (*c, z1)], [d, a, b, c]),
            "back": ([(*c, z0), (*b, z0), (*a, z0), (*d, z0)], [c, b, a, d]),
            "under": ([(*a, z1), (*a, z0), (*b, z0), (*b, z1)], [(z1, run), (z0, run), (z0, run + step), (z1, run + step)]),
            "over": ([(*d, z0), (*d, z1), (*c, z1), (*c, z0)], [(z0, run), (z1, run), (z1, run + step), (z0, run + step)]),
        }
        points, corners = zip(*(faces[k] for k in sides.split()), strict=True)
        out.append(Piece([q for f in points for q in f], [tuple(range(4 * i, 4 * i + 4)) for i in range(len(points))], corners))
        run += step
    return out


def eight(profile) -> Piece:
    """Turned part with eight flat sides, in the distance as well; corners at 0, 45, 90 ... degrees."""
    return lathe(profile, 20 if far() else 8)


def sadirvan(m: Model) -> None:
    """Fountain house: marble basin with eight sides, bowls in the middle, eight columns, arches and a lead dome.

    The water is added in the browser (fountain.js), which knows the radii of basin and bowls.
    """
    side = math.cos(math.pi / 8)  # middle of a side, as a share of the distance of the corners
    # Step and basin with its floor.
    textured(m, eight([(2.33, 0), (2.33, 0.1), (2.31, 0.12), (1.4, 0.12)]), "stone", SHADED, 25)
    basin = [(1.46, 0.12), (1.46, 0.24), (1.42, 0.27), (1.38, 0.28), (1.38, 0.84), (1.42, 0.86), (1.47, 0.9), (1.47, 0.97), (1.45, 0.985), (1.27, 0.985), (1.25, 0.97), (1.25, 0.66)]
    textured(m, eight(basin), "stone", MARBLE, 25)
    textured(m, eight([(1.25, 0.66), (0.15, 0.66)][::-1]).flip(), "stone", SHADED, 25)
    if not far():
        z = 1.38 * side
        for i in range(8):
            turn = 45 * i + 22.5
            arch = [(-0.27, 0.34), *((x, y + 0.56) for x, y in ogive(0.27, 0.2, 5)), (0.27, 0.34)]
            outer = [(-0.315, 0.34), *((x * 1.165, 0.56 + y * 1.22) for x, y in ogive(0.27, 0.2, 5)), (0.315, 0.34)]
            textured(m, join(stones(arch, outer, z - 0.01, z + 0.026, "front under over")).ry(turn), "stone", MARBLE, 35)
            for x in (-0.455, 0.455):
                textured(m, board((0.055, 0.5, 0.03), 0.008, skip="-z").at(x, 0.56, z + 0.002).ry(turn), "stone", MARBLE)
            textured(m, lathe([(0.075, 0), (0.068, 0.013), (0.04, 0.006), (0, 0.016)], 12).rx(90).at(0, 0.665, z).ry(turn), "stone", ROSE)
            paint(m, lathe([(0.03, 0), (0.026, 0.014), (0.012, 0.018), (0.012, 0.05)], 8).rx(90).at(0, 0.53, z).ry(turn), BRONZE)
            paint(m, tube(rounded([(0, 0.53, z + 0.05), (0, 0.53, z + 0.12), (0, 0.475, z + 0.125)], 0.025, 3), 0.011, 6).ry(turn), BRONZE)
            paint(m, tube([(-0.035, 0.562, z + 0.062), (0.035, 0.562, z + 0.062)], 0.007, 5).ry(turn), BRONZE)
    # Bowls in the middle.
    bowls = [(0.2, 0.6), (0.2, 0.96), (0.13, 1.0), (0.085, 1.08), (0.075, 1.2), (0.1, 1.27), (0.16, 1.31), (0.36, 1.37), (0.52, 1.46), (0.55, 1.5), (0.53, 1.51), (0.49, 1.49), (0.3, 1.43), (0.08, 1.415),
             (0.06, 1.5), (0.055, 1.62), (0.08, 1.68), (0.2, 1.74), (0.255, 1.8), (0.25, 1.815), (0.22, 1.8), (0.06, 1.765), (0.045, 1.82), (0.055, 1.86), (0.02, 1.93), (0, 1.94)]
    textured(m, lathe(bowls, 22), "stone", MARBLE, 40)
    # Columns on the corners, with bronze rings and faceted capitals.
    for i in range(8):
        a = 45 * i
        if far():
            textured(m, eight([(0.15, 0.12), (0.14, 0.22), (0.105, 0.28), (0.09, 2.3), (0.165, 2.48), (0.165, 2.53)]).at(0, 0, 1.95).ry(a), "stone", SHADED)
            continue
        textured(m, lathe([(0.15, 0.12), (0.15, 0.2), (0.13, 0.225), (0.112, 0.265), (0.118, 0.285), (0.102, 0.31)], 12).at(0, 0, 1.95).ry(a), "stone", MARBLE)
        textured(m, lathe([(0.1, 0.31), (0.101, 1.2), (0.09, 2.27)], 12).at(0, 0, 1.95).ry(a), "stone", SHADED)
        textured(m, lathe([(0.088, 2.3), (0.1, 2.36), (0.155, 2.47), (0.165, 2.53), (0.12, 2.53)], 8).ry(22.5).at(0, 0, 1.95).ry(a), "stone", MARBLE)
        paint(m, lathe([(0.092, 2.262), (0.105, 2.27), (0.105, 2.294), (0.09, 2.302)], 12).at(0, 0, 1.95).ry(a), BRONZE)
    # Arches of red and white wedge stones between them, and the wall above.
    chord = 1.95 * math.sin(math.pi / 8)
    apothem = 1.95 * side
    top = 3.2
    inner = [(x, y + 2.52) for x, y in ogive(chord - 0.13, 0.5, 3 if far() else 5)]
    outer = [(x * 1.17, 2.52 + (y - 2.52) * 1.3) for x, y in inner]
    for i in range(8):
        turn = 45 * i + 22.5
        for k, wedge in enumerate(stones(inner, outer, apothem - 0.085, apothem + 0.085, "front back under" if far() else "front back under over")):
            textured(m, wedge.ry(turn), "stone", ROSE if k % 2 else MARBLE, 30)
        wall = [(-0.76, 2.52), (outer[0][0], 2.52), *outer[1:-1], (outer[-1][0], 2.52), (0.76, 2.52)]
        textured(m, join(stones(wall, [(x, top) for x, _ in wall], apothem - 0.07, apothem + 0.07, "front back")).ry(turn), "stone", MARBLE, 30)
    textured(m, eight([(2.03, 3.16), (2.09, 3.2), (2.09, 3.25), (1.9, 3.25)]), "stone", MARBLE, 25)
    # Painted dome inside, wide eaves with boards and rafters underneath, a lead roof and the dome.
    for color, line in ((PLASTER, [(0.24, 4.62), (0.7, 4.5), (1.1, 4.2), (1.33, 3.82)]), (TURQUOISE, [(1.33, 3.82), (1.36, 3.68)]), (PLASTER, [(1.36, 3.68), (1.4, 3.56)]), (ROSY, [(1.4, 3.56), (1.42, 3.5)]),
                        (PLASTER, [(1.42, 3.5), (1.9, 3.2)]), (TURQUOISE, [(0, 4.64), (0.24, 4.62)])):
        paint(m, eight(line) if far() else lathe(line, 16), color, 60)
    textured(m, eight([(1.7, 3.3), (1.95, 3.25), (2.82, 3.14), (2.84, 3.145), (2.84, 3.235)]), "wood", SOFFIT, 25)
    if not far():
        for i in range(8):
            for x in np.linspace(-0.86, 0.86, 7):
                z1 = 2.8 * side
                textured(m, board((0.05, 0.05, z1 - 1.8), 0, "z", skip="+y -z").rx(-7.3).at(x * 0.86, 3.2, (z1 + 1.8) / 2).ry(45 * i + 22.5), "wood", SOFFIT)
            paint(m, lathe([(0.012, 3.03), (0.04, 3.07), (0.012, 3.15)], 6).at(0, 0, 2.78).ry(45 * i), GOLD)
    paint(m, eight([(2.84, 3.23), (2.86, 3.25), (2.8, 3.29), (2.3, 3.4), (1.85, 3.56), (1.6, 3.74), (1.52, 3.86)]), LEAD, 25)
    curve = [(1.47, 4.2), (1.4, 4.44), (1.25, 4.68), (1.02, 4.9), (0.72, 5.07), (0.38, 5.17), (0.1, 5.2)]
    paint(m, lathe([(1.5, 3.72), (1.5, 3.98), (1.56, 4.0), (1.56, 4.04), (1.48, 4.06), *curve, (0, 5.2)], 28), LEAD, 40)
    if not far():
        for i in range(14):  # seams of the lead sheets
            paint(m, tube([(0, y + 0.002, r + 0.002) for r, y in curve], 0.016, 4, caps=False).ry(360 * (i + 0.5) / 14), LEAD)
        for i in range(8):
            paint(m, tube([(0, y + 0.002, r) for r, y in ((2.84, 3.27), (2.3, 3.4), (1.85, 3.56), (1.6, 3.74), (1.52, 3.86))], 0.024, 4, caps=False).ry(45 * i), LEAD)
    paint(m, lathe([(0.1, 5.19), (0.12, 5.23), (0.05, 5.28), (0.03, 5.33), (0.085, 5.4), (0.085, 5.44), (0.025, 5.51), (0.02, 5.56), (0.05, 5.62), (0.012, 5.69), (0.01, 5.74)], 12), GOLD)
    crescent = [(0.1 * math.sin(t), 5.83 - 0.1 * math.cos(t), 0) for t in np.linspace(-2.45, 2.45, 7 if far() else 13)]
    paint(m, tube(crescent, [0.004 + 0.016 * math.cos(t / 2.45 * math.pi / 2) for t in np.linspace(-1, 1, len(crescent)) * 2.45], 5), GOLD)


# ---------------------------------------------------------------- bus stop

# Rectangles on the printed picture in pixels from its upper left corner; street.js draws them there.
PRINT = {"tarife": (0, 0, 384, 576), "afis": (384, 0, 864, 720), "levha": (864, 0, 1024, 192), "ad": (0, 576, 384, 624)}


def printed(m: Model, name: str, w: float, h: float) -> Piece:
    x0, y0, x1, y1 = PRINT[name]
    p = kit.panel(w, h, (x0 / 1024, 1 - y1 / 1024, x1 / 1024, 1 - y0 / 1024))
    return m.add(p, "print", wander=False)


def durak(m: Model) -> None:
    """Bus shelter, open toward -z: steel and glass, wooden bench, timetable, poster case, sign on its own post."""
    def square(x: float, z: float, y0: float, y1: float, s: float = 0.07) -> None:
        paint(m, slab(round_rect(s, s, 0.012, 2), [(0, 0), (0, y1 - y0)], bottom=False).at(x, y1, z), DARK, 30)

    for x in (-1.9, 0.0, 1.9):
        square(x, 0.62, 0, 2.36)
        paint(m, board((0.14, 0.012, 0.14), 0.004).at(x, 0.006, 0.62), DARK)
    square(-1.9, -0.58, 0, 2.36)
    square(1.9, -0.58, 0, 2.36)
    # Roof: slightly tilted plate with a round edge, ribs below, gutter at the back.
    edge = [(0.03, 0), (0.008, 0.012), (0, 0.035), (0.008, 0.06), (0.03, 0.075)]
    roof = slab(round_rect(4.3, 1.86, 0.1, 5), [(0, 0), (0, 0.075)] if far() else edge)
    paint(m, roof.rx(2.2).at(0, 2.5, -0.08), ("#4a5257", 0.4, 0.6), 40)
    for x in (-1.9, 0, 1.9):
        paint(m, board((0.06, 0.07, 1.7), 0.006).rx(2.2).at(x, 2.39, -0.08), DARK)
    band = board((4.14, 0.13, 0.03), 0.006)
    paint(m, band.at(0, 2.43, -0.985), ("#1d4f91", 0.35, 0.1))
    printed(m, "ad", 1.2, 0.15).ry(180).at(-1.25, 2.43, -1.0015)
    # Glass with rails above and below.
    for x0, x1 in ((-1.865, -0.035), (0.035, 1.865)):
        for y in (0.2, 2.2):
            paint(m, board((x1 - x0, 0.035, 0.03), 0.004).at((x0 + x1) / 2, y, 0.62), DARK)
        m.add(kit.panel(x1 - x0, 1.97).at((x0 + x1) / 2, 1.2, 0.62), "glass", wander=False)
    for y in (0.2, 2.2):
        paint(m, board((0.03, 0.035, 1.13), 0.004).at(-1.9, y, 0.02), DARK)
    m.add(kit.panel(1.13, 1.97).ry(90).at(-1.9, 1.2, 0.02), "glass", wander=False)
    # Bench.
    for i in range(1 if far() else 4):
        s = board((2.1, 0.03, 0.4 if far() else 0.09), 0.006, "x")
        textured(m, s.at(-0.35, 0.435, 0.36 if far() else 0.215 + 0.1 * i), "wood", WOOD)
    for x in (-1.2, 0.5):
        paint(m, tube(rounded([(x, 0.41, 0.2), (x, 0.41, 0.5), (x, 0.195, 0.612)], 0.03), 0.018, 7), DARK)  # down to the rail
        paint(m, tube([(x, 0, 0.36), (x, 0.41, 0.36)], 0.022, 8), DARK)
    for x in (-1.36, 0.66):  # rails to lean on
        paint(m, tube(rounded([(x, 0.42, 0.22), (x, 0.64, 0.22), (x, 0.64, 0.5), (x, 0.42, 0.5)], 0.05), 0.013, 7), STEEL)
    # Timetable in a frame on the back wall.
    paint(m, board((0.8, 1.16, 0.03), 0.008).at(1.2, 1.42, 0.592), DARK)
    printed(m, "tarife", 0.7, 1.05).ry(180).at(1.2, 1.42, 0.575)
    # Poster case at the right side; pictures inside and outside.
    paint(m, board((0.11, 2.0, 1.2), 0.02).at(1.9, 1.22, 0.02), DARK)
    printed(m, "afis", 1.08, 1.62).ry(-90).at(1.843, 1.25, 0.02)
    printed(m, "afis", 1.08, 1.62).ry(90).at(1.957, 1.25, 0.02)
    # Sign: a flag on its own post, for those who come along the street.
    paint(m, tube([(2.75, 0, -0.72), (2.75, 2.95, -0.72)], 0.03, 10), STEEL)
    paint(m, lathe([(0.1, 0), (0.1, 0.012), (0.04, 0.03), (0.032, 0.06)], 14).at(2.75, 0, -0.72), STEEL)
    for y in (2.42, 2.78):
        paint(m, board((0.022, 0.03, 0.1), 0.004).at(2.75, y, -0.78), STEEL)
    paint(m, slab(round_rect(0.5, 0.6, 0.03, 3), [(0, 0), (0, 0.02)]).rx(90).ry(90).at(2.76, 2.6, -1.05), ("#e9ecee", 0.35, 0.1))
    printed(m, "levha", 0.47, 0.564).ry(90).at(2.7615, 2.6, -1.05)
    printed(m, "levha", 0.47, 0.564).ry(-90).at(2.7385, 2.6, -1.05)


def direk(m: Model) -> None:
    """Post of the signs to the lands; the boards are made in the browser because their text comes from the network."""
    paint(m, lathe([(0.12, 0), (0.12, 0.05), (0.09, 0.08), (0.06, 0.1), (0.05, 0.16), (0.06, 0.18), (0.042, 0.2)], 14), IRON)
    paint(m, lathe([(0.036, 0.18), (0.034, 2.72)], 12), IRON)
    paint(m, lathe([(0.034, 2.7), (0.05, 2.72), (0.05, 2.74), (0.025, 2.76), (0.045, 2.8), (0.05, 2.84), (0.035, 2.885), (0.006, 2.93), (0, 2.935)], 14), GOLD)


# ---------------------------------------------------------------- boat

def smooth(points):
    """Smooth curve through (t, value)."""
    t, v = np.array(points, dtype=float).T
    d = np.gradient(v, t)

    def at(x: float) -> float:
        i = int(np.clip(np.searchsorted(t, x) - 1, 0, len(t) - 2))
        h = t[i + 1] - t[i]
        s = (x - t[i]) / h
        return float((1 + 2 * s) * (1 - s) ** 2 * v[i] + s * (1 - s) ** 2 * h * d[i] + s * s * (3 - 2 * s) * v[i + 1] + s * s * (s - 1) * h * d[i + 1])

    return at


BEAM = smooth([(0, 0.47), (0.2, 0.59), (0.42, 0.65), (0.64, 0.57), (0.83, 0.34), (0.94, 0.13), (1, 0.02)])
SHEER = smooth([(0, 0.42), (0.25, 0.34), (0.5, 0.33), (0.75, 0.42), (1, 0.62)])
KEEL = smooth([(0, -0.1), (0.4, -0.15), (0.78, -0.13), (0.9, -0.02), (0.965, 0.2), (1, 0.55)])
LONG = 3.6


def hull(t: float, u: float, off: float = 0.0) -> np.ndarray:
    """Point of the hull: t from the transom to the stem, u from the keel (0) to the gunwale (+-1); off: outwards."""
    def at(w: float) -> np.ndarray:
        a = w * math.pi / 2
        sharp = min(1.0, max(0.0, (t - 0.55) / 0.4))  # round amidships, a wedge at the bow
        x = BEAM(t) * ((0.88 * math.sin(a) ** 0.8 + 0.12 * w) * (1 - sharp) + w ** 0.9 * sharp)
        return np.array([x, KEEL(t) + (SHEER(t) - KEEL(t)) * (1 - math.cos(a)) ** (1 - 0.15 * sharp)])

    w = abs(u)
    side = at(min(1, w + 0.02)) - at(max(0, w - 0.02))
    x, y = at(w) + off * np.array([side[1], -side[0]]) / (np.linalg.norm(side) + 1e-9)
    return np.array([math.copysign(x, u) if w else 0.0, y, (t - 0.5) * LONG])


def kayik(m: Model) -> None:
    """Rowing boat with lapped planks, bow toward +z; y = 0 is the surface of the water."""
    ts = 1 - (1 - np.linspace(0, 1, 9 if far() else 21)) ** 1.35
    red, white, blue = ("#7d3226", 0.7, 0.0), ("#e4e0d2", 0.5, 0.0), ("#1f5c86", 0.45, 0.0)
    planks = [(0, 0.55, red), (0.55, 0.85, white), (0.85, 1, blue)] if far() else [(0, 0.28, red), (0.28, 0.55, red), (0.55, 0.7, white), (0.7, 0.85, white), (0.85, 1, blue)]
    for u0, u1, color in planks:
        us = np.linspace(u0, u1, 2 if far() else 4)
        for s in (-1, 1):
            # The lower edge of a plank lies over the upper edge of the one below it.
            grid = np.array([[hull(t, s * u, 0 if far() else 0.013 * (u1 - u) / (u1 - u0)) for u in (us if s > 0 else us[::-1])] for t in ts])
            paint(m, kit.sheet(grid), color, 40)
    # Inside: planks above the floor, the floor itself (it hides the water below), ribs.
    floor = 0.04

    def level(t: float, y: float) -> float:
        """u at which the inside reaches the height y."""
        lo, hi = 0.0, 1.0
        for _ in range(24):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if hull(t, mid)[1] < y else (lo, mid)
        return hi

    inner = [t for t in ts if t < 0.965 and KEEL(t) < floor]
    lows = [level(t, floor) for t in inner]
    for s in (-1, 1):
        grid = np.array([[hull(t, s * (lo + (1 - lo) * q), -0.022) for q in np.linspace(0, 1, 2 if far() else 5)][::s] for t, lo in zip(inner, lows, strict=True)])
        textured(m, kit.sheet(grid).flip().turn_uv(), "wood", WOOD)
    edge = [(hull(t, lo, -0.02)[0], hull(t, lo)[2]) for t, lo in zip(inner, lows, strict=True)]
    boards = np.array([[(x * q, floor, z) for q in np.linspace(-1, 1, 2 if far() else 6)] for x, z in edge])
    textured(m, kit.sheet(boards).flip().turn_uv(), "wood", SOFFIT)
    transom = [hull(0, u) for u in np.linspace(-1, 1, 7 if far() else 15)]
    paint(m, prism([(x, y) for x, y, _ in transom], -LONG / 2 - 0.022, -LONG / 2 + 0.012), blue, 30)
    # Rail on both sides, joined at the stem; stem post.
    rail = [(0.02, -0.03), (0.02, 0.014), (-0.026, 0.014), (-0.026, -0.03)]
    for s in (-1, 1):
        textured(m, tube([hull(t, s) for t in ts], 1.0, section=[(s * a, b) for a, b in rail][::s], up=(0, 1, 0)), "wood", SOFFIT)
    textured(m, tube([hull(t, 0) + [0, 0, 0.006] for t in np.linspace(0.8, 1, 5 if far() else 9)] + [hull(1, 0) + [0, 0.13, 0.03]], 0.026, 6), "wood", SOFFIT)
    # Seats.
    for t, wide in ((0.09, 0.42), (0.4, 0.24), (0.66, 0.22)):
        y = 0.2
        x = min(hull(q, level(q, y), -0.03)[0] for q in (max(0, t - wide / LONG / 2), t + wide / LONG / 2))
        textured(m, board((2 * x, 0.028, wide), 0.006, "x").at(0, y, (t - 0.5) * LONG), "wood", WOOD)
    if far():
        return
    for t in (0.2, 0.3, 0.5, 0.58, 0.76, 0.84):
        for s in (-1, 1):
            path = [hull(t, s * u, -0.03) for u in np.linspace(level(t, floor), 0.97, 6)]
            textured(m, tube(path, 1.0, section=[(-0.012, -0.018), (0.012, -0.018), (0.012, 0.018), (-0.012, 0.018)], up=(0, 0, 1)), "wood", SOFFIT)
    for s in (-1, 1):
        # Rowlocks, and the oars laid on the seats.
        x, y, z = hull(0.52, s)
        paint(m, tube(rounded([(x - 0.035, y + 0.1, z), (x - 0.03, y + 0.03, z), (x + 0.03, y + 0.03, z), (x + 0.035, y + 0.1, z)], 0.025, 3), 0.008, 6), BRONZE)
        paint(m, tube([(x, y, z), (x, y + 0.035, z)], 0.01, 6), BRONZE)
        oar = [tube([(0, 0, -1.02), (0, 0, 0.7)], [0.017, 0.021], 8), tube([(0, 0, -1.16), (0, 0, -1.02)], 0.014, 8), board((0.125, 0.014, 0.5), 0.005, "z").at(0, 0, 0.92)]
        for p in oar:
            textured(m, p.rx(-1.5).ry(s * 5).at(s * 0.2, 0.245, 0.02), "wood", WOOD)


# Where the rope ends, seen from the foot of the mooring post; site.js puts the post at this distance from the bow.
MOORED = (0.0, 0.27, -2.5)


def kazik(m: Model) -> None:
    """Mooring post on the bank with the rope to the bow of the boat, which lies ahead of it toward -z and lower."""
    textured(m, lathe([(0.075, -0.45), (0.07, 0.55), (0.078, 0.62), (0.07, 0.7), (0.0, 0.72)], 10).turn_uv(), "wood", GREYED)
    rope = ("#b7a582", 0.95, 0.0)
    for k in range(1 if far() else 3):
        turns = [(0.083 * math.sin(a), 0.4 + 0.022 * k + 0.012 * math.sin(a), 0.083 * math.cos(a)) for a in np.linspace(0, TAU, 14, endpoint=False)]
        paint(m, tube(turns, 0.0115, 5, closed=True), rope)
    x, y, z = MOORED
    line = [(q * x, 0.41 + (y - 0.41) * q - 0.8 * q * (1 - q) * 0.45, 0.08 + (z - 0.08) * q) for q in np.linspace(0, 1, 5 if far() else 14)]
    paint(m, tube(line, 0.011, 5), rope)


# ---------------------------------------------------------------- stones

STONES = (("rock_moss_set_02", 0), ("rock_moss_set_02", 1), ("rock_moss_set_02", 2), ("rock_moss_set_02", 3))


def scans(asset: str) -> list:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(SCANS, asset, f"{asset}.gltf"))
    found = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    return sorted(found, key=lambda o: o.name)


def stone_mesh(obj, triangles: int) -> dict:
    """Scan with fewer triangles, longest side 1 m, sunk a little below its middle; shade from the scan's own hollows."""
    bpy.context.view_layer.objects.active = obj
    mod = obj.modifiers.new("fewer", "DECIMATE")
    mod.ratio = min(1.0, triangles / max(1, sum(len(p.vertices) - 2 for p in obj.data.polygons)))
    shape = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = shape.to_mesh()
    me.calc_loop_triangles()
    m = np.array(obj.matrix_world)
    v = np.array([p.co for p in me.vertices]) @ m[:3, :3].T
    v = np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1)
    lo, hi = v.min(0), v.max(0)
    k = 1 / max(hi[0] - lo[0], hi[2] - lo[2])
    v = (v - [(lo[0] + hi[0]) / 2, lo[1] + 0.22 * (hi[1] - lo[1]), (lo[2] + hi[2]) / 2]) * k
    layer = me.uv_layers.active.data
    faces = [tuple(t.vertices) for t in me.loop_triangles]
    uvs = [[tuple(layer[i].uv) for i in t.loops] for t in me.loop_triangles]
    shape.to_mesh_clear()
    obj.modifiers.remove(mod)
    p = Piece(v, faces, uvs)
    model = Model(obj.name, (1, 1, 1))
    model.add(p, "rock", crease=80, wander=False)
    ground = Piece([(-3, 0, -3), (-3, 0, 3), (3, 0, 3), (3, 0, -3)], [(0, 1, 2, 3)], [[(0, 0)] * 4])
    model.occluders.append(ground)
    return model.meshes(kit.AO(model, reach=0.4, rays=64, strength=0.6))


PROPS = {"lamba": lamba, "lamba_cift": lamba_cift, "bank": bank, "cop": cop, "saksi": saksi, "sadirvan": sadirvan, "durak": durak, "direk": direk, "kayik": kayik, "kazik": kazik}


def let_through(meshes: list[dict]) -> list[dict]:
    """Milk glass passes the daylight on, so the shade of the frame around it counts only a little."""
    for mesh in meshes:
        plain = mesh["col"] / mesh["lit"][:, None]
        milk = np.abs(plain - kit.srgb(MILK[0])).max(1) < 0.02
        mesh["col"][milk] = plain[milk] * (0.75 + 0.25 * mesh["lit"][milk, None])
    return meshes


def main() -> None:
    only = sys.argv[3:]
    lods = {}
    for name, make in PROPS.items():
        if only and name not in only:
            continue
        for lod, suffix in enumerate(("near", "far")):
            kit.Detail.lod = lod
            m = Model(name, (1, 1, 1))
            make(m)
            lods[f"{name}_{suffix}"] = let_through(m.meshes(kit.AO(m, reach=1.1 if name in ("sadirvan", "durak") else 0.5, rays=64)))
        low, high = m.bounds()
        print(name, [sum(len(x["idx"]) for x in lods[f"{name}_{s}"]) for s in ("near", "far")], np.round(low, 2), np.round(high, 2), flush=True)
    if not only or "tas" in only:
        kit.Detail.lod = 0
        for k, (asset, index) in enumerate(STONES):
            obj = scans(asset)[index]
            lods[f"tas{k}_near"] = stone_mesh(obj, 420)
            lods[f"tas{k}_far"] = stone_mesh(obj, 40)
            print("tas", k, obj.name, [sum(len(x["idx"]) for x in lods[f"tas{k}_{s}"]) for s in ("near", "far")], flush=True)
    kit.write_glb(OUT, lods)


main()
