"""Inter-land network and country federation protocol for distRA.

Pure-stdlib HTTP+JSON server and client enabling separate distRA lands (Arazi)
to announce their Country (Ulke) allegiance, discover public venues, authenticate
visitors with HMAC tokens, enforce spatial Read/Write ACL, and transfer Evrak.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import json
import re
import time
import urllib.parse
from pathlib import Path
from typing import Any

from . import realtime_api
from .agent_talk import agent_chat
from .desk_terminal import run_restricted_command
from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError, Session
from .ontology import NodeType, OntologyError
from .paper import read_unsealed
from .public_spaces import list_public_places, pick_arrival_room, read_published_book, search_library_books
from .realtime import RealtimeRefused, RoomRealtimeHub, room_of
from .realtime_stream import serve_room, serve_world
from .records import world_secret
from .runtime import HTTP_LOGGER, DistraRequestHandler, DistraServer, health_payload, read_json, readiness_payload
from .spatial_layout import build_presence, build_world_map
from .visit_link import HostLink, read_answer
from .visitors import admission, stay, stranger


class NetworkError(RuntimeError):
    """Raised when a remote distRA peer request fails. `answer` is the peer's JSON body if it did answer.

    `words` is for the people at the page: what the other city has said, without its address and the status code.
    """

    def __init__(self, message: str, *, status_code: int | None = None, answer: dict[str, Any] | None = None,
                 words: str = "") -> None:
        super().__init__(message)
        self.status_code = status_code
        self.answer = answer
        self.words = words or message


class NetworkAuthError(PermissionDeniedError):
    """Raised when a network visitor token is missing, invalid, or expired."""

    status_code: int = 401


class NetworkAuth:
    """HMAC-SHA256 visitor session token issuer and verifier."""

    TOKEN_SECONDS = 3600
    VISIT_SECONDS = 24 * 3600  # so long can a token be renewed; then the visitor has to travel again

    def __init__(self, root_dir: Path) -> None:
        self._ends: dict[str, int] = {}  # visitor -> when the newest token ends, for streams opened with an older one
        self.secret_path = root_dir / ".net_secret"
        self._secret = world_secret(self.secret_path).encode("utf-8")

    def issue_visitor_token(
        self,
        actor: str,
        *,
        origin_land: str = "",
        scope_node_id: str | None = None,
        ttl_sec: int = TOKEN_SECONDS,
        since: int | None = None,
    ) -> str:
        """`since`: when the visit began."""
        now = int(time.time())
        since = now if since is None else since
        end = min(now + int(ttl_sec), since + self.VISIT_SECONDS)
        payload = {
            "actor": actor,
            "origin_land": origin_land,
            "scope_node_id": scope_node_id,
            "since": since,
            "exp": end,
        }
        for visitor in [visitor for visitor, until in self._ends.copy().items() if until < now]:
            self._ends.pop(visitor, None)
        self._ends[actor] = max(self._ends.get(actor, 0), end)
        raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
        sig = hmac.new(self._secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
        return f"{b64}.{sig}"

    def verify_visitor_token(self, token: str) -> dict[str, Any]:
        if not token or "." not in token:
            raise NetworkAuthError("Geçersiz veya eksik ziyaretçi belirteci.")
        b64, sig = token.rsplit(".", 1)
        expected = hmac.new(self._secret, b64.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig.encode(), expected.encode()):
            raise NetworkAuthError("Ağ belirteci doğrulanamadı (HMAC geçersiz).")
        pad = "=" * ((4 - len(b64) % 4) % 4)
        try:
            payload = json.loads(base64.urlsafe_b64decode(b64 + pad).decode("utf-8"))
        except Exception as exc:
            raise NetworkAuthError("Bozuk ağ belirteci.") from exc
        # Tokens without `since` come from versions in which a visitor could have any name, also that of the owner.
        if int(payload.get("exp", 0)) < int(time.time()) or "since" not in payload:
            raise NetworkAuthError("Ziyaretçi belirtecinin süresi dolmuş.")
        return payload

    def renew_visitor_token(self, claims: dict[str, Any]) -> str:
        """A new token for the same visit."""
        return self.issue_visitor_token(claims["actor"], origin_land=claims["origin_land"],
                                        scope_node_id=claims["scope_node_id"], since=claims["since"])

    def valid_until(self, claims: dict[str, Any]) -> int:
        """When the visit ends: with the token of the claims, or with a newer one of the same visitor."""
        return max(claims["exp"], self._ends.get(claims["actor"], 0))

    def traveller_id(self) -> str:
        """Tells other cities that a visitor comes from the same world as last time."""
        return hmac.new(self._secret, b"traveller", hashlib.sha256).hexdigest()[:32]


def _build_identity_payload(kernel: DistraKernel) -> dict[str, Any]:
    home = kernel.home_country()
    # The city that one sees comes first: travellers read its name on the sign of the bus.
    countries = [c.to_dict() for c in sorted(kernel.list_children(None, NodeType.ULKE), key=lambda c: c != home)]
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
        open_places = list_public_places(kernel, actor=actor)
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
        target_room = pick_arrival_room(kernel, target_bldg)
    if target_room is None:
        raise PermissionDeniedError("Hedef binada giriş yapılacak oda bulunamadı.")
    return target_bldg, target_room


def _enforce_venue_entry(kernel: DistraKernel, target_bldg: Node, target_room: Node, *, actor: str) -> None:
    prof = (target_bldg.metadata or {}).get("public_profile")
    if isinstance(prof, dict):
        acc = prof.get("access")            # a private house has none, only its lists of people
        if actor in (prof.get("banned_actors") or []):
            raise PermissionDeniedError(f"'{actor}' bu mekândan yasaklı.")
        if acc == "closed":
            raise PermissionDeniedError("Bu mekân şu anda ziyarete kapalı.")
        if acc == "invited" and actor not in (prof.get("invited_actors") or []):
            raise PermissionDeniedError(f"Bu mekân yalnızca davetli ziyaretçilere açık, '{actor}' davetli değil.")
    if kernel.strict_acl:
        kernel.require_room_access(actor, target_room.id)


def _open_places(kernel: DistraKernel, actor: str) -> list[dict[str, Any]]:
    """The public places for somebody from another city, who learns of nobody else who is invited, silenced or banned there."""
    mine = {actor} - {""}
    return [{**place, **{who: [*mine.intersection(place[who])] for who in ("invited_actors", "banned_actors", "muted_actors")}}
            for place in list_public_places(kernel, actor=actor)]


def _move_visitor(kernel: DistraKernel, room_id: str | None, *, actor: str) -> Session | None:
    """A visitor walks into a room, or (None) outdoors, if the building lets them in."""
    if room_id is not None:
        room = kernel.get_node(room_id)
        if room.node_type != NodeType.ODA:
            raise ValueError("room_id bir oda olmalıdır.")
        bldg = kernel.find_parent_building(room.id)
        if bldg is None:
            raise PermissionDeniedError("Oda bir binaya bağlı değil.")
        _enforce_venue_entry(kernel, bldg, room, actor=actor)
    return kernel.move_presence(room_id, actor=actor, actor_kind="visitor")


def _make_handler(kernel: DistraKernel, hub: RoomRealtimeHub) -> type[DistraRequestHandler]:
    auth = NetworkAuth(kernel.root_dir)

    class DistraNetHandler(DistraRequestHandler):
        service = "net"
        max_body = 8 << 20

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

        def _visitor_claims(self) -> dict[str, Any]:
            """Mutating visitor endpoints always need a valid token, even without strict ACL."""
            claims = self._authenticate(required_if_strict=False)
            if claims is None:
                raise NetworkAuthError("Bu işlem için geçerli ziyaretçi belirteci (Bearer token) gerekli.")
            return claims

        def _require_visitor(self) -> str:
            return self._visitor_claims()["actor"]

        def _caller(self, claimed: Any = None, *, required_if_strict: bool = True) -> str:
            """The visitor of the token. Without strict ACL, clients of version 1.0 may just say who they are."""
            claims = self._authenticate(required_if_strict=required_if_strict)
            return claims["actor"] if claims is not None else stranger(kernel, claimed)

        def _require_welcome(self, claims: dict[str, Any]) -> None:
            """The stay ends when the owner of the place that let the visitor in has thrown them out."""
            place = str(claims["scope_node_id"] or "")
            if kernel.has_node(place) and kernel.is_actor_banned(claims["actor"], place):
                raise PermissionDeniedError(f"'{claims['actor']}' bu mekândan yasaklı.")

        def _person(self, data: dict[str, Any], *, by_name: bool = False) -> realtime_api.Person:
            actor = self._caller(data.get("actor")) if by_name else self._require_visitor()
            return realtime_api.Person(actor, "visitor", lambda room_id: _move_visitor(kernel, room_id, actor=actor))

        def _refuse(self, exc: Exception) -> None:
            if isinstance(exc, NetworkAuthError):
                self._send_json(401, {"error": str(exc)})
            elif isinstance(exc, PermissionDeniedError):
                self._send_json(403, {"error": str(exc)})
            elif isinstance(exc, RealtimeRefused):
                self._send_json(exc.status, exc.answer)
            elif isinstance(exc, (KernelError, OntologyError, KeyError, ValueError)):
                self._send_json(400, {"error": str(exc)})
            else:
                HTTP_LOGGER.error("%s %s failed", self.command, self.path.split("?")[0], exc_info=exc)
                self._send_json(500, {"error": "Sunucu hatası"})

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
                    self._send_json(200, _build_identity_payload(kernel))
                    return

                if req_path == "/api/v1/public/places":
                    actor = self._caller(qs.get("actor", [""])[0], required_if_strict=False)
                    self._send_json(200, {"places": _open_places(kernel, actor)})
                    return

                if req_path == "/api/v1/presence":
                    self._send_json(200, {"rooms": build_presence(kernel, actor=self._caller() or None)})
                    return

                if req_path == "/api/v1/world-map":
                    actor = self._caller(qs.get("actor", [""])[0])
                    rev = hub.read_layout(kernel)  # first: a change in between leads to one more look, not to none
                    self._send_json(200, {**build_world_map(kernel, actor=actor or None), "layout_rev": rev})
                    return

                if req_path == "/api/v1/ls":
                    actor = self._caller()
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
                    writable = pid is not None and kernel.can_write(actor, pid)
                    self._send_json(200, {"path": target, "items": items, "writable": writable})
                    return

                if req_path == "/api/v1/evrak":
                    actor = self._caller()
                    target = qs.get("path", [""])[0]
                    if not target:
                        raise ValueError("path parametresi gerekli")
                    evrak = kernel.resolve_path(target)
                    if kernel.strict_acl:
                        kernel.require_read_access(actor, evrak.id)
                    content = read_unsealed(kernel, evrak.id, actor=actor)
                    self._send_json(200, {"evrak": evrak.to_dict(), "content": content})
                    return

                if req_path == "/api/v1/realtime/world":
                    visit = self._visitor_claims()
                    self._require_welcome(visit)
                    serve_world(self, kernel, hub, visit["actor"], "visitor", expires=lambda: auth.valid_until(visit))
                    return

                if req_path == "/api/v1/realtime/events":
                    # Private lines and signals only for the person of a token, not for whoever claims a name.
                    claims = self._authenticate(query_token=qs.get("token", [""])[0])
                    actor = claims["actor"] if claims is not None else ""
                    room_id = qs.get("room_id", [""])[0].strip()
                    if not room_id:
                        raise ValueError("room_id parametresi gerekli")
                    if kernel.strict_acl:
                        kernel.require_room_access(actor, room_id)
                    serve_room(self, kernel, hub, actor, "visitor", room_id, once=qs.get("once", ["0"])[0] == "1")
                    return

                if req_path == "/api/v1/chat/history":
                    claims = self._authenticate()
                    actor = claims["actor"] if claims is not None else ""  # no whispers for whoever claims a name
                    room_id = qs.get("room_id", [""])[0].strip()
                    if not room_id:
                        raise ValueError("room_id parametresi gerekli")
                    if kernel.strict_acl:
                        kernel.require_room_access(actor, room_id)
                    self._send_json(200, {
                        "room_id": room_id,
                        "history": hub.get_chat_history(room_id, actor),
                        "voice_states": hub.get_voice_states(room_id),
                        "recording_disabled": True,
                    })
                    return

                if req_path == "/api/v1/voice/signals":
                    actor = self._caller(qs.get("actor", [""])[0])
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
                    actor = self._caller(qs.get("actor", [""])[0], required_if_strict=False)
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
                    actor = self._caller(qs.get("actor", [""])[0])
                    evrak_id = qs.get("evrak_id", [""])[0].strip()
                    if not evrak_id:
                        raise ValueError("evrak_id parametresi gerekli")
                    self._send_json(200, read_published_book(kernel, evrak_id, actor=actor))
                    return

                self._send_json(404, {"error": "Endpoint not found"})
            except ConnectionError:
                raise  # the visitor is gone: nobody waits for an answer
            except Exception as exc:
                self._refuse(exc)

        def do_POST(self) -> None:  # noqa: N802
            try:
                if self._is_from_another_page():  # other cities ask from their server, not from a browser
                    raise PermissionDeniedError("Bu istek başka bir web sayfasından geliyor.")
                data = self._read_json()
                if self.path == "/api/v1/auth/visitor":
                    origin_land = str(data.get("origin_land") or "")[:200]
                    with admission(kernel, data.get("actor") or "", origin_land=origin_land,
                                   traveller=str(data.get("traveller") or "")[:64], seconds=auth.TOKEN_SECONDS) as actor:
                        target_bldg, target_room = _resolve_travel_target(kernel, data, actor=actor)
                        _enforce_venue_entry(kernel, target_bldg, target_room, actor=actor)
                    token = auth.issue_visitor_token(actor, origin_land=origin_land, scope_node_id=target_bldg.id)
                    self._send_json(200, {
                        "token": token,
                        "actor": actor,
                        "expires_in": auth.TOKEN_SECONDS,
                        "building_id": target_bldg.id,
                        "building_name": target_bldg.name,
                        "arrival_room_id": target_room.id,
                        "arrival_path": kernel.format_path(target_room.id),
                    })
                    return

                if self.path == "/api/v1/auth/renew":
                    visit = self._visitor_claims()
                    self._require_welcome(visit)
                    if not stay(kernel, visit["actor"], auth.TOKEN_SECONDS):
                        raise PermissionDeniedError(f"'{visit['actor']}' adı artık bu şehirde yaşayan birinin.")
                    token = auth.renew_visitor_token(visit)
                    self._send_json(200, {
                        "token": token,
                        "actor": visit["actor"],
                        "expires_in": auth.verify_visitor_token(token)["exp"] - int(time.time()),
                    })
                    return

                if self.path == "/api/v1/travel/arrive":
                    actor = self._caller(data.get("actor"))
                    if not actor:
                        raise ValueError("actor gerekli")
                    vehicle = str(data.get("vehicle") or "otobus")
                    target_bldg, target_room = _resolve_travel_target(kernel, data, actor=actor)
                    session = _move_visitor(kernel, target_room.id, actor=actor)
                    hub.presence_changed(kernel, actor)
                    self._send_json(200, {
                        "arrived": True,
                        "vehicle": vehicle,
                        "actor": actor,
                        "identity": _build_identity_payload(kernel),
                        "bina": {**target_bldg.to_dict(), "path": kernel.format_path(target_bldg.id)},
                        "oda": {**target_room.to_dict(), "path": kernel.format_path(target_room.id)},
                        "session": session.to_dict() if session else None,
                        "places": _open_places(kernel, actor),
                    })
                    return

                if self.path == "/api/v1/presence":
                    actor = self._require_visitor()
                    session = _move_visitor(kernel, str(data.get("room_id") or "").strip() or None, actor=actor)
                    hub.presence_changed(kernel, actor)
                    self._send_json(200, {"ok": True, "actor": actor, "session": session.to_dict() if session else None})
                    return

                if self.path == "/api/v1/desk/terminal":
                    actor = self._require_visitor()
                    node_id = str(data.get("node_id") or "").strip()
                    if not node_id:
                        raise ValueError("node_id gerekli")
                    cmd = str(data.get("cmd") or "").strip()
                    res = run_restricted_command(kernel, node_id, cmd, actor=actor, name=str(data.get("name") or ""),
                                                 new=bool(data.get("new")))
                    if cmd.startswith("write ") and not res["blocked"]:
                        hub.publish_layout(kernel, room_of(kernel, node_id))
                    self._send_json(200, {**res, "remote": True})
                    return

                if self.path == "/api/v1/travel/depart":
                    actor = self._caller(data.get("actor"))
                    if not actor:
                        raise ValueError("actor gerekli")
                    oda_id = str(data.get("oda_id") or "").strip()
                    hub.end_streams(actor, "visitor", "closed")
                    # A visitor may have walked to other rooms since arrival: close every visitor session.
                    hub.leave(kernel, actor, "visitor")
                    self._send_json(200, {"ok": True, "actor": actor, "oda_id": oda_id or None})
                    return

                if self.path == "/api/v1/evrak/receive":
                    actor = self._caller(data.get("actor") or "remote-peer")
                    parent = kernel.resolve_path(str(data["parent_path"]))
                    if kernel.strict_acl:
                        kernel.require_write_access(actor, parent.id)
                    evrak = kernel.write_evrak(
                        parent.id,
                        str(data["evrak_name"]),
                        str(data["content"]),
                        owner=actor,
                    )
                    hub.publish_layout(kernel, room_of(kernel, parent.id))
                    self._send_json(200, {"received": evrak.to_dict()})
                    return

                if self.path == "/api/v1/chat/send":
                    who = self._person(data, by_name=bool(data.get("room_id")) and data.get("mode") in (None, "say"))
                    self._send_json(200, realtime_api.chat(hub, kernel, who, data))
                    return

                if self.path == "/api/v1/pose":
                    old_style = bool(data.get("room_id")) and not (data.get("enter") or data.get("gone"))
                    who = self._person(data, by_name=old_style)
                    self._send_json(200, realtime_api.pose(hub, kernel, who, data))
                    return

                if self.path == "/api/v1/seat":
                    self._send_json(200, realtime_api.seat(hub, kernel, self._person(data), data))
                    return

                if self.path == "/api/v1/act":
                    self._send_json(200, realtime_api.act(hub, kernel, self._person(data), data))
                    return

                if self.path == "/api/v1/typing":
                    self._send_json(200, realtime_api.typing(hub, kernel, self._person(data), data))
                    return

                if self.path == "/api/v1/agent-chat":
                    self._send_json(200, agent_chat(hub, kernel, self._person(data), data))
                    return

                if self.path == "/api/v1/voice/state":
                    actor = self._caller(data.get("actor"))
                    st = hub.set_voice_state(
                        kernel,
                        str(data["room_id"]),
                        actor,
                        mic_on=bool(data.get("mic_on", False)),
                    )
                    self._send_json(200, {"state": st})
                    return

                if self.path == "/api/v1/voice/signal":
                    from_actor = self._caller(data.get("from_actor"))
                    sig = hub.send_signal(
                        kernel,
                        str(data["room_id"]),
                        from_actor,
                        str(data["to_actor"]),
                        str(data["signal_type"]),
                        data.get("payload"),
                    )
                    self._send_json(200, {"signal": sig})
                    return

                self._send_json(404, {"error": "Endpoint not found"})
            except ConnectionError:
                raise
            except Exception as exc:
                self._refuse(exc)

    return DistraNetHandler


class DistraNetServer(DistraServer):
    """HTTP+JSON federation server for a distRA land."""

    def __init__(
        self,
        kernel: DistraKernel,
        host: str = "127.0.0.1",
        port: int = 7474,
        *,
        realtime_hub: RoomRealtimeHub | None = None,
    ) -> None:
        hub = realtime_hub or RoomRealtimeHub()
        super().__init__(kernel, hub, host, port, _make_handler(kernel, hub))


class DistraNetClient:
    """Client for talking to remote distRA lands over HTTP+JSON. With a `link`, its requests share kept connections."""

    def __init__(self, base_url: str, timeout: float = 10.0, token: str | None = None, link: HostLink | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.token = token
        self.link = link or HostLink(self.base_url)

    def _headers(self, **more: str) -> dict[str, str]:
        return {**({"Authorization": f"Bearer {self.token}"} if self.token else {}), **more}

    def _unreachable(self, exc: Exception) -> NetworkError:
        return NetworkError(f"Uzak araziye ulaşılamadı ({self.base_url}): {exc}", words="Bu şehre şu an ulaşılamıyor.")

    def _no_city(self) -> NetworkError:
        return NetworkError(f"Bu adresteki sunucu bir distRA şehri değil ({self.base_url}).")

    def _refused(self, status: int, body: bytes) -> NetworkError:
        try:
            answer = read_json(body)
            detail = answer["error"]
        except (ValueError, KeyError, TypeError):  # not one of ours: the status has to do
            answer, detail = None, http.client.responses.get(status, "")
            if 300 <= status < 400:
                detail = "Adres değişmiş. Güzergâhı yeni adresle (çoğunlukla https:// ile başlar) kaydedin."
        return NetworkError(f"Uzak arazi isteği reddetti ({self.base_url}) [HTTP {status}]: {detail}",
                            status_code=status, answer=answer, words=str(detail) if answer else "")

    def _call(self, method: str, path: str, payload: dict[str, Any] | None = None, *, repeatable: bool = True,
              long: bool = False) -> dict[str, Any]:
        body = None if payload is None else json.dumps(payload).encode()
        headers = self._headers(**({} if body is None else {"Content-Type": "application/json; charset=utf-8"}))
        try:
            status, data = self.link.request(method, path, body, headers, self.timeout, repeatable=repeatable, long=long)
        except (OSError, http.client.HTTPException) as exc:
            raise self._unreachable(exc) from exc
        if status != 200:
            raise self._refused(status, data)
        try:
            answer = read_json(data)
        except ValueError:
            answer = None
        if not isinstance(answer, dict):
            raise self._no_city()
        return answer

    def _get(self, path: str) -> dict[str, Any]:
        return self._call("GET", path)

    def _get_list(self, path: str, name: str) -> list[dict[str, Any]]:
        """The objects in a list of the answer."""
        items = self._get(path).get(name)
        if not isinstance(items, list):
            raise self._no_city()
        return [item for item in items if isinstance(item, dict)]

    def _post(self, path: str, payload: dict[str, Any], *, repeatable: bool = False, long: bool = False) -> dict[str, Any]:
        return self._call("POST", path, payload, repeatable=repeatable, long=long)

    def open_stream(self, path: str) -> http.client.HTTPResponse:
        """An event stream of the host; the caller closes it."""
        try:
            response = self.link.stream(path, self._headers(Accept="text/event-stream"), self.timeout)
            if response.status == 200:
                return response
            with response:
                raise self._refused(response.status, read_answer(response))
        except (OSError, http.client.HTTPException) as exc:
            raise self._unreachable(exc) from exc

    def identity(self) -> dict[str, Any]:
        return self._get("/api/v1/identity")

    def public_places(self, *, actor: str | None = None) -> list[dict[str, Any]]:
        q = f"?actor={urllib.parse.quote(actor)}" if actor else ""
        return self._get_list(f"/api/v1/public/places{q}", "places")

    def request_visitor_token(
        self,
        actor: str,
        *,
        origin_land: str = "",
        traveller: str = "",
        target_building_id: str | None = None,
        target_path: str | None = None,
        target_bina: str | None = None,
        target_oda: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"actor": actor, "origin_land": origin_land, "traveller": traveller}
        if target_building_id:
            payload["target_building_id"] = target_building_id
        if target_path:
            payload["target_path"] = target_path
        if target_bina:
            payload["target_bina"] = target_bina
        if target_oda:
            payload["target_oda"] = target_oda
        res = self._ask_for_token("/api/v1/auth/visitor", payload)
        self.token = res["token"]
        return res

    def renew_visitor_token(self) -> dict[str, Any]:
        """A new token for the rest of the visit; ask while the old one is still valid."""
        return self._ask_for_token("/api/v1/auth/renew", {})

    def _ask_for_token(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        answer = self._post(path, payload, repeatable=True)
        token, actor = answer.get("token"), answer.get("actor", "")  # hosts of version 1.3 do not repeat the name
        if not isinstance(token, str) or not re.fullmatch("[!-~]{1,4096}", token) or not isinstance(actor, str):
            raise self._no_city()  # every request that follows has the token among its headers
        return answer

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
        answer = self._post("/api/v1/travel/arrive", payload, repeatable=True, long=True)  # with all public places
        for place in (answer.get("bina"), answer.get("oda")):
            if not isinstance(place, dict) or not isinstance(place.get("id"), str):
                raise self._no_city()
        return answer

    def travel_depart(
        self,
        *,
        actor: str,
        oda_id: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"actor": actor}
        if oda_id:
            payload["oda_id"] = oda_id
        return self._post("/api/v1/travel/depart", payload, repeatable=True)

    def listing(self, path: str = "/") -> dict[str, Any]:
        """What is in a place: {path, items, writable}. Older cities do not say whether one may write there."""
        encoded = urllib.parse.quote(path, safe="/")
        return self._get(f"/api/v1/ls?path={encoded}")

    def ls(self, path: str = "/") -> list[dict[str, Any]]:
        return self._get_list(f"/api/v1/ls?path={urllib.parse.quote(path, safe='/')}", "items")

    def presence(self) -> dict[str, Any]:
        return self._get("/api/v1/presence")

    def move_presence(self, room_id: str | None) -> dict[str, Any]:
        return self._post("/api/v1/presence", {"room_id": room_id}, repeatable=True)

    def desk_terminal(self, node_id: str, cmd: str, *, name: str = "", new: bool = False) -> dict[str, Any]:
        """`name` and `new` as in `run_restricted_command`; hosts before 1.4 take the name from the command."""
        return self._post("/api/v1/desk/terminal", {"node_id": node_id, "cmd": cmd, "name": name, "new": new}, long=True)

    def world_map(self) -> dict[str, Any]:
        city = self._get("/api/v1/world-map")
        buildings = city.get("world_map")
        if not isinstance(buildings, list) or not all(isinstance(building, dict) for building in buildings):
            raise self._no_city()
        return city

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

    def live(self, name: str, body: dict[str, Any]) -> dict[str, Any]:
        """Take part in the life of the city: `pose`, `seat`, `act`, `typing`, `chat/send` or `agent-chat`."""
        return self._post(f"/api/v1/{name}", body, repeatable=name in ("pose", "seat", "typing"))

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
        return self._get_list(f"/api/v1/voice/signals?{q}", "signals")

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
        return self._get_list(f"/api/v1/library/books{suffix}", "books")

    def library_book(self, evrak_id: str) -> dict[str, Any]:
        return self._get(f"/api/v1/library/book?evrak_id={urllib.parse.quote(evrak_id)}")


