"""GUI routes for official correspondence (#56-#59)."""

from __future__ import annotations

from typing import Any

from .. import resmi
from ..kernel import KernelError, PermissionDeniedError
from ..ontology import OntologyError
from ..resmi import akis, kayit
from ..resmi.belge import load
from ._context import RouteContext
from .evrak import _actor, _get_json, _query, _send_file


def get_resmi_settings(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/resmi/ayarlar"""
    _get_json(self, lambda q: {"ayarlar": resmi.load_settings(ctx.kernel), "turler": resmi.tur_listesi()})


def get_resmi_belge(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/resmi/belge?evrak_id= : fields as printed, rule findings and who acts next."""
    def build(q: dict[str, str]) -> dict[str, Any]:
        _, doc = load(ctx.kernel, q["evrak_id"])
        return {"resmi": resmi.effective(doc), "bulgular": resmi.lint(resmi.effective(doc)),
                "siradaki": akis.siradaki(doc), "kilitli": bool((doc.get("flow") or {}).get("locked")),
                "gunluk": akis.islem_gunlugu(ctx.kernel, q["evrak_id"])}
    _get_json(self, build)


def get_resmi_pdf(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/resmi/pdf?evrak_id=&nusha=muhatap|idare"""
    q = _query(self)
    try:
        body, _ = resmi.pdf(ctx.kernel, q["evrak_id"], nusha=q.get("nusha", "muhatap"))
        node = ctx.kernel.get_node(q["evrak_id"])
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
        return
    except (KernelError, OntologyError, KeyError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
        return
    _send_file(self, body, "application/pdf", node.name, "pdf")


def get_resmi_defter(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/resmi/defter?yon=gelen|giden"""
    _get_json(self, lambda q: {"kayitlar": kayit.defter(ctx.kernel, q.get("yon", "giden"))})


def get_resmi_sure(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/resmi/sure : overdue and nearly due entries."""
    _get_json(self, lambda q: {"uyarilar": kayit.sure_takibi(ctx.kernel)})


def get_resmi_dogrula(self: Any, ctx: RouteContext) -> None:
    _get_json(self, lambda q: akis.dogrula(ctx.kernel, q["evrak_id"]))


def post_resmi_settings(self: Any, ctx: RouteContext) -> None:
    self._send_json(200, {"ayarlar": resmi.save_settings(ctx.kernel, dict(ctx.data.get("ayarlar") or {}))})


def post_resmi_create(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    node, doc = resmi.create(ctx.kernel, d["parent_id"], d["name"], owner=_actor(d), fields=dict(d.get("fields") or {}))
    self._send_json(200, {"node": node.to_dict(), "paper": doc, "bulgular": resmi.lint(resmi.effective(doc))})


def post_resmi_update(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    doc = resmi.update(ctx.kernel, d["evrak_id"], actor=_actor(d), fields=dict(d.get("fields") or {}))
    self._send_json(200, {"paper": doc, "bulgular": resmi.lint(resmi.effective(doc))})


def post_resmi_sayi(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    doc = kayit.sayi_al(ctx.kernel, d["evrak_id"], actor=_actor(d), ortam=d.get("ortam", "E"),
                        dosya_plani_kodu=d.get("dosya_plani_kodu"), gonderim_yolu=d.get("gonderim_yolu", ""))
    self._send_json(200, {"paper": doc})


def post_resmi_akis(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    doc = akis.akis_baslat(ctx.kernel, d["evrak_id"], actor=_actor(d), imzaci=d["imzaci"],
                           parafcilar=list(d.get("parafcilar") or []), koordinasyon=list(d.get("koordinasyon") or []),
                           gorus=list(d.get("gorus") or []), olur_makami=d.get("olur_makami"))
    self._send_json(200, {"paper": doc, "siradaki": akis.siradaki(doc)})


_STEPS = {"paraf": akis.paraf, "koordinasyon": akis.koordine_et, "imza": akis.imzala, "gorus": akis.gorus_ver,
          "olur": akis.olur_ver}


def post_resmi_adim(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/resmi/adim {evrak_id, adim: paraf|koordinasyon|imza|gorus|olur}"""
    d = ctx.data
    step = _STEPS.get(str(d.get("adim")))
    if step is None:
        raise ValueError(f"Adım şunlardan biri olmalıdır: {', '.join(_STEPS)}")
    doc = step(ctx.kernel, d["evrak_id"], actor=_actor(d))
    self._send_json(200, {"paper": doc, "siradaki": akis.siradaki(doc)})


def post_resmi_gelen(self: Any, ctx: RouteContext) -> None:
    d = dict(ctx.data)
    actor = _actor(d)
    allowed = {"gonderen", "konu", "belge_sayisi", "belge_tarihi", "ek_sayisi", "ivedilik", "sure_gun", "talep_turu",
               "kisiye_ozel", "evrak_id", "ortam", "gonderim_yolu"}
    self._send_json(200, {"kayit": kayit.gelen_kaydet(ctx.kernel, actor=actor,
                                                      **{k: v for k, v in d.items() if k in allowed})})


def post_resmi_havale(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"havale": kayit.havale(ctx.kernel, int(d["kayit_id"]), actor=_actor(d), hedef=d["hedef"],
                                                 amac=d.get("amac", "geregi"), not_=d.get("not", ""),
                                                 hedef_parent_id=d.get("hedef_parent_id"))})


def post_resmi_defter_kur(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"defterler": kayit.defterleri_kur(ctx.kernel, d["masa_id"], actor=_actor(d))})


def post_resmi_tekit(self: Any, ctx: RouteContext) -> None:
    d = ctx.data
    self._send_json(200, {"paper": kayit.tekit_hazirla(ctx.kernel, int(d["kayit_id"]), d["parent_id"], d["name"],
                                                       actor=_actor(d))})


GET_ROUTES = {
    "/api/gui/resmi/ayarlar": get_resmi_settings,
    "/api/gui/resmi/belge": get_resmi_belge,
    "/api/gui/resmi/pdf": get_resmi_pdf,
    "/api/gui/resmi/defter": get_resmi_defter,
    "/api/gui/resmi/sure": get_resmi_sure,
    "/api/gui/resmi/dogrula": get_resmi_dogrula,
}
GET_PREFIX_ROUTES: dict[str, Any] = {}
POST_ROUTES = {
    "/api/gui/resmi/ayarlar": post_resmi_settings,
    "/api/gui/resmi/create": post_resmi_create,
    "/api/gui/resmi/update": post_resmi_update,
    "/api/gui/resmi/sayi": post_resmi_sayi,
    "/api/gui/resmi/akis": post_resmi_akis,
    "/api/gui/resmi/adim": post_resmi_adim,
    "/api/gui/resmi/gelen": post_resmi_gelen,
    "/api/gui/resmi/havale": post_resmi_havale,
    "/api/gui/resmi/defter-kur": post_resmi_defter_kur,
    "/api/gui/resmi/tekit": post_resmi_tekit,
}
