"""Questions to the AI staff: in private, or aloud in a room, where question and answer are part of the talk."""

from __future__ import annotations

import re
from typing import Any

from .crew import STRANGER, model_of, readers_of
from .kernel import DistraKernel
from .medicavet_city import handle_assistant_mail_command
from .ollama_agent import OllamaError, generate_with_provider
from .ontology import Role
from .realtime import RealtimeRefused, RoomRealtimeHub
from .realtime_api import Person, _text, say
from .village import collect_recent_agent_outputs

LONGEST_ANSWER = 130.0  # seconds; no provider is waited for longer
OPEN_ROOM = (" Bu odaya yabancılar da girip konuşulanları okuyabilir; bu yüzden sana yalnızca herkese açık raporlar verildi. "
             "Sorunun yanıtı raporlarda yoksa bunu sana baş başa sormasını öner.")


def agent_chat(hub: RoomRealtimeHub, kernel: DistraKernel, who: Person, body: dict[str, Any]) -> dict[str, Any]:
    """Answer a question. With `room_id` everybody in that room hears it, and what the agent says.

    Into an answer goes only what all may read who get to know it: in private whoever asks, in a room everybody who may
    enter it. Visitors reach only agents in rooms open to them, and share a small number of questions, because the city
    pays for the model.
    """
    agent = _text(body, "agent") or "Asistan Ajan"
    question = _text(body, "question", 4000) or "Diğer ajanlar ne yapıyor?"
    room_id = _text(body, "room_id")
    guest = who.kind == "visitor"
    people = kernel.list_live_presence()
    if room_id or guest:
        rooms = [room for room, here in people.items() if any(p.actor == agent and p.actor_kind == "agent" for p in here)]
        if not (room_id in rooms if room_id else any(kernel.can_read(who.actor, room) for room in rooms)):
            raise RealtimeRefused(404, f"'{agent}' şu anda burada değil.", reason="absent")
    if room_id:
        hub.require_here(kernel, room_id, who.actor)
        hub.require_unmuted(kernel, room_id, agent)
    if guest and not hub.allow("ask", "@visitors"):
        raise RealtimeRefused(429, f"'{agent}' şu anda çok meşgul, birazdan yeniden sorun.", reason="rate")
    if not guest and agent in ("Asistan Ajan", "Asistan"):
        mail_reply = handle_assistant_mail_command(kernel, question, actor=agent)
        if mail_reply is not None:
            if room_id:
                say(hub, kernel, who, room_id, question, client_id=_text(body, "client_id"))
                hub.publish_chat(kernel, room_id, agent, mail_reply, ttl_ms=4000 + 60 * len(mail_reply), kind="agent")
            return {"agent": agent, "reply": mail_reply}
    talk: list[str] = []
    readers = {who.actor} if guest or kernel.strict_acl else set()  # otherwise everybody at home may read everything
    if room_id:
        readers |= readers_of(kernel, room_id) | {p.actor for p in people[room_id] if p.actor_kind == "visitor"}
        say(hub, kernel, who, room_id, question, client_id=_text(body, "client_id"))
        talk = [f"{line['actor']}: {line['text']}" for line in hub.get_chat_history(room_id)[-7:-1]]
        hub.set_typing(room_id, agent, True, seconds=LONGEST_ANSWER)
    among_us = not guest and not (room_id and any(
        kernel.effective_role(name, room_id) in (None, Role.ZIYARETCI) for name in readers))
    try:
        reply = _answer(kernel, agent, question, talk, readers, among_us=among_us,
                        hint=OPEN_ROOM if STRANGER in readers and not guest else "")
    except OllamaError as exc:
        if guest:  # the reason is the city's own business
            raise RealtimeRefused(503, f"'{agent}' şu anda yanıt veremiyor.", reason="agent_failed") from exc
        raise
    finally:
        if room_id:
            hub.set_typing(room_id, agent, False)
    if room_id:
        line = reply or "Buna şu anda bir yanıtım yok."
        hub.publish_chat(kernel, room_id, agent, line, ttl_ms=4000 + 60 * len(line), kind="agent")
    return {"agent": agent, "reply": reply}


def _answer(kernel: DistraKernel, agent: str, question: str, talk: list[str], readers: set[str], *,
            among_us: bool, hint: str) -> str:
    reports = [f"- {o['owner']} ({o['name']}): {o['content'].strip()[:260]}"
               for o in collect_recent_agent_outputs(kernel, limit=8, readers=readers)]
    staff = next((member for member in kernel.list_staff_agents() if member.name == agent), None)
    about = f" Unvanın: {staff.title}." if staff is not None else ""
    if staff is not None and among_us:  # their task is the city's own business
        about += f" Sürekli görevin: {staff.task_prompt[:600]}"
    answer = generate_with_provider(
        **model_of(kernel, staff),
        prompt="\n\n".join([
            "Ekip Arkadaşlarının Güncel Raporları:\n" + ("\n".join(reports) or "Henüz rapor yok."),
            *(["Odadaki son konuşma:\n" + "\n".join(talk)] if talk else []),
            f"Kullanıcının Sorusu: {question}",
        ]),
        system_prompt=(
            f"Sen bu şehirde çalışan '{agent}' adlı yapay zekâ personelisin.{about} "
            "Ekip arkadaşlarının gerçek güncel raporları aşağıda verilmiştir. Dosya yolu veya sahte adım UYDURMA; "
            "yalnızca bu gerçek raporlara dayanarak kısa, samimi ve net Türkçe ile yanıt ver." + hint
        ),
    )
    return re.sub(r"<think>.*?(</think>|\Z)", "", answer, flags=re.DOTALL).strip()  # some models think aloud first
