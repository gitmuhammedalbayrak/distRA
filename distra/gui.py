"""Spatial Desktop GUI for distRA driven by `allowed_children_for`.

Zero-dependency pure-stdlib HTTP server rendering an interactive spatial
desktop shell with realistic SVG icons per node type, object-level right-click
editing (rename/delete), and a live AI agent runner showing how agents navigate
floors, drop desks, organize binders, and write documents.
"""

from __future__ import annotations

import urllib.parse
from typing import Any

from .gui_common import (
    PACKAGE_DIR,
    REMOTE_SHELL_NOTICE,
    _default_desk_id,
    _local_actor,
    full_shell_allowed,
    gui_token_from_env,
    gui_token_matches,
    is_own_address,
    run_demo_agent,
    send_file,
    web_file,
)
from .gui_routes import RouteContext, find_get, find_post
from .gui_routes._changes import changed_rooms, written_document
from .kernel import DistraKernel, KernelError, PermissionDeniedError, UnknownNodeError
from .network import NetworkError
from .ollama_agent import OllamaError
from .ontology import OntologyError
from .realtime import RealtimeRefused, RoomRealtimeHub
from .runtime import (
    HTTP_LOGGER,
    DistraRequestHandler,
    DistraServer,
    health_payload,
    is_loopback_host,
    readiness_payload,
)
from .travel import hang_up

__all__ = ["DistraGUIServer", "REMOTE_SHELL_NOTICE", "_default_desk_id", "_local_actor", "full_shell_allowed", "gui_token_from_env", "gui_token_matches", "run_demo_agent"]


def _make_gui_handler(kernel: DistraKernel, hub: RoomRealtimeHub, expected_token: str | None) -> type[DistraRequestHandler]:
    class DistraGUIHandler(DistraRequestHandler):
        service = "gui"
        changed_rooms: set[str | None] = set()  # what the request changes if it succeeds
        places: tuple[Any, ...] = ()  # where the request wants to put or change something
        written: str | None = None  # the document in which it writes

        def _send_json(self, code: int, payload: Any) -> None:
            if code == 200:  # before the answer, so that a state loaded after it has the newest `layout_rev`
                for room_id in self.changed_rooms:
                    hub.publish_layout(kernel, room_id)
                if self.written:
                    hub.publish_document(kernel, self.written)
            super()._send_json(code, payload)

        def _gui_api_authorized(self) -> bool:
            """Let nobody but this interface use /api/gui/*; answers the others itself and returns False."""
            parsed = urllib.parse.urlparse(self.path)
            if not parsed.path.startswith("/api/gui/"):
                return True
            status, error = 403, ""
            if expected_token:
                if not gui_token_matches(
                    expected_token,
                    header_auth=self.headers.get("Authorization", ""),
                    header_token=self.headers.get("X-Distra-Token", ""),
                    query_token=urllib.parse.parse_qs(parsed.query).get("token", [""])[0],
                ):
                    status, error = 401, "Bu arayüz için geçerli GUI belirteci (DISTRA_GUI_TOKEN) gerekli."
            # Without the next two any page open in the browser could work with the desks and the terminal here.
            elif self._is_from_another_page():
                error = "Bu istek başka bir web sayfasından geliyor. Arayüz bir vekil sunucunun arkasındaysa DISTRA_GUI_TOKEN gerekir."
            elif is_loopback_host(self.client_address[0]) and not is_own_address(self.headers.get("Host", "localhost")):
                error = "Bu bilgisayarda arayüz http://127.0.0.1 adresiyle açılır; başka bir ad için DISTRA_GUI_TOKEN gerekir."
            if error:
                self._send_json(status, {"error": error})
            return not error

        def _refuse(self, exc: Exception) -> None:
            if isinstance(exc, UnknownNodeError) and self.command == "POST":  # others change the city at the same time
                self._send_json(400, {"error": "Burası artık yok." if exc.node_id in self.places else "Bu artık burada değil."})
            elif isinstance(exc, PermissionDeniedError):
                self._send_json(403, {"error": str(exc)})
            elif isinstance(exc, RealtimeRefused):
                self._send_json(exc.status, exc.answer)
            elif isinstance(exc, NetworkError):
                self._send_json(exc.status_code if exc.status_code in (401, 403) else 502, {"error": exc.words})
            elif isinstance(exc, (KernelError, OntologyError, OllamaError, KeyError, ValueError)):
                self._send_json(400, {"error": str(exc)})
            else:
                HTTP_LOGGER.error("%s %s failed", self.command, self.path.split("?")[0], exc_info=exc)
                self._send_json(500, {"error": f"Sunucu hatası: {exc}"})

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
            if req_path == "/three.min.js":
                send_file(self, PACKAGE_DIR / "three.min.js")
                return
            if req_path in ("/", "/index.html"):
                req_path = "/web/index.html"
            if req_path.startswith("/web/"):
                file = web_file(urllib.parse.unquote(req_path.removeprefix("/web/")))
                if file is None:
                    self._send_json(404, {"error": "Web asset not found"})
                else:
                    send_file(self, file)
                return

            route = find_get(req_path)
            if route is None:
                self._send_json(404, {"error": "Not found"})
                return
            try:
                route(self, RouteContext(kernel, hub, req_path, {}, expected_token))
            except ConnectionError:
                raise  # the browser is gone: nobody waits for an answer
            except Exception as exc:
                self._refuse(exc)

        def do_POST(self) -> None:  # noqa: N802
            if not self._gui_api_authorized():
                return
            try:
                data = self._read_json()
                for field, value in data.items():
                    if (field == "actor" or field.endswith("_id")) and isinstance(value, (list, dict)):
                        raise ValueError(f"{field} geçersiz.")
                req_path = urllib.parse.urlparse(self.path).path
                route = find_post(req_path)
                if route is None:
                    self._send_json(404, {"error": "Not found"})
                    return
                self.places = tuple(data.get(field) for field in ("room_id", "target_room_id", "building_id", "parent_id"))
                self.changed_rooms = changed_rooms(kernel, req_path, data)
                self.written = written_document(data)
                route(self, RouteContext(kernel, hub, req_path, data, expected_token))
            except ConnectionError:
                raise
            except Exception as exc:
                self._refuse(exc)
            finally:
                self.changed_rooms = set()
                self.written = None

    return DistraGUIHandler


class DistraGUIServer(DistraServer):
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
        hub = realtime_hub or RoomRealtimeHub()
        self.gui_token = gui_token if gui_token is not None else gui_token_from_env()
        super().__init__(kernel, hub, host, port, _make_gui_handler(kernel, hub, self.gui_token))
        import os

        self._medicavet_scheduler = None
        if os.environ.get("DISTRA_MEDICAVET_AUTO", "").strip().lower() in ("1", "true", "yes", "on"):
            from .gui_routes.agents import _scheduler_for
            from .medicavet_city import setup_medicavet_city

            setup_medicavet_city(kernel)
            self._medicavet_scheduler = _scheduler_for(kernel)
            self._medicavet_scheduler.start()

    def stop(self) -> None:
        if self._medicavet_scheduler is not None:
            self._medicavet_scheduler.stop()
        super().stop()
        hang_up(self.kernel)
