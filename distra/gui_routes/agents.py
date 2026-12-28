"""GUI routes: agents (split out of gui.py, #43)."""

from __future__ import annotations

import json
import urllib.request
from typing import Any

from .. import crew
from ..gui_common import _local_actor, run_demo_agent
from ..kernel import PermissionDeniedError
from ..medicavet_city import (
    DEFAULT_INTERVAL_SECONDS,
    MedicavetHourlyScheduler,
    collect_saray_mail,
    get_medicavet_city_status,
    import_archive_document,
    run_medicavet_hourly_cycle,
    set_mail_watch,
    setup_medicavet_city,
)
from ..medicavet_team import MEDICAVET_ROLES, ensure_medicavet_building
from ..ollama_agent import DEFAULT_GEMINI_MODEL, OllamaError, generate_with_provider, run_ollama_agent
from ..ontology import Role, parse_role
from ..village import (
    ensure_tech_village,
    load_ai_providers,
    save_ai_providers,
)
from ._context import RouteContext

_SCHEDULERS: dict[str, MedicavetHourlyScheduler] = {}


def _scheduler_for(kernel: Any) -> MedicavetHourlyScheduler:
    key = str(kernel.root_dir.resolve())
    sched = _SCHEDULERS.get(key)
    if sched is None:
        sched = MedicavetHourlyScheduler(kernel)
        _SCHEDULERS[key] = sched
    return sched


def _who_decides(ctx: RouteContext) -> str:
    """The person at this computer. During a visit the staff here stays alone, and that of the host is the host's."""
    if ctx.data.get("remote"):
        raise PermissionDeniedError("Personel ve yapay zekâ ayarları yalnızca kendi şehrinizde değiştirilebilir.")
    return str(ctx.data.get("actor") or _local_actor(ctx.kernel))


def get_models(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/models : the models of Ollama, and the provider and model that the city uses"""
    providers = load_ai_providers(ctx.kernel.root_dir)
    provider = providers["active_provider"]
    answer = {"provider": provider, "model": providers[provider].get("model", ""), "models": []}
    try:
        with urllib.request.urlopen(f"{providers['ollama']['url'].rstrip('/')}/api/tags", timeout=3.0) as resp:
            tags = json.loads(resp.read().decode("utf-8"))
        answer["models"] = [m["name"] for m in tags.get("models", [])]
    except Exception as exc:
        answer["error"] = str(exc)
    self._send_json(200, answer)


def get_ai_providers(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/ai-providers"""
    self._send_json(200, load_ai_providers(ctx.kernel.root_dir))


def get_staff(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/staff"""
    self._send_json(200, {"staff": crew.roster(ctx.hub, ctx.kernel)})


def post_run_agent(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/run-agent"""
    kernel = ctx.kernel
    res = run_demo_agent(kernel)
    self._send_json(200, res)
    return


def post_run_ollama(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/run-ollama"""
    data = ctx.data
    kernel = ctx.kernel
    cur_id = data.get("current_node_id")
    cur_path = kernel.format_path(cur_id) if cur_id else "/"
    prov_cfg = load_ai_providers(kernel.root_dir, mask_keys=False)
    provider = data.get("provider") or prov_cfg.get("active_provider", "ollama")
    if provider in ("openai", "gemini"):
        p_info = prov_cfg.get(provider, {})
        model_name = data.get("model") or p_info.get("model") or ("gpt-4o-mini" if provider == "openai" else "gemini-3.5-flash-lite")
        reply = generate_with_provider(
            provider=provider,
            model=model_name,
            prompt=data["task"],
            api_key=p_info.get("api_key", ""),
        )
        self._send_json(200, {"actor": data.get("actor", "egemen"), "model": f"{provider}:{model_name}", "trace": [{"step": 1, "type": "provider", "tool": provider, "ok": True}], "final": reply})
        return
    res = run_ollama_agent(
        kernel,
        task=data["task"],
        model=data.get("model", prov_cfg.get("ollama", {}).get("model", "qwen2.5:3b")),
        actor=data.get("actor", "egemen"),
        current_path=cur_path,
    )
    self._send_json(200, res)
    return


def post_staff(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff : `masa_id` hires somebody new for that desk; otherwise somebody gets another task, and with
    `oda_path` also another desk"""
    data, kernel, by = ctx.data, ctx.kernel, _who_decides(ctx)
    about = {"title": str(data.get("title") or ""), "task": str(data.get("task_prompt") or ""),
             "model": str(data.get("model") or ""), "ollama_url": str(data.get("ollama_url") or "")}
    if data.get("masa_id"):
        staff = crew.hire(ctx.hub, kernel, by=by, name=data["name"], desk_id=data["masa_id"], **about)
    else:
        room = kernel.resolve_path(data["oda_path"]) if data.get("oda_path") else None
        staff = crew.save(ctx.hub, kernel, by=by, name=data["name"], room=room, desk_name=data.get("masa_name") or "main",
                          **about)
    if data.get("scope_path") and data.get("role"):
        target = kernel.resolve_path(data["scope_path"])
        kernel.grant_access(target.id, staff.name, parse_role(data["role"]), by_actor=by)
    self._send_json(200, staff.to_dict())


def post_staff_delete(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff/delete"""
    by = _who_decides(ctx)
    self._send_json(200, {"deleted": crew.dismiss(ctx.hub, ctx.kernel, ctx.data["name"], by=by)})


def post_staff_run(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff/run : answers when the task is done, or at once with `background`"""
    name, by = ctx.data["name"], _who_decides(ctx)
    work = crew.start_task(ctx.hub, ctx.kernel, name, by=by)
    if ctx.data.get("background"):
        self._send_json(200, {"started": True, "name": name})
        return
    work.join()
    last = ctx.hub.task_results.get(name) or {"reason": f"{name} artık burada çalışmıyor."}
    if not last.get("ok"):
        raise OllamaError(last["reason"])
    done = f"“{last['document']['name']}” hazır."
    self._send_json(200, {"actor": name, "trace": [{"step": 1, "type": "tool", "tool": "distra_write_evrak", "ok": True},
                                                   {"step": 2, "type": "final", "content": done}], "final": done})


def post_staff_seed_medicavet(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff/seed-medicavet"""
    data, kernel, by = ctx.data, ctx.kernel, _who_decides(ctx)
    model = data.get("model", "qwen2.5:3b")
    room_paths = ensure_medicavet_building(kernel)
    saved = []
    prev_evrak = ""
    prev_brief = "İlk aşama; kalite güvence kontrolü."
    for r in MEDICAVET_ROLES:
        oda_p = room_paths[r.oda_name]
        prompt = r.task_template.format(
            oda_path=oda_p,
            masa_name=r.masa_name,
            evrak_name=r.evrak_name,
            prev_evrak_path=prev_evrak,
            prev_brief=prev_brief,
        )
        oda_node = kernel.resolve_path(oda_p)
        kernel.grant_access(oda_node.id, r.actor, Role.SAHIP, by_actor=by)
        s = crew.save(ctx.hub, kernel, by=by, name=r.actor, room=oda_node, desk_name=r.masa_name,
                      title=r.title, model=model, task=prompt)
        prev_evrak = f"{oda_p}/{r.masa_name}/{r.evrak_name}"
        saved.append(s.to_dict())
    self._send_json(200, {"seeded": saved})
    return


def post_ai_providers(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/ai-providers"""
    _who_decides(ctx)
    ctx.require_master()
    self._send_json(200, save_ai_providers(ctx.kernel.root_dir, ctx.data))


def post_village_seed(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/village/seed"""
    ctx.require_master()
    kernel = ctx.kernel
    res = ensure_tech_village(kernel)
    self._send_json(200, res)
    return


def get_medicavet_status(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/medicavet/status"""
    from ..m365_sync import load_m365_config

    status = get_medicavet_city_status(ctx.kernel)
    status["scheduler"] = _scheduler_for(ctx.kernel).status()
    status["m365"] = load_m365_config().public_status()
    self._send_json(200, status)


def post_medicavet_setup(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/setup"""
    by = _who_decides(ctx)
    ctx.require_master()
    model = str(ctx.data.get("model") or DEFAULT_GEMINI_MODEL)
    res = setup_medicavet_city(ctx.kernel, owner=by, model=model)
    self._send_json(200, res)


def post_medicavet_run_cycle(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/run-cycle"""
    by = _who_decides(ctx)
    ctx.require_master()
    res = run_medicavet_hourly_cycle(
        ctx.kernel,
        owner=by,
        provider=ctx.data.get("provider"),
        model=ctx.data.get("model"),
    )
    self._send_json(200, res)


def post_medicavet_mail_watch(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/mail-watch"""
    _who_decides(ctx)
    ctx.require_master()
    enabled = bool(ctx.data.get("enabled", True))
    state = set_mail_watch(ctx.kernel.root_dir, enabled=enabled)
    self._send_json(200, state)


def post_medicavet_mail_collect(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/mail-collect"""
    _who_decides(ctx)
    ctx.require_master()
    res = collect_saray_mail(ctx.kernel, actor=str(ctx.data.get("actor") or "Asistan Ajan"))
    self._send_json(200, res)


def post_medicavet_scheduler(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/scheduler"""
    _who_decides(ctx)
    ctx.require_master()
    sched = _scheduler_for(ctx.kernel)
    if "interval_seconds" in ctx.data and ctx.data["interval_seconds"] is not None:
        sched.interval_seconds = max(60.0, float(ctx.data["interval_seconds"] or DEFAULT_INTERVAL_SECONDS))
    if ctx.data.get("enabled"):
        sched.start()
    else:
        sched.stop()
    self._send_json(200, sched.status())


def post_medicavet_import_doc(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/import-doc"""
    by = _who_decides(ctx)
    ctx.require_master()
    res = import_archive_document(
        ctx.kernel,
        name=str(ctx.data.get("name") or ""),
        content=str(ctx.data.get("content") or ""),
        data_base64=str(ctx.data.get("data_base64") or ""),
        folder=ctx.data.get("folder") or None,
        subfolder=ctx.data.get("subfolder") or None,
        owner=by,
    )
    self._send_json(200, res)


def post_medicavet_m365_sync(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/medicavet/m365-sync"""
    from ..m365_sync import M365Error, sync_m365_to_medicavet_archive

    by = _who_decides(ctx)
    ctx.require_master()
    try:
        res = sync_m365_to_medicavet_archive(ctx.kernel, owner=by)
    except M365Error as exc:
        self._send_json(502, {"error": str(exc)})
        return
    self._send_json(200, res)


GET_ROUTES = {
    "/api/gui/ai-providers": get_ai_providers,
    "/api/gui/medicavet/status": get_medicavet_status,
    "/api/gui/models": get_models,
    "/api/gui/staff": get_staff,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/run-agent": post_run_agent,
    "/api/gui/run-ollama": post_run_ollama,
    "/api/gui/staff": post_staff,
    "/api/gui/staff/delete": post_staff_delete,
    "/api/gui/staff/run": post_staff_run,
    "/api/gui/staff/seed-medicavet": post_staff_seed_medicavet,
    "/api/gui/medicavet/setup": post_medicavet_setup,
    "/api/gui/medicavet/run-cycle": post_medicavet_run_cycle,
    "/api/gui/medicavet/mail-watch": post_medicavet_mail_watch,
    "/api/gui/medicavet/mail-collect": post_medicavet_mail_collect,
    "/api/gui/medicavet/scheduler": post_medicavet_scheduler,
    "/api/gui/medicavet/import-doc": post_medicavet_import_doc,
    "/api/gui/medicavet/m365-sync": post_medicavet_m365_sync,
    "/api/gui/ai-providers": post_ai_providers,
    "/api/gui/village/seed": post_village_seed,
}
