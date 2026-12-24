"""Wall-mounted task boards (#28): cards in To do / Doing / Done columns, kept with the room.

A board is a "gorev-panosu" item hung on a room wall through the furniture catalog; its cards live
in `gorev_panolari.json` under the world root, keyed by that item's id. Reading needs read access to
the room; adding or moving cards needs write access, so someone who may only look cannot change it.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Collection
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from .kernel import DistraKernel, KernelError, PermissionDeniedError
from .ontology import Role
from .records import read_text, write_json
from .village import load_decor

MODEL_ID = "gorev-panosu"
SUTUNLAR = {"yapilacak": "Yapılacak", "yapiliyor": "Yapılıyor", "bitti": "Bitti"}
MAX_KART = 300


class PanoError(KernelError):
    """Raised for an invalid board operation."""


def _path(kernel: DistraKernel) -> Path:
    return Path(kernel.root_dir) / "gorev_panolari.json"


def _load_all(kernel: DistraKernel) -> dict[str, Any]:
    try:
        data = json.loads(read_text(_path(kernel)) or "{}")
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_all(kernel: DistraKernel, data: dict[str, Any]) -> None:
    write_json(_path(kernel), data)


def _find_board(kernel: DistraKernel, pano_id: str) -> str:
    """The room a hung board belongs to."""
    for room_id, items in load_decor(kernel.root_dir).items():
        for item in items:
            if str(item.get("id")) == pano_id and (item.get("model_id") or item.get("type")) == MODEL_ID:
                return room_id
    raise PanoError(f"Görev panosu bulunamadı: {pano_id}")


def panolar(kernel: DistraKernel, room_ids: Collection[str]) -> list[str]:
    """Ids of the boards that hang in these rooms."""
    return [str(item.get("id")) for room_id, items in load_decor(kernel.root_dir).items() if room_id in room_ids
            for item in items if (item.get("model_id") or item.get("type")) == MODEL_ID]


def kart_sayisi(kernel: DistraKernel, pano_ids: Collection[str]) -> int:
    boards = _load_all(kernel)
    return sum(len(boards.get(pano_id, {}).get("kartlar", [])) for pano_id in pano_ids)


def kartlari_sil(kernel: DistraKernel, pano_ids: Collection[str]) -> None:
    """For boards that are gone for good."""
    with kernel._tx():  # noqa: SLF001 - one after the other, also among several programs
        boards = _load_all(kernel)
        left = {pano_id: board for pano_id, board in boards.items() if pano_id not in pano_ids}
        if len(left) < len(boards):
            _save_all(kernel, left)


def _audit(kernel: DistraKernel, actor: str, action: str, room_id: str, details: dict[str, Any]) -> None:
    with kernel._tx() as conn:  # noqa: SLF001 - same audit trail as every other change
        kernel._audit(conn, actor, action, room_id, json.dumps(details, ensure_ascii=False))  # noqa: SLF001


def _view(pano_id: str, room_id: str, board: dict[str, Any], *, yazabilir: bool) -> dict[str, Any]:
    kartlar = sorted(board.get("kartlar", []), key=lambda k: (list(SUTUNLAR).index(k["sutun"]), k["sira"]))
    return {"id": pano_id, "oda_id": room_id, "sutunlar": SUTUNLAR, "kartlar": kartlar, "yazabilir": yazabilir}


def pano(kernel: DistraKernel, pano_id: str, *, actor: str) -> dict[str, Any]:
    room_id = _find_board(kernel, pano_id)
    if not kernel.can_read(actor, room_id):
        raise PermissionDeniedError(f"'{actor}' bu odanın panosunu göremez.")
    try:
        kernel.require_write_access(actor, room_id)
        yazabilir = True
    except PermissionDeniedError:
        yazabilir = False
    board = _load_all(kernel).get(pano_id, {"kartlar": []})
    return _view(pano_id, room_id, board, yazabilir=yazabilir)


def _clean_termin(termin: Any) -> str:
    if not termin:
        return ""
    try:
        return date.fromisoformat(str(termin)).isoformat()
    except ValueError as exc:
        raise PanoError("Termin YYYY-AA-GG biçiminde olmalıdır.") from exc


def kart_ekle(kernel: DistraKernel, pano_id: str, *, actor: str, baslik: str, sorumlu: str = "",
              termin: Any = "", sutun: str = "yapilacak", return_card: bool = False,
              staff_id: str | None = None) -> dict[str, Any]:
    room_id = _find_board(kernel, pano_id)
    kernel.require_write_access(actor, room_id)
    baslik = str(baslik or "").strip()
    if not baslik or len(baslik) > 200:
        raise PanoError("Kart başlığı 1-200 karakter olmalıdır.")
    if sutun not in SUTUNLAR:
        raise PanoError(f"Sütun şunlardan biri olmalıdır: {', '.join(SUTUNLAR)}")
    with kernel._tx():  # noqa: SLF001
        data = _load_all(kernel)
        board = data.setdefault(pano_id, {"oda_id": room_id, "kartlar": []})
        if len(board["kartlar"]) >= MAX_KART:
            raise PanoError("Panoda en fazla 300 kart olabilir.")
        kart = {"id": uuid.uuid4().hex[:10], "baslik": baslik, "sorumlu": str(sorumlu or "").strip()[:80],
                "termin": _clean_termin(termin), "sutun": sutun,
                "sira": 1 + max((k["sira"] for k in board["kartlar"] if k["sutun"] == sutun), default=0),
                "ekleyen": actor, "eklenme": datetime.now(UTC).isoformat()}
        if staff_id is not None:
            kart["staff_id"] = staff_id
        board["kartlar"].append(kart)
        _save_all(kernel, data)
    _audit(kernel, actor, "gorev_karti_ekle", room_id, {"pano": pano_id, "kart": kart["id"], "baslik": baslik})
    if return_card:
        return kart
    return pano(kernel, pano_id, actor=actor)


def kart_tasi(kernel: DistraKernel, pano_id: str, kart_id: str, *, actor: str, sutun: str,
              sira: int | None = None, result: str | None = None) -> dict[str, Any]:
    """Move a card to a column (and position in it); the other cards close up."""
    room_id = _find_board(kernel, pano_id)
    role = kernel.require_write_access(actor, room_id)
    if sutun not in SUTUNLAR:
        raise PanoError(f"Sütun şunlardan biri olmalıdır: {', '.join(SUTUNLAR)}")
    with kernel._tx():  # noqa: SLF001
        data = _load_all(kernel)
        board = data.get(pano_id) or {"kartlar": []}
        kart = next((k for k in board["kartlar"] if k["id"] == kart_id), None)
        if kart is None:
            raise PanoError("Kart bulunamadı.")
        eski = kart["sutun"]
        if kart.get("staff_id") and eski != sutun and "bitti" in (eski, sutun) and result is None:
            raise PanoError("Personel görevi yalnızca sonuç kaydıyla kapatılabilir ve yeniden açılamaz.")
        if result is not None:
            if role not in (Role.SAHIP, Role.EGEMEN):
                if actor != kart.get("sorumlu"):
                    raise PermissionDeniedError("Yalnızca sorumlu veya oda sahibi görev sonucu yazabilir.")
                if kart.get("staff_id"):
                    staff = kernel.get_staff_agent(actor)
                    if staff.id != kart["staff_id"] or kernel.resolve_path(staff.oda_path).id != room_id:
                        raise PermissionDeniedError("Personel kaydı veya görev odası değişmiş.")
            if sutun != "bitti" or eski == "bitti":
                raise PanoError("Yalnızca açık görevler sonuçlandırılabilir.")
            if not isinstance(result, str) or not 1 <= len(result.strip()) <= 4000:
                raise PanoError("Görev sonucu 1-4000 karakter olmalıdır.")
            kart.update(sonuc=result.strip(), tamamlayan=actor, tamamlanma=datetime.now(UTC).isoformat())
        column = sorted((k for k in board["kartlar"] if k["sutun"] == sutun and k is not kart), key=lambda k: k["sira"])
        pos = len(column) if sira is None else max(0, min(int(sira), len(column)))
        column.insert(pos, kart)
        kart["sutun"] = sutun
        for i, k in enumerate(column, start=1):
            k["sira"] = i
        if eski != sutun:
            for i, k in enumerate(sorted((k for k in board["kartlar"] if k["sutun"] == eski), key=lambda k: k["sira"]), 1):
                k["sira"] = i
        _save_all(kernel, data)
    _audit(kernel, actor, "gorev_karti_tasi", room_id, {"pano": pano_id, "kart": kart_id, "eski": eski, "yeni": sutun})
    return pano(kernel, pano_id, actor=actor)


def ozet(kernel: DistraKernel, pano_id: str) -> dict[str, Any]:
    """What the 3D board shows from across the room: card titles per column (no permission check:
    the board hangs in plain sight of whoever may enter the room)."""
    board = _load_all(kernel).get(pano_id, {"kartlar": []})
    out: dict[str, list[str]] = {k: [] for k in SUTUNLAR}
    for k in sorted(board.get("kartlar", []), key=lambda k: k["sira"]):
        out[k["sutun"]].append(k["baslik"])
    return out
