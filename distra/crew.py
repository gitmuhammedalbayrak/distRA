"""The AI staff of the city: who sits at which desk, what they work on, and how they leave.

Somebody of the staff is a row in `staff_agents` (title, model, standing task), a session of kind "agent" (the desk at
which they sit) and the right to write in that room. To work on the task means that the model writes one text, which
this program lays on their desk as a new document. The model gets no tools, so nothing that somebody leaves on a desk
can make it do anything else.
"""

from __future__ import annotations

import contextlib
import itertools
import logging
import re
import threading
import time
from collections.abc import Iterator
from datetime import date
from typing import Any

from .furnishing import join_room
from .kernel import DistraKernel, KernelError, PermissionDeniedError
from .ollama_agent import OllamaError, generate_with_provider
from .ontology import NodeType, Role
from .paper import read_paper_for_actor
from .realtime import RealtimeRefused, RoomRealtimeHub
from .records import Node, StaffAgent
from .resmi.model import AYLAR, tr_lower
from .village import collect_recent_agent_outputs, load_ai_providers
from .visitors import clean_name, look_key

LOGGER = logging.getLogger("distra.crew")

LONGEST_TASK = 900.0  # seconds: a small computer without a graphics card needs minutes for a page
OWN_COMPUTER = "http://127.0.0.1:11434"
STRANGER = "@"  # nobody is called that (`visitors.clean_name`): what this name may read, every visitor may read
DAYS = ("Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar")
# The parts of a form that nobody would read out.
NOT_WRITTEN = frozenset("""
    schema doc_kind id key type kind level align page_no page_kind default_page_kind page_size paper_size ruling binding
    setup format updated_by default_columns suggestions digest
""".split())

# Rights, documents and the voice in a room belong to a name. These are people; the staff never gets one of their names.
PEOPLE = """
    SELECT actor FROM sessions WHERE actor_kind != 'agent'
    UNION SELECT actor FROM visitors
    UNION SELECT owner FROM nodes WHERE node_type IN ('ulke', 'arazi', 'beylik')
"""
# Somebody new does not get that of other staff either. That of former staff is free again.
IN_USE = PEOPLE + """
    UNION SELECT name FROM staff_agents
    UNION SELECT actor FROM sessions WHERE status = 'active'
    UNION SELECT actor FROM grants
    UNION SELECT owner FROM nodes WHERE node_type IN ('saray', 'bina', 'kat', 'oda')
"""
# The staff, and who has only ever been one of them: version 1.3 left their rights behind when they were dismissed.
NO_PEOPLE = """
    SELECT name FROM staff_agents
    UNION SELECT actor FROM sessions GROUP BY actor HAVING min(actor_kind = 'agent')
"""

# A model on this computer needs all of its memory: one task after the other.
_LOCAL_MODEL = threading.Lock()


# ---------------------------------------------------------------------------------------------------- desks and rights
def roster(hub: RoomRealtimeHub, kernel: DistraKernel) -> list[dict[str, Any]]:
    """Everybody with a standing task: where they sit, whether they work right now, and how the last time ended."""
    places = {name: (room_id, desk_id) for name, room_id, desk_id in _seats(kernel)}
    crew = []
    for staff in kernel.list_staff_agents():
        room_id, desk_id = places.get(staff.name, (None, None))
        crew.append({**staff.to_dict(), "room_id": room_id, "desk_id": desk_id, "working": hub.is_working(staff.name),
                     "last": hub.task_results.get(staff.name)})
    return crew


def _seats(kernel: DistraKernel) -> list[tuple[str, str, str | None]]:
    """Name, room and desk of all of the AI staff who are in a room."""
    return [(person.actor, room_id, person.masa_id) for room_id, people in kernel.list_live_presence().items()
            for person in people if person.actor_kind == "agent"]


def _place_of(kernel: DistraKernel, name: str) -> tuple[Node, str] | None:
    """Room and name of the desk: where they sit, otherwise what was noted about them."""
    for actor, room_id, desk_id in _seats(kernel):
        if actor == name and desk_id is not None:
            return kernel.get_node(room_id), kernel.get_node(desk_id).name
    known = next((staff for staff in kernel.list_staff_agents() if staff.name == name), None)
    return (kernel.resolve_path(known.oda_path), known.masa_name) if known is not None else None


def hire(hub: RoomRealtimeHub, kernel: DistraKernel, *, by: str, name: str, desk_id: str, **about: str) -> StaffAgent:
    """Somebody new begins at a desk where nobody of the staff works yet."""
    name = clean_name(name)
    if len(name) < 2:
        raise ValueError("Ad en az iki harf olmalıdır.")
    desk = kernel.get_node(desk_id)
    if desk.node_type != NodeType.MASA or desk.parent_id is None:
        raise ValueError("Personel yalnızca bir masaya alınabilir.")
    room = kernel.get_node(desk.parent_id)
    with kernel._tx():
        _require_free_name(kernel, name, IN_USE)
        for actor, _, at in _seats(kernel):
            if at == desk.id:
                raise RealtimeRefused(409, f"Bu masada artık {actor} çalışıyor.", reason="taken")
        staff = _employ(kernel, by, name, room, desk.name, **about)
    hub.presence_changed(kernel, name)
    return staff


def _require_free_name(kernel: DistraKernel, name: str, taken: str) -> None:
    if look_key(name) in {look_key(row[0]) for row in kernel._connect_readonly().execute(taken)}:
        raise ValueError(f"“{name}” adında biri zaten var. Başka bir ad seçin.")


def save(hub: RoomRealtimeHub, kernel: DistraKernel, *, by: str, name: str, room: Node | None = None,
         desk_name: str = "main", **about: str) -> StaffAgent:
    """Another task for somebody, who sits down in `room` (None: stays at their desk). They may be new as well."""
    name = name.strip()
    if room is None:
        place = _place_of(kernel, name)
        if place is None:
            raise KernelError(f"'{name}' adında bir personel yok.")
        room, desk_name = place
    new_desk = kernel.get_child_by_name(room.id, desk_name, NodeType.MASA) is None
    with kernel._tx():
        staff = _employ(kernel, by, name, room, desk_name, **about)
    if new_desk:
        hub.publish_layout(kernel, room.id)
    hub.presence_changed(kernel, name)
    return staff


def _employ(kernel: DistraKernel, by: str, name: str, room: Node, desk_name: str, *, title: str, task: str,
            model: str = "", ollama_url: str = "") -> StaffAgent:
    title, task = " ".join(title.split()) or name, task.strip()
    if not task:
        raise ValueError("Bir görev yazın.")
    if len(title) > 80 or len(task) > 4000 or len(model) > 200:
        raise ValueError("Unvan, görev ya da model adı çok uzun.")
    _sit_down(kernel, by, name, room, desk_name)
    return kernel.save_staff_agent(
        name=name, title=title, model=model, ollama_url=ollama_url or OWN_COMPUTER, task_prompt=task,
        oda_path=kernel.format_path(room.id), masa_name=desk_name, by_actor=by)


def _sit_down(kernel: DistraKernel, by: str, name: str, room: Node, desk_name: str) -> None:
    """At this desk, and nowhere else, with the right to write there."""
    if all(staff.name != name for staff in kernel.list_staff_agents()):  # who has worked here before keeps the name
        _require_free_name(kernel, name, PEOPLE)
    if kernel.strict_acl:
        kernel.require_write_access(by, room.id)
    if kernel.effective_role(name, room.id) in (None, Role.ZIYARETCI):
        kernel.grant_access(room.id, name, Role.ESYA_SAHIBI, by_actor=by)
    join_room(kernel, room.id, actor=name, actor_kind="agent", masa_name=desk_name, by=by)
    for actor, other, _ in _seats(kernel):
        if actor == name and other != room.id:
            kernel.leave_room(other, name)


def follow_desk(kernel: DistraKernel, desk_id: str, *, by: str) -> list[str]:
    """A desk has been carried to another room: whoever works at it comes along. Returns their names."""
    desk = kernel.get_node(desk_id)
    room = kernel.get_node(str(desk.parent_id))
    names = [name for name, room_id, at in _seats(kernel) if at == desk.id and room_id != room.id]
    for name in names:
        _sit_down(kernel, by, name, room, desk.name)
        with kernel._tx() as conn:
            conn.execute("UPDATE staff_agents SET oda_path = ?, masa_name = ? WHERE name = ?", (kernel.format_path(room.id), desk.name, name))
    return names


def dismiss(hub: RoomRealtimeHub, kernel: DistraKernel, name: str, *, by: str) -> bool:
    """They leave the city with all their rights. What they have written stays on the desk."""
    rooms = [room_id for actor, room_id, _ in _seats(kernel) if actor == name]
    if not rooms:
        with contextlib.suppress(KernelError):  # their room is gone as well
            if place := _place_of(kernel, name):
                rooms = [place[0].id]
    with kernel._tx() as conn:
        for room_id in rooms:
            if kernel.strict_acl:
                kernel.require_write_access(by, room_id)
            kernel.leave_room(room_id, name)
        gone = kernel.delete_staff_agent(name, by_actor=by) or bool(rooms)
        namesake = conn.execute("SELECT 1 FROM sessions WHERE actor = ? AND actor_kind != 'agent'", (name,)).fetchone()
        if gone and namesake is None:  # the rights of a person with the same name are their own
            conn.execute("DELETE FROM grants WHERE actor = ?", (name,))
    hub.end_work(name)
    hub.task_results.pop(name, None)
    hub.presence_changed(kernel, name)
    return gone


# --------------------------------------------------------------------------------------------------- the standing task
def start_task(hub: RoomRealtimeHub, kernel: DistraKernel, name: str, *, by: str) -> threading.Thread:
    """They begin with their task, in a thread of its own. `hub.task_results` tells afterwards how it ended."""
    staff, place = kernel.get_staff_agent(name), _place_of(kernel, name)
    assert place is not None
    room, desk_name = place
    if kernel.strict_acl:
        kernel.require_write_access(by, room.id)
    if not hub.begin_work(room.id, name):
        raise RealtimeRefused(409, f"{name} zaten çalışıyor.", reason="working")
    try:
        hub.task_results.pop(name, None)
        _sit_down(kernel, by, name, room, desk_name)
        hub.presence_changed(kernel, name)
        thread = threading.Thread(target=_work, args=(hub, kernel, staff, room, desk_name), name="distra-task", daemon=True)
        thread.start()
    except BaseException:
        hub.end_work(name)
        raise
    return thread


def _work(hub: RoomRealtimeHub, kernel: DistraKernel, staff: StaffAgent, room: Node, desk_name: str) -> None:
    says = "Görevimi şimdi yapamadım, bir sorun çıktı. Kusura bakmayın."
    result: dict[str, Any] = {"ok": False, "reason": "Beklenmeyen bir sorun çıktı."}
    try:
        desk = kernel.get_child_by_name(room.id, desk_name, NodeType.MASA)
        if desk is None:
            raise KernelError("Masa artık yerinde değil.")
        readers = readers_of(kernel, desk.id)
        name, text = document_from(_ask_model(kernel, staff, room, desk, readers), f"{staff.title} raporu")
        if not text:
            raise OllamaError("Model boş bir yanıt verdi.")
        room = kernel.get_node(str(kernel.get_node(desk.id).parent_id))  # somebody may have carried it away
        if STRANGER not in readers and readers_of(kernel, desk.id) - readers:  # what has gone into it may be closed to them
            raise KernelError("Bu masadaki belgeleri artık başka kişiler de okuyabiliyor. Görevi yeniden başlatın.")
        if _is_employed(kernel, staff):
            paper = kernel.write_evrak(desk.id, _free_document_name(kernel, desk.id, name), text, owner=staff.name)
            hub.publish_layout(kernel, room.id)
            result, says = {"ok": True, "document": {"id": paper.id, "name": paper.name}}, f"“{paper.name}” hazır, masamda duruyor."
    except OllamaError as exc:
        result["reason"], says = str(exc), "Görevimi şimdi yapamadım, modelim yanıt vermedi. Kusura bakmayın."
    except KernelError as exc:
        result["reason"] = str(exc)
    except Exception:
        LOGGER.exception("The task of %s failed", staff.name)
    try:
        if _is_employed(kernel, staff):  # otherwise they left in the meantime, and nobody waits for the result
            hub.task_results[staff.name] = {**result, "at": int(time.time() * 1000)}
            hub.end_work(staff.name)
            with contextlib.suppress(PermissionDeniedError):  # muted
                hub.publish_chat(kernel, room.id, staff.name, says, ttl_ms=9000, kind="agent")
    finally:
        kernel.release()


def _is_employed(kernel: DistraKernel, staff: StaffAgent) -> bool:
    """Still there, and not somebody new with the same name."""
    return any(row.id == staff.id for row in kernel.list_staff_agents())


def model_of(kernel: DistraKernel, staff: StaffAgent | None) -> dict[str, Any]:
    """Which model speaks for this person, as arguments of `generate_with_provider`."""
    providers = load_ai_providers(kernel.root_dir, mask_keys=False)
    provider = providers["active_provider"]
    config = providers[provider]
    model, url = config.get("model", ""), config.get("url", OWN_COMPUTER)
    if staff is not None and provider == "ollama":  # only here everybody has a model of their own
        model, url = staff.model or model, staff.ollama_url if staff.ollama_url != OWN_COMPUTER else url
    return {"provider": provider, "model": model, "api_key": config.get("api_key", ""), "ollama_url": url}


def _ask_model(kernel: DistraKernel, staff: StaffAgent, room: Node, desk: Node, readers: set[str]) -> str:
    model, today = model_of(kernel, staff), date.today()
    with _LOCAL_MODEL if model["provider"] == "ollama" else contextlib.nullcontext():
        if not _is_employed(kernel, staff):  # they left before it was their turn
            raise KernelError(f"{staff.name} artık burada çalışmıyor.")
        return generate_with_provider(
            **model,
            prompt="\n\n".join([
                f"Bugün {today.day} {AYLAR[today.month - 1]} {today.year}, {DAYS[today.weekday()]}.",
                *_what_they_know(kernel, staff, desk, readers),
                f"Görevin: {staff.task_prompt}",
            ]),
            system_prompt=(
                f"Sen {staff.name} adlı yapay zekâ personelisin. Unvanın: {staff.title}. Çalıştığın yer: "
                f"{room.name.replace('-', ' ')}. Görevin için tek bir belge yazarsın: ilk satırı belgenin kısa adıdır, "
                "altında metni durur. Selamlama ve açıklama ekleme; yıldız ya da kare gibi biçim işaretleri kullanma. "
                "Açık ve kısa Türkçe yaz. Yalnızca verilen bilgilere dayan, sayı ya da olay uydurma; bir bilgi eksikse "
                "eksik olduğunu yaz."
            ),
            timeout=LONGEST_TASK,
        )


def readers_of(kernel: DistraKernel, place_id: str) -> set[str]:
    """Who may get to know what lies in a place or is said there: every stranger, or who is invited or has got a right to it.

    In a strict world its owners as well; in any other everybody at home may read everything anyway. Who is there at the
    moment does not matter, because papers and talk stay for those who come later.
    """
    if kernel.can_read(STRANGER, place_id):
        return {STRANGER}
    names = set((kernel.get_public_profile(place_id) or {}).get("invited_actors") or ())
    for place in kernel.get_ancestors(place_id):
        names |= {grant.actor for grant in kernel.list_grants(place.id)} | ({place.owner} if kernel.strict_acl else set())
    names -= {row[0] for row in kernel._connect_readonly().execute(NO_PEOPLE)}
    return {name for name in names if not name.startswith("ajan-") and kernel.can_read(name, place_id)}


def _what_they_know(kernel: DistraKernel, staff: StaffAgent, desk: Node, readers: set[str]) -> list[str]:
    """What lies on their desk and what the others wrote, short enough for a small model.

    Into the document goes only what all its `readers` may read, and in a strict world also whoever writes it.
    """
    eyes = readers | ({staff.name} if kernel.strict_acl else set())
    papers = [f"- {paper.name} (yazan: {paper.owner}): {_words_of(kernel, paper)[:500]}"
              for paper in _papers(kernel, desk.id)
              if paper.owner != staff.name and all(kernel.can_read(name, paper.id) for name in eyes)]
    reports = [f"- {report['owner']}, {report['name']}: {' '.join(report['content'].split())[:250]}"
               for report in collect_recent_agent_outputs(kernel, limit=12, readers=eyes) if report["owner"] != staff.name]
    return [
        "Masandaki belgeler:\n" + ("\n".join(papers[:4]) or "Masanda belge yok."),
        *(["Ekip arkadaşlarının son raporları:\n" + "\n".join(reports[:4])] if reports else []),
    ]


def _papers(kernel: DistraKernel, node_id: str) -> list[Node]:
    """All documents on a desk and in its folders, the newest first."""
    found: list[Node] = []
    for child in kernel.list_children(node_id):
        found += [child] if child.node_type == NodeType.EVRAK else _papers(kernel, child.id)
    return sorted(found, key=lambda node: node.created_at, reverse=True)


def _words_of(kernel: DistraKernel, paper: Node) -> str:
    """The text of a document; of a form only what is written on it, and of a sealed envelope nothing."""
    form = read_paper_for_actor(kernel, paper.id, actor=STRANGER)
    return " ".join((kernel.read_evrak(paper.id) if form is None else " ".join(_written(form))).split())


def _written(value: Any) -> Iterator[str]:
    if isinstance(value, dict):
        for key, part in value.items():
            twice = key == "fields" and "blocks" in value
            if not (twice or key in NOT_WRITTEN or key.endswith(("_id", "_at"))):
                yield from _written(part)
    elif isinstance(value, list):
        for part in value:
            yield from _written(part)
    elif isinstance(value, (str, int, float)) and not isinstance(value, bool):
        yield str(value)


def document_from(answer: str, title: str) -> tuple[str, str]:
    """Name and text of the document. Models decorate what they write; on paper the marks are only in the way."""
    text = re.sub(r"<think>.*?</think>", "", answer, flags=re.DOTALL)
    text = re.sub(r"^[ \t]*(#{1,6}[ \t]+|```.*$|[-*_]{3,}[ \t]*$)|\*\*", "", text, flags=re.MULTILINE)
    text = re.sub(r"^([ \t]*)[*•][ \t]+", r"\1- ", text, flags=re.MULTILINE).strip()
    first, _, rest = text.partition("\n")
    if rest.strip() and re.match(r"(tabii|elbette|işte|merhaba|tamam)\b", tr_lower(first)):  # talk before the document
        text = rest.strip()
        first, _, rest = text.partition("\n")
    name = re.sub(r"^(başlık|belge adı|belgenin adı|konu)\s*:", "", first.strip(), flags=re.IGNORECASE)
    name = " ".join(name.replace("/", "-").strip(" \"'“”.,:;-").split())
    if not rest.strip() or not 3 <= len(name) <= 60 or re.match(r"(\d+[.)]|-)\s", first):
        return title.replace("/", "-"), text
    return name, rest.strip()


def _free_document_name(kernel: DistraKernel, desk_id: str, name: str) -> str:
    """Nothing on the desk is overwritten: the second "Günlük özet" is called "Günlük özet (2)"."""
    there = {child.name for child in kernel.list_children(desk_id)}
    return next(n for n in itertools.chain([name], (f"{name} ({i})" for i in itertools.count(2))) if n not in there)
