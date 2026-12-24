"""Building the city from inside: rooms, floors, houses, cafés and libraries, their names, and taking them down again.

Each function is one step of the user and happens completely or not at all. What is there already keeps its place: a new
room stands last in its row, and it takes its width from a wide room or makes the whole house wider. Only what stands at
a wall that moves goes along with it, and what is in the way to a new door moves aside.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from collections.abc import Set as AbstractSet
from contextlib import suppress
from itertools import chain, pairwise
from typing import Any, NamedTuple
from zlib import crc32

from .building_sites import beyond_plot
from .furnishing import NoWay, free_place, furnish, make_way, put_back, settle
from .gorev_panosu import kart_sayisi, kartlari_sil, panolar
from .kernel import DistraKernel, KernelError, Node, PermissionDeniedError
from .ontology import NodeType, Role
from .public_spaces import PUBLIC_ACCESS_MODES, create_cafe_venue, create_library_venue
from .resmi.model import tr_lower
from .spatial_layout import (
    AISLE,
    AT_WALL,
    MAX_BUILDING_WIDTH,
    MIN_ROOM_WIDTH,
    NEW_ROOM,
    ONLY_ROOM,
    aabb_overlaps,
    carry_items,
    find_places,
    get_building_floorplan,
    get_room_bounds,
    get_room_layout,
    item_aabb,
    keep_doors,
    misplaced,
    rehouse,
    save_adjustments,
    street_door,
)
from .village import all_or_nothing, decor_changes, load_decor

HALL_ROOM = 12.0          # metres; so much keeps a room that is not the last one if the house can still get wider
STREET_DOOR = 1.4         # metres; as near can the middle of the street door be to a wall
MOST_FLOORS = 6
LONGEST_NAME = 60
HOUSES = (NodeType.SARAY, NodeType.BINA)
PLACES = (*HOUSES, NodeType.KAT, NodeType.ODA)
LANDS = (NodeType.ULKE, NodeType.ARAZI, NodeType.BEYLIK)

# The rooms of a new building with their width in metres. What stands in them follows from their names: see furnishing.py.
HOUSE = {"giris": 5.0, "calisma-odasi": 7.0}
CAFE = {"giris": 5.0, "salon": 9.0, "personel-ofisi": 4.0}
LIBRARY = {"okuma-salonu": 12.0, "ozel-arsiv": 6.0}


# ------------------------------------------------------------------------------------------------- what may be built
def build(kernel: DistraKernel, kind: str, name: str, *, actor: str, parent_id: str = "", access: str = "open",
          invited: list[str] | None = None, bare: bool = False) -> dict[str, Any]:
    """Build a room (on the floor `parent_id`), a floor (on that building) or a building (in that province).

    New places have furniture that suits their names; a `bare` room or floor has only the desk that every room has. The
    answer has the ids of the new places and in `undo` what `take_down` needs to remove them while they are untouched.
    """
    with all_or_nothing(kernel):
        if kind == "oda":
            return _add_room(kernel, parent_id, name, actor, bare)
        if kind == "kat":
            return _add_floor(kernel, parent_id, name, actor, bare)
        if kind == "ilk-bina":
            return _first_house(kernel, name, actor)
        if kind in ("bina", "kafe", "kutuphane"):
            return _add_house(kernel, kind, parent_id, name, actor, access, invited or [])
    raise KernelError(f"Böyle bir yapı kurulamıyor: {kind}")


def _add_room(kernel: DistraKernel, floor_id: str, name: str, actor: str, bare: bool) -> dict[str, Any]:
    floor = _there(kernel, floor_id, "Bu kat artık yok.", NodeType.KAT)
    house = kernel.get_node(str(floor.parent_id))
    require_builder(kernel, actor, house.id)
    row = kernel.list_children(floor.id, NodeType.ODA)
    name = _free_name(name, row, "Bu katta “{}” adında bir oda zaten var.")
    room, walls, way = _next_room(kernel, house, floor, name, actor)
    if way is None:
        else_where = "yeni bir kat ekleyebilirsiniz" if len(walls.floors) < MOST_FLOORS else "yeni bir bina kurabilirsiniz"
        if walls.crowded:
            raise KernelError(f"“{walls.crowded}” odasındaki eşyalar yeni duvara ve kapıya yer bırakmıyor. Biraz yer açabilir ya da {else_where}.")
        raise KernelError(f"Bu katta yeni bir odaya yer yok. Bina en geniş halinde; {else_where}.")
    if not bare:
        furnish(kernel, room.id, actor=actor)
    made = _answer(kernel, "oda", room, house, floor, room)
    made["undo"] |= {"back_to": way.source, "along": sorted(way.along or ()), "aside": [*way.aside],
                     "moved": _moved(kernel, house.id, walls.plan)}
    return made


def _next_room(kernel: DistraKernel, house: Node, floor: Node, name: str, actor: str, desk: bool = True) -> tuple[Node, _Walls, _Way | None]:
    """A new room at the end of the floor; without a way the walls are where they were, and there is no place for it."""
    _keep_street_door(kernel, house, actor)
    walls = _Walls(kernel, house)
    room = kernel.create_node(NodeType.ODA, name, owner=actor, parent_id=floor.id, create_main_desk=desk)
    return room, walls, walls.set_first_possible(walls.for_new_room(room), actor, new=room)


def _add_floor(kernel: DistraKernel, house_id: str, name: str, actor: str, bare: bool) -> dict[str, Any]:
    house = _there(kernel, house_id, "Bu bina artık yok.", *HOUSES)
    require_builder(kernel, actor, house.id)
    floors = kernel.list_children(house.id, NodeType.KAT)
    if len(floors) >= MOST_FLOORS:
        raise KernelError(f"Bir bina en çok {MOST_FLOORS} katlı olabilir.")
    name = _free_name(name, [], "")
    plan = get_building_floorplan(kernel, house.id)
    number = len(floors) + 1
    while any(floor.name == f"kat-{number}" for floor in floors):
        number += 1
    floor = kernel.create_node(NodeType.KAT, f"kat-{number}", owner=actor, parent_id=house.id)
    room = kernel.create_node(NodeType.ODA, name, owner=actor, parent_id=floor.id)
    _save_plan(kernel, house.id, plan, plan["width"], len(floors) + 1, actor)
    aside = []
    if len(floors) == 1 and (row := kernel.list_children(floors[0].id, NodeType.ODA)):
        try:
            aside = make_way(kernel, row[-1].id, actor=actor)
        except NoWay as full:
            raise KernelError(f"“{full}” odasındaki eşyalar merdivenin kapısına yer bırakmıyor. Önce biraz yer açın.") from full
    if not bare:
        furnish(kernel, room.id, actor=actor)
    made = _answer(kernel, "kat", floor, house, floor, room)
    made["undo"] |= {"aside": aside, "moved": _moved(kernel, house.id, plan)}
    return made


def _add_house(kernel: DistraKernel, kind: str, province_id: str, name: str, actor: str, access: str,
               invited: list[str]) -> dict[str, Any]:
    province = _there(kernel, province_id, "Bu bölge artık yok.", NodeType.BEYLIK)
    require_builder(kernel, actor, province.id)
    neighbours = [node for node in kernel.list_children(province.id) if node.node_type in HOUSES]
    name = _free_name(name, neighbours, "Burada “{}” adında bir bina zaten var.")
    if access not in PUBLIC_ACCESS_MODES:
        raise KernelError("Kimlerin girebileceğini seçin.")
    if kind == "bina":
        house = kernel.create_node(NodeType.BINA, name, owner=actor, parent_id=province.id)
        floor = kernel.create_node(NodeType.KAT, "kat-1", owner=actor, parent_id=house.id)
        for room_name in HOUSE:
            kernel.create_node(NodeType.ODA, room_name, owner=actor, parent_id=floor.id, create_main_desk=room_name != "giris")
        interior = HOUSE
    else:
        found, interior = (create_cafe_venue, CAFE) if kind == "kafe" else (create_library_venue, LIBRARY)
        made = found(kernel, parent_id=province.id, name=name, title=name, access=access, owner=actor, invited_actors=invited)
        house = kernel.get_node(made["bina"]["id"])
    floor = kernel.list_children(house.id, NodeType.KAT)[0]
    rooms = kernel.list_children(floor.id, NodeType.ODA)
    kernel.update_node_metadata(house.id, {"street_door": {"room": rooms[0].id, "at": 0.5}}, actor=actor)
    for room in rooms:
        kernel.update_node_metadata(room.id, {"width": interior[room.name]}, actor=actor)
    _save_plan(kernel, house.id, get_building_floorplan(kernel, house.id), sum(interior.values()), 1, actor)
    furnish(kernel, house.id, actor=actor)
    return _answer(kernel, kind, house, house, floor, rooms[0])


def _first_house(kernel: DistraKernel, name: str, actor: str) -> dict[str, Any]:
    """The house that `distra init` makes, in a city where nothing stands yet."""
    if any(kernel.list_nodes_by_type(kind) for kind in HOUSES):
        raise KernelError("Bu şehirde artık bir bina var.")
    name = _free_name(name, [], "")
    there: dict[str, str] = {}
    parent: Node | None = None
    for word, kind in (("ulke", NodeType.ULKE), ("arazi", NodeType.ARAZI), ("beylik", NodeType.BEYLIK)):
        parent = next(iter(kernel.list_children(parent.id if parent else None, kind)), None)
        if parent is None:
            break
        require_builder(kernel, actor, parent.id)
        there[word] = parent.name
    world = kernel.bootstrap_world(**there, egemen=actor, saray=name)
    furnish(kernel, world["saray"].id, actor=actor)
    return _answer(kernel, "ilk-bina", world["saray"], world["saray"], world["kat"], world["oda"])


def _answer(kernel: DistraKernel, kind: str, node: Node, house: Node, floor: Node, room: Node) -> dict[str, Any]:
    inside = contents(kernel, node.id)
    return {
        "kind": kind, "name": node.name if node.node_type != NodeType.KAT else room.name,
        "building_id": house.id, "building_name": house.name, "floor_id": floor.id, "room_id": room.id,
        "undo": {"node_id": node.id, "untouched": _numbers(kernel, node.id, inside)},
    }


# ------------------------------------------------------------------------------------------------- names and rights
def _there(kernel: DistraKernel, node_id: str, gone: str, *types: NodeType) -> Node:
    """The node, or the message `gone` if somebody removed it in the meantime."""
    if not node_id or not kernel.has_node(node_id):
        raise KernelError(gone)
    node = kernel.get_node(node_id)
    if node.node_type not in types:
        raise KernelError(gone)
    return node


def may_build(kernel: DistraKernel, actor: str, node_id: str) -> bool:
    """Who owns a place or was made its master may build there. Write access alone is for furniture and documents."""
    return not kernel.strict_acl or kernel.effective_role(actor, node_id) in (Role.EGEMEN, Role.SAHIP)


def require_builder(kernel: DistraKernel, actor: str, node_id: str) -> None:
    if not may_build(kernel, actor, node_id):
        raise PermissionDeniedError(f"“{kernel.get_node(node_id).name}” üzerinde yapı kurma ya da değiştirme yetkiniz yok.")


def _free_name(name: str, others: list[Node], taken: str) -> str:
    """The name in a tidy form. Names that look the same on a sign ("ana-oda", "Ana Oda") count as the same."""
    def on_sign(text: str) -> str:
        return " ".join(tr_lower(text).replace("-", " ").replace("_", " ").split())

    name = " ".join("".join(c if c.isprintable() else " " for c in str(name)).split())
    if not on_sign(name):
        raise KernelError("Bir ad yazın.")
    if "/" in name:
        raise KernelError("Adın içinde “/” işareti olamaz.")
    if len(name) > LONGEST_NAME:
        raise KernelError(f"Ad en çok {LONGEST_NAME} harf olabilir.")
    if any(on_sign(other.name) == on_sign(name) for other in others):
        raise KernelError(taken.format(name))
    return name


def rename(kernel: DistraKernel, node_id: str, name: str, *, actor: str) -> dict[str, Any]:
    """Another name for a room, a floor or a house; for a café or library also the one that the network shows."""
    node = _there(kernel, node_id, "Burası artık yok.", *PLACES)
    require_builder(kernel, actor, node.id)
    alike = HOUSES if node.node_type in HOUSES else (node.node_type,)
    others = [n for n in kernel.list_children(node.parent_id) if n.node_type in alike and n.id != node.id]
    name = _free_name(name, others, "“{}” adı burada zaten kullanılıyor.")
    with kernel._tx():  # noqa: SLF001
        if node.node_type == NodeType.ODA and (house := kernel.find_parent_building(node.id)):
            _keep_street_door(kernel, house, actor)
        now = kernel.rename_node(node.id, name, actor=actor)
        profile = (now.metadata or {}).get("public_profile")  # as it is by now: somebody may just have been sent out
        if isinstance(profile, dict):
            kernel.update_node_metadata(node.id, {"public_profile": {**profile, "title": name}}, actor=actor)
    return {"node_id": node.id, "name": name, "old_name": node.name}


# ------------------------------------------------------------------------------------------------- what there is
def building_land(kernel: DistraKernel, *, actor: str) -> dict[str, Any]:
    """Where this person may build: provinces (one or more in every land) and the houses that they may change."""
    country = kernel.home_country()
    lands = [
        {"id": province.id, "land_id": land.id, "name": land.name if len(provinces) == 1 else f"{land.name} / {province.name}"}
        for land in (kernel.list_children(country.id, NodeType.ARAZI) if country else ())
        for provinces in [kernel.list_children(land.id, NodeType.BEYLIK)]
        for province in provinces if may_build(kernel, actor, province.id)
    ]
    houses = [node.id for kind in HOUSES for node in kernel.list_nodes_by_type(kind) if may_build(kernel, actor, node.id)]
    return {"lands": lands, "buildings": houses}


def house_facts(kernel: DistraKernel, house_id: str, *, actor: str) -> dict[str, Any]:
    """A house for the window in which it is changed: its floors and rooms with their contents, and who may come in."""
    house = _there(kernel, house_id, "Bu bina artık yok.", *HOUSES)
    kernel.require_read_access(actor, house.id)
    mine = may_build(kernel, actor, house.id)
    profile = (house.metadata or {}).get("public_profile")
    return {
        "building_id": house.id, "name": house.name, "may_change": mine, "floorplan": get_building_floorplan(kernel, house.id),
        "venue": {
            "kind": profile.get("kind", "public"), "access": profile["access"],
            "invited": list(profile.get("invited_actors") or []) if mine else [],
        } if isinstance(profile, dict) and "access" in profile else None,       # a private house may have lists of people only
        "inside": contents(kernel, house.id),
        "floors": [
            {"id": floor.id, "rooms": [
                {"id": room.id, "name": room.name, "inside": contents(kernel, room.id)}
                for room in kernel.list_children(floor.id, NodeType.ODA)
                if not kernel.strict_acl or kernel.can_read(actor, room.id)
            ]}
            for floor in kernel.list_children(house.id, NodeType.KAT)
        ],
    }


# ------------------------------------------------------------------------------------------------- taking down
def _all_inside(kernel: DistraKernel, node_id: str) -> list[Any]:
    """A place with everything in it: id, type and name of each."""
    return kernel._connect_readonly().execute(  # noqa: SLF001
        """
        WITH RECURSIVE sub(id, node_type, name) AS (
            SELECT id, node_type, name FROM nodes WHERE id = ?
            UNION ALL
            SELECT n.id, n.node_type, n.name FROM nodes n JOIN sub s ON n.parent_id = s.id
        )
        SELECT id, node_type, name FROM sub
        """, (node_id,)).fetchall()


def contents(kernel: DistraKernel, node_id: str) -> dict[str, Any]:
    """What is inside a room, a floor or a house, for the question whether it may go."""
    inside = _all_inside(kernel, node_id)
    of_type = {kind: [row["id"] for row in inside if row["node_type"] == kind.value] for kind in NodeType}
    rooms = set(of_type[NodeType.ODA])
    decor = sum(len(items) for room_id, items in load_decor(kernel.root_dir).items() if room_id in rooms)
    here = [person for room_id, people in kernel.list_live_presence().items() if room_id in rooms for person in people]
    staff = {person.actor for person in here if person.actor_kind == "agent"}
    for agent in kernel.list_staff_agents():
        try:
            if kernel.resolve_path(agent.oda_path).id in rooms:
                staff.add(agent.name)
        except KernelError:
            pass  # their room is gone already
    return {
        "nodes": len(inside), "decor": decor, "rooms": len(rooms), "documents": len(of_type[NodeType.EVRAK]),
        "tasks": kart_sayisi(kernel, panolar(kernel, rooms)),
        "furniture": len(of_type[NodeType.MASA]) + len(of_type[NodeType.DOLAP]) + decor,
        "people": sorted({person.actor for person in here if person.actor_kind != "agent"}), "staff": sorted(staff),
    }


def _numbers(kernel: DistraKernel, node_id: str, inside: dict[str, Any]) -> list[int]:
    """They change as soon as somebody puts something of their own into a new place, names something there or hires staff for it."""
    names = sorted(f"{node['node_type']} {node['name']}" for node in _all_inside(kernel, node_id))
    return [crc32("\n".join(names).encode()), inside["decor"], inside["tasks"], len(inside["staff"])]


def take_down(kernel: DistraKernel, node_id: str, *, actor: str, untouched: list[int] | None = None, back_to: str = "",
              along: Iterable[str] = (), aside: Iterable[dict[str, Any]] = (), moved: float | None = None) -> dict[str, Any]:
    """Remove a room, a floor or a house with everything inside; the only room of a floor takes the floor along.

    The rest comes from `build` and takes its work back: the place only goes if nothing in it has changed since
    (`untouched`), its width goes `back_to` the room or house that has given it, and so do the things that went `along`
    or `aside`. The house goes back, too, by the metres by which it was `moved` on its plot, unless it has to stay as wide
    as it is because by now others need the width.
    """
    with all_or_nothing(kernel) as conn:
        node = asked = _there(kernel, node_id, "Burası artık yok.", *PLACES)
        house = kernel.find_parent_building(node.id)
        assert house is not None
        require_builder(kernel, actor, house.id)
        inside = contents(kernel, node.id)
        if untouched is not None:
            if set(inside["people"]) - {actor}:
                raise KernelError(f"“{node.name}” içinde başkaları var.")
            if _numbers(kernel, node.id, inside) != list(untouched):
                raise KernelError(f"“{node.name}” artık ilk kurulduğu gibi değil.")
        if node.node_type == NodeType.ODA and len(kernel.list_children(node.parent_id, NodeType.ODA)) == 1:
            node = kernel.get_node(str(node.parent_id))
        floors = len(kernel.list_children(house.id, NodeType.KAT))
        if node.node_type == NodeType.KAT and floors == 1:
            raise KernelError("Bu, binanın tek odası. Yerine binayı kaldırabilirsiniz.")
        plan = get_building_floorplan(kernel, house.id)
        row, at = [], 0
        if node.node_type == NodeType.ODA:
            put_back(kernel, aside, actor=actor)
            _keep_street_door(kernel, house, actor)
            walls = _Walls(kernel, house)
            walls.set_first_possible(walls.without(node, back_to, frozenset(along)), actor)
            row = [room.id for room in kernel.list_children(node.parent_id, NodeType.ODA)]
            at = row.index(node.id)
            row.remove(node.id)
            if get_building_floorplan(kernel, house.id)["width"] == plan["width"]:
                moved = None
        elif node.node_type == NodeType.KAT:
            floors -= 1
            if floors == 1:  # with the other floor go the stairs
                put_back(kernel, aside, actor=actor)
            _save_plan(kernel, house.id, plan, plan["width"], floors, actor)
        if moved is not None and node.id != house.id:
            _put_house(kernel, house.id, plan["min_x"] - moved, floors, actor)
        kernel._audit(conn, actor, "take_down", node.id, f"{node.node_type.value}:{node.name}")  # noqa: SLF001
        _delete(kernel, node.id, actor)
        if 0 < at < len(row):  # these two are neighbours now
            with suppress(KernelError):
                make_way(kernel, row[at - 1], row[at], actor=actor)
        if row and floors > 1:
            with suppress(KernelError):
                make_way(kernel, row[-1], actor=actor)
    return {"node_id": asked.id, "name": asked.name, "building_id": house.id, **inside}


def _delete(kernel: DistraKernel, node_id: str, actor: str) -> None:
    """A place with the decor and the task boards of the rooms inside. From here on nothing may fail: tasks do not come back."""
    rooms = {room.id for room in kernel.list_nodes_by_type(NodeType.ODA, ancestor_id=node_id)}
    boards = panolar(kernel, rooms)
    with decor_changes(kernel) as decor:
        for room_id in rooms & decor.keys():
            del decor[room_id]
    kernel.delete_node(node_id, actor=actor)
    kartlari_sil(kernel, boards)


# ------------------------------------------------------------------------------------------------- the ways without the 3D view
def add_node(kernel: DistraKernel, node_type: NodeType, name: str, *, owner: str, parent_id: str | None,
             create_main_desk: bool = True) -> Node:
    """`kernel.create_node` for the 2D page, the command line and agents, with the rights of `build`.

    A room gets its place in the house as there. No house is too full: where no wall can move, all rooms of the floor get
    narrower. With a floor come the stairs, for which the house may have to move on its plot. A desk or cabinet gets a
    free place in nobody's way, if there is one.
    """
    if node_type in (*LANDS, *PLACES) and parent_id and kernel.has_node(parent_id):
        house = kernel.find_parent_building(parent_id)
        require_builder(kernel, owner, house.id if house else parent_id)
        if node_type == NodeType.ODA and house is not None and parent_id != house.id:
            with all_or_nothing(kernel):
                room, walls, way = _next_room(kernel, house, kernel.get_node(parent_id), name, owner, create_main_desk)
                if way is None and walls.set_first_possible(walls.for_new_room(room), owner) is None:
                    walls.squeeze(room, owner)
                return room
        if node_type == NodeType.KAT and house is not None:
            with all_or_nothing(kernel):
                plan = get_building_floorplan(kernel, house.id)
                floor = kernel.create_node(node_type, name, owner=owner, parent_id=parent_id)
                _save_plan(kernel, house.id, plan, plan["width"], len(kernel.list_children(house.id, NodeType.KAT)), owner)
                return floor
    if node_type in (NodeType.MASA, NodeType.DOLAP) and parent_id and kernel.has_node(parent_id) and kernel.get_node(parent_id).node_type == NodeType.ODA:
        with free_place(kernel, parent_id, actor=owner):
            return kernel.create_node(node_type, name, owner=owner, parent_id=parent_id)
    return kernel.create_node(node_type, name, owner=owner, parent_id=parent_id, create_main_desk=create_main_desk)


def rename_node(kernel: DistraKernel, node_id: str, name: str, *, actor: str) -> Node:
    """`kernel.rename_node` for them: a room, a floor or a house gets its name as in `rename`."""
    kind = kernel.get_node(node_id).node_type
    if kind in PLACES:
        rename(kernel, node_id, name, actor=actor)
        return kernel.get_node(node_id)
    if kind in LANDS:
        require_builder(kernel, actor, node_id)
    return kernel.rename_node(node_id, name, actor=actor)


def move_node(kernel: DistraKernel, node_id: str, parent_id: str, *, actor: str) -> Node:
    """`kernel.move_node` for them, with the rights at both places. What lies on a desk or cabinet goes with it.

    Who moves a room or a floor changes both houses, as if it were taken down here and built there.
    """
    node = kernel.get_node(node_id)
    for place in (node.id, parent_id):
        if node.node_type in (*LANDS, *PLACES):
            house = kernel.find_parent_building(place) if node.node_type in (NodeType.KAT, NodeType.ODA) else None
            require_builder(kernel, actor, house.id if house else place)
        elif kernel.strict_acl:
            kernel.require_write_access(actor, place)
    if parent_id != node.parent_id and node.node_type in (NodeType.ODA, NodeType.KAT):
        return _move_place(kernel, node, parent_id, actor)
    if node.node_type not in (NodeType.MASA, NodeType.DOLAP) or parent_id == node.parent_id:
        return kernel.move_node(node.id, parent_id)
    with all_or_nothing(kernel):
        keep_doors(kernel, str(node.parent_id))
        moved = rehouse(kernel, node.id, parent_id, actor=actor)
        settle(kernel, parent_id, actor=actor)
    return moved


def _move_place(kernel: DistraKernel, node: Node, parent_id: str, actor: str) -> Node:
    """A room or a floor with everything inside goes to another floor or house.

    For a room the walls move as if it had been taken down here and built there; a house gets as wide as a floor that comes.
    What does not stand well in the new measures finds another place.
    """
    here, there = kernel.find_parent_building(node.id), kernel.find_parent_building(parent_id)
    if here is None or there is None:
        return kernel.move_node(node.id, parent_id)  # it knows where a room or a floor can be
    with all_or_nothing(kernel):
        houses = {house.id: get_building_floorplan(kernel, house.id) for house in (here, there)}
        for house in (here, there):
            _keep_street_door(kernel, house, actor)
            kernel.update_node_metadata(house.id, {"floorplan": houses[house.id]}, actor=actor)
        rooms = [get_room_layout(kernel, room.id) for room in kernel.list_nodes_by_type(NodeType.ODA, ancestor_id=node.id)]
        if node.node_type == NodeType.ODA:
            if len(kernel.list_children(node.parent_id, NodeType.ODA)) > 1:
                walls = _Walls(kernel, here)
                walls.set_first_possible(walls.without(node, "", frozenset()), actor)
            walls = _Walls(kernel, there, leaving=node.id)
        elif (more := houses[here.id]["width"] - houses[there.id]["width"]) > 0:
            walls = _Walls(kernel, there)
            walls.set_first_possible(iter([_Way(houses[here.id]["width"], walls.other_floors(node, more))]), actor)
        moved = kernel.move_node(node.id, parent_id)
        if node.node_type == NodeType.ODA and walls.set_first_possible(walls.for_new_room(moved), actor) is None:
            walls.squeeze(moved, actor)
        for layout in rooms:
            _fit(kernel, layout, actor)
        for house_id in houses:
            floors, plan = kernel.list_children(house_id, NodeType.KAT), get_building_floorplan(kernel, house_id)
            _save_plan(kernel, house_id, plan, plan["width"], len(floors), actor)
            for floor in floors:
                row = [room.id for room in kernel.list_children(floor.id, NodeType.ODA)]
                doors = [*pairwise(row), *([(row[-1], None)] if row and len(floors) > 1 else [])]
                for left, right in doors:
                    with suppress(NoWay):
                        make_way(kernel, left, right, actor=actor)
    return moved


def _fit(kernel: DistraKernel, old: dict[str, Any], actor: str) -> None:
    """The right wall of a room pushes or takes along what stands there, and what has no place any more finds another one.

    old: the room with its things as it was before it got other measures.
    """
    now = get_room_bounds(kernel, old["bounds"]["room_id"])
    more = float(now["width"]) - float(old["bounds"]["width"])
    carried = (_carry_along(old, now, more, 1, _Way(0.0, {}, push=0.0))
               or _carried(old, now, more, 1, next(_goes_along(old, -abs(more), 1))))
    save_adjustments(kernel, {"nodes": carried["node_adjustments"], "decor": carried["decor_adjustments"]}, actor=actor)
    settle(kernel, now["room_id"], actor=actor)


def _at_work(kernel: DistraKernel, desk_id: str) -> bool:
    """Has somebody of the staff got their place at this desk?"""
    return any(person.masa_id == desk_id and person.actor_kind == "agent" for people in kernel.list_live_presence().values() for person in people)


def remove_node(kernel: DistraKernel, node_id: str, *, actor: str, only_empty: bool = False) -> dict[str, Any]:
    """`kernel.delete_node` for them, which leaves nothing behind; the house closes the gap of a room or floor as in `take_down`.

    only_empty: for people who take back that they have made it; not if somebody uses it already. Answers what was inside.
    """
    with all_or_nothing(kernel):
        node = kernel.get_node(node_id)
        inside = contents(kernel, node.id)
        on_top = [entry for entry in load_decor(kernel.root_dir).get(str(node.parent_id), []) if entry.get("support_id") == node.id]
        if only_empty and (inside["nodes"] > 1 or on_top or _at_work(kernel, node.id)):
            raise KernelError(f"“{node.name}” artık boş değil.")
        house = kernel.find_parent_building(node.id)
        if node.node_type in (*LANDS, *PLACES):
            require_builder(kernel, actor, house.id if house else node.id)
            if node.node_type in (NodeType.KAT, NodeType.ODA) and len(kernel.list_children(node.parent_id, node.node_type)) > 1:
                return take_down(kernel, node.id, actor=actor)
        elif node.node_type in (NodeType.MASA, NodeType.DOLAP):
            room_id = str(node.parent_id)
            keep_doors(kernel, room_id)
            stood = {room_id: get_room_layout(kernel, room_id)["items"]}
            if on_top:
                with decor_changes(kernel) as decor:
                    decor[room_id] = [entry for entry in decor[room_id] if entry.get("support_id") != node.id]
            _delete(kernel, node.id, actor)
            find_places(kernel, stood)
            return inside
        _delete(kernel, node.id, actor)
    return inside


# ------------------------------------------------------------------------------------------------- walls
class _Way(NamedTuple):
    """One way to set the walls: the width of the house and those of all rooms on the floors that change."""

    house: float
    rooms: dict[str, float]
    source: str = ""     # the room or the house that gives the width for a new room
    from_left: str = ""  # the one room whose left wall moves; everywhere else it is the right one
    push: float | None = AISLE  # a wall that comes closer pushes things to others up to this distance; None: it pushes nothing
    along: frozenset[str] | None = None  # ids of the things that go along with the walls; None: `_goes_along` finds out
    aside: tuple[dict[str, Any], ...] = ()  # what has made way for a door: see `make_way`


class _Walls:
    """The rooms of a house, floor by floor, with their widths and furniture before a room comes or goes."""

    def __init__(self, kernel: DistraKernel, house: Node, leaving: str = "") -> None:
        """leaving: a room that goes to another floor and does not count any more."""
        self.kernel, self.house = kernel, house
        self.plan = get_building_floorplan(kernel, house.id)
        decor, seen = load_decor(kernel.root_dir), {**self.plan, "room_widths": {leaving: 0.0}}
        self.floors = {floor.id: [room for room in kernel.list_children(floor.id, NodeType.ODA) if room.id != leaving]
                       for floor in kernel.list_children(house.id, NodeType.KAT)}
        rooms = [room for row in self.floors.values() for room in row]
        self.layouts = {room.id: get_room_layout(kernel, room.id, floorplan_override=seen, decor_map=decor) for room in rooms}
        self.widths = {room_id: float(layout["bounds"]["width"]) for room_id, layout in self.layouts.items()}
        self.crowded = ""  # name of the first room in which furniture left no place for a wall or a door

    def for_new_room(self, new: Node) -> Iterator[_Way]:
        """The ways to make room for `new` at the end of its floor, the best one first."""
        width = float(self.plan["width"])
        row = self._row(new)
        if not row:
            yield _Way(width, {new.id: width})
            return
        *others, last = row
        widest_first = sorted(reversed(row), key=lambda room_id: -row[room_id])

        def cut_off(keep: float, keep_last: float) -> Iterator[_Way]:
            for room_id in widest_first:
                rest = row[room_id] - NEW_ROOM
                if rest >= (keep_last if room_id == last else keep) - 0.01:
                    yield _Way(width, {**row, room_id: rest, new.id: NEW_ROOM}, source=room_id)

        yield from cut_off(HALL_ROOM, NEW_ROOM if others else ONLY_ROOM)
        more = min(NEW_ROOM, MAX_BUILDING_WIDTH - width)
        if more >= MIN_ROOM_WIDTH:
            yield _Way(width + more, {**row, new.id: more, **self.other_floors(new, more)}, source=self.house.id)
        yield from cut_off(NEW_ROOM, NEW_ROOM)

    def without(self, room: Node, back_to: str, along: frozenset[str]) -> Iterator[_Way]:
        """The ways to close the gap that `room` leaves, the best one first."""
        width = float(self.plan["width"])
        row = self._row(room)
        at = list(row).index(room.id)
        gap = row.pop(room.id)
        others = self.other_floors(room, -gap)
        narrower = _Way(width - gap, {**row, room.id: 0.0, **others}, push=None)
        if back_to == self.house.id and all(other >= MIN_ROOM_WIDTH for other in others.values()):
            yield narrower._replace(push=0.0, along=along)
        elif back_to in row:
            yield _Way(width, {**row, room.id: 0.0, back_to: row[back_to] + gap}, push=0.0, along=along)
        if width - gap >= 2 * NEW_ROOM - 0.01 and all(other >= NEW_ROOM - 0.01 for other in others.values()):
            yield narrower
        neighbour = list(row)[max(0, at - 1)]
        yield _Way(width, {**row, room.id: 0.0, neighbour: row[neighbour] + gap}, from_left="" if at else neighbour)

    def _row(self, room: Node) -> dict[str, float]:
        return {r.id: self.widths[r.id] for r in self.floors[str(room.parent_id)]}

    def other_floors(self, room: Node, more: float) -> dict[str, float]:
        """The last room of every other floor reaches to the end of the house."""
        widths = {}
        for floor_id, rooms in self.floors.items():
            if rooms and floor_id != room.parent_id:
                widths.update({r.id: self.widths[r.id] for r in rooms})
                widths[rooms[-1].id] += more
        return widths

    def set_first_possible(self, ways: Iterator[_Way], actor: str, new: Node | None = None) -> _Way | None:
        """Set the walls. For a `new` room only a way is possible in which one can walk to it."""
        for way in ways:
            carried = self._carry(way)
            if carried is None:
                continue
            adjustments, along = carried
            try:
                with all_or_nothing(self.kernel):
                    for room_id, width in way.rooms.items():
                        if width > 0:
                            self.kernel.update_node_metadata(room_id, {"width": round(width, 3)}, actor=actor)
                    self._carry_street_door(way, actor)
                    save_adjustments(self.kernel, adjustments, actor=actor)
                    _save_plan(self.kernel, self.house.id, self.plan, way.house, len(self.floors), actor)
                    aside = self._open_doors(way, new, actor) if new else ()
            except NoWay as full:
                self.crowded = self.crowded or str(full)
                continue
            return way._replace(along=along, aside=aside)
        return None

    def squeeze(self, new: Node, actor: str) -> None:
        """There is no way for `new`: all rooms of its floor get narrower, and their right walls push what stands there."""
        for room in self.floors[str(new.parent_id)]:
            _fit(self.kernel, self.layouts[room.id], actor)
        for pair in pairwise([room.id for room in self.kernel.list_children(new.parent_id, NodeType.ODA)]):
            with suppress(NoWay):
                make_way(self.kernel, *pair, actor=actor)

    def _open_doors(self, way: _Way, new: Node, actor: str) -> tuple[dict[str, Any], ...]:
        """Make way in the walls of the rooms whose size has changed, from the first one to the new one at the end."""
        row = [room.id for room in self.kernel.list_children(new.parent_id, NodeType.ODA)]
        changed = {room_id for room_id, width in way.rooms.items() if abs(width - self.widths.get(room_id, 0.0)) > 1e-6}
        return tuple(thing for pair in pairwise(row) if changed & {*pair} for thing in make_way(self.kernel, *pair, actor=actor))

    def _carry(self, way: _Way) -> tuple[dict[str, list[dict[str, Any]]], frozenset[str]] | None:
        """New places of the furniture in the rooms that get narrower or wider, and what of it goes along with a wall.

        None if a wall would stand in it.
        """
        plan = {**self.plan, "width": way.house, "room_widths": {**self.widths, **way.rooms}}
        adjustments: dict[str, list[dict[str, Any]]] = {"nodes": [], "decor": []}
        along: set[str] = set()
        for room_id, width in way.rooms.items():
            more = width - self.widths.get(room_id, width)
            if width <= 0 or abs(more) < 1e-6:
                continue
            new = get_room_bounds(self.kernel, room_id, floorplan_override=plan)
            carried = _carry_along(self.layouts[room_id], new, more, -1 if room_id == way.from_left else 1, way)
            if carried is None:
                self.crowded = self.crowded or self.kernel.get_node(room_id).name
                return None
            adjustments["nodes"] += carried["node_adjustments"]
            adjustments["decor"] += carried["decor_adjustments"]
            along |= carried["along"]
        return adjustments, frozenset(along)

    def _carry_street_door(self, way: _Way, actor: str) -> None:
        """The street door keeps its distance from the wall that stays, as long as it is inside of its room."""
        door = (self.kernel.get_node(self.house.id).metadata or {}).get("street_door") or {}
        old, new = self.widths.get(door.get("room", ""), 0.0), way.rooms.get(door.get("room", ""), 0.0)
        if new <= 0 or abs(new - old) < 1e-6:
            return
        at = float(door["at"]) * old + (new - old if door["room"] == way.from_left else 0.0)
        at = max(0.0, min(at, new - STREET_DOOR))
        self.kernel.update_node_metadata(self.house.id, {"street_door": {"room": door["room"], "at": round(at / new, 5)}}, actor=actor)


def _carry_along(old: dict[str, Any], new: dict[str, Any], more: float, side: int, way: _Way) -> dict[str, Any] | None:
    """Where the things of a room stand after its right wall (side 1) or its left one (-1) has moved outwards by `more` metres.

    None if they have no place any more. What was in a forbidden place before keeps no wall away.
    """
    before = {it["id"] for it, _ in misplaced({"bounds": old["bounds"], "items": [{**it, "_validate": True} for it in old["items"]]})}
    known = [way.along & {it["id"] for it in old["items"]}] if way.along is not None else []
    for along in chain(known, _goes_along(old, more, side)):
        carried = _carried(old, new, more, side, along)
        if any(it["id"] not in before for it, _ in misplaced(carried)):
            continue
        if more < 0 and along:
            if way.push is None:
                break
            floor = [it for it in carried["items"] if it["surface"] == "floor"]
            pushed = [_box(it) for it in floor if it["id"] in along]
            if any(aabb_overlaps(_box(it), box, -way.push) for it in floor if it["id"] not in along for box in pushed):
                continue
        return {**carried, "along": along}
    return {**carry_items(old, new, -side * more / 2), "along": set()} if more > 0 else None


def _carried(old: dict[str, Any], new: dict[str, Any], more: float, side: int, along: AbstractSet[str]) -> dict[str, Any]:
    """The answer of `carry_items` if the things in `along` go along with the wall. In a deeper room the back wall stays."""
    things = [{**it, "x": it["x"] + side * more} if along & {it["id"], it["support_id"]} else it for it in old["items"]]
    return carry_items({**old, "items": things}, new, -side * more / 2, old["bounds"]["half_d"] - new["half_d"])


def _goes_along(layout: dict[str, Any], more: float, side: int) -> Iterator[set[str]]:
    """What can go along with a wall that moves, the best choice first.

    A wall that comes closer pushes as few things as possible, the nearest first. With a wall that goes away goes the group
    that stands at it, like a sofa and its armchairs, but not a whole room full. What hangs on the wall itself follows it
    anyway: see `carry_items`.
    """
    half = float(layout["bounds"]["half_w"])
    holds = {it["support_id"] for it in layout["items"] if it["explicit_placement"]}
    own = [it for it in layout["items"] if (it["explicit_placement"] or it["id"] in holds) and it["surface"] != "tabletop"
           and not (it["surface"] == "wall" and half - abs(it["x"]) <= AT_WALL)]
    if more < 0:
        own.sort(key=lambda it: -side * it["x"])
        for count in range(len(own) + 1):
            yield {it["id"] for it in own[:count]}
        return
    boxes = {it["id"]: _box(it) for it in own}
    ends = ("max_x", "min_x") if side > 0 else ("min_x", "max_x")
    group = {name for name, box in boxes.items() if half - side * box[ends[0]] <= AT_WALL}
    todo = [*group]
    while todo:
        box = boxes[todo.pop()]
        near = {name for name, other in boxes.items() if name not in group and aabb_overlaps(box, other, -AISLE)}
        group |= near
        todo += near
    if all(half + side * boxes[name][ends[1]] > AT_WALL for name in group):
        yield group
    yield set()


def _box(item: dict[str, Any]) -> dict[str, float]:
    return item_aabb(item["x"], item["z"], item["width"], item["depth"], item["rot_y"])


def _keep_street_door(kernel: DistraKernel, house: Node, actor: str) -> None:
    """Write down where the door to the street is, so that it stays there whatever rooms come, go or get another name."""
    door = street_door(kernel, house.id)
    if door["room"] != ((house.metadata or {}).get("street_door") or {}).get("room"):
        kernel.update_node_metadata(house.id, {"street_door": {"room": door["room"], "at": door["at"]}}, actor=actor)


def _save_plan(kernel: DistraKernel, house_id: str, plan: dict[str, Any], width: float, floors: int, actor: str) -> None:
    """Write down how wide a house with so many floors is. It stands in the middle of its plot if that changes or it would not fit otherwise."""
    if abs(width - plan["width"]) > 1e-6 or beyond_plot(plan["min_x"], plan["max_x"], floors) is not None:
        plan = {**plan, "width": round(width, 3), "min_x": round(-width / 2, 3), "max_x": round(width / 2, 3)}
    kernel.update_node_metadata(house_id, {"floorplan": plan}, actor=actor)


def _moved(kernel: DistraKernel, house_id: str, plan: dict[str, Any]) -> float:
    """By how many metres the left wall of a house has moved to the right since this floor plan."""
    return round(get_building_floorplan(kernel, house_id)["min_x"] - plan["min_x"], 3)


def _put_house(kernel: DistraKernel, house_id: str, min_x: float, floors: int, actor: str) -> None:
    """Move a house so that its left wall is there, unless it would leave its plot."""
    plan = get_building_floorplan(kernel, house_id)
    plan |= {"min_x": round(min_x, 3), "max_x": round(min_x + plan["width"], 3)}
    if beyond_plot(plan["min_x"], plan["max_x"], floors) is None:
        kernel.update_node_metadata(house_id, {"floorplan": plan}, actor=actor)
