"""Ollama-powered autonomous AI agent loop for distRA.

Uses pure-stdlib HTTP (`urllib.request`) to talk to a local Ollama server
(`http://127.0.0.1:11434/api/chat`) with native tool-calling so a local LLM
can navigate floors/rooms, drop desks, organize binders, and write documents.
"""

from __future__ import annotations

import http.client
import json
import os
import urllib.error
import urllib.request
from typing import Any

from .kernel import DistraKernel, KernelError
from .mcp_server import DistraMCPServer
from .ontology import OntologyError

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"

SYSTEM_PROMPT = """You are an autonomous AI agent working inside distRA, a spatial OS with NO nested folders.
Hierarchy: ulke -> arazi -> beylik -> saray/bina -> kat -> oda (session) -> masa/dolap -> klasor -> dosya -> evrak.
CRITICAL: NEVER explain or simulate steps in plain text. ALWAYS invoke the provided function tools (`distra_create`, `distra_join_room`, `distra_write_evrak`, `distra_post_board`, etc.) to actually perform the work."""

OLLAMA_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "distra_ls",
            "description": "List spatial items inside a distRA path ('/' for countries).",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_join_room",
            "description": "Join a room (Oda) and sit at or create a desk (Masa).",
            "parameters": {
                "type": "object",
                "properties": {
                    "oda_path": {"type": "string"},
                    "actor": {"type": "string"},
                    "masa_name": {"type": "string"},
                    "create_masa": {"type": "boolean"},
                },
                "required": ["oda_path", "actor"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_create",
            "description": "Create a spatial node (bina, kat, oda, masa, dolap, klasor, dosya).",
            "parameters": {
                "type": "object",
                "properties": {
                    "node_type": {"type": "string"},
                    "name": {"type": "string"},
                    "parent_path": {"type": "string"},
                    "actor": {"type": "string"},
                },
                "required": ["node_type", "name", "parent_path", "actor"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_write_evrak",
            "description": "Write an Evrak document onto a Masa or inside a Dosya.",
            "parameters": {
                "type": "object",
                "properties": {
                    "parent_path": {"type": "string"},
                    "evrak_name": {"type": "string"},
                    "content": {"type": "string"},
                    "actor": {"type": "string"},
                },
                "required": ["parent_path", "evrak_name", "content", "actor"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_post_board",
            "description": "Post a note or done update on a room's shared board.",
            "parameters": {
                "type": "object",
                "properties": {
                    "oda_path": {"type": "string"},
                    "actor": {"type": "string"},
                    "kind": {"type": "string", "enum": ["note", "task", "done"]},
                    "content": {"type": "string"},
                },
                "required": ["oda_path", "actor", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_read_evrak",
            "description": "Read the text content of an existing Evrak.",
            "parameters": {
                "type": "object",
                "properties": {"evrak_path": {"type": "string"}},
                "required": ["evrak_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_read_board",
            "description": "Read notes and tasks from a room's shared board.",
            "parameters": {
                "type": "object",
                "properties": {"oda_path": {"type": "string"}},
                "required": ["oda_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_who",
            "description": "List active humans and AI agents in a room.",
            "parameters": {
                "type": "object",
                "properties": {"oda_path": {"type": "string"}},
                "required": ["oda_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_paper_read",
            "description": "Read a structured paper document (Table Notebook, Notebook, Book) with page totals and suggestions.",
            "parameters": {
                "type": "object",
                "properties": {"evrak_path": {"type": "string"}},
                "required": ["evrak_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "distra_paper_suggest",
            "description": "Leave a non-destructive margin note or cell suggestion on a paper document without modifying source cells.",
            "parameters": {
                "type": "object",
                "properties": {
                    "evrak_path": {"type": "string"},
                    "actor": {"type": "string"},
                    "page_no": {"type": "integer"},
                    "note": {"type": "string"},
                    "row_id": {"type": "string"},
                    "col_key": {"type": "string"},
                    "proposed_value": {"type": "string"},
                    "kind": {"type": "string", "enum": ["cell_suggestion", "margin_note"]},
                },
                "required": ["evrak_path", "actor", "note"],
            },
        },
    },
]


class OllamaError(RuntimeError):
    """Raised when Ollama is unreachable or returns an invalid response."""


# Refused, too slow, broken off in the middle, or not what was asked for.
NO_ANSWER = (OSError, http.client.HTTPException, ValueError)


def _compact_tree(kernel: DistraKernel, parent_id: str | None = None, prefix: str = "") -> list[str]:
    lines: list[str] = []
    for child in kernel.list_children(parent_id):
        path = f"{prefix}/{child.name}"
        lines.append(f"{path} [{child.node_type.value}]")
        lines.extend(_compact_tree(kernel, child.id, path))
    return lines


def run_ollama_agent(
    kernel: DistraKernel,
    *,
    task: str,
    model: str = "qwen2.5:7b",
    actor: str = "ollama-ajan",
    current_path: str = "/",
    ollama_url: str = "http://127.0.0.1:11434",
    max_steps: int = 12,
) -> dict[str, Any]:
    """Run a multi-step Ollama LLM agent inside `kernel` and return its step trace."""
    mcp = DistraMCPServer(kernel)
    endpoint = f"{ollama_url.rstrip('/')}/api/chat"
    tree_snapshot = "\n".join(_compact_tree(kernel)[:30]) or "(empty world)"
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                f"Aktör adın: {actor}\n"
                f"Bulunduğun konum: {current_path}\n"
                f"Mevcut mekânsal harita:\n{tree_snapshot}\n\n"
                f"Görev: {task}\n"
                "Doğrudan haritadaki tam oda yolunu (`oda_path`) kullanarak işlemi yap."
            ),
        },
    ]
    trace: list[dict[str, Any]] = []

    for step in range(1, max_steps + 1):
        payload = {
            "model": model,
            "messages": messages,
            "tools": OLLAMA_TOOLS,
            "stream": False,
            "keep_alive": "2m",
            "options": {"num_ctx": 2048, "num_predict": 220, "temperature": 0.1},
        }
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=180.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError) as exc:
            raise OllamaError(
                f"Ollama sunucusuna ulaşılamadı ({ollama_url}): {exc}. "
                "Ollama'nın kurulu ve çalışır olduğundan emin olun (`ollama serve`)."
            ) from exc

        msg = data.get("message") or {}
        messages.append(msg)
        tool_calls = msg.get("tool_calls") or []

        if not tool_calls:
            if step == 1 and not trace:
                messages.append(
                    {
                        "role": "user",
                        "content": "Metinle açıklama yapma; şimdi hemen araçları (function/tool calls) çağırarak görevi gerçekleştir.",
                    }
                )
                continue
            final_text = msg.get("content", "")
            trace.append({"step": step, "type": "final", "content": final_text})
            return {"actor": actor, "model": model, "trace": trace, "final": final_text}

        for tc in tool_calls:
            fn = tc.get("function") or {}
            tool_name = fn.get("name", "")
            raw_args = fn.get("arguments") or {}
            if isinstance(raw_args, str):
                raw_args = json.loads(raw_args)
            if "actor" in raw_args and not raw_args["actor"]:
                raw_args["actor"] = actor

            try:
                result = mcp._call_tool(tool_name, raw_args)
                ok = True
            except (KernelError, OntologyError, KeyError, ValueError) as exc:
                result = {"error": str(exc)}
                ok = False

            trace.append(
                {
                    "step": step,
                    "type": "tool",
                    "tool": tool_name,
                    "args": raw_args,
                    "ok": ok,
                    "result": result,
                }
            )
            messages.append(
                {
                    "role": "tool",
                    "content": json.dumps(result, ensure_ascii=False),
                }
            )

    return {
        "actor": actor,
        "model": model,
        "trace": trace,
        "final": "Maksimum adım sayısına ulaşıldı.",
    }


def generate_specialist_report(
    *,
    role_title: str,
    prompt: str,
    model: str = "qwen2.5:3b",
    ollama_url: str = "http://127.0.0.1:11434",
) -> str:
    """Generate a focused technical report from a local Ollama model (no tool-schema overhead)."""
    endpoint = f"{ollama_url.rstrip('/')}/api/chat"
    payload = {
        "model": model,
        "messages": [
            {
                "role": "system",
                "content": (
                    f"Sen Medicavet (İTOSB Tuzla, İstanbul merkezli GMP belgeli veteriner ilaç üreticisi) "
                    f"bünyesinde çalışan bir '{role_title}' uzmanısın. "
                    "Yalnızca Latin alfabesi ve kurumsal Türkçe (3. tekil şahıs) kullan; başka dil veya alfabe karıştırma. "
                    "Somut teknik veriler ve sayısal metrikler içeren rapor yaz; giriş cümlesi yazmadan doğrudan '1.' maddeden başla."
                ),
            },
            {"role": "user", "content": prompt},
        ],
        "stream": False,
        "keep_alive": "2m",
        "options": {
            "num_ctx": 2048,
            "num_predict": 520,
            "temperature": 0.3,
            "repeat_penalty": 1.18,
        },
    }
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError) as exc:
        raise OllamaError(f"Ollama sunucusuna ulaşılamadı ({ollama_url}): {exc}") from exc
    return (data.get("message") or {}).get("content", "").strip()


def generate_with_provider(
    *,
    provider: str,
    model: str,
    prompt: str,
    system_prompt: str = "Sen distRA mekânsal işletim sistemi içinde çalışan bir yapay zekâ asistanısın. Kısa ve net yanıt ver.",
    api_key: str = "",
    ollama_url: str = "http://127.0.0.1:11434",
    timeout: float = 120.0,
) -> str:
    """Unified pure-stdlib completion adapter for Ollama, OpenAI (ChatGPT), and Google Gemini."""
    prov = (provider or "ollama").strip().lower()
    if prov == "ollama":
        endpoint = f"{ollama_url.rstrip('/')}/api/chat"
        payload = {
            "model": model or "qwen2.5:3b",
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": prompt},
            ],
            "stream": False,
        }
        headers = {"Content-Type": "application/json"}
        req = urllib.request.Request(
            endpoint, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers=headers, method="POST"
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            return (data.get("message") or {}).get("content", "").strip()
        except NO_ANSWER as exc:
            raise OllamaError(f"Ollama hatası: {exc}") from exc

    if prov in ("openai", "chatgpt"):
        if not api_key:
            raise OllamaError("ChatGPT (OpenAI) için API anahtarı gerekli.")
        endpoint = "https://api.openai.com/v1/chat/completions"
        payload = {
            "model": model or "gpt-4o-mini",
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.3,
        }
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        }
        req = urllib.request.Request(
            endpoint, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers=headers, method="POST"
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            choices = data.get("choices") or []
            return (choices[0].get("message") or {}).get("content", "").strip() if choices else ""
        except urllib.error.HTTPError as exc:
            raise OllamaError(f"OpenAI HTTP {exc.code}: {exc.read().decode('utf-8', errors='ignore')[:180]}") from exc
        except NO_ANSWER as exc:
            raise OllamaError(f"OpenAI bağlantı hatası: {exc}") from exc

    if prov == "gemini":
        key = api_key or os.environ.get("GEMINI_API_KEY", "") or os.environ.get("GOOGLE_API_KEY", "")
        if not key:
            raise OllamaError("Gemini için API anahtarı gerekli (ai_providers.json veya GEMINI_API_KEY).")
        m = model or DEFAULT_GEMINI_MODEL
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={key}"
        payload = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.25,
                "maxOutputTokens": 2048,
            },
        }
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            cands = data.get("candidates") or []
            parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
            texts = [str(p.get("text", "")) for p in parts if isinstance(p, dict) and p.get("text") and not p.get("thought")]
            if not texts:
                texts = [str(p.get("text", "")) for p in parts if isinstance(p, dict) and p.get("text")]
            return "".join(texts).strip()
        except urllib.error.HTTPError as exc:
            raise OllamaError(f"Gemini HTTP {exc.code}: {exc.read().decode('utf-8', errors='ignore')[:180]}") from exc
        except NO_ANSWER as exc:
            raise OllamaError(f"Gemini bağlantı hatası: {exc}") from exc

    raise OllamaError(f"Desteklenmeyen AI sağlayıcısı: {provider}")
