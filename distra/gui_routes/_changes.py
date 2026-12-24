"""Which requests change what the 3D view shows: buildings, rooms, furniture and what lies on the desks.

Every browser loads the state again after a `layout` event. The rooms are looked up before the request is carried
out, because afterwards a document may lie somewhere else or be gone.
"""

from __future__ import annotations

from typing import Any

from ..kernel import DistraKernel, KernelError
from ..realtime import room_of
from ..village import load_decor

# Path after /api/gui/ -> the fields of the request that name what is changed; without fields, the whole city.
# Requests that only change the content of a document are not here. tests/test_world_realtime.py lists them.
CHANGES: dict[str, tuple[str, ...]] = {
    "create": ("parent_id",),
    "delete": ("node_id",),
    "document/create": ("parent_id",),
    "document/import-docx": ("parent_id",),
    "evrak": ("parent_id",),
    "evrak-flow/refer": ("target_parent_id",),
    "layout/build": (),
    "layout/furnish": ("room_id", "building_id"),
    "layout/building/resize": ("building_id",),
    "layout/item/move": ("item_id", "target_room_id"),
    "layout/item/place": ("room_id",),
    "layout/item/remove": ("item_id",),
    "layout/item/style": ("item_id",),
    "layout/rename": ("node_id",),
    "layout/take-down": ("node_id",),
    "layout/unfurnish": (),
    "leaf/bind": ("leaf_ids", "target_parent_id"),
    "leaf/create": ("parent_id",),
    "leaf/move": ("leaf_id", "target_parent_id"),
    "muhasebe/create": ("parent_id",),
    "pano/kart": ("pano_id",),
    "pano/tasi": ("pano_id",),
    "paper/create": ("parent_id",),
    "paper/deliver": ("target_parent_id", "target_parent_path"),
    "rename": ("node_id",),
    "resmi/create": ("parent_id",),
    "resmi/defter-kur": ("masa_id",),
    "resmi/dosyala": ("evrak_id", "dolap_id"),
    "resmi/havale": ("hedef_parent_id",),
    "resmi/imha": ("evrak_ids",),
    "resmi/tekit": ("parent_id",),
    "resmi/teslim": ("zarf_id", "hedef_masa_id"),
    "resmi/zarf": ("parent_id",),
    "run-agent": (),
    "run-ollama": (),
    "staff/seed-medicavet": (),
    "venues/access": ("building_id",),
    "venues/cafe/create": (),
    "venues/library/create": (),
    "venues/library/publish": ("building_id",),
    "venues/library/unpublish": ("building_id",),
    "venues/staff": ("building_id",),
    "village/seed": (),
    "workbook/create": ("parent_id",),
    "workbook/import-xlsx": ("parent_id",),
}


def changed_rooms(kernel: DistraKernel, path: str, data: dict[str, Any]) -> set[str | None]:
    """The rooms that the request is going to change; {None} for a building or more, empty for nothing visible."""
    fields = CHANGES.get(path.removeprefix("/api/gui/"))
    if fields is None:
        return set()
    rooms: set[str | None] = set()
    for field in fields:
        value = data.get(field)
        for name in value if isinstance(value, list) else [value] if value else []:
            rooms.add(_room(kernel, field, str(name)))
    return {None} if None in rooms or not rooms else rooms


def written_document(data: dict[str, Any]) -> str | None:
    """The document in which a request writes; None if it is not about a single one that exists."""
    return next((str(data[field]) for field in ("evrak_id", "envelope_id", "zarf_id") if data.get(field)), None)


def _room(kernel: DistraKernel, field: str, name: str) -> str | None:
    if field == "target_parent_path":
        try:
            name = kernel.resolve_path(name).id
        except KernelError:
            return None
    room_id = room_of(kernel, name)
    if room_id is None:  # a plant or a task board: decor is not a node
        return next((room for room, items in load_decor(kernel.root_dir).items()
                     if any(item.get("id") == name for item in items)), None)
    return None if field == "node_id" and room_id == name else room_id  # the room itself gets a new name or vanishes
