"""Event streams: the live state on its way to one browser, the same for both servers.

`serve_world` feeds the 3D view: a `hello` with everything the viewer may see, then every change in the city.
`serve_room` is the stream of one room for older clients. `relay` passes on a stream of the city being visited.
"""

from __future__ import annotations

import http.client
import itertools
import selectors
import socket
import time
from collections.abc import Callable
from typing import Any

from .kernel import DistraKernel, KernelError
from .ontology import NodeType
from .public_spaces import silenced_in
from .realtime import OUTDOORS, Event, Frame, RoomRealtimeHub, WorldSubscription, _now_ms, room_event

PING_SECONDS = 3.0
SILENCE_SECONDS = 8.0  # after which a connection counts as dead; browsers wait for 12
SEND_TIMEOUT = 15.0  # for a browser that does not read
PACE = 0.01  # seconds between two writes: what happens at the same moment travels together
ACCESS_SECONDS = 3.0  # how long an answer of the access check is used
CHAT_LINES = 200

RETRY = b"retry: 1000\n\n"  # browsers dial again after a second


def open_stream(handler: Any) -> None:
    """Answer with an event stream. It ends with the connection."""
    handler.close_connection = True
    sock: socket.socket = handler.connection
    sock.settimeout(SEND_TIMEOUT)
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    if hasattr(socket, "TCP_USER_TIMEOUT"):  # a computer that fell asleep or lost its network does not say goodbye
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_USER_TIMEOUT, int(SILENCE_SECONDS * 1000))
    handler.send_response(200)
    handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
    handler.send_header("Cache-Control", "no-cache")
    handler.send_header("X-Accel-Buffering", "no")  # nginx would hold the events back
    handler.send_header("Connection", "close")
    handler.end_headers()
    _send(handler, RETRY)


def _send(handler: Any, data: bytes) -> None:
    handler.wfile.write(data)
    handler.wfile.flush()


def farewell(handler: Any, reason: str) -> None:
    """A stream that ends at once. Browsers cannot read the body of an error, so the reason is an event."""
    open_stream(handler)
    _send(handler, _bye(reason))


def serve_world(handler: Any, kernel: DistraKernel, hub: RoomRealtimeHub, viewer: str, kind: str, *,
                expires: Callable[[], float] | None = None) -> None:
    """Tell the viewer everything that happens in the city, until one side ends it or, at `expires()`, their stay does."""
    sub = hub.subscribe_world(viewer, kind)
    view = _View(kernel, hub, viewer, kind)
    ping_due = 0.0
    greeted = dead = False
    try:
        open_stream(handler)
        while sub.ended is None:
            if expires is not None and time.time() >= expires():
                sub.end("expired")
                break
            if sub.lost:
                out = Frame(view.hello(sub)).data
                if greeted:  # other rooms may be open now, or a change of furniture got lost
                    out += Frame({"type": "layout", "room_id": None, "rev": hub.layout_rev}).data
                greeted = True
            else:
                out = b"".join(frame.data for frame in map(view.choose, sub.take(1.0)) if frame is not None)
                sub.lost = sub.lost or view.stale
            if time.monotonic() >= ping_due:
                out += Frame({"type": "ping", "now": _now_ms()}).data
                ping_due = time.monotonic() + PING_SECONDS
            if out:
                _send(handler, out)
                time.sleep(PACE)
            elif _hung_up(handler.connection):
                break
        if sub.ended:
            _send(handler, _bye(sub.ended))
    except TimeoutError:  # the line is dead, or the browser does not read any more
        dead = True
    except OSError:
        pass  # the browser is gone
    finally:
        hub.unsubscribe_world(sub, dead=dead)


def serve_room(handler: Any, kernel: DistraKernel, hub: RoomRealtimeHub, viewer: str, kind: str, room_id: str, *,
               once: bool = False) -> None:
    """The stream of version 1.0: a snapshot of one room, then what happens there."""
    sub = hub.subscribe_world(viewer, kind, room_id)
    view = _RoomView(kernel, hub, viewer, kind, room_id)
    told = time.monotonic()
    try:
        open_stream(handler)
        while sub.ended is None:
            if sub.lost:
                sub.restart()
                out = Frame(hub.snapshot(room_id, viewer)).data
            else:
                out = b"".join(frame.data for frame in map(view.choose, sub.take(1.0)) if frame is not None)
                if not out and time.monotonic() - told >= SILENCE_SECONDS:
                    out = b": keepalive\n\n"
            if out:
                _send(handler, out)
                told = time.monotonic()
                time.sleep(PACE)
            if once or (not out and _hung_up(handler.connection)):
                break
    except OSError:
        pass
    finally:
        hub.unsubscribe_world(sub)


def relay(handler: Any, upstream: http.client.HTTPResponse) -> None:
    """Pass on what the visited city sends until one of the two sides ends it or the city falls silent."""
    chunks = _Chunks() if upstream.chunked else None
    with upstream, selectors.DefaultSelector() as selector:
        selector.register(upstream, selectors.EVENT_READ)
        selector.register(handler.connection, selectors.EVENT_READ)
        try:
            open_stream(handler)
            # Everything that has arrived is taken at once, past the response's own buffer: the selector does not
            # see what waits there, and the last step of somebody would only show up with the next event.
            while part := upstream.fp.read1(1 << 16):  # the first one may have come together with the headers
                if chunks:
                    part = chunks.open(part)
                _send(handler, part)
                if (chunks and chunks.last) or upstream not in [key.fileobj for key, _ in selector.select(SILENCE_SECONDS)]:
                    break
        except (OSError, ValueError):
            pass


class _Chunks:
    """Takes a body out of the chunks into which a proxy on the way has cut it."""

    def __init__(self) -> None:
        self._line = b""  # start of a line with the size of the next chunk
        self._left = 0  # bytes that are still to come of this chunk
        self.last = False

    def open(self, data: bytes) -> bytes:
        body = b""
        while data and not self.last:
            if self._left:
                body += data[:self._left]
                data, self._left = data[self._left:], max(0, self._left - len(data))
                continue
            line, end, data = data.partition(b"\n")
            self._line += line
            if len(self._line) > 1024:
                raise ValueError("not a chunk")
            if end:
                size, self._line = self._line.split(b";")[0].strip(), b""
                if size:  # an empty line closes the chunk before
                    self._left = int(size, 16)
                    self.last = self._left == 0
        return body


def _hung_up(sock: socket.socket) -> bool:
    """A browser says nothing more on a stream's connection: what there is to read is the end, or an error (raised)."""
    with selectors.DefaultSelector() as selector:
        selector.register(sock, selectors.EVENT_READ)
        if not selector.select(0):
            return False
    sock.recv(1)
    return True


def _bye(reason: str) -> bytes:
    return Frame({"type": "bye", "reason": reason}).data


class _View:
    """Chooses what one viewer gets to see."""

    def __init__(self, kernel: DistraKernel, hub: RoomRealtimeHub, viewer: str, kind: str) -> None:
        self._kernel = kernel
        self._hub = hub
        self._viewer = viewer
        self._guest = kind == "visitor"
        self._access: dict[str, tuple[float, bool]] = {}  # room -> (until, may look in)
        self._shown: set[str] = set()  # people whose position the viewer has
        self.stale = False  # rooms may have opened or closed: the viewer needs the full state

    def _sees(self, room_id: str | None) -> bool:
        if room_id is None or not self._kernel.strict_acl:
            return True
        now = time.monotonic()
        known = self._access.get(room_id)
        if known is None or now >= known[0]:
            try:
                allowed = self._kernel.can_read(self._viewer, room_id)
            except KernelError:  # the room is gone
                allowed = False
            known = self._access[room_id] = (now + ACCESS_SECONDS, allowed)
        return known[1]

    def _hears(self, chat: Event) -> bool:
        whispered = chat["mode"] == "whisper"  # the two people concerned may sit in different rooms
        return (whispered or self._sees(chat["room_id"])) and self._hub.hears(self._kernel, self._viewer, chat, guest=self._guest)

    def hello(self, sub: WorldSubscription) -> Event:
        """Everything the viewer may see now."""
        self._access.clear()
        self.stale = False
        state = self._hub.world_state(self._kernel, sub)
        poses = [pose for pose in state["poses"] if self._sees(pose["room_id"])]
        self._shown = {pose["actor"] for pose in poses}
        typing: dict[str, list[str]] = {}
        for place, actor in state["typing"]:
            if self._sees(None if place == OUTDOORS else place):
                typing.setdefault(place, []).append(actor)
        heard = itertools.islice(filter(self._hears, reversed(state["chat"])), CHAT_LINES)
        return {
            "type": "hello", "now": _now_ms(), "you": self._viewer, "kind": sub.kind, "land": self._land(),
            "layout_rev": state["layout_rev"],
            "presence": {room: people for room, people in state["presence"].items() if self._sees(room)},
            "poses": poses,
            "seats": {seat["seat"]: seat["actor"] for seat in state["seats"] if self._sees(seat["room_id"])},
            "voice": {room: states for room, states in state["voice"].items() if states and self._sees(room)},
            "typing": typing,
            "silenced": silenced_in(self._kernel, self._viewer),
            "chat": list(heard)[::-1],
        }

    def _land(self) -> str:
        country = self._kernel.home_country()
        lands = self._kernel.list_children(country.id, NodeType.ARAZI) if country else []
        return lands[0].name if lands else ""

    def choose(self, frame: Frame) -> Frame | None:
        """The event as the viewer gets it; None if it is not for them."""
        event = frame.event
        kind = event["type"]
        if kind == "pose" and self._sees(event["room_id"]):
            self._shown.add(event["actor"])
            return frame
        if kind in ("pose", "pose_gone"):  # somebody left, or walked into a room that is closed to the viewer
            if event["actor"] not in self._shown:
                return None
            self._shown.discard(event["actor"])
            return Frame({"type": "pose_gone", "actor": event["actor"]})
        if kind == "chat":
            return frame if self._hears(event) else None
        if kind == "webrtc_signal":
            return frame if event["to_actor"] == self._viewer else None
        if self._kernel.strict_acl:
            if kind == "layout" and event["room_id"] is None:
                self.stale = True
                return None  # the full state follows, and a `layout` after it
            if kind == "moderation" and event["target_actor"] == self._viewer:
                self.stale = True
        return frame if self._sees(event["room_id"]) else None


class _RoomView(_View):
    """The same for a client that follows one room, wherever its person is."""

    EVENTS = ("pose", "chat", "voice_state", "webrtc_signal", "moderation")

    def __init__(self, kernel: DistraKernel, hub: RoomRealtimeHub, viewer: str, kind: str, room_id: str) -> None:
        super().__init__(kernel, hub, viewer, kind)
        self._room_id = room_id

    def choose(self, frame: Frame) -> Frame | None:
        event = frame.event
        if event["type"] not in self.EVENTS or event["room_id"] != self._room_id or not self._sees(self._room_id):
            return None
        private = (event["to_actor"],) if event["type"] == "webrtc_signal" else (
            (event["actor"], event["to"]) if event.get("mode") == "whisper" else None)
        return Frame(room_event(event)) if private is None or self._viewer in private else None
