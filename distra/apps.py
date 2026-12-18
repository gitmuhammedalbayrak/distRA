"""Explicit invocation API for trusted, installed application plugins."""
from __future__ import annotations

import json
import re
from importlib.metadata import entry_points
from typing import Any

from .kernel import DistraKernel, PermissionDeniedError
from .ontology import NodeType
from .search import search_documents

GROUP = "distra.apps"
_NAME = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$")


class AppError(ValueError):
    """Invalid app request, ambiguous registration, or invalid plugin result."""


class AppContext:
    """Capability wrapper passed to trusted app code."""
    def __init__(self, kernel: DistraKernel, actor: str):
        self.actor = actor
        self._kernel = kernel

    def read_document(self, document_id: str) -> str:
        if not self._kernel.can_read(self.actor, document_id):
            raise PermissionDeniedError("Belgeye erişim izni yok")
        if self._kernel.get_node(document_id).node_type != NodeType.EVRAK:
            raise AppError("target is not a document")
        return self._kernel.read_evrak(document_id)

    def write_document(self, document_id: str, content: str) -> None:
        self._kernel.require_write_access(self.actor, document_id)
        node = self._kernel.get_node(document_id)
        if node.node_type != NodeType.EVRAK:
            raise AppError("target is not a document")
        self._kernel.write_evrak(node.parent_id or "", node.name, content, owner=self.actor)

    def search(self, query: str, limit: int = 30) -> list[dict[str, Any]]:
        return search_documents(self._kernel, actor=self.actor, query=query, limit=limit)

    def operations(self) -> dict[str, Any]:
        from .operations import overview
        return overview(self._kernel, actor=self.actor)

    def complete_task(self, board_id: str, card_id: str, result: str) -> dict[str, Any]:
        from .staff_tasks import complete
        return complete(self._kernel, actor=self.actor, board_id=board_id, card_id=card_id, result=result)


def _entries() -> list[Any]:
    return list(entry_points(group=GROUP))


def list_apps() -> list[str]:
    """List registered names using metadata only; plugin modules are not loaded."""
    return sorted({ep.name for ep in _entries() if _NAME.fullmatch(ep.name)})


def run_app(kernel: DistraKernel, *, actor: str, name: str, payload: dict) -> Any:
    """Explicitly invoke one installed trusted app; plugin code runs with process privileges."""
    if not isinstance(name, str) or not _NAME.fullmatch(name):
        raise AppError("invalid app name")
    if not isinstance(actor, str) or not actor.strip():
        raise AppError("actor is required")
    if not isinstance(payload, dict):
        raise AppError("payload must be a JSON object")
    try:
        json.dumps(payload, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise AppError("payload must contain JSON values only") from exc
    found = [ep for ep in _entries() if ep.name == name]
    if len(found) != 1:
        raise AppError("app not found" if not found else "ambiguous app registration")
    try:
        plugin = found[0].load()
        handler = getattr(plugin, "run", plugin)
        result = handler(AppContext(kernel, actor), payload)
    except AppError:
        raise
    except Exception as exc:
        raise AppError(f"app failed: {type(exc).__name__}") from exc
    try:
        return json.loads(json.dumps(result, allow_nan=False))
    except (TypeError, ValueError) as exc:
        raise AppError("app result must be JSON serializable") from exc
