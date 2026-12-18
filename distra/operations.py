"""Read-only room presence and wall-board overview."""

from datetime import date
from typing import Any

from . import gorev_panosu
from .kernel import DistraKernel, PermissionDeniedError
from .ontology import NodeType
from .village import load_decor


def overview(kernel: DistraKernel, *, actor: str) -> dict[str, Any]:
    """Project only visible room data. A date-only deadline includes the entire local day."""
    today = date.today().isoformat()
    presence = kernel.list_live_presence()
    decor = load_decor(kernel.root_dir)
    rooms = []
    for room in kernel.list_nodes_by_type(NodeType.ODA):
        if not kernel.can_read(actor, room.id):
            continue
        sessions = [
            {"actor": s.actor, "actor_kind": s.actor_kind, "last_seen": s.last_seen}
            for s in presence.get(room.id, [])
        ]
        tasks = []
        boards = []
        for item in decor.get(room.id, []):
            if (item.get("model_id") or item.get("type")) != gorev_panosu.MODEL_ID:
                continue
            try:
                board = gorev_panosu.pano(kernel, str(item["id"]), actor=actor)
            except (gorev_panosu.PanoError, PermissionDeniedError):
                # The board may have moved or been removed since the decor snapshot.
                continue
            if board["oda_id"] != room.id:
                continue
            boards.append({"id": board["id"], "writable": board["yazabilir"]})
            for card in board["kartlar"]:
                deadline = card.get("termin") or ""
                tasks.append({
                    "id": card["id"],
                    "board_id": board["id"],
                    "title": card["baslik"],
                    "assignee": card.get("sorumlu", ""),
                    "status": card["sutun"],
                    "result": card.get("sonuc", ""),
                    "deadline": deadline,
                    "overdue": bool(deadline) and deadline < today and card["sutun"] != "bitti",
                })
        rooms.append({"id": room.id, "name": room.name, "sessions": sessions, "boards": boards, "tasks": tasks})
    return {"rooms": rooms}
