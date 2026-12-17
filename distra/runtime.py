"""Process-level runtime helpers shared by the CLI and the HTTP servers.

* UTF-8 safe standard streams (Windows cp1252 consoles, redirected pipes).
* Secure defaults when a server is bound to a non-loopback address.
* Logging configuration and request logging that never records secrets.
* Health (`/healthz`) and readiness (`/readyz`) payloads.
"""

from __future__ import annotations

import ipaddress
import logging
import os
import sys
import time
from http.server import BaseHTTPRequestHandler
from typing import Any, TextIO

from . import __version__

LOG_LEVELS = ("error", "warning", "info", "debug")
DEFAULT_LOG_LEVEL = "info"

HTTP_LOGGER = logging.getLogger("distra.http")
_STARTED_AT = time.time()

LOOPBACK_NAMES = {"localhost", "localhost.localdomain", "ip6-localhost"}


class DistraRequestHandler(BaseHTTPRequestHandler):
    """Treat a disconnected client as the end of its HTTP session."""

    def handle(self) -> None:
        try:
            super().handle()
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            self.close_connection = True
            HTTP_LOGGER.debug("Client disconnected", exc_info=True)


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
    if not HTTP_LOGGER.isEnabledFor(logging.INFO):
        return
    path = (raw_path or "").split("?", 1)[0].split("#", 1)[0]
    HTTP_LOGGER.info("%s %s %s %s %s", server, client, method, path, status)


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
