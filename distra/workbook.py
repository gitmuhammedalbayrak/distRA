"""Work sheets with formulas as paper documents (#50): `doc_kind = "workbook"`.

A workbook is a squared-paper document with named sheets. Each cell keeps what was
typed (`input`, formulas start with '='), an optional display `format` and `style`.
Values are computed by `distra.formula` when the document is read; they are never
stored, so a stored workbook cannot carry stale results.
"""

from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

from .formula import (
    FORMAT_TYPES,
    CellError,
    FormulaSyntaxError,
    Workbook,
    format_value,
    normalize_address,
    parse_formula,
    to_json_value,
    unparse,
)
from .kernel import DistraKernel, Node
from .paper import (
    PAPER_SCHEMA,
    PaperValidationError,
    _load_paper_doc,
    _now_iso,
    _save_paper_doc,
    _validate_paper_size,
    _xml_escape,
    one_change,
)

MAX_CELLS = 200_000
STYLE_KEYS = {"bold", "italic", "align"}
ALIGNMENTS = {"left", "center", "right"}


def _clean_format(fmt: Any) -> dict[str, Any] | None:
    if not fmt:
        return None
    if not isinstance(fmt, dict) or fmt.get("type", "general") not in FORMAT_TYPES:
        raise PaperValidationError(f"Hücre biçimi şunlardan biri olmalıdır: {', '.join(FORMAT_TYPES)}")
    out: dict[str, Any] = {"type": fmt.get("type", "general")}
    if "decimals" in fmt:
        d = int(fmt["decimals"])
        if not 0 <= d <= 10:
            raise PaperValidationError("Ondalık basamak 0-10 arasında olmalıdır.")
        out["decimals"] = d
    if out["type"] == "currency":
        out["currency"] = str(fmt.get("currency", "TRY")).upper()[:3]
    return out


def _clean_style(style: Any) -> dict[str, Any] | None:
    if not style:
        return None
    if not isinstance(style, dict) or set(style) - STYLE_KEYS:
        raise PaperValidationError(f"Hücre stili yalnızca {', '.join(sorted(STYLE_KEYS))} içerebilir.")
    out: dict[str, Any] = {}
    if style.get("bold"):
        out["bold"] = True
    if style.get("italic"):
        out["italic"] = True
    if style.get("align"):
        if style["align"] not in ALIGNMENTS:
            raise PaperValidationError("Hizalama left, center veya right olmalıdır.")
        out["align"] = style["align"]
    return out or None


def _engine(doc: dict[str, Any]) -> Workbook:
    sheets = [s["name"] for s in doc.get("sheets") or []] or ["Sayfa1"]
    wb = Workbook(sheets=list(sheets))
    cells: dict[tuple[str, str], Any] = {}
    for sheet in doc.get("sheets") or []:
        for addr, cell in (sheet.get("cells") or {}).items():
            cells[(sheet["name"], addr)] = cell.get("input")
    wb.load(cells)
    return wb


def compute_workbook(doc: dict[str, Any]) -> dict[str, Any]:
    """Return a copy of the document with `value` and `display` filled in for each cell."""
    wb = _engine(doc)
    out = dict(doc)
    out_sheets = []
    for sheet in doc.get("sheets") or []:
        cells_out = {}
        for addr, cell in (sheet.get("cells") or {}).items():
            value = wb.values.get((sheet["name"], addr))
            cells_out[addr] = {**cell, "value": to_json_value(value), "display": format_value(value, cell.get("format"))}
        out_sheets.append({**sheet, "cells": cells_out})
    out["sheets"] = out_sheets
    return out


def create_workbook(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    sheets: list[str] | None = None,
    paper_size: str = "A4",
) -> tuple[Node, dict[str, Any]]:
    """Create an empty squared-paper work sheet (one or more named sheets)."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Çalışma kâğıdı başlığı boş olamaz.")
    names = [s.strip() for s in (sheets or ["Sayfa1"]) if s and s.strip()]
    probe = Workbook(sheets=[])
    for n in names:
        probe.add_sheet(n)
    now = _now_iso()
    doc = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "workbook",
        "cover": {"title": clean_title, "author": owner, "paper_size": _validate_paper_size(paper_size),
                  "ruling": "grid", "created_at": now},
        "sheets": [{"name": n, "cells": {}} for n in names],
        "created_at": now,
        "updated_at": now,
    }
    node, saved = _save_paper_doc(kernel, parent_id, name, doc, owner=owner)
    return node, compute_workbook(saved)


def _load_workbook(kernel: DistraKernel, evrak_id: str) -> tuple[Node, dict[str, Any]]:
    node, doc = _load_paper_doc(kernel, evrak_id)
    if doc.get("doc_kind") != "workbook":
        raise PaperValidationError("Bu belge bir çalışma kâğıdı değil.")
    return node, doc


def read_workbook(kernel: DistraKernel, evrak_id: str) -> dict[str, Any]:
    _, doc = _load_workbook(kernel, evrak_id)
    return compute_workbook(doc)


def update_cells(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    sheet: str,
    cells: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Write cells: `{"B2": {"input": "=TOPLA(A1:A9)", "format": {...}, "style": {...}}}`; empty input clears."""
    # The others only wait until the cells are stored; working out a big sheet takes much longer.
    return compute_workbook(_store_cells(kernel, evrak_id, actor=actor, sheet=sheet, cells=cells))


@one_change
def _store_cells(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    sheet: str,
    cells: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_workbook(kernel, evrak_id)
    target = next((s for s in doc["sheets"] if s["name"] == sheet), None)
    if target is None:
        raise PaperValidationError(f"Bilinmeyen sayfa: {sheet}")
    store = target.setdefault("cells", {})
    for raw_addr, spec in cells.items():
        try:
            addr = normalize_address(raw_addr)
        except ValueError as exc:
            raise PaperValidationError(str(exc)) from exc
        spec = spec if isinstance(spec, dict) else {"input": spec}
        raw = spec.get("input", store.get(addr, {}).get("input"))
        if isinstance(raw, str) and raw.startswith("=") and len(raw) > 1:
            try:
                parse_formula(raw)
            except (FormulaSyntaxError, ValueError) as exc:
                raise PaperValidationError(f"{addr}: formül hatalı: {exc}") from exc
        if raw in (None, ""):
            store.pop(addr, None)
            continue
        cell: dict[str, Any] = {"input": raw}
        fmt = _clean_format(spec["format"]) if "format" in spec else store.get(addr, {}).get("format")
        style = _clean_style(spec["style"]) if "style" in spec else store.get(addr, {}).get("style")
        if fmt:
            cell["format"] = fmt
        if style:
            cell["style"] = style
        store[addr] = cell
    if sum(len(s.get("cells") or {}) for s in doc["sheets"]) > MAX_CELLS:
        raise PaperValidationError(f"Bir çalışma kâğıdında en çok {MAX_CELLS} dolu hücre olabilir.")
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    return saved


def add_sheet(kernel: DistraKernel, evrak_id: str, *, actor: str, name: str) -> dict[str, Any]:
    return compute_workbook(_store_sheet(kernel, evrak_id, actor=actor, name=name))


@one_change
def _store_sheet(kernel: DistraKernel, evrak_id: str, *, actor: str, name: str) -> dict[str, Any]:
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_workbook(kernel, evrak_id)
    probe = Workbook(sheets=[s["name"] for s in doc["sheets"]])
    try:
        probe.add_sheet(name)
    except ValueError as exc:
        raise PaperValidationError(str(exc)) from exc
    doc["sheets"].append({"name": name.strip(), "cells": {}})
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    return saved


# ----------------------------------------------------------------------------
# XLSX with formulas
# ----------------------------------------------------------------------------
_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG_RNS = "http://schemas.openxmlformats.org/package/2006/relationships"


def _cell_sort_key(addr: str) -> tuple[int, int]:
    m = re.match(r"([A-Z]+)(\d+)", addr)
    assert m
    col = 0
    for ch in m.group(1):
        col = col * 26 + ord(ch) - 64
    return int(m.group(2)), col


def export_workbook_xlsx(doc: dict[str, Any]) -> bytes:
    """Write every sheet; formulas are kept (`<f>`, English names) with their cached values."""
    computed = compute_workbook(doc)
    sheets = computed.get("sheets") or []
    sheet_xml: list[str] = []
    for sheet in sheets:
        rows: dict[int, list[str]] = {}
        for addr in sorted(sheet["cells"], key=_cell_sort_key):
            cell = sheet["cells"][addr]
            raw = cell.get("input")
            value = cell.get("value")
            row_no = _cell_sort_key(addr)[0]
            if isinstance(raw, str) and raw.startswith("=") and len(raw) > 1:
                formula = _xml_escape(unparse(parse_formula(raw), english=True))
                if isinstance(value, dict) and "error" in value:
                    xml = f'<c r="{addr}" t="e"><f>{formula}</f><v>{_xml_escape(_excel_error(value["error"]))}</v></c>'
                elif isinstance(value, bool):
                    xml = f'<c r="{addr}" t="b"><f>{formula}</f><v>{int(value)}</v></c>'
                elif isinstance(value, (int, float)):
                    xml = f'<c r="{addr}"><f>{formula}</f><v>{value!r}</v></c>'
                else:
                    xml = f'<c r="{addr}" t="str"><f>{formula}</f><v>{_xml_escape(str(value or ""))}</v></c>'
            elif isinstance(value, bool):
                xml = f'<c r="{addr}" t="b"><v>{int(value)}</v></c>'
            elif isinstance(value, (int, float)):
                xml = f'<c r="{addr}"><v>{value!r}</v></c>'
            else:
                xml = f'<c r="{addr}" t="inlineStr"><is><t>{_xml_escape(str(raw))}</t></is></c>'
            rows.setdefault(row_no, []).append(xml)
        body = "".join(f'<row r="{r}">{"".join(cells)}</row>' for r, cells in sorted(rows.items()))
        sheet_xml.append(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<worksheet xmlns="{_NS}"><sheetData>{body}</sheetData></worksheet>'
        )
    n = len(sheets)
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + "".join(
            f'<Override PartName="/xl/worksheets/sheet{i}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            for i in range(1, n + 1)
        )
        + "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Relationships xmlns="{_PKG_RNS}">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
        'officeDocument" Target="xl/workbook.xml"/></Relationships>'
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<workbook xmlns="{_NS}" xmlns:r="{_RNS}"><sheets>'
        + "".join(f'<sheet name="{_xml_escape(s["name"])}" sheetId="{i}" r:id="rId{i}"/>'
                  for i, s in enumerate(sheets, start=1))
        + '</sheets><calcPr fullCalcOnLoad="1"/></workbook>'
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Relationships xmlns="{_PKG_RNS}">'
        + "".join(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
            f'worksheet" Target="worksheets/sheet{i}.xml"/>'
            for i in range(1, n + 1)
        )
        + "</Relationships>"
    )
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        for i, xml in enumerate(sheet_xml, start=1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", xml)
    return out.getvalue()


def _excel_error(code: str) -> str:
    from .formula import EXCEL_ERROR_NAMES

    for err, name in EXCEL_ERROR_NAMES.items():
        if err.code == code:
            return name
    return "#VALUE!"


MAX_XLSX_BYTES = 20 * 1024 * 1024
MAX_XML_PART = 50 * 1024 * 1024


def _read_part(zf: zipfile.ZipFile, name: str) -> bytes:
    info = zf.getinfo(name)
    if info.file_size > MAX_XML_PART:
        raise PaperValidationError(f"XLSX parçası çok büyük: {name}")
    return zf.read(name)


def import_workbook_xlsx(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    xlsx_bytes: bytes,
    *,
    owner: str,
    title: str,
) -> tuple[Node, dict[str, Any]]:
    """Create a new workbook from an `.xlsx`; formulas (`<f>`) are kept, other cells keep their values."""
    if len(xlsx_bytes) > MAX_XLSX_BYTES:
        raise PaperValidationError("XLSX dosyası çok büyük.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(xlsx_bytes))
    except zipfile.BadZipFile as exc:
        raise PaperValidationError("Geçerli bir XLSX dosyası değil.") from exc
    ns = {"m": _NS, "r": _RNS, "p": _PKG_RNS}
    with zf:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(_read_part(zf, "xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{_NS}}}t")))
        wb_root = ET.fromstring(_read_part(zf, "xl/workbook.xml"))
        rels_root = ET.fromstring(_read_part(zf, "xl/_rels/workbook.xml.rels"))
        targets = {r.get("Id"): r.get("Target", "") for r in rels_root.findall("p:Relationship", ns)}
        sheets_out: list[dict[str, Any]] = []
        total = 0
        for sh in wb_root.findall("m:sheets/m:sheet", ns):
            sheet_name = sh.get("name") or f"Sayfa{len(sheets_out) + 1}"
            target = targets.get(sh.get(f"{{{_RNS}}}id"), "")
            path = target.lstrip("/") if target.startswith("/") else "xl/" + target
            cells: dict[str, dict[str, Any]] = {}
            root = ET.fromstring(_read_part(zf, path))
            for c in root.iter(f"{{{_NS}}}c"):
                addr = c.get("r")
                if not addr:
                    continue
                f = c.find("m:f", ns)
                v = c.find("m:v", ns)
                t = c.get("t")
                if f is not None and f.text:
                    try:
                        raw: Any = "=" + unparse(parse_formula(f.text), english=False)
                    except (FormulaSyntaxError, ValueError):
                        raw = "=" + f.text
                elif t == "s" and v is not None:
                    raw = shared[int(v.text or 0)]
                elif t == "inlineStr":
                    raw = "".join(x.text or "" for x in c.iter(f"{{{_NS}}}t"))
                elif t == "b" and v is not None:
                    raw = "DOĞRU" if v.text == "1" else "YANLIŞ"
                elif v is not None and v.text is not None:
                    raw = v.text if t in ("str", "e") else _num_text(v.text)
                else:
                    continue
                cells[normalize_address(addr)] = {"input": raw}
                total += 1
                if total > MAX_CELLS:
                    raise PaperValidationError(f"XLSX'te en çok {MAX_CELLS} dolu hücre olabilir.")
            sheets_out.append({"name": sheet_name, "cells": cells})
    if not sheets_out:
        raise PaperValidationError("XLSX içinde sayfa bulunamadı.")
    with kernel._tx():  # noqa: SLF001
        kernel.require_new(parent_id, name)
        node, _ = create_workbook(kernel, parent_id, name, owner=owner, title=title,
                                  sheets=[s["name"] for s in sheets_out])
        _, doc = _load_workbook(kernel, node.id)
        doc["sheets"] = sheets_out
        assert node.parent_id is not None
        node, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=owner)
    return node, compute_workbook(saved)


def _num_text(text: str) -> Any:
    try:
        num = float(text)
    except ValueError:
        return text
    return int(num) if num.is_integer() else num


__all__ = [
    "CellError", "add_sheet", "compute_workbook", "create_workbook", "export_workbook_xlsx",
    "import_workbook_xlsx", "read_workbook", "update_cells",
]
