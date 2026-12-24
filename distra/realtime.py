"""Live state of a world: who stands, sits, talks and types where. In memory only; nothing is recorded.

Every change is an event. `_emit` applies it to this hub and sends it to the hubs of the other processes that
serve the same world (`realtime_bus`), where it runs through the same `_apply`. So it does not matter which
process a person is connected to. A browser listens to the whole city with one `WorldSubscription`; older
clients listen to one room. What a viewer may see is decided in `realtime_stream`.

Who is in which room is kept in the database (`sessions`), because other programs change it too. The hub looks
at it after every change that passes through the servers and once a second while somebody is watching. In the same
way it notices the desks and documents that other programs create and delete.
"""

from __future__ import annotations

import json
import logging
import math
import queue
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from .kernel import DistraKernel, KernelError, PermissionDeniedError, Session
from .ontology import NodeType
from .realtime_bus import RealtimeBus
from .records import seconds_since
from .spatial_layout import presence_row
from .village import load_decor

LOGGER = logging.getLogger("distra.realtime")

Event = dict[str, Any]

OUTDOORS = "@outdoor"  # stands for "no room" where a key is needed
POSE_MODES = ("stand", "walk", "run", "jump", "sit", "fish")
CHAT_MODES = ("say", "whisper", "shout")
LONGEST_LINE = 500  # characters somebody can say at once
LONGEST_SPEECH = 4000  # the same for the AI staff, whose answers can be long
ACTS = ("wave", "clap", "cheer", "laugh", "shrug", "nod", "shake", "point", "dance", "drink", "greet", "think", "read")


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _number(value: Any) -> float | None:
    """A finite number or None; the sender's counters and clock are optional."""
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def room_event(event: Event) -> Event:
    """The same event as the per-room API (`/api/v1/realtime/events`, 1.0) spells it."""
    if event["type"] == "chat":
        return {**event, "ts": datetime.fromtimestamp(event["ts"] / 1000, UTC).isoformat()}
    if event["type"] == "pose":
        return {**event, "t": event["t"] / 1000}
    return event


def room_of(kernel: DistraKernel, node_id: str) -> str | None:
    """The room in which a node lies (a room lies in itself); None above the rooms and for unknown nodes."""
    try:
        ancestors = kernel.get_ancestors(node_id)
    except KernelError:
        return None
    return next((node.id for node in ancestors if node.node_type == NodeType.ODA), None)


def is_elsewhere(kernel: DistraKernel, seat: str, room_id: str | None) -> bool:
    """Whether the furniture of a seat ("<furniture>:<number>") is known to stand in another room than this one.

    What nobody knows, like a bench outdoors or a chair that has just been removed, is not in another room either.
    """
    item = seat.rpartition(":")[0]
    room = room_of(kernel, item)
    rooms = {room} if room else {
        place for place, decor in load_decor(kernel.root_dir).items() if any(piece.get("id") == item for piece in decor)}
    return bool(rooms) and room_id not in rooms


class RealtimeRefused(KernelError):
    """Not now. `answer` is the JSON body of the refusal; its `reason` is meant for the browser."""

    def __init__(self, status: int, message: str, **answer: Any) -> None:
        super().__init__(message)
        self.status = status
        self.answer = {"error": message, **answer}


class Frame:
    """An event and its bytes on the wire. All streams share the bytes, so they are made once."""

    __slots__ = ("event", "_data")

    def __init__(self, event: Event) -> None:
        self.event = event
        self._data = b""

    @property
    def data(self) -> bytes:
        if not self._data:
            text = json.dumps(self.event, ensure_ascii=False)
            self._data = f"event: {self.event['type']}\ndata: {text}\n\n".encode("utf-8", "replace")
        return self._data


class WorldSubscription:
    """What one open stream still has to send.

    Of every person only the newest position waits: a slow connection falls behind by one position, not by a
    growing queue. Everything else keeps its order. `lost` asks for the full state: at the beginning, and when too
    much has piled up.
    """

    LIMIT = 500

    def __init__(self, viewer: str, kind: str, room_id: str | None) -> None:
        self.viewer = viewer
        self.kind = kind
        self.room_id = room_id  # set for the streams of older clients, which follow one room
        self.lost = True
        self.ended: str | None = None  # why the stream has to end; "" = the server stops
        self._condition = threading.Condition()
        self._waiting: list[list[Frame]] = []
        self._poses: dict[str, list[Frame]] = {}

    def push(self, frame: Frame) -> None:
        event = frame.event
        with self._condition:
            if event["type"] == "pose":
                slot = self._poses.get(event["actor"])
                if slot is not None:
                    slot[0] = frame
                    return
                slot = self._poses[event["actor"]] = [frame]
            else:
                slot = [frame]
                if event["type"] == "pose_gone":
                    self._poses.pop(event["actor"], None)
            if len(self._waiting) >= self.LIMIT:
                self._clear()
                self.lost = True
            else:
                self._waiting.append(slot)
            self._condition.notify()

    def end(self, reason: str) -> None:
        with self._condition:
            self.ended = reason
            self._condition.notify()

    def take(self, timeout: float) -> list[Frame]:
        """Everything that waits; if there is nothing, wait for the first event or the timeout."""
        with self._condition:
            if not self._waiting and not self.lost and self.ended is None:
                self._condition.wait(timeout)
            frames = [slot[0] for slot in self._waiting]
            self._clear()
            return frames

    def restart(self) -> None:
        """Forget what waits: the full state follows."""
        with self._condition:
            self._clear()
            self.lost = False

    def _clear(self) -> None:
        self._waiting = []
        self._poses = {}


class RoomRealtimeHub:
    """The live state of this process, its subscribers and its connection to the other processes."""

    ALLOWED_SIGNAL_TYPES = ("offer", "answer", "ice")
    POSE_MIN_INTERVAL = 0.08  # seconds: about 12 positions a second per person
    POSE_BURST = 5  # positions that may arrive together after a stall on the way
    ENTER_BURST = 12  # the same while somebody walks through doors
    POSE_TTL = 10.0  # seconds a position stays without news
    MEMBER_CACHE_TTL = 2.0
    TYPING_TTL = 6.0
    SIGNAL_TTL = 30.0
    SIGNAL_LIMIT = 64 << 10  # characters of a WebRTC message; real ones have some thousand
    VOICE_LIMIT = 100  # people of a room whose microphones are remembered
    HEARTBEAT = 15.0  # seconds between two writes that keep a session alive
    LEAVE_AFTER = 6.0  # seconds without stream and position until somebody counts as gone
    SILENT_AFTER = 30.0  # the same while their stream is open: a page that has no news answers the pings
    PLACELESS_AFTER = 60.0  # seconds in a room without a position; a presence that nobody keeps alive ends earlier
    HEARING_RANGE = 25.0  # metres outdoors
    MEMORY = 500  # people of whom the city remembers where they were last and what they have heard
    HEARD_LINES = 200  # of each of them
    # So many in so many seconds: per person, but questions to the AI staff ("ask") for all visitors together.
    RATES = {"chat": (5, 5.0), "act": (4, 5.0), "typing": (2, 1.0), "ask": (10, 600.0)}

    def __init__(self, *, history_limit: int = 50) -> None:
        self._lock = threading.RLock()
        self._history_limit = max(1, int(history_limit))
        self._subscribers: dict[str, set[queue.Queue[Event]]] = {}
        self._world: set[WorldSubscription] = set()
        # A "place" is a room id or OUTDOORS.
        self._chat_history: dict[str, deque[Event]] = {}
        self._voice_states: dict[str, dict[str, Event]] = {}
        self._signals: dict[tuple[str, str], deque[tuple[float, Event]]] = {}
        self._poses: dict[str, dict[str, Event]] = {}  # place -> person -> last position
        self._where: dict[str, str] = {}  # person -> place of that position; everybody is in one place only
        self._lost: dict[str, float] = {}  # person -> when they had a position for the last time
        self._last_place: dict[str, str] = {}  # person -> where they are, or were when the city heard of them last
        self._seats: dict[str, Event] = {}  # seat -> the event with which somebody sat down
        self._typing: dict[tuple[str, str], float] = {}  # (place, person) -> end
        self._working: dict[tuple[str, str], float] = {}  # (room, AI staff at their task) -> end without further news
        self._people: dict[str, list[dict[str, Any]]] = {}  # room -> live sessions at the last look
        self._looked = 0  # when that was; nobody looks while no browser is watching
        # The time of the last change of furniture and buildings. Browsers compare it with that of the state they have
        # loaded; it begins with the start of the server, before which anything may have changed.
        self.layout_rev = _now_ms()
        self._nodes: tuple[int, int] | None = None  # what `kernel.count_nodes` said when a change was told last
        self._buildings: dict[str, str | None] = {}  # room -> building
        # About the people who are connected to this process.
        self._pose_due: dict[str, float] = {}
        self._recent: dict[tuple[str, str], deque[float]] = {}
        self._members: dict[str, tuple[str, float, bool]] = {}  # person -> (place, checked at, has just entered)
        self._heard: dict[str, dict[str, int]] = {}  # person -> lines that have reached them -> when they were said
        self._active: dict[str, tuple[str, float]] = {}  # person -> (kind, last sign of life of their page here)
        self._touched: dict[str, float] = {}  # person -> last time their session was kept alive
        self._leaving: dict[str, tuple[str, float]] = {}  # person without a stream -> (kind, gone at)
        self._farewells: dict[str, tuple[float, float]] = {}  # person -> (time on their clock, when it came)
        self._elsewhere: dict[str, float] = {}  # person -> last sign of life in another process
        self._tasks: dict[str, str] = {}  # AI staff who work on a task in this process -> room
        self.task_results: dict[str, dict[str, Any]] = {}  # AI staff -> how their last task ended
        self.pose_stats = {"accepted": 0, "dropped_rate": 0, "dropped_old": 0, "dropped_gone": 0}
        # Running parts, only while a server uses the hub.
        self._enter_lock = threading.Lock()
        self._presence_lock = threading.Lock()
        self._servers = 0
        self._bus: RealtimeBus | None = None
        self._keeper: threading.Thread | None = None
        self._stopping = threading.Event()
        self._wake = threading.Event()
        self._idle = True
        self._began = 0.0
        self._alive_due = 0.0
        self._apply_by_type: dict[str, Callable[[Event], None]] = {
            "pose": self._apply_pose,
            "pose_gone": self._apply_pose_gone,
            "alive": self._apply_alive,
            "seat": self._apply_seat,
            "typing": self._apply_typing,
            "work": self._apply_work,
            "act": self._tell,
            "chat": self._apply_chat,
            "voice_state": self._apply_voice_state,
            "webrtc_signal": self._apply_signal,
            "moderation": self._apply_moderation,
            "layout": self._apply_layout,
            "document": self._tell,
        }

    # ------------------------------------------------------------------ servers
    def attach(self, kernel: DistraKernel) -> None:
        """A server starts to use the hub: find the other processes of this world and look after the state."""
        with self._lock:
            self._servers += 1
            if self._servers > 1:
                return
            self._began = time.monotonic()
            self._stopping = threading.Event()
            self._bus = RealtimeBus(kernel.root_dir, self._lock, receive=self._receive, state=self._known_events)
            self._keeper = threading.Thread(target=self._keep, args=(kernel, self._stopping), name="distra-realtime",
                                            daemon=True)
        self._bus.start()
        self._keeper.start()

    def detach(self) -> None:
        """The server stops; the last one ends the open streams and the threads."""
        with self._lock:
            if self._servers == 0:
                return
            self._servers -= 1
            if self._servers > 0:
                return
            bus, keeper, self._bus, self._keeper = self._bus, self._keeper, None, None
            for sub in self._world:
                sub.end("")
        self._stopping.set()
        self._wake.set()
        if bus is not None:
            bus.stop()
        if keeper is not None:
            keeper.join(timeout=5)

    @property
    def peers(self) -> int:
        """Other processes this hub talks to directly."""
        return self._bus.peers if self._bus is not None else 0

    # ------------------------------------------------------------------ subscribers
    def subscribe(self, room_id: str) -> queue.Queue[Event]:
        """Events of one room for code in this process; browsers use `subscribe_world`."""
        q: queue.Queue[Event] = queue.Queue(maxsize=128)
        with self._lock:
            self._subscribers.setdefault(room_id, set()).add(q)
        return q

    def unsubscribe(self, room_id: str, q: queue.Queue[Event]) -> None:
        with self._lock:
            subs = self._subscribers.get(room_id)
            if subs is not None:
                subs.discard(q)
                if not subs:
                    del self._subscribers[room_id]

    def subscribe_world(self, viewer: str, kind: str, room_id: str | None = None) -> WorldSubscription:
        """Everything that happens in the city. With `room_id` it serves an older client and does not count as a visit."""
        sub = WorldSubscription(viewer, kind, room_id)
        with self._lock:
            self._world.add(sub)
            if room_id is None:
                self._leaving.pop(viewer, None)
                self._active[viewer] = (kind, time.monotonic())
        self._wake.set()
        return sub

    def unsubscribe_world(self, sub: WorldSubscription, *, dead: bool = False) -> None:
        """`dead`: nothing has come back on this line for a while. Then the last position was the last sign of life."""
        with self._lock:
            self._world.discard(sub)
            if sub.room_id is None and sub.viewer not in self._viewers():
                seen = self._active.get(sub.viewer, ("", 0.0))[1] if dead else time.monotonic()
                self._leaving[sub.viewer] = (sub.kind, seen + self.LEAVE_AFTER)
        self._wake.set()

    def _viewers(self) -> dict[str, str]:
        """People with an open world stream here, and their kind."""
        return {sub.viewer: sub.kind for sub in self._world if sub.room_id is None}

    def _tell(self, event: Event) -> None:
        frame = Frame(event)
        for sub in self._world:
            sub.push(frame)

    def _tell_room(self, event: Event) -> None:
        for q in self._subscribers.get(event["room_id"] or OUTDOORS, ()):
            while True:
                try:
                    q.put_nowait(room_event(event))
                    break
                except queue.Full:
                    q.get_nowait()  # the oldest goes; the lock keeps others from filling the gap

    # ------------------------------------------------------------------ events
    def _emit(self, event: Event) -> None:
        """Something happened here: take it over and tell the other processes."""
        with self._lock:
            self._apply(event)
            if self._bus is not None:
                self._bus.publish(event)

    def _apply(self, event: Event) -> None:
        """Change the state and tell the subscribers. The caller holds the lock."""
        apply = self._apply_by_type.get(event["type"])
        if apply is not None:  # a newer version in the other process may know more
            apply(event)
            if self._idle:
                self._wake.set()

    def _receive(self, event: Event) -> None:
        if event["type"] == "presence_changed":
            self._wake.set()
            return
        if event["type"] == "pose":
            self._elsewhere[event["actor"]] = time.monotonic()
        elif event["type"] == "alive":
            self._elsewhere |= dict.fromkeys(event["actors"], time.monotonic())
        self._apply(event)

    def _known_events(self) -> list[Event]:
        """The state as events, for a process that has just connected."""
        chats = sorted((chat for history in self._chat_history.values() for chat in history), key=lambda c: c["ts"])
        voices = [self._voice_event(room_id, state) for room_id, states in self._voice_states.items()
                  for state in states.values()]
        work = [self._work_event(room_id, actor, True) for room_id, actor in self._working]
        return [*self._fresh_poses(), *self._seats.values(), *work, *voices, *chats[-200:]]

    # ------------------------------------------------------------------ positions (#47)
    def _fresh_poses(self, place: str | None = None) -> list[Event]:
        oldest = time.monotonic() - self.POSE_TTL
        rooms = self._poses.values() if place is None else (self._poses.get(place, {}),)
        return [{k: v for k, v in pose.items() if k != "_at"} for room in rooms for pose in room.values()
                if pose["_at"] >= oldest]

    def get_poses(self, room_id: str) -> dict[str, Event]:
        with self._lock:
            return {pose["actor"]: room_event(pose) for pose in self._fresh_poses(room_id)}

    def _pose_of(self, actor: str) -> Event | None:
        return self._poses[self._where[actor]][actor] if actor in self._where else None

    def _is_member(self, kernel: DistraKernel, place: str, actor: str) -> bool:
        now = time.monotonic()
        with self._lock:
            known = self._members.get(actor)
        if known is not None and known[0] == place and now - known[1] <= self.MEMBER_CACHE_TTL:
            return True
        if place == OUTDOORS:
            if any(s.actor == actor for people in kernel.list_live_presence().values() for s in people):
                return False
        else:
            session = next((s for s in kernel.list_room_sessions(place) if s.actor == actor), None)
            if session is None:
                return False
            if not kernel.session_is_live(session):  # back after a long silence, for example a sleeping laptop
                kernel.move_presence(place, actor=actor, actor_kind=session.actor_kind)
        with self._lock:
            self._members[actor] = (place, now, False)
        return True

    def require_here(self, kernel: DistraKernel, room_id: str | None, actor: str) -> None:
        """Only somebody who is in the room (or, for None, outdoors) may act there."""
        if not self._is_member(kernel, room_id or OUTDOORS, actor):
            raise PermissionDeniedError(f"'{actor}' bu odada değil." if room_id else f"'{actor}' dışarıda değil.")

    def publish_pose(self, kernel: DistraKernel, room_id: str | None, actor: str, *, x: Any, y: Any, z: Any,
                     yaw: Any, mode: str = "stand", seat: str | None = None, look: str | None = None, seq: Any = None,
                     ct: Any = None, w: Any = None, kind: str = "human",
                     enter: Callable[[], object] | None = None) -> Event:
        """Share where a person stands and which way they face.

        In a room, metres from its centre, and `w`, how wide the room is for the sender; outdoors (`room_id` None),
        metres of the world. Only for the place one is in; `enter` moves the person there first. Positions that come
        too fast, later than a newer one, or from a room that has just been removed are dropped, not queued.
        """
        numbers = [_number(v) for v in (x, y, z, yaw)]
        limit = 500 if room_id else 20_000
        if None in numbers or any(abs(v) > limit for v in numbers[:3] if v is not None):
            raise ValueError("Konum geçersiz ya da sınırların çok dışında.")
        if mode not in POSE_MODES:
            raise ValueError(f"Bilinmeyen duruş: {mode}")
        room_id = room_id or None
        pose = {
            "type": "pose", "room_id": room_id, "actor": actor, "kind": kind,
            **{k: round(v or 0.0, 3) for k, v in zip(("x", "y", "z"), numbers, strict=False)},
            "yaw": round(numbers[3] or 0.0, 4), "mode": mode, "look": look, "seq": _number(seq), "ct": _number(ct),
            "w": _number(w),
        }
        if enter is None:
            if self._overtaken(pose):
                return self._drop_overtaken(actor)
            if room_id and not self._is_member(kernel, room_id, actor) and not kernel.has_node(room_id):
                return self._drop("gone")  # somebody has just removed the room; the page of this person will hear it too
            self.require_here(kernel, room_id, actor)
            if not self._in_time(pose, self.POSE_BURST):
                return self._drop("rate")
            return self._accept(kernel, pose, seat)
        # One after the other, so that the database and the positions agree on the last room.
        with self._enter_lock:
            if self._overtaken(pose, entering=True):
                return self._drop_overtaken(actor)
            if not self._in_time(pose, self.ENTER_BURST):
                return self._drop("rate")
            if not self._has_just_entered(actor, room_id or OUTDOORS):
                if room_id and not kernel.has_node(room_id):
                    return self._drop("gone")
                enter()
                with self._lock:
                    self._members[actor] = (room_id or OUTDOORS, time.monotonic(), True)
                    self._touched[actor] = time.monotonic()
            answer = self._accept(kernel, pose, seat, entering=True)
        self.presence_changed(kernel)
        return answer

    def _drop(self, reason: str, **more: Any) -> Event:
        with self._lock:
            self.pose_stats[f"dropped_{reason}"] += 1
        return {"accepted": False, "reason": reason, **more}

    def _drop_overtaken(self, actor: str) -> Event:
        """`newest`, the number of the position that counts, tells the page whether it was one of its own."""
        with self._lock:
            return self._drop("old", newest=(self._pose_of(actor) or {}).get("seq"))

    def _accept(self, kernel: DistraKernel, pose: Event, seat: str | None, *, entering: bool = False) -> Event:
        if seat and seat not in self._seats and is_elsewhere(kernel, seat, pose["room_id"]):
            seat = None
        actor, now, now_ms = pose["actor"], time.monotonic(), _now_ms()
        with self._lock:
            if self._overtaken(pose, entering=entering):  # by a request that was answered while this one was checked
                return self._drop_overtaken(actor)
            self._active[actor] = (pose["kind"], now)
            self._farewells.pop(actor, None)
            if actor in self._leaving:
                self._leaving[actor] = (pose["kind"], now + self.LEAVE_AFTER)
            last = self._pose_of(actor)
            # Later than the last one also when somebody sets the clock of the computer back.
            self._emit({**pose, "seat": self._seat_for(actor, pose["room_id"], seat, last),
                        "t": max(now_ms, last["t"] + 1) if last else now_ms})
            self.pose_stats["accepted"] += 1
        return {"accepted": True}

    def _in_time(self, pose: Event, burst: int) -> bool:
        """Count one more position. False: the last ones are too close.

        With the sender's clock the picture stays smooth although a few positions arrive at once.
        """
        now = time.monotonic()
        with self._lock:
            due = max(now, self._pose_due.get(pose["actor"], 0.0))
            if due - now > (burst * self.POSE_MIN_INTERVAL if pose["ct"] is not None else 0):
                return False
            self._pose_due[pose["actor"]] = due + self.POSE_MIN_INTERVAL
            return True

    def _has_just_entered(self, actor: str, place: str) -> bool:
        """Browsers repeat `enter` until they have the answer; one write to the database is enough."""
        with self._lock:
            known = self._members.get(actor)
        return known is not None and known[0] == place and known[2] and (
            time.monotonic() - known[1] <= self.MEMBER_CACHE_TTL)

    def _overtaken(self, pose: Event, *, entering: bool = False) -> bool:
        """True for a position that a newer one has overtaken on the way.

        Every page counts its positions (`seq`) from the time at which it was loaded, on the clock of its computer
        (`ct`). So on one computer the larger number is the newer one. Two computers cannot be compared: there the
        one on which the person entered last counts.
        """
        with self._lock:
            last = self._pose_of(pose["actor"])
            farewell, _ = self._farewells.get(pose["actor"], (None, 0))
        if farewell is not None and pose["ct"] is not None and pose["ct"] <= farewell and not entering:
            return True
        if last is None or last["seq"] is None or pose["seq"] is None:
            return False
        behind = last["seq"] - pose["seq"]
        if last["ct"] is None or pose["ct"] is None:
            return not entering and 0 <= behind < 50 and _now_ms() - last["t"] < 2000
        same_computer = abs(behind) < 1000 or abs((_now_ms() - pose["ct"]) - (last["t"] - last["ct"])) < 5000
        return behind >= 0 if same_computer else not entering

    def _seat_for(self, actor: str, room_id: str | None, seat: str | None, last: Event | None) -> str | None:
        """The seat of a new position. Who walks away frees the seat; who sits has it, unless it is taken."""
        mine = next((held for held in self._seats.values() if held["actor"] == actor), None)
        if mine is not None and mine["seat"] != seat and (mine["room_id"] != room_id or (last and last["seat"])):
            self._stand_up(actor)
        if seat and self.take_seat(room_id, actor, seat) is None:
            return seat
        return None

    def close_view(self, actor: str, kind: str, *, seq: Any = None, ct: Any = None) -> None:
        """The person closed the 3D view: no position, no seat; without a sign of life soon no presence either.

        `seq`, `ct`: number and time of the farewell. It does not count if a newer page of the same person has already
        sent a position.
        """
        number, clock = _number(seq), _number(ct)
        with self._lock:
            last = self._pose_of(actor) or {}
            if any(mine is not None and theirs is not None and mine < theirs
                   for mine, theirs in ((number, last.get("seq")), (clock, last.get("ct")))):
                return
            if clock is not None:
                self._farewells[actor] = (clock, time.monotonic())  # the last steps may still be on the way
            self._active.pop(actor, None)
            self._emit({"type": "pose_gone", "actor": actor})
            if actor not in self._viewers():
                self._leaving[actor] = (kind, time.monotonic() + self.LEAVE_AFTER)
        self._wake.set()

    def _apply_pose(self, pose: Event) -> None:
        actor, place = pose["actor"], pose["room_id"] or OUTDOORS
        last = self._pose_of(actor)
        if last is not None:
            if pose["t"] < last["t"]:
                return  # two processes have just told each other what they know
            if self._where[actor] != place:
                del self._poses[self._where[actor]][actor]
                self._stop_typing(actor)
            left = last["seat"] if last["seat"] != pose["seat"] else None
            if left and self._seats.get(left, {}).get("actor") == actor:
                self._free(left)  # that they stood up got lost when another process crashed
        self._poses.setdefault(place, {})[actor] = {**pose, "_at": time.monotonic()}
        self._where[actor] = self._last_place[actor] = place
        if pose["seat"] and pose["seat"] not in self._seats:  # this process has stood still and thought that they had left
            self._apply_seat({"type": "seat", "room_id": pose["room_id"], "seat": pose["seat"], "actor": actor, "t": pose["t"]})
        self._tell(pose)
        self._tell_room(pose)

    def _apply_pose_gone(self, event: Event) -> None:
        actor = event["actor"]
        self._stop_typing(actor)
        for seat in [seat for seat, held in self._seats.items() if held["actor"] == actor]:
            self._free(seat)
        place = self._where.pop(actor, None)
        if place is not None:
            del self._poses[place][actor]
            self._lost[actor] = time.monotonic()
            self._tell({"type": "pose_gone", "actor": actor})

    def _apply_alive(self, event: Event) -> None:
        for actor in event["actors"]:
            pose = self._pose_of(actor)
            if pose is not None:
                pose["_at"] = time.monotonic()

    # ------------------------------------------------------------------ seats
    def take_seat(self, room_id: str | None, actor: str, seat: str | None) -> str | None:
        """Take a seat, or stand up with None. Returns who sits there if somebody else does."""
        with self._lock:
            held = self._seats.get(seat) if seat else None
            if held is not None:
                return held["actor"] if held["actor"] != actor else None
            self._stand_up(actor)
            if seat:
                self._emit({"type": "seat", "room_id": room_id, "seat": seat, "actor": actor, "t": _now_ms()})
            return None

    def _stand_up(self, actor: str) -> None:
        for seat, held in list(self._seats.items()):
            if held["actor"] == actor:
                self._emit({"type": "seat", "room_id": held["room_id"], "seat": seat, "actor": None, "by": actor})

    def _apply_seat(self, event: Event) -> None:
        seat, actor = event["seat"], event["actor"]
        held = self._seats.get(seat)
        if actor is None:
            if held is not None and held["actor"] == event["by"]:
                self._free(seat)
            return
        # Two processes may give away the same seat at the same moment. The earlier one counts, everywhere.
        if held is not None and (held["t"], held["actor"]) <= (event["t"], actor):
            if held["actor"] != actor and self._bus is not None:
                self._bus.publish(held)  # the other one may have forgotten who sits here
            return
        for other in [other for other, taken in self._seats.items() if taken["actor"] == actor and other != seat]:
            self._free(other)
        self._seats[seat] = event
        self._tell(event)

    def _free(self, seat: str) -> None:
        held = self._seats.pop(seat)
        self._tell({"type": "seat", "room_id": held["room_id"], "seat": seat, "actor": None})

    # ------------------------------------------------------------------ gestures, typing
    def allow(self, action: str, actor: str) -> bool:
        """Count one more `action` of this person. False: too many in a short time."""
        count, seconds = self.RATES[action]
        now = time.monotonic()
        with self._lock:
            recent = self._recent.setdefault((action, actor), deque(maxlen=count))
            if len(recent) == count and now - recent[0] < seconds:
                return False
            recent.append(now)
            return True

    def act(self, kernel: DistraKernel, room_id: str | None, actor: str, act: str) -> None:
        """A gesture that everybody around sees."""
        if act not in ACTS:
            raise ValueError(f"Bilinmeyen hareket: {act}")
        self.require_here(kernel, room_id, actor)
        self.require_unmuted(kernel, room_id, actor)
        self._emit({"type": "act", "room_id": room_id or None, "actor": actor, "act": act, "t": _now_ms()})

    def set_typing(self, room_id: str | None, actor: str, on: bool, *, seconds: float = TYPING_TTL) -> None:
        self._emit({"type": "typing", "room_id": room_id or None, "actor": actor, "on": on, "seconds": seconds})

    def _apply_typing(self, event: Event) -> None:
        key = (event["room_id"] or OUTDOORS, event["actor"])
        known = key in self._typing
        if event["on"]:
            self._typing[key] = time.monotonic() + event["seconds"]
        else:
            self._typing.pop(key, None)
        if known != event["on"]:
            self._tell({"type": "typing", "room_id": event["room_id"], "actor": event["actor"], "on": event["on"]})

    def _stop_typing(self, actor: str) -> None:
        for place, person in [key for key in self._typing if key[1] == actor]:
            self._apply_typing({"room_id": None if place == OUTDOORS else place, "actor": person, "on": False})

    # ------------------------------------------------------------------ AI staff at work
    def begin_work(self, room_id: str, actor: str) -> bool:
        """Somebody of the AI staff starts with a task; everybody sees them work until `end_work`. False: they already do."""
        with self._lock:
            if self.is_working(actor):
                return False
            self._tasks[actor] = room_id
            self._emit(self._work_event(room_id, actor, True))
            return True

    def end_work(self, actor: str) -> None:
        with self._lock:
            room_id = self._tasks.pop(actor, None)
            if room_id is not None:
                self._emit(self._work_event(room_id, actor, False))

    def is_working(self, actor: str) -> bool:
        with self._lock:
            return actor in self._tasks or any(person == actor for _, person in self._working)

    @staticmethod
    def _work_event(room_id: str, actor: str, on: bool) -> Event:
        return {"type": "work", "room_id": room_id, "actor": actor, "on": on}

    def _apply_work(self, event: Event) -> None:
        key = (event["room_id"], event["actor"])
        if (key in self._working) != event["on"]:
            self._wake.set()  # the look at who is where tells it
        if event["on"]:
            self._working[key] = time.monotonic() + self.POSE_TTL
        else:
            self._working.pop(key, None)

    # ------------------------------------------------------------------ chat
    def require_unmuted(self, kernel: DistraKernel, room_id: str | None, actor: str) -> None:
        """Nobody speaks into a house in which they are silenced, or out of which they were sent."""
        if room_id and kernel.is_actor_banned(actor, room_id):
            raise PermissionDeniedError(f"'{actor}' bu mekândan yasaklı.")
        if room_id and kernel.is_actor_muted(actor, room_id):
            raise PermissionDeniedError(f"'{actor}' bu mekânda susturulmuş durumda.")

    def publish_chat(self, kernel: DistraKernel, room_id: str | None, actor: str, text: str, *, ttl_ms: int = 7000,
                     mode: str = "say", to: str | None = None, client_id: str | None = None,
                     kind: str = "human") -> Event:
        """Say something in a room or outdoors (`room_id` None).

        `say` reaches the room (outdoors: people within HEARING_RANGE), `shout` the whole building (outdoors:
        everybody outdoors), `whisper` only the person `to`.
        """
        actor = (actor or "").strip()
        text = (text or "").encode("utf-8", "ignore").decode().strip()
        longest = LONGEST_SPEECH if kind == "agent" else LONGEST_LINE
        text = text if len(text) <= longest else text[:longest - 1].rstrip() + "…"
        to = (to or "").strip() if mode == "whisper" else None
        if not actor:
            raise ValueError("actor gerekli")
        if not text:
            raise ValueError("Sohbet mesajı boş olamaz.")
        if mode not in CHAT_MODES:
            raise ValueError(f"Bilinmeyen konuşma biçimi: {mode}")
        if room_id and kind != "agent":  # agents speak where a person asked them
            kernel.require_room_access(actor, room_id)
        self.require_unmuted(kernel, room_id, actor)
        if mode == "whisper":
            if not to or to == actor:
                raise ValueError("Fısıltı için başka bir kişi seçin.")
            self._require_reachable(kernel, actor, to)
        with self._lock:
            pose = self._pose_of(actor) if self._where.get(actor) == (room_id or OUTDOORS) else None
        if not room_id and pose is None:
            raise PermissionDeniedError(f"'{actor}' dışarıda değil.")
        chat = {
            "type": "chat", "id": uuid.uuid4().hex[:12], "room_id": room_id or None, "actor": actor, "kind": kind,
            "text": text, "mode": mode, "to": to, "client_id": client_id,
            "ttl_ms": min(60_000, max(1000, int(ttl_ms))), "ts": _now_ms(),
            "x": pose["x"] if pose else None, "z": pose["z"] if pose else None,
        }
        self._emit(chat)
        return chat

    def _require_reachable(self, kernel: DistraKernel, actor: str, to: str) -> None:
        """`to` has to be somewhere `actor` may see, and not where `actor` may not speak. A whisper goes through walls."""
        with self._lock:
            place = self._where.get(to)
            watching = to in self._viewers() and to in self._active
        if place == OUTDOORS:
            return
        rooms = [room for room, people in kernel.list_live_presence().items() if any(s.actor == to for s in people)]
        seen = [room for room in rooms if not kernel.strict_acl or kernel.can_read(actor, room)]
        if not (seen if rooms else watching):  # the answer does not betray who is in a closed room
            raise RealtimeRefused(404, f"'{to}' şu anda burada değil.", reason="absent")
        if any(kernel.is_actor_banned(actor, room) for room in seen):
            raise PermissionDeniedError(f"'{to}' şu anda çıkarıldığınız bir mekânda.")
        if any(kernel.is_actor_muted(actor, room) for room in seen):
            raise PermissionDeniedError(f"'{to}' şu anda susturulduğunuz bir mekânda.")

    def _apply_chat(self, chat: Event) -> None:
        history = self._chat_history.setdefault(chat["room_id"] or OUTDOORS, deque(maxlen=self._history_limit))
        if any(known["id"] == chat["id"] for known in history):
            return
        if history and chat["ts"] < history[-1]["ts"]:
            merged = sorted([*history, chat], key=lambda c: c["ts"])
            history.clear()
            history.extend(merged)
        else:
            history.append(chat)
        if _now_ms() - chat["ts"] > 10_000:
            return  # old news from a process that has just connected
        self._stop_typing(chat["actor"])
        self._tell(chat)
        if chat["mode"] != "whisper":
            self._tell_room(chat)

    def get_chat_history(self, room_id: str, viewer: str = "") -> list[Event]:
        """The last lines of a room as `viewer` heard them; whispers only for the two people concerned."""
        with self._lock:
            return [room_event(chat) for chat in self._chat_history.get(room_id, ())
                    if chat["mode"] != "whisper" or (viewer and viewer in (chat["actor"], chat["to"]))]

    def hears(self, kernel: DistraKernel, viewer: str, chat: Event, *, guest: bool = False) -> bool:
        """Whether a line reaches a person, or has reached them before: a page that is loaded again may read it again.

        Whoever has no place at the moment, because their page is loading or their line is gone, hears what is said where
        they were last, and nothing from elsewhere. Of somebody who has only just come no place is known: a guest then
        hears nothing yet, people of the city begin with all that has been said.
        """
        if viewer in (chat["actor"], chat["to"]):
            return True
        if chat["mode"] == "whisper":
            return False
        with self._lock:
            heard = self._heard.setdefault(viewer, {})
            if chat["id"] in heard:
                return True
            pose = self._pose_of(viewer)
            places = {self._where[viewer]} if pose else {
                room for room, people in self._people.items() if any(p["actor"] == viewer for p in people)}
            if not places and viewer in self._last_place:
                places = {self._last_place[viewer]}
        if not (self._reaches(kernel, places, pose, chat) if places else not guest):
            return False
        with self._lock:
            heard[chat["id"]] = chat["ts"]
            if len(heard) > self.HEARD_LINES:
                del heard[min(heard, key=heard.__getitem__)]
        return True

    def _reaches(self, kernel: DistraKernel, places: set[str], pose: Event | None, chat: Event) -> bool:
        spoken = chat["room_id"] or OUTDOORS
        if spoken in places:
            return not (spoken == OUTDOORS and chat["mode"] == "say" and pose and math.hypot(
                pose["x"] - chat["x"], pose["z"] - chat["z"]) > self.HEARING_RANGE)
        if chat["mode"] != "shout" or spoken == OUTDOORS:
            return False
        building = self._building(kernel, spoken)
        return building is not None and any(self._building(kernel, place) == building for place in places)

    def _building(self, kernel: DistraKernel, place: str) -> str | None:
        if place == OUTDOORS:
            return None
        if place not in self._buildings:
            try:
                building = kernel.find_parent_building(place)
            except KernelError:  # the room is gone
                building = None
            self._buildings[place] = building.id if building is not None else None
        return self._buildings[place]

    # ------------------------------------------------------------------ voice
    def get_voice_states(self, room_id: str) -> dict[str, Event]:
        with self._lock:
            return {actor: dict(state) for actor, state in self._voice_states.get(room_id, {}).items()}

    def set_voice_state(self, kernel: DistraKernel, room_id: str, actor: str, *, mic_on: bool = False) -> Event:
        clean_actor = (actor or "").strip()
        if not clean_actor:
            raise ValueError("actor gerekli")
        kernel.require_room_access(clean_actor, room_id)
        if mic_on:
            self.require_unmuted(kernel, room_id, clean_actor)
        with self._lock:
            self._emit(self._voice_event(room_id, {"actor": clean_actor, "mic_on": bool(mic_on),
                                                   "updated_at": _now_iso()}))
            return self._full_voice_event(room_id, clean_actor)

    @staticmethod
    def _voice_event(room_id: str, state: Event, *, left: bool = False) -> Event:
        return {"type": "voice_state", "room_id": room_id, "actor": state["actor"], "mic_on": state["mic_on"],
                "ts": state["updated_at"], "left": left}

    def _apply_voice_state(self, event: Event) -> None:
        room_id, actor = event["room_id"], event["actor"]
        states = self._voice_states.setdefault(room_id, {})
        if event["left"]:
            if states.pop(actor, None) is None:
                return
        else:
            if actor in states and states[actor]["updated_at"] > event["ts"]:
                return
            states[actor] = {"actor": actor, "mic_on": event["mic_on"], "recording_disabled": True,
                             "updated_at": event["ts"]}
            if len(states) > self.VOICE_LIMIT:  # some have left while nobody was looking
                del states[next(iter(states))]
        told = self._full_voice_event(room_id, actor)
        self._tell(told)
        self._tell_room(told)

    def _turn_off_microphone(self, room_id: str, actor: str) -> None:
        """This person has left the room."""
        state = self._voice_states.get(room_id, {}).get(actor)
        if state is not None:
            self._emit(self._voice_event(room_id, {**state, "mic_on": False}, left=True))

    def _full_voice_event(self, room_id: str, actor: str) -> Event:
        states = self.get_voice_states(room_id)
        mine = states.get(actor)
        return {"type": "voice_state", "room_id": room_id, "actor": actor, "mic_on": bool(mine and mine["mic_on"]),
                "recording_disabled": True, "state": mine, "voice_states": states, "ts": _now_iso()}

    def send_signal(self, kernel: DistraKernel, room_id: str, from_actor: str, to_actor: str, signal_type: str,
                    payload: Any) -> Event:
        """Pass on a WebRTC message between two people in the same room."""
        sender = (from_actor or "").strip()
        recipient = (to_actor or "").strip()
        sig_type = (signal_type or "").strip().lower()
        if sig_type not in self.ALLOWED_SIGNAL_TYPES:
            raise ValueError(f"Geçersiz WebRTC sinyal türü: {signal_type}")
        if not sender or not recipient:
            raise ValueError("from_actor ve to_actor gerekli")
        if sender == recipient:
            raise ValueError("Aktör kendi kendine WebRTC sinyali gönderemez.")
        if len(json.dumps(payload)) > self.SIGNAL_LIMIT:  # it waits in memory and has to pass between the processes
            raise ValueError("WebRTC sinyali çok büyük.")

        if kernel.strict_acl:
            kernel.require_room_access(sender, room_id)
            kernel.require_room_access(recipient, room_id)
        if kernel.is_actor_muted(sender, room_id):
            raise PermissionDeniedError(f"'{sender}' susturulduğu için ses sinyali gönderemez.")

        active_actors = {s.actor for s in kernel.list_room_sessions(room_id, active_only=True)}
        if sender not in active_actors or recipient not in active_actors:
            raise PermissionDeniedError(
                "WebRTC sinyali yalnızca aynı odada aktif oturumu olan katılımcılar arasında gönderilebilir."
            )
        signal = {"id": uuid.uuid4().hex[:12], "type": "webrtc_signal", "room_id": room_id, "from_actor": sender,
                  "to_actor": recipient, "signal_type": sig_type, "payload": payload, "ts": _now_iso()}
        self._emit(signal)
        return signal

    def _apply_signal(self, signal: Event) -> None:
        box = self._signals.setdefault((signal["room_id"], signal["to_actor"]), deque(maxlen=64))
        box.append((time.monotonic(), signal))
        self._tell(signal)
        self._tell_room(signal)

    def poll_signals(self, room_id: str, actor: str) -> list[Event]:
        oldest = time.monotonic() - self.SIGNAL_TTL
        with self._lock:
            box = self._signals.pop((room_id, (actor or "").strip()), ())
            return [signal for at, signal in box if at >= oldest]

    # ------------------------------------------------------------------ moderation, layout
    def broadcast_moderation(self, room_id: str, *, action: str, target_actor: str, by_actor: str,
                             was_here: bool = False) -> Event:
        """Tell one room of the building what its owner decided about a guest. `was_here`: the guest was in this room."""
        event = {
            "type": "moderation", "room_id": room_id, "action": action, "target_actor": (target_actor or "").strip(),
            "by_actor": by_actor, "mic_on": False if action in ("mute", "kick") else None, "recording_disabled": True,
            "was_here": was_here, "ts": _now_iso(),
        }
        self._emit(event)
        return event

    def _apply_moderation(self, event: Event) -> None:
        room_id, target = event["room_id"], event["target_actor"]
        if event["mic_on"] is False and target:
            self._voice_states.setdefault(room_id, {})[target] = {
                "actor": target, "mic_on": False, "recording_disabled": True, "updated_at": event["ts"]}
        self._tell(event)
        self._tell_room(event)
        if event["action"] == "kick":
            self._members.pop(target, None)
            if event["was_here"] or self._where.get(target) == room_id:
                self._apply_pose_gone({"actor": target})
                self.end_streams(target, "visitor", "kicked")

    def publish_layout(self, kernel: DistraKernel, room_id: str | None) -> None:
        """Furniture, documents or a building changed (None: more than one room): browsers load the state again."""
        nodes = kernel.count_nodes()
        with self._lock:
            self._emit({"type": "layout", "room_id": room_id, "rev": max(self.layout_rev + 1, _now_ms()), "nodes": nodes})

    def _apply_layout(self, event: Event) -> None:
        self.layout_rev = max(self.layout_rev, event["rev"])
        self._nodes = (event["nodes"][0], event["nodes"][1])
        self._buildings = {}
        self._tell({"type": "layout", "room_id": event["room_id"], "rev": event["rev"]})

    def publish_document(self, kernel: DistraKernel, node_id: str) -> None:
        """Somebody has written in a document: whoever has it open reads it again."""
        room_id = room_of(kernel, node_id)
        if room_id is not None:
            self._emit({"type": "document", "room_id": room_id, "id": node_id})

    def read_layout(self, kernel: DistraKernel) -> int:
        """Tell what other programs (command line, agents) have created or deleted. Returns `layout_rev`."""
        nodes = kernel.count_nodes()
        with self._lock:
            told, self._nodes = self._nodes, nodes
        if told is not None and nodes != told:
            added = kernel.nodes_after(told[1], limit=20)
            rooms = {room_of(kernel, node_id) for node_id in added}
            if nodes[0] != told[0] + len(added) or None in rooms:
                rooms = {None}
            for room_id in rooms:
                self.publish_layout(kernel, room_id)
        return self.layout_rev

    # ------------------------------------------------------------------ presence
    def presence_changed(self, kernel: DistraKernel, actor: str | None = None) -> None:
        """Somebody entered or left a room through this process: tell it now, not at the next look.

        `actor`: a person who was moved by something else than their position.
        """
        with self._lock:
            if actor is not None:
                self._members.pop(actor, None)
            if self._bus is not None:
                self._bus.publish({"type": "presence_changed"})
        self._read_presence(kernel)

    def leave(self, kernel: DistraKernel, actor: str, kind: str, *, lapsed: bool = False) -> None:
        """The person is gone from this city: no session, no position, no seat.

        Their last steps may still be on the way: none of them counts until the person enters again. `lapsed`: they said
        no goodbye, nothing was heard of them for a while; so they may go on, for example after the sleep of a computer.
        """
        kernel.move_presence(None, actor=actor, actor_kind=kind)
        with self._lock:
            if not lapsed:
                self._farewells[actor] = (math.inf, time.monotonic())
            self._active.pop(actor, None)
            self._leaving.pop(actor, None)
            self._emit({"type": "pose_gone", "actor": actor})
            for room_id in self._voice_states:
                self._turn_off_microphone(room_id, actor)
        self.presence_changed(kernel, actor)

    def end_streams(self, viewer: str, kind: str, reason: str) -> None:
        """Close what this person has open here; the browser is told the reason and does not dial again."""
        with self._lock:
            for sub in self._world:
                if sub.viewer == viewer and sub.kind == kind:
                    sub.end(reason)

    def _read_presence(self, kernel: DistraKernel) -> None:
        """Compare who is where with the last look and tell what changed."""
        if not self._world:
            return
        with self._presence_lock:  # one after the other: an older look must not overwrite a newer one
            looked, sessions = _now_ms(), kernel.list_live_presence()
            with self._lock:
                self._looked = looked
                people = {room_id: [self._person(session) for session in here] for room_id, here in sessions.items()}
                before, self._people = self._people, people
                for room_id in [*people, *(room for room in before if room not in people)]:
                    now, old = people.get(room_id, []), before.get(room_id, [])
                    if now == old:
                        continue
                    self._tell({"type": "presence", "room_id": room_id, "people": now})
                    self._last_place |= {p["actor"]: room_id for p in now if p["actor"] not in self._where}
                    for actor in {p["actor"] for p in old} - {p["actor"] for p in now}:
                        self._turn_off_microphone(room_id, actor)
                        self._members.pop(actor, None)

    def _person(self, session: Session) -> dict[str, Any]:
        """Somebody in the list of a room, with what only the live state knows about them."""
        person = presence_row(session)
        if (session.oda_id, session.actor) in self._working:
            person["working"] = True
        if session.actor_kind != "agent" and self._is_placeless(session):
            person["placeless"] = True
        return person

    def _is_placeless(self, session: Session) -> bool:
        """They have been in the room for a while without a position: they use the 2D page or a program.

        A page may show them at any place in the room. It must not do so with somebody who is on the way here, whose 3D
        view is still loading or who has just closed it.
        """
        actor, now = session.actor, time.monotonic()
        if actor in self._where or actor in self._elsewhere or actor in self._viewers():
            return False
        if now - self._began < self.LEAVE_AFTER:
            return False  # the other processes are only just telling whom they know
        return min(seconds_since(session.joined_at), now - self._lost.get(actor, -math.inf)) > self.PLACELESS_AFTER

    def world_state(self, kernel: DistraKernel, sub: WorldSubscription) -> dict[str, Any]:
        """Everything a stream begins with; `realtime_stream` leaves out what its viewer may not see."""
        self._read_presence(kernel)
        self.read_layout(kernel)
        now = time.monotonic()
        with self._lock:
            sub.restart()
            return {
                "layout_rev": self.layout_rev,
                "presence": dict(self._people),
                "poses": self._fresh_poses(),
                "seats": list(self._seats.values()),
                "voice": {room: {p["actor"]: states[p["actor"]] for p in self._people.get(room, ())
                                 if p["actor"] in states} for room, states in self._voice_states.items()},
                "typing": [key for key, end in self._typing.items() if end > now],
                "chat": sorted((chat for history in self._chat_history.values() for chat in history),
                               key=lambda chat: chat["ts"]),
            }

    def snapshot(self, room_id: str, viewer: str = "") -> Event:
        """What the per-room stream begins with."""
        return {
            "type": "snapshot",
            "room_id": room_id,
            "chat_history": self.get_chat_history(room_id, viewer),
            "voice_states": self.get_voice_states(room_id),
            "poses": self.get_poses(room_id),
            "recording_disabled": True,
            "ts": _now_iso(),
        }

    # ------------------------------------------------------------------ housekeeping
    def _keep(self, kernel: DistraKernel, stopping: threading.Event) -> None:
        """What has to happen without a request: once a second while anything is going on, otherwise asleep."""
        while True:
            with self._lock:
                self._idle = not (self._world or self._where or self._seats or self._typing or self._working
                                  or self._leaving)
                timeout = None if self._idle else 1.0
            self._wake.wait(timeout)
            self._wake.clear()
            if stopping.is_set():
                return
            try:
                self._tick(kernel)
            except Exception:  # the database may be busy; the next second tries again
                LOGGER.exception("Realtime housekeeping failed")

    def _tick(self, kernel: DistraKernel) -> None:
        now, now_ms = time.monotonic(), _now_ms()
        with self._lock:
            self._active = {a: (kind, at) for a, (kind, at) in self._active.items() if now - at <= self.SILENT_AFTER}
            # An open stream keeps its viewer's position, because browsers hardly run timers in hidden tabs. But a proxy
            # on the way keeps the stream of a computer that has fallen asleep open as well: that page is silent.
            silent = self._viewers()
            viewers = {viewer: silent.pop(viewer) for viewer in list(silent) if viewer in self._active}
            if (viewers or self._tasks) and now >= self._alive_due:
                self._alive_due = now + self.POSE_TTL / 3
                if viewers:
                    self._emit({"type": "alive", "actors": list(viewers)})
                for actor, room_id in self._tasks.items():
                    self._emit(self._work_event(room_id, actor, True))
            for actor, place in list(self._where.items()):
                pose = self._poses[place][actor]
                gone = now - pose["_at"] > self.POSE_TTL
                if place != OUTDOORS and self._looked - pose["t"] > 1500:
                    # The session ended elsewhere (command line, moderation): nobody stands in a room they left.
                    gone = gone or all(p["actor"] != actor for p in self._people.get(place, ()))
                if gone:
                    self._apply_pose_gone({"actor": actor})
            for (place, actor), end in list(self._typing.items()):
                if now >= end:
                    self._apply_typing({"room_id": None if place == OUTDOORS else place, "actor": actor, "on": False})
            self._working = {key: end for key, end in self._working.items() if end > now}
            for seat, held in list(self._seats.items()):
                if held["actor"] not in self._where and now_ms - held["t"] > self.POSE_TTL * 1000:
                    self._free(seat)
            self._elsewhere = {a: at for a, at in self._elsewhere.items() if now - at < self.LEAVE_AFTER}
            leaving = [(actor, kind) for actor, (kind, at) in self._leaving.items() if now >= at]
            leaving += [(actor, kind) for actor, kind in silent.items() if actor in self._where]
            leaving = [(actor, kind) for actor, kind in leaving if actor not in self._elsewhere]
            self._leaving = {actor: (kind, at) for actor, (kind, at) in self._leaving.items() if now < at}
            self._farewells = {a: (ct, at) for a, (ct, at) in self._farewells.items() if now - at < self.LEAVE_AFTER}
            self._lost = {a: at for a, at in self._lost.items() if now - at < self.PLACELESS_AFTER}
            for memory in (self._last_place, self._heard):
                for actor in list(memory)[:-self.MEMORY]:
                    del memory[actor]
            here = {**{a: kind for a, (kind, at) in self._active.items() if now - at <= self.POSE_TTL}, **viewers}
            due = [(a, kind) for a, kind in here.items() if now - self._touched.get(a, -1e9) >= self.HEARTBEAT]
            self._touched = {a: at for a, at in self._touched.items() if a in here} | {a: now for a, _ in due}
            self._pose_due = {a: at for a, at in self._pose_due.items() if at > now}
            self._recent = {key: at for key, at in self._recent.items() if now - at[-1] < self.RATES[key[0]][1]}
            self._members = {a: known for a, known in self._members.items() if now - known[1] <= self.MEMBER_CACHE_TTL}
            self._signals = {key: box for key, box in self._signals.items() if now - box[-1][0] < self.SIGNAL_TTL}
        for actor, kind in leaving:
            self.leave(kernel, actor, kind, lapsed=True)
        for actor, kind in due:
            kernel.touch_presence(actor, kind)
        self._read_presence(kernel)
        if self._world:
            self.read_layout(kernel)
