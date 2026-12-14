"""Rule checker for official letters (#56): each finding names the article it comes from.

Severity "hata" blocks signing; "uyari" is shown but does not block.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from .model import YETKI, kapanis_cumlesi, parse_tarih, tr_lower, tr_upper

SAYI_RE = re.compile(r"^(?P<ortam>[EZO])-(?P<kurum>[0-9A-Z]{3,16})-(?P<plan>\d{3}(?:\.\d{2}){0,3})-(?P<no>\d+)$")
TARIH_RE = re.compile(r"^(\d{2}\.\d{2}\.\d{4}|\d{1,2} (Ocak|Şubat|Mart|Nisan|Mayıs|Haziran|Temmuz|Ağustos|Eylül|Ekim|"
                      r"Kasım|Aralık) \d{4})$")
_SMALL = {"ve", "ile", "veya", "ya", "da", "de", "ki", "için"}
_YONELME = ("A", "E", "YA", "YE", "NA", "NE")

Finding = dict[str, str]
Rule = Callable[[dict[str, Any], str], list[Finding]]


def _f(md: str, kod: str, mesaj: str, seviye: str = "hata") -> Finding:
    return {"md": md, "kod": kod, "mesaj": mesaj, "seviye": seviye}


def kural_baslik(r: dict[str, Any], tur: str) -> list[Finding]:
    out = []
    idare = r["baslik"]["idare"].strip()
    if not idare:
        out.append(_f("10", "baslik_idare_yok", "Başlıkta idare adı yok."))
    elif tr_upper(idare) != idare:
        out.append(_f("10", "baslik_idare_kucuk", "İdare adı başlıkta büyük harfle yazılır."))
    if r.get("logo_sayisi", 0) > 2:
        out.append(_f("9", "logo_fazla", "Başlıkta en fazla iki logo bulunabilir."))
    return out


def kural_sayi(r: dict[str, Any], tur: str) -> list[Finding]:
    sayi = r.get("sayi") or ""
    if not sayi:
        return [_f("11", "sayi_yok", "Belgeye henüz sayı alınmamış.", "uyari")]
    if not SAYI_RE.match(sayi):
        return [_f("11", "sayi_bicim", "Sayı <E|Z|O>-<kurum no>-<dosya planı kodu>-<kayıt no> biçiminde olmalıdır.")]
    return []


def kural_tarih(r: dict[str, Any], tur: str) -> list[Finding]:
    tarih = r.get("tarih") or ""
    if tarih and not TARIH_RE.match(tarih):
        return [_f("12", "tarih_bicim", "Tarih GG.AA.YYYY ya da '10 Ekim 2019' biçiminde yazılır.")]
    return []


def kural_konu(r: dict[str, Any], tur: str) -> list[Finding]:
    konu = r.get("konu") or ""
    if not konu:
        return [_f("13", "konu_yok", "Konu yazılmamış.")]
    out = []
    if konu[-1] in ".,;:!?":
        out.append(_f("13", "konu_noktalama", "Konunun sonunda noktalama işareti bulunmaz."))
    for i, word in enumerate(konu.split()):
        first = word.lstrip("(\"'")[:1]
        if first.isalpha() and not (i and tr_lower(word) in _SMALL) and tr_upper(first) != first:
            out.append(_f("13", "konu_buyuk_harf", "Konudaki kelimelerin baş harfleri büyük yazılır."))
            break
    return out


def kural_muhatap(r: dict[str, Any], tur: str) -> list[Finding]:
    m = r["muhatap"]
    if m["tip"] == "yok":
        return []
    if m["tip"] == "dagitim":
        if not r["dagitim"]["geregi"]:
            return [_f("14", "dagitim_listesi_yok", "Muhatap 'DAĞITIM YERLERİNE' ise dağıtım listesi gerekir.")]
        return []
    if not m["ad"]:
        return [_f("14", "muhatap_yok", "Muhatap yazılmamış.")]
    if m["tip"] == "kisi":
        parts = m["ad"].split()
        if len(parts) < 2 or tr_upper(parts[-1]) != parts[-1]:
            return [_f("14", "muhatap_kisi_bicim", "Gerçek kişi muhatap 'Sayın Ad SOYAD' biçiminde yazılır.")]
        return []
    if not tr_upper(m["ad"]).endswith(_YONELME):
        return [_f("14", "muhatap_yonelme", "İdare muhatap yönelme ekiyle yazılır (ör. '...BAKANLIĞINA').")]
    return []


def kural_ilgi(r: dict[str, Any], tur: str) -> list[Finding]:
    out = []
    items = r.get("ilgi") or []
    for it in items:
        if it["metin"] and not it["metin"].endswith("."):
            out.append(_f("15", "ilgi_nokta", "Her ilginin sonuna nokta konur."))
            break
    dates = []
    for it in items:
        if it.get("tarih"):
            try:
                dates.append(parse_tarih(it["tarih"]))
            except ValueError:
                out.append(_f("15", "ilgi_tarih", f"İlgi tarihi anlaşılamadı: {it['tarih']}"))
    if dates != sorted(dates):
        out.append(_f("15/5", "ilgi_sira", "İlgiler eskiden yeniye doğru sıralanır."))
    return out


def kural_metin(r: dict[str, Any], tur: str) -> list[Finding]:
    if not r.get("metin"):
        return [_f("16", "metin_yok", "Metin yazılmamış.")]
    out = []
    last = r["metin"][-1]
    duzey = r.get("muhatap_duzeyi")
    if duzey in ("ust", "es") and "rica ederim" in last and "arz" not in last:
        out.append(_f("16/12", "kapanis_ust", "Üst ve eş düzeydeki makamlara yazı '... arz ederim.' ile biter.",
                      "uyari"))
    if duzey == "ast" and "arz ederim" in last:
        out.append(_f("16/12", "kapanis_ast", "Alt makamlara yazı '... rica ederim.' ile biter.", "uyari"))
    if re.search(r"\d,\d{3}\b", " ".join(r["metin"])):
        out.append(_f("16", "binlik_ayirici", "Binlik ayırıcı nokta, ondalık ayırıcı virgüldür.", "uyari"))
    if not kapanis_cumlesi(r):
        out.append(_f("16/12", "kapanis_yok", "Kapanış cümlesi yok."))
    return out


def kural_imza(r: dict[str, Any], tur: str) -> list[Finding]:
    out = []
    for imz in r.get("imzacilar") or []:
        if not imz.get("ad") or not imz.get("soyad"):
            out.append(_f("17", "imza_ad", "İmzacının adı ve soyadı yazılır."))
        elif tr_upper(imz["soyad"]) != imz["soyad"]:
            out.append(_f("17", "imza_soyad", "İmzacının soyadı büyük harfle yazılır."))
        if imz.get("yetki", "") not in YETKI:
            out.append(_f("17", "imza_yetki", "Yetki ibaresi 'a.' (yetki devri) ya da 'V.' (vekâlet) olabilir."))
        elif imz.get("yetki") and not imz.get("makam"):
            out.append(_f("17", "imza_makam", "Yetki devri ya da vekâlette adına imzalanan makam yazılır."))
        if not imz.get("unvan"):
            out.append(_f("17", "imza_unvan", "İmzacının unvanı yazılır."))
    return out


def kural_ek(r: dict[str, Any], tur: str) -> list[Finding]:
    for ek in r.get("ekler") or []:
        if not ek["ad"]:
            return [_f("18", "ek_ad", "Ekin adı yazılır.")]
    return []


def kural_dagitim(r: dict[str, Any], tur: str) -> list[Finding]:
    both = set(r["dagitim"]["geregi"]) & set(r["dagitim"]["bilgi"])
    if both:
        return [_f("19", "dagitim_cift", f"Aynı yer hem gereği hem bilgi için yazılmış: {', '.join(sorted(both))}")]
    return []


def kural_iletisim(r: dict[str, Any], tur: str) -> list[Finding]:
    if not (r.get("iletisim") or {}).get("adres"):
        return [_f("24", "iletisim_adres", "İletişim bilgilerinde idarenin adresi bulunur.", "uyari")]
    return []


def kural_ivedilik(r: dict[str, Any], tur: str) -> list[Finding]:
    if r.get("ivedilik") == "GÜNLÜDÜR" and r.get("sure_gun", 0) <= 0:
        return [_f("26", "gunludur_sure", "GÜNLÜDÜR yazıda cevap süresi (gün) belirtilir.")]
    return []


GENEL_KURALLAR: tuple[Rule, ...] = (kural_baslik, kural_sayi, kural_tarih, kural_konu, kural_muhatap, kural_ilgi,
                                    kural_metin, kural_imza, kural_ek, kural_dagitim, kural_iletisim, kural_ivedilik)


def lint(r: dict[str, Any]) -> list[Finding]:
    """Run the general rules and the rules of the letter's type."""
    from .turler import TURLER

    tur = r.get("tur") or "ust_yazi"
    spec = TURLER.get(tur)
    skip = set(spec.get("atla", ())) if spec else set()
    findings: list[Finding] = []
    for rule in GENEL_KURALLAR:
        if rule.__name__ not in skip:
            findings.extend(rule(r, tur))
    if spec:
        findings.extend(spec["kontrol"](r))
    else:
        findings.append(_f("-", "tur_bilinmiyor", f"Bilinmeyen belge türü: {tur}"))
    return findings


def blocking(findings: list[Finding]) -> list[Finding]:
    return [f for f in findings if f["seviye"] == "hata"]
