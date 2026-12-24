"""GUI routes for the v0.10 document system: leaves (#49), work sheets (#50), written documents (#53)
and document flow (#54)."""

from __future__ import annotations

import base64
import re
import urllib.parse
from typing import Any

from .. import evrak_flow as flow
from .. import leaves
from ..documents import TEMPLATES, create_document, export_document_docx, export_document_pdf, import_document_docx
from ..documents import update_document as _update_document
from ..kernel import KernelError, PermissionDeniedError
from ..klasik import klasik_bilgi
from ..ontology import OntologyError
from ..paper import read_paper_for_actor
from ..workbook import (
    add_sheet,
    create_workbook,
    export_workbook_xlsx,
    import_workbook_xlsx,
    read_workbook,
    update_cells,
)
from ._context import RouteContext

MAX_UPLOAD_BASE64 = 28 * 1024 * 1024  # ~20 MB decoded


def _actor(data: dict[str, Any]) -> str:
    return str(data.get("actor") or "egemen")


def _b64(data: dict[str, Any], key: str) -> bytes:
    raw = str(data.get(key) or "")
    if not raw or len(raw) > MAX_UPLOAD_BASE64:
        raise ValueError(f"{key} boş ya da çok büyük.")
    return base64.b64decode(raw, validate=True)


def _query(self: Any) -> dict[str, str]:
    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
    return {k: v[0] for k, v in qs.items() if v}


def _get_json(self: Any, fn: Any) -> None:
    try:
        self._send_json(200, fn(_query(self)))
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except (KernelError, OntologyError, KeyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})


def _send_file(self: Any, body: bytes, ctype: str, name: str, ext: str) -> None:
    stem = name.rsplit(".", 1)[0] if "." in name else name
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or "belge"
    self._send_body(200, body, ctype, ("Content-Disposition", f'attachment; filename="{safe}.{ext}"'))


# --- leaves ---------------------------------------------------------------------
def get_leaf_list(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/leaf/list?parent_id="""
    _get_json(self, lambda q: {"leaves": leaves.list_leaves(ctx.kernel, q["parent_id"]),
                               "rulings": leaves.LEAF_RULINGS, "margins": leaves.LEAF_MARGINS})


def post_leaf_create(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    with ctx.new_name() as name:
        node, doc = leaves.create_leaf(ctx.kernel, d["parent_id"], name, owner=_actor(d), ruling=d.get("ruling", "lined"),
                                       paper_size=d.get("paper_size", "A4"), margin=d.get("margin", "standard"),
                                       title=d.get("title", ""), content=d.get("content", ""))
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


def post_leaf_reorder(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"leaves": leaves.reorder_leaves(ctx.kernel, d["parent_id"], list(d["ordered_ids"]),
                                                          actor=_actor(d))})


def post_leaf_number(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"leaves": leaves.number_leaves(ctx.kernel, d["parent_id"], actor=_actor(d),
                                                         start=int(d.get("start", 1)))})


def post_leaf_shuffle(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"leaves": leaves.shuffle_leaves(ctx.kernel, d["parent_id"], actor=_actor(d))})


def post_leaf_move(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": leaves.move_leaf(ctx.kernel, d["leaf_id"], d["target_parent_id"], actor=_actor(d))})


def post_leaf_bind(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    with ctx.new_name("target_parent_id") as name:
        node, doc = leaves.bind_leaves(ctx.kernel, list(d["leaf_ids"]), d["target_parent_id"], name, actor=_actor(d),
                                       title=d["title"], binding=d.get("binding", "bound"), certify=bool(d.get("certify")))
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


def post_paper_page_remove(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": leaves.remove_page(ctx.kernel, d["evrak_id"], int(d["page_no"]), actor=_actor(d))})


def post_paper_page_move(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": leaves.move_page(ctx.kernel, d["evrak_id"], int(d["page_no"]),
                                                    int(d["new_position"]), actor=_actor(d))})


def post_paper_addendum(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": leaves.add_addendum(ctx.kernel, d["evrak_id"], actor=_actor(d), text=d["text"])})


# --- work sheets ----------------------------------------------------------------
def get_workbook(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/workbook?evrak_id="""
    _get_json(self, lambda q: {"paper": read_workbook(ctx.kernel, q["evrak_id"])})


def get_workbook_export(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/workbook/export?evrak_id= (XLSX with formulas)"""
    try:
        q = _query(self)
        node = ctx.kernel.get_node(q["evrak_id"])
        if read_paper_for_actor(ctx.kernel, node.id, actor=q.get("actor", "egemen")) is None:
            raise ValueError("Evrak kâğıt biçiminde değil.")
        body = export_workbook_xlsx(read_workbook(ctx.kernel, node.id))
    except (KernelError, KeyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
        return
    _send_file(self, body, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", node.name, "xlsx")


def post_workbook_create(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    with ctx.new_name() as name:
        node, doc = create_workbook(ctx.kernel, d["parent_id"], name, owner=_actor(d), title=d["title"],
                                    sheets=d.get("sheets"), paper_size=d.get("paper_size", "A4"))
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


def post_workbook_cells(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": update_cells(ctx.kernel, d["evrak_id"], actor=_actor(d), sheet=d["sheet"],
                                                cells=dict(d["cells"]))})


def post_workbook_sheet(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": add_sheet(ctx.kernel, d["evrak_id"], actor=_actor(d), name=d["name"])})


def post_workbook_import_xlsx(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    node, doc = import_workbook_xlsx(ctx.kernel, d["parent_id"], str(d["name"]), _b64(d, "xlsx_base64"), owner=_actor(d),
                                     title=d.get("title") or d["name"])
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


# --- written documents --------------------------------------------------------------
def get_document_templates(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/document/templates"""
    _get_json(self, lambda q: {"templates": {k: v[0] for k, v in TEMPLATES.items()}, "klasik": klasik_bilgi()})


def get_document_export(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/document/export?evrak_id=&format=pdf|docx"""
    try:
        q = _query(self)
        node = ctx.kernel.get_node(q["evrak_id"])
        doc = read_paper_for_actor(ctx.kernel, node.id, actor=q.get("actor", "egemen"))
        if doc is None or doc.get("doc_kind") != "document":
            raise ValueError("Bu evrak bir yazı belgesi değil.")
        fmt = q.get("format", "pdf").lower()
        if fmt == "pdf":
            body, ctype = export_document_pdf(doc), "application/pdf"
        elif fmt == "docx":
            body = export_document_docx(doc)
            ctype = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        else:
            raise ValueError(f"Desteklenmeyen format: {fmt}")
    except (KernelError, KeyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
        return
    _send_file(self, body, ctype, node.name, fmt)


def post_document_create(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    with ctx.new_name() as name:
        node, doc = create_document(ctx.kernel, d["parent_id"], name, owner=_actor(d), title=d["title"],
                                    blocks=d.get("blocks"), template=d.get("template"), fields=d.get("fields"),
                                    page_setup=d.get("page_setup"), header=d.get("header", ""), footer=d.get("footer", ""),
                                    page_numbers=bool(d.get("page_numbers", True)))
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


def post_document_update(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    doc = _update_document(ctx.kernel, d["evrak_id"], actor=_actor(d), blocks=d.get("blocks"),
                           page_setup=d.get("page_setup"), header=d.get("header"), footer=d.get("footer"),
                           page_numbers=d.get("page_numbers"))
    self._send_json(200, {"paper": doc})


def post_document_import_docx(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    node, doc = import_document_docx(ctx.kernel, d["parent_id"], str(d["name"]), _b64(d, "docx_base64"), owner=_actor(d),
                                     title=d.get("title") or d["name"])
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


# --- document flow --------------------------------------------------------------
def get_flow_register(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/evrak-flow/register?direction=gelen|giden&q="""
    _get_json(self, lambda q: {"rows": flow.list_register(ctx.kernel, q.get("direction", "gelen"), query=q.get("q"))})


def get_flow_history(self: Any, ctx: RouteContext) -> None:
    _get_json(self, lambda q: {"events": flow.flow_history(ctx.kernel, q["evrak_id"])})


def get_flow_verify(self: Any, ctx: RouteContext) -> None:
    _get_json(self, lambda q: flow.verify_seal(ctx.kernel, q["evrak_id"]))


def get_flow_archive(self: Any, ctx: RouteContext) -> None:
    _get_json(self, lambda q: {"results": flow.search_archive(ctx.kernel, q.get("q", ""))})


def post_flow_number(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": flow.assign_number(ctx.kernel, d["evrak_id"], actor=_actor(d), unit_code=d["unit_code"],
                                                      counterpart=d.get("counterpart", ""))})


def post_flow_refer(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    node, doc = flow.refer(ctx.kernel, d["evrak_id"], d["target_parent_id"], actor=_actor(d), recipient=d["recipient"],
                           purpose=d.get("purpose", "geregi"), note=d.get("note", ""))
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


def post_flow_acknowledge(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": flow.acknowledge(ctx.kernel, d["evrak_id"], actor=_actor(d))})


def post_flow_chain(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": flow.set_approval_chain(ctx.kernel, d["evrak_id"], actor=_actor(d),
                                                           chain=list(d["chain"]))})


def post_flow_paraf(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": flow.initial(ctx.kernel, d["evrak_id"], actor=_actor(d))})


def post_flow_imza(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": flow.sign(ctx.kernel, d["evrak_id"], actor=_actor(d))})


def post_flow_archive(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": flow.archive(ctx.kernel, d["evrak_id"], actor=_actor(d),
                                                retention_years=int(d["retention_years"]))})


GET_ROUTES = {
    "/api/gui/leaf/list": get_leaf_list,
    "/api/gui/workbook": get_workbook,
    "/api/gui/workbook/export": get_workbook_export,
    "/api/gui/document/templates": get_document_templates,
    "/api/gui/document/export": get_document_export,
    "/api/gui/evrak-flow/register": get_flow_register,
    "/api/gui/evrak-flow/history": get_flow_history,
    "/api/gui/evrak-flow/verify": get_flow_verify,
    "/api/gui/evrak-flow/archive": get_flow_archive,
}
GET_PREFIX_ROUTES: dict[str, Any] = {}
POST_ROUTES = {
    "/api/gui/leaf/create": post_leaf_create,
    "/api/gui/leaf/reorder": post_leaf_reorder,
    "/api/gui/leaf/number": post_leaf_number,
    "/api/gui/leaf/shuffle": post_leaf_shuffle,
    "/api/gui/leaf/move": post_leaf_move,
    "/api/gui/leaf/bind": post_leaf_bind,
    "/api/gui/paper/page/remove": post_paper_page_remove,
    "/api/gui/paper/page/move": post_paper_page_move,
    "/api/gui/paper/addendum": post_paper_addendum,
    "/api/gui/workbook/create": post_workbook_create,
    "/api/gui/workbook/cells": post_workbook_cells,
    "/api/gui/workbook/sheet": post_workbook_sheet,
    "/api/gui/workbook/import-xlsx": post_workbook_import_xlsx,
    "/api/gui/document/create": post_document_create,
    "/api/gui/document/update": post_document_update,
    "/api/gui/document/import-docx": post_document_import_docx,
    "/api/gui/evrak-flow/number": post_flow_number,
    "/api/gui/evrak-flow/refer": post_flow_refer,
    "/api/gui/evrak-flow/acknowledge": post_flow_acknowledge,
    "/api/gui/evrak-flow/chain": post_flow_chain,
    "/api/gui/evrak-flow/paraf": post_flow_paraf,
    "/api/gui/evrak-flow/imza": post_flow_imza,
    "/api/gui/evrak-flow/archive": post_flow_archive,
}
