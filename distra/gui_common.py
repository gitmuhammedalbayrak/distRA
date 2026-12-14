"""Shared helpers for the GUI server and its route modules (split out of gui.py, #43)."""

from __future__ import annotations

import hmac
import ipaddress
import os
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .kernel import DistraKernel
from .ontology import NodeType
from .spatial_layout import build_world_map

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
