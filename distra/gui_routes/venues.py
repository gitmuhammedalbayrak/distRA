"""GUI routes: venues (split out of gui.py, #43)."""

from __future__ import annotations

import urllib.request
from collections.abc import Callable
from typing import Any

from ..furnishing import furnish
from ..kernel import KernelError, NodeType, PermissionDeniedError
from ..network import DistraNetClient, NetworkError
from ..public_spaces import (
    configure_public_venue,
    create_cafe_venue,
    create_library_venue,
    grant_cafe_staff,
    list_public_places,
    moderate_visitor,
    publish_book,
    read_published_book,
    search_library_books,
    unpublish_book,
)
from ..travel import introduce, visit_client
from ._context import RouteContext


def get_public_places(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/public/places"""
    kernel = ctx.kernel
    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
    actor = qs.get("actor", [""])[0]
    include_closed = qs.get("include_closed", ["0"])[0] == "1"
    self._send_json(200, {
        "places": list_public_places(kernel, actor=actor, include_closed=include_closed),
    })
    return


def get_library_books(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/library/books"""
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        actor = qs.get("actor", ["egemen"])[0]
        remote = qs.get("remote", ["0"])[0] == "1"
        endpoint = qs.get("endpoint", [""])[0].strip()
        b_id = qs.get("building_id", [None])[0]
        q_val = qs.get("q", [""])[0]
        t_val = qs.get("title", [""])[0]
        a_val = qs.get("author", [""])[0]
        s_val = qs.get("subject", [""])[0]
        if endpoint:
            rc = DistraNetClient(endpoint, timeout=4.0)
            books = rc.library_books(
                building_id=b_id, query=q_val, title=t_val, author=a_val, subject=s_val, actor=actor
            )
            self._send_json(200, {"books": books})
            return
        if remote:
            books = visit_client(kernel).library_books(
                building_id=b_id, query=q_val, title=t_val, author=a_val, subject=s_val,
            )
            self._send_json(200, {"books": books})
            return
        books = search_library_books(
            kernel,
            building_id=b_id,
            query=q_val,
            title=t_val,
            author=a_val,
            subject=s_val,
            actor=actor,
        )
        self._send_json(200, {"books": books})
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": exc.words})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def get_library_book(self: Any, ctx: RouteContext) -> None:
    """GET /api/gui/library/book"""
    kernel = ctx.kernel
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        actor = qs.get("actor", ["egemen"])[0]
        evrak_id = qs.get("evrak_id", [""])[0].strip()
        if not evrak_id:
            raise ValueError("evrak_id parametresi gerekli")
        remote = qs.get("remote", ["0"])[0] == "1"
        endpoint = qs.get("endpoint", [""])[0].strip()
        if endpoint:
            rc = DistraNetClient(endpoint, timeout=4.0)
            introduce(kernel, rc, actor)
            self._send_json(200, rc.library_book(evrak_id))
            return
        if remote:
            self._send_json(200, visit_client(kernel).library_book(evrak_id))
            return
        self._send_json(200, read_published_book(kernel, evrak_id, actor=actor))
    except PermissionDeniedError as exc:
        self._send_json(403, {"error": str(exc)})
    except NetworkError as exc:
        code = exc.status_code if exc.status_code in (401, 403) else 502
        self._send_json(code, {"error": exc.words})
    except (KernelError, ValueError) as exc:
        self._send_json(400, {"error": str(exc)})
    return


def _open_venue(ctx: RouteContext, create: Callable[..., dict[str, Any]], name: str, title: str) -> dict[str, Any]:
    """Create a café or library with its furniture. If it is there already, it only gets the new settings."""
    data = ctx.data
    kernel = ctx.kernel
    owner = data.get("owner") or data.get("actor") or "egemen"
    before = {node.id for node in kernel.list_nodes_by_type(NodeType.BINA)}
    venue = create(
        kernel,
        parent_id=data.get("parent_id"),
        name=data.get("name", name),
        title=data.get("title", title),
        access=data.get("access", "open"),
        owner=owner,
        invited_actors=data.get("invited_actors"),
        description=data.get("description", ""),
    )
    if venue["bina"]["id"] not in before:
        furnish(kernel, venue["bina"]["id"], actor=owner)
    return venue


def post_venues_cafe_create(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/cafe/create"""
    self._send_json(200, _open_venue(ctx, create_cafe_venue, "kafe", "Sosyal Kafe"))
    return


def post_venues_access(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/access"""
    data = ctx.data
    kernel = ctx.kernel
    updated = configure_public_venue(
        kernel,
        data["building_id"],
        actor=data.get("actor", "egemen"),
        access=data["access"],
        kind=data.get("kind"),
        title=data.get("title"),
        invited_actors=data.get("invited_actors"),
        description=data.get("description"),
    )
    self._send_json(200, {"building": updated.to_dict()})
    return


def post_venues_staff(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/staff"""
    data = ctx.data
    kernel = ctx.kernel
    res = grant_cafe_staff(
        kernel,
        data["building_id"],
        data["target_actor"],
        by_actor=data.get("actor") or data.get("by_actor") or "egemen",
    )
    self._send_json(200, res)
    return


def post_venues_moderate(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/moderate"""
    data = ctx.data
    hub = ctx.hub
    kernel = ctx.kernel
    res = moderate_visitor(
        kernel,
        data["building_id"],
        data["target_actor"],
        action=data["action"],
        by_actor=data.get("actor") or data.get("by_actor") or "egemen",
        realtime_hub=hub,
    )
    hub.presence_changed(kernel)
    self._send_json(200, res)
    return


def post_venues_library_create(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/library/create"""
    self._send_json(200, _open_venue(ctx, create_library_venue, "kutuphane", "Halk Kütüphanesi"))
    return


def post_venues_library_publish(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/library/publish"""
    data = ctx.data
    kernel = ctx.kernel
    res = publish_book(
        kernel,
        data["building_id"],
        data["source_evrak_id"],
        actor=data.get("actor") or data.get("by_actor") or "egemen",
        title=data.get("title"),
        author=data.get("author"),
        subject=data.get("subject", ""),
        copy_name=data.get("copy_name"),
    )
    self._send_json(200, res)
    return


def post_venues_library_unpublish(self: Any, ctx: RouteContext) -> None:
    """POST /api/gui/venues/library/unpublish"""
    data = ctx.data
    kernel = ctx.kernel
    res = unpublish_book(
        kernel,
        data["building_id"],
        data["published_evrak_id"],
        actor=data.get("actor") or data.get("by_actor") or "egemen",
    )
    self._send_json(200, res)
    return


GET_ROUTES = {
    "/api/gui/public/places": get_public_places,
    "/api/gui/library/books": get_library_books,
    "/api/gui/library/book": get_library_book,
}
GET_PREFIX_ROUTES = {
}
POST_ROUTES = {
    "/api/gui/venues/cafe/create": post_venues_cafe_create,
    "/api/gui/venues/access": post_venues_access,
    "/api/gui/venues/staff": post_venues_staff,
    "/api/gui/venues/moderate": post_venues_moderate,
    "/api/gui/venues/library/create": post_venues_library_create,
    "/api/gui/venues/library/publish": post_venues_library_publish,
    "/api/gui/venues/library/unpublish": post_venues_library_unpublish,
}
