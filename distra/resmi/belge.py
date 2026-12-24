"""Create, change, check and print official letters (#56, #57)."""

from __future__ import annotations

import copy
from typing import Any

from ..kernel import DistraKernel, Node
from ..paper import (
    PAPER_SCHEMA,
    PaperError,
    PaperValidationError,
    _load_paper_doc,
    _now_iso,
    _save_paper_doc,
    one_change,
)
from .kurallar import lint
from .model import RESMI_KIND, format_tarih, kisi_bilgisi, load_settings, normalize
from .render import render
from .turler import TURLER


class ResmiError(PaperError):
    """Raised when an official correspondence step is not allowed."""


def load(kernel: DistraKernel, evrak_id: str) -> tuple[Node, dict[str, Any]]:
    node, doc = _load_paper_doc(kernel, evrak_id)
    if doc.get("doc_kind") != RESMI_KIND:
        raise PaperValidationError("Bu evrak bir resmî yazı değil.")
    return node, doc


def save(kernel: DistraKernel, node: Node, doc: dict[str, Any]) -> dict[str, Any]:
    assert node.parent_id is not None
    doc["updated_at"] = _now_iso()
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    return saved


def create(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    fields: dict[str, Any],
) -> tuple[Node, dict[str, Any]]:
    """Create an official letter of a given type from fields; the page is always derived from them."""
    tur = str(fields.get("tur") or "ust_yazi")
    if tur not in TURLER:
        raise PaperValidationError(f"Belge türü şunlardan biri olmalıdır: {', '.join(TURLER)}")
    settings = load_settings(kernel)
    f = dict(fields)
    if not f.get("imzacilar") and f.get("imzaci"):
        f["imzacilar"] = [kisi_bilgisi(settings, str(f["imzaci"]))]
    r = normalize(f, settings)
    if r["sayi"]:
        raise PaperValidationError("Sayı elle yazılmaz; kayıt sisteminden alınır.")
    now = _now_iso()
    doc = {
        "schema": PAPER_SCHEMA,
        "doc_kind": RESMI_KIND,
        "cover": {"title": r["konu"] or TURLER[tur]["ad"], "author": owner, "paper_size": "A4", "created_at": now},
        "subject": r["konu"],
        "resmi": r,
        "flow": {"events": []},
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


@one_change
def update(kernel: DistraKernel, evrak_id: str, *, actor: str, fields: dict[str, Any]) -> dict[str, Any]:
    """Change fields before signing. Number and date are kept: they come from the register and the signature."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = load(kernel, evrak_id)
    if (doc.get("flow") or {}).get("locked"):
        raise ResmiError("İmzalanmış belge değiştirilemez; değişiklik yeni bir belgeyle yapılır.")
    old = doc["resmi"]
    merged = {**old, **fields, "sayi": old.get("sayi", ""), "tarih": old.get("tarih", ""), "tur": old["tur"]}
    doc["resmi"] = normalize(merged, load_settings(kernel))
    doc["subject"] = doc["resmi"]["konu"]
    doc["cover"]["title"] = doc["resmi"]["konu"] or doc["cover"]["title"]
    return save(kernel, node, doc)


def effective(doc: dict[str, Any]) -> dict[str, Any]:
    """Fields as printed: number and date come from the register and the signature (md. 28/3)."""
    meta = (doc.get("flow") or {}).get("resmi") or {}
    return {**doc["resmi"], "sayi": meta.get("sayi", ""), "tarih": meta.get("tarih", "")}


def check(kernel: DistraKernel, evrak_id: str) -> list[dict[str, str]]:
    _, doc = load(kernel, evrak_id)
    return lint(effective(doc))


def _flow_view(doc: dict[str, Any]) -> dict[str, Any]:
    akis = (doc.get("flow") or {}).get("resmi") or {}
    steps = akis.get("adimlar") or []

    def view(kind: str) -> list[dict[str, Any]]:
        return [{"tarih": format_tarih(s["at"][:10]), "unvan": s.get("unvan", ""),
                 "ad_soyad": f"{s.get('ad', '')} {s.get('soyad', '')}".strip()}
                for s in steps if s["tur"] == kind]

    gorusler = [{"ad": s.get("ad"), "soyad": s.get("soyad"), "unvan": s.get("unvan")}
                for s in steps if s["tur"] == "gorus"]
    olur = next(({"ad": s.get("ad"), "soyad": s.get("soyad"), "unvan": s.get("unvan"),
                  "tarih": format_tarih(s["at"][:10])} for s in steps if s["tur"] == "olur"), None)
    return {"paraflar": view("paraf"), "koordinasyon": view("koordinasyon"), "gorusler": gorusler, "olur": olur,
            "seal": akis.get("dogrulama")}


def pdf(kernel: DistraKernel, evrak_id: str, *, nusha: str = "muhatap", actor: str | None = None
        ) -> tuple[bytes, dict[str, Any]]:
    """PDF of the letter. The recipient copy carries no initials (md. 21). Viewing by a person is logged."""
    if nusha not in ("muhatap", "idare"):
        raise PaperValidationError("Nüsha 'muhatap' ya da 'idare' olmalıdır.")
    _, doc = load(kernel, evrak_id)
    if actor:
        from ..evrak_flow import _log

        with kernel._tx():  # noqa: SLF001
            _log(kernel, kernel._get_conn(), evrak_id, "resmi_goruntuleme", actor, nusha)  # noqa: SLF001
    r = effective(doc)
    if r["tur"] == "asli_gibidir":
        _, src = load(kernel, r["ek_alanlar"]["kaynak_evrak_id"])
        r = copy.deepcopy(r)
        r["ek_alanlar"]["kaynak"] = effective(src)
        return render(r, flow=_flow_view(src), nusha="muhatap")
    return render(r, flow=_flow_view(doc), nusha=nusha)


def asli_gibidir(kernel: DistraKernel, evrak_id: str, parent_id: str, name: str, *, actor: str) -> tuple[Node, dict[str, Any]]:
    """Certified true copy of a signed document: the copy points at the original and carries the stamp."""
    _, src = load(kernel, evrak_id)
    if not (src.get("flow") or {}).get("locked"):
        raise ResmiError("Yalnızca imzalanmış bir belgenin aslı gibidir onayı yapılır.")
    settings = load_settings(kernel)
    who = kisi_bilgisi(settings, actor)
    tasdik = {"ad": f"{who['ad']} {who['soyad']}".strip(), "unvan": who["unvan"], "tarih": format_tarih(None)}
    return create(kernel, parent_id, name, owner=actor, fields={
        "tur": "asli_gibidir", "konu": src["resmi"]["konu"],
        "ek_alanlar": {"kaynak_evrak_id": evrak_id, "tasdik_eden": actor, "tasdik": tasdik},
    })
