"""GUI routes for wall-mounted task boards (#28)."""

from __future__ import annotations

from typing import Any

from .. import gorev_panosu as G
from ._context import RouteContext
from .evrak import _actor, _get_json


def get_pano(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/pano?id=&actor="""
    _get_json(self, lambda q: G.pano(ctx.kernel, q["id"], actor=q.get("actor") or "egemen"))


def post_pano_kart(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, G.kart_ekle(ctx.kernel, str(d["pano_id"]), actor=_actor(d), baslik=str(d.get("baslik") or ""),
                                     sorumlu=str(d.get("sorumlu") or ""), termin=d.get("termin") or "",
                                     sutun=str(d.get("sutun") or "yapilacak")))


def post_pano_tasi(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    sira = d.get("sira")
    self._send_json(200, G.kart_tasi(ctx.kernel, str(d["pano_id"]), str(d["kart_id"]), actor=_actor(d),
                                     sutun=str(d["sutun"]), sira=None if sira is None else int(sira)))


GET_ROUTES = {"/api/gui/pano": get_pano}
GET_PREFIX_ROUTES: dict[str, Any] = {}
POST_ROUTES = {"/api/gui/pano/kart": post_pano_kart, "/api/gui/pano/tasi": post_pano_tasi}
