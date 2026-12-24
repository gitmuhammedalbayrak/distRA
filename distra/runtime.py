"""Process-level runtime helpers shared by the CLI and the HTTP servers.

* The HTTP server itself: kept connections, bounded requests, a quick stop.
* UTF-8 safe standard streams (Windows cp1252 consoles, redirected pipes).
* Secure defaults when a server is bound to a non-loopback address.
* Logging configuration and request logging that never records secrets.
* Health (`/healthz`) and readiness (`/readyz`) payloads.
"""

from __future__ import annotations

import contextlib
import email.errors
import ipaddress
import json
import logging
import math
import os
import re
import socket
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, TextIO

from . import __version__

LOG_LEVELS = ("error", "warning", "info", "debug")
DEFAULT_LOG_LEVEL = "info"

HTTP_LOGGER = logging.getLogger("distra.http")
# Logged with `debug` only: what comes ten times a second from everybody who walks, and the hundred files of a page.
FREQUENT_REQUESTS = ("/pose", "/typing")
FILES = "/web/"
_STARTED_AT = time.time()

MOST_NESTED = 60  # lists and objects in each other; the world map has about ten
# Lines that are no headers. Python's parser skips them, or takes them and all that follow for the body of a letter.
NO_HEADER = (email.errors.FirstHeaderLineIsContinuationDefect, email.errors.InvalidHeaderDefect,
             email.errors.MisplacedEnvelopeHeaderDefect, email.errors.MissingHeaderBodySeparatorDefect)

LOOPBACK_NAMES = {"localhost", "localhost.localdomain", "ip6-localhost"}


# ----------------------------------------------------------------------
# HTTP servers
# ----------------------------------------------------------------------
class DistraRequestHandler(BaseHTTPRequestHandler):
    """What both servers have in common: HTTP/1.1, many requests on one connection.

    A disconnected client is the end of its HTTP session, not an error.
    """

    protocol_version = "HTTP/1.1"
    timeout = 30.0  # seconds: ends a connection without requests, and one whose request or answer stops halfway
    disable_nagle_algorithm = True
    wbufsize = 1 << 16  # head and body of an answer leave together
    service = ""  # name in the log
    max_body = 32 << 20
    server: DistraHTTPServer

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        client = self.client_address[0] if self.client_address else "-"
        log_request(self.service, self.command or "-", self.path if self.command else "", code, client)

    def handle(self) -> None:
        try:
            super().handle()
        except ConnectionError:
            self.close_connection = True
            HTTP_LOGGER.debug("Client disconnected", exc_info=True)

    def handle_one_request(self) -> None:
        try:
            super().handle_one_request()
        finally:
            self.server.kernel.release()  # the next request may be long in coming

    def parse_request(self) -> bool:
        """Take in the body as well: what stayed unread would pass for the next request on this connection."""
        self.body = b""
        if not super().parse_request():
            return False
        if self.request_version == "HTTP/0.9":  # this has no headers at all
            return self._reject(400, "İstek satırında HTTP sürümü yok.")
        if any(isinstance(defect, NO_HEADER) for defect in self.headers.defects):  # the length of the body may be lost
            return self._reject(400, "İsteğin başlıkları okunamıyor.")
        lengths = set(self.headers.get_all("Content-Length", ()))
        if "Transfer-Encoding" in self.headers or len(lengths) > 1 or not all(re.fullmatch("[0-9]{1,15}", n) for n in lengths):
            return self._reject(411, "İsteğin uzunluğu (Content-Length) belli değil.")
        length = int(lengths.pop()) if lengths else 0
        if length > self.max_body:
            self._reject(413, f"İstek çok büyük (en çok {self.max_body >> 20} MB).")
            # The client is still sending. If the connection ended now, it would not get to read the answer.
            rest = min(length, 4 * self.max_body)
            while rest > 0 and (part := self.rfile.read(1 << 16)):
                rest -= len(part)
            return False
        self.body = self.rfile.read(length)
        if len(self.body) < length:
            raise ConnectionAbortedError("The request ended halfway")
        try:
            urllib.parse.urlsplit(self.path)
        except ValueError:
            return self._reject(400, "İstenen adres okunamıyor.")
        return True

    def _reject(self, code: int, message: str) -> bool:
        """Answer a request that cannot be read to its end, and nothing after it."""
        self.close_connection = True
        self._send_json(code, {"error": message})
        self.wfile.flush()
        return False

    def _is_from_another_page(self) -> bool:
        """Whether a browser sends this for a page that is not ours. Every page may ask it to, only the answer stays hidden."""
        site, origin = self.headers.get("Sec-Fetch-Site"), self.headers.get("Origin")
        if site is not None:
            return site not in ("same-origin", "none")
        # Browsers do not say it to addresses like http://0.0.0.0, which leads to this computer as well.
        return origin is not None and origin.partition("://")[2] != self.headers.get("Host")

    def handle_expect_100(self) -> bool:
        super().handle_expect_100()
        self.wfile.flush()  # the client waits for it before it sends the body
        return True

    def _send_body(self, code: int, body: bytes, content_type: str, *headers: tuple[str, str]) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers:
            self.send_header(name, value)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, code: int, payload: Any) -> None:
        # Browsers can send half an emoji. It must not cost anybody the whole answer.
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8", "replace")
        self._send_body(code, body, "application/json; charset=utf-8")

    def _read_json(self) -> dict[str, Any]:
        data = read_json(self.body.decode("utf-8") or "{}")
        if not isinstance(data, dict):
            raise ValueError("Bir JSON nesnesi gerekli.")
        return data


def read_json(text: str | bytes) -> Any:
    """What somebody else has written: a browser, another city. ValueError if it could not be passed on.

    Python would also take NaN and 1e999, which no browser can read, and lists so deep in each other that it cannot
    write them again.
    """
    try:
        data = json.loads(text, parse_float=_finite, parse_constant=_finite)
    except RecursionError:
        raise ValueError("JSON çok derin iç içe.") from None
    boxes = [data] if isinstance(data, (dict, list)) else []
    for _ in range(MOST_NESTED):
        boxes = [part for box in boxes for part in (box.values() if isinstance(box, dict) else box) if isinstance(part, (dict, list))]
        if not boxes:
            return data
    raise ValueError("JSON çok derin iç içe.")


def _finite(text: str) -> float:
    number = float(text)
    if not math.isfinite(number):
        raise ValueError(f"'{text[:20]}' kullanılabilir bir sayı değil.")
    return number


class DistraHTTPServer(ThreadingHTTPServer):
    """One thread for each connection."""

    daemon_threads = True
    request_queue_size = 128  # a page asks for a lot of small files at the same moment
    allow_reuse_address = os.name == "posix"  # on Windows two programs could listen on one port, and nobody would notice

    def __init__(self, address: tuple[str, int], handler: type[DistraRequestHandler], kernel: Any) -> None:
        self.kernel = kernel
        self._open: set[Any] = set()
        self._changed = threading.Condition()
        super().__init__(address, handler)

    def process_request(self, request: Any, client_address: Any) -> None:
        with self._changed:
            self._open.add(request)
        super().process_request(request, client_address)

    def shutdown_request(self, request: Any) -> None:
        super().shutdown_request(request)
        with self._changed:
            self._open.discard(request)
            self._changed.notify_all()

    def handle_error(self, request: Any, client_address: Any) -> None:
        level = logging.DEBUG if isinstance(sys.exc_info()[1], OSError) else logging.ERROR
        HTTP_LOGGER.log(level, "Connection failed", exc_info=True)

    def end_connections(self, seconds: float = 2.0) -> None:
        """Take no more requests from the open connections, and give the last answers a moment."""
        with self._changed:
            self._shut(socket.SHUT_RD)
            if not self._changed.wait_for(lambda: not self._open, seconds):
                self._shut(socket.SHUT_RDWR)  # slow answers; on Windows also who still waits for a request, nothing else wakes them

    def _shut(self, how: int) -> None:
        for connection in self._open:
            with contextlib.suppress(OSError):  # it has just ended
                connection.shutdown(how)


class DistraServer:
    """`distra gui` or `distra serve`: a world, its live state and the way to them."""

    def __init__(self, kernel: Any, hub: Any, host: str, port: int, handler: type[DistraRequestHandler]) -> None:
        self.kernel = kernel
        self.realtime_hub = hub
        self.httpd = DistraHTTPServer((host, port), handler, kernel)
        self.host, self.port = self.httpd.server_address[:2]

    def start_background(self) -> None:
        self.realtime_hub.attach(self.kernel)
        threading.Thread(target=self._serve, daemon=True).start()

    def serve_forever(self) -> None:
        self.realtime_hub.attach(self.kernel)
        self._serve()

    def _serve(self) -> None:
        self.httpd.serve_forever(poll_interval=0.1)  # so long can `stop` take to be noticed

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.realtime_hub.detach()  # says goodbye on the event streams
        self.httpd.end_connections()


# ----------------------------------------------------------------------
# UTF-8 standard streams (#37)
# ----------------------------------------------------------------------
def ensure_utf8_stdio(streams: tuple[TextIO, ...] | None = None) -> None:
    """Reconfigure text streams to UTF-8 so Turkish output never crashes.

    On Windows a redirected or legacy console stream may use cp1252, where
    characters such as 'ş' or 'ğ' raise UnicodeEncodeError. Streams that
    cannot be reconfigured (e.g. test doubles) are left untouched.
    """
    targets = streams if streams is not None else (sys.stdout, sys.stderr)
    for stream in targets:
        if stream is None:
            continue
        encoding = (getattr(stream, "encoding", None) or "").lower().replace("_", "-")
        if encoding in ("utf-8", "utf8"):
            continue
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):  # pragma: no cover - closed/detached stream
            continue


# ----------------------------------------------------------------------
# Secure defaults for networked servers (#38)
# ----------------------------------------------------------------------
def is_loopback_host(host: str) -> bool:
    """True when `host` only accepts connections from this machine."""
    value = (host or "").strip().strip("[]").lower()
    if not value:
        return False
    if value in LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(value).is_loopback
    except ValueError:
        return False


def resolve_strict_acl(
    *,
    command: str | None,
    host: str | None,
    strict: bool,
    no_strict: bool,
) -> tuple[bool, str | None]:
    """Decide whether ACL enforcement is on, plus an optional warning.

    Servers (`gui`, `serve`) bound to a non-loopback address enable strict
    ACL automatically. `--no-strict` turns it off explicitly, with a warning.
    """
    if strict and no_strict:
        raise ValueError("--strict ve --no-strict birlikte kullanılamaz.")
    if strict:
        return True, None
    networked = command in ("gui", "serve") and host is not None and not is_loopback_host(host)
    if not networked:
        return False, None
    if no_strict:
        return False, (
            f"UYARI: sunucu ağa açık bir adrese ({host}) bağlanıyor ve yetki kontrolü "
            "--no-strict ile kapatıldı. Ağdaki herkes yetkisiz okuma/yazma yapabilir."
        )
    return True, (
        f"Bilgi: sunucu ağa açık bir adrese ({host}) bağlandığı için zorunlu yetki "
        "kontrolü (strict ACL) otomatik olarak açıldı. Kapatmak için --no-strict."
    )


# ----------------------------------------------------------------------
# Logging (#39)
# ----------------------------------------------------------------------
def resolve_log_level(cli_value: str | None = None) -> str:
    value = (cli_value or os.environ.get("DISTRA_LOG_LEVEL") or DEFAULT_LOG_LEVEL).strip().lower()
    if value not in LOG_LEVELS:
        raise ValueError(
            f"Geçersiz log seviyesi: {value!r}. Seçenekler: {', '.join(LOG_LEVELS)}"
        )
    return value


def configure_logging(level: str, stream: TextIO | None = None) -> None:
    """Configure the `distra` logger tree once (idempotent)."""
    root = logging.getLogger("distra")
    root.setLevel(getattr(logging, level.upper()))
    if not any(getattr(h, "_distra_handler", False) for h in root.handlers):
        handler = logging.StreamHandler(stream or sys.stderr)
        handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s", "%Y-%m-%dT%H:%M:%S")
        )
        handler._distra_handler = True  # type: ignore[attr-defined]
        root.addHandler(handler)
    root.propagate = False


def log_request(server: str, method: str, raw_path: str, status: int | str, client: str) -> None:
    """Log one HTTP request without query strings (tokens may live there)."""
    path = (raw_path or "").split("?", 1)[0].split("#", 1)[0]
    usual = status in (200, 304) and (path.endswith(FREQUENT_REQUESTS) or path.startswith(FILES))
    level = logging.DEBUG if usual else logging.INFO
    HTTP_LOGGER.log(level, "%s %s %s %s %s", server, client, method, path, status)


# ----------------------------------------------------------------------
# Health / readiness (#39)
# ----------------------------------------------------------------------
def health_payload(service: str) -> dict[str, Any]:
    return {
        "status": "ok",
        "service": service,
        "version": __version__,
        "uptime_s": round(time.time() - _STARTED_AT, 1),
    }


def readiness_payload(kernel: Any, service: str) -> tuple[int, dict[str, Any]]:
    """Return (HTTP status, payload); 503 when the registry is unreachable."""
    try:
        kernel.list_children(None)
    except Exception as exc:  # noqa: BLE001 - any failure means not ready
        return 503, {
            "status": "unavailable",
            "service": service,
            "checks": {"registry": "error"},
            "error": type(exc).__name__,
        }
    return 200, {"status": "ready", "service": service, "checks": {"registry": "ok"}}
