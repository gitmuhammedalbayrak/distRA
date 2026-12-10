from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .kernel import DistraKernel
from .network import DistraNetClient, NetworkAuthError, NetworkError
from .ontology import NodeType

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
    return datetime.now(timezone.utc).isoformat()


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", value.strip().lower()).strip("-")
    return slug or "rota"


def _routes_path(kernel: DistraKernel) -> Path:
    return kernel.root_dir / "transit_routes.json"


def _travel_state_path(kernel: DistraKernel) -> Path:
    return kernel.root_dir / "travel_state.json"


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def _write_json(path: Path, data: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _normalize_endpoint(endpoint: str) -> str:
    clean = (endpoint or "").strip().rstrip("/")
    if not clean:
        raise ValueError("Hedef endpoint adresi boş olamaz.")
    if not (clean.startswith("http://") or clean.startswith("https://")):
        clean = f"http://{clean}"
    return clean


def _origin_summary(kernel: DistraKernel) -> dict[str, Any]:
    ulke = next(iter(kernel.list_children(None, NodeType.ULKE)), None)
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
    _write_json(_routes_path(kernel), {"routes": routes})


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
    try:
        client = DistraNetClient(_normalize_endpoint(endpoint), timeout=timeout)
        identity = client.identity()
        places: list[dict[str, Any]] = []
        try:
            places = list(client.public_places())
        except Exception:
            places = []
        return {
            "online": True,
            "status": "online",
            "identity": identity,
            "places": places,
        }
    except Exception as exc:
        return {
            "online": False,
            "status": "offline",
            "error": str(exc),
            "places": [],
        }


def list_routes_with_status(kernel: DistraKernel, *, check_status: bool = True) -> list[dict[str, Any]]:
    routes = load_routes(kernel)
    enriched: list[dict[str, Any]] = []
    for route in routes:
        item = dict(route)
        item["vehicle_info"] = VEHICLE_TYPES.get(route.get("vehicle", "otobus"), VEHICLE_TYPES["otobus"])
        if check_status:
            item["probe"] = probe_route(route["endpoint"])
        enriched.append(item)
    return enriched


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
    current_state = get_travel_state(kernel)

    client = DistraNetClient(route["endpoint"], timeout=timeout)
    try:
        token_resp = client.request_visitor_token(
            actor,
            origin_land=f"{origin['ulke']}/{origin['arazi']}",
            target_bina=bina_sel or None,
            target_oda=oda_sel or None,
        )
    except NetworkAuthError as exc:
        return {
            "ok": False,
            "travel_status": "denied",
            "status_code": exc.status_code,
            "error": str(exc),
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": current_state,
        }
    except NetworkError as exc:
        status_kind = "denied" if exc.status_code in (401, 403) else "offline"
        return {
            "ok": False,
            "travel_status": status_kind,
            "status_code": exc.status_code,
            "error": str(exc),
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": current_state,
        }
    except Exception as exc:
        return {
            "ok": False,
            "travel_status": "offline",
            "status_code": None,
            "error": str(exc),
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": current_state,
        }

    token = token_resp.get("token")
    authed_client = DistraNetClient(route["endpoint"], token=token, timeout=timeout)
    try:
        arrive_res = authed_client.travel_arrive(
            actor=actor,
            vehicle=chosen_vehicle,
            target_bina=bina_sel,
            target_oda=oda_sel,
            origin_ulke=origin["ulke"],
            origin_arazi=origin["arazi"],
        )
    except NetworkAuthError as exc:
        return {
            "ok": False,
            "travel_status": "denied",
            "status_code": exc.status_code,
            "error": str(exc),
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": current_state,
        }
    except NetworkError as exc:
        status_kind = "denied" if exc.status_code in (401, 403) else "offline"
        return {
            "ok": False,
            "travel_status": status_kind,
            "status_code": exc.status_code,
            "error": str(exc),
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": current_state,
        }
    except Exception as exc:
        return {
            "ok": False,
            "travel_status": "offline",
            "status_code": None,
            "error": str(exc),
            "origin_preserved": True,
            "vehicle": chosen_vehicle,
            "state": current_state,
        }

    new_state = {
        "active": True,
        "travel_status": "arrived",
        "route_id": route["id"],
        "route_name": route["name"],
        "endpoint": route["endpoint"],
        "vehicle": chosen_vehicle,
        "actor": actor,
        "token": token,
        "remote_identity": arrive_res.get("identity") or {},
        "remote_bina": arrive_res.get("bina"),
        "remote_oda": arrive_res.get("oda"),
        "remote_session": arrive_res.get("session"),
        "arrived_at": _now_iso(),
        "origin_preserved": True,
    }
    _write_json(_travel_state_path(kernel), new_state)
    new_state["origin"] = origin
    return {
        "ok": True,
        "travel_status": "arrived",
        "origin_preserved": True,
        "vehicle": chosen_vehicle,
        "vehicle_info": VEHICLE_TYPES[chosen_vehicle],
        "state": new_state,
    }


def return_from_travel(kernel: DistraKernel, *, timeout: float = 2.5) -> dict[str, Any]:
    state = get_travel_state(kernel)
    if state.get("active") and state.get("endpoint"):
        try:
            client = DistraNetClient(state["endpoint"], token=state.get("token"), timeout=timeout)
            oda_id = (state.get("remote_oda") or {}).get("id")
            client.travel_depart(actor=state.get("actor") or "guest", oda_id=oda_id)
        except Exception:
            pass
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
    _write_json(_travel_state_path(kernel), new_state)
    new_state["origin"] = _origin_summary(kernel)
    return {
        "ok": True,
        "travel_status": "home",
        "origin_preserved": True,
        "state": new_state,
    }


def remote_ls(kernel: DistraKernel, path: str = "/", *, timeout: float = 3.0) -> dict[str, Any]:
    state = get_travel_state(kernel)
    if not state.get("active") or not state.get("endpoint"):
        raise ValueError("Aktif bir uzak ziyaret yolculuğu yok.")
    client = DistraNetClient(state["endpoint"], token=state.get("token"), timeout=timeout)
    clean_path = path or "/"
    items = client.ls(clean_path)
    return {"path": clean_path, "items": items}


def _active_visit_client(kernel: DistraKernel, *, timeout: float) -> DistraNetClient:
    state = get_travel_state(kernel)
    if not state.get("active") or not state.get("endpoint"):
        raise ValueError("Aktif bir uzak ziyaret yolculuğu yok.")
    return DistraNetClient(state["endpoint"], token=state.get("token"), timeout=timeout)


def remote_world_map(kernel: DistraKernel, *, timeout: float = 3.0) -> dict[str, Any]:
    return _active_visit_client(kernel, timeout=timeout).world_map()


def remote_presence(kernel: DistraKernel, *, timeout: float = 3.0) -> dict[str, Any]:
    """Live people per room in the land currently being visited."""
    return _active_visit_client(kernel, timeout=timeout).presence()


def remote_move_presence(kernel: DistraKernel, room_id: str | None, *, timeout: float = 3.0) -> dict[str, Any]:
    """Tell the visited land which room our visitor is walking in (``None`` = outdoors)."""
    return _active_visit_client(kernel, timeout=timeout).move_presence(room_id)


def remote_desk_terminal(kernel: DistraKernel, node_id: str, cmd: str, *, timeout: float = 5.0) -> dict[str, Any]:
    """Run a restricted desk-terminal command on a desk in the visited land."""
    return _active_visit_client(kernel, timeout=timeout).desk_terminal(node_id, cmd)
