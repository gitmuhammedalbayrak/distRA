"""Initial chain, coordination, approval ('olur'), signature authority, delegation and proxy (#59).

Every step is written to the document's flow log and the audit log. Initials are kept in the
metadata and never printed on the recipient copy (md. 21). After the last signature the content
is locked; a change needs a new document. The seal is distRA's own HMAC integrity mark, not a
legal electronic signature.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import UTC, date, datetime
from typing import Any

from ..evrak_flow import _log, _seal_value
from ..kernel import DistraKernel, PermissionDeniedError
from ..paper import PaperValidationError, one_change, paper_content_digest
from .belge import ResmiError, effective, load, save
from .kurallar import blocking, lint
from .model import INTEGRITY_NOTICE, format_tarih, kisi_bilgisi, load_settings
from .turler import TURLER

KENDI_IMZALI = ("tutanak", "dilekce", "bilgi_notu")  # signed by their own makers, not by an office


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _match(rule_value: Any, value: str) -> bool:
    return rule_value in (None, "", "*") or rule_value == value


def yetkili_makam(settings: dict[str, Any], r: dict[str, Any]) -> str | None:
    """Title that must sign this letter, from the institution's signature authority table."""
    for rule in settings.get("imza_yetkileri") or []:
        if (_match(rule.get("tur"), r["tur"]) and _match(rule.get("duzey"), r.get("muhatap_duzeyi", ""))
                and _match(rule.get("gizlilik"), r.get("gizlilik", ""))):
            return str(rule["unvan"])
    return None


def imza_yetkisi(settings: dict[str, Any], actor: str, r: dict[str, Any], *, bugun: date | None = None
                 ) -> dict[str, str]:
    """How `actor` may sign: in their own name, by delegation ('a.') or as proxy ('V.'). Raises if not at all."""
    who = kisi_bilgisi(settings, actor)
    makam = yetkili_makam(settings, r)
    base = {"ad": who["ad"], "soyad": who["soyad"], "unvan": who["unvan"], "yetki": "", "makam": ""}
    if makam is None or who["unvan"] == makam or r["tur"] in KENDI_IMZALI:
        return base
    today = (bugun or date.today()).isoformat()
    for v in settings.get("vekalet") or []:
        if v.get("makam") == makam and v.get("vekil") == actor and v.get("baslangic", "") <= today <= v.get(
                "bitis", "9999"):
            return {**base, "yetki": "V.", "makam": makam}
    for d in settings.get("yetki_devri") or []:
        if d.get("makam") == makam and d.get("devralan_unvan") == who["unvan"] and _match(d.get("tur"), r["tur"]):
            return {**base, "yetki": "a.", "makam": makam}
    raise PermissionDeniedError(
        f"'{actor}' ({who['unvan'] or 'unvanı yok'}) bu belgeyi imzalamaya yetkili değil; yetkili makam: {makam}.")


def _akis(doc: dict[str, Any]) -> dict[str, Any]:
    flow = doc.setdefault("flow", {"events": []})
    return flow.setdefault("resmi", {})


def _step(kernel: DistraKernel, node_id: str, doc: dict[str, Any], tur: str, actor: str, detail: str = "") -> dict[str, Any]:
    settings = load_settings(kernel)
    who = kisi_bilgisi(settings, actor)
    step = {"tur": tur, "actor": actor, "at": _now(), **who, "digest": paper_content_digest(doc)}
    _akis(doc).setdefault("adimlar", []).append(step)
    doc["flow"]["events"].append({"action": f"resmi_{tur}", "actor": actor, "at": step["at"]})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), node_id, f"resmi_{tur}", actor, detail)  # noqa: SLF001
    return step


@one_change
def akis_baslat(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    imzaci: str,
    parafcilar: list[str] | None = None,
    koordinasyon: list[str] | None = None,
    gorus: list[str] | None = None,
    olur_makami: str | None = None,
) -> dict[str, Any]:
    """Plan the route: initials from junior to senior, coordinating units, then the signature.

    For an 'olur', `imzaci` proposes, `gorus` are the intermediate offices and `olur_makami` approves.
    """
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = load(kernel, evrak_id)
    akis = _akis(doc)
    if akis.get("adimlar"):
        raise ResmiError("İş akışı başladıktan sonra paraf zinciri değiştirilemez.")
    r = doc["resmi"]
    people = [*(parafcilar or []), *(koordinasyon or []), *(gorus or []), imzaci] + ([olur_makami] if olur_makami else [])
    if len(set(people)) != len(people):
        raise PaperValidationError("Aynı kişi iş akışında iki kez yer alamaz.")
    if r["tur"] == "olur" and not olur_makami:
        raise PaperValidationError("Olur yazısında olur verecek makam belirtilir.")
    settings = load_settings(kernel)
    signer_role = olur_makami if r["tur"] == "olur" else imzaci
    assert signer_role is not None
    imza_yetkisi(settings, signer_role, r)  # refuse a route whose final signer has no authority
    if r["tur"] == "olur":
        r["imzacilar"] = [{**kisi_bilgisi(settings, imzaci), "yetki": "", "makam": ""}]
    elif not (r["tur"] == "tutanak" and len(r.get("imzacilar") or []) >= 2):  # members' lines stay as written
        r["imzacilar"] = [dict(imza_yetkisi(settings, imzaci, r))]
    akis.update({"parafcilar": list(parafcilar or []), "koordinasyon": list(koordinasyon or []),
                 "gorus": list(gorus or []), "imzaci": imzaci, "olur_makami": olur_makami, "adimlar": []})
    doc["flow"]["events"].append({"action": "resmi_akis", "actor": actor, "at": _now()})
    with kernel._tx():  # noqa: SLF001
        _log(kernel, kernel._get_conn(), node.id, "resmi_akis", actor,  # noqa: SLF001
             f"paraf={','.join(parafcilar or [])} koordinasyon={','.join(koordinasyon or [])} imza={imzaci}")
    return save(kernel, node, doc)


def siradaki(doc: dict[str, Any]) -> dict[str, Any] | None:
    """Who acts next, and how."""
    akis = (doc.get("flow") or {}).get("resmi") or {}
    if "imzaci" not in akis:
        return None
    done = [(s["tur"], s["actor"]) for s in akis.get("adimlar") or []]
    for p in akis["parafcilar"]:
        if ("paraf", p) not in done:
            return {"tur": "paraf", "kisiler": [p]}
    open_coord = [k for k in akis["koordinasyon"] if ("koordinasyon", k) not in done]
    if open_coord:
        return {"tur": "koordinasyon", "kisiler": open_coord}
    if ("imza", akis["imzaci"]) not in done:
        return {"tur": "imza", "kisiler": [akis["imzaci"]]}
    for g in akis.get("gorus") or []:
        if ("gorus", g) not in done:
            return {"tur": "gorus", "kisiler": [g]}
    if akis.get("olur_makami") and ("olur", akis["olur_makami"]) not in done:
        return {"tur": "olur", "kisiler": [akis["olur_makami"]]}
    return None


def _expect(doc: dict[str, Any], tur: str, actor: str) -> None:
    if (doc.get("flow") or {}).get("locked"):
        raise ResmiError("Belge imzalandı; iş akışı tamamlandı.")
    nxt = siradaki(doc)
    if nxt is None:
        raise ResmiError("Önce iş akışı (paraf zinciri ve imzacı) belirlenmelidir.")
    if nxt["tur"] != tur or actor not in nxt["kisiler"]:
        who = ", ".join(nxt["kisiler"])
        raise PermissionDeniedError(f"Sıradaki adım '{nxt['tur']}' ve {who} kişisine ait.")


@one_change
def paraf(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    node, doc = load(kernel, evrak_id)
    _expect(doc, "paraf", actor)
    _step(kernel, node.id, doc, "paraf", actor)
    return save(kernel, node, doc)


@one_change
def koordine_et(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    node, doc = load(kernel, evrak_id)
    _expect(doc, "koordinasyon", actor)
    _step(kernel, node.id, doc, "koordinasyon", actor)
    return save(kernel, node, doc)


def _check_unchanged(doc: dict[str, Any]) -> None:
    digest = paper_content_digest(doc)
    for s in _akis(doc).get("adimlar") or []:
        if s.get("digest") != digest:
            raise ResmiError(f"'{s['actor']}' adımından sonra içerik değişti; paraflar yenilenmelidir.")


def _seal(kernel: DistraKernel, node_id: str, doc: dict[str, Any], signer: str) -> None:
    akis = _akis(doc)
    base = paper_content_digest(doc)
    digest = hashlib.sha256(f"{base}|{akis.get('sayi', '')}|{akis.get('tarih', '')}".encode()).hexdigest()
    at = _now()
    value = _seal_value(kernel, node_id, digest, signer, at)
    akis["dogrulama"] = {"kod": f"{value[:4]}-{value[4:8]}".upper(), "value": value, "digest": digest,
                         "signer": signer, "at": at, "notice": INTEGRITY_NOTICE}
    doc["flow"]["locked"] = True
    from .eortam import kod_kaydet

    kod_kaydet(kernel, akis["dogrulama"]["kod"], node_id)


@one_change
def imzala(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    """Sign: all initials and coordination first, authority checked, rules clean, then lock and seal."""
    node, doc = load(kernel, evrak_id)
    akis = _akis(doc)
    if akis.get("imzaci") and actor != akis["imzaci"]:
        imza_yetkisi(load_settings(kernel), actor, doc["resmi"])  # an outsider without authority is refused
        raise PermissionDeniedError(f"Bu belgeyi imzalayacak kişi '{akis['imzaci']}' olarak belirlendi.")
    _expect(doc, "imza", actor)
    r = doc["resmi"]
    settings = load_settings(kernel)
    if r["tur"] != "olur":
        imza_yetkisi(settings, actor, r)
    needs_number = "kural_sayi" not in TURLER[r["tur"]].get("atla", ())
    if needs_number and not akis.get("sayi") and r["tur"] != "olur":
        raise ResmiError("İmzadan önce sayı alınmalıdır (E sayısı belge hazırlanırken alınır).")
    errors = blocking(lint(effective(doc)))
    if errors:
        raise ResmiError("Kurallara aykırılık var: " + "; ".join(f"md. {e['md']}: {e['mesaj']}" for e in errors))
    _check_unchanged(doc)
    if r["tur"] != "olur":
        akis["tarih"] = format_tarih(None)
    _step(kernel, node.id, doc, "imza", actor)
    if r["tur"] != "olur":
        _seal(kernel, node.id, doc, actor)
    return save(kernel, node, doc)


@one_change
def gorus_ver(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    """Intermediate office joins an 'olur' with 'Uygun görüşle arz ederim.' (md. 20)."""
    node, doc = load(kernel, evrak_id)
    _expect(doc, "gorus", actor)
    _check_unchanged(doc)
    _step(kernel, node.id, doc, "gorus", actor, "Uygun görüşle arz ederim.")
    return save(kernel, node, doc)


@one_change
def olur_ver(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any]:
    """The office approves ('OLUR'). The document's date is the moment of approval."""
    node, doc = load(kernel, evrak_id)
    _expect(doc, "olur", actor)
    imza_yetkisi(load_settings(kernel), actor, doc["resmi"])
    _check_unchanged(doc)
    _akis(doc)["tarih"] = format_tarih(None)
    _step(kernel, node.id, doc, "olur", actor, "OLUR")
    _seal(kernel, node.id, doc, actor)
    return save(kernel, node, doc)


def dogrula(kernel: DistraKernel, evrak_id: str) -> dict[str, Any]:
    """Check the integrity seal against the stored document."""
    node, doc = load(kernel, evrak_id)
    akis = _akis(doc)
    d = akis.get("dogrulama")
    if not d:
        return {"muhurlu": False, "gecerli": False, "neden": "Belgede mühür yok."}
    digest = hashlib.sha256(
        f"{paper_content_digest(doc)}|{akis.get('sayi', '')}|{akis.get('tarih', '')}".encode()).hexdigest()
    expected = _seal_value(kernel, node.id, d["digest"], d["signer"], d["at"])
    if not hmac.compare_digest(expected, d["value"]):
        return {"muhurlu": True, "gecerli": False, "neden": "Mühür kaydı değiştirilmiş."}
    if digest != d["digest"]:
        return {"muhurlu": True, "gecerli": False, "neden": "Belge mühürden sonra değiştirilmiş."}
    return {"muhurlu": True, "gecerli": True, "kod": d["kod"], "imzalayan": d["signer"], "zaman": d["at"],
            "not": INTEGRITY_NOTICE}


def islem_gunlugu(kernel: DistraKernel, evrak_id: str) -> list[dict[str, Any]]:
    rows = kernel._get_conn().execute(  # noqa: SLF001
        "SELECT action, actor, detail, at FROM evrak_flow WHERE evrak_id = ? AND action LIKE 'resmi_%' ORDER BY id",
        (evrak_id,)).fetchall()
    return [dict(r) for r in rows]
