"""Requests to the live state, the same for both servers (`distra gui` and `distra serve`).

A server finds out who is asking and passes the JSON body on. Something wrong in the body raises ValueError (400),
something forbidden PermissionDeniedError (403) and something that does not work just now RealtimeRefused.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .kernel import DistraKernel
from .realtime import RealtimeRefused, RoomRealtimeHub, _number, is_elsewhere, room_event

Body = dict[str, Any]

LOOK = re.compile(r"[A-Za-z0-9_-]{1,40}")


@dataclass(frozen=True)
class Person:
    """Who is asking. `enter` moves their presence into a room (None: outdoors) if they may go there."""

    actor: str
    kind: str  # "human" of this city or "visitor"
    enter: Callable[[str | None], object]


def _text(body: Body, key: str, limit: int = 120) -> str | None:
    value = body.get(key)
    if value is None or value == "":
        return None
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"{key} geçersiz.")
    return value


def pose(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, body: Body) -> Body:
    """Where I stand. `enter`: I have just walked in there. `gone`: I closed the 3D view."""
    if body.get("gone"):
        hub.close_view(who.actor, who.kind, seq=body.get("seq"), ct=body.get("ct"))
        return {"accepted": True}
    room_id, look = _text(body, "room_id"), _text(body, "look")
    if look and not LOOK.fullmatch(look):
        raise ValueError("look geçersiz.")
    return hub.publish_pose(
        kernel, room_id, who.actor, x=body.get("x"), y=body.get("y"), z=body.get("z"), yaw=body.get("yaw"),
        mode=_text(body, "mode") or "stand", seat=_text(body, "seat"), look=look, seq=body.get("seq"),
        ct=body.get("ct"), w=body.get("w"), kind=who.kind, enter=(lambda: who.enter(room_id)) if body.get("enter") else None)


def seat(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, body: Body) -> Body:
    """I want to sit there, or (`seat` null) I stand up."""
    room_id, wanted = _text(body, "room_id"), _text(body, "seat")
    if wanted:
        hub.require_here(kernel, room_id, who.actor)
        if is_elsewhere(kernel, wanted, room_id):
            raise RealtimeRefused(404, "Bu oturma yeri artık bu odada değil.", reason="absent")
    by = hub.take_seat(room_id, who.actor, wanted)
    if by is not None:
        raise RealtimeRefused(409, "seat_taken", by=by)
    return {"ok": True, "seat": wanted}


def act(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, body: Body) -> Body:
    """A gesture."""
    if not hub.allow("act", who.actor):
        return {"accepted": False, "reason": "rate"}
    hub.act(kernel, _text(body, "room_id"), who.actor, _text(body, "act") or "")
    return {"accepted": True}


def typing(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, body: Body) -> Body:
    """I am writing something, or (`on` false) not any more."""
    room_id, on = _text(body, "room_id"), bool(body.get("on"))
    if on:
        hub.require_here(kernel, room_id, who.actor)
        hub.require_unmuted(kernel, room_id, who.actor)
        if not hub.allow("typing", who.actor):
            return {"accepted": False, "reason": "rate"}
    hub.set_typing(room_id, who.actor, on)
    return {"accepted": True}


def chat(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, body: Body) -> Body:
    """I say something. `event` is the message as version 1.0 spelled it."""
    message = say(hub, kernel, who, _text(body, "room_id"), _text(body, "text", 20_000) or "",
                  ttl_ms=int(_number(body.get("ttl_ms")) or 7000), mode=_text(body, "mode") or "say",
                  to=_text(body, "to"), client_id=_text(body, "client_id"))
    return {"message": message, "event": room_event(message)}


def say(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, room_id: str | None, text: str, **how: Any) -> Body:
    if not hub.allow("chat", who.actor):
        raise RealtimeRefused(429, "Çok hızlı yazıyorsunuz, birkaç saniye bekleyin.", reason="rate")
    return hub.publish_chat(kernel, room_id, who.actor, text, kind=who.kind, **how)
