"""Journeys to other cities: the routes, the way there and back, and everything that is done in the visited city."""

from __future__ import annotations

import contextlib
import logging
import math
import re
import threading
import time
import weakref
from collections.abc import Callable
from datetime import UTC, datetime
from http.client import HTTPResponse
from pathlib import Path
from typing import Any, TypeVar

from .kernel import DistraKernel
from .network import DistraNetClient, NetworkAuth, NetworkError
from .ontology import NodeType
from .realtime import _number
from .records import read_text, write_json
from .runtime import read_json
from .visit_link import KEEP, HostLink

LOGGER = logging.getLogger("distra.travel")

T = TypeVar("T")
RENEW_SECONDS = 900.0  # so long before its end the token of a visit is renewed
BOARD_SECONDS = 5.0  # so long the board of departures waits for the cities on it

VEHICLE_TYPES: dict[str, dict[str, Any]] = {
    "otobus": {
        "id": "otobus",
        "name": "Şehirlerarası Otobüs",
        "icon": "🚌",
        "mode": "kara",
        "duration_ms": 1800,
    },
    "gemi": {
        "id": "gemi",
        "name": "Kıtalararası Gemi",
        "icon": "⛴️",
        "mode": "deniz",
        "duration_ms": 2400,
    },
}


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", value.strip().lower()).strip("-")
    return slug or "rota"


def _routes_path(kernel: DistraKernel) -> Path:
    return kernel.root_dir / "transit_routes.json"


def _travel_state_path(kernel: DistraKernel) -> Path:
    return kernel.root_dir / "travel_state.json"


def _read_json(path: Path, default: Any) -> Any:
    try:
        return read_json(read_text(path))
    except (OSError, ValueError):
        return default


def _normalize_endpoint(endpoint: str) -> str:
    clean = (endpoint or "").strip().rstrip("/")
    if not clean:
        raise ValueError("Hedef endpoint adresi boş olamaz.")
    if not (clean.startswith("http://") or clean.startswith("https://")):
        clean = f"http://{clean}"
    return clean


def _origin_summary(kernel: DistraKernel) -> dict[str, Any]:
    ulke = kernel.home_country()
    arazi = next(iter(kernel.list_children(ulke.id, NodeType.ARAZI)), None) if ulke else None
    conn = kernel._connect_readonly()
    try:
        active_sessions = conn.execute(
            "SELECT COUNT(*) AS cnt FROM sessions WHERE status = 'active'"
        ).fetchone()
    finally:
        conn.close()
    return {
        "ulke": ulke.name if ulke else "local",
        "arazi": arazi.name if arazi else "disk0",
        "active_session_count": int(active_sessions["cnt"]) if active_sessions else 0,
    }


def load_routes(kernel: DistraKernel) -> list[dict[str, Any]]:
    data = _read_json(_routes_path(kernel), {"routes": []})
    routes = data.get("routes", []) if isinstance(data, dict) else []
    return list(routes)


def save_routes(kernel: DistraKernel, routes: list[dict[str, Any]]) -> None:
    write_json(_routes_path(kernel), {"routes": routes})


def add_route(
    kernel: DistraKernel,
    *,
    name: str,
    endpoint: str,
    vehicle: str = "otobus",
    to_ulke: str = "",
    to_arazi: str = "",
    target_bina: str = "",
    target_oda: str = "",
    route_id: str | None = None,
) -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Rota adı boş olamaz.")
    if vehicle not in VEHICLE_TYPES:
        raise ValueError(f"Geçersiz taşıt türü '{vehicle}'. İzin verilenler: {', '.join(VEHICLE_TYPES)}")
    clean_endpoint = _normalize_endpoint(endpoint)

    routes = load_routes(kernel)
    rid = _slugify(route_id or clean_name)
    existing_ids = {r["id"] for r in routes}
    if route_id is None and rid in existing_ids:
        idx = 2
        while f"{rid}-{idx}" in existing_ids:
            idx += 1
        rid = f"{rid}-{idx}"

    origin = _origin_summary(kernel)
    route = {
        "id": rid,
        "name": clean_name,
        "endpoint": clean_endpoint,
        "vehicle": vehicle,
        "from_ulke": origin["ulke"],
        "from_arazi": origin["arazi"],
        "to_ulke": (to_ulke or "").strip(),
        "to_arazi": (to_arazi or "").strip(),
        "target_bina": (target_bina or "").strip(),
        "target_oda": (target_oda or "").strip(),
        "created_at": _now_iso(),
    }
    routes = [r for r in routes if r["id"] != rid]
    routes.append(route)
    save_routes(kernel, routes)
    return route


def delete_route(kernel: DistraKernel, route_id: str) -> bool:
    routes = load_routes(kernel)
    kept = [r for r in routes if r["id"] != route_id]
    if len(kept) == len(routes):
        return False
    save_routes(kernel, kept)
    return True


def probe_route(endpoint: str, *, timeout: float = 2.5) -> dict[str, Any]:
    """Is the city there, and what can be visited in it?"""
    try:
        with contextlib.closing(HostLink(_normalize_endpoint(endpoint), keep=1)) as link:
            city = DistraNetClient(endpoint, timeout=timeout, link=link)
            answer = {"online": True, "status": "online", "identity": city.identity(), "places": []}
            with contextlib.suppress(NetworkError):
                answer["places"] = city.public_places()
            return answer
    except (NetworkError, ValueError) as exc:
        return _offline(str(exc))


def _offline(error: str) -> dict[str, Any]:
    return {"online": False, "status": "offline", "error": error, "places": []}


def list_routes_with_status(kernel: DistraKernel, *, check_status: bool = True) -> list[dict[str, Any]]:
    routes = [
        {**route, "vehicle_info": VEHICLE_TYPES.get(route.get("vehicle", "otobus"), VEHICLE_TYPES["otobus"])}
        for route in load_routes(kernel)
    ]
    if check_status:
        for route, probe in zip(routes, _probe_all([route["endpoint"] for route in routes]), strict=True):
            route["probe"] = probe
    return routes


def _probe_all(endpoints: list[str]) -> list[dict[str, Any]]:
    """Ask all cities at once. Whatever one of them does, it costs only its own line on the board."""
    answers: dict[int, dict[str, Any]] = {}

    def ask(line: int, endpoint: str) -> None:
        answers[line] = probe_route(endpoint)

    threads = [threading.Thread(target=ask, args=(line, endpoint), daemon=True) for line, endpoint in enumerate(endpoints)]
    end = time.monotonic() + BOARD_SECONDS
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(max(0.0, end - time.monotonic()))
    return [answers.get(line) or _offline("Şehir zamanında yanıt vermedi.") for line in range(len(endpoints))]


def get_travel_state(kernel: DistraKernel) -> dict[str, Any]:
    default_state: dict[str, Any] = {
        "active": False,
        "travel_status": "home",
        "route_id": None,
        "route_name": None,
        "endpoint": None,
        "vehicle": None,
        "actor": None,
        "token": None,
        "remote_identity": None,
        "remote_bina": None,
        "remote_oda": None,
        "remote_session": None,
        "origin_preserved": True,
    }
    state = _read_json(_travel_state_path(kernel), default_state)
    if not isinstance(state, dict):
        state = dict(default_state)
    state["origin"] = _origin_summary(kernel)
    return state


def embark_travel(
    kernel: DistraKernel,
    route_id: str,
    *,
    actor: str,
    vehicle: str | None = None,
    target_bina: str = "",
    target_oda: str = "",
    timeout: float = 3.0,
) -> dict[str, Any]:
    routes = load_routes(kernel)
    route = next((r for r in routes if r["id"] == route_id), None)
    if not route:
        raise ValueError(f"Transit rotası bulunamadı: {route_id}")

    chosen_vehicle = vehicle or route.get("vehicle") or "otobus"
    if chosen_vehicle not in VEHICLE_TYPES:
        raise ValueError(f"Geçersiz taşıt türü: {chosen_vehicle}")

    bina_sel = (target_bina or route.get("target_bina") or "").strip()
    oda_sel = (target_oda or route.get("target_oda") or "").strip()
    origin = _origin_summary(kernel)
    before = get_travel_state(kernel)

    link = HostLink(route["endpoint"], keep=KEEP)
    client = DistraNetClient(route["endpoint"], timeout=timeout, link=link)
    try:
        admission = introduce(kernel, client, actor, target_bina=bina_sel or None, target_oda=oda_sel or None)
        name = admission.get("actor") or actor  # somebody else may have the name of the traveller there
        arrival = client.travel_arrive(
            actor=name,
            vehicle=chosen_vehicle,
            target_bina=bina_sel,
            target_oda=oda_sel,
            origin_ulke=origin["ulke"],
            origin_arazi=origin["arazi"],
        )
    except NetworkError as exc:
        link.close()
        return {
            "ok": False,
            "travel_status": "denied" if exc.status_code in (401, 403) else "offline",
            "status_code": exc.status_code,
            "error": exc.words,
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": before,
        }

    new_state = {
        "active": True,
        "travel_status": "arrived",
        "route_id": route["id"],
        "route_name": route["name"],
        "endpoint": route["endpoint"],
        "vehicle": chosen_vehicle,
        "actor": name,
        "name_at_home": actor,
        "token": client.token,
        "token_expires": _expiry(admission),
        "remote_identity": arrival.get("identity") or {},
        "remote_bina": arrival["bina"],
        "remote_oda": arrival["oda"],
        "remote_session": arrival.get("session"),
        "arrived_at": _now_iso(),
        "origin_preserved": True,
    }
    _begin_visit(kernel, new_state, link)
    if before.get("active") and (before.get("endpoint"), before.get("actor")) != (route["endpoint"], name):
        _say_goodbye(before, timeout)
    return {
        "ok": True,
        "travel_status": "arrived",
        "origin_preserved": True,
        "vehicle": chosen_vehicle,
        "vehicle_info": VEHICLE_TYPES[chosen_vehicle],
        "state": {**new_state, "origin": origin},
    }


def introduce(kernel: DistraKernel, client: DistraNetClient, actor: str, **target: str | None) -> dict[str, Any]:
    """Ask a host for a token. It hears where the visitor comes from, so that it knows them again the next time."""
    origin = _origin_summary(kernel)
    return client.request_visitor_token(actor, origin_land=f"{origin['ulke']}/{origin['arazi']}",
                                        traveller=NetworkAuth(kernel.root_dir).traveller_id(), **target)


def _expiry(answer: dict[str, Any]) -> float | None:
    """When a token ends on the clock of this computer; hosts of version 1.3 do not tell."""
    seconds = _number(answer.get("expires_in"))
    return time.time() + seconds if seconds else None


def _say_goodbye(state: dict[str, Any], timeout: float, link: HostLink | None = None) -> threading.Thread:
    """Tell the city of this visit that the traveller has left.

    Without news it finds out by itself after some seconds. So nobody has to wait until it knows, and whatever it
    answers does not matter.
    """

    def depart() -> None:
        try:
            city = DistraNetClient(state["endpoint"], token=state.get("token"), timeout=timeout, link=link)
            city.travel_depart(actor=state.get("actor") or "guest", oda_id=(state.get("remote_oda") or {}).get("id"))
        except NetworkError:
            pass
        except Exception:
            LOGGER.exception("The goodbye to %s failed", state.get("endpoint"))

    thread = threading.Thread(target=depart, name="distra-goodbye", daemon=True)
    thread.start()
    return thread


def return_from_travel(kernel: DistraKernel, *, timeout: float = 2.5) -> dict[str, Any]:
    before = get_travel_state(kernel)
    new_state = {
        "active": False,
        "travel_status": "home",
        "route_id": None,
        "route_name": None,
        "endpoint": None,
        "vehicle": None,
        "actor": None,
        "token": None,
        "remote_identity": None,
        "remote_bina": None,
        "remote_oda": None,
        "remote_session": None,
        "returned_at": _now_iso(),
        "origin_preserved": True,
    }
    with _visits_lock:
        write_json(_travel_state_path(kernel), new_state)  # first of all: no city can keep its visitors
        visit = _visits.pop(kernel, None)
    if before.get("active"):
        # Who sets out again at once must not be sent away by a goodbye that arrives late.
        _say_goodbye(before, timeout, visit.link if visit is not None else None).join(timeout)
    if visit is not None:
        visit.link.close()
    return {
        "ok": True,
        "travel_status": "home",
        "origin_preserved": True,
        "state": {**new_state, "origin": _origin_summary(kernel)},
    }


# ---------------------------------------------------------------------- the current visit
class _Visit:
    """What `travel_state.json` says, the line to the host, and how the city looked last."""

    def __init__(self, link: HostLink, state: dict[str, Any], file: tuple[int, ...] | None) -> None:
        self.link = link
        self.city: dict[str, Any] | None = None
        self.know(state, file)

    def know(self, state: dict[str, Any], file: tuple[int, ...] | None) -> None:
        self.state = state
        self.file = file  # from which the state comes; another program may write a new one
        ends = state.get("token_expires")
        self.renew_at = max(ends - RENEW_SECONDS, time.time() + 60) if ends else math.inf

    def client(self, timeout: float) -> DistraNetClient:
        return DistraNetClient(self.state["endpoint"], token=self.state.get("token"), timeout=timeout, link=self.link)


_visits: weakref.WeakKeyDictionary[DistraKernel, _Visit] = weakref.WeakKeyDictionary()
_visits_lock = threading.Lock()


def _identify(path: Path) -> tuple[int, ...] | None:
    try:
        info = path.stat()
    except OSError:
        return None
    return info.st_ino, info.st_mtime_ns, info.st_size


def _begin_visit(kernel: DistraKernel, state: dict[str, Any], link: HostLink) -> None:
    """Write down where the traveller is now, and talk to that city from now on."""
    path = _travel_state_path(kernel)
    with _visits_lock:
        before = _visits.get(kernel)
        write_json(path, state)
        _visits[kernel] = _Visit(link, state, _identify(path))
    if before is not None:
        before.link.close()


def hang_up(kernel: DistraKernel) -> None:
    """End the line to the visited city. If the visit goes on, the next request opens a new one."""
    with _visits_lock:
        visit = _visits.pop(kernel, None)
    if visit is not None:
        visit.link.close()


def _current_visit(kernel: DistraKernel) -> _Visit:
    """Every step of a visitor asks for it, so the file is only read when it is a new one."""
    path = _travel_state_path(kernel)
    file = _identify(path)
    with _visits_lock:
        visit = _visits.get(kernel)
        if visit is None or visit.file != file:
            if visit is not None:
                _visits.pop(kernel).link.close()
            state = _read_json(path, None)
            if not isinstance(state, dict) or not state.get("active") or not state.get("endpoint"):
                raise ValueError("Aktif bir uzak ziyaret yolculuğu yok.")
            visit = _visits[kernel] = _Visit(HostLink(state["endpoint"], keep=KEEP), state, file)
        if time.time() >= visit.renew_at:
            visit.renew_at = time.time() + 60  # not again before that, also if it fails
            threading.Thread(target=_renew, args=(kernel, visit), daemon=True).start()
        return visit


def _renew(kernel: DistraKernel, visit: _Visit) -> None:
    """Get a new token before the old one ends, while the visitor walks on."""
    try:
        answer = visit.client(4.0).renew_visitor_token()
        _take_token(kernel, visit, answer)
        ends = _expiry(answer)
        if ends and ends <= time.time() + RENEW_SECONDS:  # one visit does not go on for ever, but the next can begin
            _take_token(kernel, visit, _introduce_again(kernel, visit))
    except NetworkError:
        pass  # there is time for another try, and if all of them fail, `_there` begins anew


def _introduce_again(kernel: DistraKernel, visit: _Visit) -> dict[str, Any]:
    name = str(visit.state.get("name_at_home") or visit.state.get("actor") or "")  # version 1.3 only knew the second one
    building = (visit.state.get("remote_bina") or {}).get("id")
    return introduce(kernel, visit.client(4.0), name, target_building_id=building)


def _take_token(kernel: DistraKernel, visit: _Visit, answer: dict[str, Any]) -> None:
    path = _travel_state_path(kernel)
    with _visits_lock:
        if _visits.get(kernel) is visit and visit.file == _identify(path):  # still the same visit
            state = {**visit.state, "token": answer["token"], "token_expires": _expiry(answer)}
            state["actor"] = answer.get("actor") or state["actor"]
            write_json(path, state)
            visit.know(state, _identify(path))


def _there(kernel: DistraKernel, timeout: float, action: Callable[[DistraNetClient], T]) -> T:
    """Do something in the visited city. After a night with the computer asleep, the token is too old: begin anew."""
    try:
        return action(visit_client(kernel, timeout=timeout))
    except NetworkError as exc:
        if exc.status_code != 401:
            raise
    visit = _current_visit(kernel)
    _take_token(kernel, visit, _introduce_again(kernel, visit))
    return action(visit_client(kernel, timeout=timeout))


def visit_client(kernel: DistraKernel, *, timeout: float = 4.0) -> DistraNetClient:
    """The way to the land being visited."""
    return _current_visit(kernel).client(timeout)


def remote_stream(kernel: DistraKernel, path: str, *, timeout: float = 4.0) -> HTTPResponse:
    """An event stream of the visited city; the caller closes it."""
    return _there(kernel, timeout, lambda city: city.open_stream(path))


def remote_ls(kernel: DistraKernel, path: str = "/", *, timeout: float = 3.0) -> dict[str, Any]:
    clean_path = path or "/"
    return _there(kernel, timeout, lambda city: city.listing(clean_path))


def remote_world_map(kernel: DistraKernel, *, timeout: float = 3.0) -> dict[str, Any]:
    """The visited city; while it cannot be reached, as it was the last time, so that the visitor stays there."""
    visit = _current_visit(kernel)
    try:
        visit.city = _there(kernel, timeout, DistraNetClient.world_map)
    except NetworkError as exc:
        if exc.status_code is not None or visit.city is None:
            raise
    return visit.city


def remote_presence(kernel: DistraKernel, *, timeout: float = 3.0) -> dict[str, Any]:
    """Live people per room in the land currently being visited."""
    return _there(kernel, timeout, DistraNetClient.presence)


def remote_move_presence(kernel: DistraKernel, room_id: str | None, *, timeout: float = 3.0) -> dict[str, Any]:
    """Tell the visited land which room our visitor is walking in (``None`` = outdoors)."""
    return _there(kernel, timeout, lambda city: city.move_presence(room_id))


def remote_desk_terminal(kernel: DistraKernel, node_id: str, cmd: str, *, name: str = "", new: bool = False,
                         timeout: float = 5.0) -> dict[str, Any]:
    """Run a restricted desk-terminal command on a desk in the visited land."""
    return _there(kernel, timeout, lambda city: city.desk_terminal(node_id, cmd, name=name, new=new))
