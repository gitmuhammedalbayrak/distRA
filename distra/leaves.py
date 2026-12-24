"""Loose leaves (varak) on a desk and binding them into a notebook (#49).

A leaf is a single sheet of paper (`doc_kind = "leaf"`) lying on a desk or in a file.
Leaves can be ordered, numbered, shuffled and moved. Binding turns chosen leaves into a
notebook in a fixed order; a bound (`ciltli`) notebook refuses page removal and
reordering, and a certified (`tasdikli`) one only accepts addenda after binding.
"""

from __future__ import annotations

import json
import random
from typing import Any

from .kernel import DistraKernel, Node
from .ontology import NodeType, validate_containment
from .paper import (
    PAPER_SCHEMA,
    PaperError,
    PaperValidationError,
    _build_page_entry,
    _load_paper_doc,
    _now_iso,
    _save_paper_doc,
    _today_iso,
    _validate_binding,
    _validate_paper_size,
    one_change,
)

LEAF_RULINGS = {
    "lined": "Çizgili",
    "grid": "Kareli",
    "dotted": "Noktalı",
    "blank": "Düz",
    "ledger": "Sütunlu (muhasebe)",
}
LEAF_MARGINS = {"standard": 20, "narrow": 10, "wide": 35}
LEDGER_COLUMNS = [
    {"key": "tarih", "label": "Tarih", "type": "date"},
    {"key": "aciklama", "label": "Açıklama", "type": "text"},
    {"key": "borc", "label": "Borç", "type": "number", "sum": True},
    {"key": "alacak", "label": "Alacak", "type": "number", "sum": True},
]


class BindingError(PaperError):
    """A bound or certified notebook refused a change."""


def _audit(kernel: DistraKernel, actor: str, action: str, target: str, detail: str = "") -> None:
    with kernel._tx() as conn:  # noqa: SLF001
        kernel._audit(conn, actor, action, target, detail)  # noqa: SLF001


def _require_write(kernel: DistraKernel, actor: str, node_id: str) -> None:
    if kernel.strict_acl:
        kernel.require_write_access(actor, node_id)


def _leaf_nodes(kernel: DistraKernel, parent_id: str) -> list[tuple[Node, dict[str, Any]]]:
    out = []
    for node in kernel.list_children(parent_id, NodeType.EVRAK):
        try:
            _, doc = _load_paper_doc(kernel, node.id)
        except PaperError:
            continue
        if doc.get("doc_kind") == "leaf":
            out.append((node, doc))
    out.sort(key=lambda nd: (nd[1].get("order") or 0, nd[0].name))
    return out


def _save_leaf(kernel: DistraKernel, node: Node, doc: dict[str, Any]) -> dict[str, Any]:
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    return saved


@one_change
def create_leaf(
    kernel: DistraKernel,
    parent_id: str,
    name: str,
    *,
    owner: str,
    ruling: str = "lined",
    paper_size: str = "A4",
    margin: str = "standard",
    title: str = "",
    content: str = "",
) -> tuple[Node, dict[str, Any]]:
    """Put a new loose leaf on top of the stack on a desk (or into a file)."""
    if ruling not in LEAF_RULINGS:
        raise PaperValidationError(f"Yaprak türü şunlardan biri olmalıdır: {', '.join(LEAF_RULINGS)}")
    if margin not in LEAF_MARGINS:
        raise PaperValidationError(f"Kenar boşluğu şunlardan biri olmalıdır: {', '.join(LEAF_MARGINS)}")
    parent = kernel.get_node(parent_id)
    validate_containment(NodeType.EVRAK, parent.node_type)
    if kernel.strict_acl:
        kernel.require_write_access(owner, parent_id)
    order = max((d.get("order") or 0 for _, d in _leaf_nodes(kernel, parent_id)), default=0) + 1
    now = _now_iso()
    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "leaf",
        "cover": {"title": title.strip() or name, "author": owner, "paper_size": _validate_paper_size(paper_size)},
        "ruling": ruling,
        "margin": margin,
        "margin_mm": LEAF_MARGINS[margin],
        "order": order,
        "leaf_no": None,
        "date": _today_iso(),
        "created_at": now,
        "updated_at": now,
    }
    if ruling == "ledger":
        doc["columns"] = json.loads(json.dumps(LEDGER_COLUMNS))
        doc["rows"] = []
    else:
        doc["content"] = content
    return _save_paper_doc(kernel, parent_id, name, doc, owner=owner)


def list_leaves(kernel: DistraKernel, parent_id: str) -> list[dict[str, Any]]:
    """The leaf stack on a desk or in a file, top (first) to bottom."""
    return [
        {"id": n.id, "name": n.name, "order": d.get("order"), "leaf_no": d.get("leaf_no"), "ruling": d.get("ruling"),
         "paper_size": (d.get("cover") or {}).get("paper_size"), "title": (d.get("cover") or {}).get("title")}
        for n, d in _leaf_nodes(kernel, parent_id)
    ]


@one_change
def reorder_leaves(kernel: DistraKernel, parent_id: str, ordered_ids: list[str], *, actor: str) -> list[dict[str, Any]]:
    """Set the stack order; `ordered_ids` must name every leaf in the stack exactly once."""
    _require_write(kernel, actor, parent_id)
    stack = _leaf_nodes(kernel, parent_id)
    by_id = {n.id: (n, d) for n, d in stack}
    if sorted(ordered_ids) != sorted(by_id):
        raise PaperValidationError("Sıralama listesi destedeki bütün yaprakları bir kez içermelidir.")
    for idx, leaf_id in enumerate(ordered_ids, start=1):
        node, doc = by_id[leaf_id]
        if doc.get("order") != idx:
            doc["order"] = idx
            _save_leaf(kernel, node, doc)
    _audit(kernel, actor, "leaf_reorder", parent_id, f"count={len(ordered_ids)}")
    return list_leaves(kernel, parent_id)


@one_change
def shuffle_leaves(kernel: DistraKernel, parent_id: str, *, actor: str, seed: int | None = None) -> list[dict[str, Any]]:
    ids = [n.id for n, _ in _leaf_nodes(kernel, parent_id)]
    random.Random(seed).shuffle(ids)
    return reorder_leaves(kernel, parent_id, ids, actor=actor)


@one_change
def number_leaves(kernel: DistraKernel, parent_id: str, *, actor: str, start: int = 1) -> list[dict[str, Any]]:
    """Write page numbers on the leaves in their current stack order."""
    _require_write(kernel, actor, parent_id)
    for idx, (node, doc) in enumerate(_leaf_nodes(kernel, parent_id), start=start):
        if doc.get("leaf_no") != idx:
            doc["leaf_no"] = idx
            _save_leaf(kernel, node, doc)
    _audit(kernel, actor, "leaf_number", parent_id)
    return list_leaves(kernel, parent_id)


@one_change
def move_leaf(kernel: DistraKernel, leaf_id: str, target_parent_id: str, *, actor: str) -> dict[str, Any]:
    """Move a leaf to another desk or file; it goes to the bottom of that stack."""
    _require_write(kernel, actor, leaf_id)
    node, doc = _load_paper_doc(kernel, leaf_id)
    if doc.get("doc_kind") != "leaf":
        raise PaperValidationError("Yalnızca gevşek yapraklar bu yolla taşınır.")
    target = kernel.get_node(target_parent_id)
    validate_containment(NodeType.EVRAK, target.node_type)
    order = max((d.get("order") or 0 for _, d in _leaf_nodes(kernel, target_parent_id)), default=0) + 1
    moved = kernel.move_node(leaf_id, target_parent_id)
    doc["order"] = order
    _audit(kernel, actor, "leaf_move", leaf_id, f"to={target_parent_id}")
    return _save_leaf(kernel, moved, doc)


def _leaf_to_page(page_no: int, doc: dict[str, Any]) -> dict[str, Any]:
    ruling = doc.get("ruling", "lined")
    title = (doc.get("cover") or {}).get("title") or f"Sayfa {page_no}"
    if ruling == "ledger":
        page = _build_page_entry(page_no, page_kind="table", title=title, date=doc.get("date"),
                                 columns=doc.get("columns") or LEDGER_COLUMNS)
        page["rows"] = json.loads(json.dumps(doc.get("rows") or []))
    else:
        page = _build_page_entry(page_no, page_kind="lined" if ruling == "lined" else "blank", title=title,
                                 date=doc.get("date"), content=str(doc.get("content") or ""))
    page["ruling"] = ruling
    if doc.get("leaf_no") is not None:
        page["leaf_no"] = doc["leaf_no"]
    return page


@one_change
def bind_leaves(
    kernel: DistraKernel,
    leaf_ids: list[str],
    target_parent_id: str,
    name: str,
    *,
    actor: str,
    title: str,
    binding: str = "bound",
    certify: bool = False,
) -> tuple[Node, dict[str, Any]]:
    """Bind leaves, in the given order, into a notebook. The leaves become its pages.

    With `certify`, an opening record is written on the first page and a closing record
    on the last; after that only addenda (`add_addendum`) may change the notebook.
    """
    if not leaf_ids:
        raise PaperValidationError("Ciltlemek için en az bir yaprak seçin.")
    if len(set(leaf_ids)) != len(leaf_ids):
        raise PaperValidationError("Aynı yaprak iki kez ciltlenemez.")
    clean_binding = _validate_binding(binding)
    if certify and clean_binding != "bound":
        raise PaperValidationError("Tasdik yalnızca ciltli (bound) defterde yapılır.")
    clean_title = title.strip()
    if not clean_title:
        raise PaperValidationError("Defter başlığı boş olamaz.")
    leaves: list[tuple[Node, dict[str, Any]]] = []
    for leaf_id in leaf_ids:
        _require_write(kernel, actor, leaf_id)
        node, doc = _load_paper_doc(kernel, leaf_id)
        if doc.get("doc_kind") != "leaf":
            raise PaperValidationError(f"'{node.name}' gevşek bir yaprak değil.")
        leaves.append((node, doc))
    sizes = {(d.get("cover") or {}).get("paper_size", "A4") for _, d in leaves}
    if len(sizes) > 1:
        raise PaperValidationError("Farklı boyuttaki yapraklar aynı deftere ciltlenemez.")

    now = _now_iso()
    pages = [_leaf_to_page(i, d) for i, (_, d) in enumerate(leaves, start=1)]
    certification = None
    if certify:
        content_pages = len(pages)
        total = content_pages + 2
        opening = _build_page_entry(1, page_kind="lined", title="Açılış Kaydı", content=(
            f"İşbu defter {total} sayfadan ibarettir. {content_pages} sayfası kayıt içindir.\n"
            f"Açılış tarihi: {_today_iso()}\nAçan: {actor}"))
        pages = [opening] + pages
        closing = _build_page_entry(len(pages) + 1, page_kind="lined", title="Kapanış Kaydı", content=(
            f"Bu defter {total} sayfa olarak ciltlenip kapatılmıştır.\nKapanış tarihi: {_today_iso()}\nKapatan: {actor}"))
        pages.append(closing)
        for i, page in enumerate(pages, start=1):
            page["page_no"] = i
        certification = {"certified_by": actor, "certified_at": now, "page_count": total}

    doc: dict[str, Any] = {
        "schema": PAPER_SCHEMA,
        "doc_kind": "notebook",
        "cover": {"title": clean_title, "author": actor, "binding": clean_binding, "paper_size": sizes.pop(),
                  "default_page_kind": "lined", "created_at": now, "bound_at": now,
                  "bound_from_leaves": len(leaves), "certified": bool(certify)},
        "default_columns": json.loads(json.dumps(LEDGER_COLUMNS)),
        "pages": pages,
        "suggestions": [],
        "created_at": now,
        "updated_at": now,
    }
    if certification:
        doc["certification"] = certification
        doc["addenda"] = []
    node, saved = _save_paper_doc(kernel, target_parent_id, name, doc, owner=actor)
    _audit(kernel, actor, "paper_bind", node.id,
           f"binding={clean_binding} leaves={len(leaves)} certified={bool(certify)}")
    for leaf_node, _ in leaves:
        kernel.delete_node(leaf_node.id, actor=actor)
    return node, saved


def _refuse_if_bound(kernel: DistraKernel, evrak_id: str, actor: str, step: str, page_no: int, why: str) -> None:
    """Stands before the change itself: what was tried is written down although nothing is changed."""
    _, doc = _load_paper_doc(kernel, evrak_id)
    if (doc.get("cover") or {}).get("binding") == "bound":
        _audit(kernel, actor, f"{step}_refused", evrak_id, f"page={page_no}")
        raise BindingError(why)


def remove_page(kernel: DistraKernel, evrak_id: str, page_no: int, *, actor: str) -> dict[str, Any]:
    """Tear a page out of a spiral notebook. Bound notebooks refuse."""
    _require_write(kernel, actor, evrak_id)
    _refuse_if_bound(kernel, evrak_id, actor, "paper_page_remove", page_no, "Ciltli defterden sayfa koparılamaz.")
    return _remove_page(kernel, evrak_id, page_no, actor=actor)


@one_change
def _remove_page(kernel: DistraKernel, evrak_id: str, page_no: int, *, actor: str) -> dict[str, Any]:
    node, doc = _load_paper_doc(kernel, evrak_id)
    pages = doc.get("pages") or []
    if not any(p.get("page_no") == page_no for p in pages):
        raise PaperValidationError(f"Sayfa {page_no} bulunamadı.")
    if len(pages) == 1:
        raise PaperValidationError("Defterin son sayfası koparılamaz.")
    doc["pages"] = [p for p in pages if p.get("page_no") != page_no]
    for i, p in enumerate(doc["pages"], start=1):
        p["page_no"] = i
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    _audit(kernel, actor, "paper_page_remove", node.id, f"page={page_no}")
    return saved


def move_page(kernel: DistraKernel, evrak_id: str, page_no: int, new_position: int, *, actor: str) -> dict[str, Any]:
    """Change a page's position in a spiral notebook. Bound notebooks refuse."""
    _require_write(kernel, actor, evrak_id)
    _refuse_if_bound(kernel, evrak_id, actor, "paper_page_move", page_no, "Ciltli defterde sayfa sırası değiştirilemez.")
    return _move_page(kernel, evrak_id, page_no, new_position, actor=actor)


@one_change
def _move_page(kernel: DistraKernel, evrak_id: str, page_no: int, new_position: int, *, actor: str) -> dict[str, Any]:
    node, doc = _load_paper_doc(kernel, evrak_id)
    pages = doc.get("pages") or []
    idx = next((i for i, p in enumerate(pages) if p.get("page_no") == page_no), None)
    if idx is None:
        raise PaperValidationError(f"Sayfa {page_no} bulunamadı.")
    if not 1 <= new_position <= len(pages):
        raise PaperValidationError(f"Yeni konum 1 ile {len(pages)} arasında olmalıdır.")
    page = pages.pop(idx)
    pages.insert(new_position - 1, page)
    for i, p in enumerate(pages, start=1):
        p["page_no"] = i
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    _audit(kernel, actor, "paper_page_move", node.id, f"page={page_no} to={new_position}")
    return saved


@one_change
def add_addendum(kernel: DistraKernel, evrak_id: str, *, actor: str, text: str) -> dict[str, Any]:
    """Add a dated addendum (ek kayıt) to a certified notebook."""
    _require_write(kernel, actor, evrak_id)
    node, doc = _load_paper_doc(kernel, evrak_id)
    if not (doc.get("cover") or {}).get("certified"):
        raise PaperValidationError("Ek kayıt yalnızca tasdikli defterlere yapılır.")
    clean = text.strip()
    if not clean:
        raise PaperValidationError("Ek kayıt boş olamaz.")
    addenda = doc.setdefault("addenda", [])
    addenda.append({"no": len(addenda) + 1, "actor": actor, "at": _now_iso(), "text": clean})
    assert node.parent_id is not None
    _, saved = _save_paper_doc(kernel, node.parent_id, node.name, doc, owner=node.owner)
    _audit(kernel, actor, "paper_addendum", node.id, f"no={len(addenda)}")
    return saved
