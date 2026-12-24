"""Cabinets, the wardrobe and the bookshelves with what stands in them."""

from __future__ import annotations

import math
import random
from collections.abc import Callable, Sequence
from functools import partial
from typing import TypeAlias

from joinery import BRASS, PLAIN, STEEL, add_all, bar_handle, drawer, framed, knob, plate
from kit import Model, Piece, board, far, lathe, round_rect, slab
from library import PAGES, SIZE, SPINES, Spine
from registry import model

Thing: TypeAlias = Callable[[Model, float, float, float, float], float]

WOOD = "p:wood"          # real wood for the two wood finishes, lacquer or steel for the colours
BOOKS = "t:kitaplar.webp;r=0.62"
DARK = "#191817"
GLAZES = ("#2d5b78", "#8d4f37", "#5f7f6d", "#c9a45c")  # vases
MITRED = partial(round_rect, r=0, seg=0)  # outline with sharp corners: mouldings step in further than any rounding


# ---------------------------------------------------------------- books

def page_cut(wide: float) -> list[tuple[float, float]]:
    """Corners in the picture for the cut edges of pages that lie `wide` metres thick."""
    x, y, w, h = PAGES
    right = x + w * min(1, wide / 0.04)
    return [(x / SIZE, 1 - (y + h * 0.6) / SIZE), (right / SIZE, 1 - (y + h * 0.6) / SIZE),
            (right / SIZE, 1 - y / SIZE), (x / SIZE, 1 - y / SIZE)]


def book(s: Spine, deep: float, left: bool = True, right: bool = True, top: bool = True) -> Piece:
    """Standing book: lower left front corner in the origin, its back toward +z. left, right, top: sides in sight."""
    w, h, d = s.w / 1000, s.h / 1000, -deep
    c = 0.0 if far() or s.kind == "file" else min(0.24 * w, 0.006)

    def on(a: float, b: float) -> tuple[float, float]:
        return (s.x + a * s.w) / SIZE, 1 - (s.y + (1 - b) * s.h) / SIZE

    plain = [on(0.2, 0.03), on(0.3, 0.03), on(0.3, 0.045), on(0.2, 0.045)]
    ring = [(0.0, -c * 0.7), (c, 0.0), (w - c, 0.0), (w, -c * 0.7)] if c else [(0.0, 0.0), (w, 0.0)]
    v = [(a, y0, b) for y0 in (0.0, h) for a, b in ring]
    n = len(ring)
    f, uv = [], []
    for i in range(n - 1):
        f.append((i, i + 1, n + i + 1, n + i))
        a0, a1 = ring[i][0] / w, ring[i + 1][0] / w
        uv.append([on(a0, 0), on(a1, 0), on(a1, 1), on(a0, 1)])
    if left:
        v += [(0, 0, d), (0, h, d)]
        f.append((len(v) - 2, 0, n, len(v) - 1))
        uv.append(plain)
    if right:
        v += [(w, 0, d), (w, h, d)]
        f.append((n - 1, len(v) - 2, len(v) - 1, 2 * n - 1))
        uv.append(plain)
    if not top:
        return Piece(v, f, uv)
    t = 0.0 if s.kind == "paper" or far() else 0.0025
    low, k = h, len(v)
    if t:
        # The cover stands out over the pages.
        low = h - (0.014 if s.kind == "file" else 0.0035)
        v += [(0, h, d), (w, h, d), (w - t, h, d), (w - t, h, -0.006), (t, h, -0.006), (t, h, d)]
        f.append((k, *range(n, 2 * n), k + 1, k + 2, k + 3, k + 4, k + 5))
        uv.append([plain[i % 4] for i in range(n + 6)])
        k = len(v)
    v += [(t, low, -0.006 if t else ring[0][1]), (w - t, low, -0.006 if t else ring[0][1]), (w - t, low, d),
          (t, low, d)]
    f.append((k, k + 1, k + 2, k + 3))
    uv.append(page_cut(w))
    if t:  # the inner sides of the cover above the pages
        f += [(k, k + 3, k - 1, k - 2), (k + 2, k + 1, k - 3, k - 4)]
        uv += [plain, plain]
    return Piece(v, f, uv)


class Shelves:
    """Fills shelf boards from left to right, like people do: sets together, tall beside tall, a gap here and there."""

    def __init__(self, m: Model, seed: int):
        self.m, self.rng = m, random.Random(seed)
        self.unused: dict[int, list[Spine]] = {}
        self.sets_seen: list[str] = []
        things: list[Thing] = [box, bowl, partial(vase, GLAZES[seed % len(GLAZES)])]
        self.things = things[seed % 3:] + things[:seed % 3]

    def take(self, kind: str, room: float) -> Spine | None:
        """Next book of a kind that fits under the board above; every book is used once before any comes again."""
        rows = {"file": (0,), "tall": (1,), "book": (2, 2, 3), "small": (3,)}[kind]
        row = self.rng.choice(rows)
        pool = self.unused.setdefault(row, [])
        if not pool:
            pool += [s for s in SPINES if s.row == row and not (row == 1 and s.kind == "set")]
            self.rng.shuffle(pool)
        return pool.pop() if pool and pool[-1].h / 1000 < room - 0.012 else None

    def tone(self) -> str:
        """No two books have faded alike."""
        return self.rng.choice(["#ffffff", "#f3efe8", "#e2ddd6", "#d3cec8", "#fbf6ea"])

    def put(self, s: Spine, x: float, y: float, front: float, deep: float, tone: str, lean: float = 0.0,
            left: bool = True, right: bool = True, top: bool = True) -> None:
        d = min(deep, {0: 0.285, 1: 0.215, 2: 0.16, 3: 0.125}[s.row])
        self.m.add(book(s, d, left, right, top).rz(lean).at(x, y, front), BOOKS, tone, crease=35)

    def row(self, items: list[Spine], x: float, end: float, y: float, front: float, deep: float,
            even: bool = False) -> float:
        """Books side by side; returns where the next thing may stand."""
        rng, start = self.rng, x
        here: list[Spine] = []
        for s in items:
            if x + sum(b.w for b in here) / 1000 + s.w / 1000 > end:
                break
            here.append(s)
        places = [(0.012 if even else rng.uniform(0.004, 0.026), self.tone()) for _ in here]
        step = 0.002
        if far():  # a row of books is a row of backs with one common top
            places, step = [(0.014, tone) for _, tone in places], 0.045

        def shows(i: int, other: int) -> bool:
            """The side toward a neighbour is in sight where that one is lower or stands further back."""
            return (not 0 <= other < len(here) or here[i].h / 1000 > here[other].h / 1000 + step
                    or places[i][0] < places[other][0] - 0.001)

        for i, (s, (z, tone)) in enumerate(zip(here, places, strict=True)):
            self.put(s, x, y, front - z, deep - z, tone, 0.0, shows(i, i - 1), shows(i, i + 1), not far())
            x += s.w / 1000
        if here and far():
            level = y + sum(b.h * b.w for b in here) / sum(b.w for b in here) / 1000 - 0.004
            top = Piece([(start, level, front - 0.024), (x, level, front - 0.024), (x, level, front - deep),
                         (start, level, front - deep)], [(0, 1, 2, 3)], [page_cut(1)])
            self.m.add(top, BOOKS, "#efe9dc")
        return x

    def pile(self, x: float, y: float, front: float, room: float) -> float:
        """Lying books, the largest below, with something small on top."""
        books = sorted((b for b in (self.take("book", 9) for _ in range(self.rng.randint(3, 5))) if b),
                       key=lambda b: -b.h)
        long, top = books[0].h / 1000, y
        for s in books:
            if top + s.w / 1000 > y + room - 0.03:
                break
            p = book(s, 0.16 if s.row == 2 else 0.125).rz(90).at(s.h / 1000, 0, 0)
            p.at(-s.h / 2000, 0, 0.07).ry(self.rng.uniform(-4, 4)).at(x + long / 2, top, front - 0.03 - 0.07)
            self.m.add(p, BOOKS, "#f0ebe2", crease=35)
            top += s.w / 1000
        return x + long + 0.02

    def fill(self, x0: float, x1: float, y: float, front: float, deep: float, room: float, wish: str) -> None:
        """wish, a letter each: f files, s a set, t tall books, b books, p a pile, o an object, _ a gap."""
        rng, x = self.rng, x0 + 0.003
        for letter in wish:
            left = x1 - x
            if letter == "f":
                x = self.row([b for b in (self.take("file", room) for _ in range(rng.randint(3, 5))) if b], x, x1, y,
                             front, deep, True)
            elif letter == "s":
                titles = sorted({s.title for s in SPINES if s.row == 1 and s.kind == "set"})
                pick = rng.choice([t for t in titles if t not in self.sets_seen] or titles)
                self.sets_seen.append(pick)
                x = self.row([s for s in SPINES if s.row == 1 and s.title == pick and s.h / 1000 < room - 0.01], x, x1,
                             y, front, deep, True)
            elif letter in "tb":
                books = [b for b in (self.take("tall" if letter == "t" else "book", room)
                                     for _ in range(rng.randint(3, 4) if letter == "t" else rng.randint(8, 13))) if b]
                if rng.random() < 0.4:
                    books.sort(key=lambda b: -b.h)
                x = self.row(books, x, x1, y, front, deep)
                last = self.take("book", room)
                if last and x1 - x > 0.09:
                    lean = rng.uniform(7, 13)
                    self.put(last, x + min(0.2, last.h / 1000) * math.tan(math.radians(lean)) + 0.002, y, front - 0.012,
                             deep - 0.012, self.tone(), lean)
                    x += last.w / 1000 + min(0.2, last.h / 1000) * math.tan(math.radians(lean)) + 0.012
            elif letter == "p" and left > 0.26:
                x = self.pile(x + 0.015, y, front, room)
            elif letter == "o" and left > 0.16:
                thing = self.things.pop(0)
                self.things.append(thing)
                x = thing(self.m, x + 0.02, y, front - 0.13, room) + 0.02
            elif letter == "_":
                x += rng.uniform(0.04, 0.1)


def vase(glaze: str, m: Model, x: float, y: float, z: float, room: float) -> float:
    k = min(1.0, (room - 0.04) / 0.24)
    profile = [(0.0, 0.0), (0.034, 0.0), (0.036, 0.006), (0.05, 0.04), (0.06, 0.09), (0.054, 0.135), (0.032, 0.175),
               (0.024, 0.2), (0.031, 0.226),
               (0.027, 0.226), (0.02, 0.2)]
    m.add(lathe([(r * k, h * k) for r, h in profile], 20).at(x + 0.06, y, z), PLAIN, glaze)
    m.add(lathe([(0.0605 * k, 0.084 * k), (0.0612 * k, 0.09 * k), (0.0602 * k, 0.097 * k)], 20).at(x + 0.06, y, z),
          PLAIN, "#d8d2c0")
    return x + 0.12


def box(m: Model, x: float, y: float, z: float, room: float) -> float:
    m.add(board((0.2, 0.075, 0.14), 0.002, "x").at(x + 0.1, y + 0.0375, z), PLAIN, "#6b4a30")
    m.add(board((0.206, 0.03, 0.146), 0.003, "x").at(x + 0.1, y + 0.09, z), PLAIN, "#7d583a")
    m.add(board((0.022, 0.026, 0.004), 0.001, "y").at(x + 0.1, y + 0.076, z + 0.0745), PLAIN, "#b89145")
    return x + 0.21


def bowl(m: Model, x: float, y: float, z: float, room: float) -> float:
    m.add(lathe([(0.0, 0.0), (0.035, 0.0), (0.033, 0.01), (0.06, 0.028), (0.085, 0.062), (0.09, 0.075), (0.087, 0.076),
                 (0.08, 0.06), (0.055, 0.032),
                 (0.0, 0.022)], 22).at(x + 0.09, y, z), PLAIN, "#a9844a")
    return x + 0.18


def back_wall(m: Model, x: float, y: float, z: float, w: float, h: float) -> None:
    """Back of a shelf between two boards, standing on y: darker in the corners. The grain runs on behind the boards."""
    m.add(plate(w, h, 0.07, 0.004).shift_uv(y + h / 2, x).at(x, y + h / 2, z), WOOD, wander=False)


def rear_panel(m: Model, y: float, z: float, w: float, h: float) -> None:
    """The side toward the wall, standing on y: one sees it when the piece stands free in the room."""
    m.add(plate(w, h, 0.07, 0.004).ry(180).at(0, y + h / 2, z), WOOD)


def bookshelf(seed: int, wishes: Sequence[str], m: Model) -> None:
    w, d, h, t = m.w, m.d, m.h, 0.024
    inner, plinth = w - 2 * t, 0.07
    for s in (-1, 1):
        m.add(board((t, h - 0.028, d - 0.01), 0.002, "y", [0.08]).at(s * (w / 2 - 0.004 - t / 2), (h - 0.028) / 2, 0),
              WOOD)
    m.add(board((w, 0.028, d), 0.004, "x").at(0, h - 0.014, 0), WOOD)
    rear_panel(m, plinth - 0.01, -d / 2 + 0.009, inner, h - plinth - 0.018)
    m.add(board((inner, plinth, 0.018), 0.001, "x").at(0, plinth / 2, d / 2 - 0.035), WOOD)
    shelves = Shelves(m, seed)
    y, rooms = plinth, (0.336, 0.318, 0.312, 0.305)
    if far():
        back_wall(m, 0, y, -d / 2 + 0.018, inner, h - 0.028 - y)
    for room, wish in zip((*rooms, h - 0.028 - plinth - 5 * 0.022 - sum(rooms)), wishes, strict=True):
        m.add(board((inner, 0.022, d - 0.026), 0.0015, "x", [0.04], skip="-x +x -z").at(0, y + 0.011, 0.001), WOOD)
        y += 0.022
        if not far():
            back_wall(m, 0, y, -d / 2 + 0.018, inner, room)
        shelves.fill(-inner / 2, inner / 2, y, d / 2 - 0.022, d - 0.05, room, wish)
        y += room


def library_unit(seed: int, wishes: Sequence[Sequence[str]], m: Model) -> None:
    """Wall unit in three bays: a deeper base with doors, open shelves with books above it."""
    w, d, h, t = m.w, m.d, m.h, 0.024
    base, deep = 0.6, 0.31
    back, z = -d / 2 + 0.01, -d / 2 + 0.01 + deep / 2
    m.add(board((w - 0.07, 0.07, d - 0.06), 0.002, "x", skip="-y +y").at(0, 0.035, -0.012), WOOD)
    m.add(board((w - 0.02, base - 0.07 - 0.03, d - 0.034), 0.0015, "y", [0.05],
                skip="+y").at(0, 0.07 + (base - 0.1) / 2, -0.006), WOOD)
    m.add(slab(MITRED(w, d), [(0.006, 0.0), (0.0, 0.006), (0.0, 0.022), (0.008, 0.03)]).at(0, base, 0), WOOD)
    bay = (w - 0.02) / 3
    for i in range(3):
        x = (i - 1) * bay
        dh = base - 0.07 - 0.03 - 0.012
        add_all(m, [p.at(x, 0.07 + 0.006 + dh / 2, d / 2 - 0.005) for p in framed(bay - 0.006, dh, 0.02, 0.06)], WOOD)
        if not far():
            side = 1 if i == 0 else -1
            m.add(knob(0.012, 0.024).at(x + side * (bay / 2 - 0.032), 0.07 + dh * 0.62, d / 2 - 0.005), BRASS)
    top = 0.03
    for i, short in enumerate((0, 0.006, 0.006, 0)):  # the inner uprights end before the rear panel
        x = (i - 1.5) * (w - 0.02 - t) / 3
        m.add(board((t, h - base - top, deep - short), 0.002, "y", [0.05],
                    skip="-y +y").at(x, base + (h - base - top) / 2, z + short / 2), WOOD)
    m.add(slab(MITRED(w, deep + 0.05), [(0.0, 0.0), (0.0, 0.012), (0.012, 0.024), (0.016, 0.034)]).at(0, h, z + 0.015),
          WOOD)
    wide, tall = w - 0.02 - 2 * t, h - base - 0.03
    rear_panel(m, base, back + 0.004, wide, tall)
    if far():
        back_wall(m, 0, base, back + 0.011, wide, tall)
    inner = (w - 0.02 - t) / 3 - t
    shelves = Shelves(m, seed)
    spare = h - base - top - 3 * 0.022 - 4 * 0.312
    y = base
    for r, room in enumerate((0.312 + spare * 0.6, 0.312 + spare * 0.3, 0.312 + spare * 0.1, 0.312)):
        for i in range(3):
            x = (i - 1) * (w - 0.02 - t) / 3
            if r:
                shelf = board((inner, 0.022, deep - 0.024), 0.0015, "x", [0.04], skip="-x +x -z")
                m.add(shelf.at(x, y - 0.011, z - 0.006), WOOD)
            if not far():
                back_wall(m, x, y, back + 0.011, inner, room)
            shelves.fill(x - inner / 2, x + inner / 2, y, back + deep - 0.022, deep - 0.034, room, wishes[r][i])
        y += room + 0.022


# Versions of the two bookcases, as several of them stand side by side in a library and must not look like copies: seed
# and what stands on their boards, from below (see Shelves.fill).
SMALL: dict[str, tuple[int, Sequence[str]]] = {
    "raf": (5, ("ffff", "sb", "bpb", "tbo", "bso")),
    "raf-2": (4, ("sbb", "bob", "tbp", "bb", "p_b")),
    "raf-3": (9, ("ffbb", "bbo", "sbb", "bpb", "tb")),
}
WIDE: dict[str, tuple[int, Sequence[Sequence[str]]]] = {
    "raf-genis": (11, (("sb", "fff", "bb"), ("bpb", "sb", "tbo"), ("bbb", "bob", "sb"), ("tb", "bb", "p_b"))),
    "raf-genis-2": (4, (("bb", "sb", "tb"), ("sb", "bpb", "bb"), ("bob", "tb", "bb"), ("bb", "p_b", "sb"))),
    "raf-genis-3": (9, (("fff", "bb", "sb"), ("bb", "tb", "bpb"), ("sb", "bb", "bob"), ("p_b", "sb", "bb"))),
    "raf-genis-4": (6, (("tb", "bb", "fff"), ("bb", "bob", "sb"), ("bpb", "sb", "bb"), ("sb", "bb", "tb_"))),
    "raf-genis-5": (22, (("bb", "tb", "sb"), ("tbo", "bb", "bb"), ("sb", "bpb", "tb"), ("bb", "sb", "bo"))),
}
for name, (seed, small) in SMALL.items():
    model(name, reach=0.4, shadow=64, like="raf", versions=list(SMALL))(partial(bookshelf, seed, small))
for name, (seed, wide) in WIDE.items():
    model(name, reach=0.4, like="raf-genis", versions=list(WIDE))(partial(library_unit, seed, wide))


# ---------------------------------------------------------------- cabinets

def label_holder(m: Model, x: float, y: float, z: float, w: float = 0.085, h: float = 0.042) -> None:
    """Steel frame with a paper card."""
    m.add(board((w, h, 0.004), 0.001, "x", skip="-z").at(x, y, z + 0.002), STEEL)
    m.add(board((w - 0.012, h - 0.012, 0.001), 0, "x", skip="-z").at(x, y, z + 0.0042), PLAIN, "#efeadd")
    if not far():
        for i in range(2):
            writing = board((w * (0.5 - 0.15 * i), 0.0025, 0.0004), 0, "x", skip="-z")
            m.add(writing.at(x - w * 0.08 * i, y + 0.006 - 0.011 * i, z + 0.0048), PLAIN, "#4a4f63")


@model("dolap-arsiv", reach=0.5)
def archive_cabinet(m: Model) -> None:
    """Office cabinet: two doors with air slots above three wide file drawers."""
    w, d, h, t = m.w, m.d, m.h, 0.022
    f = d / 2 - 0.028                      # front of the body; doors and drawers stand flush in it
    plinth = 0.06
    m.add(board((w - 0.05, plinth, d - 0.08), 0, "x", skip="-y +y").at(0, plinth / 2, -0.01), WOOD, DARK)
    for s in (-1, 1):
        m.add(board((t, h - plinth, d - 0.028), 0.003, "y", [0.05]).at(s * (w / 2 - t / 2), (h + plinth) / 2, -0.014),
              WOOD)
    m.add(board((w - 2 * t + 0.002, t, d - 0.03), 0.002, "x", [0.05]).at(0, h - t / 2, -0.015), WOOD)
    m.add(board((w - 2 * t + 0.002, t, d - 0.03), 0.002, "x").at(0, plinth + t / 2, -0.015), WOOD)
    rear_panel(m, plinth + t, -d / 2 + 0.007, w - 2 * t, h - plinth - 2 * t)
    m.add(board((w - 2 * t, h - plinth - 0.03, 0.02), 0, "y", skip="-z").at(0, (h + plinth) / 2, f - 0.045), PLAIN,
          "#0e0e10")
    inner, gap = w - 2 * t, 0.004
    y, dh = plinth + t + gap, 0.226
    for _ in range(3):
        m.add(drawer(inner - 2 * gap, dh, 0.02, 0.003).at(0, y + dh / 2, f - 0.002), WOOD)
        for s in (-1, 1):
            m.add(bar_handle(0.16, 0.03, 0.0055).at(s * inner * 0.27, y + dh * 0.56, f - 0.002), STEEL)
        label_holder(m, 0, y + dh * 0.62, f - 0.002)
        y += dh + gap
    m.add(lathe([(0.0, 0.007), (0.009, 0.006), (0.0095, 0.0),
                 (0.0, 0.0)][::-1], 12).rx(90).at(inner / 2 - 0.045, y - 0.045, f - 0.002), STEEL)
    m.add(board((inner, 0.02, 0.03), 0.002, "x").at(0, y + 0.01, f - 0.017), WOOD)
    y += 0.02 + gap
    door_h = h - t - gap - y
    door_w = (inner - 3 * gap) / 2
    for s in (-1, 1):
        x = s * (door_w + gap) / 2
        m.add(board((door_w, door_h, 0.02), 0.003, "y", [0.03]).at(x, y + door_h / 2, f - 0.012), WOOD)
        if not far():
            for edge_y, up in ((y + 0.07, 1), (y + door_h - 0.07, -1)):
                for i in range(5):
                    slot_y = edge_y + up * i * 0.017
                    m.add(board((0.2, 0.006, 0.0012), 0, "x", skip="-z").at(x, slot_y, f - 0.0014), PLAIN, "#0c0c0e")
                    m.add(board((0.204, 0.0035, 0.006), 0.001, "x", skip="-z").rx(24).at(x, slot_y + 0.0045, f - 0.001),
                          WOOD)
            for share in (0.12, 0.88):
                hinge = lathe([(0.0065, -0.035), (0.0065, 0.035)], 10)
                m.add(hinge.at(s * (inner / 2 - gap / 2), y + door_h * share, f), STEEL)
        label_holder(m, x, y + door_h * 0.74, f - 0.002, 0.11, 0.05)
        m.add(bar_handle(0.2, 0.034, 0.007).rz(90).at(s * 0.045, y + door_h * 0.42, f - 0.002), STEEL)
    m.add(lathe([(0.0, 0.007), (0.009, 0.006), (0.0095, 0.0),
                 (0.0, 0.0)][::-1], 12).rx(90).at(0.045, y + door_h * 0.42 - 0.14, f - 0.002), STEEL)


@model("dolap-gardrop", reach=0.6)
def wardrobe(m: Model) -> None:
    """Classic wardrobe: two wide doors with raised panels, cornice above, moulded plinth below."""
    w, d, h = m.w, m.d, m.h
    bw, bd, zf = w - 0.08, d - 0.07, d / 2 - 0.045
    y0, y1 = 0.12, h - 0.1
    m.add(slab(MITRED(w - 0.04, d - 0.03), [(0.012, 0.0), (0.004, 0.012), (0.0, 0.03), (0.0, 0.12)],
               bottom=False).at(0, 0.12, -0.005), WOOD)
    m.add(board((bw, y1 - y0, bd), 0.002, "y", [0.06], skip="-y").at(0, (y0 + y1) / 2, zf - bd / 2), WOOD)
    # Cornice: mouldings that step outward toward the top.
    m.add(slab(MITRED(w, d), [(0.0, 0.0), (0.0, 0.016), (0.006, 0.022), (0.012, 0.04), (0.026, 0.056), (0.032, 0.062),
                              (0.032, 0.076), (0.038, 0.082), (0.038, 0.1)]).at(0, h, 0), WOOD)
    stile = 0.06
    door_w, door_h = (bw - 2 * stile - 0.012) / 2, y1 - y0 - 0.05
    for s in (-1, 1):
        m.add(board((stile, y1 - y0, 0.024), 0.004, "y", [0.05]).at(s * (bw - stile) / 2, (y0 + y1) / 2, zf + 0.01),
              WOOD)
        x, y = s * (door_w + 0.004) / 2, y0 + 0.025 + door_h / 2
        rail, upper = 0.085, 0.66
        parts = [board((rail, door_h, 0.024), 0.003, "y", [0.05]).at(e * (door_w - rail) / 2, 0, 0) for e in (-1, 1)]
        cuts = (door_h / 2 - rail / 2, -door_h / 2 + door_h * (1 - upper) + rail / 2, -door_h / 2 + rail / 2)
        parts += [board((door_w - 2 * rail, rail, 0.024), 0.003, "x", [0.03]).at(0, c, 0) for c in cuts]
        for top, low in ((cuts[0], cuts[1]), (cuts[1], cuts[2])):
            ph, pw = top - low - rail, door_w - 2 * rail
            back = board((pw + 0.004, ph + 0.004, 0.004), 0, "y", [0.02], skip="-z")
            parts.append(back.at(0, (top + low) / 2, -0.004))
            field = slab(MITRED(pw - 0.012, ph - 0.012), [(0.042, 0.0), (0.038, 0.003), (0.0, 0.012)], "z",
                         bottom=False)
            parts.append(field.rx(90).at(0, (top + low) / 2, 0.0075))
        add_all(m, [p.at(x, y, zf + 0.012) for p in parts], WOOD)
        hx = s * 0.045
        plate = slab(round_rect(0.03, 0.13, 0.012, 4), [(0.002, 0.0), (0.0, 0.002)], bottom=False).rx(90)
        m.add(plate.at(hx, y - 0.02, zf + 0.026), BRASS)
        m.add(knob(0.0165, 0.034).at(hx, y + 0.01, zf + 0.025), BRASS)
        if not far():
            m.add(board((0.004, 0.014, 0.0008), 0, "y", skip="-z").at(hx, y - 0.055, zf + 0.0265), PLAIN, "#14100c")
            for k in (0.1, 0.5, 0.9):
                hinge = lathe([(0.006, -0.04), (0.006, 0.04)], 10)
                m.add(hinge.at(s * (bw / 2 - stile + 0.001), y0 + 0.025 + door_h * k, zf + 0.024), BRASS)


@model("yedek-dolap", size=(0.8, 0.6, 0.9), reach=0.5, shadow=64)
def plain_cabinet(m: Model) -> None:
    """Stands in for a model that this version does not know."""
    w, d, h = m.w, m.d, m.h
    m.add(board((w - 0.06, 0.07, d - 0.08), 0, "x", skip="-y +y").at(0, 0.035, 0), WOOD, DARK)
    m.add(board((w - 0.01, h - 0.1, d - 0.03), 0.002, "y", [0.05], skip="+y").at(0, 0.07 + (h - 0.1) / 2, -0.01), WOOD)
    m.add(slab(round_rect(w, d, 0.008, 3), [(0.004, 0.0), (0.0, 0.004), (0.0, 0.026), (0.004, 0.03)]).at(0, h, 0), WOOD)
    dw, dh = (w - 0.03) / 2, h - 0.115
    for s in (-1, 1):
        add_all(m, [p.at(s * (dw + 0.004) / 2, 0.075 + dh / 2, d / 2 - 0.006) for p in framed(dw, dh, 0.018, 0.06)],
                WOOD)
        m.add(knob(0.012, 0.024).at(s * 0.035, 0.075 + dh * 0.62, d / 2 - 0.006), BRASS)
