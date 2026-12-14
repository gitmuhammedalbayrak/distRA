"""GUI routes: agents (split out of gui.py, #43)."""

from __future__ import annotations

import json
import urllib.request
from typing import Any

from ..gui_common import run_demo_agent
from ..medicavet_team import MEDICAVET_ROLES, ensure_medicavet_building
from ..ollama_agent import generate_with_provider, run_ollama_agent
from ..ontology import Role, parse_role
from ..village import (
    add_room_decor,
    collect_recent_agent_outputs,
    ensure_tech_village,
    load_ai_providers,
    save_ai_providers,
)
from ._context import RouteContext


def get_models(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/models"""
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=3.0) as resp:
            tags = json.loads(resp.read().decode("utf-8"))
        models = [m["name"] for m in tags.get("models", [])]
        self._send_json(200, {"models": models})
    except Exception as exc:
        self._send_json(200, {"models": [], "error": str(exc)})
    return


def get_staff(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/staff"""
    kernel = ctx.kernel
    self._send_json(200, {"staff": [s.to_dict() for s in kernel.list_staff_agents()]})
    return


def post_run_agent(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/run-agent"""
    kernel = ctx.kernel
    res = run_demo_agent(kernel)
    self._send_json(200, res)
    return


def post_agent_chat(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/agent-chat"""
    data = ctx.data
    kernel = ctx.kernel
    agent_name = data.get("agent", "Asistan Ajan")
    question = data.get("question", "Diğer ajanlar ne yapıyor?")
    outputs = collect_recent_agent_outputs(kernel, limit=8)
    summary_lines = [
        f"- {o['owner']} ({o['name']}): {(o.get('content') or o.get('preview') or '').strip()[:260]}"
        for o in outputs
    ]
    prov_cfg = load_ai_providers(kernel.root_dir, mask_keys=False)
    provider = prov_cfg.get("active_provider", "ollama")
    p_info = prov_cfg.get(provider, {})
    model_name = p_info.get("model") or ("qwen2.5:3b" if provider == "ollama" else "gpt-4o-mini")
    sys_msg = (
        f"Sen distRA Teknoloji Köyü içinde çalışan '{agent_name}' adlı yapay zekâ personelisın. "
        "Ekip arkadaşlarının (ajan-kg, ajan-kkl, ajan-uretim-arge, ajan-ihracat, ajan-veri, ajan-robotik, ajan-prototip) "
        "gerçek güncel raporları aşağıda verilmiştir. Dosya yolu veya sahte adım UYDURMA; yalnızca bu gerçek raporlara dayanarak "
        "kısa, samimi ve net Türkçe ile yanıt ver."
    )
    user_msg = "Ekip Arkadaşlarının Güncel Raporları:\n" + ("\n".join(summary_lines) or "Henüz rapor yok.") + f"\n\nKullanıcının Sorusu: {question}"
    reply = generate_with_provider(
        provider=provider,
        model=model_name,
        prompt=user_msg,
        system_prompt=sys_msg,
        api_key=p_info.get("api_key", ""),
        ollama_url=p_info.get("url", "http://127.0.0.1:11434"),
    )
    self._send_json(200, {"agent": agent_name, "reply": reply})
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
        model_name = data.get("model") or p_info.get("model") or ("gpt-4o-mini" if provider == "openai" else "gemini-2.5-flash")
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
    """POST /api/gui/staff"""
    data = ctx.data
    kernel = ctx.kernel
    staff = kernel.save_staff_agent(
        name=data["name"],
        title=data.get("title") or data["name"],
        model=data.get("model", "qwen2.5:1.5b"),
        ollama_url=data.get("ollama_url", "http://127.0.0.1:11434"),
        oda_path=data["oda_path"],
        masa_name=data.get("masa_name", "main"),
        task_prompt=data["task_prompt"],
    )
    if data.get("scope_path") and data.get("role"):
        target = kernel.resolve_path(data["scope_path"])
        kernel.grant_access(target.id, staff.name, parse_role(data["role"]), by_actor="egemen")
    self._send_json(200, staff.to_dict())
    return


def post_staff_delete(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff/delete"""
    data = ctx.data
    kernel = ctx.kernel
    ok = kernel.delete_staff_agent(data["name"])
    self._send_json(200, {"deleted": ok})
    return


def post_staff_run(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff/run"""
    data = ctx.data
    kernel = ctx.kernel
    staff = kernel.get_staff_agent(data["name"])
    res = run_ollama_agent(
        kernel,
        task=staff.task_prompt,
        model=staff.model,
        actor=staff.name,
        current_path=staff.oda_path,
        ollama_url=staff.ollama_url,
    )
    self._send_json(200, res)
    return


def post_staff_seed_medicavet(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/staff/seed-medicavet"""
    data = ctx.data
    kernel = ctx.kernel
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
        s = kernel.save_staff_agent(
            name=r.actor,
            title=r.title,
            model=model,
            oda_path=oda_p,
            masa_name=r.masa_name,
            task_prompt=prompt,
        )
        oda_node = kernel.resolve_path(oda_p)
        kernel.grant_access(oda_node.id, r.actor, Role.SAHIP, by_actor="egemen")
        prev_evrak = f"{oda_p}/{r.masa_name}/{r.evrak_name}"
        saved.append(s.to_dict())
    self._send_json(200, {"seeded": saved})
    return


def post_decor(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/decor"""
    data = ctx.data
    kernel = ctx.kernel
    items = add_room_decor(
        kernel.root_dir,
        data["room_id"],
        data["type"],
        x=float(data.get("x", 0.0)),
        y=float(data.get("y", 0.0)),
        z=float(data.get("z", 0.0)),
    )
    self._send_json(200, {"decor": items})
    return


def post_ai_providers(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/ai-providers"""
    data = ctx.data
    kernel = ctx.kernel
    saved_prov = save_ai_providers(kernel.root_dir, data)
    self._send_json(200, saved_prov)
    return


def post_village_seed(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/village/seed"""
    kernel = ctx.kernel
    res = ensure_tech_village(kernel)
    self._send_json(200, res)
    return


GET_ROUTES = {
    "/api/gui/models": get_models,
    "/api/gui/staff": get_staff,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/run-agent": post_run_agent,
    "/api/gui/agent-chat": post_agent_chat,
    "/api/gui/run-ollama": post_run_ollama,
    "/api/gui/staff": post_staff,
    "/api/gui/staff/delete": post_staff_delete,
    "/api/gui/staff/run": post_staff_run,
    "/api/gui/staff/seed-medicavet": post_staff_seed_medicavet,
    "/api/gui/decor": post_decor,
    "/api/gui/ai-providers": post_ai_providers,
    "/api/gui/village/seed": post_village_seed,
}
