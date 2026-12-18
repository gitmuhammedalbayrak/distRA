"""Spatial Desktop GUI for distRA driven by `allowed_children_for`.

Zero-dependency pure-stdlib HTTP server rendering an interactive spatial
desktop shell with realistic SVG icons per node type, object-level right-click
editing (rename/delete), and a live AI agent runner showing how agents navigate
floors, drop desks, organize binders, and write documents.
"""

from __future__ import annotations

import json
import threading
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler
from typing import Any

from .gui_common import (
    _MIME_TYPES,
    _PKG_DIR,
    _WEB_DIR,
    GUI_HTML,
    REMOTE_SHELL_NOTICE,
    _build_world_map,
    _DaemonThreadingHTTPServer,
    _default_desk_id,
    _local_actor,
    _read_web_asset,
    full_shell_allowed,
    gui_token_from_env,
    gui_token_matches,
    run_demo_agent,
)
from .gui_routes import RouteContext, find_get, find_post
from .kernel import DistraKernel, KernelError, PermissionDeniedError
from .network import NetworkError
from .ollama_agent import OllamaError
from .ontology import OntologyError
from .realtime import RoomRealtimeHub
from .runtime import DistraRequestHandler, health_payload, log_request, readiness_payload

__all__ = ["DistraGUIServer", "GUI_HTML", "REMOTE_SHELL_NOTICE", "_DaemonThreadingHTTPServer", "_MIME_TYPES", "_PKG_DIR", "_WEB_DIR", "_build_world_map", "_default_desk_id", "_local_actor", "_read_web_asset", "full_shell_allowed", "gui_token_from_env", "gui_token_matches", "run_demo_agent"]


def _make_gui_handler(
    kernel: DistraKernel,
    *,
    realtime_hub: RoomRealtimeHub | None = None,
    gui_token: str | None = None,
) -> type[BaseHTTPRequestHandler]:
    hub = realtime_hub or RoomRealtimeHub()
    expected_token = gui_token if gui_token is not None else gui_token_from_env()

    class DistraGUIHandler(DistraRequestHandler):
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

            route = find_get(req_path)
            if route is not None:
                route(self, RouteContext(kernel, hub, req_path, {}, expected_token))
                return















            self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            if not self._gui_api_authorized():
                return
            try:
                data = self._read_json()
                req_path = urllib.parse.urlparse(self.path).path
                route = find_post(req_path)
                if route is not None:
                    route(self, RouteContext(kernel, hub, req_path, data, expected_token))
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
