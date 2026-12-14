"""Unified spatial floorplan, surface rules, and 3D collision/placement engine for distRA."""

from __future__ import annotations

import json
import math
from typing import Any

from .furniture_catalog import FURNITURE_CATALOG, MATERIAL_PALETTE, get_furniture_spec
from .kernel import DistraKernel, KernelError
from .ontology import NodeType
from .village import _decor_path, add_room_decor, load_decor

DEFAULT_WALL_HEIGHT = 3.6
MIN_BUILDING_WIDTH = 6.0
MAX_BUILDING_WIDTH = 40.0
MIN_BUILDING_DEPTH = 5.0
MAX_BUILDING_DEPTH = 32.0
MIN_ROOM_WIDTH = 3.2
WALL_MARGIN = 0.22
COLLISION_EPS = 0.02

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


class SpatialCollisionError(SpatialLayoutError):
    """Raised when an item or wall overlaps another collider."""


class SpatialBoundsError(SpatialLayoutError):
    """Raised when an item or building dimension exceeds allowed bounds."""


class SpatialSurfaceError(SpatialLayoutError):
    """Raised when an item is placed on an incompatible support surface."""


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


def get_room_bounds(
    kernel: DistraKernel,
    room_id: str,
    *,
    floorplan_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute room dimensions and center offsets within its parent building floorplan."""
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
    room_span = float(fp["width"]) / room_count
    depth = float(fp["depth"])
    center_x = float(fp["min_x"]) + room_span * (room_idx + 0.5)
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


def get_room_layout(
    kernel: DistraKernel,
    room_id: str,
    *,
    floorplan_override: dict[str, Any] | None = None,
    decor_map: dict[str, list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """Collect normalized layout entries for all desks, cabinets, tabletop docs, and decor in a room."""
    bounds = get_room_bounds(kernel, room_id, floorplan_override=floorplan_override)
    children = kernel.list_children(room_id)
    raw_masas = [c for c in children if c.node_type == NodeType.MASA]
    raw_dolaps = [c for c in children if c.node_type == NodeType.DOLAP]

    floor_boxes: list[dict[str, float]] = []
    masas_out: list[dict[str, Any]] = []
    dolaps_out: list[dict[str, Any]] = []
    evraks_out: list[dict[str, Any]] = []
    decor_out: list[dict[str, Any]] = []

    for idx, node in enumerate(raw_masas):
        pl = (node.metadata or {}).get("placement")
        has_saved = isinstance(pl, dict) and "x" in pl and "z" in pl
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
            pref_x = (idx - (len(raw_masas) - 1) / 2.0) * 2.1
            pref_z = -min(1.4, max(0.3, bounds["half_d"] - d / 2.0 - WALL_MARGIN - 0.5))
            px, pz = _find_non_overlapping_floor_spot(bounds, floor_boxes, w, d, pref_x, pref_z)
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
            "explicit_placement": has_saved,
        })

    for idx, node in enumerate(raw_dolaps):
        pl = (node.metadata or {}).get("placement")
        has_saved = isinstance(pl, dict) and "x" in pl and "z" in pl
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
            pref_x = 1.4 if raw_masas else (idx - (len(raw_dolaps) - 1) / 2.0) * 1.6
            pref_z = -bounds["half_d"] + d / 2.0 + WALL_MARGIN + 0.1
            px, pz = _find_non_overlapping_floor_spot(bounds, floor_boxes, w, d, pref_x, pref_z)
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
            "explicit_placement": has_saved,
        })

    # Collect tabletop evraks positioned on desks
    for desk in masas_out:
        desk_evraks = kernel.list_children(desk["id"], NodeType.EVRAK)
        for ei, ev in enumerate(desk_evraks):
            pl = (ev.metadata or {}).get("placement")
            has_saved = isinstance(pl, dict) and "x" in pl and "z" in pl
            spec = resolve_geometry_spec("evrak", (pl or {}).get("model_id") or paper_model_id(ev.metadata or {}))
            if has_saved:
                ex = round(float(pl["x"]), 3)
                ey = round(float(pl.get("y", desk["height"])), 3)
                ez = round(float(pl["z"]), 3)
                erot = float(pl.get("rot_y", 0.0))
                sup_id = str(pl.get("support_id") or desk["id"])
            else:
                off_x = ((ei % 3) - 1) * 0.42
                off_z = 0.14 if ei < 3 else -0.18
                ex = round(desk["x"] + off_x, 3)
                ey = round(desk["height"], 3)
                ez = round(desk["z"] + off_z, 3)
                erot = 0.0
                sup_id = desk["id"]
            evraks_out.append({
                "id": ev.id,
                "kind": "evrak",
                "name": ev.name,
                "model_id": spec["model_id"],
                "material": (pl or {}).get("material") or spec["default_material"],
                "surface": "tabletop",
                "supports_tabletop": False,
                "support_id": sup_id,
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
                raise SpatialCollisionError(f"Konum başka bir eşyayla çakışıyor: {other['name']}")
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
                    raise SpatialCollisionError(f"Duvar eşyası çakışıyor: {other['name']}")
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
        if support_id:
            sup = supports.get(support_id)
            if sup is None:
                raise SpatialSurfaceError("Seçilen yüzey bu nesneyi desteklemiyor.")
        elif auto_support:
            for cand in supports.values():
                if cand["id"] == item_id:
                    continue
                cbox = item_aabb(cand["x"], cand["z"], cand["width"], cand["depth"], cand["rot_y"])
                if cbox["min_x"] <= x <= cbox["max_x"] and cbox["min_z"] <= z <= cbox["max_z"]:
                    sup = cand
                    break
        if sup is None:
            raise SpatialSurfaceError(
                "Masaüstü eşyası doğrudan zemine bırakılamaz; uygun bir masa yüzeyi seçin."
            )

        box = item_aabb(x, z, w, d, rot_y)
        sup_box = item_aabb(sup["x"], sup["z"], sup["width"], sup["depth"], sup["rot_y"])
        if (
            box["min_x"] < sup_box["min_x"] - 0.02
            or box["max_x"] > sup_box["max_x"] + 0.02
            or box["min_z"] < sup_box["min_z"] - 0.02
            or box["max_z"] > sup_box["max_z"] + 0.02
        ):
            raise SpatialBoundsError("Masaüstü nesnesi masa sınırlarının dışına taşamaz.")

        for other in other_items:
            if other["id"] == item_id or other.get("surface") != "tabletop":
                continue
            if other.get("support_id") != sup["id"]:
                continue
            obox = item_aabb(other["x"], other["z"], other["width"], other["depth"], other["rot_y"])
            if aabb_overlaps(box, obox):
                raise SpatialCollisionError(f"Masa üzerinde çakışma: {other['name']}")

        snapped_y = round(float(sup["height"]), 3)
        return {
            "valid": True,
            "surface": "tabletop",
            "x": round(float(x), 3),
            "y": snapped_y,
            "z": round(float(z), 3),
            "rot_y": float(rot_y) % 360.0,
            "support_id": sup["id"],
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
) -> dict[str, Any]:
    """Validate whether placing or moving an item into `target_room_id` satisfies bounds, surface, and collision rules."""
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
    return _check_item_against_room(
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

    decor_map = load_decor(kernel.root_dir)
    adjustments: dict[str, list[dict[str, Any]]] = {"nodes": [], "decor": []}
    floors = kernel.list_children(building_id, NodeType.KAT)
    for fl in floors:
        rooms = kernel.list_children(fl.id, NodeType.ODA)
        room_span = width / max(1, len(rooms))
        if room_span < MIN_ROOM_WIDTH:
            return {
                "valid": False,
                "reason": f"{fl.name} katında oda genişliği en az {MIN_ROOM_WIDTH}m olmalıdır (şu an {room_span:.2f}m).",
                "floorplan": fp,
            }
        for rm in rooms:
            plan = _plan_room_resize(kernel, rm.id, fp, decor_map)
            new_bounds = plan["bounds"]
            adjusted_items = plan["items"]
            supports = {it["id"]: it for it in adjusted_items if it.get("supports_tabletop")}
            for item in adjusted_items:
                if not item.get("_validate"):
                    continue
                spec = resolve_geometry_spec(item["kind"], item.get("model_id"))
                try:
                    _check_item_against_room(
                        item_kind=item["kind"],
                        bounds=new_bounds,
                        other_items=adjusted_items,
                        supports=supports,
                        x=float(item["x"]),
                        y=float(item["y"]),
                        z=float(item["z"]),
                        rot_y=float(item["rot_y"]),
                        spec=spec,
                        item_id=item["id"],
                        support_id=item.get("support_id"),
                    )
                except SpatialLayoutError as exc:
                    return {
                        "valid": False,
                        "reason": f"{rm.name} / {item['name']}: {exc}",
                        "floorplan": fp,
                    }
            adjustments["nodes"].extend(plan["node_adjustments"])
            adjustments["decor"].extend(plan["decor_adjustments"])

    return {"valid": True, "reason": "Geçerli plan.", "floorplan": fp, "adjustments": adjustments}


def _plan_room_resize(
    kernel: DistraKernel,
    room_id: str,
    fp: dict[str, Any],
    decor_map: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    """Simulate a room under a new floorplan while preserving world-space positions (#27).

    Items are stored relative to the room centre. When a single wall is dragged the centre
    shifts, so explicit items (and auto-placed desks carrying explicit tabletop items) are
    translated by the centre delta to stay exactly where they physically were. Wall-mounted
    items follow the wall they hang on. Nothing is persisted here.
    """
    old_layout = get_room_layout(kernel, room_id, decor_map=decor_map)
    new_layout = get_room_layout(kernel, room_id, floorplan_override=fp, decor_map=decor_map)
    old_b = old_layout["bounds"]
    new_b = new_layout["bounds"]
    shift_x = round(float(old_b["center_x"]) - float(new_b["center_x"]), 3)
    shift_z = round(float(old_b["center_z"]) - float(new_b["center_z"]), 3)
    shifted = abs(shift_x) > 1e-9 or abs(shift_z) > 1e-9
    new_by_id = {it["id"]: it for it in new_layout["items"]}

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
                },
            })

    # Floor items first (desks must be resolved before their tabletop items)
    for old in old_layout["items"]:
        if old.get("surface") != "floor":
            continue
        it = dict(old)
        is_desk_pinned = it["kind"] == "masa" and it["id"] in pinned_desks
        if it.get("explicit_placement") or is_desk_pinned:
            it["x"] = round(float(old["x"]) + shift_x, 3)
            it["z"] = round(float(old["z"]) + shift_z, 3)
            it["_validate"] = True
            _record(it, force=is_desk_pinned and not old.get("explicit_placement"))
        elif it["kind"] in ("masa", "dolap"):
            auto = new_by_id.get(it["id"], old)
            it["x"], it["z"] = auto["x"], auto["z"]
            it["_validate"] = False
        else:
            it["x"] = round(float(old["x"]) + shift_x, 3)
            it["z"] = round(float(old["z"]) + shift_z, 3)
            it["_validate"] = True
            _record(it)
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
            if abs(ox + ohw) <= 0.6:
                nx = -nhw + (ox + ohw)
            elif abs(ox - ohw) <= 0.6:
                nx = nhw + (ox - ohw)
            if abs(oz + ohd) <= 0.6:
                nz = -nhd + (oz + ohd)
            elif abs(oz - ohd) <= 0.6:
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
    if kernel.strict_acl:
        kernel.require_write_access(actor, building_id)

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
    adjustments = check.get("adjustments") or {}
    kernel.update_node_metadata(building_id, {"floorplan": fp}, actor=actor, merge=True)
    for nadj in adjustments.get("nodes", []):
        kernel.update_node_metadata(
            nadj["id"],
            {"placement": nadj["placement"]},
            actor=actor,
            merge=True,
        )
    decor_adjs = adjustments.get("decor", [])
    if decor_adjs:
        all_decor = load_decor(kernel.root_dir)
        by_key = {(d["room_id"], d["id"]): d for d in decor_adjs}
        changed = False
        for rid, entries in all_decor.items():
            for entry in entries:
                key = (rid, str(entry.get("id") or ""))
                if key in by_key:
                    upd = by_key[key]
                    entry["x"] = upd["x"]
                    entry["y"] = upd["y"]
                    entry["z"] = upd["z"]
                    changed = True
        if changed:
            _decor_path(kernel.root_dir).write_text(
                json.dumps(all_decor, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(  # noqa: SLF001
            conn,
            actor,
            "layout_resize_building",
            building_id,
            f"width={fp['width']} depth={fp['depth']}",
        )
    return fp


def _find_decor_item(root_dir: Any, item_id: str) -> tuple[str | None, dict[str, Any] | None]:
    data = load_decor(root_dir)
    for rid, entries in data.items():
        for entry in entries:
            if entry.get("id") == item_id:
                return rid, entry
    return None, None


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
    actor: str = "egemen",
) -> dict[str, Any]:
    """Move, rotate, or re-room an item while preserving ID/contents and enforcing placement rules."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, target_room_id)
        if item_kind in ("masa", "dolap", "evrak"):
            kernel.require_write_access(actor, item_id)

    src_room_id: str | None = None
    src_decor: dict[str, Any] | None = None
    existing_model: str | None = None
    existing_material: str | None = None
    old_placement: dict[str, Any] | None = None

    if item_kind in ("masa", "dolap", "evrak"):
        node = kernel.get_node(item_id)
        old_pl = (node.metadata or {}).get("placement")
        if isinstance(old_pl, dict):
            old_placement = dict(old_pl)
            existing_model = old_pl.get("model_id")
            existing_material = old_pl.get("material")
        if item_kind in ("masa", "dolap"):
            src_room_id = node.parent_id
    elif item_kind == "decor":
        src_room_id, src_decor = _find_decor_item(kernel.root_dir, item_id)
        if src_decor is None:
            raise SpatialLayoutError(f"Taşınacak eşya bulunamadı: {item_id}")
        existing_model = str(src_decor.get("model_id") or src_decor.get("type") or "bitki")
        existing_material = src_decor.get("material")
    else:
        raise SpatialLayoutError(f"Desteklenmeyen eşya türü: {item_kind}")

    validated = validate_item_placement(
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

    if item_kind in ("masa", "dolap"):
        node = kernel.get_node(item_id)
        # Compute old coordinates if this item has tabletop evraks with explicit placement
        dx_shift = 0.0
        dz_shift = 0.0
        if src_room_id == target_room_id and old_placement and "x" in old_placement and "z" in old_placement:
            dx_shift = validated["x"] - float(old_placement["x"])
            dz_shift = validated["z"] - float(old_placement["z"])

        if node.parent_id != target_room_id:
            kernel.move_node(item_id, target_room_id)
        spec = resolve_geometry_spec(item_kind, existing_model)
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

        # Keep tabletop evraks seated atop their desk when desk moves or rotates
        if item_kind == "masa":
            for child_ev in kernel.list_children(item_id, NodeType.EVRAK):
                cpl = (child_ev.metadata or {}).get("placement")
                if isinstance(cpl, dict) and "x" in cpl and "z" in cpl:
                    if src_room_id != target_room_id:
                        updated_cpl = {
                            **cpl,
                            "x": validated["x"],
                            "y": validated["height"],
                            "z": validated["z"],
                            "support_id": item_id,
                        }
                    else:
                        updated_cpl = {
                            **cpl,
                            "x": round(float(cpl["x"]) + dx_shift, 3),
                            "y": validated["height"],
                            "z": round(float(cpl["z"]) + dz_shift, 3),
                            "support_id": item_id,
                        }
                    kernel.update_node_metadata(child_ev.id, {"placement": updated_cpl}, actor=actor, merge=True)

        with kernel._tx() as conn:  # noqa: SLF001
            kernel._audit(  # noqa: SLF001
                conn,
                actor,
                "layout_move_item",
                item_id,
                f"kind={item_kind} room={target_room_id} x={validated['x']} z={validated['z']}",
            )
        return {**placement, "id": item_id, "kind": item_kind, "room_id": target_room_id}

    if item_kind == "evrak":
        target_support = validated["support_id"]
        assert target_support is not None
        node = kernel.get_node(item_id)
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

    # Decor move in room_decor.json
    assert src_decor is not None and src_room_id is not None
    all_decor = load_decor(kernel.root_dir)
    src_list = [d for d in all_decor.get(src_room_id, []) if d.get("id") != item_id]
    all_decor[src_room_id] = src_list
    updated_entry = {
        **src_decor,
        "id": item_id,
        "x": validated["x"],
        "y": validated["y"],
        "z": validated["z"],
        "rot_y": validated["rot_y"],
        "surface": validated["surface"],
        "support_id": validated["support_id"],
    }
    all_decor.setdefault(target_room_id, []).append(updated_entry)
    _decor_path(kernel.root_dir).write_text(json.dumps(all_decor, ensure_ascii=False, indent=2), encoding="utf-8")
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(  # noqa: SLF001
            conn,
            actor,
            "layout_move_item",
            None,
            f"kind=decor id={item_id} room={target_room_id} x={validated['x']} z={validated['z']}",
        )
    return {**updated_entry, "kind": "decor", "room_id": target_room_id}


def _unique_child_name(kernel: DistraKernel, parent_id: str, node_type: NodeType, base_name: str) -> str:
    clean = base_name.strip() or node_type.value
    if kernel.get_child_by_name(parent_id, clean, node_type) is None:
        return clean
    idx = 2
    while kernel.get_child_by_name(parent_id, f"{clean}-{idx}", node_type) is not None:
        idx += 1
    return f"{clean}-{idx}"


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

    items = add_room_decor(
        kernel.root_dir,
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
        return {**placement, "id": item_id, "kind": item_kind, "room_id": target_room_id}

    if item_kind == "decor":
        src_room_id, entry = _find_decor_item(kernel.root_dir, item_id)
        if src_room_id is None or entry is None:
            raise SpatialLayoutError(f"Eşya bulunamadı: {item_id}")
        target_room_id = room_id or src_room_id
        if kernel.strict_acl:
            kernel.require_write_access(actor, target_room_id)

        cur_model = str(entry.get("model_id") or entry.get("type") or "bitki")
        new_model = model_id or cur_model
        spec = resolve_geometry_spec("decor", new_model)
        new_material = material or entry.get("material") or spec["default_material"]

        if model_id is not None:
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

        all_decor = load_decor(kernel.root_dir)
        for it in all_decor.get(src_room_id, []):
            if it.get("id") == item_id:
                it["model_id"] = new_model
                it["type"] = new_model
                it["label"] = spec.get("label", it.get("label", new_model))
                it["material"] = new_material
                break
        _decor_path(kernel.root_dir).write_text(json.dumps(all_decor, ensure_ascii=False, indent=2), encoding="utf-8")
        return {
            "id": item_id,
            "kind": "decor",
            "room_id": target_room_id,
            "model_id": new_model,
            "material": new_material,
        }

    raise SpatialLayoutError(f"Desteklenmeyen eşya türü: {item_kind}")


def build_presence(kernel: DistraKernel, *, actor: str | None = None) -> dict[str, list[dict[str, Any]]]:
    """Live people per room id, in the same shape as ``build_world_map`` room ``agents``."""
    out: dict[str, list[dict[str, Any]]] = {}
    for room_id, sessions in kernel.list_live_presence().items():
        if actor and kernel.strict_acl and not kernel.can_read(actor, room_id):
            continue
        out[room_id] = [{"actor": s.actor, "actor_kind": s.actor_kind, "masa_id": s.masa_id} for s in sessions]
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


def build_world_map(
    kernel: DistraKernel,
    *,
    actor: str | None = None,
) -> tuple[dict[str, str] | None, list[dict[str, Any]]]:
    """Build architectural Land -> Building -> Floor -> Room map for 2D & 3D views."""
    countries = kernel.list_children(None, NodeType.ULKE)
    if not countries:
        return None, []
    ulke = countries[0]
    arazis = kernel.list_children(ulke.id, NodeType.ARAZI)
    if not arazis:
        return {"ulke": ulke.name, "arazi": "-", "beylik": "-"}, []

    decor_map = load_decor(kernel.root_dir)
    live_presence = kernel.list_live_presence()
    sov: dict[str, str] | None = None
    buildings: list[dict[str, Any]] = []
    for li, arazi in enumerate(arazis):
        beyliks = kernel.list_children(arazi.id, NodeType.BEYLIK)
        if not beyliks:
            if sov is None:
                sov = {"ulke": ulke.name, "arazi": arazi.name, "beylik": "-"}
            continue
        for beylik in beyliks:
            if sov is None:
                sov = {"ulke": ulke.name, "arazi": arazi.name, "beylik": beylik.name}
            for b in kernel.list_children(beylik.id):
                if b.node_type not in (NodeType.SARAY, NodeType.BINA):
                    continue
                if actor and kernel.strict_acl and not kernel.can_read(actor, b.id):
                    continue
                floors: list[dict[str, Any]] = []
                for f in kernel.list_children(b.id, NodeType.KAT):
                    rooms: list[dict[str, Any]] = []
                    for r in kernel.list_children(f.id, NodeType.ODA):
                        if actor and kernel.strict_acl and not kernel.can_read(actor, r.id):
                            continue
                        room_layout = get_room_layout(kernel, r.id, decor_map=decor_map)
                        masas = [{"id": m["id"], "name": m["name"], **m} for m in room_layout["masas"]]
                        dolaps = [{"id": d["id"], "name": d["name"], **d} for d in room_layout["dolaps"]]
                        agents = [
                            {"actor": s.actor, "actor_kind": s.actor_kind, "masa_id": s.masa_id}
                            for s in live_presence.get(r.id, [])
                        ]
                        rooms.append(
                            {
                                "id": r.id,
                                "name": r.name,
                                "main_masa_id": masas[0]["id"] if masas else None,
                                "masas": masas,
                                "dolaps": dolaps,
                                "evraks": room_layout["evraks"],
                                "bounds": room_layout["bounds"],
                                "agents": agents,
                                "decor": room_layout["decor"],
                            }
                        )
                    floors.append({"id": f.id, "name": f.name, "rooms": rooms})
                buildings.append(
                    {
                        "id": b.id,
                        "name": b.name,
                        "node_type": b.node_type.value,
                        "arazi_id": arazi.id,
                        "arazi_name": arazi.name,
                        "beylik_name": beylik.name,
                        "land_index": li,
                        "floorplan": get_building_floorplan(kernel, b.id),
                        "floors": floors,
                    }
                )
    if sov is None:
        sov = {"ulke": ulke.name, "arazi": arazis[0].name, "beylik": "-"}
    return sov, buildings

