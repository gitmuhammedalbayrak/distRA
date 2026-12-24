"""File plan, retention, archive transfer and destruction (#62): the chain of custody.

Retention periods are set per file plan code by the institution; distRA ships no legal
retention values of its own. Destruction is possible only with a commission decision and a
signed record (tutanak), and is written to the flow log.
"""

from __future__ import annotations

import csv
import io
import re
from datetime import date
from typing import Any

from ..evrak_flow import _log
from ..kernel import DistraKernel
from ..ontology import NodeType
from ..paper import PaperValidationError, one_change
from .belge import ResmiError, effective, load, save
from .model import load_settings, parse_tarih, save_settings

SONUCLAR = ("devlet_arsivi", "imha", "degerlendirme")
CSV_ALANLARI = ("kod", "ad", "birim_saklama_yil", "kurum_saklama_yil", "sonuc")


def _plan_item(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        return {"ad": value, "birim_saklama_yil": 0, "kurum_saklama_yil": 0, "sonuc": "degerlendirme"}
    return {"ad": str(value.get("ad", "")), "birim_saklama_yil": int(value.get("birim_saklama_yil") or 0),
            "kurum_saklama_yil": int(value.get("kurum_saklama_yil") or 0),
            "sonuc": str(value.get("sonuc") or "degerlendirme")}


def dosya_plani(kernel: DistraKernel) -> dict[str, dict[str, Any]]:
    return {k: _plan_item(v) for k, v in (load_settings(kernel).get("dosya_plani") or {}).items()}


def dosya_plani_csv(kernel: DistraKernel) -> str:
    out = io.StringIO()
    w = csv.writer(out, delimiter=";", lineterminator="\n")
    w.writerow(CSV_ALANLARI)
    for kod, item in sorted(dosya_plani(kernel).items()):
        w.writerow([kod, item["ad"], item["birim_saklama_yil"], item["kurum_saklama_yil"], item["sonuc"]])
    return out.getvalue()


@one_change
def dosya_plani_ice_aktar(kernel: DistraKernel, text: str, *, birlestir: bool = True) -> dict[str, dict[str, Any]]:
    """Import the file plan from CSV (`;` or `,`); existing codes are kept unless `birlestir=False`."""
    sample = text.splitlines()[0] if text.strip() else ""
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")), delimiter=";" if ";" in sample else ",")
    missing = set(CSV_ALANLARI[:2]) - set(reader.fieldnames or [])
    if missing:
        raise PaperValidationError(f"CSV başlığında eksik sütun: {', '.join(sorted(missing))}")
    plan = dosya_plani(kernel) if birlestir else {}
    for n, row in enumerate(reader, start=2):
        kod = (row.get("kod") or "").strip()
        if not re.fullmatch(r"\d{3}(\.\d{2}){0,3}", kod):
            raise PaperValidationError(f"{n}. satır: dosya planı kodu '{kod}' 903.07.02 biçiminde olmalıdır.")
        sonuc = (row.get("sonuc") or "degerlendirme").strip()
        if sonuc not in SONUCLAR:
            raise PaperValidationError(f"{n}. satır: sonuç şunlardan biri olmalıdır: {', '.join(SONUCLAR)}")
        try:
            plan[kod] = {"ad": (row.get("ad") or "").strip(),
                         "birim_saklama_yil": int(row.get("birim_saklama_yil") or 0),
                         "kurum_saklama_yil": int(row.get("kurum_saklama_yil") or 0), "sonuc": sonuc}
        except ValueError as exc:
            raise PaperValidationError(f"{n}. satır: saklama süresi tam sayı olmalıdır.") from exc
    save_settings(kernel, {"dosya_plani": plan})
    return plan


def _resmi_ids(kernel: DistraKernel) -> list[str]:
    rows = kernel._get_conn().execute(  # noqa: SLF001
        "SELECT id FROM nodes WHERE node_type = 'evrak' AND json_extract(metadata, '$.doc_kind') = 'resmi_yazi'"
    ).fetchall()
    return [r["id"] for r in rows]


def _yil_ekle(d: date, yil: int) -> date:
    try:
        return d.replace(year=d.year + yil)
    except ValueError:  # 29 February
        return d.replace(year=d.year + yil, day=28)


def ayiklama_listesi(kernel: DistraKernel, *, bugun: date | None = None) -> list[dict[str, Any]]:
    """Signed letters whose retention has run out: transfer to the institution archive, or the final action."""
    today = bugun or date.today()
    plan = dosya_plani(kernel)
    out = []
    for eid in _resmi_ids(kernel):
        _, doc = load(kernel, eid)
        if not (doc.get("flow") or {}).get("locked"):
            continue
        r = effective(doc)
        item = plan.get(r.get("dosya_plani_kodu", ""))
        if not item or not r.get("tarih"):
            continue
        belge_tarihi = parse_tarih(r["tarih"])
        yer = ((doc.get("flow") or {}).get("resmi") or {}).get("arsiv", {}).get("yer", "birim")
        birim_bitis = _yil_ekle(belge_tarihi, item["birim_saklama_yil"])
        kurum_bitis = _yil_ekle(birim_bitis, item["kurum_saklama_yil"])
        if yer == "birim" and birim_bitis <= today:
            islem = "kurum_arsivine_devir" if item["kurum_saklama_yil"] else item["sonuc"]
        elif yer == "kurum" and kurum_bitis <= today:
            islem = item["sonuc"]
        else:
            continue
        out.append({"evrak_id": eid, "sayi": r.get("sayi"), "konu": r["konu"], "tarih": r["tarih"],
                    "dosya_plani_kodu": r["dosya_plani_kodu"], "yer": yer, "islem": islem})
    return out


@one_change
def arsive_kaldir(kernel: DistraKernel, evrak_ids: list[str], *, actor: str, hedef: str = "kurum") -> dict[str, Any]:
    """Move files from the unit archive to the institution archive; returns the hand-over list."""
    if hedef not in ("birim", "kurum"):
        raise PaperValidationError("Arşiv 'birim' ya da 'kurum' olmalıdır.")
    if kernel.strict_acl:
        for eid in evrak_ids:
            kernel.require_write_access(actor, eid)
    liste = []
    for eid, (node, doc) in [(eid, load(kernel, eid)) for eid in evrak_ids]:
        meta = doc.setdefault("flow", {"events": []}).setdefault("resmi", {})
        meta["arsiv"] = {"yer": hedef, "devreden": actor}
        with kernel._tx():  # noqa: SLF001
            _log(kernel, kernel._get_conn(), eid, "resmi_arsiv_devir", actor, hedef)  # noqa: SLF001
        save(kernel, node, doc)
        r = effective(doc)
        liste.append({"sayi": r.get("sayi"), "tarih": r.get("tarih"), "konu": r["konu"],
                      "dosya_plani_kodu": r.get("dosya_plani_kodu")})
    return {"hedef": hedef, "devreden": actor, "liste": liste}


@one_change
def imha_et(kernel: DistraKernel, evrak_ids: list[str], *, actor: str, komisyon_karari: str,
            tutanak_evrak_id: str | None, bugun: date | None = None) -> dict[str, Any]:
    """Destroy files only with a commission decision and a signed record; each destruction is logged."""
    if not komisyon_karari.strip():
        raise ResmiError("İmha için komisyon kararı gereklidir.")
    if not tutanak_evrak_id:
        raise ResmiError("İmha tutanaksız yapılamaz.")
    _, tutanak = load(kernel, tutanak_evrak_id)
    if tutanak["resmi"]["tur"] != "tutanak" or not (tutanak.get("flow") or {}).get("locked"):
        raise ResmiError("İmha tutanağı imzalanmış bir tutanak olmalıdır.")
    due = {i["evrak_id"]: i for i in ayiklama_listesi(kernel, bugun=bugun)}
    for eid in evrak_ids:
        if due.get(eid, {}).get("islem") != "imha":
            raise ResmiError(f"{eid} için saklama süresi dolmamış ya da sonucu imha değil.")
    for eid in evrak_ids:
        with kernel._tx():  # noqa: SLF001
            _log(kernel, kernel._get_conn(), eid, "resmi_imha", actor,  # noqa: SLF001
                 f"karar={komisyon_karari.strip()} tutanak={tutanak_evrak_id}")
        kernel.delete_node(eid, actor=actor)
    return {"imha_edilen": list(evrak_ids), "tutanak": tutanak_evrak_id}


@one_change
def dosyala(kernel: DistraKernel, evrak_id: str, dolap_id: str, *, actor: str) -> str:
    """File the letter into the folder of its file plan code inside a cabinet (3D: dolap → klasör)."""
    if kernel.strict_acl:
        for place in (evrak_id, dolap_id):
            kernel.require_write_access(actor, place)
    if kernel.get_node(dolap_id).node_type != NodeType.DOLAP:
        raise PaperValidationError("Dosyalama bir dolabın içine yapılır.")
    node, doc = load(kernel, evrak_id)
    kod = doc["resmi"].get("dosya_plani_kodu") or "010.01"
    existing = {c.name: c for c in kernel.list_children(dolap_id) if c.node_type == NodeType.KLASOR}
    klasor = existing.get(kod) or kernel.create_node(NodeType.KLASOR, kod, owner=actor, parent_id=dolap_id)
    dosya = next((c for c in kernel.list_children(klasor.id) if c.node_type == NodeType.DOSYA), None) \
        or kernel.create_node(NodeType.DOSYA, dosya_plani(kernel).get(kod, {}).get("ad") or kod, owner=actor,
                              parent_id=klasor.id)
    kernel.move_node(node.id, dosya.id)
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), evrak_id, "resmi_dosyala", actor, kod)  # noqa: SLF001
    return dosya.id


def ara(kernel: DistraKernel, sorgu: str = "", *, dosya_plani_kodu: str | None = None) -> list[dict[str, Any]]:
    """Search letters by number, date, subject, recipient, file plan code and full text."""
    q = sorgu.casefold().strip()
    out = []
    for eid in _resmi_ids(kernel):
        _, doc = load(kernel, eid)
        r = effective(doc)
        if dosya_plani_kodu and r.get("dosya_plani_kodu") != dosya_plani_kodu:
            continue
        hay = " ".join([r.get("sayi", ""), r.get("tarih", ""), r["konu"], r["muhatap"].get("ad", ""),
                        r.get("dosya_plani_kodu", ""), *r.get("metin", [])]).casefold()
        if q and q not in hay:
            continue
        out.append({"evrak_id": eid, "sayi": r.get("sayi"), "tarih": r.get("tarih"), "konu": r["konu"],
                    "muhatap": r["muhatap"].get("ad"), "dosya_plani_kodu": r.get("dosya_plani_kodu")})
    return out
