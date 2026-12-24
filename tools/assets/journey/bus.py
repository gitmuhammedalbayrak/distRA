"""The midibus of the town lines: 8 m long, 2.4 m wide, 3.2 m high, white with one bronze stripe.

    <blender python> tools/assets/journey/bus.py <raw.glb>
    node tools/assets/journey/bus.mjs <raw.glb> distra/web/assets/journey/bus.glb

vehicle.py renders the same model for the pictures of the ride. Metres, +x front, +y up, +z right (door side); the origin
lies on the road under the middle of the bus. Parts that move are nodes of their own with their origin where they turn:
`kapi` (door), `teker` (wheel, used four times, rim toward +z). `sofor` is the driver. Material slots: "paint" (everything
opaque; its UVs say how rough and how metallic it is), "glass" (dark panes), "clear" (windscreen, lamps), "lamp" (shines),
"print" (sign and number plates, drawn by the program). Shade is baked into the vertex colours.
"""

from __future__ import annotations

import json
import math
import struct
import sys

import numpy as np
import skin
from kit import AO, Model, Piece, board, circle, lathe, loft, round_rect, rounded, slab, spline, stack, tube, write_glb
from skin import A2, A4, A5, EAVES, TOP, around, box, fine, grow, lay, mesh2d, normal, panel, point, ribbon, rim, soft

Finish = tuple[str, float, float]
WHITE: Finish = ("#eceeec", 0.24, 0.0)
BRONZE: Finish = ("#a06f38", 0.34, 0.6)
GLOSS: Finish = ("#0b0d0f", 0.1, 0.0)
BLACK: Finish = ("#17191b", 0.55, 0.0)
RUBBER: Finish = ("#121314", 0.85, 0.0)
TYRE: Finish = ("#242527", 0.9, 0.0)
GAP: Finish = ("#030303", 1.0, 0.0)
SHADE: Finish = ("#040404", 1.0, 0.0)                   # wheel wells and underside, which do not sway with the body
STEEL: Finish = ("#a9adb0", 0.38, 0.8)
MIRROR: Finish = ("#dfe3e6", 0.06, 1.0)
CHROME: Finish = ("#cfd3d6", 0.15, 1.0)
LINING: Finish = ("#a8a69f", 0.8, 0.0)
FLOOR: Finish = ("#3c3f42", 0.75, 0.0)
SEAT: Finish = ("#2b3b52", 0.95, 0.0)
RAIL: Finish = ("#c79a3a", 0.35, 0.3)
SKIN: Finish = ("#b98a68", 0.6, 0.0)
SHIRT: Finish = ("#cfd6dd", 0.85, 0.0)
VEST: Finish = ("#28323f", 0.9, 0.0)
HAIR: Finish = ("#2a211b", 0.8, 0.0)

SKIRT, STRIPE0, STRIPE1 = 0.34, 0.975, 1.085            # heights: lower edge, bronze stripe
LOW, HIGH = 1.25, 2.45                                  # dark band with the windows
FRONT_AXLE, REAR_AXLE, WHEEL = 1.92, -2.22, 0.41        # places of the axles, radius of a tyre
TRACK = 0.985                                           # middle of a wheel to the middle of the bus
ARCH = 0.505
DOOR = (2.55, 3.32, 2.42)                               # rear edge, front edge, top of the opening
DOOR_AT = (2.935, 0.0, 1.2)                             # origin of the node of the door


def paint(m: Model, p: Piece, finish: Finish, crease: float = 40) -> Piece:
    p.uv = [[(finish[1], finish[2])] * len(f) for f in p.f]
    return m.add(p, "paint", finish[0], crease=crease, wander=False)


def plain(m: Model, p: Piece, slot: str, color: str = "#ffffff") -> Piece:
    p.uv = [[(0.0, 0.0)] * len(f) for f in p.f]
    return m.add(p, slot, color, wander=False)


def smooth(e0: float, e1: float, x: np.ndarray | float) -> np.ndarray:
    k = np.clip((np.asarray(x, dtype=float) - e0) / (e1 - e0), 0, 1)
    return k * k * (3 - 2 * k)


def back(p: Piece) -> Piece:
    """The same surface seen from the other side."""
    n = p.nrm
    p.flip()
    p.nrm = None if n is None else -n
    return p


# ---------------------------------------------------------------- outlines on the skin

def side_box(x0: float, y0: float, x1: float, y1: float, side: int, r: float = 0.0, seg: int = 4, step: float = 0.2):
    """Upright rectangle on the side of the body, given by places along the bus instead of `a`."""
    return [(around(x, y, side), y) for x, y in fine(box(x0, y0, x1, y1, r, seg), step)]


def arch(axle: float, side: int, r: float, y0: float = SKIRT, seg: int = 18) -> list[tuple[float, float]]:
    """Arc around a wheel from the front to the rear, on the skin."""
    low = math.asin((y0 - WHEEL) / r)
    turn = [low + (math.pi - 2 * low) * i / seg for i in range(seg + 1)]
    return [(around(axle + r * math.cos(w), WHEEL + r * math.sin(w), side), WHEEL + r * math.sin(w)) for w in turn]


def low_edge(a: np.ndarray) -> np.ndarray:
    return 1.16 + (LOW - 1.16) * smooth(0.75, 1.6, np.abs(a))


def high_edge(a: np.ndarray) -> np.ndarray:
    return 2.63 + (HIGH - 2.63) * smooth(0.85, 1.75, np.abs(a))


def band_outline(by: float = 0.0) -> list[tuple[float, float]]:
    """The dark band: around the front from the last window on the left to the last one on the right."""
    end = around(-3.64, 1.8)
    a = np.concatenate([[-end], np.linspace(-2.0, 2.0, 41), [end]])
    pts = [*zip(a, low_edge(a) - by, strict=True), *zip(a[::-1], high_edge(a[::-1]) + by, strict=True)]
    r = [0.0] * len(pts)
    for i in (0, len(a) - 1, len(a), len(pts) - 1):
        r[i] = 0.14
    return fine(soft(pts, r), 0.45)


PANES = {1: [(-3.58, -2.06), (-2.045, -0.525), (-0.51, 1.01), (1.025, 2.44)],
         -1: [(-3.58, -2.06), (-2.045, -0.525), (-0.51, 1.01), (1.025, 2.10), (2.13, 3.14)]}
HATCHES = {1: [(-1.40, 1.05)], -1: [(-1.40, 0.10), (0.35, 1.05)]}


def windscreen(by: float = 0.0) -> list[tuple[float, float]]:
    a = np.linspace(-1.17, 1.17, 25)
    pts = [*zip(a, low_edge(a) + 0.075 - by, strict=True), *zip(a[::-1], high_edge(a[::-1]) - 0.055 + by, strict=True)]
    r = [0.0] * len(pts)
    for i in (0, 24, 25, 49):
        r[i] = 0.09
    return soft(pts, r)


def lamp_outline(side: int) -> list[tuple[float, float]]:
    return soft([(side * a, t) for a, t in ((0.50, 0.755), (0.80, 0.735), (1.10, 0.765), (1.22, 0.83), (1.16, 0.925),
                                           (0.82, 0.915), (0.52, 0.865))], 0.035, 3)


GRILLE = fine(box(-0.62, 0.405, 0.62, 0.56, 0.05), 0.12)
REAR_LAMPS = [box(A4 + 0.05, 0.60, A4 + 0.20, 0.93, 0.03), box(2 * A5 - A4 - 0.20, 0.60, 2 * A5 - A4 - 0.05, 0.93, 0.03)]
REAR_WINDOW = fine(box(A5 - 0.86, 1.36, A5 + 0.86, 2.40, 0.12), 0.3)
LOUVRE = fine(box(A5 - 0.55, 0.62, A5 + 0.55, 0.90, 0.04), 0.3)

FRONT_COLS = [*np.linspace(-A2 - 0.1, A2 + 0.1, 33)]
REAR_COLS = [s * a for s in (-1, 1) for a in np.linspace(skin.A3, A4, 5)[:-1]]
SIDE_COLS = [s * around(x, 1.2) for s in (-1, 1) for x in np.arange(-3.3, 3.1, 0.8)]


# ---------------------------------------------------------------- body

def sheet_metal(m: Model) -> None:
    """White skin with its openings, the stripe and the roof edge."""
    door = [(around(x, y), y) for x, y in [(DOOR[1], SKIRT), (DOOR[1], 0.6), (DOOR[1], 0.8), (DOOR[1], STRIPE0)]]
    door_back = [(around(DOOR[0], y), y) for y in (STRIPE0, 0.8, 0.6, SKIRT)]
    low = [(-A4, SKIRT), *arch(REAR_AXLE, -1, ARCH)[::-1], *arch(FRONT_AXLE, -1, ARCH)[::-1],
           *((a, SKIRT) for a in np.linspace(-A2 - 0.1, A2 + 0.1, 33) if a < door[0][0] - 0.02)]
    left = [*low, door[0], *door[1:], (door[-1][0], STRIPE0), *((a, STRIPE0) for a in np.linspace(A2 + 0.1, -A2 - 0.1, 33) if a < door[-1][0] - 0.02),
            *((-around(x, STRIPE0), STRIPE0) for x in (2.4, 1.2, 0, -1.2, -2.4, -3.4)), *((-a, STRIPE0) for a in np.linspace(skin.A3, A4, 5))]
    right = [*door_back[::-1][:1], *arch(FRONT_AXLE, 1, ARCH), *arch(REAR_AXLE, 1, ARCH), *((a, SKIRT) for a in np.linspace(skin.A3, A4, 5)),
             *((a, STRIPE0) for a in np.linspace(A4, skin.A3, 5)), *((around(x, STRIPE0), STRIPE0) for x in (-3.4, -2.4, -1.2, 0, 1.2, 2.4)), *door_back[:3]]
    rows = (0.42, 0.52, 0.64, 0.78, 0.9)
    gaps = {side: [grow(side_box(x0, 0.42, x1, 0.90, side, 0.05), 0.004) for x0, x1 in HATCHES[side]] for side in (1, -1)}
    joint = ribbon([(a, 0.69) for a in np.linspace(-1.55, 1.55, 40)], 0.007)
    lamps = [lamp_outline(1), lamp_outline(-1)]
    cols = [*FRONT_COLS, *REAR_COLS, *SIDE_COLS]
    holes_left = [*gaps[-1], joint, *lamps, GRILLE]
    paint(m, panel(left, holes_left, rows, cols), WHITE)
    paint(m, panel(right, gaps[1], rows, cols), WHITE)
    for side in (1, -1):
        for x0, x1 in HATCHES[side]:
            inner = side_box(x0, 0.42, x1, 0.90, side, 0.05)
            paint(m, panel(grow(inner, -0.004), [], (0.52, 0.64, 0.78), SIDE_COLS), WHITE)
            v, f = mesh2d(grow(inner, 0.012), [grow(inner, -0.012)])
            paint(m, lay(v, f, -0.008), GAP)
            grip = side_box((x0 + x1) / 2 - 0.09, 0.835, (x0 + x1) / 2 + 0.09, 0.87, side, 0.012, 2)
            paint(m, panel(grip, out=0.002), BLACK)
    paint(m, lay(*mesh2d(ribbon([(a, 0.69) for a in np.linspace(-1.56, 1.56, 27)], 0.03)), -0.008), GAP)
    # The sheet is bent inwards along the lower edge; around the wheels that edge is black.
    for shape, inside in ((left, lambda a: a < door[0][0] - 0.03), (right, lambda a: a > door_back[0][0] + 0.02)):
        paint(m, rim(shape, 0, -0.03, keep=lambda a, t, ok=inside: t < SKIRT + 0.005 and ok(a)), WHITE)
        paint(m, rim(shape, 0, -0.03, keep=lambda a, t, ok=inside: SKIRT + 0.005 < t < STRIPE0 - 0.005 and ok(a)), SHADE)

    around_body = sorted({-A4, A4, *np.linspace(-A2 - 0.1, A2 + 0.1, 33), *REAR_COLS, *SIDE_COLS})
    for part in _strips(around_body, STRIPE0, STRIPE1):
        paint(m, part, BRONZE)
    # Between stripe and roof: everything except the dark band and the door.
    top = [(-A4, STRIPE1), *((a, STRIPE1) for a in around_body[1:-1] if a < around(DOOR[1], STRIPE1) - 0.01), (around(DOOR[1], STRIPE1), STRIPE1),
           (around(DOOR[1], 1.17), 1.17), (around(DOOR[0], 1.17), 1.17), (around(DOOR[0], STRIPE1), STRIPE1),
           *((a, STRIPE1) for a in around_body if around(DOOR[0], STRIPE1) + 0.01 < a < A4), (A4, STRIPE1),
           (A4, 1.6), (A4, 2.1), *((a, EAVES) for a in around_body[::-1]), (-A4, 2.1), (-A4, 1.6)]
    paint(m, panel(top, [band_outline()], (1.17, 1.6, 2.1, 2.55), cols), WHITE)

    rear_cols = [*np.linspace(A4, 2 * A5 - A4, 13)]
    rear = fine(box(A4, SKIRT, 2 * A5 - A4, STRIPE0), 0.2)
    paint(m, panel(rear, [*REAR_LAMPS, LOUVRE], (0.5, 0.76), rear_cols), WHITE)
    paint(m, _grid((STRIPE0, STRIPE1), rear_cols), BRONZE)
    paint(m, panel(fine(box(A4, STRIPE1, 2 * A5 - A4, EAVES), 0.25), [REAR_WINDOW], (1.25, 1.6, 2.1, 2.55), rear_cols), WHITE)

    ring = [*around_body[::2], *rear_cols[::3][1:]]
    paint(m, skin.around_edge(np.linspace(EAVES, TOP, 5), ring), WHITE)
    lid = point(np.array(ring), np.full(len(ring), TOP))
    rows3 = [np.stack([lid[:, 0] * (1 - (1 - k) * 0.03), lid[:, 1] + 0.045 * (1 - k * k), lid[:, 2] * k], 1) for k in (1, 0.6, 0.0)]
    n = len(ring)
    v = np.concatenate(rows3)
    faces = [(k * n + i, k * n + (i + 1) % n, (k + 1) * n + (i + 1) % n, (k + 1) * n + i) for k in range(2) for i in range(n)]
    roof = Piece(v, faces, [[(0, 0)] * 4 for _ in faces])
    if np.cross(v[faces[5][1]] - v[faces[5][0]], v[faces[5][2]] - v[faces[5][0]])[1] < 0:
        roof.flip()
    paint(m, roof, WHITE, 60)


def _between(rows, heights) -> Piece:
    """Skin between level lines; each line has its own places, but the same number of them."""
    n = len(rows[0])
    v = np.array([(a, t) for row, t in zip(rows, heights, strict=True) for a in row])
    f = [t for k in range(len(rows) - 1) for i in range(n - 1)
         for t in ((k * n + i, k * n + i + 1, (k + 1) * n + i + 1), (k * n + i, (k + 1) * n + i + 1, (k + 1) * n + i))]
    return lay(v, f)


def _grid(heights, cols) -> Piece:
    return _between([cols] * len(heights), heights)


def _strips(cols, t0: float, t1: float) -> list[Piece]:
    """Level band around the body with a gap for the door."""
    made = []
    for x, before in ((DOOR[1], True), (DOOR[0], False)):
        edge = around(x, t0)
        inner = [a for a in cols if (a < edge - 0.02 if before else a > edge + 0.02)]
        rows = [[*inner, around(x, t)] if before else [around(x, t), *inner] for t in (t0, t1)]
        made.append(_between(rows, (t0, t1)))
    return made


def wheel_arches(m: Model) -> None:
    for side in (1, -1):
        for axle in (FRONT_AXLE, REAR_AXLE):
            section = ((ARCH - 0.002, -0.05), (ARCH - 0.004, 0.012), (ARCH + 0.012, 0.018), (ARCH + 0.04, 0.012), (ARCH + 0.046, 0.0))
            n, rows = 18, []
            for r, out in section:
                line = np.array(arch(axle, side, r, seg=n))
                rows.append(point(line[:, 0], line[:, 1]) + normal(line[:, 0], line[:, 1]) * out)
            at = np.arange(5 * (n + 1)).reshape(5, n + 1)
            lip = Piece(np.concatenate(rows), [(at[k, i], at[k, i + 1], at[k + 1, i + 1], at[k + 1, i]) for k in range(4) for i in range(n)], [[(0, 0)] * 4] * (4 * n))
            paint(m, lip if side < 0 else lip.flip(), BLACK, 60)
            turn = np.linspace(-0.15, math.pi + 0.15, 11)
            x, y = axle + 0.575 * np.cos(turn), WHEEL + 0.575 * np.sin(turn)
            outer = np.stack([x, y, np.full(11, side * 1.17)], 1)
            inner = np.stack([x, y, np.full(11, side * 0.62)], 1)
            well = Piece(np.concatenate([outer, inner]), [(i, i + 1, 12 + i, 11 + i) for i in range(10)] + [tuple(range(11, 22))], [[(0, 0)] * 4] * 10 + [[(0, 0)] * 11])
            v = well.v
            if np.cross(v[1] - v[0], v[12] - v[0]) @ (np.array([axle, WHEEL, 0]) - v[0] * [1, 1, 0]) < 0:
                well.flip()
            paint(m, well, SHADE)


def dark_band(m: Model) -> None:
    """Black glass around the panes, the panes themselves, and what the band covers at the door."""
    outline = band_outline()
    panes = {side: [side_box(x0 + 0.03, LOW + 0.05, x1 - 0.03, HIGH - 0.045, side, 0.06, 3, 0.8) for x0, x1 in PANES[side]] for side in (1, -1)}
    front = [a for a in FRONT_COLS]
    notch = [(around(DOOR[1], y), y) for y in (LOW, 1.6, 2.0, DOOR[2] - 0.05)] + [(around(DOOR[1] - 0.05, DOOR[2]), DOOR[2]), (around(DOOR[0] + 0.05, DOOR[2]), DOOR[2])] \
        + [(around(DOOR[0], y), y) for y in (DOOR[2] - 0.05, 2.0, 1.6, LOW)]
    out = np.array(outline)
    lower = np.abs(out[:, 1] - low_edge(out[:, 0])) < 1e-3
    first = around(DOOR[1], LOW)
    last = around(DOOR[0], LOW)
    cut = [i for i in range(len(out)) if lower[i] and first < out[i, 0] < last]
    start = max(i for i in range(len(out)) if lower[i] and out[i, 0] <= first)
    end = min(i for i in range(len(out)) if lower[i] and out[i, 0] >= last)
    assert end > start and all(start < i < end for i in cut)
    shape = [*map(tuple, out[:start + 1]), *notch, *map(tuple, out[end:])]
    holes = [*panes[1], *panes[-1], windscreen()]
    paint(m, panel(shape, holes, (1.45, 1.75, 2.05, 2.3), [*front, *SIDE_COLS], 0.001), GLOSS)
    for side in (1, -1):
        for pane in panes[side]:
            plain(m, panel(pane, [], (1.6, 2.0), SIDE_COLS, -0.002), "glass")
        # Dark joints between the panes.
        for (_, x1), (x2, _) in zip(PANES[side], PANES[side][1:], strict=False):
            paint(m, panel(side_box((x1 + x2) / 2 - 0.007, LOW + 0.012, (x1 + x2) / 2 + 0.007, HIGH - 0.01, side), out=0.003), RUBBER)
    # Sliding vents in the upper part of two windows on each side.
    for side in (1, -1):
        for x0, x1 in PANES[side][1:3]:
            paint(m, panel(side_box(x0 + 0.05, 2.105, x1 - 0.05, 2.125, side), out=0.003), BLACK)
            paint(m, panel(side_box((x0 + x1) / 2 - 0.01, 2.125, (x0 + x1) / 2 + 0.01, HIGH - 0.05, side), out=0.003), BLACK)
    plain(m, panel(windscreen(), [], (1.4, 1.6, 1.8, 2.0, 2.2, 2.4), front, -0.002), "clear")
    window = grow(REAR_WINDOW, -0.06)
    rear_cols = [*np.linspace(A5 - 0.8, A5 + 0.8, 7)]
    paint(m, panel(REAR_WINDOW, [window], (), (), 0.001), GLOSS)
    plain(m, panel(window, [], (1.6, 1.9, 2.2), rear_cols, -0.002), "glass")
    # The opening of the door has an edge.
    hole = side_box(DOOR[0], SKIRT - 0.02, DOOR[1], DOOR[2], 1, 0.0)
    paint(m, rim(hole, 0.0, -0.07, flip=True), BLACK)


def front_face(m: Model) -> None:
    for side in (1, -1):
        shape = lamp_outline(side)
        paint(m, rim(shape, 0.0, -0.07, flip=True), CHROME)
        paint(m, panel(shape, out=-0.07), BLACK)
        for a, r in ((0.70, 0.052), (0.90, 0.052)):
            c, n = point(np.array(side * a), np.array(0.835)), normal(np.array(side * a), np.array(0.835))
            aim = math.degrees(math.atan2(n[2], n[0])) * 0.35
            ring = lathe([(r + 0.012, 0), (r + 0.012, 0.03), (r, 0.034), (r - 0.004, 0.01)], 12).rz(-90).ry(-aim)
            eye = lathe([(r - 0.004, 0.0), (r - 0.012, 0.022), (r * 0.45, 0.036), (0, 0.04)], 12).rz(-90).ry(-aim)
            at = c - n * 0.07
            paint(m, ring.at(*at), CHROME, 50)
            paint(m, eye.at(*at), ("#e8edf0", 0.05, 0.6), 60)
        line = [(side * a, t) for a, t in ((0.54, 0.775), (0.66, 0.762), (0.8, 0.757), (0.95, 0.765), (1.08, 0.788), (1.17, 0.835))]
        plain(m, panel(ribbon(line, 0.014), out=-0.02), "lamp")
        amber = soft([(side * a, t) for a, t in ((1.06, 0.80), (1.18, 0.84), (1.135, 0.905), (1.05, 0.895))], 0.015, 2)
        paint(m, panel(amber, out=-0.03), ("#c8660f", 0.2, 0.0))
        plain(m, panel(shape, [], (0.83,), [side * a for a in (0.6, 0.72, 0.84, 0.96, 1.08)], -0.002), "clear")
    paint(m, rim(GRILLE, 0.0, -0.05, flip=True), BLACK)
    paint(m, panel(GRILLE, [], (), [*np.linspace(-0.5, 0.5, 5)], -0.05), GAP)
    for t in (0.445, 0.482, 0.52):
        cols = np.linspace(-0.6, 0.6, 9)
        paint(m, lay(np.array([(a, y) for y in (t, t + 0.014) for a in cols]), [q for i in range(8) for q in ((i, i + 1, 10 + i), (i, 10 + i, 9 + i))], -0.015), BLACK)
    plate(m, 0.0, 0.617)
    # Wipers rest at the lower edge of the windscreen.
    for a0, a1, tip in ((-0.55, -0.08, 0.35), (0.12, 0.60, 1.02)):
        foot = point(np.array(a0 if tip < 0.5 else a1 - 0.45), np.array(1.19)) + [0.02, 0, 0]
        mid = point(np.array(a0 + 0.25), np.array(1.27)) + [0.035, 0, 0]
        paint(m, tube([foot, mid], 0.008, 5), BLACK)
        blade = [point(np.array(a), np.array(1.262)) + normal(np.array(a), np.array(1.262)) * 0.012 for a in np.linspace(a0 - 0.02, a0 + 0.62, 5)]
        paint(m, tube(blade, 0.009, 4), RUBBER)
    # Sign for the destination behind the windscreen.
    screen = [(a, t) for t in (2.36, 2.545) for a in np.linspace(-0.72, 0.72, 9)]
    sign = lay(np.array(screen), [q for i in range(8) for q in ((i, i + 1, 10 + i), (i, 10 + i, 9 + i))], -0.045)
    # Seen from outside, a grows to the left.
    sign.uv = [[((0.72 - screen[i][0]) / 1.44, 0.5 + 0.5 * (screen[i][1] - 2.36) / 0.185) for i in f] for f in sign.f]
    m.add(sign, "print", wander=False)
    paint(m, panel(fine(box(-0.80, 2.33, 0.80, 2.575, 0.02), 0.2), [], (), (), -0.05), BLACK)


def plate(m: Model, a: float, y: float) -> None:
    """Number plate; the program draws what stands on it."""
    at, n = point(np.array(a), np.array(y)), normal(np.array(a), np.array(y))
    turn = 90 if n[0] > 0 else -90
    paint(m, board((0.53, 0.12, 0.012), 0.003).ry(turn).at(at[0] + 0.008 * np.sign(n[0]), y, 0), BLACK)
    face = Piece([(-0.255, -0.0525, 0), (0.255, -0.0525, 0), (0.255, 0.0525, 0), (-0.255, 0.0525, 0)], [(0, 1, 2, 3)], [[(0, 0), (0.5, 0), (0.5, 0.45), (0, 0.45)]])
    m.add(face.ry(turn).at(at[0] + 0.0155 * np.sign(n[0]), y, 0), "print", wander=False)


def rear_face(m: Model) -> None:
    for shape in REAR_LAMPS:
        mid = np.array(shape).mean(0)
        paint(m, rim(shape, 0.0, -0.03, flip=True), CHROME)
        for t0, t1, colour in ((0.60, 0.70, "#e9e9e6"), (0.70, 0.79, "#d0700f"), (0.79, 0.93, "#a30d0d")):
            paint(m, panel(box(mid[0] - 0.068, t0 + 0.006, mid[0] + 0.068, t1 - 0.004, 0.02, 2), out=-0.004), (colour, 0.12, 0.0))
    paint(m, rim(LOUVRE, 0.0, -0.03, flip=True), BLACK)
    paint(m, panel(LOUVRE, out=-0.03), GAP)
    for t in np.linspace(0.65, 0.86, 5):
        paint(m, panel(box(A5 - 0.53, t, A5 + 0.53, t + 0.022), out=-0.01), BLACK)
    plate(m, A5, 0.47)


def mirrors(m: Model) -> None:
    for side in (1, -1):
        arm = spline([(3.52, 2.60, side * 0.98), (3.72, 2.62, side * 1.12), (3.90, 2.52, side * 1.30), (3.93, 2.34, side * 1.36)], 8)
        paint(m, tube(arm, 0.017, 6), BLACK, 60)
        outline = round_rect(0.115, 0.24, 0.05, 3)
        body = loft([np.array([(x * k, y, z * k) for x, z in outline][::-1]) for y, k in ((-0.215, 0.62), (-0.19, 0.92), (0.14, 1.0), (0.19, 0.9), (0.215, 0.55))])
        body = body if _outward(body) else body.flip()
        paint(m, body.ry(side * -12).at(3.93, 2.13, side * 1.36), BLACK, 55)
        glass = slab(round_rect(0.36, 0.205, 0.03, 2), [(0, 0)], bottom=False).rz(90)
        paint(m, glass.ry(side * -12).at(3.93 - 0.0595, 2.13, side * 1.36), MIRROR)


def _outward(p: Piece) -> bool:
    mid = p.v.mean(0)
    total = 0.0
    for f in p.f:
        q = p.v[list(f)]
        total += float(np.cross(q[1] - q[0], q[2] - q[0]) @ (q.mean(0) - mid))
    return total > 0


def roof_things(m: Model) -> None:
    unit = slab(round_rect(1.95, 1.36, 0.16, 5), [(0.10, 0.0), (0.045, 0.02), (0.012, 0.06), (0.0, 0.17)], bottom=False)
    paint(m, unit.at(-0.75, 3.155, 0), WHITE, 60)
    for x in (-1.18, -0.32):
        paint(m, stack(circle(0.24, 16), [(0.12, 3.158), (1.0, 3.158)]).at(x, 0, 0), BLACK)
    hatch = slab(round_rect(0.62, 0.62, 0.08, 3), [(0.03, 0.0), (0.0, 0.03), (0.0, 0.06)], bottom=False)
    paint(m, hatch.at(1.55, 3.04, 0), WHITE, 60)


def small_things(m: Model) -> None:
    for side in (1, -1):
        for x in (-3.25, -0.62, 1.20):
            paint(m, panel(side_box(x - 0.055, 0.93, x + 0.055, 0.955, side, 0.01, 2), out=0.006), ("#d2700e", 0.2, 0.0))
    cap = side_box(-3.42, 0.60, -3.14, 0.86, 1, 0.03, 3)
    v, f = mesh2d(cap, [grow(cap, -0.008)])
    paint(m, lay(v, f, 0.001), GAP)
    paint(m, board((7.2, 0.22, 1.5), 0.0, skip="+y").at(0, 0.44, 0), SHADE)
    for axle in (FRONT_AXLE, REAR_AXLE):
        paint(m, tube([(axle, WHEEL, -0.9), (axle, WHEEL, 0.9)], 0.07, 6), SHADE)


# ---------------------------------------------------------------- inside

def cabin(m: Model) -> None:
    floor = 0.86
    paint(m, board((6.25, 0.04, 2.26), 0, skip="-y").at(-0.60, floor - 0.02, 0), FLOOR)
    paint(m, board((1.35, 0.04, 1.42), 0, skip="-y").at(3.10, floor - 0.02, -0.38), FLOOR)
    # Two steps behind the door.
    for y, z0 in ((0.40, 0.33), (0.63, 0.33)):
        z1 = 1.12 if y < 0.5 else 0.80
        paint(m, board((DOOR[1] - DOOR[0] + 0.1, 0.03, z1 - z0), 0).at((DOOR[0] + DOOR[1]) / 2, y, (z0 + z1) / 2), FLOOR)
        paint(m, board((DOOR[1] - DOOR[0] + 0.1, 0.02, 0.03), 0).at((DOOR[0] + DOOR[1]) / 2, y + 0.012, z1 - 0.015), RAIL)
    paint(m, Piece([(2.5, 0.3, 0.33), (3.4, 0.3, 0.33), (3.4, floor, 0.33), (2.5, floor, 0.33)], [(0, 1, 2, 3)], [[(0, 0)] * 4]), BLACK)
    for x, turn in ((2.52, 1), (3.40, -1)):
        q = Piece([(x, 0.3, 0.3), (x, 0.3, 1.14), (x, 1.24, 1.14), (x, 1.24, 0.3)], [(0, 1, 2, 3)], [[(0, 0)] * 4])
        paint(m, q if turn < 0 else q.flip(), BLACK)
    # Lining: walls below and above the windows, ceiling, rear wall.
    for side in (1, -1):
        xs = (-3.72, 2.5) if side > 0 else (-3.72, 3.3)
        for y0, y1 in ((floor, LOW), (HIGH, 2.78)):
            v = [(xs[0], y0, side * 1.13), (xs[1], y0, side * 1.13), (xs[1], y1, side * (1.13 if y1 < 2 else 0.95)), (xs[0], y1, side * (1.13 if y1 < 2 else 0.95))]
            q = Piece(v, [(0, 1, 2, 3)], [[(0, 0)] * 4])
            paint(m, q.flip() if side > 0 else q, LINING)
    paint(m, Piece([(-3.8, 2.78, -0.96), (3.3, 2.78, -0.96), (3.3, 2.78, 0.96), (-3.8, 2.78, 0.96)], [(0, 1, 2, 3)], [[(0, 0)] * 4]), ("#c9c7c0", 0.8, 0.0))
    for z in (-0.62, 0.62):
        plain(m, board((5.6, 0.012, 0.13), 0, skip="+y").at(-0.7, 2.768, z), "lamp", "#9a978c")
    paint(m, Piece([(-3.86, floor, -1.1), (-3.86, floor, 1.1), (-3.86, 1.36, 1.1), (-3.86, 1.36, -1.1)], [(0, 3, 2, 1)], [[(0, 0)] * 4]).flip(), LINING)
    # Seats, two and two.
    for row, x in enumerate(np.arange(-3.30, 1.70, 0.80)):
        for side in (1, -1):
            if side > 0 and x > 1.3:
                continue
            z = side * 0.68
            seat = board((0.42, 0.13, 0.86), 0, skip="-y").at(x + 0.21, floor + 0.40, z)
            rest = board((0.10, 0.72, 0.86), 0.035, skip="-y").rz(9).at(x - 0.06, floor + 0.80, z)
            paint(m, seat, SEAT, 60)
            paint(m, rest, SEAT, 60)
            paint(m, board((0.09, 0.32, 0.06), 0, skip="+y -y").at(x + 0.2, floor + 0.17, side * 0.36), BLACK)
            if row % 2 == 0:
                paint(m, tube([(x - 0.12, floor + 1.12, side * 0.27), (x - 0.13, 2.76, side * 0.27)], 0.015, 6, caps=False), RAIL)
    for z in (-0.27, 0.27):
        paint(m, tube([(-3.2, 2.62, z), (1.9, 2.62, z)], 0.015, 6, caps=False), RAIL)
    for x in (2.50, 3.38):
        paint(m, tube([(x, floor, 0.36), (x, 1.9, 0.36), (x, 2.7, 0.36)], 0.016, 6, caps=False), RAIL)
    # The driver's place.
    paint(m, board((0.34, 0.42, 2.06), 0.06, grain="z", skip="-y").at(3.42, 1.03, -0.02), BLACK, 60)
    paint(m, board((0.26, 0.10, 0.56), 0.03, grain="z").at(3.34, 1.27, -0.62), BLACK, 60)
    paint(m, board((0.46, 0.12, 0.46), 0.04).at(2.62, 1.26, -0.62), SEAT, 60)
    paint(m, board((0.11, 0.66, 0.46), 0.04).rz(10).at(2.36, 1.62, -0.62), SEAT, 60)
    paint(m, board((0.09, 0.18, 0.26), 0.03).rz(10).at(2.28, 2.02, -0.62), SEAT, 60)
    paint(m, board((0.3, 0.36, 0.3), 0, skip="+y -y").at(2.62, 1.03, -0.62), BLACK)
    ring = [(0.215 * math.cos(a), 0.0, 0.215 * math.sin(a)) for a in np.linspace(0, math.tau, 15)[:-1]]
    paint(m, tube(ring, 0.014, 5, closed=True).rz(28).at(3.12, 1.46, -0.62), BLACK, 60)
    paint(m, tube([(3.12, 1.46, -0.62), (3.26, 1.22, -0.62)], 0.025, 6), BLACK)
    paint(m, board((0.04, 0.02, 0.4), 0.0, grain="z").rz(28).at(3.12, 1.455, -0.62), BLACK)


def driver(m: Model) -> None:
    """Somebody has to drive: a simple figure. In the city it gives its seat to a real person as soon as that one is loaded."""
    z = -0.62
    body = [(0.15, 0.13, 1.33, 2.53), (0.165, 0.135, 1.45, 2.52), (0.185, 0.13, 1.62, 2.50), (0.205, 0.125, 1.78, 2.49), (0.19, 0.105, 1.87, 2.49), (0.075, 0.07, 1.925, 2.50)]
    rings = [np.array([(x + d * math.sin(a), y, z + w * math.cos(a)) for a in np.linspace(0, math.tau, 11)[:-1]]) for w, d, y, x in body]
    torso = loft(rings, (False, True))
    paint(m, torso if _outward(torso) else torso.flip(), SHIRT, 70)
    paint(m, tube([(2.50, 1.90, z), (2.525, 2.0, z)], 0.052, 8), SKIN, 70)
    head = lathe([(0.0, 0.0), (0.055, 0.012), (0.075, 0.05), (0.083, 0.11), (0.078, 0.165), (0.05, 0.205), (0.0, 0.215)], 10)
    paint(m, head.scale(1.12, 1.0, 0.95).at(2.55, 1.975, z), SKIN, 80)
    hair = lathe([(0.082, 0.10), (0.088, 0.135), (0.082, 0.175), (0.053, 0.215), (0.0, 0.226)], 10)
    paint(m, hair.scale(1.14, 1.0, 1.0).at(2.535, 1.978, z), HAIR, 80)
    for side in (1, -1):
        arm = [(2.50, 1.83, z + side * 0.20), (2.66, 1.55, z + side * 0.25), (2.93, 1.45, z + side * 0.22), (3.07, 1.49, z + side * 0.21)]
        paint(m, tube(rounded(arm, 0.06, 2), [0.058] * 4 + [0.044] * 3 + [0.036], 6), SHIRT, 70)
        paint(m, lathe([(0, -0.045), (0.036, -0.02), (0.036, 0.02), (0, 0.045)], 7).at(3.11, 1.495, z + side * 0.205), SKIN, 80)
        leg = [(2.55, 1.36, z + side * 0.09), (2.98, 1.37, z + side * 0.12), (3.10, 0.98, z + side * 0.12)]
        paint(m, tube(rounded(leg, 0.07, 2), 0.07, 6), VEST, 70)


# ---------------------------------------------------------------- parts that move

def door(m: Model) -> None:
    """Leaf of the front door, in place; make() moves it to its own origin."""
    x0, x1, top = DOOR[0] + 0.007, DOOR[1] - 0.007, DOOR[2] - 0.007
    low = side_box(x0, SKIRT + 0.012, x1, STRIPE0, 1)
    paint(m, panel(low, [], (0.45, 0.6, 0.8)), WHITE)
    paint(m, panel(side_box(x0, STRIPE0, x1, STRIPE1, 1)), BRONZE)
    paint(m, panel(side_box(x0, STRIPE1, x1, LOW, 1)), WHITE)
    frame = side_box(x0, LOW, x1, top, 1)
    pane = side_box(x0 + 0.07, LOW + 0.05, x1 - 0.07, top - 0.07, 1, 0.05)
    paint(m, panel(frame, [pane], (1.5, 1.9, 2.2), (), 0.001), GLOSS)
    plain(m, panel(pane, [], (1.6, 1.9, 2.2), (), -0.002), "glass")
    whole = side_box(x0, SKIRT + 0.012, x1, top, 1)
    paint(m, rim(whole, 0.0, -0.035), RUBBER)
    paint(m, back(panel(whole, [pane], (0.7, 1.1), (), -0.035)), BLACK)
    paint(m, rim(pane, -0.002, -0.035, flip=True), BLACK)
    grip = [point(np.array(around(x0 + 0.10, y)), np.array(y)) + [0, 0, -0.075] for y in (0.95, 1.45)]
    paint(m, tube([grip[0] + [0, 0, 0.04], grip[0], grip[1], grip[1] + [0, 0, 0.04]], 0.013, 6), RAIL)


def wheel(m: Model) -> None:
    """Tyre and steel rim around the z axis, the rim looks toward +z."""
    w = 0.118
    tyre = [(0.27, -w), (0.375, -w + 0.004), (0.404, -w + 0.035), (WHEEL, 0.0), (0.404, w - 0.035), (0.385, w - 0.01), (0.33, w + 0.006), (0.262, w), (0.238, w - 0.016)]
    paint(m, lathe(tyre, 28).rx(90), TYRE, 60)
    well = [(0.240, w - 0.022), (0.234, w - 0.010), (0.222, w - 0.018), (0.212, w - 0.055), (0.212, 0.02)]
    paint(m, lathe(well, 28).rx(90), STEEL, 40)
    # Disc with ten oval holes.
    holes = []
    for k in range(10):
        a = math.tau * k / 10
        c = np.array([0.168 * math.cos(a), 0.168 * math.sin(a)])
        u, v = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)])
        holes.append([tuple(c + u * 0.021 * math.cos(q) + v * 0.031 * math.sin(q)) for q in np.linspace(0, math.tau, 8)[:-1]])
    rings = np.array([(0.122 * math.cos(a), 0.122 * math.sin(a)) for a in np.linspace(0, math.tau, 21)[:-1]])
    v2, f = mesh2d(circle(0.213, 28), [circle(0.062, 12)[::-1], *holes], rings, 0.004)
    r = np.linalg.norm(v2, axis=1)
    depth = np.interp(r, [0.06, 0.10, 0.125, 0.15, 0.19, 0.213], [0.052, 0.052, 0.046, 0.030, 0.022, 0.03])
    disc = Piece(np.concatenate([v2, depth[:, None]], 1), f, [[(0, 0)] * 3 for _ in f])
    if np.cross(disc.v[f[0][1]] - disc.v[f[0][0]], disc.v[f[0][2]] - disc.v[f[0][0]])[2] < 0:
        disc.flip()
    paint(m, disc, STEEL, 50)
    paint(m, stack(circle(0.212, 14), [(1, 0.0)]).rx(90), GAP)
    paint(m, lathe([(0.066, 0.045), (0.066, 0.085), (0.056, 0.10), (0, 0.108)], 12).rx(90), STEEL, 40)
    for k in range(8):
        a = math.tau * (k + 0.5) / 8
        paint(m, lathe([(0.0125, 0.05), (0.0115, 0.074), (0, 0.078)], 6).rx(90).at(0.1 * math.cos(a), 0.1 * math.sin(a), 0), CHROME, 30)


# ---------------------------------------------------------------- the whole bus

PLACES = {"teker_on_sag": (FRONT_AXLE, WHEEL, TRACK), "teker_on_sol": (FRONT_AXLE, WHEEL, -TRACK),
          "teker_arka_sag": (REAR_AXLE, WHEEL, TRACK), "teker_arka_sol": (REAR_AXLE, WHEEL, -TRACK)}


def make() -> dict[str, Model]:
    body = Model("govde", (8.0, 2.4, 3.2))
    for part in (sheet_metal, wheel_arches, dark_band, front_face, rear_face, mirrors, roof_things, small_things, cabin):
        part(body)
    person = Model("sofor", (0.8, 1.2, 0.6))
    driver(person)
    leaf = Model("kapi", (0.8, 0.1, 2.1))
    door(leaf)
    for piece, *_ in leaf.parts:
        piece.at(*(-x for x in DOOR_AT))
    round_part = Model("teker", (0.82, 0.24, 0.82))
    wheel(round_part)
    return {"govde": body, "sofor": person, "kapi": leaf, "teker": round_part}


def nodes(path: str) -> None:
    """Puts door and wheels where they belong: the wheel four times, on the left with its rim to the left."""
    with open(path, "rb") as fh:
        data = fh.read()
    size = struct.unpack("<I", data[12:16])[0]
    doc, rest = json.loads(data[20:20 + size]), data[20 + size:]
    index = {n["name"]: i for i, n in enumerate(doc["nodes"]) if "children" in n}
    doc["nodes"][index["kapi"]]["translation"] = list(DOOR_AT)
    parts = doc["nodes"][index["teker"]]["children"]
    roots = [index["govde"], index["sofor"], index["kapi"]]
    for name, at in PLACES.items():
        children = []
        for c in parts:
            children.append(len(doc["nodes"]))
            doc["nodes"].append(dict(doc["nodes"][c]))
        doc["nodes"].append({"name": name, "translation": list(at), "children": children} | ({"rotation": [0, 1, 0, 0]} if at[2] < 0 else {}))
        roots.append(len(doc["nodes"]) - 1)
    keep = [i for i in range(len(doc["nodes"])) if i != index["teker"] and i not in parts]
    new = {old: i for i, old in enumerate(keep)}
    doc["nodes"] = [doc["nodes"][i] | ({"children": [new[c] for c in doc["nodes"][i]["children"]]} if "children" in doc["nodes"][i] else {}) for i in keep]
    doc["scenes"][0]["nodes"] = [new[r] for r in roots]
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + len(rest)) + struct.pack("<II", len(js), 0x4E4F534A) + js + rest)


def main(out: str) -> None:
    parts = make()
    meshes = {name: m.meshes(AO(m, reach=0.45 if name == "teker" else 0.7, rays=64, strength=0.85)) for name, m in parts.items()}
    write_glb(out, meshes)
    nodes(out)
    count = {name: sum(len(x["idx"]) for x in ms) for name, ms in meshes.items()}
    low, high = parts["govde"].bounds()
    print(count, "drawn:", count["govde"] + count["sofor"] + count["kapi"] + 4 * count["teker"], "box", np.round(low, 2), np.round(high, 2))


if __name__ == "__main__":
    main(sys.argv[1])
