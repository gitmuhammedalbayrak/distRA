"""Small things that live around the ferry, as rows of pictures that the page shows one after the other: a gull and the flag.

    <blender python> tools/assets/journey/life.py <panorama> <out dir> <quality 0..1> [gull] [flag]

Every row fits together at its ends. The first picture of the gull is the one in which it glides.
"""

from __future__ import annotations

import math
import sys

import bpy
import land
import numpy as np
import stage
from kit import Piece, join, lathe, sheet, srgb, tube

GULL = (10, 128, 84, 1.52)                 # pictures, width and height of each, metres across
FLAG = (10, 104, 76, 2.3)


def wing(phase: float) -> tuple[Piece, Piece, Piece]:
    """One wing in three colours: grey upper side, white lower side, black tip."""
    arm, hand = 0.10 + 0.46 * math.sin(phase), 0.02 + 0.42 * math.sin(phase - 0.9)
    grid = []
    for t in np.linspace(0, 1, 15):
        inner = min(t / 0.45, 1) * 0.31
        outer = max(0.0, (t - 0.45) / 0.55) * 0.42
        z = 0.03 + inner * math.cos(arm) + outer * math.cos(arm + hand - 0.25)
        y = 0.045 + inner * math.sin(arm) + outer * math.sin(arm + hand - 0.25)
        bend = 0.05 * math.sin(min(t / 0.45, 1) * math.pi / 2) - 0.15 * max(0, t - 0.45) ** 1.3
        chord = 0.155 * (1 - 0.12 * t) * (1 - max(0.0, t - 0.5) ** 1.8 * 3.1) + 0.012
        nose = 0.075 + bend
        grid.append([(nose - chord * k, y + 0.014 * math.sin(k * math.pi) * (1 - t), z) for k in np.linspace(0, 1, 5)])
    g = np.array(grid)
    top = sheet(g[:12].transpose(1, 0, 2))
    return top, sheet(g[:12]).at(0, -0.004, 0), sheet(g[11:].transpose(1, 0, 2), 0.003)


def gull(phase: float) -> None:
    body = lathe([(0.0, 0.0), (0.012, 0.02), (0.032, 0.09), (0.056, 0.19), (0.05, 0.28), (0.036, 0.335), (0.034, 0.37), (0.022, 0.405), (0.0, 0.42)], 18).rz(-90).at(-0.2, 0, 0)
    tail = Piece([(-0.13, 0.01, 0.02), (-0.13, 0.01, -0.02), (-0.29, 0.005, -0.055), (-0.29, 0.005, 0.055)], [(0, 1, 2, 3), (3, 2, 1, 0)], [[(0, 0)] * 4] * 2)
    beak = tube([(0.21, -0.004, 0), (0.262, -0.012, 0)], [0.011, 0.004], 6)
    white, grey, black, yellow = (stage.finish(srgb(c), 0.75, 0.0) for c in ("#f0f1ef", "#a9b1b8", "#1a1b1d", "#d79a2b"))
    lift = -0.035 * math.sin(phase)
    tops, unders, tips = zip(*((a, b, c) for w in (wing(phase),) for a, b, c in (w, tuple(p.copy().mirror(2) for p in w))), strict=True)
    for mat, pieces in ((white, [body, tail, *unders]), (grey, tops), (black, tips), (yellow, [beak])):
        for p in pieces:
            stage.solid("gull", [join([p, p.copy().flip()] if mat in (grey, black) else [p]).at(0, lift, 0)], mat, 60)


def flag_picture() -> bpy.types.Image:
    """Crescent and star on red, by the proportions that the law gives: 1.5 wide to 1 high."""
    h = 200
    w = h * 3 // 2
    y, x = np.mgrid[0:h, 0:w] + 0.5
    x, y = x / h, 0.5 - y / h
    white = (np.hypot(x - 0.5, y) < 0.25) & (np.hypot(x - 0.5625, y) > 0.2)
    a = np.arctan2(y, -(x - 0.8208))
    r = np.hypot(x - 0.8208, y)
    # One tip of the star points to the crescent.
    white |= r < star_edge(np.abs((a + math.pi / 5) % (2 * math.pi / 5) - math.pi / 5))
    px = np.ones((h, w, 4), dtype=np.float32)
    px[..., :3] = np.where(white[..., None], (0.93, 0.93, 0.93), (0.80, 0.03, 0.06))
    image = bpy.data.images.new("flag", w, h)
    image.pixels.foreach_set(px[::-1].ravel())
    return image


def star_edge(k: np.ndarray) -> np.ndarray:
    """Distance of a star's edge from its middle; k: angle from the nearest tip."""
    tip, notch = 0.125, 0.125 * math.sin(math.radians(18)) / math.sin(math.radians(126))
    ax, bx, by = tip, notch * math.cos(math.pi / 5), notch * math.sin(math.pi / 5)
    return ax * by / (by * np.cos(k) + (ax - bx) * np.sin(k))


def flag(phase: float) -> None:
    n, m = 40, 20
    s, t = np.linspace(0, 1, n + 1), np.linspace(0, 1, m + 1)
    gs, gt = np.meshgrid(s, t)
    wave = gs ** 0.8 * (0.13 * np.sin(math.tau * 1.25 * gs - phase + gt * 0.9) + 0.05 * np.sin(math.tau * 2.0 * gs - 2 * phase + gt * 2))
    x = -1.67 * gs
    y = 1.2 * gt - 0.12 * gs ** 1.5 + 0.03 * np.sin(math.tau * gs - phase)
    v = np.stack([x, y, wave * 1.5], -1).reshape(-1, 3)
    f = [(r * (n + 1) + c, r * (n + 1) + c + 1, (r + 1) * (n + 1) + c + 1, (r + 1) * (n + 1) + c) for r in range(m) for c in range(n)]
    mat, tree, out = land.nodes_of("cloth")
    image = tree.nodes.new("ShaderNodeTexImage")
    image.image = flag_picture()
    front, through, both = (tree.nodes.new(f"ShaderNode{k}") for k in ("BsdfDiffuse", "BsdfTranslucent", "MixShader"))
    both.inputs[0].default_value = 0.3
    for node, socket in ((front, 1), (through, 2)):
        tree.links.new(image.outputs["Color"], node.inputs["Color"])
        tree.links.new(node.outputs[0], both.inputs[socket])
    tree.links.new(both.outputs[0], out.inputs[0])
    mesh = land.make_mesh("flag", v, np.array(f), None, np.stack([gs, gt], -1).reshape(-1, 2), mat)
    mesh.shade_smooth()
    bpy.context.scene.collection.objects.link(bpy.data.objects.new("flag", mesh))


def row(name: str, panorama: str, out: str, quality: float) -> None:
    count, w, h, across = GULL if name == "gull" else FLAG
    scene = stage.reset(max(8, round(64 * quality)))
    stage.daylight(scene, panorama, sky=1.15, sun=4.4)
    if name == "gull":
        stage.camera(scene, (0.0, 0.03, 0), 24, -11, across, (w, h))
    else:
        stage.camera(scene, (-0.88, 0.58, 0), 24, 0, across, (w, h))
    for i in range(count):
        for obj in [o for o in scene.collection.objects if o.type == "MESH"]:
            bpy.data.objects.remove(obj)
        (gull if name == "gull" else flag)(math.tau * i / count)
        stage.render(f"{out}/{name}_{i}.png")
    print(name, count, (w, h), flush=True)


if __name__ == "__main__":
    for one in sys.argv[4:] or ("gull", "flag"):
        row(one, sys.argv[1], sys.argv[2], float(sys.argv[3]))
