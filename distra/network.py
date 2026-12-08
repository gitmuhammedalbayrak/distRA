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
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError
from .ontology import NodeType, OntologyError


class NetworkError(RuntimeError):
    """Raised when a remote distRA peer request fails."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class NetworkAuthError(PermissionDeniedError):
    """Raised when a network visitor token is missing, invalid, or expired."""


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
    places: list[dict[str, Any]] = []
    for b in kernel.list_nodes_by_type(NodeType.BINA):
        prof = (b.metadata or {}).get("public_profile")
        if not isinstance(prof, dict):
            continue
        access = str(prof.get("access", "closed"))
        if access == "closed":
            continue
        if access == "invited":
            invited = prof.get("invited_actors") or []
            if actor != b.owner and actor not in invited:
                continue
        if actor and actor in (prof.get("banned_actors") or []) and actor != b.owner:
            continue
        arr = _pick_arrival_room(kernel, b)
        places.append({
            "id": b.id,
            "name": b.name,
            "path": kernel.format_path(b.id),
            "owner": b.owner,
            "kind": prof.get("kind", "public"),
            "title": prof.get("title", b.name),
            "access": access,
            "arrival_room_id": arr.id if arr else None,
            "arrival_path": kernel.format_path(arr.id) if arr else kernel.format_path(b.id),
        })
    return places


def _build_identity_payload(kernel: DistraKernel) -> dict[str, Any]:
    countries = [c.to_dict() for c in kernel.list_children(None, NodeType.ULKE)]
    lands = []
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


def _make_handler(kernel: DistraKernel) -> type[BaseHTTPRequestHandler]:
    auth = NetworkAuth(kernel.root_dir)

    class DistraNetHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return  # Keep daemon output clean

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

        def _authenticate(self, *, required_if_strict: bool = True) -> dict[str, Any] | None:
            hdr = self.headers.get("Authorization", "")
            token = ""
            if hdr.startswith("Bearer "):
                token = hdr[7:].strip()
            elif self.headers.get("X-Distra-Token"):
                token = str(self.headers.get("X-Distra-Token")).strip()

            if token:
                return auth.verify_visitor_token(token)
            if kernel.strict_acl and required_if_strict:
                raise NetworkAuthError("Bu uç nokta için geçerli ziyaretçi belirteci (Bearer token) gerekli.")
            return None

        def do_GET(self) -> None:  # noqa: N802
            try:
                parsed = urllib.parse.urlparse(self.path)
                req_path = parsed.path
                qs = urllib.parse.parse_qs(parsed.query)

                if req_path == "/api/v1/identity":
                    countries = [c.to_dict() for c in kernel.list_children(None, NodeType.ULKE)]
                    lands = []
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
                        "bina": target_bldg.to_dict(),
                        "oda": {**target_room.to_dict(), "path": kernel.format_path(target_room.id)},
                        "session": session.to_dict(),
                        "places": _discover_public_places(kernel, actor=actor),
                    })
                    return

                if self.path == "/api/v1/travel/depart":
                    claims = self._authenticate(required_if_strict=False)
                    actor = (claims or {}).get("actor") or str(data.get("actor") or "").strip()
                    if not actor:
                        raise ValueError("actor gerekli")
                    oda_id = str(data.get("oda_id") or "").strip()
                    if oda_id:
                        kernel.leave_room(oda_id, actor)
                    else:
                        conn = kernel._connect_readonly()
                        try:
                            rows = conn.execute(
                                "SELECT DISTINCT oda_id FROM sessions WHERE actor = ? AND actor_kind = 'visitor' AND status = 'active'",
                                (actor,),
                            ).fetchall()
                        finally:
                            conn.close()
                        for r in rows:
                            kernel.leave_room(r["oda_id"], actor)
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

    def __init__(self, kernel: DistraKernel, host: str = "127.0.0.1", port: int = 7474) -> None:
        self.kernel = kernel
        self.httpd = ThreadingHTTPServer((host, port), _make_handler(kernel))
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
