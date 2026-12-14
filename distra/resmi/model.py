"""Official correspondence model (#55, #56): structured fields of an official letter.

The page is always produced from these fields, so the date and number shown on the page
are the metadata (Yönetmelik md. 28/3). Nothing here imitates e-Devlet or claims a legal
electronic signature; institution numbers are distRA unit ids, never real DETSİS numbers.
"""

from __future__ import annotations

import json
import os
import re
from datetime import date, datetime
from pathlib import Path
from typing import Any

from ..kernel import DistraKernel
from ..paper import PaperValidationError

RESMI_KIND = "resmi_yazi"
SETTINGS_FILE = "resmi_kurum.json"
DEFAULT_KURUM_NO = "DST00001"  # distRA unit id; deliberately not in DETSİS form
INTEGRITY_NOTICE = "Bu belge distRA iç bütünlük mührüyle mühürlenmiştir; yasal elektronik imza değildir."

MUHATAP_TIPLERI = ("idare", "kisi", "dagitim", "makam", "yok")
DUZEYLER = ("ast", "ust", "es", "karma", "kisi")
KAPANIS = {
    "ast": "Bilgilerinizi rica ederim.",
    "ust": "Bilgilerinize arz ederim.",
    "es": "Bilgilerinize arz ederim.",
    "karma": "Bilgilerinize arz ve rica ederim.",
    "kisi": "Saygılarımla.",
}
IVEDILIK = ("", "ACELE", "GÜNLÜDÜR")
GIZLILIK = ("", "HİZMETE ÖZEL", "GİZLİ", "ÇOK GİZLİ", "KİŞİYE ÖZEL")
YETKI = ("", "a.", "V.")
AYLAR = ("Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım",
         "Aralık")
# Fixed-date national holidays; movable religious holidays are added per year in the settings file.
SABIT_TATILLER = ("01-01", "04-23", "05-01", "05-19", "07-15", "08-30", "10-29")


# ----------------------------------------------------------------------------
# Turkish text helpers
# ----------------------------------------------------------------------------
def tr_upper(text: str) -> str:
    return text.replace("i", "İ").replace("ı", "I").upper()


def tr_lower(text: str) -> str:
    return text.replace("I", "ı").replace("İ", "i").lower()


def tr_title(text: str) -> str:
    small = {"ve", "ile", "veya", "ya", "da", "de", "ki", "için"}
    words = text.split()
    out = []
    for i, w in enumerate(words):
        low = tr_lower(w)
        out.append(low if i and low in small else tr_upper(low[:1]) + low[1:])
    return " ".join(out)


def format_tarih(value: str | date | None, *, uzun: bool = False) -> str:
    """`GG.AA.YYYY` (md. 12) or the long form `10 Ekim 2019`."""
    if value is None or value == "":
        d = date.today()
    elif isinstance(value, date):
        d = value
    else:
        d = parse_tarih(str(value))
    return f"{d.day} {AYLAR[d.month - 1]} {d.year}" if uzun else d.strftime("%d.%m.%Y")


def parse_tarih(value: str) -> date:
    value = value.strip()
    for fmt in ("%Y-%m-%d", "%d.%m.%Y"):
        try:
            return datetime.strptime(value[:10], fmt).date()
        except ValueError:
            pass
    m = re.fullmatch(r"(\d{1,2}) (\w+) (\d{4})", value)
    if m and m.group(2) in AYLAR:
        return date(int(m.group(3)), AYLAR.index(m.group(2)) + 1, int(m.group(1)))
    raise PaperValidationError(f"Tarih anlaşılamadı: {value!r} (GG.AA.YYYY ya da YYYY-AA-GG).")


def kisi_adi(ad: str, soyad: str) -> str:
    """`Ad SOYAD` (md. 14, 17)."""
    return f"{' '.join(tr_upper(p[:1]) + p[1:] for p in ad.split())} {tr_upper(soyad)}".strip()


# ----------------------------------------------------------------------------
# Institution settings (unit number, file plan, signature authority, people)
# ----------------------------------------------------------------------------
def _settings_path(kernel: DistraKernel) -> Path:
    return Path(kernel.root_dir) / SETTINGS_FILE


def default_settings() -> dict[str, Any]:
    return {
        "kurum_no": DEFAULT_KURUM_NO,
        # "T.C." only in an installation that really belongs to that institution (#55 honesty rules)
        "ust_baslik": "",
        "idare": "",
        "birim": "",
        "iletisim": {},
        "dosya_plani": {"010.01": "Genel yazışmalar", "903.07.02": "Bilgi işlem hizmetleri"},
        "tatiller": [],
        "kisiler": {},
        "imza_yetkileri": [],
        "yetki_devri": [],
        "vekalet": [],
        "evrak_servisi_masa_id": None,
    }


def load_settings(kernel: DistraKernel) -> dict[str, Any]:
    path = _settings_path(kernel)
    data = default_settings()
    if path.exists():
        data.update(json.loads(path.read_text(encoding="utf-8")))
    return data


def save_settings(kernel: DistraKernel, changes: dict[str, Any]) -> dict[str, Any]:
    data = load_settings(kernel)
    unknown = set(changes) - set(default_settings())
    if unknown:
        raise PaperValidationError(f"Bilinmeyen kurum ayarı: {', '.join(sorted(unknown))}")
    data.update(changes)
    if not re.fullmatch(r"[0-9A-Z]{3,16}", str(data["kurum_no"])):
        raise PaperValidationError("Kurum numarası 3-16 büyük harf ya da rakam olmalıdır.")
    for code in data["dosya_plani"]:
        if not re.fullmatch(r"\d{3}(\.\d{2}){0,3}", code):
            raise PaperValidationError(f"Dosya planı kodu '{code}' 903.07.02 biçiminde olmalıdır.")
    path = _settings_path(kernel)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return data


def kisi_bilgisi(settings: dict[str, Any], actor: str) -> dict[str, str]:
    """Name and title of a distRA actor, from the institution's people table."""
    info = (settings.get("kisiler") or {}).get(actor) or {}
    return {"ad": str(info.get("ad") or actor), "soyad": str(info.get("soyad") or ""),
            "unvan": str(info.get("unvan") or "")}


# ----------------------------------------------------------------------------
# Normalising the fields
# ----------------------------------------------------------------------------
def _lines(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [s.strip() for s in value.splitlines() if s.strip()]
    return [str(v).strip() for v in value if str(v).strip()]


def normalize(fields: dict[str, Any], settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Clean the user's fields into the stored structure (no rule checks: see lint)."""
    settings = settings or default_settings()
    f = dict(fields)
    muhatap = f.get("muhatap") or {}
    if isinstance(muhatap, str):
        muhatap = {"tip": "idare", "ad": muhatap}
    tip = str(muhatap.get("tip") or "idare")
    if tip not in MUHATAP_TIPLERI:
        raise PaperValidationError(f"Muhatap tipi şunlardan biri olmalıdır: {', '.join(MUHATAP_TIPLERI)}")
    ilgi = []
    for item in f.get("ilgi") or []:
        if isinstance(item, str):
            item = {"metin": item}
        ilgi.append({"metin": str(item.get("metin") or "").strip(), "tarih": str(item.get("tarih") or "")})
    ekler = []
    for item in f.get("ekler") or []:
        if isinstance(item, str):
            item = {"ad": item}
        ekler.append({"ad": str(item.get("ad") or "").strip(), "aciklama": str(item.get("aciklama") or "").strip(),
                      "gonderilmedi": bool(item.get("gonderilmedi"))})
    dagitim = f.get("dagitim") or {}
    ivedilik = str(f.get("ivedilik") or "")
    if ivedilik not in IVEDILIK:
        raise PaperValidationError("İvedilik boş, ACELE ya da GÜNLÜDÜR olmalıdır.")
    gizlilik = str(f.get("gizlilik") or "")
    if gizlilik not in GIZLILIK:
        raise PaperValidationError(f"Gizlilik derecesi şunlardan biri olmalıdır: {', '.join(g for g in GIZLILIK if g)}")
    duzey = str(f.get("muhatap_duzeyi") or ("kisi" if tip == "kisi" else "es"))
    if duzey not in DUZEYLER:
        raise PaperValidationError(f"Muhatap düzeyi şunlardan biri olmalıdır: {', '.join(DUZEYLER)}")
    return {
        "tur": str(f.get("tur") or "ust_yazi"),
        "baslik": {
            "ust": str((f.get("baslik") or {}).get("ust") or settings.get("ust_baslik") or ""),
            "idare": str((f.get("baslik") or {}).get("idare") or f.get("idare") or settings.get("idare") or ""),
            "birim": str((f.get("baslik") or {}).get("birim") or f.get("birim") or settings.get("birim") or ""),
            "alt_birim": str((f.get("baslik") or {}).get("alt_birim") or f.get("alt_birim") or ""),
        },
        "logo_sayisi": int(f.get("logo_sayisi") or 0),
        "sayi": str(f.get("sayi") or ""),
        "dosya_plani_kodu": str(f.get("dosya_plani_kodu") or "010.01"),
        "tarih": str(f.get("tarih") or ""),
        "konu": str(f.get("konu") or "").strip(),
        "muhatap": {"tip": tip, "ad": str(muhatap.get("ad") or "").strip(),
                    "birim": str(muhatap.get("birim") or "").strip(),
                    "adres": str(muhatap.get("adres") or "").strip()},
        "muhatap_duzeyi": duzey,
        "ilgi": ilgi,
        "metin": _lines(f.get("metin")),
        "kapanis": str(f.get("kapanis") or ""),
        "ekler": ekler,
        "dagitim": {"geregi": _lines(dagitim.get("geregi")), "bilgi": _lines(dagitim.get("bilgi"))},
        "iletisim": {**(settings.get("iletisim") or {}), **(f.get("iletisim") or {})},
        "ivedilik": ivedilik,
        "sure_gun": int(f.get("sure_gun") or 0),
        "gizlilik": gizlilik,
        "imzacilar": [dict(i) for i in f.get("imzacilar") or []],
        "ek_alanlar": dict(f.get("ek_alanlar") or {}),
    }


def kapanis_cumlesi(r: dict[str, Any]) -> str:
    return r.get("kapanis") or KAPANIS.get(r.get("muhatap_duzeyi") or "es", KAPANIS["es"])


def muhatap_satirlari(r: dict[str, Any]) -> list[str]:
    m = r["muhatap"]
    if m["tip"] == "yok":
        return []
    if m["tip"] == "dagitim":
        return ["DAĞITIM YERLERİNE"]
    if m["tip"] == "kisi":
        lines = [f"Sayın {m['ad']}"]
        return lines + _lines(m.get("adres"))
    lines = [tr_upper(m["ad"])]
    if m.get("birim"):
        lines.append(f"({m['birim']})")
    if m.get("adres"):
        lines += _lines(m["adres"])
    return lines


def ilgi_satirlari(r: dict[str, Any]) -> list[str]:
    items = r.get("ilgi") or []
    if len(items) == 1:
        return [items[0]["metin"]]
    return [f"{chr(97 + i)}) {it['metin']}" for i, it in enumerate(items)]
