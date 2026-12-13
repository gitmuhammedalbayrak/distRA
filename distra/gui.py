"""Spatial Desktop GUI for distRA driven by `allowed_children_for`.

Zero-dependency pure-stdlib HTTP server rendering an interactive spatial
desktop shell with realistic SVG icons per node type, object-level right-click
editing (rename/delete), and a live AI agent runner showing how agents navigate
floors, drop desks, organize binders, and write documents.
"""

from __future__ import annotations

import base64
import hmac
import ipaddress
import json
import os
import queue
import re
import subprocess
import threading
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .kernel import DistraKernel, KernelError, PermissionDeniedError
from .medicavet_team import MEDICAVET_ROLES, ensure_medicavet_building
from .network import DistraNetClient, NetworkError
from .ollama_agent import OllamaError, generate_with_provider, run_ollama_agent
from .ontology import NodeType, OntologyError, Role
from .public_spaces import (
    configure_public_venue,
    create_cafe_venue,
    create_library_venue,
    grant_cafe_staff,
    list_public_places,
    moderate_visitor,
    publish_book,
    read_published_book,
    search_library_books,
    unpublish_book,
)
from .runtime import health_payload, log_request, readiness_payload
from .realtime import RoomRealtimeHub
from .travel import (
    VEHICLE_TYPES,
    add_route,
    delete_route,
    embark_travel,
    get_travel_state,
    list_routes_with_status,
    remote_desk_terminal,
    remote_ls,
    remote_move_presence,
    remote_presence,
    remote_world_map,
    return_from_travel,
)
from .desk_terminal import is_saray_desk, run_restricted_command
from .paper import (
    PaperError,
    add_page,
    add_suggestion,
    create_book,
    create_checklist,
    create_envelope,
    create_letter,
    create_minutes,
    create_notebook,
    create_petition,
    create_postcard,
    create_sheet,
    create_table_notebook,
    delete_table_row,
    deliver_correspondence,
    enclose_in_envelope,
    export_table_csv,
    export_table_xlsx,
    import_table_csv,
    import_table_xlsx,
    open_envelope,
    read_paper_for_actor,
    resolve_suggestion,
    seal_envelope,
    update_page_content,
    update_paper_fields,
    upsert_table_row,
)
from .furniture_catalog import list_catalog_payload
from .spatial_layout import (
    SpatialLayoutError,
    build_presence,
    build_world_map,
    get_building_floorplan,
    move_item,
    place_catalog_item,
    update_building_floorplan,
    update_item_style,
    validate_floorplan_resize,
    validate_item_placement,
)
from .village import (
    DECOR_CATALOG,
    add_room_decor,
    collect_recent_agent_outputs,
    ensure_tech_village,
    load_ai_providers,
    save_ai_providers,
)

_PKG_DIR = Path(__file__).resolve().parent
_WEB_DIR = (_PKG_DIR / "web").resolve()
_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
}


def _read_web_asset(rel_path: str) -> tuple[bytes, str] | None:
    clean = rel_path.lstrip("/")
    if not clean or "\\" in clean:
        return None
    parts = Path(clean).parts
    if ".." in parts:
        return None
    try:
        resolved = (_WEB_DIR / clean).resolve()
    except OSError:
        return None
    if not resolved.is_relative_to(_WEB_DIR) or not resolved.is_file():
        return None
    ctype = _MIME_TYPES.get(resolved.suffix.lower(), "application/octet-stream")
    return resolved.read_bytes(), ctype


GUI_HTML = (_WEB_DIR / "index.html").read_text(encoding="utf-8")


def run_demo_agent(kernel: DistraKernel, *, agent_name: str = "ajan-mimar") -> dict[str, Any]:
    """Execute a live autonomous agent workflow across floors, rooms, desks, and binders."""
    countries = kernel.list_children(None, NodeType.ULKE)
    if not countries:
        world = kernel.bootstrap_world()
        beylik = world["beylik"]
        oda = world["oda"]
    else:
        ulke = countries[0]
        arazis = kernel.list_children(ulke.id, NodeType.ARAZI)
        arazi = arazis[0] if arazis else kernel.ensure_node(NodeType.ARAZI, "disk0", owner=agent_name, parent_id=ulke.id)
        beyliks = kernel.list_children(arazi.id, NodeType.BEYLIK)
        beylik = beyliks[0] if beyliks else kernel.ensure_node(NodeType.BEYLIK, "ana-beylik", owner=agent_name, parent_id=arazi.id)
        sarays = kernel.list_children(beylik.id, NodeType.SARAY)
        saray = sarays[0] if sarays else kernel.ensure_node(NodeType.SARAY, "saray", owner=agent_name, parent_id=beylik.id)
        kats = kernel.list_children(saray.id, NodeType.KAT)
        kat0 = kats[0] if kats else kernel.ensure_node(NodeType.KAT, "kat-1", owner=agent_name, parent_id=saray.id)
        odas = kernel.list_children(kat0.id, NodeType.ODA)
        oda = odas[0] if odas else kernel.ensure_node(NodeType.ODA, "ana-oda", owner=agent_name, parent_id=kat0.id)

    # 1. Agent enters main room & drops its own desk
    kernel.join_room(
        oda.id, actor=agent_name, actor_kind="agent", masa_name=f"{agent_name}-masasi", create_masa=True
    )
    masa = kernel.get_child_by_name(oda.id, f"{agent_name}-masasi", NodeType.MASA)
    assert masa is not None

    # 2. Agent creates its own building & floor to organize project archives
    bina = kernel.ensure_node(NodeType.BINA, "ajan-ofisi", owner=agent_name, parent_id=beylik.id)
    kat = kernel.ensure_node(NodeType.KAT, "kat-1", owner=agent_name, parent_id=bina.id)
    arsiv_oda = kernel.ensure_node(NodeType.ODA, "arsiv-odasi", owner=agent_name, parent_id=kat.id)
    dolap = kernel.ensure_node(NodeType.DOLAP, "mavi-dolap", owner=agent_name, parent_id=arsiv_oda.id)
    klasor = kernel.ensure_node(NodeType.KLASOR, "proje-klasoru", owner=agent_name, parent_id=dolap.id)
    dosya = kernel.ensure_node(NodeType.DOSYA, "mimari-rapor", owner=agent_name, parent_id=klasor.id)

    # 3. Agent writes documents both in the archive binder and on its desk in ana-oda
    evrak_archive = kernel.write_evrak(
        dosya.id,
        "kat-plani.md",
        "# Kat ve Oda Planı\n- ana-oda: aktif oturum\n- arsiv-odasi: düzenli klasörler\n",
        owner=agent_name,
    )
    evrak_desk = kernel.write_evrak(
        masa.id,
        "gunluk-ozet.txt",
        "Ajan-Mimar katları gezdi, ajan-ofisi/kat-1/arsiv-odasi düzenlendi ve evraklar yerleştirildi.",
        owner=agent_name,
    )

    # 4. Agent posts completion note on ana-oda board
    kernel.post_room_message(
        oda.id,
        actor=agent_name,
        actor_kind="agent",
        kind="done",
        content="Katlar gezildi; ajan-mimar-masasi ve mavi-dolap/proje-klasoru düzenlendi.",
    )
    return {
        "agent": agent_name,
        "oda_id": oda.id,
        "masa_id": masa.id,
        "bina_id": bina.id,
        "steps": [
            {"label": "Oda: ana-oda", "node_id": oda.id},
            {"label": f"Masa: {masa.name}", "node_id": masa.id},
            {"label": "Evrak: gunluk-ozet.txt", "node_id": evrak_desk.id},
            {"label": "Bina: ajan-ofisi", "node_id": bina.id},
            {"label": "Arşiv Odası", "node_id": arsiv_oda.id},
            {"label": "Mavi Klasör: proje-klasoru", "node_id": klasor.id},
            {"label": "Evrak: kat-plani.md", "node_id": evrak_archive.id},
        ],
    }


def _default_desk_id(kernel: DistraKernel) -> str | None:
    """Resolve the sovereign's palace -> floor -> main room -> main desk as default desktop."""
    for ulke in kernel.list_children(None, NodeType.ULKE):
        for arazi in kernel.list_children(ulke.id, NodeType.ARAZI):
            for beylik in kernel.list_children(arazi.id, NodeType.BEYLIK):
                sarays = kernel.list_children(beylik.id, NodeType.SARAY)
                if not sarays:
                    continue
                for kat in kernel.list_children(sarays[0].id, NodeType.KAT):
                    for oda in kernel.list_children(kat.id, NodeType.ODA):
                        masa = kernel.get_child_by_name(oda.id, "main", NodeType.MASA)
                        if masa is not None:
                            return masa.id
                        return oda.id
    return None


REMOTE_SHELL_NOTICE = (
    "[GÜVENLİK] Saray tam terminali yalnızca bu bilgisayardan (127.0.0.1) açılır; "
    "ağ üzerinden kısıtlı masa terminali kullanılır."
)


def full_shell_allowed(client_host: str) -> bool:
    """Whether a GUI client may run raw ``bash`` on a Saray desk.

    Default: only loopback clients (the kiosk browser on the same machine).
    ``DISTRA_DISABLE_SARAY_SHELL=1`` turns the full shell off entirely;
    ``DISTRA_ALLOW_REMOTE_SHELL=1`` deliberately allows network clients (e.g. a QEMU host port-forward).
    """
    if os.environ.get("DISTRA_DISABLE_SARAY_SHELL") == "1":
        return False
    if os.environ.get("DISTRA_ALLOW_REMOTE_SHELL") == "1":
        return True
    try:
        addr = ipaddress.ip_address((client_host or "").split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    return addr.is_loopback


def _local_actor(kernel: DistraKernel) -> str:
    """The person sitting at this computer: the sovereign (owner) of the first country."""
    countries = kernel.list_children(None, NodeType.ULKE)
    return countries[0].owner if countries else "egemen"


def gui_token_from_env() -> str | None:
    """`DISTRA_GUI_TOKEN`: when set, every `/api/gui/*` call must present it."""
    value = (os.environ.get("DISTRA_GUI_TOKEN") or "").strip()
    return value or None


def gui_token_matches(expected: str | None, *, header_auth: str, header_token: str, query_token: str) -> bool:
    """Constant-time check of the GUI token (Bearer, X-Distra-Token or ?token=)."""
    if not expected:
        return True
    presented = ""
    if header_auth.startswith("Bearer "):
        presented = header_auth[7:].strip()
    elif header_token:
        presented = header_token.strip()
    elif query_token:
        presented = query_token.strip()
    if not presented:
        return False
    return hmac.compare_digest(presented.encode("utf-8"), expected.encode("utf-8"))


def _build_world_map(kernel: DistraKernel) -> tuple[dict[str, str] | None, list[dict[str, Any]]]:
    """Build architectural Land -> Building -> Floor -> Room map for 2D & 3D views."""
    return build_world_map(kernel)


class _DaemonThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True


def _make_gui_handler(
    kernel: DistraKernel,
    *,
    realtime_hub: RoomRealtimeHub | None = None,
    gui_token: str | None = None,
) -> type[BaseHTTPRequestHandler]:
    hub = realtime_hub or RoomRealtimeHub()
    expected_token = gui_token if gui_token is not None else gui_token_from_env()

    class DistraGUIHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
            log_request("gui", self.command or "-", self.path or "", code, self.client_address[0] if self.client_address else "-")

        def _send_json(self, code: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _gui_api_authorized(self) -> bool:
            """Enforce DISTRA_GUI_TOKEN on /api/gui/*; sends 401 and returns False on failure."""
            if not expected_token:
                return True
            parsed = urllib.parse.urlparse(self.path)
            if not parsed.path.startswith("/api/gui/"):
                return True
            query_token = urllib.parse.parse_qs(parsed.query).get("token", [""])[0]
            ok = gui_token_matches(
                expected_token,
                header_auth=self.headers.get("Authorization", ""),
                header_token=self.headers.get("X-Distra-Token", ""),
                query_token=query_token,
            )
            if not ok:
                self._send_json(401, {"error": "Bu arayüz için geçerli GUI belirteci (DISTRA_GUI_TOKEN) gerekli."})
            return ok

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self) -> None:  # noqa: N802
            req_path = urllib.parse.urlparse(self.path).path
            if not self._gui_api_authorized():
                return
            if req_path == "/healthz":
                self._send_json(200, health_payload("gui"))
                return
            if req_path == "/readyz":
                code, payload = readiness_payload(kernel, "gui")
                self._send_json(code, payload)
                return
            if req_path == "/" or req_path == "/index.html":
                asset = _read_web_asset("index.html")
                body = asset[0] if asset is not None else GUI_HTML.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if req_path.startswith("/web/"):
                rel = urllib.parse.unquote(req_path[len("/web/"):])
                asset = _read_web_asset(rel)
                if asset is None:
                    self._send_json(404, {"error": "Web asset not found"})
                    return
                body, ctype = asset
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if req_path == "/three.min.js":
                js_path = _PKG_DIR / "three.min.js"
                if js_path.exists():
                    body = js_path.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/javascript; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return

            if self.path.startswith("/api/gui/state"):
                try:
                    parsed = urllib.parse.urlparse(self.path)
                    qs = urllib.parse.parse_qs(parsed.query)
                    node_id = qs.get("node_id", [None])[0]
                    if node_id == "__root__":
                        node_id = None
                    elif node_id is None:
                        node_id = _default_desk_id(kernel)
                    current = kernel.get_node(node_id) if node_id else None
                    ancestors = [a.to_dict() for a in kernel.get_ancestors(node_id)] if node_id else []
                    children = [c.to_dict() for c in kernel.list_children(node_id)]
                    allowed = [t.value for t in kernel.allowed_children_for(node_id)]
                    audit = [e.to_dict() for e in kernel.list_audit_log(limit=12)]
                    sovereignty, world_map = _build_world_map(kernel)
                    remote_visit: dict[str, Any] | None = None
                    if qs.get("local", ["0"])[0] != "1":
                        tstate = get_travel_state(kernel)
                        if tstate.get("active"):
                            try:
                                rem_map = remote_world_map(kernel)
                                sovereignty = rem_map.get("sovereignty") or sovereignty
                                world_map = rem_map.get("world_map") or world_map
                                remote_visit = {
                                    "active": True,
                                    "route_name": tstate.get("route_name"),
                                    "endpoint": tstate.get("endpoint"),
                                    "vehicle": tstate.get("vehicle"),
                                    "remote_bina": tstate.get("remote_bina"),
                                    "remote_oda": tstate.get("remote_oda"),
                                    "arrived_at": tstate.get("arrived_at"),
                                }
                            except Exception:
                                remote_visit = None

                    active_oda = None
                    room_furniture: list[dict[str, Any]] = []
                    for a in ([current] if current else []) + (kernel.get_ancestors(node_id) if node_id else []):
                        if a.node_type == NodeType.ODA:
                            active_oda = a
                            room_furniture = [
                                c.to_dict()
                                for c in kernel.list_children(a.id)
                                if c.node_type in (NodeType.MASA, NodeType.DOLAP)
                            ]
                            break

                    evrak_content = None
                    paper_doc = None
                    sessions = None
                    board = None
                    req_actor = qs.get("actor", ["egemen"])[0]
                    if current is not None:
                        if current.node_type == NodeType.EVRAK:
                            evrak_content = kernel.read_evrak(current.id)
                            paper_doc = read_paper_for_actor(kernel, current.id, actor=req_actor)
                            if paper_doc is not None and paper_doc.get("locked"):
                                evrak_content = ""
                        if active_oda is not None:
                            sessions = [s.to_dict() for s in kernel.list_room_sessions(active_oda.id)]
                            board = [m.to_dict() for m in kernel.list_room_messages(active_oda.id)]

                    self._send_json(
                        200,
                        {
                            "current": current.to_dict() if current else None,
                            "ancestors": ancestors,
                            "children": children,
                            "allowed": allowed,
                            "evrak_content": evrak_content,
                            "paper_doc": paper_doc,
                            "sessions": sessions,
                            "board": board,
                            "audit": audit,
                            "sovereignty": sovereignty,
                            "world_map": world_map,
                            "remote_visit": remote_visit,
                            "viewer_actor": (
                                get_travel_state(kernel).get("actor") if remote_visit else None
                            ) or _local_actor(kernel),
                            "active_oda": active_oda.to_dict() if active_oda else None,
                            "room_furniture": room_furniture,
                            "recent_agent_outputs": collect_recent_agent_outputs(kernel, limit=12),
                            "decor_catalog": DECOR_CATALOG,
                            "ai_providers": load_ai_providers(kernel.root_dir, mask_keys=True),
                        },
                    )
                except (KernelError, OntologyError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if req_path == "/api/gui/paper":
                try:
                    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                    evrak_id = qs.get("evrak_id", [None])[0]
                    req_actor = qs.get("actor", ["egemen"])[0]
                    if not evrak_id:
                        raise ValueError("evrak_id gerekli")
                    node = kernel.get_node(evrak_id)
                    parsed = read_paper_for_actor(kernel, evrak_id, actor=req_actor)
                    raw = "" if (parsed and parsed.get("locked")) else kernel.read_evrak(evrak_id)
                    self._send_json(200, {"evrak": node.to_dict(), "paper": parsed, "raw": raw})
                except PermissionDeniedError as exc:
                    self._send_json(403, {"error": str(exc)})
                except (KernelError, OntologyError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if req_path == "/api/gui/paper/export":
                try:
                    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                    evrak_id = qs.get("evrak_id", [None])[0]
                    if not evrak_id:
                        raise ValueError("evrak_id gerekli")
                    page_no = int(qs.get("page_no", ["1"])[0])
                    fmt = (qs.get("format", ["csv"])[0] or "csv").strip().lower()
                    req_actor = qs.get("actor", ["egemen"])[0]

                    try:
                        node = kernel.get_node(evrak_id)
                    except KernelError as exc:
                        self._send_json(404, {"error": str(exc)})
                        return

                    parsed = read_paper_for_actor(kernel, evrak_id, actor=req_actor)
                    if parsed is None:
                        self._send_json(404, {"error": "Evrak kağıt biçiminde değil."})
                        return
                    if parsed.get("locked"):
                        raise PermissionDeniedError("Kapatılmış zarf dışa aktarılamaz.")

                    if fmt == "csv":
                        body = export_table_csv(parsed, page_no=page_no).encode("utf-8")
                        ctype = "text/csv; charset=utf-8"
                    elif fmt == "xlsx":
                        body = export_table_xlsx(parsed, page_no=page_no)
                        ctype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    else:
                        raise ValueError(f"Desteklenmeyen format: {fmt}")

                    stem = node.name.rsplit(".", 1)[0] if "." in node.name else node.name
                    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or "tablo"
                    filename = f"{safe_stem}-sayfa{page_no}.{fmt}"
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except PermissionDeniedError as exc:
                    self._send_json(403, {"error": str(exc)})
                except (PaperError, OntologyError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if self.path == "/api/gui/models":
                try:
                    with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=3.0) as resp:
                        tags = json.loads(resp.read().decode("utf-8"))
                    models = [m["name"] for m in tags.get("models", [])]
                    self._send_json(200, {"models": models})
                except Exception as exc:
                    self._send_json(200, {"models": [], "error": str(exc)})
                return

            if self.path == "/api/gui/staff":
                self._send_json(200, {"staff": [s.to_dict() for s in kernel.list_staff_agents()]})
                return

            if req_path == "/api/gui/catalog":
                self._send_json(200, list_catalog_payload())
                return

            if req_path == "/api/gui/layout/building":
                try:
                    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                    building_id = qs.get("building_id", [None])[0]
                    if not building_id:
                        raise ValueError("building_id gerekli")
                    self._send_json(200, {"building_id": building_id, "floorplan": get_building_floorplan(kernel, building_id)})
                except (KernelError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if req_path == "/api/gui/travel/routes":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                probe = qs.get("probe", ["1"])[0] != "0"
                self._send_json(200, {
                    "routes": list_routes_with_status(kernel, check_status=probe),
                    "vehicles": VEHICLE_TYPES,
                    "state": get_travel_state(kernel),
                })
                return

            if req_path == "/api/gui/presence":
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

            if req_path == "/api/gui/travel/remote-ls":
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

            if req_path == "/api/gui/realtime/events":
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
                                f"event: snapshot\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n".encode("utf-8")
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
                    ).encode("utf-8")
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
                                ).encode("utf-8")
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

            if req_path == "/api/gui/chat/history":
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

            if req_path == "/api/gui/voice/signals":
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

            if req_path == "/api/gui/public/places":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                actor = qs.get("actor", [""])[0]
                include_closed = qs.get("include_closed", ["0"])[0] == "1"
                self._send_json(200, {
                    "places": list_public_places(kernel, actor=actor, include_closed=include_closed),
                })
                return

            if req_path == "/api/gui/library/books":
                try:
                    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                    actor = qs.get("actor", ["egemen"])[0]
                    remote = qs.get("remote", ["0"])[0] == "1"
                    endpoint = qs.get("endpoint", [""])[0].strip()
                    b_id = qs.get("building_id", [None])[0]
                    q_val = qs.get("q", [""])[0]
                    t_val = qs.get("title", [""])[0]
                    a_val = qs.get("author", [""])[0]
                    s_val = qs.get("subject", [""])[0]
                    if endpoint:
                        rc = DistraNetClient(endpoint, timeout=4.0)
                        books = rc.library_books(
                            building_id=b_id, query=q_val, title=t_val, author=a_val, subject=s_val, actor=actor
                        )
                        self._send_json(200, {"books": books})
                        return
                    if remote:
                        st = get_travel_state(kernel)
                        if not st.get("active") or not st.get("endpoint"):
                            raise ValueError("Aktif uzak ziyaret oturumu yok.")
                        rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
                        books = rc.library_books(
                            building_id=b_id, query=q_val, title=t_val, author=a_val, subject=s_val,
                            actor=st.get("actor") or actor,
                        )
                        self._send_json(200, {"books": books})
                        return
                    books = search_library_books(
                        kernel,
                        building_id=b_id,
                        query=q_val,
                        title=t_val,
                        author=a_val,
                        subject=s_val,
                        actor=actor,
                    )
                    self._send_json(200, {"books": books})
                except PermissionDeniedError as exc:
                    self._send_json(403, {"error": str(exc)})
                except NetworkError as exc:
                    code = exc.status_code if exc.status_code in (401, 403) else 502
                    self._send_json(code, {"error": str(exc)})
                except (KernelError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if req_path == "/api/gui/library/book":
                try:
                    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                    actor = qs.get("actor", ["egemen"])[0]
                    evrak_id = qs.get("evrak_id", [""])[0].strip()
                    if not evrak_id:
                        raise ValueError("evrak_id parametresi gerekli")
                    remote = qs.get("remote", ["0"])[0] == "1"
                    endpoint = qs.get("endpoint", [""])[0].strip()
                    if endpoint:
                        rc = DistraNetClient(endpoint, timeout=4.0)
                        rc.request_visitor_token(actor)
                        self._send_json(200, rc.library_book(evrak_id))
                        return
                    if remote:
                        st = get_travel_state(kernel)
                        if not st.get("active") or not st.get("endpoint"):
                            raise ValueError("Aktif uzak ziyaret oturumu yok.")
                        rc = DistraNetClient(st["endpoint"], token=st.get("token"), timeout=4.0)
                        self._send_json(200, rc.library_book(evrak_id))
                        return
                    self._send_json(200, read_published_book(kernel, evrak_id, actor=actor))
                except PermissionDeniedError as exc:
                    self._send_json(403, {"error": str(exc)})
                except NetworkError as exc:
                    code = exc.status_code if exc.status_code in (401, 403) else 502
                    self._send_json(code, {"error": str(exc)})
                except (KernelError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            if not self._gui_api_authorized():
                return
            try:
                data = self._read_json()
                if self.path == "/api/gui/create":
                    node = kernel.create_node(
                        NodeType(data["node_type"]),
                        data["name"],
                        owner=data.get("actor", "egemen"),
                        parent_id=data.get("parent_id"),
                    )
                    self._send_json(200, node.to_dict())
                    return
                if self.path == "/api/gui/rename":
                    node = kernel.rename_node(
                        data["node_id"],
                        data["new_name"],
                        actor=data.get("actor"),
                    )
                    self._send_json(200, node.to_dict())
                    return
                if self.path == "/api/gui/delete":
                    count = kernel.delete_node(
                        data["node_id"],
                        actor=data.get("actor"),
                    )
                    self._send_json(200, {"deleted": count})
                    return
                if self.path == "/api/gui/evrak":
                    evrak = kernel.write_evrak(
                        data["parent_id"],
                        data["name"],
                        data.get("content", ""),
                        owner=data.get("actor", "egemen"),
                    )
                    self._send_json(200, evrak.to_dict())
                    return
                if self.path == "/api/gui/run-agent":
                    res = run_demo_agent(kernel)
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/presence":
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
                if self.path == "/api/gui/terminal":
                    node_id = str(data["node_id"])
                    cmd = (data.get("cmd") or "").strip()
                    actor = data.get("actor", "egemen")
                    tstate = get_travel_state(kernel)
                    if tstate.get("active") and (data.get("remote") or not kernel.has_node(node_id)):
                        # Desk belongs to the land we are visiting: run it there, always restricted.
                        try:
                            self._send_json(200, remote_desk_terminal(kernel, node_id, cmd))
                        except NetworkError as exc:
                            code = exc.status_code if exc.status_code in (401, 403, 404) else 502
                            self._send_json(code, {"error": str(exc)})
                        return
                    saray_desk = is_saray_desk(kernel, node_id)
                    if saray_desk and not full_shell_allowed(self.client_address[0]):
                        # Never hand a raw shell to a network client; fall back to the restricted desk.
                        res = run_restricted_command(kernel, node_id, cmd, actor=actor)
                        if not cmd or cmd == "help" or res.get("blocked"):
                            res["output"] = f"{REMOTE_SHELL_NOTICE}\n{res['output']}"
                        self._send_json(200, res)
                        return
                    if saray_desk:
                        if not cmd or cmd == "help":
                            self._send_json(200, {
                                "mode": "full",
                                "blocked": False,
                                "output": "Saray Tam Linux Terminali aktif. Herhangi bir bash/Linux komutu çalıştırabilirsiniz (ör. pwd, uname -a, ls, python3 --version).",
                            })
                            return
                        try:
                            proc = subprocess.run(
                                ["bash", "-lc", cmd],
                                cwd=str(kernel.root_dir),
                                capture_output=True,
                                text=True,
                                timeout=8,
                            )
                        except subprocess.TimeoutExpired:
                            self._send_json(200, {"mode": "full", "blocked": False, "exit_code": None, "output": "(zaman aşımı: 8 sn)"})
                            return
                        except OSError as exc:
                            self._send_json(200, {"mode": "full", "blocked": True, "exit_code": None, "output": f"Kabuk başlatılamadı: {exc}"})
                            return
                        out = (proc.stdout or "") + (proc.stderr or "")
                        self._send_json(200, {
                            "mode": "full",
                            "blocked": False,
                            "exit_code": proc.returncode,
                            "output": out.strip() or f"(exit {proc.returncode})",
                        })
                        return
                    self._send_json(200, run_restricted_command(kernel, node_id, cmd, actor=actor))
                    return
                if self.path == "/api/gui/agent-chat":
                    agent_name = data.get("agent", "Asistan Ajan")
                    question = data.get("question", "Diğer ajanlar ne yapıyor?")
                    outputs = collect_recent_agent_outputs(kernel, limit=8)
                    summary_lines = [
                        f"- {o['owner']} ({o['name']}): {(o.get('content') or o.get('preview') or '').strip()[:260]}"
                        for o in outputs
                    ]
                    prov_cfg = load_ai_providers(kernel.root_dir, mask_keys=False)
                    provider = prov_cfg.get("active_provider", "ollama")
                    p_info = prov_cfg.get(provider, {})
                    model_name = p_info.get("model") or ("qwen2.5:3b" if provider == "ollama" else "gpt-4o-mini")
                    sys_msg = (
                        f"Sen distRA Teknoloji Köyü içinde çalışan '{agent_name}' adlı yapay zekâ personelisın. "
                        "Ekip arkadaşlarının (ajan-kg, ajan-kkl, ajan-uretim-arge, ajan-ihracat, ajan-veri, ajan-robotik, ajan-prototip) "
                        "gerçek güncel raporları aşağıda verilmiştir. Dosya yolu veya sahte adım UYDURMA; yalnızca bu gerçek raporlara dayanarak "
                        "kısa, samimi ve net Türkçe ile yanıt ver."
                    )
                    user_msg = "Ekip Arkadaşlarının Güncel Raporları:\n" + ("\n".join(summary_lines) or "Henüz rapor yok.") + f"\n\nKullanıcının Sorusu: {question}"
                    reply = generate_with_provider(
                        provider=provider,
                        model=model_name,
                        prompt=user_msg,
                        system_prompt=sys_msg,
                        api_key=p_info.get("api_key", ""),
                        ollama_url=p_info.get("url", "http://127.0.0.1:11434"),
                    )
                    self._send_json(200, {"agent": agent_name, "reply": reply})
                    return
                if self.path == "/api/gui/run-ollama":
                    cur_id = data.get("current_node_id")
                    cur_path = kernel.format_path(cur_id) if cur_id else "/"
                    prov_cfg = load_ai_providers(kernel.root_dir, mask_keys=False)
                    provider = data.get("provider") or prov_cfg.get("active_provider", "ollama")
                    if provider in ("openai", "gemini"):
                        p_info = prov_cfg.get(provider, {})
                        model_name = data.get("model") or p_info.get("model") or ("gpt-4o-mini" if provider == "openai" else "gemini-2.5-flash")
                        reply = generate_with_provider(
                            provider=provider,
                            model=model_name,
                            prompt=data["task"],
                            api_key=p_info.get("api_key", ""),
                        )
                        self._send_json(200, {"actor": data.get("actor", "egemen"), "model": f"{provider}:{model_name}", "trace": [{"step": 1, "type": "provider", "tool": provider, "ok": True}], "final": reply})
                        return
                    res = run_ollama_agent(
                        kernel,
                        task=data["task"],
                        model=data.get("model", prov_cfg.get("ollama", {}).get("model", "qwen2.5:3b")),
                        actor=data.get("actor", "egemen"),
                        current_path=cur_path,
                    )
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/staff":
                    staff = kernel.save_staff_agent(
                        name=data["name"],
                        title=data.get("title") or data["name"],
                        model=data.get("model", "qwen2.5:1.5b"),
                        ollama_url=data.get("ollama_url", "http://127.0.0.1:11434"),
                        oda_path=data["oda_path"],
                        masa_name=data.get("masa_name", "main"),
                        task_prompt=data["task_prompt"],
                    )
                    if data.get("scope_path") and data.get("role"):
                        target = kernel.resolve_path(data["scope_path"])
                        kernel.grant_access(target.id, staff.name, Role(data["role"]), by_actor="egemen")
                    self._send_json(200, staff.to_dict())
                    return
                if self.path == "/api/gui/staff/delete":
                    ok = kernel.delete_staff_agent(data["name"])
                    self._send_json(200, {"deleted": ok})
                    return
                if self.path == "/api/gui/staff/run":
                    staff = kernel.get_staff_agent(data["name"])
                    res = run_ollama_agent(
                        kernel,
                        task=staff.task_prompt,
                        model=staff.model,
                        actor=staff.name,
                        current_path=staff.oda_path,
                        ollama_url=staff.ollama_url,
                    )
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/staff/seed-medicavet":
                    model = data.get("model", "qwen2.5:3b")
                    room_paths = ensure_medicavet_building(kernel)
                    saved = []
                    prev_evrak = ""
                    prev_brief = "İlk aşama; kalite güvence kontrolü."
                    for r in MEDICAVET_ROLES:
                        oda_p = room_paths[r.oda_name]
                        prompt = r.task_template.format(
                            oda_path=oda_p,
                            masa_name=r.masa_name,
                            evrak_name=r.evrak_name,
                            prev_evrak_path=prev_evrak,
                            prev_brief=prev_brief,
                        )
                        s = kernel.save_staff_agent(
                            name=r.actor,
                            title=r.title,
                            model=model,
                            oda_path=oda_p,
                            masa_name=r.masa_name,
                            task_prompt=prompt,
                        )
                        oda_node = kernel.resolve_path(oda_p)
                        kernel.grant_access(oda_node.id, r.actor, Role.SAHIP, by_actor="egemen")
                        prev_evrak = f"{oda_p}/{r.masa_name}/{r.evrak_name}"
                        saved.append(s.to_dict())
                    self._send_json(200, {"seeded": saved})
                    return
                if self.path == "/api/gui/decor":
                    items = add_room_decor(
                        kernel.root_dir,
                        data["room_id"],
                        data["type"],
                        x=float(data.get("x", 0.0)),
                        y=float(data.get("y", 0.0)),
                        z=float(data.get("z", 0.0)),
                    )
                    self._send_json(200, {"decor": items})
                    return
                if self.path == "/api/gui/ai-providers":
                    saved_prov = save_ai_providers(kernel.root_dir, data)
                    self._send_json(200, saved_prov)
                    return
                if self.path == "/api/gui/village/seed":
                    res = ensure_tech_village(kernel)
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/paper/create":
                    doc_kind = data.get("doc_kind", "table_notebook")
                    actor = data.get("actor", "egemen")
                    parent_id = data["parent_id"]
                    name = data["name"]
                    if doc_kind == "table_notebook":
                        node, doc = create_table_notebook(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            title=data.get("title") or name,
                            period=data.get("period", ""),
                            columns=data.get("columns"),
                            binding=data.get("binding", "bound"),
                            paper_size=data.get("paper_size", "A4"),
                            page_date=data.get("page_date"),
                            page_title=data.get("page_title", ""),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "notebook":
                        node, doc = create_notebook(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            title=data.get("title") or name,
                            binding=data.get("binding", "spiral"),
                            paper_size=data.get("paper_size", "A4"),
                            default_page_kind=data.get("page_kind", "lined"),
                            initial_pages=data.get("initial_pages"),
                            columns=data.get("columns"),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "sheet":
                        node, doc = create_sheet(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            title=data.get("title") or name,
                            paper_size=data.get("paper_size", "A4"),
                            page_kind=data.get("page_kind", "lined"),
                            content=data.get("content", ""),
                            columns=data.get("columns"),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "book":
                        node, doc = create_book(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            title=data.get("title") or name,
                            author=data.get("author", ""),
                            subject=data.get("subject", ""),
                            paper_size=data.get("paper_size", "A5"),
                            cover_color=data.get("cover_color", "#1e3a5f"),
                            pages=data.get("pages"),
                            published=bool(data.get("published", False)),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "letter":
                        node, doc = create_letter(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            date=data.get("date"),
                            salutation=data.get("salutation", "Sayın İlgili,"),
                            body=data.get("body", ""),
                            signature=data.get("signature", actor),
                            paper_size=data.get("paper_size", "A4"),
                            title=data.get("title", ""),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "envelope":
                        node, doc = create_envelope(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            sender=data.get("sender", actor),
                            recipient=data.get("recipient") or "egemen",
                            subject=data.get("subject") or data.get("title", ""),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "postcard":
                        node, doc = create_postcard(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            front_design=data.get("front_design", "manzara"),
                            front_caption=data.get("front_caption") or data.get("title", ""),
                            message=data.get("message", ""),
                            recipient=data.get("recipient", ""),
                            address=data.get("address", ""),
                            sender=data.get("sender", actor),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "petition":
                        node, doc = create_petition(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            recipient=data.get("recipient") or "Yönetim Kurulu",
                            subject=data.get("subject") or data.get("title", ""),
                            request_body=data.get("request_body", ""),
                            date=data.get("date"),
                            signer=data.get("signer", actor),
                            title=data.get("title", ""),
                            signed=bool(data.get("signed", False)),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "minutes":
                        node, doc = create_minutes(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            title=data.get("title") or name,
                            date=data.get("date"),
                            location=data.get("location", ""),
                            participants=data.get("participants"),
                            agenda=data.get("agenda", ""),
                            decisions=data.get("decisions"),
                            signatures=data.get("signatures"),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    if doc_kind == "checklist":
                        node, doc = create_checklist(
                            kernel,
                            parent_id,
                            name,
                            owner=actor,
                            title=data.get("title") or name,
                            date=data.get("date"),
                            inspector=data.get("inspector", actor),
                            items=data.get("items"),
                        )
                        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
                        return
                    raise PaperError(f"Desteklenmeyen evrak türü: {doc_kind}")
                if self.path == "/api/gui/paper/update":
                    doc = update_paper_fields(
                        kernel,
                        data["evrak_id"],
                        actor=data.get("actor", "egemen"),
                        fields=data.get("fields") or {},
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/envelope/enclose":
                    doc = enclose_in_envelope(
                        kernel,
                        data["envelope_id"],
                        data["letter_id"],
                        actor=data.get("actor", "egemen"),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/envelope/seal":
                    doc = seal_envelope(
                        kernel,
                        data["envelope_id"],
                        actor=data.get("actor", "egemen"),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/envelope/open":
                    doc = open_envelope(
                        kernel,
                        data["envelope_id"],
                        actor=data.get("actor", "egemen"),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/deliver":
                    target_parent_id = data.get("target_parent_id")
                    if not target_parent_id and data.get("target_parent_path"):
                        target_parent_id = kernel.resolve_path(data["target_parent_path"]).id
                    if not target_parent_id:
                        raise ValueError("target_parent_id veya target_parent_path gerekli")
                    node, doc = deliver_correspondence(
                        kernel,
                        data["source_evrak_id"],
                        target_parent_id,
                        actor=data.get("actor", "egemen"),
                        recipient=data.get("recipient"),
                        target_name=data.get("target_name"),
                    )
                    self._send_json(200, {"delivered_evrak": node.to_dict(), "paper": doc})
                    return
                if self.path == "/api/gui/paper/page":
                    doc = add_page(
                        kernel,
                        data["evrak_id"],
                        actor=data.get("actor", "egemen"),
                        date=data.get("date"),
                        title=data.get("title", ""),
                        page_kind=data.get("page_kind", "table"),
                        columns=data.get("columns"),
                        content=data.get("content", ""),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/page-content":
                    doc = update_page_content(
                        kernel,
                        data["evrak_id"],
                        int(data["page_no"]),
                        actor=data.get("actor", "egemen"),
                        title=data.get("title"),
                        content=data.get("content"),
                        page_kind=data.get("page_kind"),
                        columns=data.get("columns"),
                        chapter=data.get("chapter"),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/row":
                    if data.get("action") == "delete":
                        doc = delete_table_row(
                            kernel,
                            data["evrak_id"],
                            int(data["page_no"]),
                            data["row_id"],
                            actor=data.get("actor", "egemen"),
                        )
                    else:
                        doc = upsert_table_row(
                            kernel,
                            data["evrak_id"],
                            int(data["page_no"]),
                            actor=data.get("actor", "egemen"),
                            cells=data.get("cells") or {},
                            row_id=data.get("row_id"),
                        )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/suggest":
                    doc = add_suggestion(
                        kernel,
                        data["evrak_id"],
                        actor=data.get("actor", "ajan"),
                        page_no=int(data.get("page_no", 1)),
                        note=data["note"],
                        row_id=data.get("row_id"),
                        col_key=data.get("col_key"),
                        proposed_value=data.get("proposed_value"),
                        kind=data.get("kind", "cell_suggestion"),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/resolve-suggestion":
                    doc = resolve_suggestion(
                        kernel,
                        data["evrak_id"],
                        data["suggestion_id"],
                        actor=data.get("actor", "egemen"),
                        accept=bool(data.get("accept", False)),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/import-csv":
                    doc = import_table_csv(
                        kernel,
                        data["evrak_id"],
                        int(data.get("page_no", 1)),
                        data["csv_text"],
                        actor=data.get("actor", "egemen"),
                        replace=bool(data.get("replace", False)),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/paper/import-xlsx":
                    xlsx_raw = base64.b64decode(data["xlsx_base64"])
                    doc = import_table_xlsx(
                        kernel,
                        data["evrak_id"],
                        int(data.get("page_no", 1)),
                        xlsx_raw,
                        actor=data.get("actor", "egemen"),
                        replace=bool(data.get("replace", False)),
                    )
                    self._send_json(200, {"paper": doc})
                    return
                if self.path == "/api/gui/layout/item/place":
                    placed = place_catalog_item(
                        kernel,
                        room_id=data["room_id"],
                        model_id=data["model_id"],
                        x=float(data.get("x", 0.0)),
                        y=float(data.get("y", 0.0)),
                        z=float(data.get("z", 0.0)),
                        rot_y=float(data.get("rot_y", 0.0)),
                        material=data.get("material"),
                        support_id=data.get("support_id"),
                        auto_support=bool(data.get("auto_support", False)),
                        name=data.get("name"),
                        create_node=bool(data.get("create_node", True)),
                        actor=data.get("actor", "egemen"),
                    )
                    self._send_json(200, {"item": placed})
                    return
                if self.path == "/api/gui/layout/item/style":
                    updated = update_item_style(
                        kernel,
                        item_kind=data["item_kind"],
                        item_id=data["item_id"],
                        model_id=data.get("model_id"),
                        material=data.get("material"),
                        room_id=data.get("room_id"),
                        actor=data.get("actor", "egemen"),
                    )
                    self._send_json(200, {"item": updated})
                    return
                if self.path == "/api/gui/layout/building/validate":
                    res = validate_floorplan_resize(
                        kernel,
                        data["building_id"],
                        min_x=float(data["min_x"]),
                        max_x=float(data["max_x"]),
                        min_z=float(data["min_z"]),
                        max_z=float(data["max_z"]),
                    )
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/layout/building/resize":
                    fp = update_building_floorplan(
                        kernel,
                        data["building_id"],
                        actor=data.get("actor", "egemen"),
                        min_x=float(data["min_x"]),
                        max_x=float(data["max_x"]),
                        min_z=float(data["min_z"]),
                        max_z=float(data["max_z"]),
                    )
                    _, world_map = _build_world_map(kernel)
                    self._send_json(200, {"building_id": data["building_id"], "floorplan": fp, "world_map": world_map})
                    return
                if self.path == "/api/gui/layout/item/validate":
                    try:
                        res = validate_item_placement(
                            kernel,
                            item_kind=data["item_kind"],
                            target_room_id=data["target_room_id"],
                            x=float(data.get("x", 0.0)),
                            y=float(data.get("y", 0.0)),
                            z=float(data.get("z", 0.0)),
                            rot_y=float(data.get("rot_y", 0.0)),
                            model_id=data.get("model_id"),
                            item_id=data.get("item_id"),
                            support_id=data.get("support_id"),
                            auto_support=bool(data.get("auto_support", False)),
                        )
                        self._send_json(200, res)
                    except SpatialLayoutError as exc:
                        self._send_json(200, {"valid": False, "reason": str(exc)})
                    return
                if self.path == "/api/gui/layout/item/move":
                    moved = move_item(
                        kernel,
                        item_kind=data["item_kind"],
                        item_id=data["item_id"],
                        target_room_id=data["target_room_id"],
                        x=float(data.get("x", 0.0)),
                        y=float(data.get("y", 0.0)),
                        z=float(data.get("z", 0.0)),
                        rot_y=float(data.get("rot_y", 0.0)),
                        support_id=data.get("support_id"),
                        auto_support=bool(data.get("auto_support", False)),
                        actor=data.get("actor", "egemen"),
                    )
                    _, world_map = _build_world_map(kernel)
                    self._send_json(200, {"item": moved, "world_map": world_map})
                    return
                if self.path == "/api/gui/travel/routes":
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
                if self.path == "/api/gui/travel/embark":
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
                if self.path == "/api/gui/travel/return":
                    res = return_from_travel(kernel)
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/chat/send":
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
                if self.path == "/api/gui/voice/state":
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
                if self.path == "/api/gui/voice/signal":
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
                if self.path == "/api/gui/venues/cafe/create":
                    cafe = create_cafe_venue(
                        kernel,
                        parent_id=data.get("parent_id"),
                        name=data.get("name", "kafe"),
                        title=data.get("title", "Sosyal Kafe"),
                        access=data.get("access", "open"),
                        owner=data.get("owner") or data.get("actor") or "egemen",
                        invited_actors=data.get("invited_actors"),
                        description=data.get("description", ""),
                    )
                    _, world_map = _build_world_map(kernel)
                    cafe["world_map"] = world_map
                    self._send_json(200, cafe)
                    return
                if self.path == "/api/gui/venues/access":
                    updated = configure_public_venue(
                        kernel,
                        data["building_id"],
                        actor=data.get("actor", "egemen"),
                        access=data["access"],
                        kind=data.get("kind"),
                        title=data.get("title"),
                        invited_actors=data.get("invited_actors"),
                        description=data.get("description"),
                    )
                    self._send_json(200, {"building": updated.to_dict()})
                    return
                if self.path == "/api/gui/venues/staff":
                    res = grant_cafe_staff(
                        kernel,
                        data["building_id"],
                        data["target_actor"],
                        by_actor=data.get("actor") or data.get("by_actor") or "egemen",
                    )
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/venues/moderate":
                    res = moderate_visitor(
                        kernel,
                        data["building_id"],
                        data["target_actor"],
                        action=data["action"],
                        by_actor=data.get("actor") or data.get("by_actor") or "egemen",
                        realtime_hub=hub,
                    )
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/venues/library/create":
                    lib = create_library_venue(
                        kernel,
                        parent_id=data.get("parent_id"),
                        name=data.get("name", "kutuphane"),
                        title=data.get("title", "Halk Kütüphanesi"),
                        access=data.get("access", "open"),
                        owner=data.get("owner") or data.get("actor") or "egemen",
                        invited_actors=data.get("invited_actors"),
                        description=data.get("description", ""),
                    )
                    _, world_map = _build_world_map(kernel)
                    lib["world_map"] = world_map
                    self._send_json(200, lib)
                    return
                if self.path == "/api/gui/venues/library/publish":
                    res = publish_book(
                        kernel,
                        data["building_id"],
                        data["source_evrak_id"],
                        actor=data.get("actor") or data.get("by_actor") or "egemen",
                        title=data.get("title"),
                        author=data.get("author"),
                        subject=data.get("subject", ""),
                        copy_name=data.get("copy_name"),
                    )
                    self._send_json(200, res)
                    return
                if self.path == "/api/gui/venues/library/unpublish":
                    res = unpublish_book(
                        kernel,
                        data["building_id"],
                        data["published_evrak_id"],
                        actor=data.get("actor") or data.get("by_actor") or "egemen",
                    )
                    self._send_json(200, res)
                    return
                self._send_json(404, {"error": "Not found"})
            except PermissionDeniedError as exc:
                self._send_json(403, {"error": str(exc)})
            except NetworkError as exc:
                code = exc.status_code if exc.status_code in (401, 403) else 502
                self._send_json(code, {"error": str(exc)})
            except (KernelError, OntologyError, OllamaError, KeyError, ValueError) as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"error": f"Sunucu hatası: {exc}"})

    return DistraGUIHandler


class DistraGUIServer:
    """Local web-based spatial desktop server for distRA."""

    def __init__(
        self,
        kernel: DistraKernel,
        host: str = "127.0.0.1",
        port: int = 8484,
        *,
        realtime_hub: RoomRealtimeHub | None = None,
        gui_token: str | None = None,
    ) -> None:
        self.kernel = kernel
        self.realtime_hub = realtime_hub or RoomRealtimeHub()
        self.gui_token = gui_token if gui_token is not None else gui_token_from_env()
        self.httpd = _DaemonThreadingHTTPServer(
            (host, port),
            _make_gui_handler(kernel, realtime_hub=self.realtime_hub, gui_token=self.gui_token or ""),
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
