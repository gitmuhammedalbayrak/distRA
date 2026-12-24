"""Access-controlled document search shared by command surfaces."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Iterator
from typing import TYPE_CHECKING, Any

from .ontology import NodeType
from .paper import is_paper_doc, read_paper_for_actor

if TYPE_CHECKING:
    from .kernel import DistraKernel
    from .records import Node

# Fields of formatted papers that say how something is laid out or kept, not what is written there.
_LAYOUT = frozenset({
    "align", "binding", "checked_at", "cover_color", "created_at", "default_page_kind", "design", "doc_kind", "id", "key", "margin",
    "orientation", "page_kind", "palette", "paper_size", "result", "ruling", "schema", "template", "tip", "tur", "type", "updated_at",
})


def fold(text: str) -> str:
    """Text without what people leave out when they search: "Çalışma-notları" becomes "calisma notlari"."""
    bare = re.sub("[\u0300-\u036f]", "", unicodedata.normalize("NFKD", text)).casefold().replace("ı", "i")
    return re.sub(r"[-_\s]+", " ", bare).strip()


def _texts(value: Any) -> Iterator[str]:
    """Everything that is written in a formatted paper."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for part in value:
            yield from _texts(part)
    elif isinstance(value, dict):
        for key, part in value.items():
            if key not in _LAYOUT:
                yield from _texts(part)


def _content(kernel: DistraKernel, node: Node, actor: str) -> str:
    raw = kernel.read_evrak(node.id)
    # A sealed letter stays closed for the search as well.
    return "\n".join(_texts(read_paper_for_actor(kernel, node.id, actor=actor))) if is_paper_doc(raw) else raw


def search_documents(kernel: DistraKernel, *, actor: str, query: str, limit: int = 30, folders: bool = False) -> list[dict[str, Any]]:
    """Accessible documents with all words of the query: in their name, in the name of their owner or in their text, in this order.

    With `folders` also the folders and files with such a name, which come first.
    """
    words = fold(query).split()
    if not words or limit <= 0:
        return []
    limit = min(int(limit), 100)

    def fits(text: str) -> bool:
        folded = fold(text)
        return all(word in folded for word in words)

    papers = kernel.list_nodes_by_type(NodeType.EVRAK)
    holders = [node for kind in (NodeType.KLASOR, NodeType.DOSYA) for node in kernel.list_nodes_by_type(kind)] if folders else []
    looks: list[tuple[str, list[Node], Callable[[Node], bool]]] = [
        ("name", holders + papers, lambda node: fits(node.name) and kernel.can_read(actor, node.id)),
        ("owner", papers, lambda node: fits(node.owner) and kernel.can_read(actor, node.id)),
        ("content", papers, lambda node: kernel.can_read(actor, node.id) and fits(f"{node.name} {_content(kernel, node, actor)}")),
    ]
    found: dict[str, tuple[Node, str]] = {}
    for match, nodes, look in looks:
        for node in nodes:
            if len(found) == limit:
                break
            if node.id not in found and look(node):
                found[node.id] = (node, match)
    return [{
        "name": node.name, "owner": node.owner, "path": kernel.format_path(node.id), "id": node.id, "match_type": match,
    } for node, match in found.values()]
