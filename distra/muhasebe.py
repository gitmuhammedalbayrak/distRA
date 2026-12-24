"""Accounting books (#51): journal, general ledger, trial balance, cash, inventory and business books.

One accounting document (`doc_kind: "muhasebe"`) holds the chart of accounts and every register.
The journal (yevmiye) is the only source of truth; the general ledger (kebir), trial balance
(mizan) and cash book (kasa defteri) are produced from it, so they always agree.

Bound-book rules: nothing is deleted or changed. A mistake is corrected with a reversing entry
(ters kayıt). Every journal entry carries the hash of the previous one, so a changed or removed
entry is reported by `dogrula`.

Amounts are kept as kuruş strings with two decimals ("1250.00") and computed with Decimal.
This is a bookkeeping aid, not an e-Defter (GİB) integration.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from .kernel import DistraKernel, Node
from .paper import PAPER_SCHEMA, PaperValidationError, _load_paper_doc, _now_iso, _save_paper_doc, one_change

DOC_KIND = "muhasebe"
ZERO = Decimal("0.00")

# A subset of the Uniform Chart of Accounts (Tekdüzen Hesap Planı) main accounts. Users add their own
# sub-accounts (for example 120.01) and may add any other main account they need.
TDHP: dict[str, str] = {
    "100": "Kasa", "101": "Alınan Çekler", "102": "Bankalar", "103": "Verilen Çekler ve Ödeme Emirleri (-)",
    "108": "Diğer Hazır Değerler", "120": "Alıcılar", "121": "Alacak Senetleri",
    "126": "Verilen Depozito ve Teminatlar", "136": "Diğer Çeşitli Alacaklar", "150": "İlk Madde ve Malzeme",
    "153": "Ticari Mallar", "159": "Verilen Sipariş Avansları", "180": "Gelecek Aylara Ait Giderler",
    "190": "Devreden KDV", "191": "İndirilecek KDV", "193": "Peşin Ödenen Vergiler ve Fonlar",
    "195": "İş Avansları", "196": "Personel Avansları", "253": "Tesis, Makine ve Cihazlar", "254": "Taşıtlar",
    "255": "Demirbaşlar", "257": "Birikmiş Amortismanlar (-)", "300": "Banka Kredileri", "320": "Satıcılar",
    "321": "Borç Senetleri", "335": "Personele Borçlar", "340": "Alınan Sipariş Avansları",
    "360": "Ödenecek Vergi ve Fonlar", "361": "Ödenecek Sosyal Güvenlik Kesintileri", "391": "Hesaplanan KDV",
    "500": "Sermaye", "570": "Geçmiş Yıllar Kârları", "590": "Dönem Net Kârı", "591": "Dönem Net Zararı (-)",
    "600": "Yurt İçi Satışlar", "601": "Yurt Dışı Satışlar", "602": "Diğer Gelirler",
    "610": "Satıştan İadeler (-)", "611": "Satış İskontoları (-)", "621": "Satılan Ticari Mallar Maliyeti (-)",
    "622": "Satılan Hizmet Maliyeti (-)", "631": "Pazarlama, Satış ve Dağıtım Giderleri (-)",
    "632": "Genel Yönetim Giderleri (-)", "642": "Faiz Gelirleri", "646": "Kambiyo Kârları",
    "656": "Kambiyo Zararları (-)", "660": "Kısa Vadeli Borçlanma Giderleri (-)",
    "690": "Dönem Kârı veya Zararı", "692": "Dönem Net Kârı veya Zararı",
}
KASA = "100"
CODE_RE = re.compile(r"^\d{3}(\.\d{2,3}){0,3}$")
REGISTERS = ("envanter", "isletme")


class MuhasebeError(PaperValidationError):
    """Raised when a bookkeeping rule is broken."""


# ----------------------------------------------------------------------------- amounts and dates
def tutar(value: Any) -> Decimal:
    """Parse an amount: 1250, "1250.5", "1.250,50" (Turkish), never negative."""
    if isinstance(value, Decimal):
        d = value
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        d = Decimal(str(value))
    else:
        text = str(value or "0").strip().replace(" ", "").replace("₺", "")
        if "," in text:
            text = text.replace(".", "").replace(",", ".")
        try:
            d = Decimal(text or "0")
        except InvalidOperation as exc:
            raise MuhasebeError(f"Geçersiz tutar: {value!r}") from exc
    if not d.is_finite() or d < 0:
        raise MuhasebeError(f"Tutar sıfır ya da pozitif olmalıdır: {value!r}")
    return d.quantize(ZERO, rounding=ROUND_HALF_UP)


def tl(d: Decimal) -> str:
    """Turkish money text: 1.250,50"""
    sign = "-" if d < 0 else ""
    whole, frac = f"{abs(d):.2f}".split(".")
    groups: list[str] = []
    while whole:
        groups.insert(0, whole[-3:])
        whole = whole[:-3]
    return f"{sign}{'.'.join(groups)},{frac}"


def _tarih(value: Any) -> str:
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError as exc:
        raise MuhasebeError(f"Tarih YYYY-AA-GG biçiminde olmalıdır: {value!r}") from exc


def _hash(entry: dict[str, Any]) -> str:
    body = {k: v for k, v in entry.items() if k != "hash"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


# ----------------------------------------------------------------------------- document
def create_books(kernel: DistraKernel, parent_id: str, name: str, *, owner: str, unvan: str,
                 donem: str, vkn: str = "") -> tuple[Node, dict[str, Any]]:
    """Create an empty set of books for one business and one period (for example "2026")."""
    if not unvan.strip():
        raise MuhasebeError("İşletme unvanı boş olamaz.")
    now = _now_iso()
    doc = {
        "schema": PAPER_SCHEMA,
        "doc_kind": DOC_KIND,
        "cover": {"title": f"{unvan.strip()} — {donem} Defterleri", "author": owner, "paper_size": "A4",
                  "ruling": "ledger", "binding": "ciltli", "created_at": now},
        "isletme": {"unvan": unvan.strip(), "vkn": vkn.strip(), "donem": str(donem).strip()},
        "hesap_plani": {},
        "yevmiye": [],
        "envanter": [],
        "isletme_defteri": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def _load(kernel: DistraKernel, evrak_id: str) -> tuple[Node, dict[str, Any]]:
    node, doc = _load_paper_doc(kernel, evrak_id)
    if doc.get("doc_kind") != DOC_KIND:
        raise MuhasebeError("Bu evrak bir muhasebe defteri değildir.")
    return node, doc


def _save(kernel: DistraKernel, node: Node, doc: dict[str, Any], actor: str) -> dict[str, Any]:
    doc["updated_at"] = _now_iso()
    _, saved = _save_paper_doc(kernel, node.parent_id or "", node.name, doc, owner=actor)
    return saved


def hesap_adi(doc: dict[str, Any], kod: str) -> str | None:
    plan = doc.get("hesap_plani") or {}
    if kod in plan:
        return str(plan[kod])
    return TDHP.get(kod)


@one_change
def hesap_ekle(kernel: DistraKernel, evrak_id: str, kod: str, ad: str, *, actor: str) -> dict[str, Any]:
    """Add a sub-account (its parent must exist) or a main account missing from the built-in list."""
    kod = kod.strip()
    if not CODE_RE.match(kod):
        raise MuhasebeError("Hesap kodu 3 haneli ana hesap ve isteğe bağlı alt hesaplar olmalıdır (ör. 120.01).")
    node, doc = _load(kernel, evrak_id)
    if hesap_adi(doc, kod):
        raise MuhasebeError(f"{kod} hesabı zaten var.")
    if "." in kod and not hesap_adi(doc, kod.rsplit(".", 1)[0]):
        raise MuhasebeError(f"Üst hesap {kod.rsplit('.', 1)[0]} tanımlı değil.")
    if not ad.strip():
        raise MuhasebeError("Hesap adı boş olamaz.")
    doc.setdefault("hesap_plani", {})[kod] = ad.strip()
    return _save(kernel, node, doc, actor)


def ana_hesap(kod: str) -> str:
    return kod.split(".", 1)[0]


# ----------------------------------------------------------------------------- journal
def _clean_lines(doc: dict[str, Any], satirlar: list[dict[str, Any]]) -> list[dict[str, str]]:
    if not isinstance(satirlar, list) or len(satirlar) < 2:
        raise MuhasebeError("Bir yevmiye maddesi en az iki satırdan oluşur.")
    out = []
    for i, s in enumerate(satirlar, start=1):
        kod = str(s.get("hesap") or "").strip()
        if not hesap_adi(doc, kod):
            raise MuhasebeError(f"{i}. satır: {kod or '(boş)'} hesabı hesap planında yok.")
        borc, alacak = tutar(s.get("borc") or 0), tutar(s.get("alacak") or 0)
        if (borc > 0) == (alacak > 0):
            raise MuhasebeError(f"{i}. satır: tutar ya borçta ya alacakta olmalıdır (ikisi birden ya da hiçbiri değil).")
        out.append({"hesap": kod, "aciklama": str(s.get("aciklama") or "").strip(), "borc": str(borc),
                    "alacak": str(alacak)})
    return out


def _kasa_bakiyesi(doc: dict[str, Any], extra: list[dict[str, str]] | None = None) -> Decimal:
    total = ZERO
    for entry in doc.get("yevmiye") or []:
        for s in entry["satirlar"]:
            if ana_hesap(s["hesap"]) == KASA:
                total += Decimal(s["borc"]) - Decimal(s["alacak"])
    for s in extra or []:
        if ana_hesap(s["hesap"]) == KASA:
            total += Decimal(s["borc"]) - Decimal(s["alacak"])
    return total


def _append_entry(doc: dict[str, Any], *, tarih: str, aciklama: str, satirlar: list[dict[str, str]], actor: str,
                  ters_kayit_no: int | None = None) -> dict[str, Any]:
    journal = doc.setdefault("yevmiye", [])
    if journal and tarih < journal[-1]["tarih"]:
        raise MuhasebeError(f"Yevmiye tarih sırasıyla tutulur; son madde {journal[-1]['tarih']} tarihlidir.")
    borc = sum((Decimal(s["borc"]) for s in satirlar), ZERO)
    alacak = sum((Decimal(s["alacak"]) for s in satirlar), ZERO)
    if borc != alacak:
        raise MuhasebeError(f"Madde dengesiz: borç {tl(borc)} ≠ alacak {tl(alacak)}.")
    if _kasa_bakiyesi(doc, satirlar) < 0:
        raise MuhasebeError("Kasa hesabı alacak bakiyesi veremez (kasada olmayan para çıkamaz).")
    entry: dict[str, Any] = {"no": len(journal) + 1, "tarih": tarih, "aciklama": aciklama, "satirlar": satirlar,
                             "toplam": str(borc), "kaydeden": actor, "kayit_zamani": _now_iso(),
                             "onceki": journal[-1]["hash"] if journal else ""}
    if ters_kayit_no is not None:
        entry["ters_kayit"] = ters_kayit_no
    entry["hash"] = _hash(entry)
    journal.append(entry)
    return entry


@one_change
def yevmiye_kaydet(kernel: DistraKernel, evrak_id: str, *, tarih: str, aciklama: str,
                   satirlar: list[dict[str, Any]], actor: str) -> dict[str, Any]:
    """Record a balanced journal entry; it is numbered and chained to the previous one."""
    node, doc = _load(kernel, evrak_id)
    if not str(aciklama).strip():
        raise MuhasebeError("Madde açıklaması boş olamaz.")
    entry = _append_entry(doc, tarih=_tarih(tarih), aciklama=str(aciklama).strip(),
                          satirlar=_clean_lines(doc, satirlar), actor=actor)
    _save(kernel, node, doc, actor)
    return entry


@one_change
def ters_kayit(kernel: DistraKernel, evrak_id: str, madde_no: int, *, tarih: str, actor: str,
               gerekce: str) -> dict[str, Any]:
    """Correct an entry by reversing it: the original stays, a mirror entry cancels it."""
    node, doc = _load(kernel, evrak_id)
    journal = doc.get("yevmiye") or []
    original = next((e for e in journal if e["no"] == int(madde_no)), None)
    if original is None:
        raise MuhasebeError(f"{madde_no} numaralı madde yok.")
    if original.get("ters_kayit"):
        raise MuhasebeError("Bir ters kayıt yeniden ters çevrilemez; yeni bir madde yazın.")
    if any(e.get("ters_kayit") == original["no"] for e in journal):
        raise MuhasebeError(f"{madde_no} numaralı madde zaten ters kayıtla düzeltilmiş.")
    if not gerekce.strip():
        raise MuhasebeError("Ters kaydın gerekçesi yazılmalıdır.")
    mirror = [{"hesap": s["hesap"], "aciklama": s["aciklama"], "borc": s["alacak"], "alacak": s["borc"]}
              for s in original["satirlar"]]
    entry = _append_entry(doc, tarih=_tarih(tarih), aciklama=f"Ters kayıt (madde {original['no']}): {gerekce.strip()}",
                          satirlar=mirror, actor=actor, ters_kayit_no=original["no"])
    _save(kernel, node, doc, actor)
    return entry


def dogrula(doc: dict[str, Any]) -> dict[str, Any]:
    """Check the journal chain: numbering, hashes and balance. Reports, never repairs."""
    sorunlar: list[str] = []
    prev = ""
    for i, e in enumerate(doc.get("yevmiye") or [], start=1):
        if e.get("no") != i:
            sorunlar.append(f"Madde sırası bozuk: {i}. yerde {e.get('no')} numaralı madde var (silinmiş madde?).")
        if e.get("onceki") != prev:
            sorunlar.append(f"Madde {e.get('no')}: önceki maddeye bağ kopuk.")
        if _hash(e) != e.get("hash"):
            sorunlar.append(f"Madde {e.get('no')}: kayıt sonradan değiştirilmiş.")
        b = sum((Decimal(s["borc"]) for s in e.get("satirlar") or []), ZERO)
        a = sum((Decimal(s["alacak"]) for s in e.get("satirlar") or []), ZERO)
        if b != a:
            sorunlar.append(f"Madde {e.get('no')}: dengesiz.")
        prev = e.get("hash", "")
    return {"gecerli": not sorunlar, "madde_sayisi": len(doc.get("yevmiye") or []), "sorunlar": sorunlar}


# ----------------------------------------------------------------------------- derived books
def kebir(doc: dict[str, Any], *, ana_hesaplar: bool = False) -> dict[str, dict[str, Any]]:
    """General ledger: every journal line posted to its account with a running balance."""
    books: dict[str, dict[str, Any]] = {}
    for e in doc.get("yevmiye") or []:
        for s in e["satirlar"]:
            kod = ana_hesap(s["hesap"]) if ana_hesaplar else s["hesap"]
            acc = books.setdefault(kod, {"hesap": kod, "ad": hesap_adi(doc, kod) or "", "satirlar": [],
                                         "borc": ZERO, "alacak": ZERO})
            acc["borc"] += Decimal(s["borc"])
            acc["alacak"] += Decimal(s["alacak"])
            acc["satirlar"].append({"tarih": e["tarih"], "madde": e["no"], "aciklama": s["aciklama"] or e["aciklama"],
                                    "borc": Decimal(s["borc"]), "alacak": Decimal(s["alacak"]),
                                    "bakiye": acc["borc"] - acc["alacak"]})
    for acc in books.values():
        acc["bakiye"] = acc["borc"] - acc["alacak"]
    return dict(sorted(books.items()))


def mizan(doc: dict[str, Any], *, ana_hesaplar: bool = True) -> dict[str, Any]:
    """Trial balance: totals and balances per account; the debit and credit columns always agree."""
    rows = []
    totals = {"borc": ZERO, "alacak": ZERO, "borc_bakiye": ZERO, "alacak_bakiye": ZERO}
    for kod, acc in kebir(doc, ana_hesaplar=ana_hesaplar).items():
        bakiye = acc["bakiye"]
        row = {"hesap": kod, "ad": acc["ad"], "borc": acc["borc"], "alacak": acc["alacak"],
               "borc_bakiye": bakiye if bakiye > 0 else ZERO, "alacak_bakiye": -bakiye if bakiye < 0 else ZERO}
        for k in totals:
            totals[k] += row[k]
        rows.append(row)
    return {"satirlar": rows, "toplam": totals,
            "dengeli": totals["borc"] == totals["alacak"] and totals["borc_bakiye"] == totals["alacak_bakiye"]}


def kasa_defteri(doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Cash book: money in and out of account 100, with the running balance."""
    rows = []
    bakiye = ZERO
    for e in doc.get("yevmiye") or []:
        for s in e["satirlar"]:
            if ana_hesap(s["hesap"]) != KASA:
                continue
            giren, cikan = Decimal(s["borc"]), Decimal(s["alacak"])
            bakiye += giren - cikan
            rows.append({"tarih": e["tarih"], "madde": e["no"], "aciklama": s["aciklama"] or e["aciklama"],
                         "giren": giren, "cikan": cikan, "bakiye": bakiye})
    return rows


# ----------------------------------------------------------------------------- inventory and business book
@one_change
def envanter_kaydet(kernel: DistraKernel, evrak_id: str, *, tarih: str, kalem: str, miktar: Any, birim: str,
                    birim_fiyat: Any, actor: str) -> dict[str, Any]:
    """Inventory book line (stock count at period end); amount = quantity × unit price."""
    node, doc = _load(kernel, evrak_id)
    if not kalem.strip():
        raise MuhasebeError("Kalem adı boş olamaz.")
    qty, price = tutar(miktar), tutar(birim_fiyat)
    row = {"sira": len(doc.get("envanter") or []) + 1, "tarih": _tarih(tarih), "kalem": kalem.strip(),
           "miktar": str(qty), "birim": birim.strip() or "adet", "birim_fiyat": str(price),
           "tutar": str((qty * price).quantize(ZERO, rounding=ROUND_HALF_UP)), "kaydeden": actor}
    doc.setdefault("envanter", []).append(row)
    _save(kernel, node, doc, actor)
    return row


@one_change
def isletme_kaydet(kernel: DistraKernel, evrak_id: str, *, tarih: str, tur: str, aciklama: str, tutar_: Any,
                   belge: str = "", actor: str) -> dict[str, Any]:
    """Business book line (işletme hesabı esası): an income ("gelir") or an expense ("gider")."""
    if tur not in ("gelir", "gider"):
        raise MuhasebeError("İşletme defteri satırı gelir ya da gider olmalıdır.")
    amount = tutar(tutar_)
    if amount <= 0:
        raise MuhasebeError("Tutar sıfırdan büyük olmalıdır.")
    node, doc = _load(kernel, evrak_id)
    rows = doc.setdefault("isletme_defteri", [])
    if rows and _tarih(tarih) < rows[-1]["tarih"]:
        raise MuhasebeError("İşletme defteri tarih sırasıyla tutulur.")
    row = {"sira": len(rows) + 1, "tarih": _tarih(tarih), "tur": tur, "aciklama": aciklama.strip(),
           "belge": belge.strip(), "tutar": str(amount), "kaydeden": actor}
    rows.append(row)
    _save(kernel, node, doc, actor)
    return row


def isletme_ozeti(doc: dict[str, Any]) -> dict[str, Decimal]:
    gelir = sum((Decimal(r["tutar"]) for r in doc.get("isletme_defteri") or [] if r["tur"] == "gelir"), ZERO)
    gider = sum((Decimal(r["tutar"]) for r in doc.get("isletme_defteri") or [] if r["tur"] == "gider"), ZERO)
    return {"gelir": gelir, "gider": gider, "net": gelir - gider}


# ----------------------------------------------------------------------------- tables and export
DEFTERLER = ("yevmiye", "kebir", "mizan", "kasa", "envanter", "isletme")


def tablo(doc: dict[str, Any], defter: str) -> list[list[str]]:
    """The book as rows of text (header first), shared by CSV, XLSX and PDF export."""
    if defter == "yevmiye":
        rows = [["Madde", "Tarih", "Hesap", "Hesap adı", "Açıklama", "Borç", "Alacak"]]
        for e in doc.get("yevmiye") or []:
            for i, s in enumerate(e["satirlar"]):
                rows.append([str(e["no"]) if i == 0 else "", e["tarih"] if i == 0 else "", s["hesap"],
                             hesap_adi(doc, s["hesap"]) or "", s["aciklama"] or (e["aciklama"] if i == 0 else ""),
                             tl(Decimal(s["borc"])) if Decimal(s["borc"]) else "",
                             tl(Decimal(s["alacak"])) if Decimal(s["alacak"]) else ""])
            rows.append(["", "", "", "", "Madde toplamı", tl(Decimal(e["toplam"])), tl(Decimal(e["toplam"]))])
        return rows
    if defter == "kebir":
        rows = [["Hesap", "Tarih", "Madde", "Açıklama", "Borç", "Alacak", "Bakiye"]]
        for kod, acc in kebir(doc).items():
            rows.append([f"{kod} {acc['ad']}", "", "", "", "", "", ""])
            for s in acc["satirlar"]:
                rows.append(["", s["tarih"], str(s["madde"]), s["aciklama"], tl(s["borc"]), tl(s["alacak"]),
                             tl(s["bakiye"])])
            rows.append(["", "", "", "Toplam", tl(acc["borc"]), tl(acc["alacak"]), tl(acc["bakiye"])])
        return rows
    if defter == "mizan":
        m = mizan(doc)
        rows = [["Hesap", "Hesap adı", "Borç", "Alacak", "Borç bakiye", "Alacak bakiye"]]
        rows += [[r["hesap"], r["ad"], tl(r["borc"]), tl(r["alacak"]), tl(r["borc_bakiye"]), tl(r["alacak_bakiye"])]
                 for r in m["satirlar"]]
        t = m["toplam"]
        rows.append(["", "Toplam", tl(t["borc"]), tl(t["alacak"]), tl(t["borc_bakiye"]), tl(t["alacak_bakiye"])])
        return rows
    if defter == "kasa":
        rows = [["Tarih", "Madde", "Açıklama", "Giren", "Çıkan", "Bakiye"]]
        rows += [[r["tarih"], str(r["madde"]), r["aciklama"], tl(r["giren"]), tl(r["cikan"]), tl(r["bakiye"])]
                 for r in kasa_defteri(doc)]
        return rows
    if defter == "envanter":
        rows = [["Sıra", "Tarih", "Kalem", "Miktar", "Birim", "Birim fiyat", "Tutar"]]
        total = ZERO
        for r in doc.get("envanter") or []:
            total += Decimal(r["tutar"])
            rows.append([str(r["sira"]), r["tarih"], r["kalem"], r["miktar"], r["birim"],
                         tl(Decimal(r["birim_fiyat"])), tl(Decimal(r["tutar"]))])
        rows.append(["", "", "Toplam", "", "", "", tl(total)])
        return rows
    if defter == "isletme":
        rows = [["Sıra", "Tarih", "Belge", "Açıklama", "Gider", "Gelir"]]
        for r in doc.get("isletme_defteri") or []:
            amount = tl(Decimal(r["tutar"]))
            rows.append([str(r["sira"]), r["tarih"], r["belge"], r["aciklama"],
                         amount if r["tur"] == "gider" else "", amount if r["tur"] == "gelir" else ""])
        o = isletme_ozeti(doc)
        rows.append(["", "", "", "Toplam", tl(o["gider"]), tl(o["gelir"])])
        rows.append(["", "", "", "Net", "", tl(o["net"])])
        return rows
    raise MuhasebeError(f"Defter şunlardan biri olmalıdır: {', '.join(DEFTERLER)}")


DEFTER_ADI = {"yevmiye": "Yevmiye Defteri", "kebir": "Büyük Defter (Kebir)", "mizan": "Mizan",
              "kasa": "Kasa Defteri", "envanter": "Envanter Defteri", "isletme": "İşletme Defteri"}


def export_csv(doc: dict[str, Any], defter: str) -> str:
    buf = io.StringIO()
    csv.writer(buf, delimiter=";", lineterminator="\n").writerows(tablo(doc, defter))
    return buf.getvalue()


def export_xlsx(doc: dict[str, Any], defter: str) -> bytes:
    from .workbook import export_workbook_xlsx

    def col(n: int) -> str:
        s = ""
        n += 1
        while n:
            n, r = divmod(n - 1, 26)
            s = chr(65 + r) + s
        return s

    cells: dict[str, Any] = {}
    for r, row in enumerate(tablo(doc, defter), start=1):
        for c, text in enumerate(row):
            if text == "":
                continue
            value: Any = text
            if re.fullmatch(r"-?[\d.]+,\d{2}", text):
                value = float(text.replace(".", "").replace(",", "."))
            cells[f"{col(c)}{r}"] = {"input": value}
    return export_workbook_xlsx({"sheets": [{"name": DEFTER_ADI[defter][:31], "cells": cells}]})


def export_pdf(doc: dict[str, Any], defter: str) -> bytes:
    from .documents import _clean_setup, export_document_pdf

    info = doc.get("isletme") or {}
    pdf_doc = {
        "setup": _clean_setup({"orientation": "landscape" if defter in ("yevmiye", "kebir") else "portrait"}),
        "blocks": [
            {"type": "heading", "level": 1, "align": "center",
             "runs": [{"text": f"{info.get('unvan', '')} — {DEFTER_ADI[defter]}"}]},
            {"type": "paragraph", "align": "center",
             "runs": [{"text": f"Dönem: {info.get('donem', '')}" + (f" · VKN: {info['vkn']}" if info.get("vkn") else "")}]},
            {"type": "table", "header": True, "borders": True, "rows": tablo(doc, defter)},
        ],
    }
    return export_document_pdf(pdf_doc)


def ozet(doc: dict[str, Any]) -> dict[str, Any]:
    """JSON-friendly view for the desk."""
    m = mizan(doc)

    def num(d: Decimal) -> str:
        return f"{d:.2f}"

    return {
        "isletme": doc.get("isletme"),
        "madde_sayisi": len(doc.get("yevmiye") or []),
        "dogrulama": dogrula(doc),
        "mizan_dengeli": m["dengeli"],
        "mizan_toplam": {k: num(v) for k, v in m["toplam"].items()},
        "kasa_bakiyesi": num(_kasa_bakiyesi(doc)),
        "isletme_ozeti": {k: num(v) for k, v in isletme_ozeti(doc).items()},
        "defterler": {d: tablo(doc, d) for d in DEFTERLER},
        "hesap_plani": {**TDHP, **(doc.get("hesap_plani") or {})},
    }
