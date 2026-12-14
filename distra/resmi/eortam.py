"""Electronic medium twin (#61): metadata, the flow log chain with daily seals, verification by code.

The flow log (evrak_flow table) is chained: each row's hash covers the previous hash and the
row. Once a day the chain head is sealed with distRA's HMAC secret. Deleting or changing a
row breaks the chain and is reported. This is distRA's own integrity mechanism; it does not
imitate e-Devlet verification and is not a qualified electronic signature or time stamp.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import UTC, date, datetime
from typing import Any

from ..evrak_flow import _seal_secret
from ..kernel import DistraKernel
from .belge import effective, load

GENESIS = "0" * 64


def _now() -> str:
    return datetime.now(UTC).isoformat()


def ustveri(doc: dict[str, Any]) -> dict[str, Any]:
    """Metadata of an official letter (md. 3/p, 28). The page is produced from these same values."""
    r = effective(doc)
    akis = (doc.get("flow") or {}).get("resmi") or {}
    steps = akis.get("adimlar") or []
    return {
        "gonderen": " / ".join(x for x in (r["baslik"]["idare"], r["baslik"]["birim"]) if x),
        "muhatap": r["muhatap"],
        "konu": r["konu"],
        "tarih": r.get("tarih", ""),
        "sayi": r.get("sayi", ""),
        "gizlilik": r.get("gizlilik", ""),
        "ivedilik": r.get("ivedilik", ""),
        "sure_gun": r.get("sure_gun", 0),
        "ilgiler": [i["metin"] for i in r.get("ilgi") or []],
        "ekler": [e["ad"] for e in r.get("ekler") or []],
        "dosya_plani_kodu": r.get("dosya_plani_kodu", ""),
        "paraf_zinciri": [{"tur": s["tur"], "kisi": s["actor"], "unvan": s.get("unvan", ""), "at": s["at"]}
                          for s in steps if s["tur"] in ("paraf", "koordinasyon", "gorus")],
        "imzalayan": next((s["actor"] for s in steps if s["tur"] in ("imza", "olur")), None)
        if (doc.get("flow") or {}).get("locked") else None,
        "dogrulama_kodu": (akis.get("dogrulama") or {}).get("kod"),
        "kurum_alanlari": dict((r.get("ek_alanlar") or {}).get("ustveri") or {}),
    }


def belge_ustverisi(kernel: DistraKernel, evrak_id: str) -> dict[str, Any]:
    return ustveri(load(kernel, evrak_id)[1])


def kod_kaydet(kernel: DistraKernel, kod: str, evrak_id: str) -> None:
    with kernel._tx() as conn:  # noqa: SLF001
        conn.execute("INSERT OR REPLACE INTO resmi_dogrulama (kod, evrak_id, at) VALUES (?, ?, ?)",
                     (kod, evrak_id, _now()))


def kodla_dogrula(kernel: DistraKernel, kod: str) -> dict[str, Any]:
    """Check a printed copy by its verification code: the stored document must still match its seal."""
    from .akis import dogrula

    row = kernel._get_conn().execute(  # noqa: SLF001
        "SELECT evrak_id FROM resmi_dogrulama WHERE kod = ?", (kod.strip().upper(),)).fetchone()
    if row is None:
        return {"bulundu": False, "gecerli": False, "neden": "Bu doğrulama koduyla kayıtlı belge yok."}
    result = dogrula(kernel, row["evrak_id"])
    out = {"bulundu": True, "evrak_id": row["evrak_id"], **result}
    if result.get("gecerli"):
        out["ustveri"] = belge_ustverisi(kernel, row["evrak_id"])
    return out


# ----------------------------------------------------------------------------
# Flow log chain
# ----------------------------------------------------------------------------
def _row_hash(prev: str, row: Any) -> str:
    payload = "|".join(str(row[k]) for k in ("id", "evrak_id", "action", "actor", "detail", "at"))
    return hashlib.sha256(f"{prev}|{payload}".encode()).hexdigest()


def _chain(kernel: DistraKernel, upto_id: int | None = None) -> tuple[str, int, int, list[str]]:
    """Walk the log: head hash, last id, row count and gaps in the id sequence."""
    sql = "SELECT id, evrak_id, action, actor, detail, at FROM evrak_flow"
    args: tuple[Any, ...] = ()
    if upto_id is not None:
        sql += " WHERE id <= ?"
        args = (upto_id,)
    rows = kernel._get_conn().execute(sql + " ORDER BY id", args).fetchall()  # noqa: SLF001
    head, last, problems = GENESIS, 0, []
    for row in rows:
        if row["id"] != last + 1:
            problems.append(f"Günlükte {last + 1}-{row['id'] - 1} numaralı kayıt(lar) eksik.")
        head = _row_hash(head, row)
        last = row["id"]
    return head, last, len(rows), problems


def _seal(kernel: DistraKernel, gun: str, son_id: int, zincir: str) -> str:
    return hmac.new(_seal_secret(kernel), f"gunluk|{gun}|{son_id}|{zincir}".encode(), hashlib.sha256).hexdigest()


def gunluk_muhurle(kernel: DistraKernel, *, gun: date | None = None) -> dict[str, Any]:
    """Seal the chain head for the day (run daily; sealing the same day again moves the head forward)."""
    day = (gun or date.today()).isoformat()
    head, last, count, _ = _chain(kernel)
    seal = _seal(kernel, day, last, head)
    with kernel._tx() as conn:  # noqa: SLF001
        conn.execute(
            "INSERT OR REPLACE INTO resmi_gunluk_muhur (gun, son_id, satir_sayisi, zincir, muhur, at) "
            "VALUES (?, ?, ?, ?, ?, ?)", (day, last, count, head, seal, _now()))
    return {"gun": day, "son_id": last, "satir_sayisi": count, "zincir": head}


def gunluk_dogrula(kernel: DistraKernel) -> dict[str, Any]:
    """Recompute the chain against every daily seal; report deleted or changed rows."""
    problems: list[str] = []
    seals = kernel._get_conn().execute(  # noqa: SLF001
        "SELECT * FROM resmi_gunluk_muhur ORDER BY gun").fetchall()
    for s in seals:
        if not hmac.compare_digest(_seal(kernel, s["gun"], s["son_id"], s["zincir"]), s["muhur"]):
            problems.append(f"{s['gun']} mühür kaydı değiştirilmiş.")
            continue
        head, last, count, gaps = _chain(kernel, s["son_id"])
        problems.extend(g for g in gaps if g not in problems)
        if (head, last, count) != (s["zincir"], s["son_id"], s["satir_sayisi"]):
            problems.append(f"{s['gun']} mühründen önceki günlük kayıtları silinmiş ya da değiştirilmiş.")
    _, _, _, gaps = _chain(kernel)
    problems.extend(g for g in gaps if g not in problems)
    return {"gecerli": not problems, "sorunlar": problems, "muhur_sayisi": len(seals)}
