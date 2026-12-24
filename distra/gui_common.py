"""Shared helpers for the GUI server and its route modules (split out of gui.py, #43)."""

from __future__ import annotations

import hmac
import ipaddress
import os
import socket
import urllib.parse
from pathlib import Path
from typing import Any

from .furnishing import join_room
from .kernel import DistraKernel
from .ontology import NodeType
from .runtime import LOOPBACK_NAMES, DistraRequestHandler

PACKAGE_DIR = Path(__file__).resolve().parent
WEB_DIR = (PACKAGE_DIR / "web").resolve()
MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".hdr": "image/vnd.radiance",
    ".glb": "model/gltf-binary",
    ".woff2": "font/woff2",
}

# Pages may load and run only what comes with distRA. Names, messages and papers of other people are shown as text everywhere;
# if one of them were taken for markup by mistake, this still keeps it from running as a program.
CONTENT_POLICY = "; ".join((
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",  # WebAssembly unpacks the models of the 3D view
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "connect-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
))


def web_file(name: str) -> Path | None:
    """The file of the web interface with this name (the path below /web/); None if there is no such file."""
    if "\\" in name or "\0" in name or ".." in name.split("/"):
        return None
    try:
        path = (WEB_DIR / name.lstrip("/")).resolve()  # also follows links, which must not lead out of the directory
        return path if path.is_relative_to(WEB_DIR) and path.is_file() else None
    except OSError:  # for example a name that is too long
        return None


def send_file(handler: DistraRequestHandler, path: Path) -> None:
    """Send a file. Browsers keep it and ask each time whether it is still the same one."""
    with path.open("rb") as file:
        info = os.fstat(file.fileno())
        tag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
        known = handler.headers.get("If-None-Match", "")
        unchanged = tag in [part.strip().removeprefix("W/") for part in known.split(",")]
        handler.send_response(304 if unchanged else 200)
        handler.send_header("ETag", tag)
        handler.send_header("Cache-Control", "no-cache")
        if unchanged:
            handler.end_headers()
            return
        kind = MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")
        handler.send_header("Content-Type", kind)
        handler.send_header("X-Content-Type-Options", "nosniff")
        if kind.startswith("text/html"):
            handler.send_header("Content-Security-Policy", CONTENT_POLICY)
        handler.send_header("Content-Length", str(info.st_size))
        handler.end_headers()
        left = info.st_size
        while left and (part := file.read(min(left, 1 << 16))):
            handler.wfile.write(part)
            left -= len(part)
        if left:  # somebody has just made the file shorter: the rest of the answer will never come
            handler.close_connection = True


def run_demo_agent(kernel: DistraKernel, *, agent_name: str = "ajan-mimar") -> dict[str, Any]:
    """Execute a live autonomous agent workflow across floors, rooms, desks, and binders."""
    ulke = kernel.home_country()
    if ulke is None:
        world = kernel.bootstrap_world()
        beylik = world["beylik"]
        oda = world["oda"]
    else:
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
    join_room(kernel, oda.id, actor=agent_name, actor_kind="agent", masa_name=f"{agent_name}-masasi")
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
    """The person sitting at this computer: the sovereign (owner) of the home country."""
    country = kernel.home_country()
    return country.owner if country else "egemen"


def is_own_address(host: str) -> bool:
    """Whether a `Host` header is an IP address or a name that this computer has given to itself.

    The owner of any other name can let it point to 127.0.0.1. A page from there would then pass for one of ours.
    """
    try:
        name = (urllib.parse.urlsplit(f"//{host}").hostname or "").rstrip(".")
    except ValueError:
        return False
    own = socket.gethostname().lower()
    short = own.partition(".")[0]
    if name.endswith(".localhost") or name in {*LOOPBACK_NAMES, own, short, f"{short}.local"}:
        return True
    try:
        ipaddress.ip_address(name)
    except ValueError:
        return False
    return True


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
