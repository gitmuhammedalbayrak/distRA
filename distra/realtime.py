"""Room-scoped real-time SSE event hub and WebRTC signaling broker for distRA.

Strictly in-memory: speech bubbles, transient room history, and microphone state
are never persisted to disk or recorded.
"""

from __future__ import annotations

import math
import queue
import threading
import time
import uuid
from collections import deque
from datetime import UTC, datetime
from typing import Any

from .kernel import DistraKernel, PermissionDeniedError


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


class RoomRealtimeHub:
    """Thread-safe pub/sub event hub + WebRTC peer signaling scoped strictly per room."""

    ALLOWED_SIGNAL_TYPES = ("offer", "answer", "ice")

    def __init__(self, *, history_limit: int = 50) -> None:
        self._lock = threading.RLock()
        self._subscribers: dict[str, set[queue.Queue[dict[str, Any]]]] = {}
        self._chat_history: dict[str, deque[dict[str, Any]]] = {}
        self._voice_states: dict[str, dict[str, dict[str, Any]]] = {}
        self._signals: dict[tuple[str, str], deque[dict[str, Any]]] = {}
        self._history_limit = max(1, int(history_limit))
        # Live positions inside rooms (#47): last pose per (room, actor), never written to disk.
        self._poses: dict[str, dict[str, dict[str, Any]]] = {}
        self._pose_sent: dict[tuple[str, str], float] = {}
        self._member_cache: dict[tuple[str, str], float] = {}
        self.pose_stats = {"accepted": 0, "dropped_rate": 0, "bytes_out": 0}

    def subscribe(self, room_id: str) -> queue.Queue[dict[str, Any]]:
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=128)
        with self._lock:
            self._subscribers.setdefault(room_id, set()).add(q)
        return q

    def unsubscribe(self, room_id: str, q: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            subs = self._subscribers.get(room_id)
            if subs and q in subs:
                subs.discard(q)
            if subs is not None and not subs:
                self._subscribers.pop(room_id, None)

    def _broadcast(self, room_id: str, event: dict[str, Any]) -> None:
        with self._lock:
            subs = list(self._subscribers.get(room_id, ()))
        for q in subs:
            try:
                q.put_nowait(event)
            except queue.Full:
                try:
                    q.get_nowait()
                except queue.Empty:
                    pass
                try:
                    q.put_nowait(event)
                except queue.Full:
                    pass

    def get_chat_history(self, room_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._chat_history.get(room_id, ()))

    def get_voice_states(self, room_id: str) -> dict[str, dict[str, Any]]:
        with self._lock:
            states = self._voice_states.get(room_id, {})
            return {actor: dict(st) for actor, st in states.items()}

    def snapshot(self, room_id: str) -> dict[str, Any]:
        return {
            "type": "snapshot",
            "room_id": room_id,
            "chat_history": self.get_chat_history(room_id),
            "voice_states": self.get_voice_states(room_id),
            "poses": self.get_poses(room_id),
            "recording_disabled": True,
            "ts": _now_iso(),
        }

    # ------------------------------------------------------------------ live positions (#47)
    POSE_MIN_INTERVAL = 0.08  # seconds: at most 12.5 updates per second per person
    POSE_TTL = 10.0  # seconds a pose stays in the snapshot
    MEMBER_CACHE_TTL = 2.0

    def get_poses(self, room_id: str) -> dict[str, dict[str, Any]]:
        now = time.monotonic()
        with self._lock:
            room = self._poses.get(room_id, {})
            return {a: {k: v for k, v in p.items() if k != "_at"} for a, p in room.items()
                    if now - p["_at"] <= self.POSE_TTL}

    def _is_member(self, kernel: DistraKernel, room_id: str, actor: str) -> bool:
        key = (room_id, actor)
        now = time.monotonic()
        with self._lock:
            if now - self._member_cache.get(key, -1e9) <= self.MEMBER_CACHE_TTL:
                return True
        if not any(s.actor == actor for s in kernel.list_room_sessions(room_id)):
            return False
        with self._lock:
            self._member_cache[key] = now
        return True

    def publish_pose(self, kernel: DistraKernel, room_id: str, actor: str, *, x: Any, y: Any, z: Any,
                     yaw: Any) -> dict[str, Any]:
        """Share where a person stands inside a room (room-local metres) and which way they face.

        Only someone with a live session in that room may publish; updates faster than
        POSE_MIN_INTERVAL are dropped, not queued.
        """
        try:
            vals = [float(v) for v in (x, y, z, yaw)]
        except (TypeError, ValueError) as exc:
            raise ValueError("Konum sayısal olmalıdır.") from exc
        if not all(math.isfinite(v) for v in vals) or any(abs(v) > 500 for v in vals[:3]):
            raise ValueError("Konum geçersiz ya da oda sınırlarının çok dışında.")
        if not self._is_member(kernel, room_id, actor):
            raise PermissionDeniedError(f"'{actor}' bu odada değil; konum paylaşamaz.")
        now = time.monotonic()
        key = (room_id, actor)
        with self._lock:
            if now - self._pose_sent.get(key, -1e9) < self.POSE_MIN_INTERVAL:
                self.pose_stats["dropped_rate"] += 1
                return {"accepted": False, "reason": "rate"}
            self._pose_sent[key] = now
            pose = {"actor": actor, "x": round(vals[0], 3), "y": round(vals[1], 3), "z": round(vals[2], 3),
                    "yaw": round(vals[3], 4), "t": time.time()}
            self._poses.setdefault(room_id, {})[actor] = {**pose, "_at": now}
            self.pose_stats["accepted"] += 1
            subscribers = len(self._subscribers.get(room_id, ()))
        event = {"type": "pose", "room_id": room_id, **pose}
        self.pose_stats["bytes_out"] += subscribers * (len(str(event)) + 16)
        self._broadcast(room_id, event)
        return {"accepted": True}

    def forget_pose(self, room_id: str, actor: str) -> None:
        with self._lock:
            self._poses.get(room_id, {}).pop(actor, None)
            self._member_cache.pop((room_id, actor), None)

    def publish_chat(
        self,
        kernel: DistraKernel,
        room_id: str,
        actor: str,
        text: str,
        *,
        ttl_ms: int = 7000,
    ) -> dict[str, Any]:
        clean_actor = (actor or "").strip()
        clean_text = (text or "").strip()
        if not clean_actor:
            raise ValueError("actor gerekli")
        if not clean_text:
            raise ValueError("Sohbet mesajı boş olamaz.")

        if kernel.strict_acl:
            kernel.require_room_access(clean_actor, room_id)
        if kernel.is_actor_muted(clean_actor, room_id):
            raise PermissionDeniedError(f"'{clean_actor}' bu mekânda susturulmuş durumda.")

        event = {
            "id": uuid.uuid4().hex[:12],
            "type": "chat",
            "room_id": room_id,
            "actor": clean_actor,
            "text": clean_text[:500],
            "ttl_ms": max(1000, int(ttl_ms)),
            "ts": _now_iso(),
        }
        with self._lock:
            dq = self._chat_history.setdefault(room_id, deque(maxlen=self._history_limit))
            dq.append(event)
        self._broadcast(room_id, event)
        return event

    def set_voice_state(
        self,
        kernel: DistraKernel,
        room_id: str,
        actor: str,
        *,
        mic_on: bool = False,
    ) -> dict[str, Any]:
        clean_actor = (actor or "").strip()
        if not clean_actor:
            raise ValueError("actor gerekli")
        if kernel.strict_acl:
            kernel.require_room_access(clean_actor, room_id)
        want_mic = bool(mic_on)
        if want_mic and kernel.is_actor_muted(clean_actor, room_id):
            raise PermissionDeniedError(f"'{clean_actor}' susturulduğu için mikrofonunu açamaz.")

        state = {
            "actor": clean_actor,
            "mic_on": want_mic,
            "recording_disabled": True,
            "updated_at": _now_iso(),
        }
        with self._lock:
            room_states = self._voice_states.setdefault(room_id, {})
            room_states[clean_actor] = state
            snapshot_states = {k: dict(v) for k, v in room_states.items()}

        event = {
            "type": "voice_state",
            "room_id": room_id,
            "actor": clean_actor,
            "mic_on": want_mic,
            "recording_disabled": True,
            "voice_states": snapshot_states,
            "ts": _now_iso(),
        }
        self._broadcast(room_id, event)
        return event

    def send_signal(
        self,
        kernel: DistraKernel,
        room_id: str,
        from_actor: str,
        to_actor: str,
        signal_type: str,
        payload: Any,
    ) -> dict[str, Any]:
        sender = (from_actor or "").strip()
        recipient = (to_actor or "").strip()
        sig_type = (signal_type or "").strip().lower()
        if sig_type not in self.ALLOWED_SIGNAL_TYPES:
            raise ValueError(f"Geçersiz WebRTC sinyal türü: {signal_type}")
        if not sender or not recipient:
            raise ValueError("from_actor ve to_actor gerekli")
        if sender == recipient:
            raise ValueError("Aktör kendi kendine WebRTC sinyali gönderemez.")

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

        sig = {
            "id": uuid.uuid4().hex[:12],
            "type": "webrtc_signal",
            "room_id": room_id,
            "from_actor": sender,
            "to_actor": recipient,
            "signal_type": sig_type,
            "payload": payload,
            "ts": _now_iso(),
        }
        with self._lock:
            dq = self._signals.setdefault((room_id, recipient), deque(maxlen=64))
            dq.append(sig)
        self._broadcast(room_id, sig)
        return sig

    def poll_signals(self, room_id: str, actor: str) -> list[dict[str, Any]]:
        clean_actor = (actor or "").strip()
        with self._lock:
            dq = self._signals.get((room_id, clean_actor))
            if not dq:
                return []
            items = list(dq)
            dq.clear()
            return items

    def broadcast_moderation(
        self,
        room_id: str,
        *,
        action: str,
        target_actor: str,
        by_actor: str,
    ) -> dict[str, Any]:
        clean_target = (target_actor or "").strip()
        forced_mic_off = action in ("mute", "kick")
        with self._lock:
            if forced_mic_off and clean_target:
                room_states = self._voice_states.setdefault(room_id, {})
                room_states[clean_target] = {
                    "actor": clean_target,
                    "mic_on": False,
                    "recording_disabled": True,
                    "updated_at": _now_iso(),
                }
        event = {
            "type": "moderation",
            "room_id": room_id,
            "action": action,
            "target_actor": clean_target,
            "by_actor": by_actor,
            "mic_on": False if forced_mic_off else None,
            "recording_disabled": True,
            "ts": _now_iso(),
        }
        self._broadcast(room_id, event)
        return event
