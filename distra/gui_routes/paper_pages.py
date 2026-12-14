"""GUI routes: paper_pages (split out of gui.py, #43)."""

from __future__ import annotations

import base64
import re
import urllib.request
from typing import Any

from ..kernel import KernelError, PermissionDeniedError
from ..ontology import OntologyError
from ..paper import (
    PaperError,
    add_page,
    add_suggestion,
    delete_table_row,
    export_table_csv,
    export_table_xlsx,
    import_table_csv,
    import_table_xlsx,
    read_paper_for_actor,
    resolve_suggestion,
    update_page_content,
    upsert_table_row,
)
from ._context import RouteContext


def get_paper_export(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/paper/export"""
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        evrak_id = qs.get("evrak_id", [None])[0]
        if not evrak_id:
            raise ValueError("evrak_id gerekli")
        page_no = int(qs.get("page_no", ["1"])[0])
        fmt = (qs.get("format", ["csv"])[0] or "csv").strip().lower()
        req_actor = qs.get("actor", ["egemen"])[0]

        try:
            node = kernel.get_node(evrak_id)
        except KernelError as exc:
            self._send_json(404, {"error": str(exc)})
            return

        parsed = read_paper_for_actor(kernel, evrak_id, actor=req_actor)
        if parsed is None:
            self._send_json(404, {"error": "Evrak kağıt biçiminde değil."})
            return
        if parsed.get("locked"):
            raise PermissionDeniedError("Kapatılmış zarf dışa aktarılamaz.")

        if fmt == "csv":
            body = export_table_csv(parsed, page_no=page_no).encode("utf-8")
            ctype = "text/csv; charset=utf-8"
        elif fmt == "xlsx":
            body = export_table_xlsx(parsed, page_no=page_no)
            ctype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        else:
            raise ValueError(f"Desteklenmeyen format: {fmt}")

        stem = node.name.rsplit(".", 1)[0] if "." in node.name else node.name
        safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-") or "tablo"
        filename = f"{safe_stem}-sayfa{page_no}.{fmt}"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except (PaperError, OntologyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def post_paper_page(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/page"""
    data = ctx.data
    kernel = ctx.kernel
    doc = add_page(
        kernel,
        data["evrak_id"],
        actor=data.get("actor", "egemen"),
        date=data.get("date"),
        title=data.get("title", ""),
        page_kind=data.get("page_kind", "table"),
        columns=data.get("columns"),
        content=data.get("content", ""),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_page_content(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/page-content"""
    data = ctx.data
    kernel = ctx.kernel
    doc = update_page_content(
        kernel,
        data["evrak_id"],
        int(data["page_no"]),
        actor=data.get("actor", "egemen"),
        title=data.get("title"),
        content=data.get("content"),
        page_kind=data.get("page_kind"),
        columns=data.get("columns"),
        chapter=data.get("chapter"),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_row(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/row"""
    data = ctx.data
    kernel = ctx.kernel
    if data.get("action") == "delete":
        doc = delete_table_row(
            kernel,
            data["evrak_id"],
            int(data["page_no"]),
            data["row_id"],
            actor=data.get("actor", "egemen"),
        )
    else:
        doc = upsert_table_row(
            kernel,
            data["evrak_id"],
            int(data["page_no"]),
            actor=data.get("actor", "egemen"),
            cells=data.get("cells") or {},
            row_id=data.get("row_id"),
        )
    self._send_json(200, {"paper": doc})
    return


def post_paper_suggest(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/suggest"""
    data = ctx.data
    kernel = ctx.kernel
    doc = add_suggestion(
        kernel,
        data["evrak_id"],
        actor=data.get("actor", "ajan"),
        page_no=int(data.get("page_no", 1)),
        note=data["note"],
        row_id=data.get("row_id"),
        col_key=data.get("col_key"),
        proposed_value=data.get("proposed_value"),
        kind=data.get("kind", "cell_suggestion"),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_resolve_suggestion(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/resolve-suggestion"""
    data = ctx.data
    kernel = ctx.kernel
    doc = resolve_suggestion(
        kernel,
        data["evrak_id"],
        data["suggestion_id"],
        actor=data.get("actor", "egemen"),
        accept=bool(data.get("accept", False)),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_import_csv(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/import-csv"""
    data = ctx.data
    kernel = ctx.kernel
    doc = import_table_csv(
        kernel,
        data["evrak_id"],
        int(data.get("page_no", 1)),
        data["csv_text"],
        actor=data.get("actor", "egemen"),
        replace=bool(data.get("replace", False)),
    )
    self._send_json(200, {"paper": doc})
    return


def post_paper_import_xlsx(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/paper/import-xlsx"""
    data = ctx.data
    kernel = ctx.kernel
    xlsx_raw = base64.b64decode(data["xlsx_base64"])
    doc = import_table_xlsx(
        kernel,
        data["evrak_id"],
        int(data.get("page_no", 1)),
        xlsx_raw,
        actor=data.get("actor", "egemen"),
        replace=bool(data.get("replace", False)),
    )
    self._send_json(200, {"paper": doc})
    return


GET_ROUTES = {
    "/api/gui/paper/export": get_paper_export,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/paper/page": post_paper_page,
    "/api/gui/paper/page-content": post_paper_page_content,
    "/api/gui/paper/row": post_paper_row,
    "/api/gui/paper/suggest": post_paper_suggest,
    "/api/gui/paper/resolve-suggestion": post_paper_resolve_suggestion,
    "/api/gui/paper/import-csv": post_paper_import_csv,
    "/api/gui/paper/import-xlsx": post_paper_import_xlsx,
}
