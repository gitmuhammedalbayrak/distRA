"""GUI routes: travel (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from typing import Any

from ..gui_common import _local_actor
from ..network import NetworkError
from ..spatial_layout import build_presence
from ..travel import (
    VEHICLE_TYPES,
    add_route,
    delete_route,
    embark_travel,
    get_travel_state,
    list_routes_with_status,
    remote_ls,
    remote_move_presence,
    remote_presence,
    return_from_travel,
)
from ._context import RouteContext


def get_travel_routes(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/travel/routes"""
    kernel = ctx.kernel
    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
    probe = qs.get("probe", ["1"])[0] != "0"
    self._send_json(200, {
        "routes": list_routes_with_status(kernel, check_status=probe),
        "vehicles": VEHICLE_TYPES,
        "state": get_travel_state(kernel),
    })
    return


def get_presence(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/presence"""
    kernel = ctx.kernel
    tstate = get_travel_state(kernel)
    try:
        if tstate.get("active"):
            rooms = remote_presence(kernel).get("rooms", {})
            viewer = tstate.get("actor")
        else:
            rooms = build_presence(kernel)
            viewer = _local_actor(kernel)
        self._send_json(200, {"rooms": rooms, "viewer_actor": viewer, "remote": bool(tstate.get("active"))})
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": str(exc)})
    return


def get_travel_remote_ls(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/travel/remote-ls"""
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        target_path = qs.get("path", ["/"])[0]
        self._send_json(200, remote_ls(kernel, path=target_path))
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": str(exc)})
    except ValueError as exc:
        self._send_json(400, {"error": str(exc)})
    return


def post_presence(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/presence"""
    data = ctx.data
    kernel = ctx.kernel
    room_id = str(data.get("room_id") or "").strip() or None
    tstate = get_travel_state(kernel)
    if tstate.get("active"):
        try:
            self._send_json(200, remote_move_presence(kernel, room_id))
        except NetworkError as exc:
            code = exc.status_code if exc.status_code in (401, 403) else 502
            self._send_json(code, {"error": str(exc)})
        return
    actor = _local_actor(kernel)
    session = kernel.move_presence(room_id, actor=actor, actor_kind="human")
    self._send_json(200, {"ok": True, "actor": actor, "session": session.to_dict() if session else None})
    return


def post_travel_routes(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/travel/routes"""
    data = ctx.data
    kernel = ctx.kernel
    if data.get("action") == "delete":
        deleted = delete_route(kernel, data["route_id"])
        self._send_json(200, {
            "deleted": deleted,
            "routes": list_routes_with_status(kernel, check_status=False),
        })
        return
    route = add_route(
        kernel,
        name=data["name"],
        endpoint=data["endpoint"],
        vehicle=data.get("vehicle", "otobus"),
        to_ulke=data.get("to_ulke", ""),
        to_arazi=data.get("to_arazi", ""),
        target_bina=data.get("target_bina", ""),
        target_oda=data.get("target_oda", ""),
        route_id=data.get("route_id"),
    )
    self._send_json(200, {"route": route, "routes": list_routes_with_status(kernel, check_status=False)})
    return


def post_travel_embark(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/travel/embark"""
    data = ctx.data
    kernel = ctx.kernel
    res = embark_travel(
        kernel,
        data["route_id"],
        actor=data.get("actor", "egemen"),
        vehicle=data.get("vehicle"),
        target_bina=data.get("target_bina", ""),
        target_oda=data.get("target_oda", ""),
    )
    self._send_json(200, res)
    return


def post_travel_return(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/travel/return"""
    kernel = ctx.kernel
    res = return_from_travel(kernel)
    self._send_json(200, res)
    return


GET_ROUTES = {
    "/api/gui/travel/routes": get_travel_routes,
    "/api/gui/presence": get_presence,
    "/api/gui/travel/remote-ls": get_travel_remote_ls,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/presence": post_presence,
    "/api/gui/travel/routes": post_travel_routes,
    "/api/gui/travel/embark": post_travel_embark,
    "/api/gui/travel/return": post_travel_return,
}
