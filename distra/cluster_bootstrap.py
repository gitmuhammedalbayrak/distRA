"""One-process distRA city node for containers and Kubernetes (#33).

``python3 -m distra.cluster_bootstrap`` creates a starter world at the first start
(country, land, principality, palace, a café and a library with a sample book), adds
transit routes to peer cities, then runs the federation server (`serve`) and the
GUI server (`gui`) in the same process.

Configuration (environment variables):

==========================  =====================================================
DISTRA_ROOT                 world directory (default ``/data/world``)
DISTRA_ULKE / _ARAZI        country and land names (default ``turkiye`` / ``istanbul``)
DISTRA_BEYLIK / _EGEMEN     principality and sovereign (default ``istanbul`` / ``egemen``)
DISTRA_KAFE / _KUTUPHANE    venue names (default ``kafe`` / ``kutuphane``)
DISTRA_PEERS                ``;``-separated ``ad|endpoint|ulke|arazi[|tasit]`` routes
DISTRA_NET_HOST / _PORT     federation bind (default ``0.0.0.0:7474``, strict ACL)
DISTRA_GUI_HOST / _PORT     GUI bind (default ``127.0.0.1:8484``)
DISTRA_GUI_TOKEN            required for a non-loopback GUI bind
DISTRA_NO_GUI=1             run the federation server only
==========================  =====================================================
"""

from __future__ import annotations

import os
import signal
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .furnishing import furnish
from .gui import DistraGUIServer
from .kernel import DistraKernel
from .network import DistraNetServer
from .ontology import NodeType
from .public_spaces import create_cafe_venue, create_library_venue, publish_book
from .realtime import RoomRealtimeHub
from .runtime import configure_logging, ensure_utf8_stdio, is_loopback_host, resolve_log_level
from .travel import VEHICLE_TYPES, add_route, load_routes
from .village import all_or_nothing

SAMPLE_BOOK_NAME = "distRA-Rehberi.txt"
SAMPLE_BOOK_TEXT = (
    "distRA Şehir Rehberi\n\n"
    "Bu kitap, şehir düğümü ilk kurulduğunda kütüphaneye konur.\n"
    "Kafeye uğrayabilir, otobüs durağından komşu şehirlere seyahat edebilir,\n"
    "ziyaret ettiğiniz şehirde kısıtlı masa terminalini kullanabilirsiniz.\n"
)


class BootstrapConfigError(ValueError):
    """Raised when the environment describes an unsafe or invalid node."""


def parse_peers(spec: str) -> list[dict[str, str]]:
    """Parse ``DISTRA_PEERS``: ``ad|endpoint|ulke|arazi[|tasit]`` separated by ``;``."""
    peers: list[dict[str, str]] = []
    for raw in (spec or "").split(";"):
        raw = raw.strip()
        if not raw:
            continue
        parts = [p.strip() for p in raw.split("|")]
        if len(parts) not in (4, 5) or not all(parts[:4]):
            raise BootstrapConfigError(
                f"Geçersiz DISTRA_PEERS girdisi: {raw!r} (beklenen: ad|endpoint|ulke|arazi[|tasit])"
            )
        vehicle = parts[4] if len(parts) == 5 and parts[4] else "otobus"
        if vehicle not in VEHICLE_TYPES:
            raise BootstrapConfigError(f"Geçersiz taşıt türü: {vehicle!r}")
        peers.append({"name": parts[0], "endpoint": parts[1], "to_ulke": parts[2], "to_arazi": parts[3], "vehicle": vehicle})
    return peers


def load_config(env: dict[str, str] | None = None) -> dict[str, Any]:
    env = dict(os.environ if env is None else env)
    cfg = {
        "root": env.get("DISTRA_ROOT", "/data/world"),
        "ulke": env.get("DISTRA_ULKE", "turkiye"),
        "arazi": env.get("DISTRA_ARAZI", "istanbul"),
        "beylik": env.get("DISTRA_BEYLIK", "istanbul"),
        "egemen": env.get("DISTRA_EGEMEN", "egemen"),
        "kafe": env.get("DISTRA_KAFE", "kafe"),
        "kutuphane": env.get("DISTRA_KUTUPHANE", "kutuphane"),
        "peers": parse_peers(env.get("DISTRA_PEERS", "")),
        "net_host": env.get("DISTRA_NET_HOST", "0.0.0.0"),
        "net_port": int(env.get("DISTRA_NET_PORT", "7474")),
        "gui_host": env.get("DISTRA_GUI_HOST", "127.0.0.1"),
        "gui_port": int(env.get("DISTRA_GUI_PORT", "8484")),
        "gui_token": (env.get("DISTRA_GUI_TOKEN") or "").strip() or None,
        "no_gui": env.get("DISTRA_NO_GUI") == "1",
    }
    if not cfg["no_gui"] and not is_loopback_host(cfg["gui_host"]) and not cfg["gui_token"]:
        raise BootstrapConfigError(
            "GUI ağa açık bir adrese bağlanıyor ama DISTRA_GUI_TOKEN tanımlı değil. "
            "Belirteç tanımlayın ya da DISTRA_GUI_HOST=127.0.0.1 kullanın."
        )
    return cfg


def _new_city(kernel: DistraKernel, cfg: dict[str, Any]) -> None:
    """The starter city: a palace, a café and a library, all furnished, and a guide on the desk and in the library."""
    owner = cfg["egemen"]
    world = kernel.bootstrap_world(ulke=cfg["ulke"], arazi=cfg["arazi"], beylik=cfg["beylik"], egemen=owner)
    furnish(kernel, world["saray"].id, actor=owner)

    def venue(create: Callable[..., dict[str, Any]], name: str) -> str:
        house_id = str(create(kernel, parent_id=world["beylik"].id, name=name, access="open", owner=owner)["bina"]["id"])
        furnish(kernel, house_id, actor=owner)
        return house_id

    venue(create_cafe_venue, cfg["kafe"])
    library_id = venue(create_library_venue, cfg["kutuphane"])
    guide = kernel.write_evrak(world["masa"].id, SAMPLE_BOOK_NAME, SAMPLE_BOOK_TEXT, owner=owner)
    publish_book(kernel, library_id, guide.id, actor=owner, title="distRA Şehir Rehberi", author=owner, subject="rehber")


def seed_world(kernel: DistraKernel, cfg: dict[str, Any]) -> dict[str, Any]:
    """Create the starter city on the first start. After that the city is as its people made it, and only routes are added."""
    if not kernel.list_nodes_by_type(NodeType.ODA):
        with all_or_nothing(kernel):  # a start that was cut off is a first start again
            _new_city(kernel, cfg)

    existing = {(r.get("endpoint") or "").rstrip("/") for r in load_routes(kernel)}
    added = []
    for peer in cfg["peers"]:
        if peer["endpoint"].rstrip("/") in existing:
            continue
        add_route(kernel, name=peer["name"], endpoint=peer["endpoint"], vehicle=peer["vehicle"],
                  to_ulke=peer["to_ulke"], to_arazi=peer["to_arazi"])
        added.append(peer["name"])
    return {
        "buildings": [kernel.format_path(house.id)
                      for kind in (NodeType.SARAY, NodeType.BINA) for house in kernel.list_nodes_by_type(kind)],
        "routes_added": added,
        "routes_total": len(load_routes(kernel)),
    }


def run(cfg: dict[str, Any], *, stop_event: threading.Event | None = None) -> int:
    root = Path(cfg["root"])
    root.mkdir(parents=True, exist_ok=True)
    kernel = DistraKernel(root, strict_acl=not is_loopback_host(cfg["net_host"]))
    summary = seed_world(kernel, cfg)
    print(f"distRA şehir düğümü hazır: {summary}", flush=True)

    hub = RoomRealtimeHub()
    net = DistraNetServer(kernel, host=cfg["net_host"], port=cfg["net_port"], realtime_hub=hub)
    net.start_background()
    print(f"Ağ sunucusu: http://{net.host}:{net.port} (strict ACL: {kernel.strict_acl})", flush=True)
    gui = None
    if not cfg["no_gui"]:
        gui = DistraGUIServer(kernel, host=cfg["gui_host"], port=cfg["gui_port"], realtime_hub=hub,
                              gui_token=cfg["gui_token"] or "")
        gui.start_background()
        print(f"GUI: http://{gui.host}:{gui.port} (belirteç: {'açık' if gui.gui_token else 'yok'})", flush=True)

    stop = stop_event or threading.Event()
    if stop_event is None:
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                signal.signal(sig, lambda *_: stop.set())
            except (ValueError, OSError):  # pragma: no cover - non-main thread / platform
                pass
    stop.wait()
    net.stop()
    if gui is not None:
        gui.stop()
    kernel.close()
    return 0


def main(argv: list[str] | None = None) -> int:
    ensure_utf8_stdio()
    configure_logging(resolve_log_level(None))
    try:
        cfg = load_config()
    except BootstrapConfigError as exc:
        print(f"[HATA] {exc}", file=sys.stderr)
        return 2
    return run(cfg)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
