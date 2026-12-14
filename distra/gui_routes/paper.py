"""GUI routes: paper (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from typing import Any

from ..kernel import KernelError, PermissionDeniedError
from ..ontology import OntologyError
from ..paper import (
    PaperError,
    create_book,
    create_checklist,
    create_envelope,
    create_letter,
    create_minutes,
    create_notebook,
    create_petition,
    create_postcard,
    create_sheet,
    create_table_notebook,
    deliver_correspondence,
    enclose_in_envelope,
    open_envelope,
    read_paper_for_actor,
    seal_envelope,
    update_paper_fields,
)
from ._context import RouteContext


def get_paper(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/paper"""
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        evrak_id = qs.get("evrak_id", [None])[0]
        req_actor = qs.get("actor", ["egemen"])[0]
        if not evrak_id:
            raise ValueError("evrak_id gerekli")
        node = kernel.get_node(evrak_id)
        parsed = read_paper_for_actor(kernel, evrak_id, actor=req_actor)
        raw = "" if (parsed and parsed.get("locked")) else kernel.read_evrak(evrak_id)
        self._send_json(200, {"evrak": node.to_dict(), "paper": parsed, "raw": raw})
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except (KernelError, OntologyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def post_paper_create(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/create"""
    data = ctx.data
    kernel = ctx.kernel
    doc_kind = data.get("doc_kind", "table_notebook")
    actor = data.get("actor", "egemen")
    parent_id = data["parent_id"]
    name = data["name"]
    if doc_kind == "table_notebook":
        node, doc = create_table_notebook(
            kernel,
            parent_id,
            name,
            owner=actor,
            title=data.get("title") or name,
            period=data.get("period", ""),
            columns=data.get("columns"),
            binding=data.get("binding", "bound"),
            paper_size=data.get("paper_size", "A4"),
            page_date=data.get("page_date"),
            page_title=data.get("page_title", ""),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "notebook":
        node, doc = create_notebook(
            kernel,
            parent_id,
            name,
            owner=actor,
            title=data.get("title") or name,
            binding=data.get("binding", "spiral"),
            paper_size=data.get("paper_size", "A4"),
            default_page_kind=data.get("page_kind", "lined"),
            initial_pages=data.get("initial_pages"),
            columns=data.get("columns"),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "sheet":
        node, doc = create_sheet(
            kernel,
            parent_id,
            name,
            owner=actor,
            title=data.get("title") or name,
            paper_size=data.get("paper_size", "A4"),
            page_kind=data.get("page_kind", "lined"),
            content=data.get("content", ""),
            columns=data.get("columns"),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "book":
        node, doc = create_book(
            kernel,
            parent_id,
            name,
            owner=actor,
            title=data.get("title") or name,
            author=data.get("author", ""),
            subject=data.get("subject", ""),
            paper_size=data.get("paper_size", "A5"),
            cover_color=data.get("cover_color", "#1e3a5f"),
            pages=data.get("pages"),
            published=bool(data.get("published", False)),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "letter":
        node, doc = create_letter(
            kernel,
            parent_id,
            name,
            owner=actor,
            date=data.get("date"),
            salutation=data.get("salutation", "Sayın İlgili,"),
            body=data.get("body", ""),
            signature=data.get("signature", actor),
            paper_size=data.get("paper_size", "A4"),
            title=data.get("title", ""),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "envelope":
        node, doc = create_envelope(
            kernel,
            parent_id,
            name,
            owner=actor,
            sender=data.get("sender", actor),
            recipient=data.get("recipient") or "egemen",
            subject=data.get("subject") or data.get("title", ""),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "postcard":
        node, doc = create_postcard(
            kernel,
            parent_id,
            name,
            owner=actor,
            front_design=data.get("front_design", "manzara"),
            front_caption=data.get("front_caption") or data.get("title", ""),
            message=data.get("message", ""),
            recipient=data.get("recipient", ""),
            address=data.get("address", ""),
            sender=data.get("sender", actor),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "petition":
        node, doc = create_petition(
            kernel,
            parent_id,
            name,
            owner=actor,
            recipient=data.get("recipient") or "Yönetim Kurulu",
            subject=data.get("subject") or data.get("title", ""),
            request_body=data.get("request_body", ""),
            date=data.get("date"),
            signer=data.get("signer", actor),
            title=data.get("title", ""),
            signed=bool(data.get("signed", False)),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "minutes":
        node, doc = create_minutes(
            kernel,
            parent_id,
            name,
            owner=actor,
            title=data.get("title") or name,
            date=data.get("date"),
            location=data.get("location", ""),
            participants=data.get("participants"),
            agenda=data.get("agenda", ""),
            decisions=data.get("decisions"),
            signatures=data.get("signatures"),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    if doc_kind == "checklist":
        node, doc = create_checklist(
            kernel,
            parent_id,
            name,
            owner=actor,
            title=data.get("title") or name,
            date=data.get("date"),
            inspector=data.get("inspector", actor),
            items=data.get("items"),
        )
        self._send_json(200, {"evrak": node.to_dict(), "paper": doc})
        return
    raise PaperError(f"Desteklenmeyen evrak türü: {doc_kind}")


def post_paper_update(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/update"""
    data = ctx.data
    kernel = ctx.kernel
    doc = update_paper_fields(
        kernel,
        data["evrak_id"],
        actor=data.get("actor", "egemen"),
        fields=data.get("fields") or {},
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_envelope_enclose(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/envelope/enclose"""
    data = ctx.data
    kernel = ctx.kernel
    doc = enclose_in_envelope(
        kernel,
        data["envelope_id"],
        data["letter_id"],
        actor=data.get("actor", "egemen"),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_envelope_seal(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/envelope/seal"""
    data = ctx.data
    kernel = ctx.kernel
    doc = seal_envelope(
        kernel,
        data["envelope_id"],
        actor=data.get("actor", "egemen"),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_envelope_open(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/envelope/open"""
    data = ctx.data
    kernel = ctx.kernel
    doc = open_envelope(
        kernel,
        data["envelope_id"],
        actor=data.get("actor", "egemen"),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_deliver(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/deliver"""
    data = ctx.data
    kernel = ctx.kernel
    target_parent_id = data.get("target_parent_id")
    if not target_parent_id and data.get("target_parent_path"):
        target_parent_id = kernel.resolve_path(data["target_parent_path"]).id
    if not target_parent_id:
        raise ValueError("target_parent_id veya target_parent_path gerekli")
    node, doc = deliver_correspondence(
        kernel,
        data["source_evrak_id"],
        target_parent_id,
        actor=data.get("actor", "egemen"),
        recipient=data.get("recipient"),
        target_name=data.get("target_name"),
    )
    self._send_json(200, {"delivered_evrak": node.to_dict(), "paper": doc})
    return


GET_ROUTES = {
    "/api/gui/paper": get_paper,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/paper/create": post_paper_create,
    "/api/gui/paper/update": post_paper_update,
    "/api/gui/paper/envelope/enclose": post_paper_envelope_enclose,
    "/api/gui/paper/envelope/seal": post_paper_envelope_seal,
    "/api/gui/paper/envelope/open": post_paper_envelope_open,
    "/api/gui/paper/deliver": post_paper_deliver,
}
