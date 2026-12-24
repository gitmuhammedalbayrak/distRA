"""Per-request context handed to GUI route functions."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from ..construction import may_build
from ..gui_common import _local_actor
from ..kernel import DistraKernel, PermissionDeniedError
from ..ontology import NodeType
from ..realtime import RoomRealtimeHub


@dataclass
class RouteContext:
    kernel: DistraKernel
    hub: RoomRealtimeHub
    req_path: str
    data: dict[str, Any]
    expected_token: str | None = None

    @contextmanager
    def new_name(self, parent: str = "parent_id") -> Iterator[str]:
        """Name for a new document, which nobody else gets while one makes it: `with ctx.new_name() as name:`."""
        name = str(self.data["name"])
        with self.kernel._tx():  # noqa: SLF001
            self.kernel.require_new(self.data[parent], name)
            yield name

    def require_master(self) -> None:
        """For what holds in the whole city: the sovereign decides, and who was made master of the first province. The
        other provinces can belong to guests. A request without a name comes from the person at this computer."""
        kernel, sovereign = self.kernel, _local_actor(self.kernel)
        actor = str(self.data.get("actor") or sovereign)
        if kernel.strict_acl and actor != sovereign:
            first = kernel.list_nodes_by_type(NodeType.BEYLIK)[:1]
            if not any(may_build(kernel, actor, province.id) for province in first):
                raise PermissionDeniedError("Bunu yalnızca şehrin yöneticisi yapabilir.")
