"""Public social spaces for distRA: Cafes, Public Libraries, Staff Offices & Moderation."""

from __future__ import annotations

from typing import Any

from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError
from .ontology import NodeType, Role
from .realtime import RoomRealtimeHub

PUBLIC_ACCESS_MODES = ("open", "invited", "closed")
MODERATION_ACTIONS = ("mute", "unmute", "kick", "unban", "invite", "uninvite")


def _default_beylik(kernel: DistraKernel) -> Node:
    beyliks = kernel.list_nodes_by_type(NodeType.BEYLIK)
    if beyliks:
        return beyliks[0]
    world = kernel.bootstrap_world()
    return world["beylik"]


def _pick_arrival_room(kernel: DistraKernel, building: Node) -> Node | None:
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
    places: list[dict[str, Any]] = []
    for b in kernel.list_nodes_by_type(NodeType.BINA):
        prof = (b.metadata or {}).get("public_profile")
        if not isinstance(prof, dict):
            continue
        access = str(prof.get("access", "closed"))
        if access == "closed":
            if not (include_closed and (not actor or actor == b.owner)):
                continue
        elif access == "invited":
            invited = prof.get("invited_actors") or []
            if actor != b.owner and actor not in invited:
                continue
        if actor and actor in (prof.get("banned_actors") or []) and actor != b.owner:
            continue

        arr = _pick_arrival_room(kernel, b)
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

    bldg = kernel.ensure_node(NodeType.BINA, name.strip() or "kafe", owner=owner, parent_id=parent.id)
    prof = {
        "kind": "cafe",
        "title": (title or name).strip(),
        "access": clean_access,
        "single_floor": True,
        "invited_actors": [str(a).strip() for a in (invited_actors or []) if str(a).strip()],
        "banned_actors": [],
        "muted_actors": [],
        "staff_actors": [owner],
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

    bldg = kernel.get_node(building_id)
    _require_venue_manager(kernel, bldg, by_actor)
    if clean_target == bldg.owner and clean_action in ("mute", "kick"):
        raise PermissionDeniedError("Mekân sahibi susturulamaz veya atılamaz.")

    existing_prof = (bldg.metadata or {}).get("public_profile")
    prof: dict[str, Any] = dict(existing_prof) if isinstance(existing_prof, dict) else {
        "kind": "public",
        "title": bldg.name,
        "access": "open",
    }
    muted = list(prof.get("muted_actors") or [])
    banned = list(prof.get("banned_actors") or [])
    invited = list(prof.get("invited_actors") or [])

    kicked_rooms: list[str] = []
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
            )

    return {
        "building_id": updated.id,
        "action": clean_action,
        "target_actor": clean_target,
        "public_profile": (updated.metadata or {}).get("public_profile", {}),
        "kicked_rooms": kicked_rooms,
    }
