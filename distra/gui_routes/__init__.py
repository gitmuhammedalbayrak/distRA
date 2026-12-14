"""GUI route table (#43): path -> handler, one module per area."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from . import (
    agents,
    desktop,
    evrak,
    gorev,
    layout,
    muhasebe,
    paper,
    paper_pages,
    realtime,
    resmi,
    terminal,
    travel,
    venues,
)
from ._context import RouteContext

Handler = Callable[[Any, RouteContext], None]

_MODULES = (agents, desktop, evrak, gorev, layout, muhasebe, paper, paper_pages, realtime, resmi, terminal, travel, venues,)

GET_ROUTES: dict[str, Handler] = {}
GET_PREFIX_ROUTES: dict[str, Handler] = {}
POST_ROUTES: dict[str, Handler] = {}
for _m in _MODULES:
    for _table, _src in ((GET_ROUTES, _m.GET_ROUTES), (GET_PREFIX_ROUTES, _m.GET_PREFIX_ROUTES), (POST_ROUTES, _m.POST_ROUTES)):
        _dupes = set(_table) & set(_src)
        if _dupes:
            raise RuntimeError(f"duplicate GUI routes: {sorted(_dupes)}")
        _table.update(_src)


def find_get(path: str) -> Handler | None:
    handler = GET_ROUTES.get(path)
    if handler is not None:
        return handler
    for prefix, fn in GET_PREFIX_ROUTES.items():
        if path.startswith(prefix):
            return fn
    return None


def find_post(path: str) -> Handler | None:
    return POST_ROUTES.get(path)


__all__ = ["GET_ROUTES", "GET_PREFIX_ROUTES", "POST_ROUTES", "RouteContext", "find_get", "find_post"]
