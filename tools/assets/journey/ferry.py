"""The city ferry of the strait: 58 m long, white over a black hull, ochre funnel, wooden rails, open benches on deck.

It is only rendered for the pictures of the ride (vehicle.py), so nobody counts its triangles.
Metres, +x bow, +y up with the surface of the water at 0, +z starboard. make() returns pieces by finish.
"""

from __future__ import annotations

import math
import sys
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "furniture"))
from kit import Piece, board, join, lathe, loft, round_rect, sheet, slab, tube  # noqa: E402

Finish = tuple[str, float, float]            # colour, roughness, metalness
WHITE: Finish = ("#e8eae6", 0.38, 0.0)
CREAM: Finish = ("#d9d6c9", 0.5, 0.0)
HULL: Finish = ("#12161a", 0.3, 0.0)
BOOT: Finish = ("#6a2a20", 0.6, 0.0)
OCHRE: Finish = ("#c8892a", 0.4, 0.0)
BLACK: Finish = ("#15171a", 0.5, 0.0)
FRAME: Finish = ("#aeb3b1", 0.5, 0.0)
WOOD: Finish = ("#7d4520", 0.3, 0.0)         # varnished rails and doors
TEAK: Finish = ("#94683d", 0.6, 0.0)         # benches
DECK: Finish = ("#5d6a62", 0.85, 0.0)
ORANGE: Finish = ("#d8501b", 0.5, 0.0)
STEEL: Finish = ("#9ea3a5", 0.4, 0.6)
SKIN: Finish = ("#b98564", 0.6, 0.0)
PANES: tuple[Finish, ...] = (("#0d1417", 0.03, 0.0), ("#141c1f", 0.03, 0.0), ("#1b2322", 0.03, 0.0))
CLOTHES = ("#7b2f2b", "#2f4663", "#c9c2b2", "#3c3f42", "#4f6a4a", "#8a6f45", "#e0dcd2", "#5a3f5c")
HAIR = ("#1d1612", "#2c2018", "#6a6660", "#3a2a1c")
FLAG = (-28.3, 4.4)                          # foot of the staff with the flag: x, y

HALF, BEAM = 29.0, 5.9
UPPER, BRIDGE = 5.65, 8.25                   # heights of the promenade and of the roof over it


class Ship:
    def __init__(self) -> None:
        self.parts: dict[Finish, list[Piece]] = defaultdict(list)
        self.rng = np.random.default_rng(11)

    def add(self, finish: Finish, *pieces: Piece) -> None:
        self.parts[finish] += pieces

    def both(self, finish: Finish, piece: Piece) -> None:
        """The same on the other side."""
        self.add(finish, piece, piece.copy().mirror(2))


# ---------------------------------------------------------------- shape of the hull

def deck_width(x: float) -> float:
    if x > 8:
        return BEAM * max(0.0, 1 - ((x - 8) / 21) ** 2.5) ** 0.72
    if x < -19:
        return BEAM * max(0.0, 1 - ((-19 - x) / 10) ** 2.8) ** 0.5
    return BEAM


def water_width(x: float) -> float:
    if x > 2:
        return BEAM * 0.97 * max(0.0, 1 - ((x - 2) / 27) ** 1.9) ** 1.12
    if x < -15:
        return BEAM * 0.97 * max(0.0, 1 - ((-15 - x) / 14) ** 2.2) ** 0.62
    return BEAM * 0.97


def deck_height(x: float) -> float:
    return 2.75 + 1.75 * max(0.0, (x - 2) / 27) ** 2 + 0.55 * max(0.0, (-10 - x) / 19) ** 2


def hull(x: float, y: float) -> tuple[float, float, float]:
    """Point of the starboard side: x counts along the deck, further down the ends draw back."""
    h = (y + 1) / (deck_height(x) + 1)
    back = (0.075 if x > 0 else 0.05) * (1 - min(1.0, h)) ** 1.2 * abs(x / HALF) ** 3
    wide = water_width(x) + (deck_width(x) - water_width(x)) * h ** 1.5 if h < 1 else deck_width(x) + 0.12 * (h - 1)
    return x * (1 - back), y, wide


STATIONS = [float(HALF * math.sin(a)) for a in np.linspace(-math.pi / 2, math.pi / 2, 121)]


def plating(low: Callable[[float], float], high: Callable[[float], float], x0: float = -HALF, x1: float = HALF, rows: int = 8,
            thickness: float = 0.0) -> Piece:
    """Part of the starboard side between two heights."""
    xs = [x0, *(x for x in STATIONS if x0 < x < x1), x1]
    return sheet(np.array([[hull(x, low(x) + (high(x) - low(x)) * k / rows) for x in xs] for k in range(rows + 1)]), thickness)


def around(width: Callable[[float], float], x0: float, x1: float, inset: float = 0.0, step: float = 0.5) -> list[tuple[float, float]]:
    """Closed outline of a deck between two places along the ship."""
    xs = np.linspace(x0, x1, max(2, round((x1 - x0) / step)))
    side = [(float(x), max(0.02, width(float(x)) - inset)) for x in xs]
    return [*side, *((x, -z) for x, z in reversed(side))]


def plate(outline: Sequence[tuple[float, float]], top: float, thick: float) -> Piece:
    return slab(outline, [(0, 0), (0, thick)]).at(0, top, 0)


# ---------------------------------------------------------------- windows, rails, benches, people

def window(ship: Ship, x: float, y: float, z: float, w: float, h: float, turn: float = 0.0, r: float = 0.16, both: bool = True) -> None:
    """Pane in a frame on a wall that looks to starboard, turned by some degrees towards the bow."""
    pane = PANES[int(ship.rng.integers(len(PANES)))]
    for finish, grow, out in ((FRAME, 0.07, 0.012), (pane, 0.0, 0.03)):
        p = slab(round_rect(w + 2 * grow, h + 2 * grow, r + grow, 5), [(0, 0), (0, 0.05)]).rx(90).at(0, 0, out).ry(turn).at(x, y, z)
        ship.add(finish, p)
        if both:
            ship.add(finish, p.copy().mirror(2))


def rail(ship: Ship, path: Sequence[Sequence[float]], height: float = 1.02, posts: float = 1.6, both: bool = True) -> None:
    """White bars under a wooden handrail along points on a deck."""
    p = np.array(path, dtype=float)
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    where = np.linspace(0, run[-1], max(2, round(run[-1] / posts) + 1))
    feet = np.stack([np.interp(where, run, p[:, k]) for k in range(3)], 1)
    up = np.array([0, 1.0, 0])
    white = [tube([f, f + up * height], 0.026, 6) for f in feet]
    white += [tube(p + up * height * k, 0.015, 5) for k in (0.28, 0.52, 0.76)]
    wood = tube(p + up * height, 1.0, section=[(-0.055, -0.03), (0.055, -0.03), (0.055, 0.03), (-0.055, 0.03)])
    for finish, pieces in ((WHITE, white), (WOOD, [wood])):
        for piece in pieces:
            (ship.both if both else ship.add)(finish, piece)


def bench(ship: Ship, x0: float, x1: float, y: float, z: float, side: int = 1) -> None:
    """Wooden bench along a wall, looking outwards."""
    mid, wide = (x0 + x1) / 2, x1 - x0
    slats = [board((wide, 0.035, 0.09), 0.0).at(mid, y + 0.43, z + side * (0.08 + 0.115 * k)) for k in range(4)]
    slats += [board((wide, 0.09, 0.03), 0.0).at(mid, y + 0.58 + 0.13 * k, z + side * 0.03) for k in range(3)]
    ship.add(TEAK, *slats)
    ship.add(BLACK, *(board((0.05, 0.43, 0.4), 0.0).at(x, y + 0.215, z + side * 0.24) for x in np.arange(x0 + 0.2, x1, 1.6)))


def person(ship: Ship, x: float, y: float, z: float, turn: float, sitting: bool) -> None:
    """A passenger, some dozen pixels high. turn 0 looks to starboard."""
    rng = ship.rng
    coat: Finish = (str(rng.choice(CLOTHES)), 0.85, 0.0)
    legs: Finish = (str(rng.choice(CLOTHES[1:4:2])), 0.85, 0.0)
    k = float(rng.uniform(0.94, 1.05))
    hip = 0.46 if sitting else 0.88 * k
    body = [(0.15, 0.11, hip - 0.05), (0.165, 0.12, hip + 0.12), (0.2, 0.12, hip + 0.38), (0.19, 0.1, hip + 0.5), (0.07, 0.07, hip + 0.58)]
    rings = [np.array([(w * math.sin(a), h, d * math.cos(a)) for a in np.linspace(0, math.tau, 13)[:-1]]) for w, d, h in body]
    torso = loft(rings)
    head = lathe([(0, 0), (0.07, 0.02), (0.088, 0.1), (0.08, 0.18), (0.045, 0.225), (0, 0.235)], 10)
    parts: list[tuple[Finish, Piece]] = [
        (coat, torso), (SKIN, head.copy().at(0, hip + 0.59, 0.01)),
        ((str(rng.choice(HAIR)), 0.8, 0.0), head.scale(1.08, 0.75, 1.1).at(0, hip + 0.68, -0.015))]
    for s in (-1, 1):
        parts.append((coat, tube([(s * 0.21, hip + 0.46, 0), (s * 0.25, hip + 0.2, 0.05), (s * 0.13, hip + 0.1, 0.24)], [0.055, 0.05, 0.04], 6)))
        path = [(s * 0.09, hip, 0), (s * 0.1, hip - 0.01, 0.42), (s * 0.1, 0.05, 0.46)] if sitting else [(s * 0.09, hip, 0), (s * 0.1, 0.45, 0.01), (s * 0.1, 0.04, 0)]
        parts.append((legs, tube(path, [0.085, 0.07, 0.05], 6)))
    for finish, piece in parts:
        ship.add(finish, piece.ry(turn).at(x, y, z))


# ---------------------------------------------------------------- the parts of the ship

def shell(ship: Ship) -> None:
    ship.both(BOOT, plating(lambda x: -1.0, lambda x: 0.28))
    ship.both(HULL, plating(lambda x: 0.28, lambda x: deck_height(x) - 0.62))
    ship.both(WHITE, plating(lambda x: deck_height(x) - 0.62, lambda x: deck_height(x) - 0.54, rows=1))
    ship.both(HULL, plating(lambda x: deck_height(x) - 0.54, deck_height, rows=2))
    fender = [hull(x, deck_height(x) - 0.06) for x in STATIONS]
    ship.both(WOOD, tube(np.array(fender) + [0, 0, 0.03], 0.11, 8))
    # Open foredeck and stern behind a white bulwark with a wooden cap.
    for x0, x1 in ((16.6, HALF), (-HALF, -23.6)):
        ship.both(WHITE, plating(deck_height, lambda x: deck_height(x) + 1.05, x0, x1, 4, 0.07))
        cap = [hull(x, deck_height(x) + 1.07) for x in [x0, *(x for x in STATIONS if x0 < x < x1), x1]]
        ship.both(WOOD, tube(np.array(cap), 1.0, section=[(-0.075, -0.035), (0.075, -0.035), (0.075, 0.035), (-0.075, 0.035)]))
        ship.add(DECK, *(sheet(np.array([[(x, deck_height(x), -s * (deck_width(x) - 0.05)) for x in xs] for s in (-1, 1)])[::-1])
                         for xs in (np.linspace(x0 + 0.3, x1 - 0.3, 24),)))
    # Anchor in its pocket.
    p = hull(23.6, 2.6)
    ship.both(BLACK, board((0.75, 0.8, 0.1), 0.05).ry(38).at(p[0], p[1], p[2]))
    # Gangway doors, marked by their joints.
    for x in (11.2, -14.6):
        for dx, dy, w, h in ((-1.15, 0, 0.05, 2.3), (1.15, 0, 0.05, 2.3), (0, 1.15, 2.3, 0.05)):
            _, y, z = hull(x, deck_height(x) + 1.15 + dy)
            ship.both(FRAME, board((w, h, 0.05), 0.0).at(x + dx, y, z + 0.005))


def saloon(ship: Ship) -> None:
    """Main deck: white sides with a row of windows from bow to stern."""
    x0, x1 = -23.6, 16.6
    high = UPPER - 0.1
    ship.both(WHITE, plating(deck_height, lambda x: high, x0, x1, 3))
    front = [(x1, -deck_width(x1)), *((x1 + 0.9 * math.cos(a), deck_width(x1) * math.sin(a)) for a in np.linspace(-1.35, 1.35, 13)), (x1, deck_width(x1))]
    # Both end walls stand on the deck: further down the hull is narrower than they are.
    ship.add(WHITE, slab([*front, (x1 - 1, deck_width(x1)), (x1 - 1, -deck_width(x1))], [(0, 0), (0, high - deck_height(x1))]).at(0, high, 0))
    ship.add(WHITE, board((0.1, high - deck_height(x0), 2 * deck_width(x0) - 0.1), 0).at(x0, (high + deck_height(x0)) / 2, 0))
    for a in (-52, -31, -10.5, 10.5, 31, 52):
        r = math.radians(a)
        window(ship, x1 + 0.9 * math.cos(r) + 0.01, 4.72, deck_width(x1) * math.sin(r), 0.85, 0.85, 90 - a * 0.42, both=False)
    x = x0 + 1.4
    while x < x1 - 1.0:
        if min(abs(x - 11.2), abs(x + 14.6)) > 1.7:
            slope = (deck_width(x + 0.2) - deck_width(x - 0.2)) / 0.4
            _, y, z = hull(x, 4.42 + 0.35 * (deck_height(x) - 2.75))
            window(ship, x, y, z, 1.22, 0.92, -math.degrees(math.atan(slope)))
        x += 1.72


def promenade(ship: Ship) -> None:
    """Upper deck: a house in the middle, benches along its walls and an open rail outside."""
    outline = around(deck_width, -25.2, 18.0, -0.06)
    ship.add(WHITE, plate(outline, UPPER, 0.2))
    ship.add(DECK, plate(around(deck_width, -25.1, 17.9, 0.05), UPPER + 0.012, 0.05))
    n = len(outline) // 2
    edge = [(x, UPPER, z - 0.12) for x, z in outline[:n]]
    rail(ship, edge)
    for end in (outline[0], outline[n - 1]):
        rail(ship, [(end[0], UPPER, -end[1] + 0.1), (end[0], UPPER, end[1] - 0.1)], both=False)
    x0, x1, wide, high = -17.0, 10.6, 3.95, BRIDGE - 0.12
    nose = [(x1 + 1.5 * math.cos(a), wide * math.sin(a)) for a in np.linspace(-math.pi / 2, math.pi / 2, 25)]
    ship.add(WHITE, slab([(x0, -wide), *nose, (x0, wide)], [(0, 0), (0, high - UPPER)]).at(0, high, 0))
    for x in np.arange(x0 + 1.3, x1 - 0.2, 1.62):
        if min(abs(x - 4.6), abs(x + 9.4)) < 0.9:
            continue
        window(ship, float(x), UPPER + 1.55, wide, 1.16, 0.92)
    for x in (4.6, -9.4):
        ship.both(WOOD, board((0.95, 2.0, 0.06), 0.02).at(x, UPPER + 1.05, wide + 0.01))
        window(ship, x, UPPER + 1.6, wide + 0.035, 0.5, 0.62, r=0.05)
    for a in (-66, -44, -22, 0, 22, 44, 66):
        r = math.radians(a)
        nx, nz = math.cos(r) / 1.5, math.sin(r) / wide
        window(ship, x1 + 1.5 * math.cos(r), UPPER + 1.55, wide * math.sin(r), 0.95 if abs(a) < 50 else 0.8, 0.92, math.degrees(math.atan2(nx, nz)), both=False)
    for a, b in ((-16.4, -10.3), (-8.5, -2.6), (-2.2, 3.7), (5.5, 9.8)):
        for side in (1, -1):
            bench(ship, a, b, UPPER, side * (wide + 0.02), side)
    # People enjoy the view; most of them sit.
    for x in (-15.6, -14.9, -12.7, -11.9, -7.6, -6.9, -6.1, -3.6, -1.4, -0.7, 1.4, 2.9, 6.3, 7.1, 8.8):
        person(ship, x, UPPER, wide + 0.18, float(ship.rng.uniform(-25, 25)), True)
    for x, turn in ((-19.2, 10), (-18.5, -40), (0.4, 0), (12.9, 25), (13.6, 60), (15.4, 70)):
        person(ship, x, UPPER, deck_width(x) - 0.55, turn, False)
    for x in (-21.5, -19.6):
        ship.add(TEAK, board((0.42, 0.05, 5.6), 0.0).at(x, UPPER + 0.45, 0), board((0.05, 0.42, 5.6), 0.0).at(x + 0.2, UPPER + 0.7, 0))
    # Life rings on the rail.
    for x in (-22.4, -13.0, -4.6, 3.3, 11.8):
        z = deck_width(x) + 0.02
        ring = [(0.3 * math.cos(a), 0.3 * math.sin(a), 0) for a in np.linspace(0, math.tau, 25)[:-1]]
        slope = -math.degrees(math.atan((deck_width(x + 0.2) - deck_width(x - 0.2)) / 0.4))
        ship.both(ORANGE, tube(ring, 0.07, 8, closed=True).ry(slope).at(x, UPPER + 0.6, z))


def bridge(ship: Ship) -> None:
    """Roof over the promenade with columns, wheelhouse, boats, mast and funnel."""
    x0, x1 = -18.6, 12.4
    outline = around(lambda x: min(deck_width(x), 5.75) - 0.05, x0, x1)
    nose = [(x1 + 1.2 * math.cos(a), (min(deck_width(x1), 5.75) - 0.05) * math.sin(a)) for a in np.linspace(math.pi / 2, -math.pi / 2, 15)]
    n = len(outline) // 2
    ship.add(WHITE, plate([*outline[:n], *nose, *outline[n:]], BRIDGE, 0.17))
    ship.add(CREAM, plate(around(lambda x: min(deck_width(x), 5.75) - 0.35, x0 + 0.3, x1), BRIDGE + 0.01, 0.05))
    for x in np.arange(x0 + 0.3, x1, 3.4):
        ship.both(WHITE, tube([(x, UPPER, min(deck_width(x), 5.75) - 0.2), (x, BRIDGE - 0.1, min(deck_width(x), 5.75) - 0.2)], 0.045, 8))
    rail(ship, [(x, BRIDGE, z - 0.12) for x, z in outline[:n]], 0.95, 1.8)
    rail(ship, [(x0, BRIDGE, -5.6), (x0, BRIDGE, 5.6)], 0.95, 1.8, both=False)

    # Wheelhouse: a round front all of glass, wings to both sides.
    a0, a1, w, top = 5.4, 9.2, 3.0, BRIDGE + 2.45
    front = [(a1 + 1.7 * math.cos(a), w * math.sin(a)) for a in np.linspace(-math.pi / 2, math.pi / 2, 25)]
    ship.add(WHITE, slab([(a0, -w), *front, (a0, w)], [(0, 0), (0, top - BRIDGE)]).at(0, top, 0))
    eaves = [(a0 - 0.3, -w - 0.3), *((a1 + 0.1 + 2.0 * math.cos(a), (w + 0.35) * math.sin(a)) for a in np.linspace(-math.pi / 2, math.pi / 2, 25)), (a0 - 0.3, w + 0.3)]
    ship.add(WHITE, plate(eaves, top + 0.1, 0.13))
    for a in np.linspace(-78, 78, 9):
        r = math.radians(float(a))
        window(ship, a1 + 1.7 * math.cos(r), BRIDGE + 1.6, w * math.sin(r), 0.7 if abs(a) < 60 else 0.62, 0.95, math.degrees(math.atan2(math.cos(r) / 1.7, math.sin(r) / w)), r=0.06, both=False)
    for x in (8.6, 7.6):
        window(ship, x, BRIDGE + 1.6, w, 0.72, 0.95, r=0.06)
    ship.both(WOOD, board((0.85, 1.95, 0.05), 0.02).at(6.35, BRIDGE + 1.0, w + 0.01))
    window(ship, 6.35, BRIDGE + 1.6, w + 0.03, 0.46, 0.6, r=0.05)
    ship.both(WHITE, board((2.6, 0.95, 0.05), 0.0).at(8.0, BRIDGE + 0.5, 5.62))
    ship.both(WOOD, board((2.7, 0.06, 0.13), 0.0).at(8.0, BRIDGE + 1.0, 5.62))

    # Mast behind the wheelhouse with yard, radar and lamps; a small one near the stern.
    ship.add(OCHRE, tube([(4.6, BRIDGE, 0), (4.2, BRIDGE + 9.4, 0)], [0.17, 0.07], 10), tube([(4.4, BRIDGE + 5.6, -1.7), (4.4, BRIDGE + 5.6, 1.7)], 0.05, 6))
    ship.add(WHITE, board((1.0, 0.07, 1.0), 0.02).at(4.9, BRIDGE + 4.2, 0), board((0.16, 0.2, 2.1), 0.04).ry(24).at(4.95, BRIDGE + 4.5, 0),
             *(tube([(4.4, BRIDGE + 5.6, z), (9.2 if z > 0 else 9.0, top + 0.1, z * 1.4)], 0.012, 4) for z in (-1.6, 1.6)),
             tube([(4.25, BRIDGE + 9.0, 0), (-14.6, BRIDGE + 5.8, 0)], 0.012, 4), tube([(4.25, BRIDGE + 9.0, 0), (28.35, deck_height(28.2) + 1.6, 0)], 0.012, 4))
    ship.add(BLACK, *(lathe([(0, 0), (0.09, 0), (0.09, 0.2), (0, 0.24)], 8).at(4.72, BRIDGE + h, 0) for h in (6.6, 7.7)))
    ship.add(OCHRE, tube([(-14.6, BRIDGE, 0), (-14.8, BRIDGE + 6.0, 0)], [0.12, 0.06], 8))

    # Funnel: ochre with a black top, leaning back a little.
    def ring(y: float, k: float = 1.0) -> np.ndarray:
        lean = -0.13 * (y - BRIDGE)
        return np.array([(-4.2 + lean + 1.95 * k * math.sin(a), y + 0.06 * math.sin(a) * (y - BRIDGE), 1.18 * k * math.cos(a)) for a in np.linspace(0, math.tau, 41)[:-1]])
    ship.add(WHITE, slab(round_rect(6.4, 3.6, 0.5), [(0, 0), (0, 0.95)]).at(-4.0, BRIDGE + 0.95, 0))
    tops = (BRIDGE + 0.9, BRIDGE + 4.6, BRIDGE + 5.9)
    ship.add(OCHRE, loft([ring(tops[0]), ring(tops[1])], False).flip())
    ship.add(BLACK, loft([ring(tops[1], 1.0), ring(tops[2], 1.0)], False).flip(), loft([ring(tops[2], 1.0), ring(tops[2] + 0.02, 0.9), ring(tops[2] - 0.7, 0.86)], (False, True)).flip())
    ship.add(BLACK, loft([ring(tops[1] - 0.1, 1.02), ring(tops[1] + 0.02, 1.02)], True).flip())
    ship.add(STEEL, *(tube([(-5.2 + dx, tops[2] - 0.8, dz), (-5.35 + dx, tops[2] + 0.5, dz)], 0.13, 8) for dx, dz in ((0, 0.35), (0.7, -0.2), (-0.5, -0.35))))

    # Cowl ventilators.
    for x, z in ((0.9, 2.3), (-9.0, 2.0)):
        pipe = tube([(x, BRIDGE, z), (x, BRIDGE + 1.15, z), (x + 0.12, BRIDGE + 1.5, z), (x + 0.5, BRIDGE + 1.68, z)], [0.2, 0.2, 0.27, 0.42], 14, caps=False)
        ship.both(WHITE, pipe)
        ship.both(BOOT, lathe([(0, 0), (0.40, 0.0)], 14).rz(-78).at(x + 0.45, BRIDGE + 1.66, z))

    # Boats on their davits, rafts in white barrels.
    for x in (-8.6, -14.6):
        boat(ship, x, BRIDGE + 0.62, 4.6)
    for x in (2.4, 3.9):
        ship.both(WHITE, lathe([(0, -0.62), (0.3, -0.6), (0.33, -0.5), (0.33, 0.5), (0.3, 0.6), (0, 0.62)], 14).rz(90).at(x, BRIDGE + 0.55, 4.85))


def boat(ship: Ship, x: float, y: float, z: float) -> None:
    xs = np.linspace(-1, 1, 21)
    rings = [np.array([(x + 2.5 * t, y + 1.0 - 0.95 * math.sin(a) * (1 - abs(t) ** 4) ** 0.6 + 0.16 * t * t, z + 0.86 * math.cos(a) * (1 - abs(t) ** 2.6) ** 0.7 + 1e-4 * math.cos(a))
                       for a in np.linspace(0, math.pi, 13)]) for t in xs]
    ship.both(WHITE, sheet(np.array(rings), 0.04))
    cover = [np.array([(x + 2.46 * t, y + 1.0 + 0.36 * math.sin(a) * (1 - abs(t) ** 3) ** 0.7 + 0.16 * t * t, z + 0.87 * math.cos(a) * (1 - abs(t) ** 2.6) ** 0.7 + 1e-4 * math.cos(a))
                       for a in np.linspace(math.pi, 0, 9)]) for t in xs]
    ship.both(ORANGE, sheet(np.array(cover)))
    for dx in (-1.7, 1.7):
        ship.both(WHITE, tube([(x + dx, BRIDGE, z - 1.05), (x + dx, y + 1.6, z - 1.0), (x + dx, y + 2.05, z - 0.55), (x + dx, y + 2.0, z + 0.1)], 0.075, 8),)
        ship.both(BLACK, tube([(x + dx, y + 2.0, z + 0.05), (x + dx, y + 1.2, z)], 0.02, 5))


def ends(ship: Ship) -> None:
    """Gear on the foredeck, staffs at bow and stern."""
    y = deck_height(21)
    ship.add(BLACK, board((1.3, 0.8, 1.6), 0.1).at(20.6, y + 0.4, 0), *(lathe([(0.16, 0), (0.14, 0.5), (0.2, 0.55), (0, 0.6)], 10).at(x, deck_height(x), s * (deck_width(x) - 0.8)) for x in (18.6, 23.4, -25.4) for s in (1, -1)))
    ship.add(STEEL, lathe([(0.34, -0.55), (0.3, -0.5), (0.3, 0.5), (0.34, 0.55)], 12).rx(90).at(21.7, y + 0.5, 0))
    ship.add(WHITE, tube([(28.2, deck_height(28.2), 0), (28.45, deck_height(28.2) + 2.6, 0)], [0.05, 0.03], 6))
    x, y = FLAG
    ship.add(WHITE, tube([(x + 0.25, y - 1.2, 0), (x - 0.55, y + 2.9, 0)], [0.055, 0.035], 6))
    for px in (20.0, 19.2, -24.7):
        person(ship, px, deck_height(px), deck_width(px) - 0.6, 20, False)


def make() -> dict[Finish, list[Piece]]:
    ship = Ship()
    for part in (shell, saloon, promenade, bridge, ends):
        part(ship)
    return dict(ship.parts)


def bounds(parts: Iterable[Iterable[Piece]]) -> tuple[np.ndarray, np.ndarray]:
    v = join([p for pieces in parts for p in pieces]).v
    return v.min(0), v.max(0)
