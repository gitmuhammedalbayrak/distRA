"""Furnish a room with things of the catalogue, at places where a person would put them.

`suggest()` is pure geometry. It takes a room with what stands in it and returns more things: big ones first, along the
walls and in the corners, never in front of a door, never between somebody and their desk, and never so that a way is
closed. What does not fit is left out: a small room gets a plant, a big one a sitting corner as well, and in a very wide
one a table stands where it would still be empty. What is there already is not added again. The same room always gets the
same things. `furnish_room()` puts them into the world, where people move and remove them like all others.

`make_way()` is for walls that come later: things that are in the way to a new door move aside.
"""

from __future__ import annotations

import heapq
import math
import random
import re
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager, nullcontext, suppress
from dataclasses import dataclass, field, replace
from typing import Any

from .doors import SPACE, Rect, door_spots, in_doorway, in_opening
from .furniture_catalog import FURNITURE_CATALOG
from .kernel import DistraKernel, KernelError
from .ontology import NodeType
from .records import Session
from .spatial_layout import (
    AISLE,
    AT_WALL,
    NEW_ROOM,
    ONLY_ROOM,
    WALL_MARGIN,
    SpatialLayoutError,
    door_between,
    find_places,
    get_building_floorplan,
    get_room_bounds,
    get_room_layout,
    hand_back,
    load_of,
    misplaced,
    move_item,
    place_catalog_item,
    remove_decor,
    rotated_extents,
    street_door,
    update_item_style,
)
from .village import all_or_nothing

Cell = tuple[int, int]

GAP = 0.12  # between things of different groups
FULL = 0.3  # part of the floor that furniture may cover
CELL = 0.15  # grid on which the ways are looked for
BODY = 0.3  # half the width of somebody who walks
LONE = ("lamba", "bitki")  # two of them do not stand side by side
LONG = 5.0  # metres of empty floor from the left to the right in which a wide room gets one group more
WAY = 1.2  # metres from a wall into the room that belong to a door
ARCH = 3.3  # length of the wide opening beside the street door
STAIRS = 0.925  # from the front of the house to the middle of the door to the stairs

#: What a room is for shows in its name; `style.js` of the 3D world has the same list.
KINDS = (
    ("hall", r"^(giri[sş]|hol|lobi|antre|koridor|sofa\b)"),
    ("bed", r"yatak|uyku"),
    ("archive", r"ar[sş]iv|depo|kiler"),
    ("library", r"k[uü]t[uü]phane|okuma"),
    ("cafe", r"salon|kafe|cafe|yemek|mutfak"),
    ("council", r"divan|toplant|meclis"),
    ("guest", r"misafir|oturma"),
)


@dataclass(frozen=True)
class Piece:
    """One thing of a group: x metres to the right along the wall and z metres into the room from the place of the group."""

    model: str
    x: float = 0.0
    z: float = 0.0
    turn: float = 0.0  # degrees; 0 looks into the room
    y: float = 0.0
    spare: bool = False  # the group is good without it too


@dataclass(frozen=True)
class Group:
    pieces: tuple[Piece, ...]
    at: str  # "wall", "corner" or "middle" of the room, or "gap": where a wide room is still empty
    count: int = 1


@dataclass(frozen=True)
class Placed:
    model: str
    x: float
    y: float
    z: float
    rot_y: float
    material: str


@dataclass
class Room:
    """What `suggest()` has to know. Things are entries of `get_room_layout()`."""

    id: str
    kind: str
    half_w: float
    half_d: float
    things: list[dict[str, Any]] = field(default_factory=list)
    doorways: list[Rect] = field(default_factory=list)
    inner: tuple[float, ...] = ()  # walls to other rooms, by the direction into this one: 90 is the left wall, 270 the right one


def _shelves(count: int) -> Group:
    row = [Piece("raf-genis", (i - (count - 1) / 2) * 2.02, 0.43) for i in range(count)]
    return Group((*row, Piece("bitki", count * 1.01 + 0.4, 0.48, spare=True)), "wall")


def _table(*chairs: Piece, count: int = 1) -> Group:
    near = (Piece("sandalye-ahsap", 0, 0.8, 180), Piece("sandalye-ahsap", 0, -0.8))
    return Group((Piece("masa-calisma-kucuk"), *near, *chairs), "middle", count)


LAMP = Piece("lamba", -1.3, 0.48, spare=True)
PLANT = Piece("bitki", 1.35, 0.48, spare=True)
PICTURE = Piece("tablo-manzara", 0, 0.1, y=1.95, spare=True)

LOUNGE = Group((
    Piece("koltuk-ikili", 0, 0.66), Piece("koltuk-tekli", -1.8, 1.7, 90),
    Piece("koltuk-tekli", 1.8, 1.7, 270, spare=True), LAMP, PLANT, PICTURE,
), "wall")
CORNER_SOFA = Group((
    Piece("koltuk-kose", 0, 1.04), Piece("koltuk-tekli", 2.0, 1.8, 270, spare=True), replace(LAMP, x=1.45),
    replace(PLANT, x=-1.45), PICTURE,
), "wall")
SOFA = Group((Piece("koltuk-ikili", 0, 0.66), LAMP, PLANT, PICTURE), "wall")
WAITING = Group((
    Piece("koltuk-tekli", -0.85, 0.66), Piece("koltuk-tekli", 0.85, 0.66), replace(PLANT, x=0),
    Piece("tablo-arma", 0, 0.1, y=1.95, spare=True),
), "wall")
ARMCHAIR = Group((Piece("koltuk-tekli", 0.98, 0.98, 45), Piece("lamba", 1.9, 0.48, spare=True)), "corner")
BED = Group((Piece("yatak-cift", 0, 1.29), LAMP, PLANT, PICTURE), "wall")
NARROW_BED = Group((Piece("yatak-tek", 0, 1.24), replace(LAMP, x=-0.85)), "wall")
WARDROBE = Group((Piece("dolap-gardrop", 0, 0.56),), "wall")
SHELF = Group((Piece("raf", 0, 0.41),), "wall")
COFFEE = Group((Piece("kahve", 0, 0.48),), "wall")
BOARD = Group((Piece("gorev-panosu", 0, 0.1, y=1.7),), "wall")
WALL_PICTURE = Group((Piece("tablo-manzara", 0, 0.1, y=1.95),), "wall")
ARMS = Group((Piece("tablo-arma", 0, 0.1, y=1.95),), "wall")
GREEN = Group((Piece("bitki", 0.5, 0.5),), "corner", 2)
CAFE_TABLE = _table(Piece("sandalye-ahsap", 0.98, 0, 270, spare=True), Piece("sandalye-ahsap", -0.98, 0, 90, spare=True), count=6)
READING_TABLE = _table(count=2)
MEETING = Group((
    Piece("masa-toplanti"), *(Piece("sandalye-ofis", x, 1.1, 180) for x in (-0.85, 0, 0.85)),
    *(Piece("sandalye-ofis", x, -1.1) for x in (-0.85, 0, 0.85)),
), "gap")
TEAM = replace(CAFE_TABLE, at="gap", count=3)
CHAT = Group((Piece("koltuk-tekli", -1.05, 0, 90), Piece("koltuk-tekli", 1.05, 0, 270), Piece("bitki", 0, -0.95, spare=True)), "gap", 3)

#: What each kind of room gets, first come, first served. Of a list of groups the first one that fits is taken.
PLANS: dict[str, tuple[Group | tuple[Group, ...], ...]] = {
    "office": ((LOUNGE, SOFA, ARMCHAIR), (_shelves(2), _shelves(1), SHELF), COFFEE, GREEN, (WALL_PICTURE, ARMS), MEETING, TEAM),
    "hall": ((WAITING, ARMCHAIR), COFFEE, GREEN, WALL_PICTURE, CHAT),
    "bed": ((BED, NARROW_BED), WARDROBE, ARMCHAIR, GREEN, CHAT),
    "archive": ((_shelves(3), _shelves(2), _shelves(1), SHELF), (_shelves(2), _shelves(1), SHELF), SHELF),
    "library": ((_shelves(3), _shelves(2), _shelves(1), SHELF), READING_TABLE, (_shelves(2), _shelves(1), SHELF), ARMCHAIR, GREEN),
    "cafe": (CAFE_TABLE, COFFEE, (SOFA, ARMCHAIR), GREEN, WALL_PICTURE),
    "council": (BOARD, COFFEE, (_shelves(1), SHELF), GREEN, ARMS, CHAT),
    "guest": ((CORNER_SOFA, LOUNGE, SOFA, ARMCHAIR), COFFEE, (_shelves(1), SHELF), GREEN, (WALL_PICTURE, ARMS), CHAT),
}


#: What becomes of the desk that every room has, where rooms are not for work at a desk.
DESKS = {
    "council": "masa-toplanti", "hall": "masa-yonetici", "cafe": "masa-yonetici", "library": "masa-yonetici",
    "guest": "masa-calisma-kucuk", "bed": "masa-calisma-kucuk", "archive": "masa-calisma-kucuk",
}


def kind_of(name: str) -> str:
    """What a room of this name is for."""
    low = name.replace("İ", "i").replace("I", "ı").lower()
    return next((kind for kind, pattern in KINDS if re.search(pattern, low)), "office")


# --- geometry -----------------------------------------------------------------------------------------------------------


def _box(x: float, z: float, width: float, depth: float, rot_y: float) -> Rect:
    w, d = rotated_extents(width, depth, rot_y)
    return x - w / 2, x + w / 2, z - d / 2, z + d / 2


def _place(piece: Placed) -> Rect:
    spec = FURNITURE_CATALOG[piece.model]
    return _box(piece.x, piece.z, float(spec["width"]), float(spec["depth"]), piece.rot_y)


def _touch(a: Rect, b: Rect, gap: float = 0.0) -> bool:
    return a[0] < b[1] + gap and b[0] < a[1] + gap and a[2] < b[3] + gap and b[2] < a[3] + gap


def _ahead(x: float, z: float, width: float, depth: float, rot_y: float, room: float) -> Rect:
    """The floor in front of a thing, `room` metres deep."""
    turn = math.radians(rot_y)
    off = (depth + room) / 2
    return _box(x + math.sin(turn) * off, z + math.cos(turn) * off, width, room, rot_y)


def _needs(model: str, x: float, z: float, rot_y: float) -> list[Rect]:
    """Floor that has to stay free, so that people can use a thing: get up from a sofa, sit down at a desk, open a cabinet."""
    spec = FURNITURE_CATALOG.get(model)
    if spec is None:
        return []
    size = float(spec["width"]), float(spec["depth"])
    if model.startswith("masa-"):
        ends = [_ahead(x, z, size[1], size[0], rot_y + turn, 0.95) for turn in (90, 270)] if model == "masa-toplanti" else []
        return [_ahead(x, z, *size, rot_y + turn, 0.95) for turn in (0, 180)] + ends
    if model.startswith(("koltuk-", "yatak-", "dolap-", "raf", "kahve")):
        return [_ahead(x, z, *size, rot_y, 0.8 if model.startswith("dolap-") else 0.6)]
    return []


class _Floor:
    """What stands on the floor of a room, what hangs on its walls and what has to stay free."""

    def __init__(self, room: Room) -> None:
        self.room = room
        self.solid: list[tuple[Rect, float]] = []  # place and height
        self.desks: list[Rect] = []  # those that nobody has moved: they stand in the middle, however wide the room is
        self.wall: list[tuple[Rect, float, float]] = []  # place, lower and upper edge
        self.free: list[Rect] = list(room.doorways)
        self.lone: list[tuple[str, float, float]] = []
        for it in room.things:
            self.add(it["model_id"], it["x"], it["z"], it["rot_y"], it["y"], it)
            if it["kind"] == "masa" and not it.get("explicit_placement"):
                self.desks.append(self.solid[-1][0])
            self.free += _needs(it["model_id"], it["x"], it["z"], it["rot_y"]) if it["surface"] == "floor" else []

    def add(self, model: str, x: float, z: float, rot_y: float, y: float, spec: dict[str, Any]) -> None:
        box, height = _box(x, z, float(spec["width"]), float(spec["depth"]), rot_y), float(spec["height"])
        if spec["surface"] == "wall":
            self.wall.append((box, y - height / 2, y + height / 2))
        elif spec["surface"] == "floor":
            self.solid.append((box, height))
            if model in LONE:
                self.lone.append((model, x, z))

    def covered(self) -> float:
        return sum((b[1] - b[0]) * (b[3] - b[2]) for b, _ in self.solid) / (4 * self.room.half_w * self.room.half_d)

    def gaps(self) -> list[float]:
        """The middles of the long stretches between the left and the right wall in which nothing stands, the longest first."""
        found, end = [], -self.room.half_w
        for left, right in sorted([(box[0], box[1]) for box, _ in self.solid] + [(self.room.half_w, self.room.half_w)]):
            if left - end >= LONG:
                found.append((left - end, (left + end) / 2))
            end = max(end, right)
        return [middle for _, middle in sorted(found, reverse=True)]

    def can_narrow(self, extra: list[Rect]) -> bool:
        """Can new rooms, with these things more, still take their width from the right side of this one?

        What stands there goes along with the wall and must not meet what stays: see `_goes_along` in construction.py.
        """
        half_w, boxes = self.room.half_w, [b for b, _ in self.solid if b not in self.desks] + extra
        while 2 * half_w - NEW_ROOM >= ONLY_ROOM - 0.01:
            step = NEW_ROOM / 2  # to the right for all that stays and to the left for the rest, seen from the new middle
            half_w -= step
            door = _later_door(half_w, self.room.half_d)
            boxes.sort(key=lambda b: -b[0] - b[1])
            for count in range(len(boxes) + 1):
                goes = [(left - step, right - step, back, front) for left, right, back, front in boxes[:count]]
                stays = [(left + step, right + step, back, front) for left, right, back, front in boxes[count:]]
                inside = all(b[1] <= half_w for b in stays) and all(b[0] >= -half_w for b in goes)
                if inside and not (any(_touch(a, b, AISLE) for a in goes for b in stays + self.desks)
                                   or any(_touch(a, b) for a in stays for b in [*self.desks, door])):
                    break
            else:
                return False
            boxes = goes + stays
        return True

    def fits(self, piece: Placed) -> bool:
        spec = FURNITURE_CATALOG[piece.model]
        height = float(spec["height"])
        box = _place(piece)
        if spec["surface"] == "wall":
            # Outer walls have windows; only a room without any other wall gives up one of them for a picture.
            return (not self.room.inner or piece.rot_y in self.room.inner) and self.hangs(box, piece.y, height)
        if any(model == piece.model and math.hypot(x - piece.x, z - piece.z) < 1.8 for model, x, z in self.lone):
            return False
        return self.stands(box, height)

    def hangs(self, box: Rect, y: float, height: float) -> bool:
        """Is there a free piece of wall for this, away from doors and tall furniture?"""
        low, high = y - height / 2, y + height / 2
        return not (any(_touch(box, b, 0.3) and low < top and high > bottom for b, bottom, top in self.wall)
                    or any(_touch(box, b, 0.3) and h > low for b, h in self.solid)
                    or any(_touch(box, b, 0.1) for b in self.room.doorways))

    def stands(self, box: Rect, height: float) -> bool:
        """Is there a free place on the floor for this, in front of nothing that people use?"""
        x, z = self.room.half_w - WALL_MARGIN + 1e-6, self.room.half_d - WALL_MARGIN + 1e-6
        return box[0] >= -x and box[1] <= x and box[2] >= -z and box[3] <= z and not (
            any(_touch(box, b, GAP) for b, _ in self.solid) or any(_touch(box, b) for b in self.free)
            or any(_touch(box, b, 0.3) and height > low for b, low, _ in self.wall))

    def _cells(self, box: Rect | None = None, grow: float = 0.0) -> Iterator[Cell]:
        """The places on a grid where somebody can be between the walls: all, or those in a box that is made larger by `grow`."""
        half_w, half_d, edge = self.room.half_w, self.room.half_d, int(BODY / CELL)
        left, right, back, front = box or (-half_w, half_w, -half_d, half_d)
        for i in range(max(edge, int((left - grow + half_w) / CELL)), min(int(2 * half_w / CELL) - edge, int((right + grow + half_w) / CELL) + 1)):
            for k in range(max(edge, int((back - grow + half_d) / CELL)), min(int(2 * half_d / CELL) - edge, int((front + grow + half_d) / CELL) + 1)):
                yield i, k

    def climbs(self, start: Rect, goals: Sequence[Rect]) -> list[set[int]]:
        """Over what one has to climb on the easiest way from `start` to each goal: places in `solid`, none where one can walk."""
        over: dict[Cell, set[int]] = {}
        for n, (box, _) in enumerate(self.solid):
            for cell in self._cells(box, BODY - CELL / 2):
                over.setdefault(cell, set()).add(n)
        walls = set(self._cells())
        cost = {cell: 1.0 if cell in over else 0.0 for cell in self._cells(start)}
        came: dict[Cell, Cell] = {}
        todo = [(c, cell) for cell, c in cost.items()]
        heapq.heapify(todo)
        while todo:
            so_far, (i, k) = heapq.heappop(todo)
            if so_far > cost[i, k]:
                continue
            for cell in ((i + 1, k), (i - 1, k), (i, k + 1), (i, k - 1)):
                more = so_far + (1.0 if cell in over else 0.001)
                if cell in walls and more < cost.get(cell, math.inf):
                    cost[cell], came[cell] = more, (i, k)
                    heapq.heappush(todo, (more, cell))
        ways = []
        for goal in goals:
            at = min((cell for cell in self._cells(goal) if cell in cost), key=lambda cell: cost[cell], default=None)
            met: set[int] = set()
            while at is not None:
                met |= over.get(at, set())
                at = came.get(at)
            ways.append(met)
        return ways

    def open(self, extra: list[Rect], needs: list[Rect]) -> bool:
        """Can one, with these things more, still walk from the first door to all others and to everything that people use?"""
        solid = [b for b, _ in self.solid] + extra
        walk = set(self._cells()) - {c for b in solid for c in self._cells(b, BODY - CELL / 2)}
        goals = [walk.intersection(self._cells(r)) for r in self.free + needs]
        if not all(goals):
            return False
        reached = {min(goals[0])} if goals else set(walk)
        todo = list(reached)
        while todo:
            i, k = todo.pop()
            for c in ((i + 1, k), (i - 1, k), (i, k + 1), (i, k - 1)):
                if c in walk and c not in reached:
                    reached.add(c)
                    todo.append(c)
        return all(reached & goal for goal in goals)


def _anchors(group: Group, floor: _Floor, rng: random.Random, more: bool) -> Iterator[tuple[float, float, float]]:
    """Places for a group, best first: x and z of its origin and the direction into the room. more: it is not the first one."""
    room = floor.room
    half_w, half_d = room.half_w, room.half_d
    if group.at == "gap":
        yield from ((x + aside, z, 0.0) for x in floor.gaps() for aside in (0.0, -0.5, 0.5, -1.0, 1.0) for z in (0.0, 0.5, -0.5, 1.0))
        return
    if group.at == "corner":
        corners = [(-half_w, -half_d, 0.0), (half_w, -half_d, 270.0), (half_w, half_d, 180.0), (-half_w, half_d, 90.0)]
        yield from corners if rng.random() < 0.5 else [corners[i] for i in (1, 0, 3, 2)]
        return
    if group.at == "middle":
        # Tables stand by threes in rows from the windows at the street to the back; only a single one takes any other place.
        rows = [(x * 2.9, half_d - 2.1 - z * 2.35) for z in range(4) for x in range(-3, 4)]
        yield from ((x, z, 0.0) for x, z in sorted(rows, key=lambda p: (abs(p[0]) > 3, -p[1], abs(p[0]), p[0])))
        if not more:
            across, along = ([i * 0.35 for i in range(-int(half / 0.35), int(half / 0.35) + 1)] for half in (half_w, half_d))
            grid = sorted(((x, z) for x in across for z in along), key=lambda p: (round(math.hypot(p[0], p[1] - half_d * 0.2), 3), p))
            yield from ((x, z, 0.0) for x, z in grid)
        return
    # Shelves stand where no windows are, a sofa under them. In a wide room things gather at the sides of the desk, in a
    # narrow one behind it.
    specs = [FURNITURE_CATALOG[p.model] for p in group.pieces if not p.spare]
    tall = any(float(spec["height"]) > 1.2 or spec["surface"] == "wall" for spec in specs)
    left, right, back = (-half_w, 0.0, 90.0), (half_w, 0.0, 270.0), (0.0, -half_d, 0.0)
    sides = sorted([left, right] if rng.random() < 0.5 else [right, left], key=lambda wall: (wall[2] in room.inner) != tall)
    for x, z, rot in [*sides, back] if half_w > 3.4 or (tall and room.inner) else [back, *sides]:
        steps = int((half_w if rot == 0 else half_d) / 0.25)
        for step in sorted((i * 0.25 for i in range(-steps, steps + 1)), key=lambda s: (abs(s), s)):
            yield (x + step, z, rot) if rot == 0 else (x, z + step, rot)


def suggest(room: Room) -> list[Placed]:
    """Things that would suit the room, with their places."""
    rng = random.Random(room.id)
    floor = _Floor(room)
    wood = "ceviz" if rng.random() < 0.6 else "mese"
    cloths = rng.sample(["zumrut", "lacivert", "bordo"], 2)

    def finish(model: str) -> str:
        wanted = [cloths[1] if model == "koltuk-tekli" else cloths[0], wood]
        return next((m for m in wanted if m in FURNITURE_CATALOG[model]["materials"]), FURNITURE_CATALOG[model]["default_material"])

    def at(piece: Piece, x: float, z: float, rot: float) -> Placed:
        c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
        right, ahead = round(x + piece.x * c + piece.z * s, 3), round(z - piece.x * s + piece.z * c, 3)
        return Placed(piece.model, right, piece.y, ahead, (rot + piece.turn) % 360, finish(piece.model))

    def put(group: Group, more: bool) -> list[Placed]:
        for x, z, rot in _anchors(group, floor, rng, more):
            places = [(p, at(p, x, z, rot)) for p in group.pieces]
            if not all(floor.fits(q) for p, q in places if not p.spare):
                continue
            chosen = [q for p, q in places if not p.spare or (q.model not in hung and floor.fits(q))]
            boxes = [_place(q) for q in chosen if FURNITURE_CATALOG[q.model]["surface"] == "floor"]
            if group.at == "gap" and not floor.can_narrow(boxes):
                continue
            # Tables of a group have their chairs, so nobody has to get at them from the front.
            needs = [r for q in chosen for r in _needs(q.model, q.x, q.z, q.rot_y) if not q.model.startswith("masa-")]
            if floor.open(boxes, needs):
                floor.free += needs
                return chosen
        return []

    def family(model: str) -> str:
        return model.split("-")[0]

    there = {family(it["model_id"]) for it in room.things}
    hung = {it["model_id"] for it in room.things if it["surface"] == "wall"}  # no picture twice in a room
    out: list[Placed] = []
    for step in PLANS[room.kind]:
        for group in step if isinstance(step, tuple) else (step,):
            main = [p for p in group.pieces if not p.spare][-1].model
            if main in hung if main.startswith("tablo-") else family(main) in there:
                continue
            found = 0
            while found < group.count and floor.covered() < FULL:
                chosen = put(group, found > 0)
                if not chosen:
                    break
                for q in chosen:
                    floor.add(q.model, q.x, q.z, q.rot_y, q.y, FURNITURE_CATALOG[q.model])
                    hung |= {q.model} if FURNITURE_CATALOG[q.model]["surface"] == "wall" else set()
                out += chosen
                found += 1
            if found:
                break
    return out


# --- the world ----------------------------------------------------------------------------------------------------------


def _things(kernel: DistraKernel, room_id: str) -> list[dict[str, Any]]:
    return [t for t in get_room_layout(kernel, room_id)["items"] if t["kind"] != "evrak"]


def _later_door(half_w: float, half_d: float) -> Rect:
    """In the right wall of the last room, for the stairs or for a room that is built later."""
    return half_w - WAY, half_w, half_d - 2.1, half_d - 0.3


def _doorways(kernel: DistraKernel, bounds: dict[str, Any], things: list[dict[str, Any]]) -> dict[str, Rect]:
    """The floor in front of the doors of a room with these things: the one to the "street", those in its "left" and "right" wall."""
    half_w, half_d = float(bounds["half_w"]), float(bounds["half_d"])
    rooms = kernel.list_children(bounds["floor_id"], NodeType.ODA)
    index = bounds["room_index"]
    out: dict[str, Rect] = {}
    street, half = math.inf, min(1.9, get_building_floorplan(kernel, bounds["building_id"])["width"] * 0.35) / 2
    if bounds["floor_index"] == 0:
        street = street_door(kernel, bounds["building_id"])["x"] - float(bounds["center_x"])
        if abs(street) < half_w + half:
            out["street"] = (street - half - 0.35, street + half + 0.35, half_d - 1.8, half_d)
    for name, side in (("left", -1), ("right", 1)):
        wall = min(side * half_w, side * (half_w - WAY)), max(side * half_w, side * (half_w - WAY))
        if not 0 <= index + side < len(rooms):
            if side > 0:
                out[name] = _later_door(half_w, half_d)
        elif abs(side * half_w - street) < half + 0.6:
            out[name] = (*wall, half_d - ARCH, half_d)  # beside the street door nothing but an arch divides the rooms
        else:
            own, other = {"bounds": bounds, "items": things}, get_room_layout(kernel, rooms[index + side].id)
            left, right, owner = (own, other, rooms[index + 1]) if side > 0 else (other, own, rooms[index])
            z = half_d - door_between(left, right, (owner.metadata or {}).get("door"))[0]
            out[name] = (*wall, z - SPACE, z + SPACE)
    return out


def _place_desk(kernel: DistraKernel, desk: dict[str, Any], kind: str, bounds: dict[str, Any], actor: str) -> None:
    """The desk that every room has becomes the table for the meetings, or moves to the back and leaves room for the rest."""
    model = DESKS[kind]
    half_w, half_d = float(bounds["half_w"]), float(bounds["half_d"])
    turn, z = 0.0, WALL_MARGIN + 0.95 + float(FURNITURE_CATALOG[model]["depth"]) / 2 - half_d
    if kind == "council":
        turn, z = 90.0 if half_w < 3.4 else 0.0, -0.5  # along the room if people could not pass its ends otherwise
    for x in (0.0, -0.5, 0.5, -1.0, 1.0):
        try:
            move_item(kernel, item_kind="masa", item_id=desk["id"], target_room_id=bounds["room_id"], x=x, y=0.0, z=z,
                      rot_y=turn, actor=actor)
            update_item_style(kernel, item_kind="masa", item_id=desk["id"], model_id=model, actor=actor)
            return
        except SpatialLayoutError:
            continue


def furnish_room(kernel: DistraKernel, room_id: str, *, actor: str) -> list[dict[str, Any]]:
    """Place suitable furniture where a room is empty and return the new things. They are decor: no nodes of the tree."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, room_id)
    bounds = get_room_bounds(kernel, room_id)
    kind = kind_of(kernel.get_node(room_id).name)
    things = _things(kernel, room_id)
    desks = [t for t in things if t["kind"] == "masa"]
    if len(desks) == 1 and not desks[0]["explicit_placement"] and kind in DESKS:
        _place_desk(kernel, desks[0], kind, bounds, actor)
        things = _things(kernel, room_id)
    count, index = bounds["room_count"], bounds["room_index"]
    room = Room(
        room_id, kind, float(bounds["half_w"]), float(bounds["half_d"]), things, [*_doorways(kernel, bounds, things).values()],
        inner=(*((90.0,) if index > 0 else ()), *((270.0,) if index < count - 1 else ())),
    )
    placed = []
    for p in suggest(room):
        try:
            placed.append(place_catalog_item(
                kernel, room_id=room_id, model_id=p.model, x=p.x, y=p.y, z=p.z, rot_y=p.rot_y, material=p.material,
                create_node=False, actor=actor,
            ))
        except SpatialLayoutError:
            continue
    return placed


def furnish(kernel: DistraKernel, node_id: str, *, actor: str) -> dict[str, list[dict[str, Any]]]:
    """Furnish a room, or all rooms of a floor or building.

    `items` are the new things. `moved` are the desks that made room for them, as they stood before; `now` is their new place.
    """
    with all_or_nothing(kernel):
        node = kernel.get_node(node_id)
        rooms = [node] if node.node_type == NodeType.ODA else kernel.list_nodes_by_type(NodeType.ODA, ancestor_id=node_id)
        out: dict[str, list[dict[str, Any]]] = {"items": [], "moved": []}
        for room in rooms:
            before = get_room_layout(kernel, room.id)["masas"]
            out["items"] += furnish_room(kernel, room.id, actor=actor)
            now = {desk["id"]: desk for desk in get_room_layout(kernel, room.id)["masas"]}
            out["moved"] += [desk | {"room_id": room.id, "now": _spot(now[desk["id"]])} for desk in before
                             if any(desk[key] != now[desk["id"]][key] for key in ("x", "z", "rot_y", "model_id"))]
    return out


def unfurnish(kernel: DistraKernel, items: Iterable[dict[str, Any]], moved: Iterable[dict[str, Any]], *, actor: str) -> dict[str, int]:
    """Take back what `furnish` has done: remove the new things and put the desks where they stood.

    Other people may have used the room in the meantime. What they have moved, or put something on, stays as it is; so
    does a desk whose old place is taken. The answer says how many things these are (`left`).
    """
    left = 0
    with all_or_nothing(kernel):
        for it in items:
            now = _where(kernel, str(it["room_id"]), str(it["id"]))
            try:
                if now is None or _spot(now) != _spot(it):
                    left += now is not None
                else:
                    remove_decor(kernel, now["id"], actor=actor, only_empty=True)
            except SpatialLayoutError:
                left += 1
        for desk in moved:
            room_id, now = str(desk["room_id"]), _where(kernel, str(desk["room_id"]), str(desk["id"]))
            if now is None:
                continue
            if _spot(now) != _spot(desk["now"]) or load_of(get_room_layout(kernel, room_id)["items"], now["id"]):
                left += 1
                continue
            look = {key: str(desk[key]) for key in ("model_id", "material")}
            try:
                with all_or_nothing(kernel):
                    move_item(kernel, item_kind="masa", item_id=now["id"], target_room_id=room_id, x=float(desk["x"]), y=0.0,
                              z=float(desk["z"]), rot_y=float(desk["rot_y"]), actor=actor)
                    update_item_style(kernel, item_kind="masa", item_id=now["id"], **look, actor=actor)
                    if not desk["explicit_placement"]:
                        hand_back(kernel, room_id, now["id"], actor=actor)
            except SpatialLayoutError:
                left += 1
    return {"left": left}


# --- the way to a door --------------------------------------------------------------------------------------------------


class NoWay(KernelError):
    """There is no place for a door; the text is the name of the room that is too full for it."""


def _spot(it: dict[str, Any]) -> dict[str, float]:
    return {key: round(float(it[key]), 3) for key in ("x", "z", "rot_y")}


def _where(kernel: DistraKernel, room_id: str, item_id: str) -> dict[str, Any] | None:
    """A thing as it stands now, if it is still in this room."""
    return next((it for it in _things(kernel, room_id) if it["id"] == item_id), None) if kernel.has_node(room_id) else None


def _shift(kernel: DistraKernel, room_id: str, it: dict[str, Any], to: dict[str, float], actor: str, laid_out: bool = False) -> None:
    """A thing goes to another place in its room, with what stands on it."""
    move_item(kernel, item_kind=it["kind"], item_id=it["id"], target_room_id=room_id, x=to["x"], y=it["y"], z=to["z"],
              rot_y=to["rot_y"], laid_out=laid_out, actor=actor)


class _Side:
    """A room on one side of a wall with a door. side: 1 if it is the right wall of this room, -1 if it is the left one."""

    def __init__(self, kernel: DistraKernel, room_id: str, side: int) -> None:
        self.kernel, self.id, self.side = kernel, room_id, side
        bounds = get_room_bounds(kernel, room_id)
        self.half_w, self.half_d = float(bounds["half_w"]), float(bounds["half_d"])
        self.things = _things(kernel, room_id)
        doors = _doorways(kernel, bounds, self.things)
        self.door = doors.pop("right" if side > 0 else "left")
        desk = next((it for it in self.things if it["kind"] == "masa"), None)
        work = _ahead(desk["x"], desk["z"], desk["width"], desk["depth"], desk["rot_y"], 0.95) if desk else (-0.5, 0.5, -0.5, 0.5)
        self.others = [*doors.values()] or [work]  # from there one wants to get to the door
        count, index = bounds["room_count"], bounds["room_index"]
        self.inner = (*((90.0,) if index > 0 else ()), *((270.0,) if index < count - 1 else ()))

    def way(self, spot: float) -> Rect:
        """The floor in front of the door if it is at `spot`: see doors.py."""
        return self.door[0], self.door[1], self.half_d - spot - SPACE, self.half_d - spot + SPACE

    def in_the_way(self, spots: Sequence[float]) -> list[set[str]]:
        """For each place of the door the things without which one could walk through it."""
        standing = [it for it in self.things if it["surface"] == "floor"]
        climbs = _Floor(Room(self.id, "", self.half_w, self.half_d, self.things)).climbs(self.others[0], [self.way(spot) for spot in spots])
        out = []
        for spot, over in zip(spots, climbs, strict=True):
            there = {str(standing[n]["id"]) for n in over}
            for it in self.things:
                box = _box(it["x"] - self.side * self.half_w, it["z"], it["width"], it["depth"], it["rot_y"])
                blocks = {"floor": in_doorway, "wall": in_opening}.get(it["surface"])
                if blocks and blocks(2 * self.half_d, spot, box):
                    there.add(it["id"])
            out.append(there)
        return out

    def rearranged(self, moving: set[str], spot: float, in_the_way: bool = False) -> list[tuple[dict[str, Any], dict[str, float]]] | None:
        """Free places for these things, each as near as possible and in nobody's way; None if one of them has none.

        in_the_way: only the doors have to stay free, not what people need in front of the other things.
        """
        ways = [*self.others, self.way(spot)]
        stays = [it for it in self.things if it["id"] not in moving and it["support_id"] not in moving]
        floor = _Floor(Room(self.id, "", self.half_w, self.half_d, stays, ways, self.inner))
        if in_the_way:
            floor.free = ways
        elif not floor.open([], []):  # there is something that nobody could get at before either
            floor.free = [ways[0], ways[-1]]
        go = sorted((it for it in self.things if it["id"] in moving), key=lambda it: -it["width"] * it["depth"])
        out = []
        for n, it in enumerate(go):
            later = [_box(o["x"], o["z"], o["width"], o["depth"], o["rot_y"]) for o in go[n + 1:]]  # they still stand there
            to = self._place(floor, it, later, in_the_way)
            if to is None:
                return None
            floor.add(it["model_id"], to["x"], to["z"], to["rot_y"], it["y"], it)
            floor.free = floor.free + _needs(it["model_id"], **to) if it["surface"] == "floor" and not in_the_way else floor.free
            out.append((it, to))
        return out

    def _place(self, floor: _Floor, it: dict[str, Any], later: list[Rect], in_the_way: bool) -> dict[str, float] | None:
        tries = 0
        for x, z, rot_y in self._places(it):
            box = _box(x, z, it["width"], it["depth"], rot_y)
            if any(_touch(box, b) for b in later) or not (
                    floor.hangs(box, it["y"], it["height"]) if it["surface"] == "wall" else floor.stands(box, it["height"])):
                continue
            if it["surface"] == "wall" or in_the_way or floor.open([box], _needs(it["model_id"], x, z, rot_y)):
                return {"x": x, "z": z, "rot_y": rot_y}
            tries += 1
            if tries == 30:
                break
        return None

    def _places(self, it: dict[str, Any]) -> list[tuple[float, float, float]]:
        """Where a thing could go, the best place first: along its wall, to another wall, and at last anywhere on the floor."""
        half_w, half_d, turn = self.half_w, self.half_d, it["rot_y"] % 360
        ahead = {0.0: half_d + it["z"], 90.0: half_w + it["x"], 180.0: half_d - it["z"], 270.0: half_w - it["x"]}  # from the wall at its back
        off = ahead.get(turn)
        leans = off is not None and off - it["depth"] / 2 <= AT_WALL
        found: list[tuple[float, tuple[float, float, float]]] = []

        def add(x: float, z: float, rot_y: float, minus: float) -> None:
            found.append((math.hypot(x - it["x"], z - it["z"]) + minus, (round(x, 3), round(z, 3), rot_y)))

        if leans and off is not None:
            for wall in ahead:
                along = it["z"] if turn in (90.0, 270.0) else it["x"]
                start = along if wall == turn else 0.0
                minus = (0.0 if wall == turn else 2.0) + (0.0 if wall in self.inner or it["height"] < 1.2 and it["surface"] == "floor" else 1.5)
                reach = (half_d if wall in (90.0, 270.0) else half_w) - it["width"] / 2 - WALL_MARGIN
                for step in range(-60, 61):
                    if abs(at := start + step * 0.2) <= reach:
                        x, z = {0.0: (at, off - half_d), 90.0: (off - half_w, at), 180.0: (at, half_d - off), 270.0: (half_w - off, at)}[wall]
                        add(x, z, wall, minus)
        if it["surface"] == "floor":
            for i in range(-int(half_w / 0.25), int(half_w / 0.25) + 1):
                for k in range(-int(half_d / 0.25), int(half_d / 0.25) + 1):
                    add(i * 0.25, k * 0.25, turn, 4.0 if leans else 0.0)
        return [place for _, place in sorted(found)]


def make_way(kernel: DistraKernel, left: str, right: str | None = None, *, actor: str) -> list[dict[str, Any]]:
    """Open the door between two rooms, or the one from the last room of a floor to the stairs, and the ways to it.

    As few things as possible move aside. The answer is for `put_back`: where they stood (`was`) and stand now.
    """
    sides = [_Side(kernel, left, 1), *([_Side(kernel, right, -1)] if right else [])]
    half_d, door = sides[0].half_d, sides[0].door
    if right and door[3] - door[2] == ARCH:
        return []
    now = round(half_d - (door[2] + door[3]) / 2, 3)
    spots = sorted(door_spots(2 * half_d), key=lambda spot: spot != now) if right else [STAIRS]
    crowds = [side.in_the_way(spots) for side in sides]
    for n in sorted(range(len(spots)), key=lambda n: sum(len(crowd[n]) for crowd in crowds)):
        plans = [side.rearranged(crowd[n], spots[n]) for side, crowd in zip(sides, crowds, strict=True)]
        if any(plan is None for plan in plans):
            continue
        moved = []
        with all_or_nothing(kernel):
            for side, plan in zip(sides, plans, strict=True):
                for it, to in plan or []:
                    _shift(kernel, side.id, it, to, actor)
                    moved.append({"id": it["id"], "room_id": side.id, "was": _spot(it), "chosen": it["explicit_placement"], "now": _spot(to)})
            if right:
                kept = (kernel.get_node(right).metadata or {}).get("door")
                if door_between(get_room_layout(kernel, left), get_room_layout(kernel, right), kept)[0] != spots[n]:
                    kernel.update_node_metadata(right, {"door": spots[n]}, actor=actor)
        return moved
    raise NoWay(kernel.get_node(max(sides, key=lambda side: len(side.things)).id).name)


def settle(kernel: DistraKernel, room_id: str, *, actor: str) -> None:
    """After a room has got narrower: what stands in a wall or in something else goes to the nearest free place, if there is one."""
    tried: set[str] = set()
    while True:
        layout = get_room_layout(kernel, room_id)
        items = [{**it, "_validate": it["surface"] != "tabletop" and it["id"] not in tried} for it in layout["items"]]
        wrong = [it for it, _ in misplaced({**layout, "items": items})]
        if not wrong:
            return
        small = min(wrong, key=lambda it: it["width"] * it["depth"])["id"]  # of two that stand in each other
        tried.add(small)
        side = _Side(kernel, room_id, 1)
        spot = side.half_d - (side.door[2] + side.door[3]) / 2
        for it, to in side.rearranged({small}, spot) or side.rearranged({small}, spot, in_the_way=True) or ():
            _shift(kernel, room_id, it, to, actor)


@contextmanager
def free_place(kernel: DistraKernel, room_id: str, *, actor: str) -> Iterator[None]:
    """A desk or cabinet that is made in this room meanwhile gets a place in nobody's way, if there is one."""
    with all_or_nothing(kernel):
        stood = {room_id: get_room_layout(kernel, room_id)["items"]}
        yield
        find_places(kernel, stood)
        settle(kernel, room_id, actor=actor)


def join_room(kernel: DistraKernel, room_id: str, *, actor: str, actor_kind: str, masa_name: str, create_masa: bool = True,
              by: str | None = None) -> Session:
    """`kernel.join_room`. If a desk is made for it, that one does not stand in the furniture. by: who may arrange the room."""
    is_new = (create_masa and kernel.get_node(room_id).node_type == NodeType.ODA
              and kernel.get_child_by_name(room_id, masa_name, NodeType.MASA) is None)
    with free_place(kernel, room_id, actor=by or actor) if is_new else nullcontext():
        return kernel.join_room(room_id, actor=actor, actor_kind=actor_kind, masa_name=masa_name, create_masa=create_masa)


def put_back(kernel: DistraKernel, moved: Iterable[dict[str, Any]], *, actor: str) -> None:
    """Take `make_way` back. What somebody has moved since, or whose place is taken, stays where it is."""
    for entry in reversed([*moved]):
        room_id = str(entry["room_id"])
        it = _where(kernel, room_id, str(entry["id"]))
        if it is not None and _spot(it) == _spot(entry["now"]):
            with suppress(SpatialLayoutError):
                _shift(kernel, room_id, it, _spot(entry["was"]), actor, laid_out=it["kind"] != "decor" and not entry["chosen"])
