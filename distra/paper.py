"""Paper-native structured document engine for distRA.

Backed by `DistraKernel` Evrak nodes and flat `evrak_store/<id>.dat` JSON blobs
with schema `distra.paper.v1`, keeping full compatibility with plain-text Evrak.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Callable
from datetime import UTC, datetime
from datetime import date as dt_date
from functools import wraps
from typing import Any, Concatenate, ParamSpec, TypeVar

from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError
from .ontology import NodeType, Role, validate_containment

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


P = ParamSpec("P")
T = TypeVar("T")


class PaperError(KernelError):
    """Base error for structured paper documents."""


class PaperValidationError(PaperError):
    """Raised when a paper document field, page, or cell fails validation."""


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _today_iso() -> str:
    return dt_date.today().isoformat()


# Older `schema` values and the function that lifts a document one step forward (#41).
# Add an entry here whenever PAPER_SCHEMA changes; each upgrade must be pure and idempotent.
PAPER_SCHEMA_UPGRADES: dict[str, tuple[str, Any]] = {}
KNOWN_PAPER_SCHEMAS = frozenset({PAPER_SCHEMA, *PAPER_SCHEMA_UPGRADES})


def upgrade_paper_doc(doc: dict[str, Any]) -> dict[str, Any]:
    """Lift a stored paper document to the current schema (no-op when current)."""
    seen = set()
    while doc.get("schema") != PAPER_SCHEMA:
        schema = doc.get("schema")
        if schema in seen or schema not in PAPER_SCHEMA_UPGRADES:
            raise PaperValidationError(f"Bilinmeyen evrak şeması: {schema!r}")
        seen.add(schema)
        next_schema, fn = PAPER_SCHEMA_UPGRADES[schema]
        doc = fn(dict(doc))
        doc["schema"] = next_schema
    return doc


def is_paper_doc(content: str) -> bool:
    """Return True if raw evrak content is a `distra.paper.v1` JSON document."""
    stripped = content.lstrip()
    if not stripped.startswith("{"):
        return False
    try:
        obj = json.loads(stripped)
    except json.JSONDecodeError:
        return False
    return isinstance(obj, dict) and obj.get("schema") in KNOWN_PAPER_SCHEMAS


def parse_paper_doc(content: str) -> dict[str, Any] | None:
    """Parse a paper document if valid, else return None (plain text evrak)."""
    if not is_paper_doc(content):
        return None
    doc = upgrade_paper_doc(json.loads(content))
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


# Fields that record what happened to a document rather than what it says (#54).
FLOW_FIELDS = frozenset({"flow", "updated_at"})


def paper_content_digest(doc: dict[str, Any]) -> str:
    """SHA-256 over the document's content, ignoring flow/audit fields and derived totals."""
    body = {k: v for k, v in doc.items() if k not in FLOW_FIELDS}
    body = json.loads(json.dumps(body))
    for page in body.get("pages") or []:
        page.pop("totals", None)
    canonical = json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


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
    if cover.get("zarf_yuzu"):
        meta["zarf_yuzu"] = cover["zarf_yuzu"]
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
    existing = kernel.get_child_by_name(parent_id, name, NodeType.EVRAK)
    if existing is not None:
        previous = parse_paper_doc(kernel.read_evrak(existing.id))
        if previous and (previous.get("cover") or {}).get("certified"):
            strip = {"addenda", "suggestions"}
            before = paper_content_digest({k: v for k, v in previous.items() if k not in strip})
            after = paper_content_digest({k: v for k, v in clean_doc.items() if k not in strip})
            if before != after:
                raise PaperError(f"'{name}' tasdikli bir defter; yalnızca ek kayıt eklenebilir.")
        if previous and previous.get("doc_kind") == "muhasebe":
            # Bound accounting books (#51): registers only grow; corrections are reversing entries.
            for key in ("yevmiye", "envanter", "isletme_defteri"):
                old_rows = previous.get(key) or []
                if (clean_doc.get(key) or [])[: len(old_rows)] != old_rows:
                    raise PaperError(f"'{name}' ciltli muhasebe defteri; kayıt silinemez ya da değiştirilemez, "
                                     "düzeltme ters kayıtla yapılır.")
        if previous and (previous.get("flow") or {}).get("locked"):
            if paper_content_digest(previous) != paper_content_digest(clean_doc):
                raise PaperError(
                    f"'{name}' imzalandı; içeriği artık değiştirilemez. Değişiklik için yeni bir belge düzenleyin."
                )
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


def one_change(change: Callable[Concatenate[DistraKernel, P], T]) -> Callable[Concatenate[DistraKernel, P], T]:
    """For what reads a document, changes it and stores it: who does so at the same moment waits and then reads the new text.

    Storing comes last, because the text does not come back when something goes wrong after it.
    """
    @wraps(change)
    def alone(kernel: DistraKernel, *args: P.args, **kwargs: P.kwargs) -> T:
        with kernel._tx():  # noqa: SLF001
            return change(kernel, *args, **kwargs)
    return alone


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


@one_change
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
    clean_page_title = title.strip() or (f"Bölüm {next_no}" if kind == "book" else f"Sayfa {next_no}")
    if kind == "book":
        if page_kind == "table":
            raise PaperValidationError("Kitap sayfaları tablo düzeninde olamaz.")
        new_page: dict[str, Any] = {
            "page_no": next_no,
            "chapter": clean_page_title,
            "title": clean_page_title,
            "page_kind": "blank",
            "body": content,
            "content": content,
        }
    else:
        new_page = {
            "page_no": next_no,
            "date": date or _today_iso(),
            "title": clean_page_title,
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


@one_change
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


@one_change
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


@one_change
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
    if kind not in ("cell_suggestion", "margin_note", "text_suggestion"):
        raise PaperValidationError(f"Geçersiz öneri tipi: {kind}")

    node, doc = _load_paper_doc(kernel, evrak_id)
    if doc.get("doc_kind") == "document":
        # Written documents (#53): `page_no` names the block (1-based); a text suggestion proposes new
        # rich text for that block in light markup (**kalın**, *italik*, __altı çizili__).
        blocks = doc.get("blocks") or []
        if not 1 <= int(page_no) <= len(blocks):
            raise PaperValidationError(f"Blok {page_no} bulunamadı.")
        if kind == "cell_suggestion":
            kind = "text_suggestion" if proposed_value is not None else "margin_note"
        if kind == "text_suggestion" and blocks[int(page_no) - 1].get("type") not in ("heading", "paragraph"):
            raise PaperValidationError("Metin önerisi yalnızca başlık ve paragraf bloklarına yapılabilir.")
        row_id = col_key = None
        page: dict[str, Any] = {}
    else:
        if kind == "text_suggestion":
            raise PaperValidationError("Metin önerisi yalnızca yazı belgelerinde kullanılır.")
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


@one_change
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

    if accept and sug.get("kind") == "text_suggestion" and doc.get("doc_kind") == "document":
        from .documents import runs_from_markup

        blocks = doc.get("blocks") or []
        idx = int(sug["page_no"]) - 1
        if not 0 <= idx < len(blocks):
            raise PaperValidationError("Önerinin bağlı olduğu blok artık mevcut değil.")
        blocks[idx]["runs"] = runs_from_markup(str(sug.get("proposed_value") or ""))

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


def _build_page_entry(
    page_no: int,
    *,
    page_kind: str,
    title: str = "",
    date: str | None = None,
    content: str = "",
    columns: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    if page_kind not in PAGE_KINDS:
        raise PaperValidationError(
            f"Geçersiz sayfa düzeni '{page_kind}'. İzin verilenler: {', '.join(PAGE_KINDS)}"
        )
    entry: dict[str, Any] = {
        "page_no": page_no,
        "date": date or _today_iso(),
        "title": title.strip() or f"Sayfa {page_no}",
        "page_kind": page_kind,
    }
    if page_kind == "table":
        cols = _normalize_columns(columns)
        entry["columns"] = json.loads(json.dumps(cols))
        entry["rows"] = []
    else:
        entry["content"] = content
    return entry


def create_notebook(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    binding: str = "spiral",
    paper_size: str = "A4",
    default_page_kind: str = "lined",
    initial_pages: list[dict[str, Any]] | None = None,
    columns: list[dict[str, Any]] | None = None,
) -> tuple[Node, dict[str, Any]]:
    """Create a multi-page Notebook with independent binding, paper size, and mixed page kinds."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Defter başlığı boş olamaz.")
    clean_binding = _validate_binding(binding)
    clean_size = _validate_paper_size(paper_size)
    if default_page_kind not in PAGE_KINDS:
        raise PaperValidationError(
            f"Geçersiz varsayılan sayfa düzeni '{default_page_kind}'. İzin verilenler: {', '.join(PAGE_KINDS)}"
        )
    default_cols = _normalize_columns(columns)
    now = _now_iso()

    pages: list[dict[str, Any]] = []
    if initial_pages:
        for idx, spec in enumerate(initial_pages, start=1):
            pk = spec.get("page_kind", default_page_kind)
            pages.append(
                _build_page_entry(
                    idx,
                    page_kind=pk,
                    title=str(spec.get("title") or f"Sayfa {idx}"),
                    date=spec.get("date"),
                    content=str(spec.get("content") or ""),
                    columns=spec.get("columns") or default_cols,
                )
            )
    else:
        pages.append(
            _build_page_entry(
                1,
                page_kind=default_page_kind,
                title="Sayfa 1",
                columns=default_cols,
            )
        )

    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "notebook",
        "cover": {
            "title": clean_title,
            "author": owner,
            "binding": clean_binding,
            "paper_size": clean_size,
            "default_page_kind": default_page_kind,
            "created_at": now,
        },
        "default_columns": default_cols,
        "pages": pages,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def create_sheet(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    paper_size: str = "A4",
    page_kind: str = "lined",
    content: str = "",
    columns: list[dict[str, Any]] | None = None,
) -> tuple[Node, dict[str, Any]]:
    """Create a single leaf sheet of paper (`A4`/`A5`/`A6`, `lined`/`blank`/`table`)."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Yaprak kâğıt başlığı boş olamaz.")
    clean_size = _validate_paper_size(paper_size)
    now = _now_iso()
    page = _build_page_entry(
        1,
        page_kind=page_kind,
        title=clean_title,
        content=content,
        columns=columns,
    )
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "sheet",
        "cover": {
            "title": clean_title,
            "author": owner,
            "paper_size": clean_size,
            "page_kind": page_kind,
            "created_at": now,
        },
        "pages": [page],
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def create_book(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    author: str = "",
    subject: str = "",
    paper_size: str = "A5",
    cover_color: str = "#1e3a5f",
    pages: list[dict[str, Any]] | None = None,
    published: bool = False,
) -> tuple[Node, dict[str, Any]]:
    """Create a distinct Book (`kitap`) object with cover metadata and ordered pages/chapters."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Kitap başlığı boş olamaz.")
    clean_size = _validate_paper_size(paper_size)
    now = _now_iso()

    book_pages: list[dict[str, Any]] = []
    if pages:
        for idx, spec in enumerate(pages, start=1):
            chapter = str(spec.get("chapter") or spec.get("title") or f"Bölüm {idx}")
            body = str(spec.get("body") if spec.get("body") is not None else spec.get("content") or "")
            book_pages.append(
                {
                    "page_no": idx,
                    "chapter": chapter,
                    "title": chapter,
                    "page_kind": "blank",
                    "body": body,
                    "content": body,
                }
            )
    else:
        book_pages.append(
            {
                "page_no": 1,
                "chapter": "Giriş",
                "title": "Giriş",
                "page_kind": "blank",
                "body": "",
                "content": "",
            }
        )

    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "book",
        "cover": {
            "title": clean_title,
            "author": author.strip() or owner,
            "subject": subject.strip(),
            "paper_size": clean_size,
            "cover_color": cover_color,
            "published": bool(published),
            "created_at": now,
        },
        "pages": book_pages,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


@one_change
def update_page_content(
    kernel: DistraKernel,
    evrak_id: str,
    page_no: int,
    *,
    actor: str,
    title: str | None = None,
    content: str | None = None,
    page_kind: str | None = None,
    columns: list[dict[str, Any]] | None = None,
    chapter: str | None = None,
) -> dict[str, Any]:
    """Update a page's text content, chapter title, or page_kind on a notebook, sheet, or book."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    page = _find_page(doc, page_no)

    if page_kind is not None:
        if page_kind not in PAGE_KINDS:
            raise PaperValidationError(
                f"Geçersiz sayfa düzeni '{page_kind}'. İzin verilenler: {', '.join(PAGE_KINDS)}"
            )
        if doc.get("doc_kind") == "book" and page_kind == "table":
            raise PaperValidationError("Kitap sayfaları metin/bölüm düzeninde olmalıdır.")
        page["page_kind"] = page_kind
        if page_kind == "table":
            page.setdefault("columns", json.loads(json.dumps(columns or doc.get("default_columns") or DEFAULT_TABLE_COLUMNS)))
            page.setdefault("rows", [])

    if title is not None:
        page["title"] = title.strip()
    if chapter is not None:
        page["chapter"] = chapter.strip()
        if title is None:
            page["title"] = chapter.strip()
    if content is not None:
        page["content"] = content
        if doc.get("doc_kind") == "book":
            page["body"] = content

    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved


POSTCARD_DESIGNS = {
    "manzara": {"label": "Doğa & Dağlar", "palette": ["#0ea5e9", "#22c55e"]},
    "teknokoy": {"label": "Teknoloji Köyü", "palette": ["#1e3a8a", "#5eead4"]},
    "saray": {"label": "distRA Sarayı", "palette": ["#92400e", "#fbbf24"]},
    "deniz": {"label": "Mavi Kıyı", "palette": ["#0284c7", "#fde047"]},
}


def create_letter(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    date: str | None = None,
    salutation: str = "",
    body: str = "",
    signature: str = "",
    paper_size: str = "A4",
    title: str = "",
) -> tuple[Node, dict[str, Any]]:
    """Create a structured Letter (`mektup`) with date, salutation, body, and signature."""
    clean_size = _validate_paper_size(paper_size)
    now = _now_iso()
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "letter",
        "cover": {
            "title": title.strip() or salutation.strip() or name,
            "author": owner,
            "paper_size": clean_size,
            "created_at": now,
        },
        "date": date or _today_iso(),
        "salutation": salutation,
        "body": body,
        "signature": signature or owner,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def create_envelope(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    sender: str,
    recipient: str,
    subject: str = "",
) -> tuple[Node, dict[str, Any]]:
    """Create an Envelope (`zarf`) capable of enclosing and sealing a Letter."""
    clean_sender = sender.strip() or owner
    clean_recipient = recipient.strip()
    if not clean_recipient:
        raise PaperValidationError("Zarf için alıcı (recipient) belirtilmelidir.")
    now = _now_iso()
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "envelope",
        "cover": {
            "title": subject.strip() or f"{clean_sender} → {clean_recipient}",
            "author": clean_sender,
            "paper_size": "A5",
            "created_at": now,
        },
        "sender": clean_sender,
        "recipient": clean_recipient,
        "subject": subject.strip(),
        "sealed": False,
        "enclosed_doc": None,
        "enclosed_from_id": None,
        "opened_by": None,
        "opened_at": None,
        "delivered": False,
        "delivered_at": None,
        "delivered_from_id": None,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


@one_change
def enclose_in_envelope(
    kernel: DistraKernel,
    envelope_id: str,
    letter_id: str,
    *,
    actor: str,
) -> dict[str, Any]:
    """Place a snapshot of a Letter (or correspondence sheet) inside an unsealed Envelope."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, envelope_id)
    env_node, env_doc = _load_paper_doc(kernel, envelope_id)
    if env_doc.get("doc_kind") != "envelope":
        raise PaperValidationError("Hedef evrak bir zarf değil.")
    if env_doc.get("sealed"):
        raise PaperValidationError("Kapatılmış zarfın içine yeni evrak konulamaz.")

    _, letter_doc = _load_paper_doc(kernel, letter_id)
    if letter_doc.get("doc_kind") == "envelope":
        raise PaperValidationError("Zarf içine zarf konulamaz.")

    env_doc["enclosed_doc"] = json.loads(json.dumps(letter_doc))
    env_doc["enclosed_from_id"] = letter_id
    assert env_node.parent_id is not None
    _, saved = _save_paper_doc(kernel, env_node.parent_id, env_node.name, env_doc, owner=actor)
    return saved


@one_change
def seal_envelope(
    kernel: DistraKernel,
    envelope_id: str,
    *,
    actor: str,
) -> dict[str, Any]:
    """Seal an Envelope after enclosing a document."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, envelope_id)
    env_node, env_doc = _load_paper_doc(kernel, envelope_id)
    if env_doc.get("doc_kind") != "envelope":
        raise PaperValidationError("Yalnızca zarf kapatılabilir.")
    if not env_doc.get("enclosed_doc"):
        raise PaperValidationError("Boş zarf kapatılamaz; önce içine mektup koyun.")
    env_doc["sealed"] = True
    env_doc["sealed_by"] = actor
    env_doc["sealed_at"] = _now_iso()
    assert env_node.parent_id is not None
    _, saved = _save_paper_doc(kernel, env_node.parent_id, env_node.name, env_doc, owner=actor)
    return saved


def _can_access_sealed_envelope(env_node: Node, env_doc: dict[str, Any], actor: str) -> bool:
    if not env_doc.get("sealed"):
        return True
    if env_doc.get("delivered"):
        return actor == env_doc.get("recipient")
    return actor in {env_doc.get("recipient"), env_doc.get("sender"), env_node.owner}


@one_change
def open_envelope(
    kernel: DistraKernel,
    envelope_id: str,
    *,
    actor: str,
) -> dict[str, Any]:
    """Open an Envelope; sealed envelopes may ONLY be opened by the authorized recipient."""
    env_node, env_doc = _load_paper_doc(kernel, envelope_id)
    if env_doc.get("doc_kind") != "envelope":
        raise PaperValidationError("Yalnızca zarf açılabilir.")
    if kernel.strict_acl and actor != env_doc.get("recipient"):
        kernel.require_write_access(actor, envelope_id)
    if env_doc.get("sealed") and not _can_access_sealed_envelope(env_node, env_doc, actor):
        raise PermissionDeniedError(
            f"Bu kapalı zarfı yalnızca yetkili alıcı ('{env_doc.get('recipient')}') açabilir."
        )
    env_doc["sealed"] = False
    env_doc["opened_by"] = actor
    env_doc["opened_at"] = _now_iso()
    assert env_node.parent_id is not None
    _, saved = _save_paper_doc(kernel, env_node.parent_id, env_node.name, env_doc, owner=env_node.owner)
    return saved


def read_envelope_for_actor(
    kernel: DistraKernel,
    envelope_id: str,
    *,
    actor: str,
) -> dict[str, Any]:
    """Read an Envelope safely: hides `enclosed_doc` with `locked=True` when sealed for non-recipients."""
    env_node, env_doc = _load_paper_doc(kernel, envelope_id)
    if env_doc.get("doc_kind") != "envelope":
        raise PaperValidationError("Evrak bir zarf değil.")
    if env_doc.get("sealed") and not _can_access_sealed_envelope(env_node, env_doc, actor):
        redacted = json.loads(json.dumps(env_doc))
        redacted["enclosed_doc"] = None
        redacted["locked"] = True
        return redacted
    out = json.loads(json.dumps(env_doc))
    out["locked"] = False
    return out


def read_paper_for_actor(kernel: DistraKernel, evrak_id: str, *, actor: str) -> dict[str, Any] | None:
    """Parse any paper document on `evrak_id` while applying envelope seal redaction for `actor`."""
    raw = kernel.read_evrak(evrak_id)
    parsed = parse_paper_doc(raw)
    if parsed is None:
        return None
    if parsed.get("doc_kind") == "envelope":
        return read_envelope_for_actor(kernel, evrak_id, actor=actor)
    return parsed


def read_unsealed(kernel: DistraKernel, evrak_id: str, *, actor: str) -> str:
    """A document as it is stored. Only its recipient gets what is in a sealed envelope."""
    paper = read_paper_for_actor(kernel, evrak_id, actor=actor)
    if paper and paper.get("locked"):
        raise PermissionDeniedError("Bu zarf mühürlü. İçindekini yalnızca alıcısı açıp okuyabilir.")
    return kernel.read_evrak(evrak_id)


def create_postcard(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    front_design: str = "manzara",
    front_caption: str = "",
    message: str = "",
    recipient: str = "",
    address: str = "",
    sender: str = "",
) -> tuple[Node, dict[str, Any]]:
    """Create a two-sided Postcard (`kartpostal`) usable with or without an envelope."""
    design_key = front_design if front_design in POSTCARD_DESIGNS else "manzara"
    design_meta = POSTCARD_DESIGNS[design_key]
    now = _now_iso()
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "postcard",
        "cover": {
            "title": front_caption.strip() or f"Kartpostal ({design_meta['label']})",
            "author": sender.strip() or owner,
            "paper_size": "A6",
            "created_at": now,
        },
        "front": {
            "design": design_key,
            "label": design_meta["label"],
            "palette": design_meta["palette"],
            "caption": front_caption.strip() or design_meta["label"],
        },
        "back": {
            "message": message,
            "recipient": recipient.strip(),
            "address": address.strip(),
            "sender": sender.strip() or owner,
            "date": _today_iso(),
        },
        "delivered": False,
        "delivered_at": None,
        "delivered_from_id": None,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


@one_change
def update_paper_fields(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str,
    fields: dict[str, Any],
) -> dict[str, Any]:
    """Change what is written on a letter, envelope (if unsealed), postcard, petition, minutes, checklist or loose leaf."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    kind = doc.get("doc_kind")

    if kind == "letter":
        for k in ("date", "salutation", "body", "signature"):
            if k in fields and fields[k] is not None:
                doc[k] = str(fields[k])
        if "paper_size" in fields and fields["paper_size"]:
            doc.setdefault("cover", {})["paper_size"] = _validate_paper_size(str(fields["paper_size"]))
        if "title" in fields and fields["title"]:
            doc.setdefault("cover", {})["title"] = str(fields["title"]).strip()
    elif kind == "envelope":
        if doc.get("sealed"):
            raise PaperValidationError("Kapatılmış zarfın alanları değiştirilemez.")
        for k in ("sender", "recipient", "subject"):
            if k in fields and fields[k] is not None:
                doc[k] = str(fields[k]).strip()
        if not doc.get("recipient"):
            raise PaperValidationError("Zarf için alıcı boş bırakılamaz.")
    elif kind == "postcard":
        if doc.get("delivered"):
            raise PaperValidationError("Teslim edilmiş kartpostal nüshası düzenlenemez.")
        front = doc.setdefault("front", {})
        back = doc.setdefault("back", {})
        if "front_design" in fields and fields["front_design"] in POSTCARD_DESIGNS:
            dk = fields["front_design"]
            front["design"] = dk
            front["label"] = POSTCARD_DESIGNS[dk]["label"]
            front["palette"] = POSTCARD_DESIGNS[dk]["palette"]
        if "front_caption" in fields and fields["front_caption"] is not None:
            front["caption"] = str(fields["front_caption"])
        for k in ("message", "recipient", "address", "sender", "date"):
            if k in fields and fields[k] is not None:
                back[k] = str(fields[k])
    elif kind == "petition":
        for k in ("recipient", "date", "subject", "request_body", "signer"):
            if k in fields and fields[k] is not None:
                doc[k] = str(fields[k])
        if fields.get("subject"):
            doc.setdefault("cover", {})["title"] = str(fields["subject"]).strip()
        if fields.get("sign"):
            doc["signed_at"] = _now_iso()
            doc["signed_by"] = fields.get("signer") or actor
    elif kind == "minutes":
        for k in ("title", "date", "location", "agenda"):
            if k in fields and fields[k] is not None:
                doc[k] = str(fields[k])
        if "title" in fields and fields["title"]:
            doc.setdefault("cover", {})["title"] = str(fields["title"]).strip()
        if "participants" in fields and isinstance(fields["participants"], list):
            doc["participants"] = [str(p).strip() for p in fields["participants"] if str(p).strip()]
        if "decisions" in fields and isinstance(fields["decisions"], list):
            doc["decisions"] = [
                {
                    "id": str(d.get("id") or f"dec-{uuid.uuid4().hex[:6]}"),
                    "topic": str(d.get("topic") or ""),
                    "decision": str(d.get("decision") or ""),
                    "owner": str(d.get("owner") or ""),
                }
                for d in fields["decisions"]
            ]
        if fields.get("sign_actor"):
            signer_name = str(fields["sign_actor"]).strip()
            sigs = doc.setdefault("signatures", [])
            if signer_name and not any(s.get("actor") == signer_name for s in sigs):
                sigs.append({"actor": signer_name, "signed_at": _now_iso()})
    elif kind == "checklist":
        for k in ("title", "date", "inspector"):
            if k in fields and fields[k] is not None:
                doc[k] = str(fields[k])
        if "title" in fields and fields["title"]:
            doc.setdefault("cover", {})["title"] = str(fields["title"]).strip()
        if "items" in fields and isinstance(fields["items"], list):
            doc["items"] = _normalize_checklist_items(fields["items"])
    elif kind == "leaf":
        if fields.get("title"):
            doc.setdefault("cover", {})["title"] = str(fields["title"]).strip()
        if "columns" in doc and isinstance(fields.get("rows"), list):
            doc["rows"] = [
                {"id": f"row-{uuid.uuid4().hex[:8]}", "cells": _validate_row_cells(doc["columns"], dict(cells))}
                for cells in fields["rows"]
            ]
        elif "columns" not in doc and fields.get("content") is not None:
            doc["content"] = str(fields["content"])
    else:
        raise PaperValidationError(f"'{kind}' için alan güncelleme desteklenmiyor.")

    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved


@one_change
def deliver_correspondence(
    kernel: DistraKernel,
    source_evrak_id: str,
    target_parent_id: str,
    *,
    actor: str,
    recipient: str | None = None,
    target_name: str | None = None,
) -> tuple[Node, dict[str, Any]]:
    """Deliver a copy of an Envelope or Postcard to a target Masa or Dosya.

    The delivered copy is fully independent from the sender's draft.
    """
    if kernel.strict_acl:  # whoever delivers may name another recipient, who can then open the envelope
        kernel.require_write_access(actor, source_evrak_id)
    src_node, src_doc = _load_paper_doc(kernel, source_evrak_id)
    kind = src_doc.get("doc_kind")
    if kind not in ("envelope", "postcard"):
        raise PaperValidationError(
            "Yalnızca Zarf veya Kartpostal teslim edilebilir (mektubu önce zarfa koyun)."
        )
    target_parent = kernel.get_node(target_parent_id)
    validate_containment(NodeType.EVRAK, target_parent.node_type)

    delivered_doc = json.loads(json.dumps(src_doc))
    delivered_doc["delivered"] = True
    delivered_doc["delivered_at"] = _now_iso()
    delivered_doc["delivered_from_id"] = src_node.id
    delivered_doc["delivered_by"] = actor
    if recipient:
        if kind == "envelope":
            delivered_doc["recipient"] = recipient.strip()
        elif kind == "postcard":
            delivered_doc.setdefault("back", {})["recipient"] = recipient.strip()

    desired_name = (target_name or src_node.name).strip()
    if kernel.get_child_by_name(target_parent_id, desired_name, NodeType.EVRAK) is not None:
        if "." in desired_name:
            stem, ext = desired_name.rsplit(".", 1)
            desired_name = f"{stem}-{uuid.uuid4().hex[:6]}.{ext}"
        else:
            desired_name = f"{desired_name}-{uuid.uuid4().hex[:6]}"

    recipient_name = (
        delivered_doc.get("recipient")
        if kind == "envelope"
        else (delivered_doc.get("back") or {}).get("recipient")
    ) or target_parent.owner

    delivered_node, saved_doc = _save_paper_doc(
        kernel,
        target_parent_id,
        desired_name,
        delivered_doc,
        owner=target_parent.owner,
    )
    if recipient_name and recipient_name != target_parent.owner:
        kernel.grant_access(
            delivered_node.id,
            recipient_name,
            Role.SAHIP,
            by_actor=target_parent.owner,
        )
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(  # noqa: SLF001
            conn,
            actor,
            "paper_deliver",
            delivered_node.id,
            f"kind={kind} to={recipient_name}",
        )
    # Incoming/outgoing registers (#54).
    from .evrak_flow import record_delivery

    raw_enclosed = src_doc.get("enclosed_doc")
    enclosed: dict[str, Any] = raw_enclosed if isinstance(raw_enclosed, dict) else {}
    number = ((enclosed.get("flow") or {}).get("number")) or ((src_doc.get("flow") or {}).get("number"))
    subject = str(enclosed.get("subject") or (enclosed.get("cover") or {}).get("title") or src_node.name)
    record_delivery(
        kernel,
        src_node.id,
        delivered_node.id,
        actor=actor,
        recipient=str(recipient_name or ""),
        subject=subject,
        number=number,
    )
    return delivered_node, saved_doc


CHECKLIST_RESULTS = ("pass", "fail", "na", "pending")


def _normalize_checklist_items(items: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    for raw in items or []:
        res = str(raw.get("result") or "pending").strip().lower()
        if res not in CHECKLIST_RESULTS:
            raise PaperValidationError(
                f"Geçersiz kontrol sonucu '{res}'. İzin verilenler: {', '.join(CHECKLIST_RESULTS)}"
            )
        checked_at = raw.get("checked_at")
        if res != "pending" and not checked_at:
            checked_at = _now_iso()
        normalized.append(
            {
                "id": str(raw.get("id") or f"chk-{uuid.uuid4().hex[:6]}"),
                "item": str(raw.get("item") or "").strip(),
                "result": res,
                "note": str(raw.get("note") or ""),
                "checked_at": checked_at,
            }
        )
    return normalized


def create_petition(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    recipient: str,
    subject: str = "",
    request_body: str = "",
    date: str | None = None,
    signer: str = "",
    title: str = "",
    signed: bool = False,
) -> tuple[Node, dict[str, Any]]:
    """Create a structured Petition (`dilekce`) with recipient, request, and signature."""
    clean_recipient = recipient.strip()
    if not clean_recipient:
        raise PaperValidationError("Dilekçe muhatabı boş olamaz.")
    now = _now_iso()
    clean_signer = signer.strip() or owner
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "petition",
        "cover": {
            "title": title.strip() or subject.strip() or name,
            "author": owner,
            "paper_size": "A4",
            "created_at": now,
        },
        "recipient": clean_recipient,
        "date": date or _today_iso(),
        "subject": subject.strip(),
        "request_body": request_body,
        "signer": clean_signer,
        "signed_at": now if signed else None,
        "signed_by": clean_signer if signed else None,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def create_minutes(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    date: str | None = None,
    location: str = "",
    participants: list[str] | None = None,
    agenda: str = "",
    decisions: list[dict[str, Any]] | None = None,
    signatures: list[dict[str, Any]] | None = None,
) -> tuple[Node, dict[str, Any]]:
    """Create structured Meeting Minutes (`tutanak`) with participants, decisions, and signatures."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Tutanak başlığı boş olamaz.")
    now = _now_iso()
    norm_decisions = [
        {
            "id": str(d.get("id") or f"dec-{uuid.uuid4().hex[:6]}"),
            "topic": str(d.get("topic") or ""),
            "decision": str(d.get("decision") or ""),
            "owner": str(d.get("owner") or ""),
        }
        for d in (decisions or [])
    ]
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "minutes",
        "cover": {
            "title": clean_title,
            "author": owner,
            "paper_size": "A4",
            "created_at": now,
        },
        "title": clean_title,
        "date": date or _today_iso(),
        "location": location.strip(),
        "participants": [str(p).strip() for p in (participants or [owner]) if str(p).strip()],
        "agenda": agenda,
        "decisions": norm_decisions,
        "signatures": list(signatures or []),
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def create_checklist(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    title: str,
    date: str | None = None,
    inspector: str = "",
    items: list[dict[str, Any]] | None = None,
) -> tuple[Node, dict[str, Any]]:
    """Create a structured Inspection Checklist (`kontrol_foyu`) with check items and results."""
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Kontrol föyü başlığı boş olamaz.")
    now = _now_iso()
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "checklist",
        "cover": {
            "title": clean_title,
            "author": owner,
            "paper_size": "A4",
            "created_at": now,
        },
        "title": clean_title,
        "date": date or _today_iso(),
        "inspector": inspector.strip() or owner,
        "items": _normalize_checklist_items(items),
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def export_table_csv(doc: dict[str, Any], page_no: int = 1) -> str:
    """Export a table page as UTF-8 CSV using column keys as header."""
    page = _find_page(doc, page_no)
    if page.get("page_kind") != "table":
        raise PaperValidationError(f"Sayfa {page_no} tablo düzeninde değil.")
    columns = page.get("columns") or []
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow([c["key"] for c in columns])
    for row in page.get("rows") or []:
        cells = row.get("cells") or {}
        writer.writerow([cells.get(c["key"], "") for c in columns])
    return buf.getvalue()


def _map_header_to_col(columns: list[dict[str, Any]], header: str) -> str | None:
    clean = header.strip().lower()
    for col in columns:
        if col["key"].lower() == clean or col["label"].lower() == clean:
            return col["key"]
    return None


@one_change
def import_table_csv(
    kernel: DistraKernel,
    evrak_id: str,
    page_no: int,
    csv_text: str,
    *,
    actor: str,
    replace: bool = False,
) -> dict[str, Any]:
    """Import rows from CSV text into an existing table page with numeric validation."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    page = _find_page(doc, page_no)
    if page.get("page_kind") != "table":
        raise PaperValidationError(f"Sayfa {page_no} tablo düzeninde değil.")
    columns = page.get("columns") or []

    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    if not reader.fieldnames:
        raise PaperValidationError("CSV başlık satırı bulunamadı.")
    header_map = {fn: _map_header_to_col(columns, fn) for fn in reader.fieldnames if fn}

    new_rows: list[dict[str, Any]] = [] if replace else list(page.get("rows") or [])
    for raw_row in reader:
        cells: dict[str, Any] = {}
        for fn, val in raw_row.items():
            if not fn:
                continue
            col_key = header_map.get(fn)
            if col_key is not None:
                cells[col_key] = val
        if not any(str(v).strip() for v in cells.values()):
            continue
        validated = _validate_row_cells(columns, cells, partial=False)
        new_rows.append(
            {
                "id": f"row-{uuid.uuid4().hex[:8]}",
                "cells": validated,
                "updated_at": _now_iso(),
                "updated_by": actor,
            }
        )

    page["rows"] = new_rows
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved


def _col_index_to_letters(idx: int) -> str:
    """Convert 1-based column index (1 -> A, 27 -> AA) to Excel letters."""
    res = ""
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        res = chr(65 + rem) + res
    return res


def _letters_to_col_index(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        idx = idx * 26 + (ord(ch) - 64)
    return idx


def _xml_escape(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def export_table_xlsx(doc: dict[str, Any], page_no: int = 1) -> bytes:
    """Export a table page as a pure-stdlib OOXML `.xlsx` workbook."""
    page = _find_page(doc, page_no)
    if page.get("page_kind") != "table":
        raise PaperValidationError(f"Sayfa {page_no} tablo düzeninde değil.")
    columns = page.get("columns") or []
    rows = page.get("rows") or []

    sheet_rows: list[str] = []
    # Row 1: Header keys
    hdr_cells = []
    for ci, col in enumerate(columns, start=1):
        ref = f"{_col_index_to_letters(ci)}1"
        hdr_cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{_xml_escape(col["key"])}</t></is></c>')
    sheet_rows.append(f'<row r="1">{"".join(hdr_cells)}</row>')

    # Data rows
    for ri, row in enumerate(rows, start=2):
        cells_dict = row.get("cells") or {}
        row_xml = []
        for ci, col in enumerate(columns, start=1):
            ref = f"{_col_index_to_letters(ci)}{ri}"
            val = cells_dict.get(col["key"], "")
            if col.get("type") == "number" and val not in ("", None) and isinstance(val, (int, float)):
                row_xml.append(f'<c r="{ref}"><v>{val}</v></c>')
            else:
                row_xml.append(
                    f'<c r="{ref}" t="inlineStr"><is><t>{_xml_escape(str(val if val is not None else ""))}</t></is></c>'
                )
        sheet_rows.append(f'<row r="{ri}">{"".join(row_xml)}</row>')

    worksheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(sheet_rows)}</sheetData>'
        '</worksheet>'
    )
    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '</Types>'
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="Sayfa1" sheetId="1" r:id="rId1"/></sheets>'
        '</workbook>'
    )
    wb_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '</Relationships>'
    )

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml)
        zf.writestr("_rels/.rels", rels_xml)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels_xml)
        zf.writestr("xl/worksheets/sheet1.xml", worksheet_xml)
    return out.getvalue()


@one_change
def import_table_xlsx(
    kernel: DistraKernel,
    evrak_id: str,
    page_no: int,
    xlsx_bytes: bytes,
    *,
    actor: str,
    replace: bool = False,
) -> dict[str, Any]:
    """Import rows from an `.xlsx` workbook into a table page (pure-stdlib XML+ZIP)."""
    if kernel.strict_acl:
        kernel.require_write_access(actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    page = _find_page(doc, page_no)
    if page.get("page_kind") != "table":
        raise PaperValidationError(f"Sayfa {page_no} tablo düzeninde değil.")
    columns = page.get("columns") or []

    try:
        zf = zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r")
    except zipfile.BadZipFile as exc:
        raise PaperValidationError("Geçersiz .xlsx dosyası.") from exc

    with zf:
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sst = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sst:
                texts = [t.text or "" for t in si.iter() if t.tag.endswith("}t") or t.tag == "t"]
                shared_strings.append("".join(texts))

        if "xl/worksheets/sheet1.xml" not in zf.namelist():
            raise PaperValidationError("Çalışma sayfası (sheet1.xml) bulunamadı.")
        ws = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))

    parsed_rows: list[dict[int, str]] = []
    for row_el in ws.iter():
        if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
            continue
        row_map: dict[int, str] = {}
        next_col = 1
        for cell_el in row_el:
            if not (cell_el.tag.endswith("}c") or cell_el.tag == "c"):
                continue
            ref = cell_el.attrib.get("r", "")
            m = re.match(r"^([A-Za-z]+)\d+$", ref)
            col_idx = _letters_to_col_index(m.group(1)) if m else next_col
            next_col = col_idx + 1

            ctype = cell_el.attrib.get("t", "")
            val = ""
            if ctype == "inlineStr":
                texts = [t.text or "" for t in cell_el.iter() if t.tag.endswith("}t") or t.tag == "t"]
                val = "".join(texts)
            else:
                v_el = next((ch for ch in cell_el if ch.tag.endswith("}v") or ch.tag == "v"), None)
                if v_el is not None and v_el.text is not None:
                    if ctype == "s":
                        idx = int(v_el.text)
                        val = shared_strings[idx] if 0 <= idx < len(shared_strings) else ""
                    else:
                        val = v_el.text
            row_map[col_idx] = val
        if row_map:
            parsed_rows.append(row_map)

    if not parsed_rows:
        raise PaperValidationError("Excel çalışma sayfası boş.")

    header_row = parsed_rows[0]
    col_mapping: dict[int, str] = {}
    for cidx, h_val in header_row.items():
        mapped = _map_header_to_col(columns, h_val)
        if mapped is not None:
            col_mapping[cidx] = mapped

    new_rows: list[dict[str, Any]] = [] if replace else list(page.get("rows") or [])
    for r_map in parsed_rows[1:]:
        cells: dict[str, Any] = {}
        for cidx, col_key in col_mapping.items():
            if cidx in r_map:
                cells[col_key] = r_map[cidx]
        if not any(str(v).strip() for v in cells.values()):
            continue
        validated = _validate_row_cells(columns, cells, partial=False)
        new_rows.append(
            {
                "id": f"row-{uuid.uuid4().hex[:8]}",
                "cells": validated,
                "updated_at": _now_iso(),
                "updated_by": actor,
            }
        )

    page["rows"] = new_rows
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=actor)
    return saved



