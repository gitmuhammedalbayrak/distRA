"""Paper-native structured document engine for distRA.

Backed by `DistraKernel` Evrak nodes and flat `evrak_store/<id>.dat` JSON blobs
with schema `distra.paper.v1`, keeping full compatibility with plain-text Evrak.
"""

from __future__ import annotations

import json
import uuid
from datetime import date as dt_date, datetime, timezone
from typing import Any

from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError

PAPER_SCHEMA = "distra.paper.v1"

PAPER_SIZES: dict[str, dict[str, int]] = {
    "A4": {"width_mm": 210, "height_mm": 297},
    "A5": {"width_mm": 148, "height_mm": 210},
    "A6": {"width_mm": 105, "height_mm": 148},
}

BINDINGS = ("spiral", "bound")
PAGE_KINDS = ("lined", "blank", "table")

DEFAULT_TABLE_COLUMNS: list[dict[str, Any]] = [
    {"key": "tarih", "label": "Tarih", "type": "date"},
    {"key": "urun", "label": "Ürün", "type": "text"},
    {"key": "planlanan", "label": "Planlanan Adet", "type": "number", "sum": True},
    {"key": "gerceklesen", "label": "Gerçekleşen Adet", "type": "number", "sum": True},
]


class PaperError(KernelError):
    """Base error for structured paper documents."""


class PaperValidationError(PaperError):
    """Raised when a paper document field, page, or cell fails validation."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _today_iso() -> str:
    return dt_date.today().isoformat()


def is_paper_doc(content: str) -> bool:
    """Return True if raw evrak content is a `distra.paper.v1` JSON document."""
    stripped = content.lstrip()
    if not stripped.startswith("{"):
        return False
    try:
        obj = json.loads(stripped)
    except json.JSONDecodeError:
        return False
    return isinstance(obj, dict) and obj.get("schema") == PAPER_SCHEMA


def parse_paper_doc(content: str) -> dict[str, Any] | None:
    """Parse a paper document if valid, else return None (plain text evrak)."""
    if not is_paper_doc(content):
        return None
    doc = json.loads(content)
    return enrich_paper_doc(doc)


def compute_page_totals(page: dict[str, Any]) -> dict[str, float | int]:
    """Compute column totals for numeric columns on a table page."""
    if page.get("page_kind") != "table":
        return {}
    columns = page.get("columns") or []
    rows = page.get("rows") or []
    totals: dict[str, float | int] = {}
    for col in columns:
        if col.get("type") != "number" or col.get("sum") is False:
            continue
        key = col["key"]
        total = 0.0
        any_int_only = True
        for row in rows:
            val = (row.get("cells") or {}).get(key)
            if val in (None, ""):
                continue
            try:
                num = float(val)
            except (TypeError, ValueError):
                continue
            if not float(num).is_integer():
                any_int_only = False
            total += num
        totals[key] = int(total) if any_int_only and float(total).is_integer() else round(total, 4)
    return totals


def enrich_paper_doc(doc: dict[str, Any]) -> dict[str, Any]:
    """Return a copy/view of `doc` with computed table totals populated on pages."""
    out = json.loads(json.dumps(doc))
    for page in out.get("pages") or []:
        if page.get("page_kind") == "table":
            page["totals"] = compute_page_totals(page)
    return out


def _sync_node_metadata(doc: dict[str, Any]) -> dict[str, Any]:
    cover = doc.get("cover") or {}
    meta: dict[str, Any] = {
        "paper_v1": True,
        "doc_kind": doc.get("doc_kind", "table_notebook"),
        "title": cover.get("title") or doc.get("title") or "",
        "paper_size": cover.get("paper_size") or doc.get("paper_size") or "A4",
    }
    if "binding" in cover:
        meta["binding"] = cover["binding"]
    if "period" in cover:
        meta["period"] = cover["period"]
    return meta


def _save_paper_doc(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    doc: dict[str, Any],
    *,
    owner: str,
) -> tuple[Node, dict[str, Any]]:
    clean_doc = json.loads(json.dumps(doc))
    for page in clean_doc.get("pages") or []:
        page.pop("totals", None)
    clean_doc["updated_at"] = _now_iso()
    raw = json.dumps(clean_doc, ensure_ascii=False, indent=2)
    node = kernel.write_evrak(
        parent_id,
        name,
        raw,
        owner=owner,
        metadata=_sync_node_metadata(clean_doc),
    )
    return node, enrich_paper_doc(clean_doc)


def _load_paper_doc(kernel: DistraKernel, evrak_id: str) -> tuple[Node, dict[str, Any]]:
    node = kernel.get_node(evrak_id)
    content = kernel.read_evrak(evrak_id)
    parsed = parse_paper_doc(content)
    if parsed is None:
        raise PaperError(f"'{node.name}' yapısal bir kâğıt/defter evrakı değil.")
    return node, parsed


def read_paper_doc(kernel: DistraKernel, evrak_id: str) -> dict[str, Any]:
    """Read and enrich a structured paper document stored at `evrak_id`."""
    _, doc = _load_paper_doc(kernel, evrak_id)
    return doc


def _validate_binding(binding: str) -> str:
    if binding not in BINDINGS:
        raise PaperValidationError(
            f"Geçersiz cilt tipi '{binding}'. İzin verilenler: {', '.join(BINDINGS)}"
        )
    return binding


def _validate_paper_size(paper_size: str) -> str:
    size = paper_size.upper()
    if size not in PAPER_SIZES:
        raise PaperValidationError(
            f"Geçersiz kâğıt boyutu '{paper_size}'. İzin verilenler: {', '.join(PAPER_SIZES)}"
        )
    return size


def _normalize_columns(columns: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    cols = columns if columns else DEFAULT_TABLE_COLUMNS
    normalized: list[dict[str, Any]] = []
    seen: set[str] = set()
    for col in cols:
        key = str(col.get("key") or "").strip()
        label = str(col.get("label") or key).strip()
        ctype = str(col.get("type") or "text").strip()
        if not key or key in seen:
            raise PaperValidationError("Tablo sütun anahtarları boş veya yinelenmiş olamaz.")
        if ctype not in ("text", "number", "date"):
            raise PaperValidationError(f"Geçersiz sütun tipi: {ctype}")
        seen.add(key)
        entry: dict[str, Any] = {"key": key, "label": label, "type": ctype}
        if ctype == "number":
            entry["sum"] = bool(col.get("sum", True))
        if col.get("required"):
            entry["required"] = True
        normalized.append(entry)
    return normalized


def _validate_row_cells(
    columns: list[dict[str, Any]],
    cells: dict[str, Any],
    *,
    partial: bool = False,
) -> dict[str, Any]:
    col_map = {c["key"]: c for c in columns}
    cleaned: dict[str, Any] = {}
    for key, val in cells.items():
        if key not in col_map:
            raise PaperValidationError(f"Bilinmeyen tablo sütunu: '{key}'")
        col = col_map[key]
        if col["type"] == "number":
            if val is None or (isinstance(val, str) and not val.strip()):
                cleaned[key] = ""
            else:
                try:
                    num = float(val)
                except (TypeError, ValueError) as exc:
                    raise PaperValidationError(
                        f"'{col['label']}' alanı sayısal olmalıdır (verilen: {val!r})."
                    ) from exc
                cleaned[key] = int(num) if num.is_integer() else round(num, 4)
        else:
            cleaned[key] = "" if val is None else str(val)

    if not partial:
        for col in columns:
            if col.get("required") and not str(cleaned.get(col["key"], "")).strip():
                raise PaperValidationError(f"'{col['label']}' alanı zorunludur.")
    return cleaned


def create_table_notebook(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    period: str = "",
    columns: list[dict[str, Any]] | None = None,
    binding: str = "bound",
    paper_size: str = "A4",
    page_date: str | None = None,
    page_title: str = "",
) -> tuple[Node, dict[str, Any]]:
    """Create a cover-bound Table Notebook (Tablo Defteri) with an initial dated page."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Defter başlığı boş olamaz.")
    clean_binding = _validate_binding(binding)
    clean_size = _validate_paper_size(paper_size)
    norm_cols = _normalize_columns(columns)
    now = _now_iso()
    today = page_date or _today_iso()

    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "table_notebook",
        "cover": {
            "title": clean_title,
            "period": period.strip(),
            "author": owner,
            "binding": clean_binding,
            "paper_size": clean_size,
            "created_at": now,
        },
        "default_columns": norm_cols,
        "pages": [
            {
                "page_no": 1,
                "date": today,
                "title": page_title.strip() or "Sayfa 1",
                "page_kind": "table",
                "columns": norm_cols,
                "rows": [],
            }
        ],
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def add_page(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    date: str | None = None,
    title: str = "",
    page_kind: str = "table",
    columns: list[dict[str, Any]] | None = None,
    content: str = "",
) -> dict[str, Any]:
    """Append a new numbered, dated page to a Table Notebook, Notebook, or Book."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    kind = doc.get("doc_kind")
    if kind not in ("table_notebook", "notebook", "book"):
        raise PaperValidationError(f"'{kind}' evrak türüne sayfa eklenemez.")
    if page_kind not in PAGE_KINDS:
        raise PaperValidationError(
            f"Geçersiz sayfa düzeni '{page_kind}'. İzin verilenler: {', '.join(PAGE_KINDS)}"
        )

    pages = doc.setdefault("pages", [])
    next_no = len(pages) + 1
    new_page: dict[str, Any] = {
        "page_no": next_no,
        "date": date or _today_iso(),
        "title": title.strip() or f"Sayfa {next_no}",
        "page_kind": page_kind,
    }
    if page_kind == "table":
        cols = _normalize_columns(columns) if columns else (doc.get("default_columns") or DEFAULT_TABLE_COLUMNS)
        new_page["columns"] = json.loads(json.dumps(cols))
        new_page["rows"] = []
    else:
        new_page["content"] = content

    pages.append(new_page)
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved


def _find_page(doc: dict[str, Any], page_no: int) -> dict[str, Any]:
    for page in doc.get("pages") or []:
        if int(page.get("page_no", 0)) == int(page_no):
            return page
    raise PaperValidationError(f"Sayfa bulunamadı: {page_no}")


def upsert_table_row(
    kernel: DistraKernel,
    evrak_id: str,
    page_no: int,
    *,
    actor: str,
    cells: dict[str, Any],
    row_id: str | None = None,
) -> dict[str, Any]:
    """Insert or update a validated table row on page `page_no`."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    page = _find_page(doc, page_no)
    if page.get("page_kind") != "table":
        raise PaperValidationError(f"Sayfa {page_no} tablo düzeninde değil.")

    columns = page.get("columns") or []
    rows = page.setdefault("rows", [])

    if row_id is not None:
        existing = next((r for r in rows if r.get("id") == row_id), None)
        if existing is not None:
            merged = {**(existing.get("cells") or {}), **cells}
            existing["cells"] = _validate_row_cells(columns, merged, partial=False)
            existing["updated_at"] = _now_iso()
            existing["updated_by"] = actor
            assert node.parent_id is not None
            _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
            return saved

    validated = _validate_row_cells(columns, cells, partial=False)
    new_row = {
        "id": row_id or f"row-{uuid.uuid4().hex[:8]}",
        "cells": validated,
        "updated_at": _now_iso(),
        "updated_by": actor,
    }
    rows.append(new_row)
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved


def delete_table_row(
    kernel: DistraKernel,
    evrak_id: str,
    page_no: int,
    row_id: str,
    *,
    actor: str,
) -> dict[str, Any]:
    """Remove a row from a table page by `row_id`."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    page = _find_page(doc, page_no)
    if page.get("page_kind") != "table":
        raise PaperValidationError(f"Sayfa {page_no} tablo düzeninde değil.")
    rows = page.get("rows") or []
    new_rows = [r for r in rows if r.get("id") != row_id]
    if len(new_rows) == len(rows):
        raise PaperValidationError(f"Satır bulunamadı: {row_id}")
    page["rows"] = new_rows
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved


def add_suggestion(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    page_no: int,
    note: str,
    row_id: str | None = None,
    col_key: str | None = None,
    proposed_value: Any = None,
    kind: str = "cell_suggestion",
) -> dict[str, Any]:
    """Attach a non-destructive AI/reviewer margin note or cell suggestion to a paper doc.

    Source cells are NEVER altered until a human explicitly calls `resolve_suggestion(..., accept=True)`.
    """
    if kernel.strict_acl:
        if kernel.effective_role(actor, evrak_id) is None:
            raise PermissionDeniedError(
                f"'{actor}' bu evrak üzerinde öneri/kenar notu bırakma yetkisine sahip değil."
            )
    clean_note = note.strip()
    if not clean_note:
        raise PaperValidationError("Kenar notu / öneri metni boş olamaz.")
    if kind not in ("cell_suggestion", "margin_note"):
        raise PaperValidationError(f"Geçersiz öneri tipi: {kind}")

    node, doc = _load_paper_doc(kernel, evrak_id)
    page = _find_page(doc, page_no)
    if row_id is not None:
        if page.get("page_kind") != "table":
            raise PaperValidationError("Satır referansı yalnızca tablo sayfasında kullanılabilir.")
        row = next((r for r in (page.get("rows") or []) if r.get("id") == row_id), None)
        if row is None:
            raise PaperValidationError(f"Öneri bağlanacak satır bulunamadı: {row_id}")

    norm_proposed = proposed_value
    if col_key is not None:
        cols = page.get("columns") or []
        col = next((c for c in cols if c["key"] == col_key), None)
        if col is None:
            raise PaperValidationError(f"Öneri sütunu bulunamadı: {col_key}")
        if proposed_value is not None:
            norm_proposed = _validate_row_cells([col], {col_key: proposed_value}, partial=True)[col_key]

    suggestion = {
        "id": f"sug-{uuid.uuid4().hex[:8]}",
        "page_no": int(page_no),
        "row_id": row_id,
        "col_key": col_key,
        "kind": kind,
        "author": actor,
        "note": clean_note,
        "proposed_value": norm_proposed,
        "status": "pending",
        "created_at": _now_iso(),
        "resolved_by": None,
        "resolved_at": None,
    }
    doc.setdefault("suggestions", []).append(suggestion)

    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(  # noqa: SLF001
            conn,
            actor,
            "paper_suggest",
            node.id,
            f"sayfa={page_no} satir={row_id or '-'}",
        )
    return saved


def resolve_suggestion(
    kernel: DistraKernel,
    evrak_id: str,
    suggestion_id: str,
    *,
    actor: str,
    accept: bool,
) -> dict[str, Any]:
    """Accept or reject a pending suggestion; only `accept=True` modifies the source cell."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    suggestions = doc.get("suggestions") or []
    sug = next((s for s in suggestions if s.get("id") == suggestion_id), None)
    if sug is None:
        raise PaperValidationError(f"Öneri bulunamadı: {suggestion_id}")
    if sug.get("status") != "pending":
        raise PaperValidationError(f"Öneri zaten sonuçlandırılmış ({sug.get('status')}).")

    if accept and sug.get("kind") == "cell_suggestion" and sug.get("row_id") and sug.get("col_key"):
        page = _find_page(doc, int(sug["page_no"]))
        rows = page.get("rows") or []
        row = next((r for r in rows if r.get("id") == sug["row_id"]), None)
        if row is None:
            raise PaperValidationError(f"Hedef satır artık mevcut değil: {sug['row_id']}")
        columns = page.get("columns") or []
        merged = {**(row.get("cells") or {}), sug["col_key"]: sug.get("proposed_value")}
        row["cells"] = _validate_row_cells(columns, merged, partial=False)
        row["updated_at"] = _now_iso()
        row["updated_by"] = actor

    sug["status"] = "accepted" if accept else "rejected"
    sug["resolved_by"] = actor
    sug["resolved_at"] = _now_iso()

    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(  # noqa: SLF001
            conn,
            actor,
            "paper_suggestion_accept" if accept else "paper_suggestion_reject",
            node.id,
            f"suggestion={suggestion_id}",
        )
    return saved
