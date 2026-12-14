"""GUI routes: layout (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from typing import Any

from ..furniture_catalog import list_catalog_payload
from ..gui_common import _build_world_map
from ..kernel import KernelError
from ..spatial_layout import (
    SpatialLayoutError,
    get_building_floorplan,
    move_item,
    place_catalog_item,
    update_building_floorplan,
    update_item_style,
    validate_floorplan_resize,
    validate_item_placement,
)
from ._context import RouteContext


def get_catalog(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/catalog"""
    self._send_json(200, list_catalog_payload())
    return


def get_layout_building(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/layout/building"""
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        building_id = qs.get("building_id", [None])[0]
        if not building_id:
            raise ValueError("building_id gerekli")
        self._send_json(200, {"building_id": building_id, "floorplan": get_building_floorplan(kernel, building_id)})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def post_layout_item_place(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/place"""
    data = ctx.data
    kernel = ctx.kernel
    placed = place_catalog_item(
        kernel,
        room_id=data["room_id"],
        model_id=data["model_id"],
        x=float(data.get("x", 0.0)),
        y=float(data.get("y", 0.0)),
        z=float(data.get("z", 0.0)),
        rot_y=float(data.get("rot_y", 0.0)),
        material=data.get("material"),
        support_id=data.get("support_id"),
        auto_support=bool(data.get("auto_support", False)),
        name=data.get("name"),
        create_node=bool(data.get("create_node", True)),
        actor=data.get("actor", "egemen"),
    )
    self._send_json(200, {"item": placed})
    return


def post_layout_item_style(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/style"""
    data = ctx.data
    kernel = ctx.kernel
    updated = update_item_style(
        kernel,
        item_kind=data["item_kind"],
        item_id=data["item_id"],
        model_id=data.get("model_id"),
        material=data.get("material"),
        room_id=data.get("room_id"),
        actor=data.get("actor", "egemen"),
    )
    self._send_json(200, {"item": updated})
    return


def post_layout_building_validate(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/building/validate"""
    data = ctx.data
    kernel = ctx.kernel
    res = validate_floorplan_resize(
        kernel,
        data["building_id"],
        min_x=float(data["min_x"]),
        max_x=float(data["max_x"]),
        min_z=float(data["min_z"]),
        max_z=float(data["max_z"]),
    )
    self._send_json(200, res)
    return


def post_layout_building_resize(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/building/resize"""
    data = ctx.data
    kernel = ctx.kernel
    fp = update_building_floorplan(
        kernel,
        data["building_id"],
        actor=data.get("actor", "egemen"),
        min_x=float(data["min_x"]),
        max_x=float(data["max_x"]),
        min_z=float(data["min_z"]),
        max_z=float(data["max_z"]),
    )
    _, world_map = _build_world_map(kernel)
    self._send_json(200, {"building_id": data["building_id"], "floorplan": fp, "world_map": world_map})
    return


def post_layout_item_validate(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/validate"""
    data = ctx.data
    kernel = ctx.kernel
    try:
        res = validate_item_placement(
            kernel,
            item_kind=data["item_kind"],
            target_room_id=data["target_room_id"],
            x=float(data.get("x", 0.0)),
            y=float(data.get("y", 0.0)),
            z=float(data.get("z", 0.0)),
            rot_y=float(data.get("rot_y", 0.0)),
            model_id=data.get("model_id"),
            item_id=data.get("item_id"),
            support_id=data.get("support_id"),
            auto_support=bool(data.get("auto_support", False)),
        )
        self._send_json(200, res)
    except SpatialLayoutError as exc:
        self._send_json(200, {"valid": False, "reason": str(exc)})
    return


def post_layout_item_move(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/move"""
    data = ctx.data
    kernel = ctx.kernel
    moved = move_item(
        kernel,
        item_kind=data["item_kind"],
        item_id=data["item_id"],
        target_room_id=data["target_room_id"],
        x=float(data.get("x", 0.0)),
        y=float(data.get("y", 0.0)),
        z=float(data.get("z", 0.0)),
        rot_y=float(data.get("rot_y", 0.0)),
        support_id=data.get("support_id"),
        auto_support=bool(data.get("auto_support", False)),
        actor=data.get("actor", "egemen"),
    )
    _, world_map = _build_world_map(kernel)
    self._send_json(200, {"item": moved, "world_map": world_map})
    return


GET_ROUTES = {
    "/api/gui/catalog": get_catalog,
    "/api/gui/layout/building": get_layout_building,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/layout/item/place": post_layout_item_place,
    "/api/gui/layout/item/style": post_layout_item_style,
    "/api/gui/layout/building/validate": post_layout_building_validate,
    "/api/gui/layout/building/resize": post_layout_building_resize,
    "/api/gui/layout/item/validate": post_layout_item_validate,
    "/api/gui/layout/item/move": post_layout_item_move,
}
