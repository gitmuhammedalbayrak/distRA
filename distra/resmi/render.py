"""Page layout of an official letter (#56), produced from its fields.

A4, 1,5 cm top/left/right margins (0,5 cm top when there is a logo), 11 pt Arial-metric
type (PDF base font Helvetica). Sections follow the Yönetmelik order and spacing. The
recipient copy ("muhatap") never carries initials; the copy kept by the institution
("idare") shows the initial and coordination blocks (md. 21/3).

`render(...)` returns the PDF and a trace of where each section was put, so the layout rules
can be checked by tests.
"""

from __future__ import annotations

from typing import Any

from ..documents import MM, _pdf_bytes, _write_pdf, text_width
from .model import INTEGRITY_NOTICE, format_tarih, ilgi_satirlari, kapanis_cumlesi, kisi_adi, muhatap_satirlari
from .turler import TURLER

SIZE = 11.0
LEAD = SIZE * 1.25
SMALL = 8.0
PAGE_W, PAGE_H = 210 * MM, 297 * MM
MARGIN = 15 * MM
INDENT = 12.5 * MM  # 1,25 cm paragraph indent (md. 16)
FOOTER_TOP = 32 * MM  # contact block and verification lines live below this
COLON_X = MARGIN + 30.0  # the colons of Sayı, Konu and İlgi line up (md. 15/3)


class _Pages:
    def __init__(self, logo: bool) -> None:
        self.width, self.height = PAGE_W, PAGE_H
        self.left, self.right = MARGIN, PAGE_W - MARGIN
        self.top = PAGE_H - (5 * MM if logo else MARGIN)
        self.bottom = FOOTER_TOP + 2 * LEAD
        self.pages: list[list[str]] = [[]]
        self.y = self.top
        self.trace: dict[str, Any] = {}

    @property
    def page_no(self) -> int:
        return len(self.pages)

    def mark(self, key: str, x: float, y: float | None = None) -> None:
        self.trace.setdefault(key, {"x": round(x, 1), "y": round(self.y if y is None else y, 1), "page": self.page_no})

    def new_page(self) -> None:
        self.pages.append([])
        self.y = self.top

    def need(self, lines: int) -> None:
        if self.y - lines * LEAD < self.bottom:
            self.new_page()

    def text(self, x: float, y: float, s: str, size: float = SIZE, bold: bool = False, page: int | None = None) -> None:
        font = "F2" if bold else "F1"
        op = f"BT /{font} {size:.1f} Tf {x:.2f} {y:.2f} Td (" + _pdf_bytes(s).decode("latin-1") + ") Tj ET"
        self.pages[(page or self.page_no) - 1].append(op)

    def line(self, x1: float, y1: float, x2: float, y2: float, page: int) -> None:
        self.pages[page - 1].append(f"0.50 w {x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S")

    def skip(self, lines: float = 1) -> None:
        self.y -= LEAD * lines

    def row(self, s: str, *, align: str = "left", bold: bool = False, x: float | None = None,
            size: float = SIZE) -> tuple[float, float]:
        self.need(1)
        self.y -= LEAD
        w = text_width(s, size, bold)
        if x is None:
            x = {"left": self.left, "right": self.right - w, "center": (self.width - w) / 2}[align]
        self.text(x, self.y, s, size, bold)
        return x, self.y

    def wrap(self, s: str, width: float, first_width: float | None = None, size: float = SIZE) -> list[str]:
        lines: list[str] = []
        cur = ""
        limit = first_width if first_width is not None else width
        for word in s.split():
            trial = f"{cur} {word}".strip()
            if cur and text_width(trial, size) > limit:
                lines.append(cur)
                cur, limit = word, width
            else:
                cur = trial
        lines.append(cur)
        return lines

    def labelled(self, label: str, value: str, max_x: float | None = None) -> None:
        """'Konu : ...' with the colon at COLON_X; continuation lines start under the value (md. 13, 15)."""
        vx = COLON_X + 6
        for i, ln in enumerate(self.wrap(value, (max_x or self.right) - vx) or [""]):
            self.need(1)
            self.y -= LEAD
            if i == 0:
                self.text(self.left, self.y, label)
                self.text(COLON_X, self.y, ":")
            self.text(vx, self.y, ln)

    def justified(self, para: str, indent: float = INDENT) -> None:
        maxw = self.right - self.left
        lines = self.wrap(para, maxw, maxw - indent)
        for i, ln in enumerate(lines):
            self.need(1)
            self.y -= LEAD
            x0 = self.left + (indent if i == 0 else 0)
            words = ln.split()
            avail = self.right - x0
            if i == len(lines) - 1 or len(words) < 2:
                self.text(x0, self.y, ln)
                continue
            gap = (avail - sum(text_width(w, SIZE) for w in words)) / (len(words) - 1)
            x = x0
            for w in words:
                self.text(x, self.y, w)
                x += text_width(w, SIZE) + gap

    def block(self, lines: list[str], center_x: float, bold_first: bool = False) -> None:
        for i, ln in enumerate(lines):
            self.need(1)
            self.y -= LEAD
            self.text(center_x - text_width(ln, SIZE, bold_first and i == 0) / 2, self.y, ln, SIZE, bold_first and i == 0)


def _imza_satirlari(imz: dict[str, Any]) -> list[str]:
    lines = [kisi_adi(str(imz.get("ad", "")), str(imz.get("soyad", "")))]
    if imz.get("yetki"):
        lines.append(f"{imz.get('makam', '')} {imz['yetki']}")
    if imz.get("unvan"):
        lines.append(str(imz["unvan"]))
    return lines


def _signatures(p: _Pages, signers: list[dict[str, Any]]) -> None:
    """One signer: far right, centred block. Two: higher title on the right. More: highest on the left (md. 17)."""
    if not signers:
        return
    blocks = [_imza_satirlari(s) for s in signers]
    if len(blocks) == 2:
        blocks = [blocks[1], blocks[0]]
    n = len(blocks)
    p.need(max(len(b) for b in blocks) + 1)
    top = p.y
    for i, lines in enumerate(blocks):
        maxw = max(text_width(ln, SIZE) for ln in lines)
        if n == 1:
            cx = p.right - maxw / 2
        else:
            col = (p.right - p.left) / n
            cx = p.left + col * i + col / 2 if i < n - 1 else p.right - max(maxw, col * 0.6) / 2
        p.y = top
        p.mark(f"imza_{i}", cx)
        p.block(lines, cx)
    p.y = top - LEAD * max(len(b) for b in blocks)


def _footer(p: _Pages, r: dict[str, Any], seal: dict[str, Any] | None, flow_extra: dict[str, Any]) -> None:
    il = r.get("iletisim") or {}
    total = len(p.pages)
    left = [ln for ln in (
        il.get("adres") and f"Adres: {il['adres']}",
        " ".join(x for x in (il.get("telefon") and f"Telefon: {il['telefon']}",
                             il.get("eposta") and f"E-posta: {il['eposta']}") if x),
        " ".join(x for x in (il.get("kep") and f"KEP: {il['kep']}", il.get("web") and f"İnternet: {il['web']}") if x),
    ) if ln]
    right = [ln for ln in (il.get("bilgi_kisi") and f"Bilgi için: {il['bilgi_kisi']}", il.get("bilgi_unvan")) if ln]
    for n in range(1, total + 1):
        y_line = FOOTER_TOP
        if seal:
            p.text(p.left, y_line + 4 + SMALL * 1.3, INTEGRITY_NOTICE, SMALL, page=n)
            p.text(p.left, y_line + 4, f"Doğrulama kodu: {seal['kod']}  (distRA içinde denetlenir)", SMALL, page=n)
        p.line(p.left, y_line, p.right, y_line, n)
        y = y_line - SMALL * 1.4
        for ln in left:
            p.text(p.left, y, ln, SMALL, page=n)
            y -= SMALL * 1.3
        y = y_line - SMALL * 1.4
        for ln in right:
            p.text(p.right - text_width(str(ln), SMALL), y, str(ln), SMALL, page=n)
            y -= SMALL * 1.3
        if total > 1:
            s = f"{n}/{total}"
            p.text((p.width - text_width(s, SMALL)) / 2, 10 * MM, s, SMALL, page=n)
        if r.get("gizlilik"):
            g = r["gizlilik"]
            p.text((p.width - text_width(g, 9, True)) / 2, p.height - 8 * MM, g, 9, True, page=n)
            p.text((p.width - text_width(g, 9, True)) / 2, 5 * MM, g, 9, True, page=n)
        if flow_extra.get("asli_gibidir") and n:
            st = flow_extra["asli_gibidir"]
            x = p.right - 62 * MM
            p.text(x, p.height - 22 * MM, "ASLI GİBİDİR", 10, True, page=n)
            p.text(x, p.height - 22 * MM - 12, f"{st['tarih']}  {st['ad']}", SMALL, page=n)
            p.text(x, p.height - 22 * MM - 22, st.get("unvan", ""), SMALL, page=n)
    p.trace["sayfa_sayisi"] = total


def _paraf_block(p: _Pages, steps: list[dict[str, Any]], title: str = "") -> None:
    if not steps:
        return
    p.skip(1)
    if title:
        p.row(title, size=9, bold=True)
    p.mark("paraf" if not title else "koordinasyon", p.left)
    for s in steps:
        p.row(f"{s.get('tarih', '')}  {s.get('unvan', '')} : {s.get('ad_soyad', '')}", size=9)


def render(r: dict[str, Any], *, flow: dict[str, Any] | None = None, nusha: str = "muhatap") -> tuple[bytes, dict[str, Any]]:
    """Lay out the letter. `nusha='idare'` adds initials and coordination (never sent to the recipient)."""
    flow = flow or {}
    tur = r.get("tur") or "ust_yazi"
    spec = TURLER.get(tur, {})
    extra: dict[str, Any] = {}
    if tur == "asli_gibidir":
        extra["asli_gibidir"] = r["ek_alanlar"].get("tasdik") or {}
        r = r["ek_alanlar"].get("kaynak") or r
        tur = r.get("tur") or "ust_yazi"
        spec = TURLER.get(tur, {})
    p = _Pages(bool(r.get("logo_sayisi")))
    if tur == "dilekce":
        _dilekce(p, r)
    else:
        _standard(p, r, tur, spec, flow)
    if nusha == "idare":
        _paraf_block(p, flow.get("paraflar") or [])
        _paraf_block(p, flow.get("koordinasyon") or [], "Koordinasyon:")
    _footer(p, r, flow.get("seal"), extra)
    pdf = _write_pdf(p, {"cover": {"title": r.get("konu") or spec.get("ad", "Resmî yazı")}})  # type: ignore[arg-type]
    return pdf, p.trace


def _standard(p: _Pages, r: dict[str, Any], tur: str, spec: dict[str, Any], flow: dict[str, Any]) -> None:
    b = r["baslik"]
    if r.get("ivedilik"):
        iv = r["ivedilik"] + (f" ({r['sure_gun']} gün)" if r["ivedilik"] == "GÜNLÜDÜR" else "")
        p.text(p.right - text_width(iv, SIZE, True), p.top - LEAD, iv, SIZE, True)
    p.mark("baslik", p.width / 2, p.y - LEAD)
    head = [x for x in (b.get("ust", ""), b["idare"], b["birim"], b["alt_birim"]) if x]
    bold_lines = 2 if b.get("ust") else 1
    for i, ln in enumerate(head):
        p.row(ln, align="center", bold=i < bold_lines)
    if tur == "bilgi_notu":
        p.skip(1)
        p.row("BİLGİ NOTU", align="center", bold=True)
        p.labelled("Konu", r["konu"], p.width / 2)
        p.labelled("Tarih", r.get("tarih") or format_tarih(None))
        p.skip(1)
        for para in r["metin"]:
            p.justified(para)
        p.skip(1)
        p.row(f"Hazırlayan: {r['ek_alanlar'].get('hazirlayan', '')}")
        return
    p.skip(2)
    sayi = r.get("sayi") or "..."
    p.labelled("Sayı", sayi)
    p.mark("sayi", p.left)
    tarih = r.get("tarih") or ""
    if tarih:
        p.text(p.right - text_width(tarih, SIZE), p.y, tarih)
        p.mark("tarih", p.right - text_width(tarih, SIZE))
    if tur != "tutanak":
        p.labelled("Konu", r["konu"], p.width / 2)
        p.mark("konu", p.left)
    title = spec.get("baslik_metni")
    if title:
        p.skip(2)
        no = r["ek_alanlar"].get("genelge_no") if tur == "genelge" else ""
        p.row(f"{title} {no}".strip(), align="center", bold=True)
        p.mark("tur_basligi", p.width / 2)
    else:
        lines = muhatap_satirlari(r)
        if r["muhatap"]["tip"] == "makam":
            lines = [lines[0] if lines[0].endswith("MAKAMINA") else f"{lines[0]} MAKAMINA"] + lines[1:]
        if lines:
            p.skip(1)
            p.mark("muhatap", p.width / 2, p.y - LEAD)
            for i, ln in enumerate(lines):
                p.row(ln, align="center", bold=i == 0)
    ilgi = ilgi_satirlari(r)
    if ilgi:
        p.skip(1)
        p.mark("ilgi", p.left, p.y - LEAD)
        for i, ln in enumerate(ilgi):
            if i == 0:
                p.labelled("İlgi", ln)
            else:
                for part in p.wrap(ln, p.right - COLON_X - 6):
                    p.row(part, x=COLON_X + 6)
    if tur == "tutanak":
        ek = r["ek_alanlar"]
        p.labelled("Yer", str(ek.get("yer", "")))
        p.labelled("Tarih", r.get("tarih") or format_tarih(None))
    p.skip(1 if ilgi else 2)
    p.mark("metin", p.left + INDENT, p.y - LEAD)
    paras = list(r["metin"])
    if tur == "ret_iade":
        paras.append(f"Gerekçe: {r['ek_alanlar'].get('gerekce', '')}")
    if paras and tur not in ("tutanak",):
        last = paras[-1]
        closing = kapanis_cumlesi(r)
        if closing and closing.split()[-2:] != last.split()[-2:]:
            paras.append(closing)
    for para in paras:
        p.justified(para)
    p.skip(2)
    if tur == "olur":
        _olur_blocks(p, r, flow)
    else:
        _signatures(p, r.get("imzacilar") or [])
    _ekler(p, r)
    _dagitim(p, r)


def _olur_blocks(p: _Pages, r: dict[str, Any], flow: dict[str, Any]) -> None:
    _signatures(p, (r.get("imzacilar") or [])[:1])
    for g in flow.get("gorusler") or []:
        p.skip(1)
        p.row("Uygun görüşle arz ederim.", align="right")
        _signatures(p, [g])
    p.skip(2)
    p.row("OLUR", align="center", bold=True)
    p.mark("olur", p.width / 2)
    olur = flow.get("olur") or {}
    p.row(olur.get("tarih") or "..../..../......", align="center")
    if olur:
        p.block(_imza_satirlari(olur), p.width / 2)


def _ekler(p: _Pages, r: dict[str, Any]) -> None:
    ekler = r.get("ekler") or []
    if not ekler:
        return
    p.skip(1)
    p.mark("ek", p.left, p.y - LEAD)

    def label(e: dict[str, Any]) -> str:
        s = e["ad"] + (f" ({e['aciklama']})" if e.get("aciklama") else "")
        return s + (" - Ek konulmadı" if e.get("gonderilmedi") else "")

    if len(ekler) == 1:
        p.row(f"Ek: {label(ekler[0])}")
        return
    p.row("Ekler:")
    for i, e in enumerate(ekler, start=1):
        p.row(f"{i}- {label(e)}")


def _dagitim(p: _Pages, r: dict[str, Any]) -> None:
    g, b = r["dagitim"]["geregi"], r["dagitim"]["bilgi"]
    if not g and not b:
        return
    p.skip(1)
    p.row("Dağıtım:")
    p.mark("dagitim", p.left)
    mid = p.width / 2
    p.need(1 + max(len(g), len(b)))
    p.y -= LEAD
    if g:
        p.text(p.left, p.y, "Gereği:")
    if b:
        p.text(mid, p.y, "Bilgi:")
        p.mark("dagitim_bilgi", mid)
    for i in range(max(len(g), len(b))):
        p.y -= LEAD
        if i < len(g):
            p.text(p.left, p.y, g[i])
        if i < len(b):
            p.text(mid, p.y, b[i])


def _dilekce(p: _Pages, r: dict[str, Any]) -> None:
    tarih = r.get("tarih") or format_tarih(None)
    p.row(tarih, align="right")
    p.mark("tarih", p.right - text_width(tarih, SIZE))
    p.skip(2)
    lines = muhatap_satirlari(r)
    p.mark("muhatap", p.width / 2, p.y - LEAD)
    for i, ln in enumerate(lines):
        p.row(ln, align="center", bold=i == 0)
    p.skip(2)
    for para in r["metin"]:
        p.justified(para)
    p.skip(2)
    _signatures(p, r.get("imzacilar") or [])
    p.skip(1)
    p.row("Adres:")
    for ln in str(r["ek_alanlar"].get("adres", "")).splitlines():
        p.row(ln)
    _ekler(p, r)
