"""GUI routes for accounting books (#51)."""

from __future__ import annotations

from typing import Any

from .. import muhasebe as M
from ..kernel import KernelError, PermissionDeniedError
from ..ontology import OntologyError
from ._context import RouteContext
from .evrak import _actor, _get_json, _query, _send_file


def get_muhasebe(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/muhasebe?evrak_id= : every book as a table, checks and totals."""
    _get_json(self, lambda q: M.ozet(M._load(ctx.kernel, q["evrak_id"])[1]))


def get_muhasebe_export(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/muhasebe/export?evrak_id=&defter=yevmiye|kebir|mizan|kasa|envanter|isletme&format=csv|xlsx|pdf"""
    q = _query(self)
    try:
        node, doc = M._load(ctx.kernel, q["evrak_id"])
        defter, fmt = q.get("defter", "yevmiye"), q.get("format", "csv")
        name = f"{node.name.rsplit('.', 1)[0]}-{defter}"
        if fmt == "csv":
            _send_file(self, M.export_csv(doc, defter).encode("utf-8-sig"), "text/csv; charset=utf-8", name, "csv")
        elif fmt == "xlsx":
            _send_file(self, M.export_xlsx(doc, defter),
                       "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name, "xlsx")
        elif fmt == "pdf":
            _send_file(self, M.export_pdf(doc, defter), "application/pdf", name, "pdf")
        else:
            raise ValueError("format csv, xlsx ya da pdf olmalıdır.")
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except (KernelError, OntologyError, KeyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})


def post_muhasebe_create(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    with ctx.new_name() as name:
        node, doc = M.create_books(ctx.kernel, d["parent_id"], name, owner=_actor(d), unvan=str(d["unvan"]),
                                   donem=str(d.get("donem") or ""), vkn=str(d.get("vkn") or ""))
    self._send_json(200, {"node": node.to_dict(), "paper": doc})


def post_muhasebe_hesap(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    M.hesap_ekle(ctx.kernel, d["evrak_id"], str(d["kod"]), str(d["ad"]), actor=_actor(d))
    self._send_json(200, M.ozet(M._load(ctx.kernel, d["evrak_id"])[1]))


def post_muhasebe_yevmiye(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    entry = M.yevmiye_kaydet(ctx.kernel, d["evrak_id"], tarih=str(d["tarih"]), aciklama=str(d.get("aciklama") or ""),
                             satirlar=d.get("satirlar") or [], actor=_actor(d))
    self._send_json(200, {"madde": entry, **M.ozet(M._load(ctx.kernel, d["evrak_id"])[1])})


def post_muhasebe_ters(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    entry = M.ters_kayit(ctx.kernel, d["evrak_id"], int(d["madde_no"]), tarih=str(d["tarih"]), actor=_actor(d),
                         gerekce=str(d.get("gerekce") or ""))
    self._send_json(200, {"madde": entry, **M.ozet(M._load(ctx.kernel, d["evrak_id"])[1])})


def post_muhasebe_envanter(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    M.envanter_kaydet(ctx.kernel, d["evrak_id"], tarih=str(d["tarih"]), kalem=str(d.get("kalem") or ""),
                      miktar=d.get("miktar"), birim=str(d.get("birim") or ""), birim_fiyat=d.get("birim_fiyat"),
                      actor=_actor(d))
    self._send_json(200, M.ozet(M._load(ctx.kernel, d["evrak_id"])[1]))


def post_muhasebe_isletme(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    M.isletme_kaydet(ctx.kernel, d["evrak_id"], tarih=str(d["tarih"]), tur=str(d.get("tur") or ""),
                     aciklama=str(d.get("aciklama") or ""), tutar_=d.get("tutar"), belge=str(d.get("belge") or ""),
                     actor=_actor(d))
    self._send_json(200, M.ozet(M._load(ctx.kernel, d["evrak_id"])[1]))


GET_ROUTES = {
    "/api/gui/muhasebe": get_muhasebe,
    "/api/gui/muhasebe/export": get_muhasebe_export,
}
GET_PREFIX_ROUTES: dict[str, Any] = {}
POST_ROUTES = {
    "/api/gui/muhasebe/create": post_muhasebe_create,
    "/api/gui/muhasebe/hesap": post_muhasebe_hesap,
    "/api/gui/muhasebe/yevmiye": post_muhasebe_yevmiye,
    "/api/gui/muhasebe/ters": post_muhasebe_ters,
    "/api/gui/muhasebe/envanter": post_muhasebe_envanter,
    "/api/gui/muhasebe/isletme": post_muhasebe_isletme,
}
