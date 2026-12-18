"""Read-only inspection of a document across verified local snapshots."""

from __future__ import annotations

import hashlib
import sqlite3
import tempfile
from pathlib import Path
from typing import Any

from .kernel import DistraKernel, KernelError
from .ontology import NodeType
from .snapshots import snapshot


def document_history(
    kernel: DistraKernel, *, actor: str, document_id: str, snapshots: list[Path]
) -> list[dict[str, Any]]:
    """Return hash and size metadata for accessible versions in trusted backups."""
    try:
        current = kernel.get_node(document_id)
    except KernelError:
        return []
    if current.node_type != NodeType.EVRAK or not kernel.can_read(actor, document_id):
        return []

    history: list[dict[str, Any]] = []
    for backup in snapshots:
        with tempfile.TemporaryDirectory(prefix="distra-history-") as temp:
            restored_path = Path(temp) / "restored"
            try:
                snapshot(Path(backup), restored_path, restore=True)
                restored = DistraKernel(restored_path, strict_acl=True)
                try:
                    node = restored.get_node(document_id)
                    if node.node_type != NodeType.EVRAK or not restored.can_read(actor, document_id):
                        continue
                    blob = restored.evrak_dir / f"{document_id}.dat"
                    with blob.open("rb") as stream:
                        digest = hashlib.file_digest(stream, "sha256").hexdigest()
                    history.append({
                        "snapshot": str(backup),
                        "id": document_id,
                        "path": restored.format_path(document_id),
                        "sha256": digest,
                        "size_bytes": blob.stat().st_size,
                    })
                finally:
                    restored.close()
            except (OSError, ValueError, KernelError, sqlite3.Error):
                continue
    return history
