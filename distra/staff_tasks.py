"""Assign and record work on an existing wall board without running staff agents."""

from typing import Any

from . import gorev_panosu
from .kernel import DistraKernel, PermissionDeniedError


def draft(kernel: DistraKernel, *, actor: str, board_id: str, card_id: str) -> str:
    """Request a text-only proposal for an open task. Never execute tools or mark it done."""
    from .ollama_agent import generate_with_provider

    board = gorev_panosu.pano(kernel, board_id, actor=actor)
    kernel.require_write_access(actor, board["oda_id"])
    card = next((item for item in board["kartlar"] if item["id"] == card_id), None)
    if not card or not card.get("staff_id") or card["sutun"] == "bitti":
        raise gorev_panosu.PanoError("Açık bir personel görevi seçin.")
    agent = kernel.get_staff_agent(actor)
    if (agent.id != card["staff_id"] or agent.name != card["sorumlu"]
            or kernel.resolve_path(agent.oda_path).id != board["oda_id"]):
        raise PermissionDeniedError("Yalnızca odadaki sorumlu personel taslak oluşturabilir.")
    return generate_with_provider(
        provider="ollama", model=agent.model, ollama_url=agent.ollama_url,
        prompt=card["baslik"], system_prompt=agent.task_prompt,
    )


def assign(kernel: DistraKernel, *, actor: str, board_id: str, staff: str, title: str,
           deadline: str = "") -> dict[str, Any]:
    board = gorev_panosu.pano(kernel, board_id, actor=actor)
    room_id = board["oda_id"]
    kernel.require_write_access(actor, room_id)
    agent = kernel.get_staff_agent(staff)
    if len(agent.name) > 80:
        raise gorev_panosu.PanoError("Personel adı kart için çok uzun.")
    if kernel.resolve_path(agent.oda_path).id != room_id or not kernel.can_enter_room(agent.name, room_id):
        raise PermissionDeniedError("Personel bu odada görev alamaz.")
    kernel.require_write_access(agent.name, room_id)
    card = gorev_panosu.kart_ekle(
        kernel, board_id, actor=actor, baslik=title, sorumlu=agent.name, termin=deadline,
        return_card=True, staff_id=agent.id
    )
    return {"board_id": board_id, **card}


def complete(kernel: DistraKernel, *, actor: str, board_id: str, card_id: str, result: str) -> dict[str, Any]:
    if not isinstance(result, str):
        raise gorev_panosu.PanoError("Görev sonucu metin olmalıdır.")
    board = gorev_panosu.pano(kernel, board_id, actor=actor)
    kernel.require_write_access(actor, board["oda_id"])
    updated = gorev_panosu.kart_tasi(kernel, board_id, card_id, actor=actor, sutun="bitti", result=result)
    card = next(k for k in updated["kartlar"] if k["id"] == card_id)
    return {"board_id": board_id, **card}
