"""Public social spaces for distRA: Cafes, Public Libraries, Staff Offices & Moderation."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError
from .ontology import NodeType, Role
from .paper import parse_paper_doc
from .realtime import RoomRealtimeHub
from .search import fold
from .workbook import compute_workbook


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()

PUBLIC_ACCESS_MODES = ("open", "invited", "closed")
MODERATION_ACTIONS = ("mute", "unmute", "kick", "unban", "invite", "uninvite")


def _default_beylik(kernel: DistraKernel) -> Node:
    beyliks = kernel.list_nodes_by_type(NodeType.BEYLIK)
    if beyliks:
        return beyliks[0]
    world = kernel.bootstrap_world()
    return world["beylik"]


def pick_arrival_room(kernel: DistraKernel, building: Node) -> Node | None:
    """The room in which visitors of a building arrive: the entrance if it has one, else its first public room."""
    preferred = ("giris", "salon", "okuma-salonu", "ana-oda")
    rooms: list[Node] = []
    for fl in kernel.list_children(building.id, NodeType.KAT):
        for rm in kernel.list_children(fl.id, NodeType.ODA):
            if not kernel.is_staff_only_room(rm.id):
                rooms.append(rm)
    for name in preferred:
        for rm in rooms:
            if rm.name == name:
                return rm
    return rooms[0] if rooms else None


def _all_rooms_in_building(kernel: DistraKernel, building_id: str) -> list[Node]:
    rooms: list[Node] = []
    for fl in kernel.list_children(building_id, NodeType.KAT):
        rooms.extend(kernel.list_children(fl.id, NodeType.ODA))
    return rooms


def _require_venue_manager(kernel: DistraKernel, bldg: Node, actor: str) -> None:
    if not kernel.strict_acl:
        return
    if actor == bldg.owner:
        return
    if kernel.effective_role(actor, bldg.id) in (Role.EGEMEN, Role.SAHIP):
        return
    raise PermissionDeniedError(f"'{actor}' bu mekânı yönetme yetkisine sahip değil.")


def list_public_places(
    kernel: DistraKernel,
    *,
    actor: str = "",
    include_closed: bool = False,
) -> list[dict[str, Any]]:
    """The houses that `actor` may enter; `include_closed`: also those that are closed, for their owner, or all without an actor."""
    places: list[dict[str, Any]] = []
    for b in kernel.list_nodes_by_type(NodeType.BINA):
        prof = (b.metadata or {}).get("public_profile")
        if not isinstance(prof, dict):
            continue
        access = str(prof.get("access", "closed"))
        everything = include_closed and not actor
        if access == "closed":
            if not (everything or (include_closed and actor == b.owner)):
                continue
        elif access == "invited":
            invited = prof.get("invited_actors") or []
            if not (everything or actor == b.owner or actor in invited):
                continue
        if actor and actor in (prof.get("banned_actors") or []) and actor != b.owner:
            continue

        arr = pick_arrival_room(kernel, b)
        public_rooms = [
            {
                "id": rm.id,
                "name": rm.name,
                "path": kernel.format_path(rm.id),
                "staff_only": kernel.is_staff_only_room(rm.id),
            }
            for rm in _all_rooms_in_building(kernel, b.id)
            if (not kernel.is_staff_only_room(rm.id)) or (actor == b.owner)
        ]
        places.append({
            "id": b.id,
            "name": b.name,
            "path": kernel.format_path(b.id),
            "owner": b.owner,
            "kind": prof.get("kind", "public"),
            "title": prof.get("title", b.name),
            "description": prof.get("description", ""),
            "access": access,
            "single_floor": bool(prof.get("single_floor", False)),
            "invited_actors": list(prof.get("invited_actors") or []),
            "banned_actors": list(prof.get("banned_actors") or []),
            "muted_actors": list(prof.get("muted_actors") or []),
            "staff_actors": list(prof.get("staff_actors") or []),
            "arrival_room_id": arr.id if arr else None,
            "arrival_path": kernel.format_path(arr.id) if arr else kernel.format_path(b.id),
            "rooms": public_rooms,
        })
    return places


def configure_public_venue(
    kernel: DistraKernel,
    building_id: str,
    *,
    actor: str,
    access: str,
    kind: str | None = None,
    title: str | None = None,
    invited_actors: list[str] | None = None,
    description: str | None = None,
) -> Node:
    clean_access = (access or "").strip().lower()
    if clean_access not in PUBLIC_ACCESS_MODES:
        raise ValueError(f"Geçersiz erişim modu '{access}'. İzin verilenler: {', '.join(PUBLIC_ACCESS_MODES)}")
    with kernel._tx():  # noqa: SLF001
        bldg = kernel.get_node(building_id)
        if bldg.node_type not in (NodeType.BINA, NodeType.SARAY):
            raise KernelError("Yalnızca bina veya saray kamusal mekân olarak yapılandırılabilir.")
        _require_venue_manager(kernel, bldg, actor)

        existing_prof = (bldg.metadata or {}).get("public_profile")
        prof: dict[str, Any] = dict(existing_prof) if isinstance(existing_prof, dict) else {}
        prof["access"] = clean_access
        if kind is not None:
            prof["kind"] = kind
        elif "kind" not in prof:
            prof["kind"] = "public"
        if title is not None:
            prof["title"] = title
        elif "title" not in prof:
            prof["title"] = bldg.name
        if invited_actors is not None:
            prof["invited_actors"] = [str(a).strip() for a in invited_actors if str(a).strip()]
        else:
            prof.setdefault("invited_actors", [])
        if description is not None:
            prof["description"] = description
        prof.setdefault("banned_actors", [])
        prof.setdefault("muted_actors", [])
        prof.setdefault("staff_actors", [bldg.owner])

        return kernel.update_node_metadata(bldg.id, {"public_profile": prof}, actor=actor)


def _moderation(bldg: Node) -> dict[str, list[str]]:
    """Who is banned, muted or on the staff of a venue: that stays when it is set up again under the same name."""
    prof = (bldg.metadata or {}).get("public_profile") or {}
    return {
        "banned_actors": list(prof.get("banned_actors") or []),
        "muted_actors": list(prof.get("muted_actors") or []),
        "staff_actors": list(prof.get("staff_actors") or [bldg.owner]),
    }


def silenced_in(kernel: DistraKernel, actor: str) -> list[str]:
    """The houses in which this person may not speak."""
    houses = (house for kind in (NodeType.SARAY, NodeType.BINA) for house in kernel.list_nodes_by_type(kind))
    return [house.id for house in houses if actor in _moderation(house)["muted_actors"]]


def create_cafe_venue(
    kernel: DistraKernel,
    *,
    parent_id: str | None = None,
    name: str = "kafe",
    title: str = "Sosyal Kafe",
    access: str = "open",
    owner: str = "egemen",
    invited_actors: list[str] | None = None,
    description: str = "",
) -> dict[str, Any]:
    clean_access = (access or "open").strip().lower()
    if clean_access not in PUBLIC_ACCESS_MODES:
        raise ValueError(f"Geçersiz erişim modu: {access}")
    parent = kernel.get_node(parent_id) if parent_id else _default_beylik(kernel)
    if parent.node_type != NodeType.BEYLIK:
        raise KernelError("Kafe binası yalnızca bir beylik içinde oluşturulabilir.")

    with kernel._tx():  # noqa: SLF001  (somebody else may be changing the same house)
        bldg = kernel.ensure_node(NodeType.BINA, name.strip() or "kafe", owner=owner, parent_id=parent.id)
        prof = {
            "kind": "cafe",
            "title": (title or name).strip(),
            "access": clean_access,
            "single_floor": True,
            "invited_actors": [str(a).strip() for a in (invited_actors or []) if str(a).strip()],
            **_moderation(bldg),
            "description": description or "Tek katlı sosyal buluşma kafesi (giriş, salon ve personel ofisi)",
        }
        bldg = kernel.update_node_metadata(bldg.id, {"public_profile": prof}, actor=owner)

        kat = kernel.ensure_node(NodeType.KAT, "kat-1", owner=owner, parent_id=bldg.id)
        giris = kernel.ensure_node(NodeType.ODA, "giris", owner=owner, parent_id=kat.id)
        salon = kernel.ensure_node(NodeType.ODA, "salon", owner=owner, parent_id=kat.id)
        staff_office = kernel.ensure_node(NodeType.ODA, "personel-ofisi", owner=owner, parent_id=kat.id)
        staff_office = kernel.update_node_metadata(staff_office.id, {"staff_only": True}, actor=owner)

    return {
        "bina": bldg.to_dict(),
        "kat": kat.to_dict(),
        "giris": giris.to_dict(),
        "salon": salon.to_dict(),
        "personel_ofisi": staff_office.to_dict(),
        "path": kernel.format_path(bldg.id),
    }


def grant_cafe_staff(
    kernel: DistraKernel,
    building_id: str,
    target_actor: str,
    *,
    by_actor: str,
) -> dict[str, Any]:
    clean_target = (target_actor or "").strip()
    if not clean_target:
        raise ValueError("Personel aktör adı boş olamaz.")
    with kernel._tx():  # noqa: SLF001  (two managers at the same moment: nobody's entry gets lost)
        bldg = kernel.get_node(building_id)
        _require_venue_manager(kernel, bldg, by_actor)

        staff_rooms = [rm for rm in _all_rooms_in_building(kernel, bldg.id) if kernel.is_staff_only_room(rm.id)]
        if not staff_rooms:
            raise KernelError("Bu binada personel-ofisi bulunamadı.")

        grants = []
        for srm in staff_rooms:
            grants.append(kernel.grant_access(srm.id, clean_target, Role.SAHIP, by_actor=by_actor).to_dict())

        existing_prof = (bldg.metadata or {}).get("public_profile")
        prof = dict(existing_prof) if isinstance(existing_prof, dict) else {}
        staff_list = list(prof.get("staff_actors") or [])
        if clean_target not in staff_list:
            staff_list.append(clean_target)
        prof["staff_actors"] = staff_list
        kernel.update_node_metadata(bldg.id, {"public_profile": prof}, actor=by_actor)

    return {
        "building_id": bldg.id,
        "target_actor": clean_target,
        "staff_actors": staff_list,
        "grants": grants,
    }


def moderate_visitor(
    kernel: DistraKernel,
    building_id: str,
    target_actor: str,
    *,
    action: str,
    by_actor: str,
    realtime_hub: RoomRealtimeHub | None = None,
) -> dict[str, Any]:
    clean_action = (action or "").strip().lower()
    clean_target = (target_actor or "").strip()
    if clean_action not in MODERATION_ACTIONS:
        raise ValueError(f"Geçersiz moderasyon eylemi '{action}'.")
    if not clean_target:
        raise ValueError("Hedef aktör boş olamaz.")

    kicked_rooms: list[str] = []
    with kernel._tx():  # noqa: SLF001  (two managers at the same moment: no ban gets lost)
        bldg = kernel.get_node(building_id)
        _require_venue_manager(kernel, bldg, by_actor)
        if clean_target == bldg.owner and clean_action in ("mute", "kick"):
            raise PermissionDeniedError("Mekân sahibi susturulamaz veya atılamaz.")

        # A private house gets only these lists and stays private: without "access" it is no public place.
        existing_prof = (bldg.metadata or {}).get("public_profile")
        prof: dict[str, Any] = dict(existing_prof) if isinstance(existing_prof, dict) else {}
        muted = list(prof.get("muted_actors") or [])
        banned = list(prof.get("banned_actors") or [])
        invited = list(prof.get("invited_actors") or [])

        if clean_action == "mute":
            if clean_target not in muted:
                muted.append(clean_target)
        elif clean_action == "unmute":
            muted = [a for a in muted if a != clean_target]
        elif clean_action == "kick":
            if clean_target not in banned:
                banned.append(clean_target)
            for rm in _all_rooms_in_building(kernel, bldg.id):
                active_in_rm = [s for s in kernel.list_room_sessions(rm.id, active_only=True) if s.actor == clean_target]
                if active_in_rm:
                    kernel.leave_room(rm.id, clean_target)
                    kicked_rooms.append(rm.id)
        elif clean_action == "unban":
            banned = [a for a in banned if a != clean_target]
        elif clean_action == "invite":
            if clean_target not in invited:
                invited.append(clean_target)
        elif clean_action == "uninvite":
            invited = [a for a in invited if a != clean_target]

        prof["muted_actors"] = muted
        prof["banned_actors"] = banned
        prof["invited_actors"] = invited
        updated = kernel.update_node_metadata(bldg.id, {"public_profile": prof}, actor=by_actor)

    if realtime_hub is not None:
        for rm in _all_rooms_in_building(kernel, bldg.id):
            realtime_hub.broadcast_moderation(
                rm.id,
                action=clean_action,
                target_actor=clean_target,
                by_actor=by_actor,
                was_here=rm.id in kicked_rooms,
            )

    return {
        "building_id": updated.id,
        "action": clean_action,
        "target_actor": clean_target,
        "public_profile": (updated.metadata or {}).get("public_profile", {}),
        "kicked_rooms": kicked_rooms,
    }


def _collect_evrak_under(kernel: DistraKernel, parent_id: str) -> list[Node]:
    found: list[Node] = []
    for child in kernel.list_children(parent_id):
        if child.node_type == NodeType.EVRAK:
            found.append(child)
        elif child.node_type not in (NodeType.KAT, NodeType.ODA):
            found.extend(_collect_evrak_under(kernel, child.id))
        else:
            if not kernel.is_staff_only_room(child.id):
                found.extend(_collect_evrak_under(kernel, child.id))
    return found


def create_library_venue(
    kernel: DistraKernel,
    *,
    parent_id: str | None = None,
    name: str = "kutuphane",
    title: str = "Halk Kütüphanesi",
    access: str = "open",
    owner: str = "egemen",
    invited_actors: list[str] | None = None,
    description: str = "",
) -> dict[str, Any]:
    clean_access = (access or "open").strip().lower()
    if clean_access not in PUBLIC_ACCESS_MODES:
        raise ValueError(f"Geçersiz erişim modu: {access}")
    parent = kernel.get_node(parent_id) if parent_id else _default_beylik(kernel)
    if parent.node_type != NodeType.BEYLIK:
        raise KernelError("Kütüphane binası yalnızca bir beylik içinde oluşturulabilir.")

    with kernel._tx():  # noqa: SLF001  (somebody else may be changing the same house)
        bldg = kernel.ensure_node(NodeType.BINA, name.strip() or "kutuphane", owner=owner, parent_id=parent.id)
        prof = {
            "kind": "library",
            "title": (title or name).strip(),
            "access": clean_access,
            "single_floor": False,
            "invited_actors": [str(a).strip() for a in (invited_actors or []) if str(a).strip()],
            **_moderation(bldg),
            "description": description or "Ülkeler arası salt-okunur yayın raflı halk kütüphanesi",
        }
        bldg = kernel.update_node_metadata(bldg.id, {"public_profile": prof}, actor=owner)

        kat = kernel.ensure_node(NodeType.KAT, "kat-1", owner=owner, parent_id=bldg.id)
        read_room = kernel.ensure_node(NodeType.ODA, "okuma-salonu", owner=owner, parent_id=kat.id)
        shelf = kernel.ensure_node(NodeType.DOLAP, "yayin-raflari", owner=owner, parent_id=read_room.id)
        shelf = kernel.update_node_metadata(shelf.id, {"published_shelf": True}, actor=owner)
        folder = kernel.ensure_node(NodeType.DOSYA, "yayinlar", owner=owner, parent_id=shelf.id)

        archive_room = kernel.ensure_node(NodeType.ODA, "ozel-arsiv", owner=owner, parent_id=kat.id)
        archive_room = kernel.update_node_metadata(
            archive_room.id,
            {"staff_only": True, "private_archive": True},
            actor=owner,
        )

    return {
        "bina": bldg.to_dict(),
        "kat": kat.to_dict(),
        "okuma_salonu": read_room.to_dict(),
        "yayin_raflari": shelf.to_dict(),
        "yayinlar": folder.to_dict(),
        "ozel_arsiv": archive_room.to_dict(),
        "path": kernel.format_path(bldg.id),
    }


def _ensure_library_shelf_folder(kernel: DistraKernel, bldg: Node, *, actor: str) -> Node:
    kat = kernel.ensure_node(NodeType.KAT, "kat-1", owner=bldg.owner, parent_id=bldg.id)
    read_room = kernel.get_child_by_name(kat.id, "okuma-salonu", NodeType.ODA)
    if read_room is None:
        read_room = kernel.ensure_node(NodeType.ODA, "okuma-salonu", owner=actor, parent_id=kat.id)
    shelf = kernel.get_child_by_name(read_room.id, "yayin-raflari", NodeType.DOLAP)
    if shelf is None:
        shelf = kernel.ensure_node(NodeType.DOLAP, "yayin-raflari", owner=actor, parent_id=read_room.id)
        shelf = kernel.update_node_metadata(shelf.id, {"published_shelf": True}, actor=actor)
    folder = kernel.get_child_by_name(shelf.id, "yayinlar", NodeType.DOSYA)
    if folder is None:
        folder = kernel.ensure_node(NodeType.DOSYA, "yayinlar", owner=actor, parent_id=shelf.id)
    return folder


def _book_summary(kernel: DistraKernel, ev: Node, bldg: Node, *, include_source: bool = False) -> dict[str, Any]:
    meta = ev.metadata or {}
    prof = (bldg.metadata or {}).get("public_profile") or {}
    out: dict[str, Any] = {
        "id": ev.id,
        "name": ev.name,
        "path": kernel.format_path(ev.id),
        "building_id": bldg.id,
        "building_name": bldg.name,
        "building_title": prof.get("title", bldg.name),
        "title": meta.get("title") or ev.name,
        "author": meta.get("author") or ev.owner,
        "subject": meta.get("subject") or "",
        "published": bool(meta.get("published")),
        "read_only": True,
        "published_by": meta.get("published_by") or ev.owner,
        "published_at": meta.get("published_at") or ev.created_at,
    }
    if include_source:
        out["source_evrak_id"] = meta.get("source_evrak_id")
    return out


def publish_book(
    kernel: DistraKernel,
    library_building_id: str,
    source_evrak_id: str,
    *,
    actor: str,
    title: str | None = None,
    author: str | None = None,
    subject: str = "",
    copy_name: str | None = None,
) -> dict[str, Any]:
    bldg = kernel.get_node(library_building_id)
    _require_venue_manager(kernel, bldg, actor)
    source = kernel.get_node(source_evrak_id)
    if source.node_type != NodeType.EVRAK:
        raise KernelError("Yalnızca bir 'evrak' kütüphane rafında yayımlanabilir.")
    if kernel.strict_acl:
        kernel.require_read_access(actor, source.id)

    content = kernel.read_evrak(source.id)
    parsed = parse_paper_doc(content)
    parsed_title = parsed.get("title") if isinstance(parsed, dict) else ""
    parsed_author = parsed.get("author") if isinstance(parsed, dict) else ""
    parsed_subject = parsed.get("subject") if isinstance(parsed, dict) else ""

    clean_title = (title or "").strip() or str(parsed_title or "").strip() or source.name.rsplit(".", 1)[0]
    clean_author = (author or "").strip() or str(parsed_author or "").strip() or source.owner
    clean_subject = (subject or "").strip() or str(parsed_subject or "").strip()

    with kernel._tx():  # noqa: SLF001
        folder = _ensure_library_shelf_folder(kernel, bldg, actor=actor)
        desired_name = (copy_name or source.name).strip()
        existing_children = {c.name: c for c in kernel.list_children(folder.id, NodeType.EVRAK)}
        final_name = desired_name
        if final_name in existing_children and (existing_children[final_name].metadata or {}).get("source_evrak_id") != source.id:
            stem, dot, ext = desired_name.partition(".")
            idx = 2
            while True:
                cand = f"{stem}-{idx}.{ext}" if dot else f"{stem}-{idx}"
                if cand not in existing_children:
                    final_name = cand
                    break
                idx += 1

        pub_meta = {
            "published": True,
            "read_only": True,
            "source_evrak_id": source.id,
            "library_building_id": bldg.id,
            "title": clean_title,
            "author": clean_author,
            "subject": clean_subject,
            "published_by": actor,
            "published_at": _now_iso(),
        }
        pub_node = kernel.write_evrak(folder.id, final_name, content, owner=actor, metadata=pub_meta)
    return {
        "published": True,
        "book": _book_summary(kernel, pub_node, bldg, include_source=True),
        "source_evrak_id": source.id,
    }


def unpublish_book(
    kernel: DistraKernel,
    library_building_id: str,
    published_evrak_id: str,
    *,
    actor: str,
) -> dict[str, Any]:
    bldg = kernel.get_node(library_building_id)
    _require_venue_manager(kernel, bldg, actor)
    pub = kernel.get_node(published_evrak_id)
    if pub.node_type != NodeType.EVRAK or not (pub.metadata or {}).get("published"):
        raise KernelError("Belirtilen düğüm yayımlanmış bir kütüphane kopyası değil.")
    parent_bldg = kernel.find_parent_building(pub.id)
    if parent_bldg is None or parent_bldg.id != bldg.id:
        raise KernelError("Bu yayımlanmış kopya belirtilen kütüphane binasına ait değil.")

    source_id = (pub.metadata or {}).get("source_evrak_id")
    deleted = kernel.delete_node(pub.id, actor=actor)
    return {
        "unpublished": True,
        "published_evrak_id": published_evrak_id,
        "source_evrak_id": source_id,
        "deleted": deleted,
    }


def search_library_books(
    kernel: DistraKernel,
    *,
    building_id: str | None = None,
    query: str = "",
    title: str = "",
    author: str = "",
    subject: str = "",
    actor: str = "",
) -> list[dict[str, Any]]:
    visible_places = list_public_places(kernel, actor=actor, include_closed=False)
    allowed_ids = [p["id"] for p in visible_places if p.get("kind") == "library"]
    if building_id:
        if building_id not in allowed_ids:
            bldg = kernel.get_node(building_id)
            prof = (bldg.metadata or {}).get("public_profile") or {}
            if prof.get("kind") != "library" or (actor != bldg.owner):
                return []
            target_bldgs = [bldg]
        else:
            target_bldgs = [kernel.get_node(building_id)]
    else:
        target_bldgs = [kernel.get_node(bid) for bid in allowed_ids]

    wanted = [(fold(text or ""), fields) for text, fields in (
        (title, ("title",)), (author, ("author",)), (subject, ("subject",)), (query, ("title", "author", "subject", "name")),
    )]
    results: list[dict[str, Any]] = []
    for bldg in target_bldgs:
        for rm in _all_rooms_in_building(kernel, bldg.id):
            if kernel.is_staff_only_room(rm.id):
                continue
            for ev in _collect_evrak_under(kernel, rm.id):
                meta = ev.metadata or {}
                if not meta.get("published"):
                    continue
                summary = _book_summary(kernel, ev, bldg, include_source=(actor == bldg.owner))
                if all(any(text in fold(str(summary[field])) for field in fields) for text, fields in wanted):
                    results.append(summary)
    return results


def read_published_book(
    kernel: DistraKernel,
    evrak_id: str,
    *,
    actor: str = "",
) -> dict[str, Any]:
    if not kernel.has_node(evrak_id):
        raise KernelError("Aradığınız kitap artık rafta değil.")
    ev = kernel.get_node(evrak_id)
    if ev.node_type != NodeType.EVRAK:
        raise KernelError("Yalnızca evrak okunabilir.")
    if not (ev.metadata or {}).get("published") or kernel.is_staff_only_room(ev.id):
        raise PermissionDeniedError("Bu evrak yalnızca kütüphanede yayımlanmış eserler arasından okunabilir.")

    bldg = kernel.find_parent_building(ev.id)
    if bldg is None:
        raise PermissionDeniedError("Eser kamusal bir kütüphaneye ait değil.")
    prof = (bldg.metadata or {}).get("public_profile") or {}
    access = str(prof.get("access", "closed"))
    if actor != bldg.owner:
        if actor and actor in (prof.get("banned_actors") or []):
            raise PermissionDeniedError(f"'{actor}' bu kütüphaneden yasaklı.")
        if access == "closed":
            raise PermissionDeniedError("Bu kütüphane şu anda ziyarete kapalı.")
        if access == "invited" and actor not in (prof.get("invited_actors") or []):
            raise PermissionDeniedError("Bu kütüphane yalnızca davetli ziyaretçilere açık.")
    if kernel.strict_acl:
        kernel.require_read_access(actor, ev.id)

    content = kernel.read_evrak(ev.id)
    paper = parse_paper_doc(content)
    return {
        "book": _book_summary(kernel, ev, bldg, include_source=(actor == bldg.owner)),
        "content": content,
        "paper": compute_workbook(paper) if paper and paper.get("doc_kind") == "workbook" else paper,
        "read_only": True,
    }

