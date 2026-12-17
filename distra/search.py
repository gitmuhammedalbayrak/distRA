"""Access-controlled document search shared by command surfaces."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .ontology import NodeType

if TYPE_CHECKING:
    from .kernel import DistraKernel


def _fold(value: str) -> str:
    return value.replace("İ", "i").replace("I", "ı").casefold()


def search_documents(kernel: DistraKernel, *, actor: str, query: str, limit: int = 30) -> list[dict[str, Any]]:
    """Search accessible Evrak names, owners, and UTF-8 content."""
    needle = _fold(query).strip()
    if not needle or limit <= 0:
        return []
    limit = min(int(limit), 100)
    results = []
    for node in kernel.list_nodes_by_type(NodeType.EVRAK):
        if not kernel.can_read(actor, node.id):
            continue
        if needle in _fold(node.name):
            match = "name"
        elif needle in _fold(node.owner):
            match = "owner"
        elif needle in _fold(kernel.read_evrak(node.id)):
            match = "content"
        else:
            continue
        results.append({
            "name": node.name, "owner": node.owner, "path": kernel.format_path(node.id),
            "id": node.id, "match_type": match,
        })
        if len(results) >= limit:
            break
    return results
