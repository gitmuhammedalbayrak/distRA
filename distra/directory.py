"""On-demand discovery of public venues along configured transit routes."""

from concurrent.futures import ThreadPoolExecutor
from typing import Any
from urllib.parse import urlsplit

from .kernel import DistraKernel
from .network import DistraNetClient
from .travel import load_routes


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _discover(route: dict[str, Any], actor: str) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "route_id": _text(route.get("id")),
        "route_name": _text(route.get("name")),
        "status": "unavailable",
        "places": [],
    }
    try:
        endpoint = _text(route.get("endpoint"))
        url = urlsplit(endpoint)
        if url.scheme not in ("http", "https") or not url.hostname:
            return entry
        if url.username is not None or url.query or url.fragment:
            return entry
        places = DistraNetClient(endpoint, timeout=2.5).public_places(actor=actor)
        if not isinstance(places, list):
            return entry
        entry["places"] = [
            {key: _text(place.get(key)) for key in ("id", "name", "title", "kind", "access")}
            for place in places
            if isinstance(place, dict) and place.get("access") in ("open", "invited") and _text(place.get("id"))
        ]
        entry["status"] = "online"
    except Exception:
        # Client exceptions may contain the full endpoint or arbitrary remote response text.
        return entry
    return entry


def directory(kernel: DistraKernel, *, actor: str) -> list[dict[str, Any]]:
    """Return one sanitized entry per configured route, preserving route order."""
    routes = [route for route in load_routes(kernel) if isinstance(route, dict)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(lambda route: _discover(route, actor), routes))
