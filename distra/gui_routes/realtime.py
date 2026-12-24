"""GUI routes: the live state of the city. With `remote`, a request goes on to the city that is being visited."""

from __future__ import annotations

import urllib.parse
from collections.abc import Callable
from typing import Any

from .. import realtime_api
from ..agent_talk import LONGEST_ANSWER, agent_chat
from ..gui_common import _local_actor
from ..kernel import DistraKernel
from ..network import NetworkError
from ..realtime import RoomRealtimeHub
from ..realtime_api import Body, Person
from ..realtime_stream import farewell, relay, serve_room, serve_world
from ..travel import remote_stream, visit_client
from ._context import RouteContext
from .evrak import _actor, _query

# What the answer of the host means for the stream of a visitor. Everything else may pass: the browser dials again.
VISIT_ENDS = {401: "expired", 403: "kicked", 404: "host_too_old"}
STEP_TIMEOUT = 2.0  # seconds: a step that takes longer is worth nothing, and the next ones wait behind it


def _room_query(self: Any, ctx: RouteContext) -> tuple[str, str, bool]:
    """Room, person and whether it is about the visited city. At home the person has to have access to the room."""
    query = _query(self)
    room_id, actor, remote = query.get("room_id", "").strip(), query.get("actor", "egemen"), query.get("remote") == "1"
    if not room_id:
        raise ValueError("room_id parametresi gerekli")
    if not remote and ctx.kernel.strict_acl:
        ctx.kernel.require_room_access(actor, room_id)
    return room_id, actor, remote


def get_realtime_world(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/realtime/world : everything that happens in the city, on one stream"""
    query = _query(self)
    if query.get("remote") != "1":
        serve_world(self, ctx.kernel, ctx.hub, query.get("actor") or _local_actor(ctx.kernel), "human")
        return
    try:
        upstream = remote_stream(ctx.kernel, "/api/v1/realtime/world")
    except ValueError:  # the visit is over
        farewell(self, "closed")
    except NetworkError as exc:
        if exc.status_code not in VISIT_ENDS:
            raise
        farewell(self, VISIT_ENDS[exc.status_code])
    else:
        relay(self, upstream)


def get_realtime_events(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/realtime/events : one room, for clients of version 1.0"""
    room_id, actor, remote = _room_query(self, ctx)
    once = _query(self).get("once") == "1"
    if remote:
        path = f"/api/v1/realtime/events?room_id={urllib.parse.quote(room_id)}{'&once=1' if once else ''}"
        relay(self, remote_stream(ctx.kernel, path))
        return
    serve_room(self, ctx.kernel, ctx.hub, actor, "human", room_id, once=once)


def get_chat_history(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/chat/history"""
    room_id, actor, remote = _room_query(self, ctx)
    self._send_json(200, visit_client(ctx.kernel).chat_history(room_id) if remote else {
        "room_id": room_id,
        "history": ctx.hub.get_chat_history(room_id, actor),
        "voice_states": ctx.hub.get_voice_states(room_id),
        "recording_disabled": True,
    })


def get_voice_signals(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/voice/signals"""
    room_id, actor, remote = _room_query(self, ctx)
    signals = visit_client(ctx.kernel).voice_signals(room_id) if remote else ctx.hub.poll_signals(room_id, actor)
    self._send_json(200, {"room_id": room_id, "actor": actor, "signals": signals})


def _live(name: str, action: Callable[[RoomRealtimeHub, DistraKernel, Person, Body], Body], *,
          timeout: float = 4.0) -> Callable[[Any, RouteContext], None]:
    """A route for people at home and for people on a visit, for whom the host does the same."""

    def route(self: Any, ctx: RouteContext) -> None:
        kernel, actor = ctx.kernel, _actor(ctx.data)
        if not ctx.data.get("remote"):
            person = Person(actor, "human", lambda room_id: kernel.move_presence(room_id, actor=actor, actor_kind="human"))
            self._send_json(200, action(ctx.hub, kernel, person, ctx.data))
            return
        body = {key: value for key, value in ctx.data.items() if key not in ("actor", "remote")}
        try:
            self._send_json(200, visit_client(kernel, timeout=timeout).live(name, body))
        except NetworkError as exc:
            if exc.answer is None or exc.status_code is None:
                raise
            self._send_json(exc.status_code, exc.answer)  # the host's own words, for example who sits there
        except ValueError:  # the visit is over
            if not body.get("gone"):
                raise
            self._send_json(200, {"accepted": False, "reason": "old"})  # the journey home was quicker than the goodbye

    return route


def post_voice_state(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/voice/state"""
    data = ctx.data
    room_id, mic_on = str(data["room_id"]), bool(data.get("mic_on", False))
    if data.get("remote"):
        self._send_json(200, visit_client(ctx.kernel).voice_state(room_id, mic_on=mic_on))
        return
    state = ctx.hub.set_voice_state(ctx.kernel, room_id, _actor(data), mic_on=mic_on)
    self._send_json(200, {"state": state})


def post_voice_signal(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/voice/signal"""
    data = ctx.data
    room_id, to_actor, signal_type = str(data["room_id"]), str(data["to_actor"]), str(data["signal_type"])
    if data.get("remote"):
        self._send_json(200, visit_client(ctx.kernel).voice_signal(
            room_id, to_actor=to_actor, signal_type=signal_type, payload=data.get("payload")))
        return
    from_actor = str(data.get("from_actor") or _actor(data))
    signal = ctx.hub.send_signal(ctx.kernel, room_id, from_actor, to_actor, signal_type, data.get("payload"))
    self._send_json(200, {"signal": signal})


GET_ROUTES = {
    "/api/gui/realtime/world": get_realtime_world,
    "/api/gui/realtime/events": get_realtime_events,
    "/api/gui/chat/history": get_chat_history,
    "/api/gui/voice/signals": get_voice_signals,
}
GET_PREFIX_ROUTES: dict[str, Any] = {}
POST_ROUTES = {
    "/api/gui/pose": _live("pose", realtime_api.pose, timeout=STEP_TIMEOUT),
    "/api/gui/seat": _live("seat", realtime_api.seat),
    "/api/gui/act": _live("act", realtime_api.act),
    "/api/gui/typing": _live("typing", realtime_api.typing, timeout=STEP_TIMEOUT),
    "/api/gui/chat/send": _live("chat/send", realtime_api.chat),
    "/api/gui/agent-chat": _live("agent-chat", agent_chat, timeout=LONGEST_ANSWER + 5),
    "/api/gui/voice/state": post_voice_state,
    "/api/gui/voice/signal": post_voice_signal,
}
