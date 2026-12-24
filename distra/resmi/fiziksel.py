"""Physical carriers (#60): copies, envelope, stamps, 'kişiye özel' and the courier.

A physical document reaches its recipient only through a carrier: a courier who is actually in
the recipient's room takes it there. Every hand-over is recorded (zimmet). A 'kişiye özel'
envelope is never opened by the registry; only the addressee opens it.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from ..documents import MM, _pdf_bytes, _write_pdf, text_width
from ..evrak_flow import _log
from ..kernel import DistraKernel, Node, PermissionDeniedError
from ..ontology import NodeType
from ..paper import PAPER_SCHEMA, PaperValidationError, _load_paper_doc, _now_iso, _save_paper_doc, one_change
from .belge import ResmiError, effective, load, pdf
from .model import muhatap_satirlari

ZARF_BOYUTLARI = {  # mm, width x height
    "DL": (220, 110),
    "C5": (229, 162),
    "C4": (324, 229),
    "TORBA": (400, 300),
}
KIRMIZI_IBARELER = ("ACELE", "GÜNLÜDÜR", "KİŞİYE ÖZEL")


def _now() -> str:
    return datetime.now(UTC).isoformat()


def zarf_boyutu_oner(sayfa: int, ek_sayfa: int = 0) -> str:
    """DL for a letter folded in three, C5 folded once, C4 flat, a bag for thick files."""
    total = sayfa + ek_sayfa
    if total <= 3 and ek_sayfa == 0:
        return "DL"
    if total <= 10:
        return "C5"
    if total <= 50:
        return "C4"
    return "TORBA"


def zarf_yuzu(r: dict[str, Any], *, kisiye_ozel: bool = False) -> dict[str, Any]:
    """What is written where on the envelope (md. 31/2)."""
    b = r["baslik"]
    sol_ust = [x for x in (b.get("ust", ""), b["idare"], b["birim"]) if x]
    adres = (r.get("iletisim") or {}).get("adres")
    if adres:
        sol_ust.append(str(adres))
    sol_ust.append(f"Tarih: {r.get('tarih') or '...'}  Sayı: {r.get('sayi') or '...'}")
    sag_ust = []
    if r.get("ivedilik"):
        sag_ust.append(r["ivedilik"] + (f" ({r['sure_gun']} GÜN)" if r["ivedilik"] == "GÜNLÜDÜR" else ""))
    if kisiye_ozel or r.get("gizlilik") == "KİŞİYE ÖZEL":
        sag_ust.append("KİŞİYE ÖZEL")
    return {"sol_ust": sol_ust, "orta": muhatap_satirlari(r) or ["(muhatap yok)"], "sag_ust": sag_ust}


def zarf_pdf(yuz: dict[str, Any], boyut: str) -> tuple[bytes, dict[str, Any]]:
    """Draw the envelope face; red capitals in the top right corner (md. 26, 31/2)."""
    w_mm, h_mm = ZARF_BOYUTLARI[boyut]
    w, h = w_mm * MM, h_mm * MM

    class _Env:
        width, height = w, h
        pages: list[list[str]] = [[]]

    ops = _Env.pages[0]
    trace: dict[str, Any] = {}

    def text(x: float, y: float, s: str, size: float, bold: bool = False, red: bool = False) -> None:
        color = "1 0 0 rg " if red else "0 0 0 rg "
        ops.append(f"{color}BT /{'F2' if bold else 'F1'} {size:.1f} Tf {x:.2f} {y:.2f} Td ("
                   + _pdf_bytes(s).decode("latin-1") + ") Tj ET")

    m = 10 * MM
    y = h - m
    trace["sol_ust"] = {"x": m, "y": y}
    for i, ln in enumerate(yuz["sol_ust"]):
        y -= 10
        text(m, y, ln, 8, bold=i < 2)
    y = h - m
    for ln in yuz["sag_ust"]:
        y -= 14
        x = w - m - text_width(ln, 12, True)
        text(x, y, ln, 12, bold=True, red=True)
        trace.setdefault("sag_ust", {"x": x, "y": y})
    y = h / 2 + 6
    trace["orta"] = {"x": w / 2, "y": y}
    for i, ln in enumerate(yuz["orta"]):
        text((w - text_width(ln, 11, i == 0)) / 2, y, ln, 11, bold=i == 0)
        y -= 14
    _Env.pages = [ops]
    return _write_pdf(_Env, {"cover": {"title": "Zarf"}}), trace  # type: ignore[arg-type]


def zarf_hazirla(
    kernel: DistraKernel,
    evrak_id: str,
    parent_id: str,
    name: str,
    *,
    actor: str,
    muhatap_actor: str | None = None,
    kisiye_ozel: bool = False,
    ek_sayfa: int = 0,
) -> tuple[Node, dict[str, Any]]:
    """Put the signed recipient copy into an envelope. The initialled copy stays with the institution."""
    kernel.require_read_access(actor, evrak_id)
    _, doc = load(kernel, evrak_id)
    if not (doc.get("flow") or {}).get("locked"):
        raise ResmiError("Zarflanacak belge önce imzalanmalıdır.")
    r = effective(doc)
    if r.get("gizlilik") == "HİZMETE ÖZEL":
        raise ResmiError("Hizmete özel belgelerin bütün işlemleri elektronik ortamda yapılır (md. 25).")
    _, trace = pdf(kernel, evrak_id)
    boyut = zarf_boyutu_oner(int(trace.get("sayfa_sayisi", 1)), ek_sayfa)
    yuz = zarf_yuzu(r, kisiye_ozel=kisiye_ozel)
    now = _now_iso()
    zarf = {
        "schema": PAPER_SCHEMA, "doc_kind": "resmi_zarf",
        "cover": {"title": f"Zarf: {r.get('konu', '')}", "paper_size": "A4", "author": actor, "created_at": now,
                  "zarf_yuzu": yuz},
        "boyut": boyut, "kisiye_ozel": bool(kisiye_ozel), "muhatap_actor": muhatap_actor,
        "icerik": {"evrak_id": evrak_id, "nusha": "muhatap", "sayi": r.get("sayi", "")},
        "nushalar": {"idare": "paraflı nüsha hazırlayan idarede kalır", "muhatap": "imzalı nüsha zarfta"},
        "durum": "kapali", "zimmet": [{"kimde": actor, "at": now, "islem": "zarflandı"}],
        "created_at": now, "updated_at": now,
    }
    node, saved = _save_paper_doc(kernel, parent_id, name, zarf, owner=actor)
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), node.id, "resmi_zarf", actor, f"evrak={evrak_id} boyut={boyut}")  # noqa: SLF001
    return node, saved


def _zarf(kernel: DistraKernel, zarf_id: str) -> tuple[Node, dict[str, Any]]:
    node, doc = _load_paper_doc(kernel, zarf_id)
    if doc.get("doc_kind") != "resmi_zarf":
        raise PaperValidationError("Bu evrak bir resmî zarf değil.")
    return node, doc


def _save_zarf(kernel: DistraKernel, node: Node, doc: dict[str, Any]) -> dict[str, Any]:
    doc["updated_at"] = _now_iso()
    _, saved = _save_paper_doc(kernel, str(node.parent_id), node.name, doc, owner=node.owner)
    return saved


@one_change
def kuryeye_ver(kernel: DistraKernel, zarf_id: str, *, actor: str, kurye: str) -> dict[str, Any]:
    """Hand the envelope to a courier; the hand-over is recorded."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, zarf_id)
    node, doc = _zarf(kernel, zarf_id)
    if doc["durum"] != "kapali":
        raise ResmiError("Zarf zaten yolda ya da teslim edilmiş.")
    doc["durum"] = "kuryede"
    doc["kurye"] = kurye
    doc["zimmet"].append({"kimden": actor, "kimde": kurye, "at": _now(), "islem": "kuryeye verildi"})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), node.id, "resmi_zimmet", actor, f"kurye={kurye}")  # noqa: SLF001
    return _save_zarf(kernel, node, doc)


def _room_of(kernel: DistraKernel, node_id: str) -> str:
    node = kernel.get_node(node_id)
    while node.node_type != NodeType.ODA:
        if node.parent_id is None:
            raise PaperValidationError("Hedef bir odanın içinde değil.")
        node = kernel.get_node(node.parent_id)
    return node.id


@one_change
def teslim_et(kernel: DistraKernel, zarf_id: str, hedef_masa_id: str, *, kurye: str, teslim_alan: str) -> dict[str, Any]:
    """The courier, standing in the recipient's room, hands the envelope over. No teleporting."""
    node, doc = _zarf(kernel, zarf_id)
    if doc["durum"] != "kuryede" or doc.get("kurye") != kurye:
        raise PermissionDeniedError("Fiziksel belge yalnızca onu taşıyan kurye tarafından teslim edilir.")
    room = _room_of(kernel, hedef_masa_id)
    present = {s.actor for s in kernel.list_room_sessions(room)}
    if kurye not in present:
        raise ResmiError("Kurye teslim edeceği odada değil; belge muhatabına ancak taşınarak ulaşır.")
    doc["durum"] = "teslim_edildi"
    doc["zimmet"].append({"kimden": kurye, "kimde": teslim_alan, "at": _now(), "islem": "teslim edildi",
                          "yer": hedef_masa_id})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), node.id, "resmi_teslim", kurye, f"teslim_alan={teslim_alan}")  # noqa: SLF001
    return _save_zarf(kernel, kernel.move_node(node.id, hedef_masa_id), doc)


@one_change
def zarf_ac(kernel: DistraKernel, zarf_id: str, *, actor: str) -> dict[str, Any]:
    """Open the envelope. A 'kişiye özel' envelope is opened only by its addressee (md. 26/5)."""
    node, doc = _zarf(kernel, zarf_id)
    if kernel.strict_acl and actor != doc.get("muhatap_actor"):
        kernel.require_write_access(actor, zarf_id)
    if doc["durum"] == "kuryede":
        raise ResmiError("Zarf yolda; teslim edilmeden açılamaz.")
    if doc.get("kisiye_ozel") and actor != doc.get("muhatap_actor"):
        raise PermissionDeniedError("KİŞİYE ÖZEL zarf açılmaz; kapalı olarak ilgilisine teslim edilir.")
    doc["durum"] = "acildi"
    doc["zimmet"].append({"kimde": actor, "at": _now(), "islem": "açıldı"})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), node.id, "resmi_zarf_ac", actor)  # noqa: SLF001
    _save_zarf(kernel, node, doc)
    return doc["icerik"]

