"""GUI routes: desktop (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from contextlib import nullcontext
from typing import Any

from ..construction import add_node, remove_node, rename_node
from ..gui_common import _default_desk_id, _local_actor
from ..kernel import DistraKernel, KernelError, Node
from ..network import NetworkError
from ..ontology import NodeType, OntologyError, parse_node_type
from ..operations import overview
from ..paper import read_paper_for_actor
from ..search import search_documents
from ..spatial_layout import build_world_map
from ..travel import get_travel_state, remote_world_map
from ..village import DECOR_CATALOG, collect_recent_agent_outputs, load_ai_providers
from ._context import RouteContext
from .layout import tell_people_inside

_FROM_ROOM_DOWN = (NodeType.ODA, NodeType.MASA, NodeType.DOLAP, NodeType.KLASOR, NodeType.DOSYA)


def _written(kernel: DistraKernel, node: Node | None, actor: str) -> dict[str, Any]:
    """The text of a document and, for a formatted one, its parts; nothing for everything else."""
    if node is None or node.node_type != NodeType.EVRAK:
        return {"evrak_content": None, "paper_doc": None}
    paper = read_paper_for_actor(kernel, node.id, actor=actor)
    sealed = paper is not None and paper.get("locked")
    return {"evrak_content": "" if sealed else kernel.read_evrak(node.id), "paper_doc": paper}


def get_node(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/node?node_id=&actor= : a document, or a place with what lies in it. For windows that open one after the
    other: the whole state brings the map of the city as well."""
    query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
    node = ctx.kernel.get_node(query.get("node_id", [""])[0])
    self._send_json(200, {
        "current": node.to_dict(),
        "children": [child.to_dict() for child in ctx.kernel.list_children(node.id)],
        **_written(ctx.kernel, node, query.get("actor", ["egemen"])[0]),
    })


def get_state(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/state (prefix): the city of a visit, or home if that is asked for (`home=1`) or cannot be reached"""
    kernel = ctx.kernel
    try:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        node_id = qs.get("node_id", [None])[0]
        if node_id == "__root__":
            node_id = None
        elif node_id is None:
            node_id = _default_desk_id(kernel)
        current = kernel.get_node(node_id) if node_id else None
        ancestors = [a.to_dict() for a in kernel.get_ancestors(node_id)] if node_id else []
        children = [c.to_dict() for c in kernel.list_children(node_id)]
        allowed = [t.value for t in kernel.allowed_children_for(node_id)]
        audit = [e.to_dict() for e in kernel.list_audit_log(limit=12)]
        local_actor = viewer_actor = _local_actor(kernel)
        city: dict[str, Any] | None = None
        remote_visit: dict[str, Any] | None = None
        travel = get_travel_state(kernel)
        if travel.get("active"):
            if qs.get("home") != ["1"]:
                try:
                    city = remote_world_map(kernel)
                    viewer_actor = travel.get("actor") or local_actor
                except (NetworkError, ValueError):
                    pass  # the way there is closed for now: home has to do, and the page tells why
            remote_visit = {
                "active": city is not None,
                **{key: travel.get(key) for key in ("route_name", "endpoint", "vehicle", "remote_identity", "remote_bina",
                                                    "remote_oda", "arrived_at", "origin")},
            }
        if city is None:
            layout_rev = ctx.hub.read_layout(kernel)  # first: a change in between leads to one more look, not to none
            city = {**build_world_map(kernel), "layout_rev": layout_rev}

        active_oda = None
        room_furniture: list[dict[str, Any]] = []
        for a in ([current] if current else []) + (kernel.get_ancestors(node_id) if node_id else []):
            if a.node_type == NodeType.ODA:
                active_oda = a
                room_furniture = [
                    c.to_dict()
                    for c in kernel.list_children(a.id)
                    if c.node_type in (NodeType.MASA, NodeType.DOLAP)
                ]
                break

        sessions = None
        board = None
        if active_oda is not None:
            sessions = [s.to_dict() for s in kernel.list_room_sessions(active_oda.id)]
            board = [m.to_dict() for m in kernel.list_room_messages(active_oda.id)]

        self._send_json(
            200,
            {
                "current": current.to_dict() if current else None,
                "ancestors": ancestors,
                "children": children,
                "allowed": allowed,
                **_written(kernel, current, qs.get("actor", ["egemen"])[0]),
                "sessions": sessions,
                "board": board,
                "audit": audit,
                "sovereignty": city.get("sovereignty"),
                "world_map": city.get("world_map") or [],
                "terrain": city.get("terrain"),  # hosts of version 1.3 do not tell; then the browser works it out
                "layout_rev": city.get("layout_rev", 0),
                "remote_visit": remote_visit,
                "viewer_actor": viewer_actor,
                "local_actor": local_actor,
                "active_oda": active_oda.to_dict() if active_oda else None,
                "room_furniture": room_furniture,
                "recent_agent_outputs": collect_recent_agent_outputs(kernel, limit=12),
                "decor_catalog": DECOR_CATALOG,
                "ai_providers": load_ai_providers(kernel.root_dir, mask_keys=True),
            },
        )
    except (KernelError, OntologyError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def post_create(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/create"""
    data = ctx.data
    kernel = ctx.kernel
    kind = parse_node_type(data["node_type"])
    if kind == NodeType.ULKE:
        ctx.require_master()
    node = add_node(
        kernel,
        kind,
        data["name"],
        owner=data.get("actor", "egemen"),
        parent_id=data.get("parent_id"),
    )
    self._send_json(200, node.to_dict())
    return


def post_rename(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/rename"""
    actor = ctx.data.get("actor") or _local_actor(ctx.kernel)
    self._send_json(200, rename_node(ctx.kernel, str(ctx.data["node_id"]), str(ctx.data["new_name"]), actor=actor).to_dict())


def post_delete(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/delete ; `only_empty` for who takes back that they have made it"""
    actor = ctx.data.get("actor") or _local_actor(ctx.kernel)
    gone = remove_node(ctx.kernel, str(ctx.data["node_id"]), actor=actor, only_empty=bool(ctx.data.get("only_empty", False)))
    tell_people_inside(ctx, gone, actor)
    self._send_json(200, {"deleted": gone["nodes"]})


def post_evrak(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/evrak ; with `new` a document of the same name is not written over"""
    data = ctx.data
    with ctx.new_name() if data.get("new") else nullcontext(data["name"]) as name:
        evrak = ctx.kernel.write_evrak(data["parent_id"], name, data.get("content", ""), owner=data.get("actor", "egemen"))
    self._send_json(200, evrak.to_dict())


def get_operations(self: Any, ctx: RouteContext) -> None:
    self._send_json(200, overview(ctx.kernel, actor=_local_actor(ctx.kernel)))


def get_search(self: Any, ctx: RouteContext) -> None:
    query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("q", [""])[0]
    matches = search_documents(ctx.kernel, actor=_local_actor(ctx.kernel), query=query, folders=True)
    for match in matches:       # from the room down to the document, so that one can be led there
        node = ctx.kernel.get_node(match["id"])
        match["node_type"], match["doc_kind"] = node.node_type.value, (node.metadata or {}).get("doc_kind")
        match["place"] = [{"id": n.id, "node_type": n.node_type.value, "name": n.name}
                          for n in ctx.kernel.get_ancestors(node.id) if n.node_type in _FROM_ROOM_DOWN and n.id != node.id]
    self._send_json(200, {"results": matches})


GET_ROUTES = {
    "/api/gui/node": get_node,
    "/api/gui/operations": get_operations,
    "/api/gui/search": get_search,
}
GET_PREFIX_ROUTES = {
    "/api/gui/state": get_state,
}
POST_ROUTES = {
    "/api/gui/create": post_create,
    "/api/gui/rename": post_rename,
    "/api/gui/delete": post_delete,
    "/api/gui/evrak": post_evrak,
}
