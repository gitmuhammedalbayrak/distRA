"""Unified spatial floorplan, surface rules, and 3D collision/placement engine for distRA."""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Callable, Iterator, Mapping
from functools import wraps
from itertools import pairwise
from typing import Any, Concatenate, ParamSpec, TypeVar
from zlib import crc32

from .building_sites import beyond_plot, place_buildings
from .doors import Rect, door_spots, find_door
from .furniture_catalog import FURNITURE_CATALOG, MATERIAL_PALETTE, get_furniture_spec
from .kernel import DistraKernel, KernelError, Node, Session
from .ontology import NodeType
from .village import add_room_decor, all_or_nothing, decor_changes, load_decor

DEFAULT_WALL_HEIGHT = 3.6
MIN_BUILDING_WIDTH = 6.0
MAX_BUILDING_WIDTH = 40.0
MIN_BUILDING_DEPTH = 5.0
MAX_BUILDING_DEPTH = 32.0
MIN_ROOM_WIDTH = 3.2
WALL_MARGIN = 0.22
DESK_GAP = 0.3  # between desks that stand side by side
AISLE = 0.7  # so much free floor lets people walk past a row of desks
AT_WALL = 0.6  # what hangs so close to a wall hangs on it
HALL = re.compile(r"giri[sş]|hol|lobi|antre", re.IGNORECASE)  # as in planBuilding() of web/js/world3d/layout.js
NEW_ROOM = 6.0  # a room from which a new one is cut off keeps at least as much ...
ONLY_ROOM = 9.0  # ... or this if it had the floor for itself
COLLISION_EPS = 0.02
LAST_PULLS = 20  # a building remembers so many requests to pull its walls
SAME_PLACE = 0.005  # metres; numbers are rounded to millimetres each time that a wall moves
PLACEMENT = ("model_id", "material", "surface", "x", "y", "z", "rot_y", "support_id")  # what a node knows about where it stands

DEFAULT_PRIMITIVE_SPECS: dict[str, dict[str, Any]] = {
    "masa": {
        "model_id": "masa-yonetici",
        "width": 1.8,
        "depth": 1.0,
        "height": 0.75,
        "surface": "floor",
        "supports_tabletop": True,
        "default_material": "ceviz",
    },
    "dolap": {
        "model_id": "dolap-arsiv",
        "width": 1.3,
        "depth": 0.65,
        "height": 2.0,
        "surface": "floor",
        "supports_tabletop": False,
        "default_material": "antrasit",
    },
    "evrak": {
        "model_id": "evrak-yaprak",
        "width": 0.35,
        "depth": 0.28,
        "height": 0.05,
        "surface": "tabletop",
        "supports_tabletop": False,
        "default_material": "beyaz",
    },
    "evrak-zarf-resmi": {
        "model_id": "evrak-zarf-resmi",
        "width": 0.33,
        "depth": 0.23,
        "height": 0.02,
        "surface": "tabletop",
        "supports_tabletop": False,
        "default_material": "beyaz",
    },
    "evrak-defter-ciltli": {
        "model_id": "evrak-defter-ciltli",
        "width": 0.24,
        "depth": 0.32,
        "height": 0.05,
        "surface": "tabletop",
        "supports_tabletop": False,
        "default_material": "beyaz",
    },
    "evrak-defter-spiral": {
        "model_id": "evrak-defter-spiral",
        "width": 0.24,
        "depth": 0.32,
        "height": 0.035,
        "surface": "tabletop",
        "supports_tabletop": False,
        "default_material": "beyaz",
    },
    "evrak-kareli": {
        "model_id": "evrak-kareli",
        "width": 0.34,
        "depth": 0.26,
        "height": 0.03,
        "surface": "tabletop",
        "supports_tabletop": False,
        "default_material": "beyaz",
    },
    "evrak-yazi": {
        "model_id": "evrak-yazi",
        "width": 0.3,
        "depth": 0.24,
        "height": 0.03,
        "surface": "tabletop",
        "supports_tabletop": False,
        "default_material": "beyaz",
    },
    "bitki": {
        "model_id": "bitki",
        "width": 0.5,
        "depth": 0.5,
        "height": 0.85,
        "surface": "floor",
        "supports_tabletop": False,
        "default_material": "zumrut",
    },
    "lamba": {
        "model_id": "lamba",
        "width": 0.45,
        "depth": 0.45,
        "height": 1.65,
        "surface": "floor",
        "supports_tabletop": False,
        "default_material": "antrasit",
    },
    "kahve": {
        "model_id": "kahve",
        "width": 0.6,
        "depth": 0.5,
        "height": 1.15,
        "surface": "floor",
        "supports_tabletop": False,
        "default_material": "antrasit",
    },
    "raf": {
        "model_id": "raf",
        "width": 1.1,
        "depth": 0.35,
        "height": 1.8,
        "surface": "floor",
        "supports_tabletop": False,
        "default_material": "ceviz",
    },
    "tablo-manzara": {
        "model_id": "tablo-manzara",
        "width": 1.3,
        "depth": 0.1,
        "height": 0.85,
        "surface": "wall",
        "supports_tabletop": False,
        "default_material": "ceviz",
    },
    "tablo-teknoloji": {
        "model_id": "tablo-teknoloji",
        "width": 1.3,
        "depth": 0.1,
        "height": 0.85,
        "surface": "wall",
        "supports_tabletop": False,
        "default_material": "antrasit",
    },
    "tablo-arma": {
        "model_id": "tablo-arma",
        "width": 1.3,
        "depth": 0.1,
        "height": 0.85,
        "surface": "wall",
        "supports_tabletop": False,
        "default_material": "altin",
    },
}


class SpatialLayoutError(KernelError):
    """Base error for 3D spatial layout, floorplan resize, and placement checks."""


class SpatialUnknownError(SpatialLayoutError):
    """Raised for a piece of furniture that is not there."""


class SpatialCollisionError(SpatialLayoutError):
    """Raised when an item or wall overlaps another collider."""


def _called(item: dict[str, Any]) -> str:
    """What people call it: every room begins with a desk that has the name `main` in the tree."""
    return "Ana masa" if item["name"] == "main" else str(item["name"])


def _taken(other: dict[str, Any], how: str) -> SpatialCollisionError:
    return SpatialCollisionError(f"Burada “{_called(other)}” {how}.")


class SpatialBoundsError(SpatialLayoutError):
    """Raised when an item or building dimension exceeds allowed bounds."""


class SpatialSurfaceError(SpatialLayoutError):
    """Raised when an item is placed on an incompatible support surface."""


P = ParamSpec("P")
T = TypeVar("T")


def _one_step(change: Callable[Concatenate[DistraKernel, P], T]) -> Callable[Concatenate[DistraKernel, P], T]:
    """For what looks at a room and then changes it: two people who want the same place at the same moment do not both get it."""
    @wraps(change)
    def step(kernel: DistraKernel, *args: P.args, **kwargs: P.kwargs) -> T:
        with all_or_nothing(kernel):
            return change(kernel, *args, **kwargs)
    return step


def resolve_geometry_spec(item_kind: str, model_id: str | None = None) -> dict[str, Any]:
    """Resolve geometry dimensions and surface rules for a node or catalog model."""
    key = model_id or item_kind
    if key in FURNITURE_CATALOG:
        return get_furniture_spec(key)
    spec = DEFAULT_PRIMITIVE_SPECS.get(key) or DEFAULT_PRIMITIVE_SPECS.get(item_kind)
    if spec is None:
        return {
            "model_id": key,
            "width": 0.8,
            "depth": 0.6,
            "height": 0.9,
            "surface": "floor",
            "supports_tabletop": False,
            "default_material": "ceviz",
        }
    return dict(spec)


def rotated_extents(width: float, depth: float, rot_y: float = 0.0) -> tuple[float, float]:
    """Return axis-aligned `(extent_x, extent_z)` after rotating around Y by `rot_y` degrees."""
    rad = math.radians(rot_y)
    c = abs(math.cos(rad))
    s = abs(math.sin(rad))
    ext_x = width * c + depth * s
    ext_z = width * s + depth * c
    return round(ext_x, 4), round(ext_z, 4)


def item_aabb(x: float, z: float, width: float, depth: float, rot_y: float = 0.0) -> dict[str, float]:
    """Compute horizontal 2D AABB in room-local coordinates."""
    ext_x, ext_z = rotated_extents(width, depth, rot_y)
    half_x = ext_x / 2.0
    half_z = ext_z / 2.0
    return {
        "min_x": round(x - half_x, 4),
        "max_x": round(x + half_x, 4),
        "min_z": round(z - half_z, 4),
        "max_z": round(z + half_z, 4),
    }


def _from_table(table: dict[str, Any], x: float, z: float) -> tuple[float, float]:
    """A place in the room as seen from the middle of a table; like `fromTable()` in web/js/world3d/placement.js."""
    cos, sin = math.cos(math.radians(table["rot_y"])), math.sin(math.radians(table["rot_y"]))
    dx, dz = x - table["x"], z - table["z"]
    return dx * cos - dz * sin, dx * sin + dz * cos


def _to_room(table: dict[str, Any], x: float, z: float) -> tuple[float, float]:
    """The other way round: where in the room a place on a table is."""
    cos, sin = math.cos(math.radians(table["rot_y"])), math.sin(math.radians(table["rot_y"]))
    return round(table["x"] + x * cos + z * sin, 3), round(table["z"] - x * sin + z * cos, 3)


def aabb_overlaps(a: dict[str, float], b: dict[str, float], eps: float = COLLISION_EPS) -> bool:
    """Return True if two horizontal AABBs overlap strictly beyond tolerance `eps`."""
    return (
        a["min_x"] < b["max_x"] - eps
        and a["max_x"] > b["min_x"] + eps
        and a["min_z"] < b["max_z"] - eps
        and a["max_z"] > b["min_z"] + eps
    )


def get_building_floorplan(kernel: DistraKernel, building_id: str) -> dict[str, Any]:
    """Return persisted or default floorplan metrics for a BINA or SARAY node."""
    bnode = kernel.get_node(building_id)
    if bnode.node_type not in (NodeType.BINA, NodeType.SARAY):
        raise SpatialLayoutError(f"Kat planı yalnızca BINA veya SARAY düğümlerinde bulunur: {bnode.node_type.value}")

    saved = (bnode.metadata or {}).get("floorplan")
    if isinstance(saved, dict) and all(k in saved for k in ("min_x", "max_x", "min_z", "max_z")):
        min_x = float(saved["min_x"])
        max_x = float(saved["max_x"])
        min_z = float(saved["min_z"])
        max_z = float(saved["max_z"])
        wall_h = float(saved.get("wall_height", DEFAULT_WALL_HEIGHT))
        return {
            "min_x": round(min_x, 3),
            "max_x": round(max_x, 3),
            "min_z": round(min_z, 3),
            "max_z": round(max_z, 3),
            "width": round(max_x - min_x, 3),
            "depth": round(max_z - min_z, 3),
            "wall_height": round(wall_h, 3),
        }

    floors = kernel.list_children(building_id, NodeType.KAT)
    max_rooms = 1
    for fl in floors:
        rc = len(kernel.list_children(fl.id, NodeType.ODA))
        if rc > max_rooms:
            max_rooms = rc
    width = max(12.0, max_rooms * 4.8)
    depth = 8.8
    return {
        "min_x": round(-width / 2.0, 3),
        "max_x": round(width / 2.0, 3),
        "min_z": round(-depth / 2.0, 3),
        "max_z": round(depth / 2.0, 3),
        "width": round(width, 3),
        "depth": round(depth, 3),
        "wall_height": DEFAULT_WALL_HEIGHT,
    }


def room_shares(rooms: list[Node], widths: dict[str, float] | None = None) -> list[float]:
    """How the rooms of a floor divide its length, as parts of 1: by the `width` that each got when it was built.

    `widths` replaces what the rooms say. Without any width all are equal; one without a width gets an average one.
    """
    known = [(widths or {}).get(room.id, (room.metadata or {}).get("width")) for room in rooms]
    given = [float(w) for w in known if isinstance(w, int | float)]
    usual = sum(given) / len(given) if sum(given) > 0 else 1.0
    each = [float(w) if isinstance(w, int | float) and sum(given) > 0 else usual for w in known]
    return [w / sum(each) for w in each]


def get_room_bounds(
    kernel: DistraKernel,
    room_id: str,
    *,
    floorplan_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute room dimensions and center offsets within its parent building floorplan.

    The override may have `room_widths` (room id: metres) for a plan in which the walls between the rooms move too.
    """
    room = kernel.get_node(room_id)
    if room.node_type != NodeType.ODA or room.parent_id is None:
        raise SpatialLayoutError("Geçerli bir ODA düğümü gerekli.")

    floor = kernel.get_node(room.parent_id)
    if floor.node_type != NodeType.KAT or floor.parent_id is None:
        raise SpatialLayoutError("Oda bir KAT düğümüne bağlı olmalıdır.")

    building = kernel.get_node(floor.parent_id)
    floors = kernel.list_children(building.id, NodeType.KAT)
    floor_idx = next((i for i, f in enumerate(floors) if f.id == floor.id), 0)

    rooms = kernel.list_children(floor.id, NodeType.ODA)
    room_idx = next((i for i, r in enumerate(rooms) if r.id == room.id), 0)
    room_count = max(1, len(rooms))

    fp = floorplan_override or get_building_floorplan(kernel, building.id)
    shares = room_shares(rooms, fp.get("room_widths"))
    room_span = float(fp["width"]) * shares[room_idx]
    depth = float(fp["depth"])
    center_x = float(fp["min_x"]) + float(fp["width"]) * sum(shares[:room_idx]) + room_span / 2.0
    center_z = (float(fp["min_z"]) + float(fp["max_z"])) / 2.0
    half_w = room_span / 2.0
    half_d = depth / 2.0
    return {
        "room_id": room.id,
        "floor_id": floor.id,
        "building_id": building.id,
        "floor_index": floor_idx,
        "room_index": room_idx,
        "room_count": room_count,
        "width": round(room_span, 3),
        "depth": round(depth, 3),
        "half_w": round(half_w, 3),
        "half_d": round(half_d, 3),
        "center_x": round(center_x, 3),
        "center_z": round(center_z, 3),
        "min_x": round(-half_w, 3),
        "max_x": round(half_w, 3),
        "min_z": round(-half_d, 3),
        "max_z": round(half_d, 3),
        "wall_height": float(fp.get("wall_height", DEFAULT_WALL_HEIGHT)),
    }


def street_door(kernel: DistraKernel, building_id: str) -> dict[str, Any]:
    """The door to the street: its `room`, the part of the width of this room `at` which it is, from the left, and its `x` in the house.

    A house in which something was built keeps its door. Until then it follows from the names and the number of the rooms.
    """
    floors = kernel.list_children(building_id, NodeType.KAT)
    ground = kernel.list_children(floors[0].id, NodeType.ODA) if floors else []
    if not ground:
        plan = get_building_floorplan(kernel, building_id)
        return {"room": None, "at": 0.5, "x": round((plan["min_x"] + plan["max_x"]) / 2, 3)}
    kept = (kernel.get_node(building_id).metadata or {}).get("street_door") or {}
    room = next((r for r in ground if r.id == kept.get("room")), None)
    at = float(kept["at"]) if room else 0.5
    if room is None:
        room = next((r for r in ground if HALL.match(r.name)), None)
        at = 0.5 if room or len(ground) % 2 else 0.0
        room = room or ground[len(ground) // 2]
    bounds = get_room_bounds(kernel, room.id)
    return {"room": room.id, "at": at, "x": round(bounds["center_x"] + (2 * at - 1) * bounds["half_w"], 3)}


def door_between(left: dict[str, Any], right: dict[str, Any], kept: Any = None) -> tuple[float, bool]:
    """The door between two rooms with these layouts: see `find_door`. What is `kept` stands in the metadata of the right one."""
    beside: dict[str, list[Rect]] = {"floor": [], "wall": []}
    for layout, wall in ((left, float(left["bounds"]["half_w"])), (right, -float(right["bounds"]["half_w"]))):
        for it in layout["items"]:
            if it["surface"] in beside:
                box = item_aabb(it["x"] - wall, it["z"], it["width"], it["depth"], it["rot_y"])
                beside[it["surface"]].append((box["min_x"], box["max_x"], box["min_z"], box["max_z"]))
    return find_door(float(left["bounds"]["depth"]), beside["floor"], beside["wall"], kept)


def keep_doors(kernel: DistraKernel, room_id: str) -> None:
    """Before something leaves its place in a room: the doors stay where they are, also those that it kept from a better place."""
    if not kernel.has_node(room_id):
        return
    row = kernel.list_children(kernel.get_node(room_id).parent_id, NodeType.ODA)
    at = next(i for i, room in enumerate(row) if room.id == room_id)
    near = row[max(0, at - 1):at + 2]
    layouts = [get_room_layout(kernel, room.id) for room in near]
    for (left, right), room in zip(pairwise(layouts), near[1:], strict=True):
        spots = door_spots(float(left["bounds"]["depth"]))
        kept = (room.metadata or {}).get("door")
        spot, free = door_between(left, right, kept)
        if free and spot != (kept if kept in spots else spots[0]):
            kernel.update_node_metadata(room.id, {"door": spot})


def _desk_spots(bounds: dict[str, Any], count: int, width: float, depth: float) -> list[tuple[float, float]]:
    """Places for desks to which nobody has given one: side by side in the back of the room, with a way past them."""
    half_w, half_d = float(bounds["half_w"]), float(bounds["half_d"])
    room = 2 * (half_w - WALL_MARGIN)
    fitting = 1
    while (fitting + 1) * width + (fitting - 1) * DESK_GAP + AISLE <= room:
        fitting += 1
    rows = max(1, math.ceil(count / fitting))
    row = max(1, math.ceil(count / rows))
    first = -min(1.4, max(0.3, half_d - depth / 2.0 - WALL_MARGIN - 0.5))
    pitch = 0.0
    if rows > 1:  # one behind the other, with chairs between them and people at the cabinets behind the last one
        first = -max(0.3, half_d - 2.5)
        pitch = max(0.0, min(depth + 1.3, (half_d - 1.3 - depth / 2.0 - first) / (rows - 1)))
    spots = []
    for i in range(count):
        in_row = min(row, count - i // row * row)
        k = i % row
        x = (k - (in_row - 1) / 2.0) * (width + DESK_GAP)
        if half_w - (in_row * width + (in_row - 1) * DESK_GAP) / 2.0 < AISLE:
            # No way past both ends: half of them move to each wall and leave one in the middle.
            left = math.ceil(in_row / 2)
            x = -room / 2 + width / 2 + k * (width + DESK_GAP) if k < left else room / 2 - width / 2 - (in_row - 1 - k) * (width + DESK_GAP)
        spots.append((round(x, 3), round(first + i // row * pitch, 3)))
    return spots


def _find_non_overlapping_floor_spot(
    bounds: dict[str, Any],
    existing_boxes: list[dict[str, float]],
    width: float,
    depth: float,
    preferred_x: float,
    preferred_z: float,
) -> tuple[float, float]:
    """Clamp `(preferred_x, preferred_z)` inside walls and nudge if overlapping existing floor items."""
    half_w = float(bounds["half_w"])
    half_d = float(bounds["half_d"])
    min_x = -half_w + WALL_MARGIN + width / 2.0
    max_x = half_w - WALL_MARGIN - width / 2.0
    min_z = -half_d + WALL_MARGIN + depth / 2.0
    max_z = half_d - WALL_MARGIN - depth / 2.0
    if min_x > max_x:
        min_x = max_x = 0.0
    if min_z > max_z:
        min_z = max_z = 0.0

    def clamp(val: float, lo: float, hi: float) -> float:
        return round(max(lo, min(hi, val)), 3)

    cx = clamp(preferred_x, min_x, max_x)
    cz = clamp(preferred_z, min_z, max_z)

    offsets_x = [0.0, 0.8, -0.8, 1.5, -1.5, 2.2, -2.2]
    offsets_z = [0.0, 0.9, -0.9, 1.8, -1.8]
    for dz in offsets_z:
        for dx in offsets_x:
            tx = clamp(cx + dx, min_x, max_x)
            tz = clamp(cz + dz, min_z, max_z)
            box = item_aabb(tx, tz, width, depth, 0.0)
            if not any(aabb_overlaps(box, eb) for eb in existing_boxes):
                return tx, tz
    return cx, cz


def _own_spot(
    bounds: dict[str, Any], boxes: list[dict[str, float]], count: Mapping[str, int], kind: str, nth: int, width: float, depth: float
) -> tuple[float, float]:
    """Where the city puts the desk or cabinet number `nth` (from 0) of a room, as long as nobody has placed it.

    `count` tells how many of each kind are in the room, `boxes` where those that come before this one stand.
    """
    if kind == "masa":
        spot = _desk_spots(bounds, count["masa"], 1.8, 1.0)[nth]
    else:
        spot = (1.4 if count["masa"] else (nth - (count["dolap"] - 1) / 2.0) * 1.6,
                -float(bounds["half_d"]) + depth / 2.0 + WALL_MARGIN + 0.1)
    return _find_non_overlapping_floor_spot(bounds, boxes, width, depth, *spot)


def get_room_layout(
    kernel: DistraKernel,
    room_id: str,
    *,
    floorplan_override: dict[str, Any] | None = None,
    decor_map: dict[str, list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """Collect normalized layout entries for all desks, cabinets, tabletop docs, and decor in a room.

    `explicit_placement`: somebody has chosen the place. `kept`: nobody has, but the city keeps a desk or cabinet there
    because its own place was taken when the walls moved or another desk came or went: see `carry_items`.
    """
    bounds = get_room_bounds(kernel, room_id, floorplan_override=floorplan_override)
    children = kernel.list_children(room_id)
    raw_masas = [c for c in children if c.node_type == NodeType.MASA]
    raw_dolaps = [c for c in children if c.node_type == NodeType.DOLAP]

    count = {"masa": len(raw_masas), "dolap": len(raw_dolaps)}
    floor_boxes: list[dict[str, float]] = []
    masas_out: list[dict[str, Any]] = []
    dolaps_out: list[dict[str, Any]] = []
    evraks_out: list[dict[str, Any]] = []
    decor_out: list[dict[str, Any]] = []

    for idx, node in enumerate(raw_masas):
        pl = (node.metadata or {}).get("placement")
        has_saved = isinstance(pl, dict) and "x" in pl and "z" in pl
        kept = isinstance(pl, dict) and bool(pl.get("kept"))
        model_id = (pl.get("model_id") if isinstance(pl, dict) else None) or "masa-yonetici"
        spec = resolve_geometry_spec("masa", model_id)
        w = float(spec["width"])
        d = float(spec["depth"])
        h = float(spec["height"])
        material = (pl.get("material") if isinstance(pl, dict) else None) or spec["default_material"]
        rot_y = float(pl.get("rot_y", 0.0)) if isinstance(pl, dict) else 0.0

        if has_saved:
            px = round(float(pl["x"]), 3)
            py = round(float(pl.get("y", 0.0)), 3)
            pz = round(float(pl["z"]), 3)
        else:
            px, pz = _own_spot(bounds, floor_boxes, count, "masa", idx, w, d)
            py = 0.0

        floor_boxes.append(item_aabb(px, pz, w, d, rot_y))
        masas_out.append({
            "id": node.id,
            "kind": "masa",
            "name": node.name,
            "model_id": spec["model_id"],
            "material": material,
            "surface": "floor",
            "supports_tabletop": True,
            "support_id": None,
            "x": px,
            "y": py,
            "z": pz,
            "rot_y": rot_y,
            "width": w,
            "depth": d,
            "height": h,
            "explicit_placement": has_saved and not kept,
            **({"kept": True} if kept else {}),
        })

    for idx, node in enumerate(raw_dolaps):
        pl = (node.metadata or {}).get("placement")
        has_saved = isinstance(pl, dict) and "x" in pl and "z" in pl
        kept = isinstance(pl, dict) and bool(pl.get("kept"))
        model_id = (pl.get("model_id") if isinstance(pl, dict) else None) or "dolap-arsiv"
        spec = resolve_geometry_spec("dolap", model_id)
        w = float(spec["width"])
        d = float(spec["depth"])
        h = float(spec["height"])
        material = (pl.get("material") if isinstance(pl, dict) else None) or spec["default_material"]
        rot_y = float(pl.get("rot_y", 0.0)) if isinstance(pl, dict) else 0.0

        if has_saved:
            px = round(float(pl["x"]), 3)
            py = round(float(pl.get("y", 0.0)), 3)
            pz = round(float(pl["z"]), 3)
        else:
            px, pz = _own_spot(bounds, floor_boxes, count, "dolap", idx, w, d)
            py = 0.0

        floor_boxes.append(item_aabb(px, pz, w, d, rot_y))
        dolaps_out.append({
            "id": node.id,
            "kind": "dolap",
            "name": node.name,
            "model_id": spec["model_id"],
            "material": material,
            "surface": "floor",
            "supports_tabletop": False,
            "support_id": None,
            "x": px,
            "y": py,
            "z": pz,
            "rot_y": rot_y,
            "width": w,
            "depth": d,
            "height": h,
            "explicit_placement": has_saved and not kept,
            **({"kept": True} if kept else {}),
        })

    # Collect tabletop evraks positioned on desks
    for desk in masas_out:
        desk_evraks = kernel.list_children(desk["id"], NodeType.EVRAK)
        for ei, ev in enumerate(desk_evraks):
            pl = (ev.metadata or {}).get("placement")
            # A place on another desk, from which the paper was moved in the terminal or handed over, means nothing here.
            has_saved = isinstance(pl, dict) and "x" in pl and "z" in pl and (pl.get("support_id") or desk["id"]) == desk["id"]
            spec = resolve_geometry_spec("evrak", (pl or {}).get("model_id") or paper_model_id(ev.metadata or {}))
            if has_saved:
                ex = round(float(pl["x"]), 3)
                ey = round(float(pl.get("y", desk["height"])), 3)
                ez = round(float(pl["z"]), 3)
                erot = float(pl.get("rot_y", 0.0))
            else:
                ex, ez = _to_room(desk, ((ei % 3) - 1) * 0.42, 0.14 if ei < 3 else -0.18)
                ey = round(desk["height"], 3)
                erot = desk["rot_y"]
            evraks_out.append({
                "id": ev.id,
                "kind": "evrak",
                "name": ev.name,
                "model_id": spec["model_id"],
                "material": (pl or {}).get("material") or spec["default_material"],
                "surface": "tabletop",
                "supports_tabletop": False,
                "support_id": desk["id"],
                "x": ex,
                "y": ey,
                "z": ez,
                "rot_y": erot,
                "width": float(spec["width"]),
                "depth": float(spec["depth"]),
                "height": float(spec["height"]),
                "explicit_placement": has_saved,
                **({"zarf_yuzu": (ev.metadata or {})["zarf_yuzu"]} if (ev.metadata or {}).get("zarf_yuzu") else {}),
            })

    resolved_decor = decor_map if decor_map is not None else load_decor(kernel.root_dir)
    for di, dec in enumerate(resolved_decor.get(room_id, [])):
        item_type = str(dec.get("model_id") or dec.get("type") or "bitki")
        spec = resolve_geometry_spec(item_type, item_type)
        decor_out.append({
            "id": str(dec.get("id") or f"dec-{di + 1}"),
            "kind": "decor",
            "type": str(dec.get("type") or item_type),
            "name": str(dec.get("label") or item_type),
            "model_id": spec["model_id"],
            "material": str(dec.get("material") or spec["default_material"]),
            "surface": str(dec.get("surface") or spec["surface"]),
            "supports_tabletop": bool(spec.get("supports_tabletop", False)),
            "support_id": dec.get("support_id"),
            "x": round(float(dec.get("x", 0.0)), 3),
            "y": round(float(dec.get("y", 0.0)), 3),
            "z": round(float(dec.get("z", 0.0)), 3),
            "rot_y": float(dec.get("rot_y", 0.0)),
            "width": float(spec["width"]),
            "depth": float(spec["depth"]),
            "height": float(spec["height"]),
            "explicit_placement": True,
            **({"pano": _task_board_summary(kernel, str(dec.get("id") or ""))} if spec["model_id"] == "gorev-panosu" else {}),
        })

    all_items = masas_out + dolaps_out + evraks_out + decor_out
    return {
        "bounds": bounds,
        "items": all_items,
        "masas": masas_out,
        "dolaps": dolaps_out,
        "evraks": evraks_out,
        "decor": decor_out,
    }


def _supports_for_room(layout: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {
        it["id"]: it
        for it in layout["items"]
        if it.get("supports_tabletop")
    }


def _check_item_against_room(
    *,
    item_kind: str,
    bounds: dict[str, Any],
    other_items: list[dict[str, Any]],
    supports: dict[str, dict[str, Any]],
    x: float,
    y: float,
    z: float,
    rot_y: float,
    spec: dict[str, Any],
    item_id: str | None = None,
    support_id: str | None = None,
    auto_support: bool = False,
) -> dict[str, Any]:
    surface = str(spec["surface"])
    w = float(spec["width"])
    d = float(spec["depth"])
    h = float(spec["height"])
    half_w = float(bounds["half_w"])
    half_d = float(bounds["half_d"])
    wall_h = float(bounds["wall_height"])

    if surface == "floor":
        if support_id:
            raise SpatialSurfaceError("Zemin eşyası bir masa üzerine yerleştirilemez.")
        snapped_y = 0.0
        box = item_aabb(x, z, w, d, rot_y)
        in_min_x = -half_w + WALL_MARGIN
        in_max_x = half_w - WALL_MARGIN
        in_min_z = -half_d + WALL_MARGIN
        in_max_z = half_d - WALL_MARGIN
        if (
            box["min_x"] < in_min_x - 1e-4
            or box["max_x"] > in_max_x + 1e-4
            or box["min_z"] < in_min_z - 1e-4
            or box["max_z"] > in_max_z + 1e-4
        ):
            raise SpatialBoundsError("Eşya oda duvar sınırları dışına taşamaz.")

        for other in other_items:
            if other["id"] == item_id or other.get("surface") != "floor":
                continue
            obox = item_aabb(other["x"], other["z"], other["width"], other["depth"], other["rot_y"])
            if aabb_overlaps(box, obox):
                raise _taken(other, "duruyor")
        return {
            "valid": True,
            "surface": "floor",
            "x": round(float(x), 3),
            "y": snapped_y,
            "z": round(float(z), 3),
            "rot_y": float(rot_y) % 360.0,
            "support_id": None,
            "width": w,
            "depth": d,
            "height": h,
        }

    if surface == "wall":
        if support_id:
            raise SpatialSurfaceError("Duvar eşyası masa yüzeyine yerleştirilemez.")
        near_wall = (
            abs(abs(x) - half_w) <= 0.55
            or abs(abs(z) - half_d) <= 0.55
        )
        if not near_wall or abs(x) > half_w + 0.15 or abs(z) > half_d + 0.15:
            raise SpatialBoundsError("Duvar eşyası odanın bir duvarına yaslı olmalıdır.")
        if y < 0.4 or y > wall_h - 0.35:
            raise SpatialBoundsError(f"Duvar eşyası yüksekliği 0.4m ile {wall_h - 0.35:.1f}m arasında olmalıdır.")
        box = item_aabb(x, z, w, d, rot_y)
        for other in other_items:
            if other["id"] == item_id or other.get("surface") != "wall":
                continue
            if abs(float(other["y"]) - float(y)) < max(h, float(other["height"])) * 0.7:
                obox = item_aabb(other["x"], other["z"], other["width"], other["depth"], other["rot_y"])
                if aabb_overlaps(box, obox):
                    raise _taken(other, "asılı")
        return {
            "valid": True,
            "surface": "wall",
            "x": round(float(x), 3),
            "y": round(float(y), 3),
            "z": round(float(z), 3),
            "rot_y": float(rot_y) % 360.0,
            "support_id": None,
            "width": w,
            "depth": d,
            "height": h,
        }

    if surface == "tabletop":
        sup: dict[str, Any] | None = None
        if item_kind == "evrak":  # it belongs to a desk, and tables that are decor are none
            supports = {key: table for key, table in supports.items() if table["kind"] == "masa"}
            if support_id and support_id not in supports:
                raise SpatialSurfaceError("Belgeler bir çalışma masasının üstüne konur.")
        if support_id:
            sup = supports.get(support_id)
            if sup is None:
                raise SpatialSurfaceError("Seçilen yüzey bu nesneyi desteklemiyor.")
        elif auto_support:
            for cand in supports.values():
                u, v = _from_table(cand, x, z)
                if cand["id"] != item_id and abs(u) <= cand["width"] / 2 and abs(v) <= cand["depth"] / 2:
                    sup = cand
                    break
        if sup is None:
            raise SpatialSurfaceError(
                "Masaüstü eşyası doğrudan zemine bırakılamaz; uygun bir masa yüzeyi seçin."
            )

        # As seen from the table: a thing that has a place there keeps it however the table is turned.
        table = sup

        def on_top(px: float, pz: float, width: float, depth: float, turn: float) -> dict[str, float]:
            return item_aabb(*_from_table(table, px, pz), width, depth, turn - table["rot_y"])

        box = on_top(x, z, w, d, rot_y)
        edge_x, edge_z = table["width"] / 2 + 0.02, table["depth"] / 2 + 0.02
        if box["min_x"] < -edge_x or box["max_x"] > edge_x or box["min_z"] < -edge_z or box["max_z"] > edge_z:
            raise SpatialBoundsError("Masaüstü nesnesi masa sınırlarının dışına taşamaz.")

        for other in other_items:
            if other["id"] == item_id or other.get("surface") != "tabletop":
                continue
            if other.get("support_id") != table["id"]:
                continue
            if aabb_overlaps(box, on_top(other["x"], other["z"], other["width"], other["depth"], other["rot_y"])):
                raise _taken(other, "duruyor")

        snapped_y = round(float(table["height"]), 3)
        return {
            "valid": True,
            "surface": "tabletop",
            "x": round(float(x), 3),
            "y": snapped_y,
            "z": round(float(z), 3),
            "rot_y": float(rot_y) % 360.0,
            "support_id": table["id"],
            "width": w,
            "depth": d,
            "height": h,
        }

    raise SpatialSurfaceError(f"Bilinmeyen yüzey türü: {surface}")


def validate_item_placement(
    kernel: DistraKernel,
    *,
    item_kind: str,
    target_room_id: str,
    x: float,
    y: float,
    z: float,
    rot_y: float = 0.0,
    model_id: str | None = None,
    item_id: str | None = None,
    support_id: str | None = None,
    auto_support: bool = False,
    floorplan_override: dict[str, Any] | None = None,
    actor: str | None = None,
) -> dict[str, Any]:
    """Validate whether placing or moving an item into `target_room_id` satisfies bounds, surface, and collision rules.

    With an `actor` also whether this person may do it.
    """
    if actor is not None:
        _check_rights(kernel, actor, item_kind, item_id, target_room_id)
    resolved_model = model_id
    if resolved_model is None and item_id is not None:
        if item_kind in ("masa", "dolap", "evrak"):
            node = kernel.get_node(item_id)
            pl = (node.metadata or {}).get("placement")
            if isinstance(pl, dict) and pl.get("model_id"):
                resolved_model = str(pl["model_id"])
        elif item_kind == "decor":
            for dec in load_decor(kernel.root_dir).get(target_room_id, []):
                if dec.get("id") == item_id:
                    resolved_model = str(dec.get("model_id") or dec.get("type"))
                    break

    spec = resolve_geometry_spec(item_kind, resolved_model)
    layout = get_room_layout(kernel, target_room_id, floorplan_override=floorplan_override)
    bounds = layout["bounds"]
    supports = _supports_for_room(layout)
    place = _check_item_against_room(
        item_kind=item_kind,
        bounds=bounds,
        other_items=layout["items"],
        supports=supports,
        x=float(x),
        y=float(y),
        z=float(z),
        rot_y=float(rot_y),
        spec=spec,
        item_id=item_id,
        support_id=support_id,
        auto_support=auto_support,
    )
    if item_kind == "evrak" and item_id is not None:
        _check_name(kernel, kernel.get_node(item_id), place["support_id"])
    return place


def _check_rights(kernel: DistraKernel, actor: str, item_kind: str, item_id: str | None, room_id: str) -> None:
    """May this person bring a thing, or with an id this one, into a room? Decor belongs to those who may change its room."""
    if not kernel.strict_acl:
        return
    kernel.require_write_access(actor, room_id)
    if item_id is not None:
        kernel.require_write_access(actor, _find_decor(load_decor(kernel.root_dir), item_id)[0] if item_kind == "decor" else item_id)


def _check_name(kernel: DistraKernel, paper: Node, desk_id: str) -> None:
    if desk_id != paper.parent_id and kernel.get_child_by_name(desk_id, paper.name, NodeType.EVRAK):
        raise SpatialCollisionError(f"Bu masada “{paper.name}” adında bir belge zaten var.")


def validate_floorplan_resize(
    kernel: DistraKernel,
    building_id: str,
    *,
    min_x: float,
    max_x: float,
    min_z: float,
    max_z: float,
) -> dict[str, Any]:
    """Check whether resizing a building's outer corner coordinates keeps rooms and existing items valid."""
    bnode = kernel.get_node(building_id)
    if bnode.node_type not in (NodeType.BINA, NodeType.SARAY):
        raise SpatialLayoutError("Kat planı yalnızca BINA veya SARAY için düzenlenebilir.")

    width = round(float(max_x) - float(min_x), 3)
    depth = round(float(max_z) - float(min_z), 3)
    fp = {
        "min_x": round(float(min_x), 3),
        "max_x": round(float(max_x), 3),
        "min_z": round(float(min_z), 3),
        "max_z": round(float(max_z), 3),
        "width": width,
        "depth": depth,
        "wall_height": DEFAULT_WALL_HEIGHT,
    }

    if width < MIN_BUILDING_WIDTH or width > MAX_BUILDING_WIDTH:
        return {
            "valid": False,
            "reason": f"Bina genişliği {MIN_BUILDING_WIDTH}m - {MAX_BUILDING_WIDTH}m arasında olmalıdır (şu an {width}m).",
            "floorplan": fp,
        }
    if depth < MIN_BUILDING_DEPTH or depth > MAX_BUILDING_DEPTH:
        return {
            "valid": False,
            "reason": f"Bina derinliği {MIN_BUILDING_DEPTH}m - {MAX_BUILDING_DEPTH}m arasında olmalıdır (şu an {depth}m).",
            "floorplan": fp,
        }
    floors = kernel.list_children(building_id, NodeType.KAT)
    side = beyond_plot(fp["min_x"], fp["max_x"], len(floors))
    was = get_building_floorplan(kernel, building_id)
    # There are the neighbours, or the street. A house that stands there already may still get deeper.
    if side is not None and (fp["min_x"], fp["max_x"]) != (was["min_x"], was["max_x"]):
        return {
            "valid": False,
            "reason": f"Bina {side} tarafta arsasının dışına taşıyor. Diğer tarafa doğru büyütebilirsiniz.",
            "floorplan": fp,
        }

    decor_map = load_decor(kernel.root_dir)
    adjustments: dict[str, list[dict[str, Any]]] = {"nodes": [], "decor": []}
    for fl in floors:
        rooms = kernel.list_children(fl.id, NodeType.ODA)
        narrowest = width * min(room_shares(rooms), default=1.0)
        if narrowest < MIN_ROOM_WIDTH:
            return {
                "valid": False,
                "reason": f"{fl.name} katında oda genişliği en az {MIN_ROOM_WIDTH}m olmalıdır (şu an {narrowest:.2f}m).",
                "floorplan": fp,
            }
        for rm in rooms:
            old_layout = get_room_layout(kernel, rm.id, decor_map=decor_map)
            old_b, new_b = old_layout["bounds"], get_room_bounds(kernel, rm.id, floorplan_override=fp)
            plan = carry_items(old_layout, new_b, old_b["center_x"] - new_b["center_x"], old_b["center_z"] - new_b["center_z"])
            try:
                if _walls_come_closer(old_b, new_b):
                    check_carried(rm.name, old_layout, plan)
            except SpatialLayoutError as exc:
                return {"valid": False, "reason": str(exc), "floorplan": fp}
            adjustments["nodes"].extend(plan["node_adjustments"])
            adjustments["decor"].extend(plan["decor_adjustments"])

    return {"valid": True, "reason": "Geçerli plan.", "floorplan": fp, "adjustments": adjustments}


def _walls_come_closer(old: dict[str, Any], new: dict[str, Any]) -> bool:
    """Whether a wall moves into the room, seen from the middle of the building. Otherwise everything keeps its place."""
    return any(
        new[f"center_{axis}"] + new[f"min_{axis}"] > old[f"center_{axis}"] + old[f"min_{axis}"] + 1e-6
        or new[f"center_{axis}"] + new[f"max_{axis}"] < old[f"center_{axis}"] + old[f"max_{axis}"] - 1e-6
        for axis in ("x", "z")
    )


def check_carried(room_name: str, old_layout: dict[str, Any], plan: dict[str, Any]) -> None:
    """Raise if something has no place in a room after `carry_items`, and say what it is. What stood wrong before keeps no wall away."""
    problems = list(misplaced(plan))
    before = _wrong(old_layout) if problems else set()
    for item, problem in problems:
        if (item["id"], str(problem)) not in before:
            raise type(problem)(f"{room_name} / {_called(item)}: {problem}") from problem


def misplaced(plan: dict[str, Any]) -> Iterator[tuple[dict[str, Any], SpatialLayoutError]]:
    """The things that must not stand where they stand in the answer of `carry_items`, with the reason."""
    items = plan["items"]
    supports = {it["id"]: it for it in items if it.get("supports_tabletop")}
    for item in items:
        if not item.get("_validate"):
            continue
        try:
            _check_item_against_room(
                item_kind=item["kind"],
                bounds=plan["bounds"],
                other_items=items,
                supports=supports,
                x=float(item["x"]),
                y=float(item["y"]),
                z=float(item["z"]),
                rot_y=float(item["rot_y"]),
                spec=resolve_geometry_spec(item["kind"], item.get("model_id")),
                item_id=item["id"],
                support_id=item.get("support_id"),
            )
        except SpatialLayoutError as exc:
            yield item, exc


def _wrong(layout: dict[str, Any]) -> set[tuple[str, str]]:
    """The things on the floor that must not stand where they stand, each with the reason."""
    floor = [{**it, "_validate": it["surface"] == "floor"} for it in layout["items"]]
    return {(it["id"], str(problem)) for it, problem in misplaced({**layout, "items": floor})}


def carry_items(old_layout: dict[str, Any], new_b: dict[str, Any], shift_x: float, shift_z: float = 0.0) -> dict[str, Any]:
    """Where the things of a room stand after its walls have moved, so that they stay where they were (#27).

    Desks and cabinets that nobody has placed find a new place by themselves. If something would stand in the way of
    something else then, they stay, too: the city keeps them there as long as they can stay, or until the walls are back
    and that is their own place again. Nothing is persisted here.
    """
    laid_out = {it["id"] for it in old_layout["items"] if it["kind"] in ("masa", "dolap") and not it["explicit_placement"]}
    kept = {it["id"] for it in old_layout["items"] if it.get("kept")}
    plan = _carry_items(old_layout, new_b, shift_x, shift_z, kept)
    wrong = _wrong(plan)
    if not wrong or wrong <= (before := _wrong(old_layout)):
        return plan
    all_stay = _carry_items(old_layout, new_b, shift_x, shift_z, laid_out)
    if _wrong(all_stay) <= before or not _walls_come_closer(old_layout["bounds"], new_b):
        return all_stay
    return _carry_items(old_layout, new_b, shift_x, shift_z, set()) if kept else plan


def _carry_items(old_layout: dict[str, Any], new_b: dict[str, Any], shift_x: float, shift_z: float, stay: set[str]) -> dict[str, Any]:
    """`carry_items` if of the desks and cabinets that nobody has placed these `stay` and the others find a new place.

    Items are stored relative to the room centre. When a single wall is dragged the centre
    shifts, so explicit items (and auto-placed desks carrying explicit tabletop items) are
    translated by `shift_x` and `shift_z`, the way of the old centre seen from the new one.
    Wall-mounted items follow the wall they hang on.
    """
    room_id = old_layout["bounds"]["room_id"]
    old_b = old_layout["bounds"]
    shift_x, shift_z = round(shift_x, 3), round(shift_z, 3)
    shifted = abs(shift_x) > 1e-9 or abs(shift_z) > 1e-9

    pinned_desks: set[str] = set()
    for it in old_layout["items"]:
        if it.get("surface") == "tabletop" and it.get("explicit_placement") and it.get("support_id"):
            pinned_desks.add(str(it["support_id"]))

    items: list[dict[str, Any]] = []
    node_adj: list[dict[str, Any]] = []
    decor_adj: list[dict[str, Any]] = []
    desk_pos: dict[str, tuple[float, float, float, float]] = {}

    def _record(item: dict[str, Any], force: bool = False) -> None:
        if not (shifted or force):
            return
        if item["kind"] == "decor":
            decor_adj.append({"room_id": room_id, "id": item["id"], "x": item["x"], "y": item["y"], "z": item["z"]})
        else:
            node_adj.append({
                "id": item["id"],
                "kind": item["kind"],
                "placement": {
                    "model_id": item["model_id"],
                    "material": item["material"],
                    "surface": item["surface"],
                    "x": item["x"],
                    "y": item["y"],
                    "z": item["z"],
                    "rot_y": item["rot_y"],
                    "support_id": item.get("support_id") if item["kind"] == "evrak" else None,
                    **({"kept": True} if item.get("kept") else {}),
                },
            })

    # Floor items first (desks must be resolved before their tabletop items)
    count = Counter(it["kind"] for it in old_layout["items"])
    before: list[dict[str, float]] = []  # desks and cabinets, in the order of `get_room_layout`
    nth: Counter[str] = Counter()
    for old in old_layout["items"]:
        if old.get("surface") != "floor":
            continue
        it = {**old, "x": round(float(old["x"]) + shift_x, 3), "z": round(float(old["z"]) + shift_z, 3), "_validate": True}
        if it.get("explicit_placement"):
            _record(it)
        elif it["id"] in pinned_desks:
            it.pop("kept", None)
            _record(it, force=True)
        else:
            own = _own_spot(new_b, before, count, it["kind"], nth[it["kind"]], it["width"], it["depth"])
            if it["id"] in stay and math.dist(own, (it["x"], it["z"])) > SAME_PLACE:
                it["kept"] = True
                _record(it, force=not old.get("kept"))
            else:
                it["x"], it["z"], it["_validate"] = *own, False
                if it.pop("kept", False):
                    node_adj.append({"id": it["id"], "kind": it["kind"], "placement": {key: it[key] for key in ("model_id", "material")}})
        if it["kind"] in ("masa", "dolap"):
            before.append(item_aabb(it["x"], it["z"], it["width"], it["depth"], it["rot_y"]))
            nth[it["kind"]] += 1
        if it["kind"] == "masa":
            desk_pos[it["id"]] = (float(old["x"]), float(old["z"]), float(it["x"]), float(it["z"]))
        items.append(it)

    for old in old_layout["items"]:
        surface = old.get("surface")
        if surface == "floor":
            continue
        it = dict(old)
        if surface == "tabletop":
            sup = desk_pos.get(str(old.get("support_id") or ""))
            if sup is not None:
                dx, dz = sup[2] - sup[0], sup[3] - sup[1]
            else:
                dx, dz = shift_x, shift_z
            it["x"] = round(float(old["x"]) + dx, 3)
            it["z"] = round(float(old["z"]) + dz, 3)
            if old.get("explicit_placement"):
                it["_validate"] = True
                if abs(dx) > 1e-9 or abs(dz) > 1e-9:
                    _record(it, force=True)
            else:
                it["_validate"] = False
        elif surface == "wall":
            ohw, ohd = float(old_b["half_w"]), float(old_b["half_d"])
            nhw, nhd = float(new_b["half_w"]), float(new_b["half_d"])
            ox, oz = float(old["x"]), float(old["z"])
            nx, nz = ox + shift_x, oz + shift_z
            if abs(ox + ohw) <= AT_WALL:
                nx = -nhw + (ox + ohw)
            elif abs(ox - ohw) <= AT_WALL:
                nx = nhw + (ox - ohw)
            if abs(oz + ohd) <= AT_WALL:
                nz = -nhd + (oz + ohd)
            elif abs(oz - ohd) <= AT_WALL:
                nz = nhd + (oz - ohd)
            it["x"], it["z"] = round(nx, 3), round(nz, 3)
            it["_validate"] = True
            if abs(it["x"] - ox) > 1e-9 or abs(it["z"] - oz) > 1e-9:
                _record(it, force=True)
        else:
            it["_validate"] = True
        items.append(it)

    return {
        "bounds": new_b,
        "items": items,
        "node_adjustments": node_adj,
        "decor_adjustments": decor_adj,
    }


@_one_step
def update_building_floorplan(
    kernel: DistraKernel,
    building_id: str,
    *,
    actor: str,
    min_x: float,
    max_x: float,
    min_z: float,
    max_z: float,
) -> dict[str, Any]:
    """Validate and persist a resized floorplan on a BINA or SARAY node."""
    from .construction import require_builder

    require_builder(kernel, actor, building_id)
    check = validate_floorplan_resize(
        kernel,
        building_id,
        min_x=min_x,
        max_x=max_x,
        min_z=min_z,
        max_z=max_z,
    )
    if not check["valid"]:
        raise SpatialBoundsError(check["reason"])

    fp = check["floorplan"]
    kernel.update_node_metadata(building_id, {"floorplan": fp}, actor=actor, merge=True)
    save_adjustments(kernel, check["adjustments"], actor=actor)
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(  # noqa: SLF001
            conn,
            actor,
            "layout_resize_building",
            building_id,
            f"width={fp['width']} depth={fp['depth']}",
        )
    return fp


@_one_step
def pull_walls(
    kernel: DistraKernel, building_id: str, by: Mapping[str, float], *, actor: str, request_id: str | None = None
) -> dict[str, Any]:
    """Move the outer walls that are named in `by` (min_x, max_x, min_z, max_z) by so many metres.

    They move from where they stand now, and the others stay: what somebody else has pulled in the meantime is kept.
    Who has not got an answer sends the request again, with the same `request_id`: then no wall moves a second time.
    """
    plan = get_building_floorplan(kernel, building_id)
    done = (kernel.get_node(building_id).metadata or {}).get("pulls") or []
    if request_id is not None and request_id in done:
        return plan
    plan = update_building_floorplan(
        kernel, building_id, actor=actor, **{wall: plan[wall] + by.get(wall, 0.0) for wall in ("min_x", "max_x", "min_z", "max_z")})
    if request_id is not None:
        kernel.update_node_metadata(building_id, {"pulls": [*done, request_id][-LAST_PULLS:]}, actor=actor)
    return plan


def save_adjustments(kernel: DistraKernel, adjustments: dict[str, list[dict[str, Any]]], *, actor: str) -> None:
    """Write down the new places from `carry_items`."""
    for nadj in adjustments["nodes"]:
        kernel.update_node_metadata(nadj["id"], {"placement": nadj["placement"]}, actor=actor, merge=True)
    moved = {(d["room_id"], d["id"]): d for d in adjustments["decor"]}
    if moved:
        with decor_changes(kernel) as decor:
            for rid, entries in decor.items():
                for entry in entries:
                    if new := moved.get((rid, str(entry.get("id") or ""))):
                        entry.update(x=new["x"], y=new["y"], z=new["z"])


def _find_decor(decor: dict[str, list[dict[str, Any]]], item_id: str) -> tuple[str, dict[str, Any]]:
    """The room of a piece of decor, and what is known about it."""
    for room_id, entries in decor.items():
        for entry in entries:
            if entry.get("id") == item_id:
                return room_id, entry
    raise SpatialUnknownError("Bu eşya artık burada değil.")


def in_use(kernel: DistraKernel, item_id: str, entries: list[dict[str, Any]]) -> bool:
    """Does something stand on a piece of decor, or does a task board have cards? entries: all decor of its room."""
    from .gorev_panosu import kart_sayisi

    return any(entry.get("support_id") == item_id for entry in entries) or kart_sayisi(kernel, [item_id]) > 0


@_one_step
def remove_decor(kernel: DistraKernel, item_id: str, *, actor: str, only_empty: bool = False) -> dict[str, Any]:
    """Take a piece of decor out of its room, with what stands on it. Desks, cabinets and documents are nodes to delete.

    only_empty: for people who take back that they have placed it; not if somebody uses it already.
    """
    keep_doors(kernel, _find_decor(load_decor(kernel.root_dir), item_id)[0])
    with decor_changes(kernel) as decor:
        room_id, entry = _find_decor(decor, item_id)
        if kernel.strict_acl:
            kernel.require_write_access(actor, room_id)
        if only_empty and in_use(kernel, item_id, decor[room_id]):
            raise SpatialLayoutError(f"“{entry.get('label') or item_id}” artık boş değil.")
        decor[room_id] = [other for other in decor[room_id] if other is not entry and other.get("support_id") != item_id]
        with kernel._tx() as conn:  # noqa: SLF001
            kernel._audit(conn, actor, "layout_remove_item", room_id, f"decor={entry.get('model_id')} id={item_id}")  # noqa: SLF001
    return {**entry, "kind": "decor", "room_id": room_id}


@_one_step
def move_item(
    kernel: DistraKernel,
    *,
    item_kind: str,
    item_id: str,
    target_room_id: str,
    x: float,
    y: float,
    z: float,
    rot_y: float = 0.0,
    support_id: str | None = None,
    auto_support: bool = False,
    name: str | None = None,
    laid_out: bool = False,
    actor: str = "egemen",
) -> dict[str, Any]:
    """Move, rotate, or re-room an item while preserving ID/contents and enforcing placement rules.

    What somebody has put on a table goes with it and keeps its place there.

    `name` and `laid_out` take a move back: the name that a desk or cabinet had before it came into a room where it was
    taken, and that nobody had chosen the place of this desk, cabinet or document: the city finds it by itself again.
    """
    if item_kind not in ("masa", "dolap", "evrak", "decor"):
        raise SpatialLayoutError(f"Desteklenmeyen eşya türü: {item_kind}")
    _check_rights(kernel, actor, item_kind, item_id, target_room_id)

    src_room_id: str | None = None
    existing_model: str | None = None
    existing_material: str | None = None

    if item_kind in ("masa", "dolap", "evrak"):
        node = kernel.get_node(item_id)
        old_pl = (node.metadata or {}).get("placement")
        if isinstance(old_pl, dict):
            existing_model = old_pl.get("model_id")
            existing_material = old_pl.get("material")
        if item_kind in ("masa", "dolap"):
            src_room_id = node.parent_id
    else:
        src_room_id, entry = _find_decor(load_decor(kernel.root_dir), item_id)
        existing_model = str(entry.get("model_id") or entry.get("type") or "bitki")

    if item_kind == "evrak":
        if laid_out and support_id:
            desk = kernel.get_node(support_id)
            if desk.parent_id != target_room_id or desk.node_type != NodeType.MASA:
                raise SpatialUnknownError("Bu masa artık burada değil.")
            _check_name(kernel, node, support_id)
            if node.parent_id != support_id:
                kernel.move_node(item_id, support_id)
            return _forget_place(kernel, item_id, actor) | {"kind": "evrak", "room_id": target_room_id}
    else:
        keep_doors(kernel, str(src_room_id))

    def check() -> dict[str, Any]:
        return validate_item_placement(
            kernel,
            item_kind=item_kind,
            target_room_id=target_room_id,
            x=x,
            y=y,
            z=z,
            rot_y=rot_y,
            model_id=existing_model,
            item_id=item_id,
            support_id=support_id,
            auto_support=auto_support,
        )

    before = get_room_layout(kernel, src_room_id)["items"] if src_room_id else []
    # The desks that nobody has placed make room again for one that comes back: only then can be seen whether its place is free.
    comes_back = name is not None and item_kind in ("masa", "dolap")
    validated = {"surface": "floor", "x": round(x, 3), "y": 0.0, "z": round(z, 3), "rot_y": rot_y % 360.0} if comes_back else check()

    if item_kind in ("masa", "dolap"):
        spec = resolve_geometry_spec(item_kind, existing_model)
        stood = {target_room_id: get_room_layout(kernel, target_room_id)["items"], str(src_room_id): before}
        if node.parent_id != target_room_id:
            called = name or node.name
            if kernel.get_child_by_name(target_room_id, called, node.node_type):
                called = _unique_child_name(kernel, target_room_id, node.node_type, spec["model_id"] if node.name == "main" else node.name)
            kernel.move_node(item_id, target_room_id, name=called)
        placement = {
            "model_id": existing_model or spec["model_id"],
            "material": existing_material or spec["default_material"],
            "surface": validated["surface"],
            "x": validated["x"],
            "y": validated["y"],
            "z": validated["z"],
            "rot_y": validated["rot_y"],
            "support_id": None,
        }
        kernel.update_node_metadata(item_id, {"placement": placement}, actor=actor, merge=True)
        find_places(kernel, stood)
        if comes_back:
            validated = check()
        loaded = _take_along(kernel, before, item_id, validated, target_room_id, actor)
        with kernel._tx() as conn:  # noqa: SLF001
            kernel._audit(  # noqa: SLF001
                conn,
                actor,
                "layout_move_item",
                item_id,
                f"kind={item_kind} room={target_room_id} x={validated['x']} z={validated['z']}",
            )
        if laid_out and not loaded:  # else the desk has to stay with what lies on it, see `_keep_place`
            placement = hand_back(kernel, target_room_id, item_id, actor=actor)
        return {**placement, "id": item_id, "kind": item_kind, "room_id": target_room_id}

    if item_kind == "evrak":
        target_support = validated["support_id"]
        assert target_support is not None
        node = kernel.get_node(item_id)
        _keep_place(kernel, target_room_id, target_support, actor)
        if node.parent_id != target_support:
            kernel.move_node(item_id, target_support)
        spec = resolve_geometry_spec("evrak", existing_model)
        placement = {
            "model_id": existing_model or spec["model_id"],
            "material": existing_material or spec["default_material"],
            "surface": "tabletop",
            "x": validated["x"],
            "y": validated["y"],
            "z": validated["z"],
            "rot_y": validated["rot_y"],
            "support_id": target_support,
        }
        kernel.update_node_metadata(item_id, {"placement": placement}, actor=actor, merge=True)
        with kernel._tx() as conn:  # noqa: SLF001
            kernel._audit(  # noqa: SLF001
                conn,
                actor,
                "layout_move_item",
                item_id,
                f"kind=evrak support={target_support} x={validated['x']} z={validated['z']}",
            )
        return {**placement, "id": item_id, "kind": "evrak", "room_id": target_room_id}

    _keep_place(kernel, target_room_id, validated["support_id"], actor)
    with decor_changes(kernel) as decor:
        entry = _move_decor(decor, item_id, target_room_id, {key: validated[key] for key in ("x", "y", "z", "rot_y", "surface", "support_id")})
        with kernel._tx() as conn:  # noqa: SLF001
            kernel._audit(  # noqa: SLF001
                conn,
                actor,
                "layout_move_item",
                None,
                f"kind=decor id={item_id} room={target_room_id} x={validated['x']} z={validated['z']}",
            )
    _take_along(kernel, before, item_id, validated, target_room_id, actor)
    return {**entry, "kind": "decor", "room_id": target_room_id}


def _move_decor(decor: dict[str, list[dict[str, Any]]], item_id: str, to_room: str, place: dict[str, Any]) -> dict[str, Any]:
    room_id, entry = _find_decor(decor, item_id)
    if room_id != to_room:
        decor[room_id].remove(entry)
        decor.setdefault(to_room, []).append(entry)
    entry.update(place)
    return entry


def load_of(items: list[dict[str, Any]], table_id: str) -> list[dict[str, Any]]:
    """What somebody has put on a table. Papers that nobody has touched are laid out anew by the city."""
    return [it for it in items if it["support_id"] == table_id and it["explicit_placement"]]


def _take_along(kernel: DistraKernel, before: list[dict[str, Any]], table_id: str, now: dict[str, Any], to_room: str, actor: str) -> bool:
    """After a table has gone to a new place: its load keeps the place that it has on the table. True if there is one.

    before: the things that stood in its room until then.
    """
    load = load_of(before, table_id)
    if load:
        was = next(it for it in before if it["id"] == table_id)
        with decor_changes(kernel) as decor:
            for it in load:
                x, z = _to_room(now, *_from_table(was, it["x"], it["z"]))
                place = {"x": x, "y": now["height"], "z": z, "rot_y": round(it["rot_y"] + now["rot_y"] - was["rot_y"], 2) % 360.0}
                if it["kind"] == "decor":
                    _move_decor(decor, it["id"], to_room, place)
                else:
                    placement = (kernel.get_node(it["id"]).metadata or {})["placement"]
                    kernel.update_node_metadata(it["id"], {"placement": {**placement, **place}}, actor=actor, merge=True)
    return bool(load)


@_one_step
def rehouse(kernel: DistraKernel, item_id: str, room_id: str, *, actor: str) -> Node:
    """A desk or cabinet comes into another room, where the city finds its place. What somebody has put on it goes with it."""
    node = kernel.get_node(item_id)
    stood = {room: get_room_layout(kernel, room)["items"] for room in (str(node.parent_id), room_id)}
    moved = kernel.move_node(node.id, room_id)
    _forget_place(kernel, node.id, actor)
    find_places(kernel, stood)
    if _take_along(kernel, stood[str(node.parent_id)], node.id, _in_room(kernel, room_id, node.id), room_id, actor):
        _keep_place(kernel, room_id, node.id, actor)
    return moved


def find_places(kernel: DistraKernel, stood: dict[str, list[dict[str, Any]]]) -> None:
    """After a desk or cabinet has come into a room or left it: the others that nobody has placed find a new place, or stay as
    in `carry_items`. stood: the things of these rooms before.

    The city does that: whoever carries a desk of their own away needs no right to the others.
    """
    for room_id, items in stood.items():
        now = get_room_layout(kernel, room_id)
        was = {it["id"]: {key: it[key] for key in ("x", "z", "rot_y")} for it in items if it["surface"] == "floor" and not it["explicit_placement"]}
        before = [it if it["explicit_placement"] else {**it, **was.get(it["id"], {})} for it in now["items"]]
        for it in carry_items({**now, "items": before}, now["bounds"], 0.0)["node_adjustments"]:
            kernel.update_node_metadata(it["id"], {"placement": it["placement"]})


def _forget_place(kernel: DistraKernel, item_id: str, actor: str) -> dict[str, Any]:
    """Nobody has chosen the place of a desk, cabinet or document any more: the city finds one by itself."""
    placement = (kernel.get_node(item_id).metadata or {}).get("placement") or {}
    placement = {key: placement[key] for key in ("model_id", "material") if placement.get(key)}
    kernel.update_node_metadata(item_id, {"placement": placement}, actor=actor, merge=True)
    return {**placement, "id": item_id}


def hand_back(kernel: DistraKernel, room_id: str, item_id: str, *, actor: str) -> dict[str, Any]:
    """Nobody has chosen where this desk or cabinet stands: the city finds the place, or keeps it here if that is another one by now."""
    here = _in_room(kernel, room_id, item_id)
    placement = _forget_place(kernel, item_id, actor)
    own = _in_room(kernel, room_id, item_id)
    if here["rot_y"] != own["rot_y"] or math.dist((here["x"], here["z"]), (own["x"], own["z"])) > SAME_PLACE:
        placement = {**{key: here[key] for key in PLACEMENT}, "kept": True}
        kernel.update_node_metadata(item_id, {"placement": placement}, actor=actor)
    return placement


def _in_room(kernel: DistraKernel, room_id: str, item_id: str) -> dict[str, Any]:
    return next(it for it in get_room_layout(kernel, room_id)["items"] if it["id"] == item_id)


def _keep_place(kernel: DistraKernel, room_id: str, desk_id: str | None, actor: str) -> None:
    """Desks that nobody has moved make room for new ones. One on which something got its own place stays where it is."""
    desk = next((m for m in get_room_layout(kernel, room_id)["masas"] if m["id"] == desk_id), None)
    if desk is not None and not desk["explicit_placement"]:
        kernel.update_node_metadata(desk["id"], {"placement": {key: desk[key] for key in PLACEMENT}}, actor=actor, merge=True)


def _unique_child_name(kernel: DistraKernel, parent_id: str, node_type: NodeType, base_name: str) -> str:
    clean = base_name.strip() or node_type.value
    if kernel.get_child_by_name(parent_id, clean, node_type) is None:
        return clean
    idx = 2
    while kernel.get_child_by_name(parent_id, f"{clean}-{idx}", node_type) is not None:
        idx += 1
    return f"{clean}-{idx}"


@_one_step
def place_catalog_item(
    kernel: DistraKernel,
    *,
    room_id: str,
    model_id: str,
    x: float,
    y: float = 0.0,
    z: float = 0.0,
    rot_y: float = 0.0,
    material: str | None = None,
    support_id: str | None = None,
    auto_support: bool = False,
    name: str | None = None,
    create_node: bool = True,
    actor: str = "egemen",
) -> dict[str, Any]:
    """Place a catalog furniture item into `room_id`, creating a node or decor entry after validation."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, room_id)

    try:
        spec = get_furniture_spec(model_id)
    except ValueError as exc:
        raise SpatialLayoutError(str(exc)) from exc

    chosen_material = material or spec["default_material"]
    if chosen_material not in MATERIAL_PALETTE:
        raise SpatialLayoutError(f"Geçersiz malzeme: {chosen_material}")

    item_kind = spec["node_type"] or "decor"
    validated = validate_item_placement(
        kernel,
        item_kind=item_kind,
        target_room_id=room_id,
        x=x,
        y=y,
        z=z,
        rot_y=rot_y,
        model_id=model_id,
        support_id=support_id,
        auto_support=auto_support,
    )

    if spec["node_type"] in ("masa", "dolap") and create_node:
        nt = NodeType(spec["node_type"])
        node_name = _unique_child_name(kernel, room_id, nt, name or model_id)
        stood = {room_id: get_room_layout(kernel, room_id)["items"]}
        node = kernel.create_node(nt, node_name, owner=actor, parent_id=room_id)
        placement = {
            "model_id": model_id,
            "material": chosen_material,
            "surface": validated["surface"],
            "x": validated["x"],
            "y": validated["y"],
            "z": validated["z"],
            "rot_y": validated["rot_y"],
            "support_id": None,
        }
        kernel.update_node_metadata(node.id, {"placement": placement}, actor=actor, merge=True)
        find_places(kernel, stood)
        with kernel._tx() as conn:  # noqa: SLF001
            kernel._audit(conn, actor, "layout_place_item", node.id, f"model={model_id} material={chosen_material}")  # noqa: SLF001
        return {
            **placement,
            "id": node.id,
            "kind": spec["node_type"],
            "name": node.name,
            "room_id": room_id,
            "width": spec["width"],
            "depth": spec["depth"],
            "height": spec["height"],
        }

    _keep_place(kernel, room_id, validated["support_id"], actor)
    items = add_room_decor(
        kernel,
        room_id,
        model_id,
        x=validated["x"],
        y=validated["y"],
        z=validated["z"],
        material=chosen_material,
        rot_y=validated["rot_y"],
        support_id=validated["support_id"],
        model_id=model_id,
    )
    created = items[-1]
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(conn, actor, "layout_place_item", room_id, f"decor={model_id} material={chosen_material}")  # noqa: SLF001
    return {
        **created,
        "kind": "decor",
        "room_id": room_id,
        "width": spec["width"],
        "depth": spec["depth"],
        "height": spec["height"],
    }


@_one_step
def update_item_style(
    kernel: DistraKernel,
    *,
    item_kind: str,
    item_id: str,
    model_id: str | None = None,
    material: str | None = None,
    room_id: str | None = None,
    actor: str = "egemen",
) -> dict[str, Any]:
    """Update model_id and/or material on an existing furniture item with collision re-validation."""
    if material is not None and material not in MATERIAL_PALETTE:
        raise SpatialLayoutError(f"Geçersiz malzeme: {material}")

    if item_kind in ("masa", "dolap", "evrak"):
        if kernel.strict_acl:
            kernel.require_write_access(actor, item_id)
        node = kernel.get_node(item_id)
        if item_kind == "evrak":
            parent_desk = kernel.get_node(node.parent_id) if node.parent_id else None
            target_room_id = room_id or (parent_desk.parent_id if parent_desk else None)
        else:
            target_room_id = room_id or node.parent_id
        if not target_room_id:
            raise SpatialLayoutError("Oda belirlenemedi.")

        layout = get_room_layout(kernel, target_room_id)
        cur = next((it for it in layout["items"] if it["id"] == item_id), None)
        if cur is None:
            raise SpatialLayoutError(f"Öğe oda yerleşiminde bulunamadı: {item_id}")

        new_model = model_id or cur["model_id"]
        if model_id is not None and new_model in FURNITURE_CATALOG:
            spec = get_furniture_spec(new_model)
            if item_kind in ("masa", "dolap") and spec.get("node_type") != item_kind:
                raise SpatialLayoutError(f"'{new_model}' modeli '{item_kind}' düğümüyle uyumlu değil.")
        else:
            spec = resolve_geometry_spec(item_kind, new_model)

        new_material = material or cur["material"] or spec["default_material"]
        if model_id is not None:
            keep_doors(kernel, target_room_id)
            validate_item_placement(
                kernel,
                item_kind=item_kind,
                target_room_id=target_room_id,
                x=cur["x"],
                y=cur["y"],
                z=cur["z"],
                rot_y=cur["rot_y"],
                model_id=new_model,
                item_id=item_id,
                support_id=cur.get("support_id"),
            )

        placement = {
            "model_id": new_model,
            "material": new_material,
            "surface": cur["surface"],
            "x": cur["x"],
            "y": cur["y"],
            "z": cur["z"],
            "rot_y": cur["rot_y"],
            "support_id": cur.get("support_id"),
        }
        kernel.update_node_metadata(item_id, {"placement": placement}, actor=actor, merge=True)
        if not cur["explicit_placement"]:  # another colour does not mean that somebody has chosen the place
            hand_back(kernel, target_room_id, item_id, actor=actor)
        return {**placement, "id": item_id, "kind": item_kind, "room_id": target_room_id}

    if item_kind == "decor":
        target_room_id, entry = _find_decor(load_decor(kernel.root_dir), item_id)
        if kernel.strict_acl:
            kernel.require_write_access(actor, target_room_id)

        cur_model = str(entry.get("model_id") or entry.get("type") or "bitki")
        new_model = model_id or cur_model
        spec = resolve_geometry_spec("decor", new_model)
        new_material = material or entry.get("material") or spec["default_material"]

        if model_id is not None:
            keep_doors(kernel, target_room_id)
            validate_item_placement(
                kernel,
                item_kind="decor",
                target_room_id=target_room_id,
                x=float(entry.get("x", 0.0)),
                y=float(entry.get("y", 0.0)),
                z=float(entry.get("z", 0.0)),
                rot_y=float(entry.get("rot_y", 0.0)),
                model_id=new_model,
                item_id=item_id,
                support_id=entry.get("support_id"),
            )

        with decor_changes(kernel) as decor:
            _, entry = _find_decor(decor, item_id)
            entry.update(model_id=new_model, type=new_model, label=spec.get("label", entry.get("label", new_model)),
                         material=new_material)
        return {
            "id": item_id,
            "kind": "decor",
            "room_id": target_room_id,
            "model_id": new_model,
            "material": new_material,
        }

    raise SpatialLayoutError(f"Desteklenmeyen eşya türü: {item_kind}")


def presence_row(session: Session) -> dict[str, Any]:
    """Somebody in the lists of who is in which room."""
    return {"actor": session.actor, "actor_kind": session.actor_kind, "masa_id": session.masa_id}


def build_presence(kernel: DistraKernel, *, actor: str | None = None) -> dict[str, list[dict[str, Any]]]:
    """Live people per room id, in the same shape as ``build_world_map`` room ``agents``."""
    out: dict[str, list[dict[str, Any]]] = {}
    for room_id, sessions in kernel.list_live_presence().items():
        if actor and kernel.strict_acl and not kernel.can_read(actor, room_id):
            continue
        out[room_id] = [presence_row(s) for s in sessions]
    return out


def _task_board_summary(kernel: DistraKernel, board_id: str) -> dict[str, list[str]]:
    from .gorev_panosu import ozet

    return ozet(kernel, board_id)


def paper_model_id(meta: dict[str, Any]) -> str | None:
    """3D model for a paper document on a desk (#49): leaves, bound/spiral notebooks, sheets, documents."""
    if not meta.get("paper_v1"):
        return None
    kind = meta.get("doc_kind")
    if kind == "leaf":
        return "evrak-yaprak"
    if kind == "resmi_zarf":
        return "evrak-zarf-resmi"
    if kind in ("kayit_defteri", "muhasebe"):
        return "evrak-defter-ciltli"
    if kind in ("notebook", "table_notebook", "book"):
        return "evrak-defter-spiral" if meta.get("binding") == "spiral" else "evrak-defter-ciltli"
    if kind == "workbook":
        return "evrak-kareli"
    if kind in ("document", "resmi_yazi"):
        return "evrak-yazi"
    return None


def build_world_map(kernel: DistraKernel, *, actor: str | None = None) -> dict[str, Any]:
    """The city for the 2D and 3D views: `sovereignty`, `world_map` (its buildings, floors and rooms) and `terrain`.

    What `actor` may not see takes its place: all others stand where they stand for everybody. In a house that is open one
    meets a wall there (`closed` of a floor), and of a house that is closed one sees the outside (`closed` of the terrain).
    """
    country = kernel.home_country()
    if country is None:
        return {"sovereignty": None, "world_map": [], "terrain": None}

    sovereignty = {"ulke": country.name, "arazi": "-", "beylik": "-"}
    buildings: list[dict[str, Any]] = []
    for li, land in enumerate(kernel.list_children(country.id, NodeType.ARAZI)):
        beyliks = kernel.list_children(land.id, NodeType.BEYLIK)
        if li == 0:
            sovereignty = {"ulke": country.name, "arazi": land.name, "beylik": beyliks[0].name if beyliks else "-"}
        for beylik in beyliks:
            for b in kernel.list_children(beylik.id):
                if b.node_type in (NodeType.SARAY, NodeType.BINA):
                    venue = ((b.metadata or {}).get("public_profile") or {}).get("kind")
                    buildings.append({
                        "id": b.id,
                        "name": b.name,
                        "node_type": b.node_type.value,
                        "venue": venue,
                        "style": _style(b, venue),
                        "look": crc32(b.id.encode()),  # its colours follow from this number
                        "arazi_id": land.id,
                        "arazi_name": land.name,
                        "beylik_id": beylik.id,
                        "beylik_name": beylik.name,
                        "land_index": li,
                        "floorplan": get_building_floorplan(kernel, b.id),
                        "floors": kernel.list_children(b.id, NodeType.KAT),
                    })
    age = kernel.creation_order(NodeType.SARAY, NodeType.BINA)
    buildings.sort(key=lambda b: (b["land_index"], age[b["id"]]))
    terrain = place_buildings(buildings)

    def visible(node_id: str) -> bool:
        return not actor or not kernel.strict_acl or kernel.can_read(actor, node_id)

    decor_map = load_decor(kernel.root_dir)
    people = build_presence(kernel)
    houses: list[dict[str, Any]] = []
    closed: list[dict[str, Any]] = []
    for index, building in enumerate(buildings):
        inside = visible if visible(building["id"]) else lambda _node_id: False
        door = street_door(kernel, building["id"])
        building["street_door"] = door if door["room"] is None or inside(door["room"]) else {"x": door["x"]}
        building["floors"] = [_map_floor(kernel, floor, decor_map, people, inside) for floor in building["floors"]]
        if inside is visible:
            houses.append(building)
        else:
            closed.append({"index": index, **_from_outside(building)})
    return {"sovereignty": sovereignty, "world_map": houses, "terrain": terrain | ({"closed": closed} if closed else {})}


def _style(building: Node, venue: str | None) -> str:
    """How a house looks from the street: like what it is for, or else like what its name says."""
    if building.node_type == NodeType.SARAY:
        return "saray"
    if venue in ("cafe", "library"):
        return "kafe" if venue == "cafe" else "kutuphane"
    name = building.name.lower()
    return "kutuphane" if re.search("k[uü]t[uü]phane", name) else "kafe" if re.search("kafe|cafe|kahve", name) else "bina"


def _from_outside(building: dict[str, Any]) -> dict[str, Any]:
    """What everybody in the street sees of a house: no names, no ids and nothing of what is inside."""
    return {key: building[key] for key in ("node_type", "venue", "style", "look", "land_index", "site", "floorplan")} | {
        "street_door": {"x": building["street_door"]["x"]},
        "floors": [{"closed": floor.get("closed", [])} for floor in building["floors"]],
    }


def _map_floor(
    kernel: DistraKernel, floor: Node, decor_map: dict[str, Any], people: dict[str, Any], visible: Callable[[str], bool]
) -> dict[str, Any]:
    """A floor with its rooms and the doors between them: `door` is the one in the left wall of a room.

    Of a room that one may not see it only tells from where to where it goes and, if the room to the left is open, the
    door between the two (`closed`): there one meets a wall with a locked door.
    """
    rooms: list[dict[str, Any]] = []
    closed: list[list[float]] = []
    left: dict[str, Any] | None = None
    left_open = False
    for room in kernel.list_children(floor.id, NodeType.ODA):
        layout = get_room_layout(kernel, room.id, decor_map=decor_map)
        is_open = visible(room.id)
        door = None
        if left is not None and (is_open or left_open):
            door = door_between(left, layout, (room.metadata or {}).get("door"))[0]
        if is_open:
            rooms.append(_map_room(room, layout, people))
            if door is not None:
                rooms[-1]["door"] = door
        else:
            bounds = layout["bounds"]
            closed.append([round(bounds["center_x"] + side * bounds["half_w"], 3) for side in (-1, 1)])
            if door is not None:
                closed[-1].append(door)
        left, left_open = layout, is_open
    return {"id": floor.id, "name": floor.name, "rooms": rooms, **({"closed": closed} if closed else {})}


def _map_room(room: Node, layout: dict[str, Any], people: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": room.id,
        "name": room.name,
        "main_masa_id": layout["masas"][0]["id"] if layout["masas"] else None,
        "masas": layout["masas"],
        "dolaps": layout["dolaps"],
        "evraks": layout["evraks"],
        "bounds": layout["bounds"],
        "agents": people.get(room.id, []),
        "decor": layout["decor"],
    }
