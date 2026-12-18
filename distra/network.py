"""Inter-land network and country federation protocol for distRA.

Pure-stdlib HTTP+JSON server and client enabling separate distRA lands (Arazi)
to announce their Country (Ulke) allegiance, discover public venues, authenticate
visitors with HMAC tokens, enforce spatial Read/Write ACL, and transfer Evrak.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import queue
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .desk_terminal import run_restricted_command
from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError
from .ontology import NodeType, OntologyError
from .public_spaces import list_public_places as _list_public_places
from .public_spaces import (
    read_published_book,
    search_library_books,
)
from .realtime import RoomRealtimeHub
from .runtime import DistraRequestHandler, health_payload, log_request, readiness_payload
from .spatial_layout import build_presence, build_world_map


class NetworkError(RuntimeError):
    """Raised when a remote distRA peer request fails."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class NetworkAuthError(PermissionDeniedError):
    """Raised when a network visitor token is missing, invalid, or expired."""

    status_code: int = 401


class NetworkAuth:
    """HMAC-SHA256 visitor session token issuer and verifier."""

    def __init__(self, root_dir: Path) -> None:
        self.secret_path = root_dir / ".net_secret"
        if self.secret_path.exists():
            raw = self.secret_path.read_text(encoding="utf-8").strip()
            self._secret = raw.encode("utf-8")
        else:
            secret_hex = secrets.token_hex(32)
            self.secret_path.write_text(secret_hex, encoding="utf-8")
            try:
                self.secret_path.chmod(0o600)
            except OSError:
                pass
            self._secret = secret_hex.encode("utf-8")

    def issue_visitor_token(
        self,
        actor: str,
        *,
        origin_land: str = "",
        scope_node_id: str | None = None,
        ttl_sec: int = 3600,
    ) -> str:
        payload = {
            "actor": actor,
            "origin_land": origin_land,
            "scope_node_id": scope_node_id,
            "exp": int(time.time()) + int(ttl_sec),
        }
        raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
        sig = hmac.new(self._secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
        return f"{b64}.{sig}"

    def verify_visitor_token(self, token: str) -> dict[str, Any]:
        if not token or "." not in token:
            raise NetworkAuthError("Geçersiz veya eksik ziyaretçi belirteci.")
        b64, sig = token.rsplit(".", 1)
        expected = hmac.new(self._secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            raise NetworkAuthError("Ağ belirteci doğrulanamadı (HMAC geçersiz).")
        pad = "=" * ((4 - len(b64) % 4) % 4)
        try:
            payload = json.loads(base64.urlsafe_b64decode(b64 + pad).decode("utf-8"))
        except Exception as exc:
            raise NetworkAuthError("Bozuk ağ belirteci.") from exc
        if int(payload.get("exp", 0)) < int(time.time()):
            raise NetworkAuthError("Ziyaretçi belirtecinin süresi dolmuş.")
        return payload


def _pick_arrival_room(kernel: DistraKernel, building: Node) -> Node | None:
    """Pick the public entry room (giris -> salon -> okuma-salonu -> first room) in a building."""
    preferred = ("giris", "salon", "okuma-salonu", "ana-oda")
    rooms: list[Node] = []
    for fl in kernel.list_children(building.id, NodeType.KAT):
        for rm in kernel.list_children(fl.id, NodeType.ODA):
            if not kernel.is_staff_only_room(rm.id):
                rooms.append(rm)
    for name in preferred:
        for rm in rooms:
            if rm.name == name:
                return rm
    return rooms[0] if rooms else None


def _discover_public_places(kernel: DistraKernel, *, actor: str = "") -> list[dict[str, Any]]:
    return _list_public_places(kernel, actor=actor, include_closed=False)


def _build_identity_payload(kernel: DistraKernel) -> dict[str, Any]:
    countries = [c.to_dict() for c in kernel.list_children(None, NodeType.ULKE)]
    lands: list[dict[str, Any]] = []
    for c in countries:
        lands.extend(a.to_dict() for a in kernel.list_children(c["id"], NodeType.ARAZI))
    return {
        "countries": countries,
        "lands": lands,
        "strict_acl": kernel.strict_acl,
    }


def _resolve_travel_target(
    kernel: DistraKernel,
    data: dict[str, Any],
    *,
    actor: str,
) -> tuple[Node, Node]:
    target_bldg: Node | None = None
    target_room: Node | None = None

    if data.get("target_path"):
        resolved = kernel.resolve_path(str(data["target_path"]))
        if resolved.node_type == NodeType.ODA:
            target_room = resolved
            target_bldg = kernel.find_parent_building(resolved.id)
        elif resolved.node_type in (NodeType.BINA, NodeType.SARAY):
            target_bldg = resolved
        else:
            target_bldg = kernel.find_parent_building(resolved.id)
    elif data.get("target_building_id"):
        target_bldg = kernel.get_node(str(data["target_building_id"]))
    elif data.get("target_bina"):
        want_b = str(data["target_bina"]).strip()
        all_bldgs = kernel.list_nodes_by_type(NodeType.BINA) + kernel.list_nodes_by_type(NodeType.SARAY)
        target_bldg = next((b for b in all_bldgs if b.id == want_b or b.name == want_b), None)
        if target_bldg is None:
            raise PermissionDeniedError(f"Hedef bina bulunamadı: {want_b}")
    else:
        open_places = _discover_public_places(kernel, actor=actor)
        if open_places:
            target_bldg = kernel.get_node(open_places[0]["id"])
        else:
            b_list = kernel.list_nodes_by_type(NodeType.BINA) + kernel.list_nodes_by_type(NodeType.SARAY)
            if b_list:
                target_bldg = b_list[0]

    if target_bldg is None:
        raise PermissionDeniedError("Giriş yapılabilecek hedef bina bulunamadı.")

    if target_room is None and data.get("target_oda"):
        want_r = str(data["target_oda"]).strip()
        for fl in kernel.list_children(target_bldg.id, NodeType.KAT):
            for rm in kernel.list_children(fl.id, NodeType.ODA):
                if rm.id == want_r or rm.name == want_r:
                    target_room = rm
                    break
            if target_room is not None:
                break
        if target_room is None:
            raise PermissionDeniedError(f"Hedef binada '{want_r}' odası bulunamadı.")

    if target_room is None:
        target_room = _pick_arrival_room(kernel, target_bldg)
    if target_room is None:
        raise PermissionDeniedError("Hedef binada giriş yapılacak oda bulunamadı.")
    return target_bldg, target_room


def _enforce_venue_entry(kernel: DistraKernel, target_bldg: Node, target_room: Node, *, actor: str) -> None:
    prof = (target_bldg.metadata or {}).get("public_profile")
    if isinstance(prof, dict):
        acc = str(prof.get("access", "closed"))
        if actor in (prof.get("banned_actors") or []) and actor != target_bldg.owner:
            raise PermissionDeniedError(f"'{actor}' bu mekândan yasaklı.")
        if acc == "closed" and actor != target_bldg.owner:
            raise PermissionDeniedError("Bu mekân şu anda ziyarete kapalı.")
        if acc == "invited" and actor != target_bldg.owner and actor not in (prof.get("invited_actors") or []):
            raise PermissionDeniedError("Bu mekân yalnızca davetli ziyaretçilere açık.")
    if kernel.strict_acl:
        kernel.require_room_access(actor, target_room.id)


class _DaemonThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True


def _make_handler(
    kernel: DistraKernel,
    *,
    realtime_hub: RoomRealtimeHub | None = None,
) -> type[BaseHTTPRequestHandler]:
    auth = NetworkAuth(kernel.root_dir)
    hub = realtime_hub or RoomRealtimeHub()

    class DistraNetHandler(DistraRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
            log_request("net", self.command or "-", self.path or "", code, self.client_address[0] if self.client_address else "-")

        def _send_json(self, code: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def _authenticate(
            self,
            *,
            required_if_strict: bool = True,
            query_token: str = "",
        ) -> dict[str, Any] | None:
            hdr = self.headers.get("Authorization", "")
            token = ""
            if hdr.startswith("Bearer "):
                token = hdr[7:].strip()
            elif self.headers.get("X-Distra-Token"):
                token = str(self.headers.get("X-Distra-Token")).strip()
            elif query_token:
                token = str(query_token).strip()

            if token:
                return auth.verify_visitor_token(token)
            if kernel.strict_acl and required_if_strict:
                raise NetworkAuthError("Bu uç nokta için geçerli ziyaretçi belirteci (Bearer token) gerekli.")
            return None

        def _require_visitor(self) -> str:
            """Mutating visitor endpoints always need a valid token, even without strict ACL."""
            claims = self._authenticate(required_if_strict=False)
            actor = str((claims or {}).get("actor") or "").strip()
            if not actor:
                raise NetworkAuthError("Bu işlem için geçerli ziyaretçi belirteci (Bearer token) gerekli.")
            return actor

        def do_GET(self) -> None:  # noqa: N802
            try:
                parsed = urllib.parse.urlparse(self.path)
                req_path = parsed.path
                qs = urllib.parse.parse_qs(parsed.query)

                if req_path == "/healthz":
                    self._send_json(200, health_payload("net"))
                    return
                if req_path == "/readyz":
                    code, payload = readiness_payload(kernel, "net")
                    self._send_json(code, payload)
                    return

                if req_path == "/api/v1/identity":
                    countries = [c.to_dict() for c in kernel.list_children(None, NodeType.ULKE)]
                    lands: list[dict[str, Any]] = []
                    for c in countries:
                        lands.extend(
                            a.to_dict() for a in kernel.list_children(c["id"], NodeType.ARAZI)
                        )
                    self._send_json(200, {
                        "countries": countries,
                        "lands": lands,
                        "strict_acl": kernel.strict_acl,
                    })
                    return

                if req_path == "/api/v1/public/places":
                    claims = self._authenticate(required_if_strict=False)
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    self._send_json(200, {"places": _discover_public_places(kernel, actor=actor)})
                    return

                if req_path == "/api/v1/presence":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or None
                    self._send_json(200, {"rooms": build_presence(kernel, actor=actor)})
                    return

                if req_path == "/api/v1/world-map":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    sov, buildings = build_world_map(kernel, actor=actor or None)
                    self._send_json(200, {"sovereignty": sov, "world_map": buildings})
                    return

                if req_path == "/api/v1/ls":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor", "")
                    target = qs.get("path", ["/"])[0]
                    if target == "/":
                        pid = None
                    else:
                        target_node = kernel.resolve_path(target)
                        if kernel.strict_acl:
                            kernel.require_read_access(actor, target_node.id)
                        pid = target_node.id
                    children = kernel.list_children(pid)
                    if kernel.strict_acl:
                        children = [c for c in children if kernel.can_read(actor, c.id)]
                    items = [n.to_dict() for n in children]
                    self._send_json(200, {"path": target, "items": items})
                    return

                if req_path == "/api/v1/evrak":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor", "")
                    target = qs.get("path", [""])[0]
                    if not target:
                        raise ValueError("path parametresi gerekli")
                    evrak = kernel.resolve_path(target)
                    if kernel.strict_acl:
                        kernel.require_read_access(actor, evrak.id)
                    content = kernel.read_evrak(evrak.id)
                    self._send_json(200, {"evrak": evrak.to_dict(), "content": content})
                    return

                if req_path == "/api/v1/realtime/events":
                    claims = self._authenticate(
                        required_if_strict=True,
                        query_token=qs.get("token", [""])[0],
                    )
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    room_id = qs.get("room_id", [""])[0].strip()
                    if not room_id:
                        raise ValueError("room_id parametresi gerekli")
                    if kernel.strict_acl:
                        kernel.require_room_access(actor, room_id)
                    once = qs.get("once", ["0"])[0] == "1"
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

                if req_path == "/api/v1/chat/history":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    room_id = qs.get("room_id", [""])[0].strip()
                    if not room_id:
                        raise ValueError("room_id parametresi gerekli")
                    if kernel.strict_acl:
                        kernel.require_room_access(actor, room_id)
                    self._send_json(200, {
                        "room_id": room_id,
                        "history": hub.get_chat_history(room_id),
                        "voice_states": hub.get_voice_states(room_id),
                        "recording_disabled": True,
                    })
                    return

                if req_path == "/api/v1/voice/signals":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    room_id = qs.get("room_id", [""])[0].strip()
                    if not room_id or not actor:
                        raise ValueError("room_id ve actor gerekli")
                    if kernel.strict_acl:
                        kernel.require_room_access(actor, room_id)
                    self._send_json(200, {
                        "room_id": room_id,
                        "actor": actor,
                        "signals": hub.poll_signals(room_id, actor),
                    })
                    return

                if req_path == "/api/v1/library/books":
                    claims = self._authenticate(required_if_strict=False)
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    books = search_library_books(
                        kernel,
                        building_id=qs.get("building_id", [None])[0],
                        query=qs.get("q", [""])[0],
                        title=qs.get("title", [""])[0],
                        author=qs.get("author", [""])[0],
                        subject=qs.get("subject", [""])[0],
                        actor=actor,
                    )
                    self._send_json(200, {"books": books})
                    return

                if req_path == "/api/v1/library/book":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or qs.get("actor", [""])[0]
                    evrak_id = qs.get("evrak_id", [""])[0].strip()
                    if not evrak_id:
                        raise ValueError("evrak_id parametresi gerekli")
                    self._send_json(200, read_published_book(kernel, evrak_id, actor=actor))
                    return

                self._send_json(404, {"error": "Endpoint not found"})
            except NetworkAuthError as exc:
                self._send_json(401, {"error": str(exc)})
            except PermissionDeniedError as exc:
                self._send_json(403, {"error": str(exc)})
            except (KernelError, OntologyError, ValueError) as exc:
                self._send_json(400, {"error": str(exc)})

        def do_POST(self) -> None:  # noqa: N802
            try:
                data = self._read_json()
                if self.path == "/api/v1/auth/visitor":
                    actor = str(data.get("actor") or "").strip()
                    if not actor:
                        raise ValueError("actor gerekli")
                    origin_land = str(data.get("origin_land") or "")
                    target_bldg, target_room = _resolve_travel_target(kernel, data, actor=actor)
                    _enforce_venue_entry(kernel, target_bldg, target_room, actor=actor)

                    token = auth.issue_visitor_token(
                        actor,
                        origin_land=origin_land,
                        scope_node_id=target_bldg.id,
                    )
                    self._send_json(200, {
                        "token": token,
                        "actor": actor,
                        "building_id": target_bldg.id,
                        "building_name": target_bldg.name,
                        "arrival_room_id": target_room.id,
                        "arrival_path": kernel.format_path(target_room.id),
                    })
                    return

                if self.path == "/api/v1/travel/arrive":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or str(data.get("actor") or "").strip()
                    if not actor:
                        raise ValueError("actor gerekli")
                    vehicle = str(data.get("vehicle") or "otobus")
                    target_bldg, target_room = _resolve_travel_target(kernel, data, actor=actor)
                    _enforce_venue_entry(kernel, target_bldg, target_room, actor=actor)
                    session = kernel.join_room(
                        target_room.id,
                        actor=actor,
                        actor_kind="visitor",
                        masa_name=None,
                        create_masa=False,
                    )
                    self._send_json(200, {
                        "arrived": True,
                        "vehicle": vehicle,
                        "actor": actor,
                        "identity": _build_identity_payload(kernel),
                        "bina": {**target_bldg.to_dict(), "path": kernel.format_path(target_bldg.id)},
                        "oda": {**target_room.to_dict(), "path": kernel.format_path(target_room.id)},
                        "session": session.to_dict(),
                        "places": _discover_public_places(kernel, actor=actor),
                    })
                    return

                if self.path == "/api/v1/presence":
                    actor = self._require_visitor()
                    room_id = str(data.get("room_id") or "").strip() or None
                    if room_id is not None:
                        room = kernel.get_node(room_id)
                        if room.node_type != NodeType.ODA:
                            raise ValueError("room_id bir oda olmalıdır.")
                        bldg = kernel.find_parent_building(room.id)
                        if bldg is None:
                            raise PermissionDeniedError("Oda bir binaya bağlı değil.")
                        _enforce_venue_entry(kernel, bldg, room, actor=actor)
                    moved_session = kernel.move_presence(room_id, actor=actor, actor_kind="visitor")
                    self._send_json(200, {"ok": True, "actor": actor, "session": moved_session.to_dict() if moved_session else None})
                    return

                if self.path == "/api/v1/desk/terminal":
                    actor = self._require_visitor()
                    node_id = str(data.get("node_id") or "").strip()
                    if not node_id:
                        raise ValueError("node_id gerekli")
                    res = run_restricted_command(kernel, node_id, str(data.get("cmd") or ""), actor=actor)
                    self._send_json(200, {**res, "remote": True})
                    return

                if self.path == "/api/v1/travel/depart":
                    claims = self._authenticate(required_if_strict=False)
                    actor = (claims or {}).get("actor") or str(data.get("actor") or "").strip()
                    if not actor:
                        raise ValueError("actor gerekli")
                    oda_id = str(data.get("oda_id") or "").strip()
                    # A visitor may have walked to other rooms since arrival: close every visitor session.
                    kernel.move_presence(None, actor=actor, actor_kind="visitor")
                    self._send_json(200, {"ok": True, "actor": actor, "oda_id": oda_id or None})
                    return

                if self.path == "/api/v1/evrak/receive":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or data.get("actor", "remote-peer")
                    parent = kernel.resolve_path(data["parent_path"])
                    if kernel.strict_acl:
                        kernel.require_write_access(actor, parent.id)
                    evrak = kernel.write_evrak(
                        parent.id,
                        data["evrak_name"],
                        data["content"],
                        owner=actor,
                    )
                    self._send_json(200, {"received": evrak.to_dict()})
                    return

                if self.path == "/api/v1/chat/send":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or str(data.get("actor") or "").strip()
                    event = hub.publish_chat(
                        kernel,
                        data["room_id"],
                        actor,
                        data["text"],
                        ttl_ms=int(data.get("ttl_ms", 7000)),
                    )
                    self._send_json(200, {"event": event})
                    return

                if self.path == "/api/v1/voice/state":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or str(data.get("actor") or "").strip()
                    st = hub.set_voice_state(
                        kernel,
                        data["room_id"],
                        actor,
                        mic_on=bool(data.get("mic_on", False)),
                    )
                    self._send_json(200, {"state": st})
                    return

                if self.path == "/api/v1/pose":
                    claims = self._authenticate(required_if_strict=True)
                    actor = (claims or {}).get("actor") or str(data.get("actor") or "").strip()
                    self._send_json(200, hub.publish_pose(kernel, str(data["room_id"]), actor, x=data.get("x"),
                                                          y=data.get("y"), z=data.get("z"), yaw=data.get("yaw")))
                    return

                if self.path == "/api/v1/voice/signal":
                    claims = self._authenticate(required_if_strict=True)
                    from_actor = (claims or {}).get("actor") or str(data.get("from_actor") or "").strip()
                    sig = hub.send_signal(
                        kernel,
                        data["room_id"],
                        from_actor,
                        data["to_actor"],
                        data["signal_type"],
                        data.get("payload"),
                    )
                    self._send_json(200, {"signal": sig})
                    return

                self._send_json(404, {"error": "Endpoint not found"})
            except NetworkAuthError as exc:
                self._send_json(401, {"error": str(exc)})
            except PermissionDeniedError as exc:
                self._send_json(403, {"error": str(exc)})
            except (KernelError, OntologyError, KeyError, ValueError) as exc:
                self._send_json(400, {"error": str(exc)})

    return DistraNetHandler


class DistraNetServer:
    """Threaded HTTP+JSON federation server for a distRA land."""

    def __init__(
        self,
        kernel: DistraKernel,
        host: str = "127.0.0.1",
        port: int = 7474,
        *,
        realtime_hub: RoomRealtimeHub | None = None,
    ) -> None:
        self.kernel = kernel
        self.realtime_hub = realtime_hub or RoomRealtimeHub()
        self.httpd = _DaemonThreadingHTTPServer(
            (host, port),
            _make_handler(kernel, realtime_hub=self.realtime_hub),
        )
        self.host, self.port = self.httpd.server_address[:2]
        self._thread: threading.Thread | None = None

    def start_background(self) -> None:
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self._thread.start()

    def serve_forever(self) -> None:
        self.httpd.serve_forever()

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class DistraNetClient:
    """Client for talking to remote distRA lands over HTTP+JSON."""

    def __init__(self, base_url: str, timeout: float = 10.0, token: str | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.token = token

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        hdrs: dict[str, str] = {}
        if self.token:
            hdrs["Authorization"] = f"Bearer {self.token}"
        if extra:
            hdrs.update(extra)
        return hdrs

    def _handle_http_error(self, exc: urllib.error.HTTPError, prefix: str) -> NetworkError:
        detail = ""
        try:
            body = exc.read().decode("utf-8")
            parsed = json.loads(body)
            detail = parsed.get("error", body)
        except Exception:
            detail = str(exc.reason)
        return NetworkError(f"{prefix} ({self.base_url}) [HTTP {exc.code}]: {detail}", status_code=exc.code)

    def _get(self, path: str) -> dict[str, Any]:
        req = urllib.request.Request(f"{self.base_url}{path}", headers=self._headers(), method="GET")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise self._handle_http_error(exc, "Uzak arazi isteği reddedildi") from exc
        except urllib.error.URLError as exc:
            raise NetworkError(f"Uzak araziye ulaşılamadı ({self.base_url}): {exc}") from exc

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=body,
            headers=self._headers({"Content-Type": "application/json; charset=utf-8"}),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise self._handle_http_error(exc, "Uzak araziye gönderilemedi") from exc
        except urllib.error.URLError as exc:
            raise NetworkError(f"Uzak araziye ulaşılamadı ({self.base_url}): {exc}") from exc

    def identity(self) -> dict[str, Any]:
        return self._get("/api/v1/identity")

    def public_places(self, *, actor: str | None = None) -> list[dict[str, Any]]:
        q = f"?actor={urllib.parse.quote(actor)}" if actor else ""
        return self._get(f"/api/v1/public/places{q}")["places"]

    def request_visitor_token(
        self,
        actor: str,
        *,
        origin_land: str = "",
        target_building_id: str | None = None,
        target_path: str | None = None,
        target_bina: str | None = None,
        target_oda: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"actor": actor, "origin_land": origin_land}
        if target_building_id:
            payload["target_building_id"] = target_building_id
        if target_path:
            payload["target_path"] = target_path
        if target_bina:
            payload["target_bina"] = target_bina
        if target_oda:
            payload["target_oda"] = target_oda
        res = self._post("/api/v1/auth/visitor", payload)
        self.token = res.get("token")
        return res

    def travel_arrive(
        self,
        *,
        actor: str,
        vehicle: str = "otobus",
        target_bina: str | None = None,
        target_oda: str | None = None,
        target_path: str | None = None,
        target_building_id: str | None = None,
        origin_ulke: str = "",
        origin_arazi: str = "",
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "actor": actor,
            "vehicle": vehicle,
            "origin_ulke": origin_ulke,
            "origin_arazi": origin_arazi,
        }
        if target_bina:
            payload["target_bina"] = target_bina
        if target_oda:
            payload["target_oda"] = target_oda
        if target_path:
            payload["target_path"] = target_path
        if target_building_id:
            payload["target_building_id"] = target_building_id
        return self._post("/api/v1/travel/arrive", payload)

    def travel_depart(
        self,
        *,
        actor: str,
        oda_id: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"actor": actor}
        if oda_id:
            payload["oda_id"] = oda_id
        return self._post("/api/v1/travel/depart", payload)

    def ls(self, path: str = "/") -> list[dict[str, Any]]:
        encoded = urllib.parse.quote(path, safe="/")
        return self._get(f"/api/v1/ls?path={encoded}")["items"]

    def presence(self) -> dict[str, Any]:
        return self._get("/api/v1/presence")

    def move_presence(self, room_id: str | None) -> dict[str, Any]:
        return self._post("/api/v1/presence", {"room_id": room_id})

    def desk_terminal(self, node_id: str, cmd: str) -> dict[str, Any]:
        return self._post("/api/v1/desk/terminal", {"node_id": node_id, "cmd": cmd})

    def world_map(self) -> dict[str, Any]:
        return self._get("/api/v1/world-map")

    def read_evrak(self, path: str) -> dict[str, Any]:
        encoded = urllib.parse.quote(path, safe="/")
        return self._get(f"/api/v1/evrak?path={encoded}")

    def send_evrak(
        self,
        kernel: DistraKernel,
        local_evrak_path: str,
        remote_parent_path: str,
        *,
        actor: str,
    ) -> dict[str, Any]:
        """Send a local Evrak document to a remote land's Masa or Dosya."""
        evrak = kernel.resolve_path(local_evrak_path)
        content = kernel.read_evrak(evrak.id)
        return self._post(
            "/api/v1/evrak/receive",
            {
                "parent_path": remote_parent_path,
                "evrak_name": evrak.name,
                "content": content,
                "actor": actor,
            },
        )

    def chat_send(
        self,
        room_id: str,
        text: str,
        *,
        actor: str = "",
        ttl_ms: int = 7000,
    ) -> dict[str, Any]:
        return self._post(
            "/api/v1/chat/send",
            {"room_id": room_id, "text": text, "actor": actor, "ttl_ms": ttl_ms},
        )

    def chat_history(self, room_id: str, *, actor: str = "") -> dict[str, Any]:
        q = f"room_id={urllib.parse.quote(room_id)}"
        if actor:
            q += f"&actor={urllib.parse.quote(actor)}"
        return self._get(f"/api/v1/chat/history?{q}")

    def voice_state(
        self,
        room_id: str,
        *,
        actor: str = "",
        mic_on: bool = False,
    ) -> dict[str, Any]:
        return self._post(
            "/api/v1/voice/state",
            {"room_id": room_id, "actor": actor, "mic_on": bool(mic_on)},
        )

    def pose(self, room_id: str, *, actor: str = "", x: float = 0.0, y: float = 0.0, z: float = 0.0,
             yaw: float = 0.0) -> dict[str, Any]:
        """Share the visitor's position inside a room of the host (#47)."""
        return self._post("/api/v1/pose", {"room_id": room_id, "actor": actor, "x": x, "y": y, "z": z, "yaw": yaw})

    def voice_signal(
        self,
        room_id: str,
        *,
        to_actor: str,
        signal_type: str,
        payload: Any,
        from_actor: str = "",
    ) -> dict[str, Any]:
        return self._post(
            "/api/v1/voice/signal",
            {
                "room_id": room_id,
                "from_actor": from_actor,
                "to_actor": to_actor,
                "signal_type": signal_type,
                "payload": payload,
            },
        )

    def voice_signals(self, room_id: str, *, actor: str = "") -> list[dict[str, Any]]:
        q = f"room_id={urllib.parse.quote(room_id)}"
        if actor:
            q += f"&actor={urllib.parse.quote(actor)}"
        return self._get(f"/api/v1/voice/signals?{q}")["signals"]

    def library_books(
        self,
        *,
        building_id: str | None = None,
        query: str = "",
        title: str = "",
        author: str = "",
        subject: str = "",
        actor: str | None = None,
    ) -> list[dict[str, Any]]:
        params: dict[str, str] = {}
        if building_id:
            params["building_id"] = building_id
        if query:
            params["q"] = query
        if title:
            params["title"] = title
        if author:
            params["author"] = author
        if subject:
            params["subject"] = subject
        if actor:
            params["actor"] = actor
        q = urllib.parse.urlencode(params)
        suffix = f"?{q}" if q else ""
        return self._get(f"/api/v1/library/books{suffix}")["books"]

    def library_book(self, evrak_id: str) -> dict[str, Any]:
        return self._get(f"/api/v1/library/book?evrak_id={urllib.parse.quote(evrak_id)}")


