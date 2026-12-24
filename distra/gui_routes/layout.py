"""GUI routes: layout (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from typing import Any

from .. import construction, crew
from ..furnishing import furnish, unfurnish
from ..furniture_catalog import list_catalog_payload
from ..gorev_panosu import kartlari_sil
from ..gui_common import _local_actor
from ..kernel import KernelError, PermissionDeniedError
from ..realtime import _number
from ..realtime_api import _text
from ..spatial_layout import (
    SpatialLayoutError,
    SpatialUnknownError,
    move_item,
    place_catalog_item,
    pull_walls,
    remove_decor,
    update_building_floorplan,
    update_item_style,
    validate_floorplan_resize,
    validate_item_placement,
)
from ..village import all_or_nothing
from ._context import RouteContext
from .evrak import _actor


def _numbers(data: dict[str, Any], *fields: str, missing: float | None = None) -> dict[str, float]:
    """These fields of a request. A "nan" must not get into the world: no browser could read the world any more."""
    numbers = {}
    for field in fields:
        number = _number(data.get(field, missing))
        if number is None:
            raise ValueError(f"{field} bir sayı olmalı.")
        numbers[field] = number
    return numbers


def _list(data: dict[str, Any], field: str, kind: type) -> list[Any]:
    values = data.get(field) or []
    if not isinstance(values, list) or not all(isinstance(value, kind) for value in values):
        raise ValueError(f"{field} geçersiz.")
    return values


def _things(data: dict[str, Any], field: str, *places: str) -> list[dict[str, Any]]:
    """Pieces of furniture with the places where they stood or stand, as an earlier answer has named them."""
    return [{**it, "id": str(it["id"]), "room_id": str(it["room_id"]),
             **{place: _numbers(_part(it, place), "x", "z", "rot_y") for place in places}} for it in _list(data, field, dict)]


def _part(data: dict[str, Any], field: str) -> dict[str, Any]:
    part = data.get(field)
    if not isinstance(part, dict):
        raise ValueError(f"{field} geçersiz.")
    return part


def tell_people_inside(ctx: RouteContext, gone: dict[str, Any], actor: str) -> None:
    """After a place was removed: its AI staff leave the city, and everybody sees at once that the others are not there any more."""
    for name in gone["staff"]:
        crew.dismiss(ctx.hub, ctx.kernel, name, by=actor)
    for name in gone["people"]:
        ctx.hub.presence_changed(ctx.kernel, name)


def get_catalog(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/catalog"""
    self._send_json(200, list_catalog_payload())
    return


def get_layout_building(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/layout/building : one house with its rooms, their contents and who may come in"""
    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
    try:
        actor = qs.get("actor", [_local_actor(ctx.kernel)])[0]
        self._send_json(200, construction.house_facts(ctx.kernel, qs.get("building_id", [""])[0], actor=actor))
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})


def get_layout_land(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/layout/land : where this person may build"""
    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
    actor = qs.get("actor", [_local_actor(ctx.kernel)])[0]
    self._send_json(200, construction.building_land(ctx.kernel, actor=actor))


def post_layout_build(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/build : a room, a floor or a building"""
    data = ctx.data
    self._send_json(200, construction.build(
        ctx.kernel, str(data["kind"]), str(data.get("name", "")), actor=_actor(data),
        parent_id=str(data.get("parent_id") or ""), access=str(data.get("access") or "open"),
        invited=_list(data, "invited", str), bare=bool(data.get("bare", False)),
    ))


def post_layout_rename(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/rename : a room or a building"""
    data = ctx.data
    self._send_json(200, construction.rename(
        ctx.kernel, str(data["node_id"]), str(data.get("name", "")), actor=_actor(data)))


def post_layout_take_down(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/take-down : a room, a floor or a building with everything inside"""
    data, actor = ctx.data, _actor(ctx.data)
    untouched = None if data.get("untouched") is None else _list(data, "untouched", int)
    gone = construction.take_down(
        ctx.kernel, str(data["node_id"]), actor=actor, untouched=untouched, back_to=str(data.get("back_to") or ""),
        along=_list(data, "along", str), aside=_things(data, "aside", "was", "now"),
        moved=None if data.get("moved") is None else _numbers(data, "moved")["moved"])
    tell_people_inside(ctx, gone, actor)
    self._send_json(200, gone)


def post_layout_furnish(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/furnish : suitable furniture where a room, or a whole building, is empty"""
    place = str(ctx.data.get("building_id") or ctx.data["room_id"])
    self._send_json(200, furnish(ctx.kernel, place, actor=_actor(ctx.data)))


def post_layout_unfurnish(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/unfurnish : takes the furniture back; `items` and `moved` come from the answer of furnish"""
    data = ctx.data
    items = [{**it, **_numbers(it, "x", "z", "rot_y")} for it in _things(data, "items")]
    moved = [{**desk, **_numbers(desk, "x", "z", "rot_y")} for desk in _things(data, "moved", "now")]
    self._send_json(200, unfurnish(ctx.kernel, items, moved, actor=_actor(data)))


def post_layout_item_place(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/place"""
    data = ctx.data
    kernel = ctx.kernel
    placed = place_catalog_item(
        kernel,
        room_id=str(data["room_id"]),
        model_id=str(data["model_id"]),
        **_numbers(data, "x", "y", "z", "rot_y", missing=0.0),
        material=_text(data, "material"),
        support_id=data.get("support_id"),
        auto_support=bool(data.get("auto_support", False)),
        name=data.get("name"),
        create_node=bool(data.get("create_node", True)),
        actor=_actor(data),
    )
    self._send_json(200, {"item": placed})
    return


def post_layout_item_style(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/style"""
    data = ctx.data
    kernel = ctx.kernel
    updated = update_item_style(
        kernel,
        item_kind=str(data["item_kind"]),
        item_id=str(data["item_id"]),
        model_id=data.get("model_id"),
        material=_text(data, "material"),
        room_id=data.get("room_id"),
        actor=_actor(data),
    )
    self._send_json(200, {"item": updated})
    return


def post_layout_building_validate(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/building/validate"""
    data = ctx.data
    kernel = ctx.kernel
    res = validate_floorplan_resize(
        kernel,
        str(data["building_id"]),
        **_numbers(data, "min_x", "max_x", "min_z", "max_z"),
    )
    self._send_json(200, res)
    return


def post_layout_building_resize(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/building/resize : the walls themselves, or in `by` how far they move from where they stand now

    `request_id` lets one send a request with `by` again whose answer got lost.
    """
    data = ctx.data
    house, actor, walls = str(data["building_id"]), _actor(data), ("min_x", "max_x", "min_z", "max_z")
    if data.get("by") is None:
        fp = update_building_floorplan(ctx.kernel, house, actor=actor, **_numbers(data, *walls))
    else:
        fp = pull_walls(ctx.kernel, house, _numbers(_part(data, "by"), *walls, missing=0.0), actor=actor,
                        request_id=_text(data, "request_id"))
    self._send_json(200, {"building_id": house, "floorplan": fp})
    return


def post_layout_item_validate(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/validate"""
    data = ctx.data
    kernel = ctx.kernel
    try:
        res = validate_item_placement(
            kernel,
            item_kind=str(data["item_kind"]),
            target_room_id=str(data["target_room_id"]),
            **_numbers(data, "x", "y", "z", "rot_y", missing=0.0),
            model_id=data.get("model_id"),
            item_id=data.get("item_id"),
            support_id=data.get("support_id"),
            auto_support=bool(data.get("auto_support", False)),
            actor=_actor(data),
        )
        self._send_json(200, res)
    except (SpatialLayoutError, PermissionDeniedError) as exc:
        self._send_json(200, {"valid": False, "reason": str(exc)})
    return


def post_layout_item_move(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/move"""
    data = ctx.data
    kernel = ctx.kernel
    with all_or_nothing(kernel):
        moved = move_item(
            kernel,
            item_kind=str(data["item_kind"]),
            item_id=str(data["item_id"]),
            target_room_id=str(data["target_room_id"]),
            **_numbers(data, "x", "y", "z", "rot_y", missing=0.0),
            support_id=data.get("support_id"),
            auto_support=bool(data.get("auto_support", False)),
            name=_text(data, "name"),
            laid_out=bool(data.get("laid_out", False)),
            actor=_actor(data),
        )
        came_along = crew.follow_desk(kernel, moved["id"], by=_actor(data)) if moved["kind"] == "masa" else []
    for name in came_along:
        ctx.hub.presence_changed(kernel, name)
    self._send_json(200, {"item": moved})
    return


def post_layout_item_remove(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/layout/item/remove : for decor only"""
    kernel, item_id = ctx.kernel, str(ctx.data["item_id"])
    try:
        item = remove_decor(kernel, item_id, actor=_actor(ctx.data), only_empty=bool(ctx.data.get("only_empty", False)))
        kartlari_sil(kernel, [item_id])  # a task board goes with its tasks
        self._send_json(200, {"item": item})
    except SpatialUnknownError as unknown:
        try:
            node = kernel.get_node(item_id)
        except KernelError:
            self._send_json(404, {"error": str(unknown)})
        else:
            self._send_json(400, {"error": f"'{node.name}' içindekilerle birlikte silinir: /api/gui/delete."})


GET_ROUTES = {
    "/api/gui/catalog": get_catalog,
    "/api/gui/layout/building": get_layout_building,
    "/api/gui/layout/land": get_layout_land,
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
    "/api/gui/layout/item/remove": post_layout_item_remove,
    "/api/gui/layout/build": post_layout_build,
    "/api/gui/layout/furnish": post_layout_furnish,
    "/api/gui/layout/unfurnish": post_layout_unfurnish,
    "/api/gui/layout/rename": post_layout_rename,
    "/api/gui/layout/take-down": post_layout_take_down,
}
