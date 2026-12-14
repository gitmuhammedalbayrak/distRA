"""Per-request context handed to GUI route functions."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ..kernel import DistraKernel
from ..realtime import RoomRealtimeHub


@dataclass
class RouteContext:
    kernel: DistraKernel
    hub: RoomRealtimeHub
    req_path: str
    data: dict[str, Any]
    expected_token: str | None = None
