"""GUI routes: realtime (split out of gui.py, #43)."""

from __future__ import annotations

import json
import queue
import urllib.request
from typing import Any

from ..kernel import KernelError, PermissionDeniedError
from ..network import DistraNetClient, NetworkError
from ..travel import get_travel_state
from ._context import RouteContext


def get_realtime_events(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/realtime/events"""
    hub = ctx.hub
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        actor = qs.get("actor", ["egemen"])[0]
        room_id = qs.get("room_id", [""])[0].strip()
        remote = qs.get("remote", ["0"])[0] == "1"
        once = qs.get("once", ["0"])[0] == "1"
        if not room_id:
            raise ValueError("room_id parametresi gerekli")
        if remote:
            st = get_travel_state(kernel)
            if not st.get("active") or not st.get("endpoint"):
                raise ValueError("Aktif uzak ziyaret oturumu yok.")
            if once:
                rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
                ch = rc.chat_history(room_id, actor=st.get("actor") or actor)
                snap = {
                    "type": "snapshot",
                    "room_id": room_id,
                    "chat_history": ch.get("history", []),
                    "voice_states": ch.get("voice_states", {}),
                    "recording_disabled": True,
                }
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(
                    f"event: snapshot\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n".encode()
                )
                self.wfile.flush()
                return
            # Stream from remote SSE server
            token_q = f"&token={urllib.parse.quote(st['token'])}" if st.get("token") else ""
            remote_sse_url = f"{st['endpoint']}/api/v1/realtime/events?room_id={urllib.parse.quote(room_id)}{token_q}"
            with urllib.request.urlopen(remote_sse_url, timeout=30.0) as resp:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                while True:
                    line = resp.readline()
                    if not line:
                        break
                    self.wfile.write(line)
                    if line == b"\n":
                        self.wfile.flush()
            return

        if kernel.strict_acl:
            kernel.require_room_access(actor, room_id)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close" if once else "keep-alive")
        self.end_headers()
        snap_bytes = (
            f"event: snapshot\ndata: {json.dumps(hub.snapshot(room_id), ensure_ascii=False)}\n\n"
        ).encode()
        self.wfile.write(snap_bytes)
        self.wfile.flush()
        if once:
            return
        sub_q = hub.subscribe(room_id)
        try:
            while True:
                try:
                    ev = sub_q.get(timeout=15.0)
                    frame = (
                        f"event: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"
                    ).encode()
                    self.wfile.write(frame)
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            return
        finally:
            hub.unsubscribe(room_id, sub_q)
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": str(exc)})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def get_chat_history(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/chat/history"""
    hub = ctx.hub
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        actor = qs.get("actor", ["egemen"])[0]
        room_id = qs.get("room_id", [""])[0].strip()
        remote = qs.get("remote", ["0"])[0] == "1"
        if not room_id:
            raise ValueError("room_id parametresi gerekli")
        if remote:
            st = get_travel_state(kernel)
            if not st.get("active") or not st.get("endpoint"):
                raise ValueError("Aktif uzak ziyaret oturumu yok.")
            rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
            self._send_json(200, rc.chat_history(room_id, actor=st.get("actor") or actor))
            return
        if kernel.strict_acl:
            kernel.require_room_access(actor, room_id)
        self._send_json(200, {
            "room_id": room_id,
            "history": hub.get_chat_history(room_id),
            "voice_states": hub.get_voice_states(room_id),
            "recording_disabled": True,
        })
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": str(exc)})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def get_voice_signals(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/voice/signals"""
    hub = ctx.hub
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        actor = qs.get("actor", ["egemen"])[0]
        room_id = qs.get("room_id", [""])[0].strip()
        remote = qs.get("remote", ["0"])[0] == "1"
        if not room_id:
            raise ValueError("room_id parametresi gerekli")
        if remote:
            st = get_travel_state(kernel)
            if not st.get("active") or not st.get("endpoint"):
                raise ValueError("Aktif uzak ziyaret oturumu yok.")
            rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
            sigs = rc.voice_signals(room_id, actor=st.get("actor") or actor)
            self._send_json(200, {"room_id": room_id, "actor": st.get("actor") or actor, "signals": sigs})
            return
        if kernel.strict_acl:
            kernel.require_room_access(actor, room_id)
        self._send_json(200, {
            "room_id": room_id,
            "actor": actor,
            "signals": hub.poll_signals(room_id, actor),
        })
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": str(exc)})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def post_chat_send(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/chat/send"""
    data = ctx.data
    hub = ctx.hub
    kernel = ctx.kernel
    actor = str(data.get("actor") or "egemen")
    room_id = str(data["room_id"])
    text = str(data["text"])
    ttl_ms = int(data.get("ttl_ms", 7000))
    if data.get("remote"):
        st = get_travel_state(kernel)
        if not st.get("active") or not st.get("endpoint"):
            raise ValueError("Aktif uzak ziyaret oturumu yok.")
        rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
        self._send_json(200, rc.chat_send(room_id, text, actor=st.get("actor") or actor, ttl_ms=ttl_ms))
        return
    event = hub.publish_chat(kernel, room_id, actor, text, ttl_ms=ttl_ms)
    self._send_json(200, {"event": event})
    return


def post_voice_state(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/voice/state"""
    data = ctx.data
    hub = ctx.hub
    kernel = ctx.kernel
    actor = str(data.get("actor") or "egemen")
    room_id = str(data["room_id"])
    mic_on = bool(data.get("mic_on", False))
    if data.get("remote"):
        st = get_travel_state(kernel)
        if not st.get("active") or not st.get("endpoint"):
            raise ValueError("Aktif uzak ziyaret oturumu yok.")
        rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
        self._send_json(200, rc.voice_state(room_id, actor=st.get("actor") or actor, mic_on=mic_on))
        return
    vs = hub.set_voice_state(kernel, room_id, actor, mic_on=mic_on)
    self._send_json(200, {"state": vs})
    return


def post_pose(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/pose : live position inside the current room (#47); forwarded to the host while visiting."""
    data = ctx.data
    actor = str(data.get("actor") or "egemen")
    room_id = str(data["room_id"])
    coords = {k: data.get(k) for k in ("x", "y", "z", "yaw")}
    if data.get("remote"):
        st = get_travel_state(ctx.kernel)
        if not st.get("active") or not st.get("endpoint"):
            raise ValueError("Aktif uzak ziyaret oturumu yok.")
        rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
        self._send_json(200, rc.pose(room_id, actor=st.get("actor") or actor,
                                     **{k: float(v or 0) for k, v in coords.items()}))
        return
    self._send_json(200, ctx.hub.publish_pose(ctx.kernel, room_id, actor, **coords))


def post_voice_signal(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/voice/signal"""
    data = ctx.data
    hub = ctx.hub
    kernel = ctx.kernel
    from_actor = str(data.get("from_actor") or data.get("actor") or "egemen")
    room_id = str(data["room_id"])
    to_actor = str(data["to_actor"])
    signal_type = str(data["signal_type"])
    payload = data.get("payload")
    if data.get("remote"):
        st = get_travel_state(kernel)
        if not st.get("active") or not st.get("endpoint"):
            raise ValueError("Aktif uzak ziyaret oturumu yok.")
        rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
        self._send_json(
            200,
            rc.voice_signal(
                room_id,
                to_actor=to_actor,
                signal_type=signal_type,
                payload=payload,
                from_actor=st.get("actor") or from_actor,
            ),
        )
        return
    sig = hub.send_signal(kernel, room_id, from_actor, to_actor, signal_type, payload)
    self._send_json(200, {"signal": sig})
    return


GET_ROUTES = {
    "/api/gui/realtime/events": get_realtime_events,
    "/api/gui/chat/history": get_chat_history,
    "/api/gui/voice/signals": get_voice_signals,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/chat/send": post_chat_send,
    "/api/gui/voice/state": post_voice_state,
    "/api/gui/pose": post_pose,
    "/api/gui/voice/signal": post_voice_signal,
}
