"""Spatial records and their form in SQLite, re-exported by the kernel, and the JSON files next to it."""

from __future__ import annotations

import contextlib
import json
import logging
import math
import os
import secrets
import sqlite3
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TypeVar

from .ontology import NodeType, Role

T = TypeVar("T")
LOGGER = logging.getLogger("distra.records")


class KernelError(RuntimeError):
    """Raised when a kernel-level invariant or lookup fails."""


class UnknownNodeError(KernelError):
    """Raised for the id of a node that does not exist, or that somebody has removed in the meantime."""

    def __init__(self, node_id: str, what: str = "Düğüm") -> None:
        super().__init__(f"{what} bulunamadı: {node_id}")
        self.node_id = node_id


class PermissionDeniedError(KernelError):
    """Raised when an actor lacks required spatial sovereignty or grant."""


@dataclass(frozen=True, slots=True)
class Grant:
    """Explicit role grant on a spatial node for an actor."""

    id: str
    node_id: str
    actor: str
    role: Role
    granted_by: str
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "node_id": self.node_id,
            "actor": self.actor,
            "role": self.role.value,
            "granted_by": self.granted_by,
            "created_at": self.created_at,
        }


@dataclass(frozen=True, slots=True)
class AuditEntry:
    """Immutable audit log record."""

    id: int
    timestamp: str
    actor: str
    action: str
    target_id: str | None
    details: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "timestamp": self.timestamp,
            "actor": self.actor,
            "action": self.action,
            "target_id": self.target_id,
            "details": self.details,
        }


@dataclass(frozen=True, slots=True)
class RoomMessage:
    """A note or task posted on a room's shared board for humans and AI agents."""

    id: str
    oda_id: str
    actor: str
    actor_kind: str
    kind: str
    content: str
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "oda_id": self.oda_id,
            "actor": self.actor,
            "actor_kind": self.actor_kind,
            "kind": self.kind,
            "content": self.content,
            "created_at": self.created_at,
        }


@dataclass(frozen=True, slots=True)
class StaffAgent:
    """A persistent AI staff member with assigned room, desk, model, and task."""

    id: str
    name: str
    title: str
    model: str
    ollama_url: str
    oda_path: str
    masa_name: str
    task_prompt: str
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "title": self.title,
            "model": self.model,
            "ollama_url": self.ollama_url,
            "oda_path": self.oda_path,
            "masa_name": self.masa_name,
            "task_prompt": self.task_prompt,
            "created_at": self.created_at,
        }


@dataclass(frozen=True, slots=True)
class Node:
    """A spatial or document entity in the distRA hierarchy."""

    id: str
    parent_id: str | None
    node_type: NodeType
    name: str
    owner: str
    metadata: dict[str, Any]
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "parent_id": self.parent_id,
            "node_type": self.node_type.value,
            "name": self.name,
            "owner": self.owner,
            "metadata": self.metadata,
            "created_at": self.created_at,
        }


@dataclass(frozen=True, slots=True)
class Session:
    """An active human or AI agent session bound to a room (Oda) and optional desk (Masa)."""

    id: str
    oda_id: str
    actor: str
    actor_kind: str
    masa_id: str | None
    status: str
    joined_at: str
    last_seen: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "oda_id": self.oda_id,
            "actor": self.actor,
            "actor_kind": self.actor_kind,
            "masa_id": self.masa_id,
            "status": self.status,
            "joined_at": self.joined_at,
            "last_seen": self.last_seen,
        }


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def seconds_since(stamp: str, now: datetime | None = None) -> float:
    """How long ago a time from the database was; endless if it cannot be read."""
    try:
        at = datetime.fromisoformat(stamp)
    except (TypeError, ValueError):
        return math.inf
    return ((now or datetime.now(UTC)) - (at if at.tzinfo else at.replace(tzinfo=UTC))).total_seconds()


def _row_to_node(row: sqlite3.Row) -> Node:
    return Node(
        id=row["id"],
        parent_id=row["parent_id"],
        node_type=NodeType(row["node_type"]),
        name=row["name"],
        owner=row["owner"],
        metadata=json.loads(row["metadata"]),
        created_at=row["created_at"],
    )


def _row_to_session(row: sqlite3.Row) -> Session:
    return Session(
        id=row["id"],
        oda_id=row["oda_id"],
        actor=row["actor"],
        actor_kind=row["actor_kind"],
        masa_id=row["masa_id"],
        status=row["status"],
        joined_at=row["joined_at"],
        last_seen=row["last_seen"],
    )


@contextlib.contextmanager
def _draft(path: Path, text: str) -> Iterator[Path]:
    """A new file next to `path` that nobody else writes to; what is left of it at the end is thrown away."""
    draft = path.with_name(f"{path.name}.{uuid.uuid4().hex[:12]}.tmp")
    try:
        draft.write_text(text, encoding="utf-8", newline="\n")
        yield draft
    finally:
        remove_file(draft)


def patiently(step: Callable[[], T]) -> T:
    """On Windows a file cannot be replaced while somebody reads it, nor be opened at the moment at which that happens."""
    for _ in range(200 if os.name == "nt" else 0):
        try:
            return step()
        except PermissionError:
            time.sleep(0.01)
    return step()


def read_text(path: Path) -> str:
    """What is in a file that somebody may be replacing at this moment; nothing if there is no such file."""
    try:
        return patiently(lambda: path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return ""


def write_text(path: Path, text: str) -> None:
    """Put the new file in place in one step, so that nobody ever reads half of it."""
    with _draft(path, text) as draft:
        patiently(lambda: os.replace(draft, path))


def remove_file(path: Path) -> None:
    """For what nobody needs any more: if it cannot be removed, the log tells whoever looks after the city."""
    try:
        patiently(lambda: path.unlink(missing_ok=True))
    except OSError:
        LOGGER.warning("Could not remove %s", path, exc_info=True)


def write_json(path: Path, data: Any) -> None:
    write_text(path, json.dumps(data, ensure_ascii=False, indent=2))


def world_secret(path: Path) -> str:
    """The secret in this file, 64 hex digits. The first who needs it makes it; if two do at once, both get the same one."""
    if not read_text(path).strip():
        with _draft(path, secrets.token_hex(32)) as draft:
            with contextlib.suppress(OSError):
                draft.chmod(0o600)
            try:
                os.link(draft, path)  # does not touch what another program has put there in the meantime
            except OSError:
                if not read_text(path).strip():  # a file that stayed empty on a full disk, or a file system without links
                    patiently(lambda: os.replace(draft, path))
    return read_text(path).strip()
