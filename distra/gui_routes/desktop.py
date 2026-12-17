"""GUI routes: desktop (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from typing import Any

from ..gui_common import _build_world_map, _default_desk_id, _local_actor
from ..kernel import KernelError
from ..ontology import NodeType, OntologyError, parse_node_type
from ..operations import overview
from ..paper import read_paper_for_actor
from ..search import search_documents
from ..travel import get_travel_state, remote_world_map
from ..village import DECOR_CATALOG, collect_recent_agent_outputs, load_ai_providers
from ._context import RouteContext


def get_state(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/state (prefix)"""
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
        sovereignty, world_map = _build_world_map(kernel)
        remote_visit: dict[str, Any] | None = None
        if qs.get("local", ["0"])[0] != "1":
            tstate = get_travel_state(kernel)
            if tstate.get("active"):
                try:
                    rem_map = remote_world_map(kernel)
                    sovereignty = rem_map.get("sovereignty") or sovereignty
                    world_map = rem_map.get("world_map") or world_map
                    remote_visit = {
                        "active": True,
                        "route_name": tstate.get("route_name"),
                        "endpoint": tstate.get("endpoint"),
                        "vehicle": tstate.get("vehicle"),
                        "remote_bina": tstate.get("remote_bina"),
                        "remote_oda": tstate.get("remote_oda"),
                        "arrived_at": tstate.get("arrived_at"),
                    }
                except Exception:
                    remote_visit = None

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

        evrak_content = None
        paper_doc = None
        sessions = None
        board = None
        req_actor = qs.get("actor", ["egemen"])[0]
        if current is not None:
            if current.node_type == NodeType.EVRAK:
                evrak_content = kernel.read_evrak(current.id)
                paper_doc = read_paper_for_actor(kernel, current.id, actor=req_actor)
                if paper_doc is not None and paper_doc.get("locked"):
                    evrak_content = ""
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
                "evrak_content": evrak_content,
                "paper_doc": paper_doc,
                "sessions": sessions,
                "board": board,
                "audit": audit,
                "sovereignty": sovereignty,
                "world_map": world_map,
                "remote_visit": remote_visit,
                "viewer_actor": (
                    get_travel_state(kernel).get("actor") if remote_visit else None
                ) or _local_actor(kernel),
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
    node = kernel.create_node(
        parse_node_type(data["node_type"]),
        data["name"],
        owner=data.get("actor", "egemen"),
        parent_id=data.get("parent_id"),
    )
    self._send_json(200, node.to_dict())
    return


def post_rename(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/rename"""
    data = ctx.data
    kernel = ctx.kernel
    node = kernel.rename_node(
        data["node_id"],
        data["new_name"],
        actor=data.get("actor"),
    )
    self._send_json(200, node.to_dict())
    return


def post_delete(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/delete"""
    data = ctx.data
    kernel = ctx.kernel
    count = kernel.delete_node(
        data["node_id"],
        actor=data.get("actor"),
    )
    self._send_json(200, {"deleted": count})
    return


def post_evrak(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/evrak"""
    data = ctx.data
    kernel = ctx.kernel
    evrak = kernel.write_evrak(
        data["parent_id"],
        data["name"],
        data.get("content", ""),
        owner=data.get("actor", "egemen"),
    )
    self._send_json(200, evrak.to_dict())
    return


def get_operations(self: Any, ctx: RouteContext) -> None:
    self._send_json(200, overview(ctx.kernel, actor=_local_actor(ctx.kernel)))


def get_search(self: Any, ctx: RouteContext) -> None:
    query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("q", [""])[0]
    matches = search_documents(ctx.kernel, actor=_local_actor(ctx.kernel), query=query)
    self._send_json(200, {"results": matches})


GET_ROUTES = {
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
