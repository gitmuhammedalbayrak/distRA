"""Spatial records and SQLite row adapters, re-exported by the kernel."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from .ontology import NodeType, Role


class KernelError(RuntimeError):
    """Raised when a kernel-level invariant or lookup fails."""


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
