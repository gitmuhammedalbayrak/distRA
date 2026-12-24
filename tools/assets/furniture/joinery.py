"""Parts that several pieces of case furniture share: framed panels, drawers, handles, legs."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
from kit import Model, Piece, board, far, lathe, rounded, sheet, tube

BRASS = "c:#b48a45;r=0.3;m=1"
STEEL = "c:#b9bcc0;r=0.32;m=1"
PLAIN = "c:#ffffff;r=0.5"    # colour comes from the vertices, so many small parts share one draw call
CLEAR = "g:#aebfb8;a=0.07"   # glass of cups and clocks


def plate(w: float, h: float, rim: float = 0.022, lap: float = 0.0) -> Piece:
    """Flat panel between rails or boards, toward +z, with the grain along y.

    It is cut where one sees it end, and again a rim further in: so the shade of the rails fades out there. Corners
    hidden inside the rails would give the whole panel the same dark tone.
    lap: how far it reaches into the boards around it, needed where one could look through the joint.
    """
    xs, ys = ([-a, rim - a, a - rim, a] for a in (w / 2 - 0.0004, h / 2 - 0.0004))
    if far():
        xs, ys = [xs[0], xs[-1]], [ys[0], ys[-1]]
    elif lap:
        xs, ys = ([a[0] - lap, *a, a[-1] + lap] for a in (xs, ys))
    return sheet(np.array([[(a, b, 0.0) for a in xs] for b in ys]), uv=np.array([[(b, a) for a in xs] for b in ys]))


def framed(w: float, h: float, t: float, rail: float) -> list[Piece]:
    """Frame and panel, centred, front toward +z at z = 0: the frame is t thick, the panel lies 8 mm deeper."""
    if far():
        return [board((w, h, t), 0, "y").at(0, 0, -t / 2)]
    parts = [board((rail, h, t), 0.003, "y").at(s * (w - rail) / 2, 0, -t / 2) for s in (-1, 1)]
    parts += [board((w - 2 * rail, rail, t), 0.003, "x").at(0, s * (h - rail) / 2, -t / 2) for s in (-1, 1)]
    parts.append(plate(w - 2 * rail, h - 2 * rail).at(0, 0, -0.008))
    return parts


def drawer(w: float, h: float, t: float = 0.018, bevel: float = 0.0025) -> Piece:
    """Drawer front, centred, its face at z = 0. The grain runs across like on the other fronts."""
    return board((w, h, t), bevel, "x", skip="-z").at(0, 0, -t / 2)


def bar_handle(length: float, out: float, r: float) -> Piece:
    """Bent rod handle along x, fixed at z = 0, sticking out toward +z."""
    a = length / 2
    return tube(rounded([(-a, 0, -0.002), (-a, 0, out), (a, 0, out), (a, 0, -0.002)], 0.012, 3), r, 8, caps=False)


def knob(r: float, out: float) -> Piece:
    """Turned knob toward +z."""
    return lathe([(r * 0.45, 0), (r * 0.4, out * 0.4), (r * 0.8, out * 0.55), (r, out * 0.75), (r * 0.8, out * 0.95),
                  (0, out)], 14).rx(90)


def tapered_leg(top: Sequence[float], foot: Sequence[float], r_top: float, r_foot: float, sides: int = 14,
                rows: int = 6) -> Piece:
    """Turned leg from its joint (top) down to the floor, slimmer toward the foot and cut level there."""
    t = np.linspace(0, 1, 2 if far() else rows)
    path = np.outer(1 - t, foot) + np.outer(t, top)
    leg = tube(path, r_foot + (r_top - r_foot) * t ** 0.8, sides)
    ring, along = leg.v[:len(leg.v) // len(t)], path[1] - path[0]
    leg.v[:len(ring)] = ring - np.outer((ring[:, 1] - path[0][1]) / along[1], along)
    return leg


def square_leg(top: Sequence[float], foot: Sequence[float], a: float, b: float, bevel: float = 0.004) -> Piece:
    """Square leg: a wide at the joint, b at the floor."""
    p = board((1, 1, 1), 0 if far() else 0.08, "y", loops=[0.06, 0.2])
    if not far():
        p = board((a, 1, a), bevel, "y", loops=[0.05, 0.18]).scale(1 / a, 1, 1 / a)
    top_a, foot_a = np.array(top, dtype=float), np.array(foot, dtype=float)

    def shape(v: np.ndarray) -> np.ndarray:
        t = v[:, 1:2] + 0.5
        side = b + (a - b) * t
        return np.concatenate([v[:, :1] * side, np.zeros_like(t), v[:, 2:] * side], 1) + foot_a * (1 - t) + top_a * t

    length = float(np.linalg.norm(top_a - foot_a))
    p.uv = [[(u * length, w * a if far() else w) for u, w in c] for c in p.uv]
    return p.bend(shape)


def add_all(model: Model, parts: Sequence[Piece], slot: str, **kw) -> None:
    for p in parts:
        model.add(p, slot, **kw)
