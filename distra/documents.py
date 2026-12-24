"""Written documents (#53): rich text, templates, PDF and DOCX, pure Python.

`doc_kind = "document"` keeps a list of blocks (headings, paragraphs with bold /
italic / underline runs and footnotes, lists, tables, page breaks), a page setup and
an optional header and footer with page numbers.

Templates follow the section order of real documents. The official letter
(`resmi_yazi`) follows the layout in the Regulation on the Procedures and Principles of
Official Correspondence (Resmî Yazışmalarda Uygulanacak Usul ve Esaslar Hakkında
Yönetmelik): heading, number and date, subject, addressee, reference, text,
signature, attachments and distribution. distRA does not add institution codes, does
not imitate any real institution, and its documents carry no electronic signature.
"""

from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
import zipfile
import zlib
from typing import Any

from .kernel import DistraKernel, Node
from .klasik import KLASIK
from .paper import (
    PAPER_SCHEMA,
    PAPER_SIZES,
    PaperValidationError,
    _load_paper_doc,
    _now_iso,
    _save_paper_doc,
    _today_iso,
    _validate_paper_size,
    _xml_escape,
    one_change,
)

BLOCK_TYPES = ("heading", "paragraph", "list", "table", "page_break")
ALIGNS = ("left", "center", "right", "justify")
DEFAULT_MARGINS = {"top": 25, "bottom": 25, "left": 25, "right": 20}

# ----------------------------------------------------------------------------
# Inline markup: **kalın**, *italik*, __altı çizili__, [^dipnot metni]
# ----------------------------------------------------------------------------
_MARKUP_RE = re.compile(r"(\*\*.+?\*\*|__.+?__|\*.+?\*|\[\^.+?\])", re.S)


def runs_from_markup(text: str) -> list[dict[str, Any]]:
    """Turn light markup into runs. Unmatched markers are kept as plain text."""
    runs: list[dict[str, Any]] = []
    for part in _MARKUP_RE.split(text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            runs.append({"text": part[2:-2], "bold": True})
        elif part.startswith("__") and part.endswith("__") and len(part) > 4:
            runs.append({"text": part[2:-2], "underline": True})
        elif part.startswith("[^") and part.endswith("]"):
            runs.append({"text": "", "footnote": part[2:-1].strip()})
        elif part.startswith("*") and part.endswith("*") and len(part) > 2:
            runs.append({"text": part[1:-1], "italic": True})
        else:
            runs.append({"text": part})
    return runs


def runs_text(runs: list[dict[str, Any]]) -> str:
    return "".join(r.get("text", "") for r in runs)


def _clean_runs(runs: Any) -> list[dict[str, Any]]:
    if isinstance(runs, str):
        return runs_from_markup(runs)
    if not isinstance(runs, list):
        raise PaperValidationError("Metin parçaları (runs) liste olmalıdır.")
    out = []
    for r in runs:
        if not isinstance(r, dict):
            raise PaperValidationError("Her metin parçası bir nesne olmalıdır.")
        run = {"text": str(r.get("text", ""))}
        for flag in ("bold", "italic", "underline"):
            if r.get(flag):
                run[flag] = True
        if r.get("footnote"):
            run["footnote"] = str(r["footnote"])
        out.append(run)
    return out


def _clean_block(block: Any) -> dict[str, Any]:
    if not isinstance(block, dict) or block.get("type") not in BLOCK_TYPES:
        raise PaperValidationError(f"Blok türü şunlardan biri olmalıdır: {', '.join(BLOCK_TYPES)}")
    kind = block["type"]
    if kind == "page_break":
        return {"type": "page_break"}
    if kind == "heading":
        level = int(block.get("level", 1))
        if level not in (1, 2, 3):
            raise PaperValidationError("Başlık düzeyi 1, 2 veya 3 olmalıdır.")
        return {"type": "heading", "level": level, "runs": _clean_runs(block.get("runs", block.get("text", ""))),
                "align": _align(block.get("align", "left"))}
    if kind == "paragraph":
        return {"type": "paragraph", "runs": _clean_runs(block.get("runs", block.get("text", ""))),
                "align": _align(block.get("align", "left"))}
    if kind == "list":
        items = block.get("items") or []
        return {"type": "list", "ordered": bool(block.get("ordered")), "items": [_clean_runs(i) for i in items]}
    rows = block.get("rows") or []
    if not rows or not all(isinstance(r, list) for r in rows):
        raise PaperValidationError("Tablo en az bir satır içermelidir.")
    width = max(len(r) for r in rows)
    extra = {"role": str(block["role"])} if block.get("role") else {}
    return {**extra, "type": "table", "header": bool(block.get("header", True)), "borders": bool(block.get("borders", True)),
            "rows": [[str(c) for c in r] + [""] * (width - len(r)) for r in rows]}


def _align(value: Any) -> str:
    if value not in ALIGNS:
        raise PaperValidationError(f"Hizalama şunlardan biri olmalıdır: {', '.join(ALIGNS)}")
    return str(value)


def _clean_setup(setup: dict[str, Any] | None) -> dict[str, Any]:
    setup = setup or {}
    orientation = setup.get("orientation", "portrait")
    if orientation not in ("portrait", "landscape"):
        raise PaperValidationError("Sayfa yönü portrait veya landscape olmalıdır.")
    margins = {**DEFAULT_MARGINS, **(setup.get("margins_mm") or {})}
    for k, v in margins.items():
        if k not in DEFAULT_MARGINS or not 5 <= float(v) <= 60:
            raise PaperValidationError("Kenar boşlukları top/bottom/left/right, 5-60 mm olmalıdır.")
    gorunum = setup.get("gorunum", "modern")
    if gorunum not in ("modern", "klasik"):
        raise PaperValidationError("Görünüm modern ya da klasik olmalıdır.")
    yon = setup.get("yon", "ltr")
    if yon not in ("ltr", "rtl"):
        raise PaperValidationError("Yazı yönü ltr (soldan sağa) ya da rtl (sağdan sola) olmalıdır.")
    out = {"paper_size": _validate_paper_size(setup.get("paper_size", "A4")), "orientation": orientation,
           "margins_mm": {k: float(v) for k, v in margins.items()}}
    if gorunum != "modern":
        out["gorunum"] = gorunum  # view layer only (#52); the blocks are the same as a modern document
    if yon != "ltr":
        out["yon"] = yon
    return out


# ----------------------------------------------------------------------------
# Templates
# ----------------------------------------------------------------------------
def _p(text: str, align: str = "left") -> dict[str, Any]:
    return {"type": "paragraph", "runs": runs_from_markup(text), "align": align}


def _h(text: str, level: int = 1, align: str = "left") -> dict[str, Any]:
    return {"type": "heading", "level": level, "runs": runs_from_markup(text), "align": align}


def _lines(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(v) for v in value if str(v).strip()]
    return [ln for ln in str(value or "").splitlines() if ln.strip()]


def _tpl_resmi_yazi(f: dict[str, Any]) -> list[dict[str, Any]]:
    kurum = str(f.get("kurum") or "").strip()
    if not kurum:
        raise PaperValidationError("Resmî yazı şablonu için 'kurum' (yazıyı gönderen kurum/birim adı) gereklidir.")
    blocks: list[dict[str, Any]] = []
    head = ([str(f["ust_baslik"])] if f.get("ust_baslik") else []) + [kurum] + _lines(f.get("birim"))
    for line in head:
        blocks.append(_p(f"**{line}**", "center"))
    blocks.append({"type": "table", "header": False, "borders": False, "role": "sayi_tarih", "rows": [
        [f"Sayı : {f.get('sayi') or '...'}", f"{f.get('tarih') or _today_iso()}"]]})
    blocks.append(_p(f"Konu : {f.get('konu') or ''}"))
    blocks.append(_p(""))
    muhatap = str(f.get("muhatap") or "").replace("i", "İ").replace("ı", "I").upper()  # Turkish casing
    blocks.append(_p(f"**{muhatap}**", "center"))
    for i, ilgi in enumerate(_lines(f.get("ilgi"))):
        blocks.append(_p(f"İlgi : {chr(97 + i)}) {ilgi}"))
    for para in _lines(f.get("metin")):
        blocks.append(_p(para, "justify"))
    blocks.append(_p(""))
    for line in [f.get("imza_ad") or "", f.get("imza_unvan") or ""]:
        if line:
            blocks.append(_p(str(line), "right"))
    ekler = _lines(f.get("ekler"))
    if ekler:
        blocks.append(_p("**Ek:**"))
        blocks.append({"type": "list", "ordered": True, "items": [runs_from_markup(e) for e in ekler]})
    geregi, bilgi = _lines(f.get("dagitim_geregi")), _lines(f.get("dagitim_bilgi"))
    if geregi or bilgi:
        blocks.append(_p("**Dağıtım:**"))
        rows = [["Gereği:", "Bilgi:"]] + [[g, b] for g, b in zip(geregi + [""] * len(bilgi), bilgi + [""] * len(geregi),
                                                                 strict=False) if g or b]
        blocks.append({"type": "table", "header": True, "rows": rows})
    return blocks


def _tpl_rapor(f: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = [_h(str(f.get("baslik") or "Rapor"), 1, "center"),
              _p(f"Hazırlayan: {f.get('hazirlayan') or ''}    Tarih: {f.get('tarih') or _today_iso()}", "center")]
    if f.get("ozet"):
        blocks += [_h("Özet", 2), _p(str(f["ozet"]), "justify")]
    for section in f.get("bolumler") or []:
        blocks += [_h(str(section.get("baslik", "")), 2)] + [_p(t, "justify") for t in _lines(section.get("metin"))]
    if f.get("sonuc"):
        blocks += [_h("Sonuç", 2), _p(str(f["sonuc"]), "justify")]
    return blocks


def _tpl_sozlesme(f: dict[str, Any]) -> list[dict[str, Any]]:
    taraflar = _lines(f.get("taraflar"))
    blocks = [_h(str(f.get("baslik") or "Sözleşme"), 1, "center"), _h("Madde 1 - Taraflar", 2)]
    blocks.append({"type": "list", "ordered": True, "items": [runs_from_markup(t) for t in taraflar]})
    blocks += [_h("Madde 2 - Konu", 2), _p(str(f.get("konu") or ""), "justify")]
    for i, madde in enumerate(_lines(f.get("maddeler")), start=3):
        blocks += [_h(f"Madde {i}", 2), _p(madde, "justify")]
    blocks.append(_p(f"İşbu sözleşme {f.get('tarih') or _today_iso()} tarihinde imzalanmıştır.", "justify"))
    if taraflar:
        blocks.append({"type": "table", "header": True, "rows": [taraflar, ["İmza"] * len(taraflar)]})
    return blocks


def _tpl_teklif(f: dict[str, Any]) -> list[dict[str, Any]]:
    rows = [["Kalem", "Miktar", "Birim Fiyat", "Tutar"]]
    total = 0.0
    for item in f.get("kalemler") or []:
        qty, price = float(item.get("miktar", 0)), float(item.get("birim_fiyat", 0))
        total += qty * price
        rows.append([str(item.get("ad", "")), f"{qty:g}", f"{price:,.2f}", f"{qty * price:,.2f}"])
    para = str(f.get("para_birimi") or "TL")
    rows.append(["Toplam", "", "", f"{total:,.2f} {para}"])
    return [_h(f"Teklif - {f.get('musteri') or ''}", 1),
            _p(f"Teklifi veren: {f.get('firma') or ''}    Tarih: {f.get('tarih') or _today_iso()}"),
            {"type": "table", "header": True, "rows": rows},
            _p(f"Teklifin geçerlilik süresi: {f.get('gecerlilik') or '30 gün'}")]


def _tpl_tutanak(f: dict[str, Any]) -> list[dict[str, Any]]:
    katilim = _lines(f.get("katilimcilar"))
    blocks = [_h(str(f.get("baslik") or "Toplantı Tutanağı"), 1, "center"),
              _p(f"Tarih: {f.get('tarih') or _today_iso()}    Yer: {f.get('yer') or ''}"),
              _h("Katılımcılar", 2), {"type": "list", "ordered": False, "items": [runs_from_markup(k) for k in katilim]},
              _h("Gündem", 2), {"type": "list", "ordered": True, "items": [runs_from_markup(g) for g in
                                                                            _lines(f.get("gundem"))]},
              _h("Kararlar", 2), {"type": "list", "ordered": True, "items": [runs_from_markup(k) for k in
                                                                              _lines(f.get("kararlar"))]}]
    if katilim:
        blocks.append({"type": "table", "header": True, "rows": [["Ad Soyad", "İmza"]] + [[k, ""] for k in katilim]})
    return blocks


def _tpl_ic_yazisma(f: dict[str, Any]) -> list[dict[str, Any]]:
    return [_h("İç Yazışma Notu", 1),
            {"type": "table", "header": False, "rows": [["Kime", str(f.get("kime") or "")],
                                                        ["Kimden", str(f.get("kimden") or "")],
                                                        ["Tarih", str(f.get("tarih") or _today_iso())],
                                                        ["Konu", str(f.get("konu") or "")]]},
            *[_p(t, "justify") for t in _lines(f.get("metin"))]]


TEMPLATES = {
    "resmi_yazi": ("Resmî yazı", _tpl_resmi_yazi),
    "rapor": ("Rapor", _tpl_rapor),
    "sozlesme": ("Sözleşme", _tpl_sozlesme),
    "teklif": ("Teklif", _tpl_teklif),
    "tutanak": ("Toplantı tutanağı", _tpl_tutanak),
    "ic_yazisma": ("İç yazışma notu", _tpl_ic_yazisma),
    **{k: (v["ad"], v["fn"]) for k, v in KLASIK.items()},
}


# ----------------------------------------------------------------------------
# Paper document API
# ----------------------------------------------------------------------------
def create_document(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    blocks: list[dict[str, Any]] | None = None,
    template: str | None = None,
    fields: dict[str, Any] | None = None,
    page_setup: dict[str, Any] | None = None,
    header: str = "",
    footer: str = "",
    page_numbers: bool = True,
) -> tuple[Node, dict[str, Any]]:
    """Create a written document, empty, from blocks, or from a template with fields."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Belge başlığı boş olamaz.")
    if template is not None:
        if template not in TEMPLATES:
            raise PaperValidationError(f"Şablon şunlardan biri olmalıdır: {', '.join(TEMPLATES)}")
        raw_blocks = TEMPLATES[template][1](dict(fields or {}))
        if template in KLASIK:
            page_setup = {"gorunum": "klasik", **(page_setup or {})}
    else:
        raw_blocks = blocks or [{"type": "paragraph", "runs": []}]
    now = _now_iso()
    doc = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "document",
        "cover": {"title": clean_title, "author": owner, "paper_size": _clean_setup(page_setup)["paper_size"],
                  "created_at": now},
        "template": template,
        "fields": dict(fields or {}),
        "page_setup": _clean_setup(page_setup),
        "header": header,
        "footer": footer,
        "page_numbers": bool(page_numbers),
        "blocks": [_clean_block(b) for b in raw_blocks],
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    if template == "resmi_yazi":
        doc["subject"] = str((fields or {}).get("konu") or "")
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def _load_document(kernel: DistraKernel, evrak_id: str) -> tuple[Node, dict[str, Any]]:
    node, doc = _load_paper_doc(kernel, evrak_id)
    if doc.get("doc_kind") != "document":
        raise PaperValidationError("Bu evrak bir yazı belgesi değil.")
    return node, doc


@one_change
def update_document(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    blocks: list[dict[str, Any]] | None = None,
    page_setup: dict[str, Any] | None = None,
    header: str | None = None,
    footer: str | None = None,
    page_numbers: bool | None = None,
) -> dict[str, Any]:
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_document(kernel, evrak_id)
    if blocks is not None:
        doc["blocks"] = [_clean_block(b) for b in blocks]
    if page_setup is not None:
        doc["page_setup"] = _clean_setup(page_setup)
        doc["cover"]["paper_size"] = doc["page_setup"]["paper_size"]
    if header is not None:
        doc["header"] = header
    if footer is not None:
        doc["footer"] = footer
    if page_numbers is not None:
        doc["page_numbers"] = bool(page_numbers)
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    return saved


def apply_document_number(doc: dict[str, Any], number: str) -> bool:
    """Write an assigned number into an official letter's 'Sayı' line. Returns True if changed."""
    for block in doc.get("blocks") or []:
        if block.get("type") == "table" and block.get("role") == "sayi_tarih" and block.get("rows"):
            block["rows"][0][0] = f"Sayı : {number}"
            fields = doc.setdefault("fields", {})
            fields["sayi"] = number
            return True
    return False


# ----------------------------------------------------------------------------
# PDF (pure Python, standard Helvetica with a Turkish encoding)
# ----------------------------------------------------------------------------
MM = 72.0 / 25.4
_HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278] + [556] * 10 + [
    278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278,
    556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334,
    584]
_TR_BASE = str.maketrans("ğĞşŞıİçÇöÖüÜâÂîÎûÛ", "gGsSiIcCoOuUaAiIuU")
# Windows-1254 places Turkish letters where WinAnsi has others; tell the viewer their glyph names.
_DIFFERENCES = "[208 /Gbreve 221 /Idotaccent 222 /Scedilla 240 /gbreve 253 /dotlessi 254 /scedilla]"


def _char_width(ch: str, bold: bool) -> float:
    base = ch.translate(_TR_BASE)
    code = ord(base) if base else 63
    w = _HELV[code - 32] if 32 <= code <= 126 else 556
    if ch == "ı":
        w = 278
    return w * (1.06 if bold else 1.0)


def text_width(text: str, size: float, bold: bool = False) -> float:
    return sum(_char_width(c, bold) for c in text) * size / 1000.0


def _pdf_bytes(text: str) -> bytes:
    text = text.replace("₺", "TL").replace("’", "'").replace("“", '"').replace("”", '"')
    raw = text.encode("cp1254", errors="replace")
    return raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


_FONT_KEYS = {(False, False): "F1", (True, False): "F2", (False, True): "F3", (True, True): "F4"}
_FONT_NAMES = {"F1": "Helvetica", "F2": "Helvetica-Bold", "F3": "Helvetica-Oblique", "F4": "Helvetica-BoldOblique"}


class _Layout:
    def __init__(self, doc: dict[str, Any]) -> None:
        setup = doc.get("page_setup") or _clean_setup(None)
        size = PAPER_SIZES[setup["paper_size"]]
        w, h = size["width_mm"] * MM, size["height_mm"] * MM
        if setup["orientation"] == "landscape":
            w, h = h, w
        self.width, self.height = w, h
        m = setup["margins_mm"]
        self.left, self.right = m["left"] * MM, w - m["right"] * MM
        self.top, self.bottom = h - m["top"] * MM, m["bottom"] * MM
        self.pages: list[list[str]] = [[]]
        self.y = self.top
        self.footnotes: list[str] = []

    @property
    def ops(self) -> list[str]:
        return self.pages[-1]

    def new_page(self) -> None:
        self.pages.append([])
        self.y = self.top

    def ensure(self, height: float) -> None:
        if self.y - height < self.bottom:
            self.new_page()

    def text_at(self, x: float, y: float, text: str, size: float, bold: bool = False, italic: bool = False) -> None:
        font = _FONT_KEYS[(bold, italic)]
        self.ops.append(f"BT /{font} {size:.1f} Tf {x:.2f} {y:.2f} Td (" + _pdf_bytes(text).decode("latin-1") + ") Tj ET")

    def line(self, x1: float, y1: float, x2: float, y2: float, width: float = 0.5) -> None:
        self.ops.append(f"{width:.2f} w {x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S")

    # -- inline layout ----------------------------------------------------------------
    def _words(self, runs: list[dict[str, Any]]) -> list[tuple[str, dict[str, Any]]]:
        words: list[tuple[str, dict[str, Any]]] = []
        for run in runs:
            if run.get("footnote"):
                self.footnotes.append(run["footnote"])
                words.append((f"[{len(self.footnotes)}]", {"text": "", "superscript": True}))
                continue
            for piece in re.split(r"(\s+)", run.get("text", "")):
                if piece:
                    words.append((piece, run))
        return words

    def paragraph(self, runs: list[dict[str, Any]], *, size: float = 11, align: str = "left", indent: float = 0,
                  bold_all: bool = False, after: float = 6, prefix: str = "") -> None:
        leading = size * 1.35
        x0, maxw = self.left + indent, self.right - self.left - indent
        words = self._words(runs)
        if prefix:
            words = [(prefix + " ", {"text": ""})] + words
        lines: list[list[tuple[str, dict[str, Any], float]]] = []
        cur: list[tuple[str, dict[str, Any], float]] = []
        cur_w = 0.0
        for word, run in words:
            bold = bold_all or bool(run.get("bold"))
            ww = text_width(word, size * (0.7 if run.get("superscript") else 1), bold)
            if word.isspace():
                if cur:
                    cur.append((" ", run, text_width(" ", size)))
                    cur_w += text_width(" ", size)
                continue
            if cur and cur_w + ww > maxw:
                while cur and cur[-1][0] == " ":
                    cur_w -= cur.pop()[2]
                lines.append(cur)
                cur, cur_w = [], 0.0
            cur.append((word, run, ww))
            cur_w += ww
        while cur and cur[-1][0] == " ":
            cur.pop()
        if cur or not lines:
            lines.append(cur)
        for ln in lines:
            self.ensure(leading)
            self.y -= leading
            width = sum(p[2] for p in ln)
            x = x0 + (maxw - width if align == "right" else (maxw - width) / 2 if align == "center" else 0)
            for word, run, ww in ln:
                bold = bold_all or bool(run.get("bold"))
                italic = bool(run.get("italic"))
                if run.get("superscript"):
                    self.text_at(x, self.y + size * 0.35, word, size * 0.7, bold, italic)
                elif word != " ":
                    self.text_at(x, self.y, word, size, bold, italic)
                if run.get("underline") and word != " ":
                    self.line(x, self.y - 1.5, x + ww, self.y - 1.5, 0.6)
                elif run.get("underline") and word == " ":
                    self.line(x, self.y - 1.5, x + ww, self.y - 1.5, 0.6)
                x += ww
        self.y -= after

    def table(self, rows: list[list[str]], header: bool, size: float = 10, borders: bool = True) -> None:
        ncol = max(len(r) for r in rows)
        colw = (self.right - self.left) / ncol
        pad, leading = 3.0, size * 1.3
        for ri, row in enumerate(rows):
            bold = header and ri == 0
            wrapped = [self._wrap_cell(str(c), colw - 2 * pad, size, bold) for c in row]
            height = max(len(w) for w in wrapped) * leading + 2 * pad
            if self.y - height < self.bottom:
                self.new_page()
            top = self.y
            for ci, lines in enumerate(wrapped):
                x = self.left + ci * colw
                ty = top - pad
                for ln in lines:
                    ty -= leading
                    self.text_at(x + pad, ty + 2, ln, size, bold)
            bottom = top - height
            if borders:
                self.line(self.left, top, self.right, top)
                self.line(self.left, bottom, self.right, bottom)
                for ci in range(ncol + 1):
                    self.line(self.left + ci * colw, top, self.left + ci * colw, bottom)
            self.y = bottom
        self.y -= 8

    @staticmethod
    def _wrap_cell(text: str, width: float, size: float, bold: bool) -> list[str]:
        out: list[str] = []
        for para in text.split("\n") or [""]:
            line = ""
            for word in para.split(" "):
                trial = f"{line} {word}".strip()
                if line and text_width(trial, size, bold) > width:
                    out.append(line)
                    line = word
                else:
                    line = trial
            out.append(line)
        return out or [""]


def export_document_pdf(doc: dict[str, Any]) -> bytes:
    """Lay out the document on its paper size and return a PDF (Helvetica, Windows-1254 text)."""
    if (doc.get("page_setup") or {}).get("yon") == "rtl":
        texts = [r.get("text", "") for b in doc.get("blocks") or [] for r in b.get("runs") or []]
        texts += [c for b in doc.get("blocks") or [] for row in b.get("rows") or [] for c in row]
        try:
            "".join(texts).replace("₺", "").encode("cp1254")
        except UnicodeEncodeError as exc:
            raise PaperValidationError(
                "Sağdan sola yazılan Arap harfli metin PDF'e aktarılamıyor (yerleşik yazı tipi desteklemiyor); "
                "DOCX olarak indirin.") from exc
    lay = _Layout(doc)
    sizes = {1: 16.0, 2: 13.5, 3: 12.0}
    for block in doc.get("blocks") or []:
        kind = block.get("type")
        if kind == "page_break":
            lay.new_page()
        elif kind == "heading":
            lay.ensure(40)
            lay.paragraph(block.get("runs") or [], size=sizes.get(block.get("level", 1), 12),
                          align=block.get("align", "left"), bold_all=True, after=8)
        elif kind == "paragraph":
            lay.paragraph(block.get("runs") or [], align=block.get("align", "left"))
        elif kind == "list":
            for i, item in enumerate(block.get("items") or [], start=1):
                lay.paragraph(item, indent=14, prefix=f"{i}." if block.get("ordered") else "•", after=2)
            lay.y -= 4
        elif kind == "table":
            lay.table(block.get("rows") or [[""]], bool(block.get("header", True)),
                      borders=bool(block.get("borders", True)))
    if lay.footnotes:
        lay.ensure(30)
        lay.line(lay.left, lay.y - 4, lay.left + 120, lay.y - 4)
        lay.y -= 8
        for i, note in enumerate(lay.footnotes, start=1):
            lay.paragraph([{"text": f"[{i}] {note}"}], size=9, after=2)
    total = len(lay.pages)
    header, footer = str(doc.get("header") or ""), str(doc.get("footer") or "")
    for n, ops in enumerate(lay.pages, start=1):
        if header:
            ops.append(_centered(lay, lay.height - lay.bottom * 0.5 - 4, header))
        foot = footer
        if doc.get("page_numbers", True):
            foot = (foot + "    " if foot else "") + f"Sayfa {n} / {total}"
        if foot:
            ops.append(_centered(lay, lay.bottom * 0.5, foot))
    return _write_pdf(lay, doc)


def _centered(lay: _Layout, y: float, text: str) -> str:
    x = (lay.width - text_width(text, 9)) / 2
    return f"BT /F1 9.0 Tf {x:.2f} {y:.2f} Td (" + _pdf_bytes(text).decode("latin-1") + ") Tj ET"


def _write_pdf(lay: _Layout, doc: dict[str, Any]) -> bytes:
    objects: list[bytes] = []

    def add(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    enc = add(f"<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences {_DIFFERENCES} >>".encode())
    font_ids = {k: add(f"<< /Type /Font /Subtype /Type1 /BaseFont /{v} /Encoding {enc} 0 R >>".encode())
                for k, v in _FONT_NAMES.items()}
    fonts = " ".join(f"/{k} {i} 0 R" for k, i in font_ids.items())
    pages_id = len(objects) + 1 + 2 * len(lay.pages)  # reserved after content/page pairs
    page_ids = []
    for ops in lay.pages:
        stream = zlib.compress("\n".join(ops).encode("latin-1"))
        content = add(b"<< /Length " + str(len(stream)).encode() + b" /Filter /FlateDecode >>\nstream\n" + stream
                      + b"\nendstream")
        page_ids.append(add(
            f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 {lay.width:.2f} {lay.height:.2f}] "
            f"/Resources << /Font << {fonts} >> >> /Contents {content} 0 R >>".encode()))
    kids = " ".join(f"{p} 0 R" for p in page_ids)
    assert add(f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode()) == pages_id
    title = (doc.get("cover") or {}).get("title", "")
    info = add(b"<< /Title (" + _pdf_bytes(str(title)) + b") /Producer (distRA) >>")
    catalog = add(f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode())
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for off in offsets:
        out.write(f"{off:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objects) + 1} /Root {catalog} 0 R /Info {info} 0 R >>\nstartxref\n{xref}\n%%EOF\n"
              .encode())
    return out.getvalue()


# ----------------------------------------------------------------------------
# DOCX
# ----------------------------------------------------------------------------
_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG = "http://schemas.openxmlformats.org/package/2006/relationships"
_REL_BASE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
_JC = {"left": "left", "center": "center", "right": "right", "justify": "both"}


def _twips(mm: float) -> int:
    return round(mm * 1440 / 25.4)


def _run_xml(run: dict[str, Any], footnote_ids: list[str]) -> str:
    if run.get("footnote"):
        footnote_ids.append(run["footnote"])
        return (f'<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>'
                f'<w:footnoteReference w:id="{len(footnote_ids)}"/></w:r>')
    props = "".join(t for flag, t in (("bold", "<w:b/>"), ("italic", "<w:i/>"), ("underline", '<w:u w:val="single"/>'))
                    if run.get(flag))
    rpr = f"<w:rPr>{props}</w:rPr>" if props else ""
    return f'<w:r>{rpr}<w:t xml:space="preserve">{_xml_escape(run.get("text", ""))}</w:t></w:r>'


def _para_xml(runs: list[dict[str, Any]], footnotes: list[str], *, style: str | None = None, align: str = "left",
              prefix: str = "", indent: bool = False) -> str:
    ppr = ""
    if style:
        ppr += f'<w:pStyle w:val="{style}"/>'
    if indent:
        ppr += '<w:ind w:left="567" w:hanging="283"/>'
    if align != "left":
        ppr += f'<w:jc w:val="{_JC[align]}"/>'
    body = (f'<w:r><w:t xml:space="preserve">{_xml_escape(prefix)} </w:t></w:r>' if prefix else "") + "".join(
        _run_xml(r, footnotes) for r in runs)
    return f"<w:p>{f'<w:pPr>{ppr}</w:pPr>' if ppr else ''}{body}</w:p>"


def export_document_docx(doc: dict[str, Any]) -> bytes:
    """A Word document with headings, run formatting, lists, tables, footnotes, header/footer and page numbers."""
    footnotes: list[str] = []
    parts: list[str] = []
    rtl = (doc.get("page_setup") or {}).get("yon") == "rtl"
    for block in doc.get("blocks") or []:
        kind = block.get("type")
        if kind == "page_break":
            parts.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
        elif kind == "heading":
            parts.append(_para_xml(block.get("runs") or [], footnotes, style=f"Heading{block.get('level', 1)}",
                                   align=block.get("align", "left")))
        elif kind == "paragraph":
            parts.append(_para_xml(block.get("runs") or [], footnotes, align=block.get("align", "left")))
        elif kind == "list":
            for i, item in enumerate(block.get("items") or [], start=1):
                parts.append(_para_xml(item, footnotes, style="ListParagraph",
                                       prefix=f"{i}." if block.get("ordered") else "•", indent=True))
        elif kind == "table":
            rows_xml = []
            for ri, row in enumerate(block.get("rows") or []):
                cells = "".join(
                    "<w:tc><w:tcPr><w:tcW w:w=\"0\" w:type=\"auto\"/></w:tcPr>"
                    + _para_xml([{"text": c, "bold": bool(block.get("header")) and ri == 0}], footnotes)
                    + "</w:tc>" for c in row)
                rows_xml.append(f"<w:tr>{cells}</w:tr>")
            line = "single" if block.get("borders", True) else "nil"
            borders = "".join(f'<w:{s} w:val="{line}" w:sz="4" w:space="0" w:color="000000"/>'
                              for s in ("top", "left", "bottom", "right", "insideH", "insideV"))
            bidi = "<w:bidiVisual/>" if rtl else ""
            parts.append(f'<w:tbl><w:tblPr>{bidi}<w:tblW w:w="5000" w:type="pct"/><w:tblBorders>{borders}</w:tblBorders>'
                         f'</w:tblPr>{"".join(rows_xml)}</w:tbl><w:p/>')
    setup = doc.get("page_setup") or _clean_setup(None)
    size = PAPER_SIZES[setup["paper_size"]]
    w, h = _twips(size["width_mm"]), _twips(size["height_mm"])
    orient = ""
    if setup["orientation"] == "landscape":
        w, h = h, w
        orient = ' w:orient="landscape"'
    m = setup["margins_mm"]
    has_header = bool(doc.get("header"))
    has_footer = bool(doc.get("footer")) or bool(doc.get("page_numbers", True))
    refs = ('<w:headerReference w:type="default" r:id="rIdHeader"/>' if has_header else "") + (
        '<w:footerReference w:type="default" r:id="rIdFooter"/>' if has_footer else "")
    sect = (f'<w:sectPr>{refs}<w:pgSz w:w="{w}" w:h="{h}"{orient}/>'
            f'<w:pgMar w:top="{_twips(m["top"])}" w:right="{_twips(m["right"])}" w:bottom="{_twips(m["bottom"])}" '
            f'w:left="{_twips(m["left"])}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>')
    document_xml = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{_W}" xmlns:r="{_R}">'
                    f'<w:body>{"".join(parts)}{sect}</w:body></w:document>')
    styles_xml = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="{_W}">'
        '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>'
        + ("<w:rtl/>" if rtl else "") +
        '<w:sz w:val="22"/><w:lang w:val="tr-TR"/></w:rPr></w:rPrDefault></w:docDefaults>'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>'
        '<w:pPr>' + ("<w:bidi/>" if rtl else "") + '<w:spacing w:after="120"/></w:pPr></w:style>'
        + "".join(f'<w:style w:type="paragraph" w:styleId="Heading{i}"><w:name w:val="heading {i}"/>'
                  f'<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/>'
                  f'<w:outlineLvl w:val="{i - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="{s}"/></w:rPr></w:style>'
                  for i, s in ((1, 32), (2, 27), (3, 24)))
        + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>'
        '<w:basedOn w:val="Normal"/></w:style></w:styles>')
    page_field = ('<w:r><w:t xml:space="preserve">Sayfa </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                  '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/>'
                  '</w:r><w:r><w:t xml:space="preserve"> / </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                  '<w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>'
                  '<w:r><w:fldChar w:fldCharType="end"/></w:r>')
    header_xml = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="{_W}"><w:p><w:pPr>'
                  f'<w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">{_xml_escape(str(doc.get("header") or ""))}'
                  '</w:t></w:r></w:p></w:hdr>')
    footer_text = str(doc.get("footer") or "")
    footer_xml = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="{_W}"><w:p><w:pPr>'
                  '<w:jc w:val="center"/></w:pPr>'
                  + (f'<w:r><w:t xml:space="preserve">{_xml_escape(footer_text)}    </w:t></w:r>' if footer_text else "")
                  + (page_field if doc.get("page_numbers", True) else "") + "</w:p></w:ftr>")
    notes = "".join(f'<w:footnote w:id="{i}"><w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:rPr>'
                    f'<w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> '
                    f'{_xml_escape(t)}</w:t></w:r></w:p></w:footnote>' for i, t in enumerate(footnotes, start=1))
    footnotes_xml = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="{_W}">'
                     '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
                     '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r>'
                     f'</w:p></w:footnote>{notes}</w:footnotes>')
    rels = [("rIdStyles", "styles", "styles.xml"), ("rIdFootnotes", "footnotes", "footnotes.xml")]
    if has_header:
        rels.append(("rIdHeader", "header", "header1.xml"))
    if has_footer:
        rels.append(("rIdFooter", "footer", "footer1.xml"))
    doc_rels = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{_PKG}">'
                + "".join(f'<Relationship Id="{i}" Type="{_REL_BASE}{t}" Target="{target}"/>' for i, t, target in rels)
                + "</Relationships>")
    wml = "application/vnd.openxmlformats-officedocument.wordprocessingml"
    overrides = [("/word/document.xml", f"{wml}.document.main+xml"), ("/word/styles.xml", f"{wml}.styles+xml"),
                 ("/word/footnotes.xml", f"{wml}.footnotes+xml"), ("/docProps/core.xml",
                                                                  "application/vnd.openxmlformats-package.core-properties+xml")]
    if has_header:
        overrides.append(("/word/header1.xml", f"{wml}.header+xml"))
    if has_footer:
        overrides.append(("/word/footer1.xml", f"{wml}.footer+xml"))
    content_types = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                     '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                     '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                     '<Default Extension="xml" ContentType="application/xml"/>'
                     + "".join(f'<Override PartName="{p}" ContentType="{c}"/>' for p, c in overrides) + "</Types>")
    root_rels = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{_PKG}">'
                 f'<Relationship Id="rId1" Type="{_REL_BASE}officeDocument" Target="word/document.xml"/>'
                 '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/'
                 'core-properties" Target="docProps/core.xml"/></Relationships>')
    core = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties '
            'xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>'
            f'{_xml_escape(str((doc.get("cover") or {}).get("title", "")))}</dc:title>'
            f'<dc:creator>{_xml_escape(str((doc.get("cover") or {}).get("author", "")))}</dc:creator>'
            '</cp:coreProperties>')
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("docProps/core.xml", core)
        zf.writestr("word/document.xml", document_xml)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/footnotes.xml", footnotes_xml)
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        if has_header:
            zf.writestr("word/header1.xml", header_xml)
        if has_footer:
            zf.writestr("word/footer1.xml", footer_xml)
    return out.getvalue()


MAX_DOCX_BYTES = 20 * 1024 * 1024


def _q(tag: str) -> str:
    return f"{{{_W}}}{tag}"


def _flag(rpr: ET.Element | None, tag: str) -> bool:
    if rpr is None:
        return False
    el = rpr.find(_q(tag))
    if el is None:
        return False
    return el.get(_q("val"), "true") not in ("false", "0", "none")


def _runs_from_paragraph(p: ET.Element, notes: dict[str, str]) -> list[dict[str, Any]]:
    runs: list[dict[str, Any]] = []
    for r in p.iter(_q("r")):
        rpr = r.find(_q("rPr"))
        ref = r.find(_q("footnoteReference"))
        if ref is not None:
            text = notes.get(ref.get(_q("id"), ""), "")
            if text:
                runs.append({"text": "", "footnote": text})
            continue
        text = "".join((t.text or "") for t in r.iter(_q("t")))
        if r.find(_q("tab")) is not None:
            text += "\t"
        if not text:
            continue
        run: dict[str, Any] = {"text": text}
        for flag, tag in (("bold", "b"), ("italic", "i"), ("underline", "u")):
            if _flag(rpr, tag):
                run[flag] = True
        runs.append(run)
    return runs


def import_document_docx(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    docx_bytes: bytes,
    *,
    owner: str,
    title: str,
) -> tuple[Node, dict[str, Any]]:
    """Read a .docx with basic formatting: headings, bold/italic/underline, lists, tables, page breaks, footnotes."""
    if len(docx_bytes) > MAX_DOCX_BYTES:
        raise PaperValidationError("DOCX dosyası çok büyük.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(docx_bytes))
    except zipfile.BadZipFile as exc:
        raise PaperValidationError("Geçerli bir DOCX dosyası değil.") from exc
    with zf:
        if zf.getinfo("word/document.xml").file_size > 50 * 1024 * 1024:
            raise PaperValidationError("DOCX içeriği çok büyük.")
        body = ET.fromstring(zf.read("word/document.xml")).find(_q("body"))
        notes: dict[str, str] = {}
        if "word/footnotes.xml" in zf.namelist():
            for fn in ET.fromstring(zf.read("word/footnotes.xml")).findall(_q("footnote")):
                fid = fn.get(_q("id"), "")
                notes[fid] = "".join((t.text or "") for t in fn.iter(_q("t"))).strip()
    if body is None:
        raise PaperValidationError("DOCX içinde gövde bulunamadı.")
    blocks: list[dict[str, Any]] = []
    for el in body:
        if el.tag == _q("tbl"):
            rows = [["".join((t.text or "") for t in tc.iter(_q("t"))) for tc in tr.findall(_q("tc"))]
                    for tr in el.findall(_q("tr"))]
            if rows:
                blocks.append({"type": "table", "header": True, "rows": rows})
            continue
        if el.tag != _q("p"):
            continue
        if any(br.get(_q("type")) == "page" for br in el.iter(_q("br"))):
            blocks.append({"type": "page_break"})
        ppr = el.find(_q("pPr"))
        style = ""
        align = "left"
        is_list = False
        if ppr is not None:
            ps = ppr.find(_q("pStyle"))
            style = ps.get(_q("val"), "") if ps is not None else ""
            jc = ppr.find(_q("jc"))
            if jc is not None:
                align = {"center": "center", "right": "right", "both": "justify", "end": "right"}.get(
                    jc.get(_q("val"), ""), "left")
            is_list = ppr.find(_q("numPr")) is not None or style.lower().startswith("list")
        runs = _runs_from_paragraph(el, notes)
        m = re.match(r"(?i)heading\s*([1-9])$|başlık\s*([1-9])$", style)
        if m:
            level = min(int(m.group(1) or m.group(2)), 3)
            blocks.append({"type": "heading", "level": level, "runs": runs, "align": align})
        elif is_list and runs:
            first = runs[0]["text"]
            ordered = bool(re.match(r"^\s*\d+[.)]\s", first))
            first_clean = re.sub(r"^\s*(\d+[.)]|•)\s*", "", first)
            runs = ([{**runs[0], "text": first_clean}] if first_clean else []) + runs[1:]
            if blocks and blocks[-1]["type"] == "list":
                blocks[-1]["items"].append(runs)
            else:
                blocks.append({"type": "list", "ordered": ordered, "items": [runs]})
        elif not runs and blocks and blocks[-1]["type"] in ("table", "page_break"):
            continue  # spacer paragraph Word needs after a table / around a page break
        else:
            blocks.append({"type": "paragraph", "runs": runs, "align": align})
    with kernel._tx():  # noqa: SLF001
        kernel.require_new(parent_id, name)
        return create_document(kernel, parent_id, name, owner=owner, title=title, blocks=blocks or None)
