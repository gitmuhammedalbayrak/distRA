"""Numbers, incoming/outgoing registers, referral and deadline tracking (#58).

Number form (md. 11): `<ortam>-<kurum no>-<dosya planı kodu>-<kayıt no>`. The record number is
unique inside the institution per medium (E/Z/O) and comes from one counter that is raised in
a single `BEGIN IMMEDIATE` transaction, so parallel requests never get the same number.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, date, datetime, timedelta
from typing import Any

from ..kernel import DistraKernel
from ..paper import PAPER_SCHEMA, PaperValidationError, _load_paper_doc, _now_iso, _save_paper_doc, one_change
from .belge import ResmiError, create, load, save
from .model import SABIT_TATILLER, format_tarih, load_settings, save_settings

ORTAMLAR = {"E": "elektronik", "Z": "zorunlu hâl", "O": "olağanüstü durum"}
VARSAYILAN_SURE = {"belge": 5, "bilgi": 15}  # md. 34: iş günü
REGISTER_BOOKS = {"gelen": "gelen-evrak-kayit-defteri", "giden": "giden-evrak-kayit-defteri"}


def _conn(kernel: DistraKernel) -> sqlite3.Connection:
    return kernel._get_conn()  # noqa: SLF001


def _now() -> str:
    return datetime.now(UTC).isoformat()


# ----------------------------------------------------------------------------
# Working days
# ----------------------------------------------------------------------------
def tatil_mi(d: date, tatiller: list[str]) -> bool:
    return d.weekday() >= 5 or d.strftime("%m-%d") in SABIT_TATILLER or d.isoformat() in tatiller


def is_gunu_ekle(baslangic: date, gun: int, tatiller: list[str] | None = None) -> date:
    """The date `gun` working days after `baslangic` (weekends and holidays skipped)."""
    d, left = baslangic, gun
    while left > 0:
        d += timedelta(days=1)
        if not tatil_mi(d, tatiller or []):
            left -= 1
    return d


def _son_tarih(kernel: DistraKernel, ivedilik: str, sure_gun: int, talep_turu: str, baslangic: date) -> str | None:
    tatiller = list(load_settings(kernel).get("tatiller") or [])
    if ivedilik == "ACELE":
        return is_gunu_ekle(baslangic, 1, tatiller).isoformat()
    if sure_gun > 0:
        return is_gunu_ekle(baslangic, sure_gun, tatiller).isoformat()
    if talep_turu in VARSAYILAN_SURE:
        return is_gunu_ekle(baslangic, VARSAYILAN_SURE[talep_turu], tatiller).isoformat()
    return None


# ----------------------------------------------------------------------------
# Counter and registers
# ----------------------------------------------------------------------------
def _next_no(conn: sqlite3.Connection, ortam: str, kurum_no: str) -> int:
    row = conn.execute(
        "INSERT INTO resmi_sayac (ortam, kurum_no, last_seq) VALUES (?, ?, 1) "
        "ON CONFLICT(ortam, kurum_no) DO UPDATE SET last_seq = last_seq + 1 RETURNING last_seq",
        (ortam, kurum_no),
    ).fetchone()
    return int(row[0])


def _row(conn: sqlite3.Connection, kayit_id: int) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM resmi_kayit WHERE id = ?", (kayit_id,)).fetchone()
    if row is None:
        raise PaperValidationError(f"Kayıt bulunamadı: {kayit_id}")
    return dict(row)


def _append_to_book(kernel: DistraKernel, yon: str, row: dict[str, Any]) -> None:
    """Write the entry into the bound register book on the registry desk (entries are never removed)."""
    settings = load_settings(kernel)
    masa = settings.get("evrak_servisi_masa_id")
    if not masa:
        return
    for child in kernel.list_children(masa):
        if child.name == REGISTER_BOOKS[yon]:
            _, book = _load_paper_doc(kernel, child.id)
            book.setdefault("rows", []).append({
                "kayit_no": row["kayit_no"], "sayi": row["sayi"] or row["belge_sayisi"],
                "tarih": format_tarih(row["kayit_zamani"][:10]), "karsi_taraf": row["karsi_taraf"],
                "konu": row["konu"], "ek": row["ek_sayisi"], "son_tarih": row["son_tarih"] or "",
            })
            _save_paper_doc(kernel, masa, child.name, book, owner=child.owner)
            return


@one_change
def defterleri_kur(kernel: DistraKernel, masa_id: str, *, actor: str) -> list[str]:
    """Put the incoming and outgoing register books on the registry desk (they show up in 3D there)."""
    existing = {c.name: c.id for c in kernel.list_children(masa_id)}
    ids = []
    for yon, name in REGISTER_BOOKS.items():
        if name in existing:
            ids.append(existing[name])
            continue
        now = _now_iso()
        node, _ = _save_paper_doc(kernel, masa_id, name, {
            "schema": PAPER_SCHEMA, "doc_kind": "kayit_defteri", "yon": yon,
            "cover": {"title": f"{'Gelen' if yon == 'gelen' else 'Giden'} Evrak Kayıt Defteri", "binding": "bound",
                      "paper_size": "A4", "author": actor, "created_at": now},
            "columns": ["kayit_no", "tarih", "sayi", "karsi_taraf", "konu", "ek", "son_tarih"],
            "rows": [], "created_at": now, "updated_at": now,
        }, owner=actor)
        ids.append(node.id)
    save_settings(kernel, {"evrak_servisi_masa_id": masa_id})
    return ids


@one_change
def sayi_al(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    ortam: str = "E",
    dosya_plani_kodu: str | None = None,
    gonderim_yolu: str = "",
) -> dict[str, Any]:
    """Number an outgoing letter and enter it in the outgoing register.

    E: while the letter is being prepared. Z: only after the wet signature. O: from the paper
    register in an emergency, entered into the system afterwards.
    """
    if ortam not in ORTAMLAR:
        raise PaperValidationError("Ortam E, Z ya da O olmalıdır.")
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = load(kernel, evrak_id)
    flow = doc.setdefault("flow", {"events": []})
    meta = flow.setdefault("resmi", {})
    if meta.get("sayi"):
        raise ResmiError(f"Bu belgenin zaten sayısı var: {meta['sayi']}")
    locked = bool(flow.get("locked"))
    if ortam == "E" and locked:
        raise ResmiError("E sayısı belge hazırlanırken alınır; imzalı belgeye E sayısı verilemez.")
    if ortam == "Z" and not locked:
        raise ResmiError("Z sayısı ıslak imzadan sonra alınır.")
    settings = load_settings(kernel)
    r = doc["resmi"]
    plan = dosya_plani_kodu or r.get("dosya_plani_kodu") or "010.01"
    if plan not in (settings.get("dosya_plani") or {}):
        raise PaperValidationError(f"Dosya planı kodu tanımlı değil: {plan}")
    kurum = str(settings["kurum_no"])
    start = date.today()
    talep_turu = str((r.get("ek_alanlar") or {}).get("talep_turu") or "")
    son = _son_tarih(kernel, r.get("ivedilik", ""), int(r.get("sure_gun") or 0), talep_turu, start) \
        if r["tur"] in ("talep", "tekit") or r.get("ivedilik") else None
    conn = _conn(kernel)
    with kernel._tx():  # noqa: SLF001
        no = _next_no(conn, ortam, kurum)
        sayi = f"{ortam}-{kurum}-{plan}-{no}"
        cur = conn.execute(
            "INSERT INTO resmi_kayit (yon, ortam, kurum_no, kayit_no, sayi, evrak_id, konu, karsi_taraf, ek_sayisi, "
            "gonderim_yolu, ivedilik, son_tarih, kaydeden, kayit_zamani) "
            "VALUES ('giden', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (ortam, kurum, no, sayi, evrak_id, r.get("konu", ""), r["muhatap"].get("ad", ""), len(r.get("ekler") or []),
             gonderim_yolu, r.get("ivedilik", ""), son, actor, _now()),
        )
        kayit_id = int(cur.lastrowid or 0)
        kernel._audit(conn, actor, "resmi_sayi", evrak_id, sayi)  # noqa: SLF001
    meta.update({"sayi": sayi, "ortam": ortam, "kayit_id": kayit_id})
    flow["events"].append({"action": "resmi_sayi", "actor": actor, "at": _now(), "sayi": sayi})
    _append_to_book(kernel, "giden", _row(conn, kayit_id))
    return save(kernel, node, doc)


@one_change
def gelen_kaydet(
    kernel: DistraKernel,
    *,
    actor: str,
    gonderen: str,
    konu: str,
    belge_sayisi: str = "",
    belge_tarihi: str = "",
    ek_sayisi: int = 0,
    ivedilik: str = "",
    sure_gun: int = 0,
    talep_turu: str = "",
    kisiye_ozel: bool = False,
    evrak_id: str | None = None,
    ortam: str = "E",
    gonderim_yolu: str = "",
) -> dict[str, Any]:
    """Enter an incoming document (md. 31/4). The deadline starts when it is entered (md. 34).

    For 'kişiye özel' only the envelope details are recorded; the content stays sealed.
    """
    if ortam not in ORTAMLAR:
        raise PaperValidationError("Ortam E, Z ya da O olmalıdır.")
    if not gonderen.strip() or not konu.strip():
        raise PaperValidationError("Gelen kaydında gönderen ve konu gereklidir.")
    if ivedilik not in ("", "ACELE", "GÜNLÜDÜR"):
        raise PaperValidationError("İvedilik boş, ACELE ya da GÜNLÜDÜR olmalıdır.")
    if ivedilik == "GÜNLÜDÜR" and sure_gun <= 0:
        raise PaperValidationError("GÜNLÜDÜR belgede süre (gün) belirtilir.")
    if kisiye_ozel and evrak_id:
        raise ResmiError("Kişiye özel zarf açılmadan kaydedilir; belge ancak ilgilisinin isteğiyle sisteme girer.")
    settings = load_settings(kernel)
    kurum = str(settings["kurum_no"])
    son = _son_tarih(kernel, ivedilik, sure_gun, talep_turu, date.today())
    conn = _conn(kernel)
    with kernel._tx():  # noqa: SLF001
        no = _next_no(conn, ortam, kurum)
        cur = conn.execute(
            "INSERT INTO resmi_kayit (yon, ortam, kurum_no, kayit_no, evrak_id, konu, karsi_taraf, belge_sayisi, "
            "belge_tarihi, ek_sayisi, gonderim_yolu, ivedilik, son_tarih, kisiye_ozel, kaydeden, kayit_zamani) "
            "VALUES ('gelen', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (ortam, kurum, no, evrak_id, "(kişiye özel)" if kisiye_ozel else konu.strip(), gonderen.strip(),
             belge_sayisi, belge_tarihi, int(ek_sayisi), gonderim_yolu, ivedilik, son, int(kisiye_ozel), actor, _now()),
        )
        kayit_id = int(cur.lastrowid or 0)
        kernel._audit(conn, actor, "resmi_gelen", evrak_id or "", f"kayit_no={no}")  # noqa: SLF001
    row = _row(conn, kayit_id)
    _append_to_book(kernel, "gelen", row)
    return row


def havale(
    kernel: DistraKernel,
    kayit_id: int,
    *,
    actor: str,
    hedef: str,
    amac: str = "geregi",
    not_: str = "",
    hedef_parent_id: str | None = None,
) -> dict[str, Any]:
    """Refer a registered document 'for action' or 'for information'; the copy goes to the target desk."""
    if amac not in ("geregi", "bilgi"):
        raise PaperValidationError("Havale amacı 'geregi' ya da 'bilgi' olmalıdır.")
    conn = _conn(kernel)
    row = _row(conn, kayit_id)
    if row["evrak_id"] and hedef_parent_id:
        from ..evrak_flow import refer

        refer(kernel, row["evrak_id"], hedef_parent_id, actor=actor, recipient=hedef, purpose=amac, note=not_)
    with kernel._tx():  # noqa: SLF001
        cur = conn.execute(
            "INSERT INTO resmi_havale (kayit_id, hedef, amac, not_, havale_eden, at) VALUES (?, ?, ?, ?, ?, ?)",
            (kayit_id, hedef, amac, not_, actor, _now()),
        )
        kernel._audit(conn, actor, "resmi_havale", row["evrak_id"] or "", f"kayit={kayit_id} hedef={hedef} {amac}")  # noqa: SLF001
    return {"id": cur.lastrowid, "kayit_id": kayit_id, "hedef": hedef, "amac": amac, "not": not_}


def havaleler(kernel: DistraKernel, kayit_id: int) -> list[dict[str, Any]]:
    rows = _conn(kernel).execute("SELECT * FROM resmi_havale WHERE kayit_id = ? ORDER BY id", (kayit_id,)).fetchall()
    return [dict(r) for r in rows]


def cevap_bagla(kernel: DistraKernel, kayit_id: int, cevap_kayit_id: int, *, actor: str) -> dict[str, Any]:
    """Close a deadline: the answer is the other register entry."""
    conn = _conn(kernel)
    _row(conn, cevap_kayit_id)
    with kernel._tx():  # noqa: SLF001
        conn.execute("UPDATE resmi_kayit SET cevap_kayit_id = ?, kapandi_at = ? WHERE id = ?",
                     (cevap_kayit_id, _now(), kayit_id))
        kernel._audit(conn, actor, "resmi_cevap", "", f"kayit={kayit_id} cevap={cevap_kayit_id}")  # noqa: SLF001
    return _row(conn, kayit_id)


def defter(kernel: DistraKernel, yon: str, *, limit: int = 200) -> list[dict[str, Any]]:
    if yon not in ("gelen", "giden"):
        raise PaperValidationError("Defter 'gelen' ya da 'giden' olmalıdır.")
    rows = _conn(kernel).execute(
        "SELECT * FROM resmi_kayit WHERE yon = ? ORDER BY id DESC LIMIT ?", (yon, int(limit))).fetchall()
    return [dict(r) for r in rows]


def sure_takibi(kernel: DistraKernel, *, bugun: date | None = None) -> list[dict[str, Any]]:
    """Open entries with a deadline: overdue ones, and those due within two working days."""
    today = bugun or date.today()
    tatiller = list(load_settings(kernel).get("tatiller") or [])
    soon = is_gunu_ekle(today, 2, tatiller)
    rows = _conn(kernel).execute(
        "SELECT * FROM resmi_kayit WHERE son_tarih IS NOT NULL AND kapandi_at IS NULL ORDER BY son_tarih").fetchall()
    out = []
    for r in rows:
        due = date.fromisoformat(r["son_tarih"])
        if due < today:
            durum = "gecikti"
        elif due <= soon:
            durum = "yaklasiyor"
        else:
            continue
        item = dict(r)
        item["durum"] = durum
        if r["yon"] == "giden" and durum == "gecikti":
            item["oneri"] = "Cevap gelmedi: tekit yazısı önerilir (md. 34)."
        elif r["yon"] == "gelen":
            item["oneri"] = "Cevap süresi geçti." if durum == "gecikti" else "Cevap süresi yaklaşıyor."
        out.append(item)
    return out


def tekit_hazirla(kernel: DistraKernel, kayit_id: int, parent_id: str, name: str, *, actor: str) -> dict[str, Any]:
    """Draft a reminder for an unanswered outgoing letter, citing it as 'ilgi'."""
    row = _row(_conn(kernel), kayit_id)
    if row["yon"] != "giden" or not row["evrak_id"]:
        raise ResmiError("Tekit yalnızca cevap beklenen giden bir yazı için hazırlanır.")
    kernel.require_read_access(actor, row["evrak_id"])
    _, orig = load(kernel, row["evrak_id"])
    r = orig["resmi"]
    tarih = format_tarih(row["kayit_zamani"][:10])
    node, doc = create(kernel, parent_id, name, owner=actor, fields={
        "tur": "tekit", "konu": r["konu"], "muhatap": r["muhatap"], "muhatap_duzeyi": r["muhatap_duzeyi"],
        "baslik": r["baslik"], "dosya_plani_kodu": r.get("dosya_plani_kodu"), "ivedilik": "ACELE",
        "ilgi": [{"metin": f"{tarih} tarihli ve {row['sayi']} sayılı yazımız.", "tarih": row["kayit_zamani"][:10]}],
        "metin": [f"İlgi yazımız ile istenen konuya ilişkin cevap, belirtilen süre içinde idaremize ulaşmamıştır. "
                  f"Konunun ivedilikle sonuçlandırılarak bilgi verilmesini {'rica' if r['muhatap_duzeyi'] == 'ast' else 'arz'} ederim."],
        "imzacilar": r.get("imzacilar") or [],
    })
    flow = doc.setdefault("flow", {"events": []})
    flow.setdefault("resmi", {})["tekit_of"] = kayit_id
    return save(kernel, node, doc)
