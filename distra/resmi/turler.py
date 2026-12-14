"""Official document types (#57): required fields and type rules.

Types: üst yazı, olur, dağıtımlı yazı, talep, tekit, tutanak, dilekçe, ret/iade, aslı gibidir,
and from the guide: genelge and bilgi notu.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from .kurallar import Finding, _f

Check = Callable[[dict[str, Any]], list[Finding]]


def _need(r: dict[str, Any], *keys: str) -> list[Finding]:
    out = []
    for key in keys:
        value = r.get(key) if key in r else (r.get("ek_alanlar") or {}).get(key)
        if not value:
            out.append(_f("tür", f"alan_{key}", f"Bu belge türünde '{key}' alanı zorunludur."))
    return out


def _ust_yazi(r: dict[str, Any]) -> list[Finding]:
    return _need(r, "konu", "metin")


def _olur(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "konu", "metin")
    if r["muhatap"]["tip"] != "makam" or not r["muhatap"]["ad"]:
        out.append(_f("20", "olur_makam", "Olur yazısı onay verecek makama ('... MAKAMINA') yazılır."))
    return out


def _dagitimli(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "konu", "metin")
    if r["muhatap"]["tip"] != "dagitim":
        out.append(_f("14", "dagitimli_muhatap", "Dağıtımlı yazıda muhatap 'DAĞITIM YERLERİNE' olur."))
    return out


def _talep(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "konu", "metin")
    if (r.get("ek_alanlar") or {}).get("talep_turu") not in ("belge", "bilgi"):
        out.append(_f("34", "talep_turu", "Talep yazısında talep türü 'belge' ya da 'bilgi' (görüş) olmalıdır."))
    return out


def _tekit(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "konu", "metin")
    if not r.get("ilgi"):
        out.append(_f("34", "tekit_ilgi", "Tekit yazısı cevaplanmayan yazıyı ilgi olarak gösterir."))
    return out


def _tutanak(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "metin")
    ek = r.get("ek_alanlar") or {}
    if not ek.get("yer"):
        out.append(_f("tür", "tutanak_yer", "Tutanakta düzenlendiği yer yazılır."))
    if len(r.get("imzacilar") or []) < 2:
        out.append(_f("tür", "tutanak_imza", "Tutanağı en az iki kişi imzalar."))
    return out


def _dilekce(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "metin")
    ek = r.get("ek_alanlar") or {}
    if not ek.get("adres"):
        out.append(_f("tür", "dilekce_adres", "Dilekçede dilekçe sahibinin adresi yazılır."))
    if len(r.get("imzacilar") or []) != 1:
        out.append(_f("tür", "dilekce_imza", "Dilekçeyi dilekçe sahibi imzalar."))
    return out


def _ret_iade(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "konu", "metin", "gerekce")
    if not r.get("ilgi"):
        out.append(_f("tür", "ret_ilgi", "Ret ya da iade yazısı geri çevrilen belgeyi ilgi olarak gösterir."))
    return out


def _asli_gibidir(r: dict[str, Any]) -> list[Finding]:
    return _need(r, "kaynak_evrak_id", "tasdik_eden")


def _genelge(r: dict[str, Any]) -> list[Finding]:
    out = _need(r, "konu", "metin", "genelge_no")
    if r["muhatap"]["tip"] != "dagitim":
        out.append(_f("tür", "genelge_muhatap", "Genelge 'DAĞITIM YERLERİNE' gönderilir."))
    return out


def _bilgi_notu(r: dict[str, Any]) -> list[Finding]:
    return _need(r, "konu", "metin", "hazirlayan")


_NO_MUHATAP = ("kural_muhatap", "kural_dagitim")
TURLER: dict[str, dict[str, Any]] = {
    "ust_yazi": {"ad": "Üst yazı", "kontrol": _ust_yazi},
    "olur": {"ad": "Olur yazısı", "kontrol": _olur, "atla": ("kural_muhatap",)},
    "dagitimli": {"ad": "Dağıtımlı yazı", "kontrol": _dagitimli},
    "talep": {"ad": "Talep yazısı", "kontrol": _talep},
    "tekit": {"ad": "Tekit yazısı", "kontrol": _tekit},
    "tutanak": {"ad": "Tutanak", "kontrol": _tutanak, "atla": _NO_MUHATAP + ("kural_sayi", "kural_konu"),
                "baslik_metni": "TUTANAK"},
    "dilekce": {"ad": "Dilekçe", "kontrol": _dilekce,
                "atla": ("kural_sayi", "kural_baslik", "kural_iletisim", "kural_konu")},
    "ret_iade": {"ad": "Ret / iade yazısı", "kontrol": _ret_iade},
    "asli_gibidir": {"ad": "Aslı gibidir onayı", "kontrol": _asli_gibidir,
                     "atla": _NO_MUHATAP + ("kural_sayi", "kural_konu", "kural_metin")},
    "genelge": {"ad": "Genelge", "kontrol": _genelge, "baslik_metni": "GENELGE"},
    "bilgi_notu": {"ad": "Bilgi notu", "kontrol": _bilgi_notu, "atla": _NO_MUHATAP + ("kural_sayi",),
                   "baslik_metni": "BİLGİ NOTU"},
}


def tur_listesi() -> dict[str, str]:
    return {k: v["ad"] for k, v in TURLER.items()}
