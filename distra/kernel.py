"""distRA kernel: flat-backed spatial registry, strict containment, and multi-agent sessions."""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
import weakref
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .migrations import migrate as migrate_registry
from .ontology import NodeType, OntologyError, Role, allowed_children, parse_node_type, validate_containment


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


class _BorrowedConnection:
    """Proxy delegating to a pooled thread-local connection while ignoring .close()."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)

    def close(self) -> None:
        return None


class _ThreadConnection:
    """Owns one thread's SQLite connection and closes it when that thread's locals are released.

    HTTP servers handle every request on a fresh thread; without this, each request left one
    open connection (and its file handles) behind for the lifetime of the process.
    """

    __slots__ = ("conn", "__weakref__")

    def __init__(self, conn: sqlite3.Connection) -> None:
        self.conn: sqlite3.Connection | None = conn

    def close(self) -> None:
        conn, self.conn = self.conn, None
        if conn is not None:
            try:
                conn.close()
            except sqlite3.Error:
                pass

    def __del__(self) -> None:
        self.close()


class DistraKernel:
    """Core distRA engine managing the flat storage, spatial nodes, and sessions."""

    def __init__(self, root_dir: str | Path, *, strict_acl: bool = False) -> None:
        self.root_dir = Path(root_dir).expanduser().resolve()
        self.strict_acl = strict_acl
        self.evrak_dir = self.root_dir / "evrak_store"
        self.db_path = self.root_dir / "registry.db"
        self.root_dir.mkdir(parents=True, exist_ok=True)
        self.evrak_dir.mkdir(parents=True, exist_ok=True)
        self._local = threading.local()
        self._pool_lock = threading.Lock()
        self._holders: weakref.WeakSet[_ThreadConnection] = weakref.WeakSet()
        self._init_schema()
        self.schema_info = migrate_registry(self._get_conn(), self.db_path)

    @property
    def open_connection_count(self) -> int:
        """Number of live pooled connections (one per thread that is still alive)."""
        with self._pool_lock:
            return sum(1 for h in self._holders if h.conn is not None)

    def _get_conn(self) -> sqlite3.Connection:
        holder: _ThreadConnection | None = getattr(self._local, "holder", None)
        if holder is not None and holder.conn is not None:
            return holder.conn
        # check_same_thread=False only so close() may close it from another thread; each
        # connection is otherwise used exclusively by the thread that created it.
        conn = sqlite3.connect(self.db_path, timeout=30.0, isolation_level=None, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.execute("PRAGMA temp_store = MEMORY")
        holder = _ThreadConnection(conn)
        self._local.holder = holder
        self._local.tx_depth = 0
        with self._pool_lock:
            self._holders.add(holder)
        return conn

    def close(self) -> None:
        """Close all pooled thread-local SQLite connections."""
        with self._pool_lock:
            holders = list(self._holders)
        for h in holders:
            h.close()
        if hasattr(self._local, "holder"):
            delattr(self._local, "holder")
            self._local.tx_depth = 0

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        conn = self._get_conn()
        depth = int(getattr(self._local, "tx_depth", 0))
        sp_name = f"distra_sp_{depth}"
        if depth == 0:
            conn.execute("BEGIN IMMEDIATE")
        else:
            conn.execute(f"SAVEPOINT {sp_name}")
        self._local.tx_depth = depth + 1
        try:
            yield conn
            if depth == 0:
                if conn.in_transaction:
                    conn.execute("COMMIT")
            else:
                conn.execute(f"RELEASE SAVEPOINT {sp_name}")
        except Exception:
            if depth == 0:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
            else:
                conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                conn.execute(f"RELEASE SAVEPOINT {sp_name}")
            raise
        finally:
            self._local.tx_depth = depth

    def _connect_readonly(self) -> _BorrowedConnection:
        return _BorrowedConnection(self._get_conn())

    def _init_schema(self) -> None:
        conn = self._get_conn()
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS nodes (
                id TEXT PRIMARY KEY,
                parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
                node_type TEXT NOT NULL,
                name TEXT NOT NULL,
                owner TEXT NOT NULL,
                metadata TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                UNIQUE(parent_id, node_type, name)
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_nodes_root_unique
            ON nodes(node_type, name)
            WHERE parent_id IS NULL;

            CREATE INDEX IF NOT EXISTS idx_nodes_parent
            ON nodes(parent_id);

            CREATE INDEX IF NOT EXISTS idx_nodes_type
            ON nodes(node_type);

            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                oda_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
                actor TEXT NOT NULL,
                actor_kind TEXT NOT NULL DEFAULT 'human',
                masa_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
                status TEXT NOT NULL DEFAULT 'active',
                joined_at TEXT NOT NULL,
                last_seen TEXT NOT NULL,
                UNIQUE(oda_id, actor)
            );

            CREATE INDEX IF NOT EXISTS idx_sessions_oda_status
            ON sessions(oda_id, status);

            CREATE TABLE IF NOT EXISTS grants (
                id TEXT PRIMARY KEY,
                node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
                actor TEXT NOT NULL,
                role TEXT NOT NULL,
                granted_by TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(node_id, actor)
            );

            CREATE INDEX IF NOT EXISTS idx_grants_node_actor
            ON grants(node_id, actor);

                CREATE TABLE IF NOT EXISTS audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    action TEXT NOT NULL,
                    target_id TEXT,
                    details TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS room_messages (
                    id TEXT PRIMARY KEY,
                    oda_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
                    actor TEXT NOT NULL,
                    actor_kind TEXT NOT NULL DEFAULT 'human',
                    kind TEXT NOT NULL DEFAULT 'note',
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS staff_agents (
                    id TEXT PRIMARY KEY,
                    name TEXT UNIQUE NOT NULL,
                    title TEXT NOT NULL,
                    model TEXT NOT NULL,
                    ollama_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
                    oda_path TEXT NOT NULL,
                    masa_name TEXT NOT NULL DEFAULT 'main',
                    task_prompt TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )

    # ------------------------------------------------------------------
    # Bootstrap & Identity
    # ------------------------------------------------------------------
    def bootstrap_world(
        self,
        *,
        ulke: str = "turkiye",
        arazi: str = "disk0",
        beylik: str = "ana-beylik",
        egemen: str = "hakan",
        saray: str = "saray",
        kat: str = "kat-1",
        oda: str = "ana-oda",
        bolge: str | None = None,
        sehir: str | None = None,
        yonetim_merkezi: str | None = None,
        admin: str | None = None,
    ) -> dict[str, Node]:
        """Create a complete starter hierarchy if it does not yet exist.

        Modern names (#30) are accepted too: ``bolge`` = arazi, ``sehir`` = beylik,
        ``yonetim_merkezi`` = saray, ``admin`` = egemen.
        """
        arazi = bolge or arazi
        beylik = sehir or beylik
        saray = yonetim_merkezi or saray
        egemen = admin or egemen
        ulke_node = self.ensure_node(NodeType.ULKE, ulke, owner=egemen, parent_id=None)
        arazi_node = self.ensure_node(
            NodeType.ARAZI, arazi, owner=egemen, parent_id=ulke_node.id
        )
        beylik_node = self.ensure_node(
            NodeType.BEYLIK, beylik, owner=egemen, parent_id=arazi_node.id
        )
        saray_node = self.ensure_node(
            NodeType.SARAY, saray, owner=egemen, parent_id=beylik_node.id
        )
        kat_node = self.ensure_node(
            NodeType.KAT, kat, owner=egemen, parent_id=saray_node.id
        )
        oda_node = self.ensure_node(
            NodeType.ODA, oda, owner=egemen, parent_id=kat_node.id
        )
        dolap_node = self.ensure_node(
            NodeType.DOLAP, "ana-dolap", owner=egemen, parent_id=oda_node.id
        )
        main_masa = self.get_child_by_name(oda_node.id, "main", NodeType.MASA)
        assert main_masa is not None

        # Seed welcoming onboarding items on the sovereign's main desk if empty.
        if not self.list_children(main_masa.id):
            self.write_evrak(
                main_masa.id,
                "distRA-Nedir.txt",
                (
                    "distRA'ya Hoş Geldiniz!\n\n"
                    "Şu an ülkenin egemeninin sarayındaki ana odanın baş masasının (MASA'NIN ÜSTÜ) üzerindesiniz.\n"
                    "Bu işletim sisteminde klasör içinde klasör yoktur:\n"
                    "- Ülke -> Arazi (Disk) -> Beylik (Root) -> Saray / Bina (User)\n"
                    "- Kat (Çalışma Alanı) -> Oda (Oturum) -> Masa & Dolap -> Klasör -> Dosya -> Evrak\n\n"
                    "Soldaki mimari haritadan binalar, katlar ve odalar arasında gezinebilir;\n"
                    "masadaki 'Sistem-Ayrintilari' mavi klasörünü açıp sistem belgelerini inceleyebilirsiniz."
                ),
                owner=egemen,
            )
            klasor = self.create_node(
                NodeType.KLASOR, "Sistem-Ayrintilari", owner=egemen, parent_id=main_masa.id
            )
            d1 = self.create_node(
                NodeType.DOSYA, "Mimari-ve-Kurallar", owner=egemen, parent_id=klasor.id
            )
            self.write_evrak(
                d1.id,
                "12-Katman-Kurallari.txt",
                (
                    "12 Katmanlı Mekânsal Ontoloji:\n"
                    "1. Hiçbir nesne kendi türünden bir nesneyi içeremez.\n"
                    "2. Bir beylikte en fazla 1 Saray olabilir; birden fazla Bina yapılabilir.\n"
                    "3. Her oturum bir Odadır; boş, masalı veya dolaplı olabilir.\n"
                    "4. Sağ-tık menüsü bulunduğunuz mekâna göre dinamik üretilir."
                ),
                owner=egemen,
            )
            d2 = self.create_node(
                NodeType.DOSYA, "AI-Ajan-ve-Yetkiler", owner=egemen, parent_id=klasor.id
            )
            self.write_evrak(
                d2.id,
                "Ajan-Oturum-Rehberi.txt",
                (
                    "AI Ajan ve Yetki Yönetimi:\n"
                    "- İnsanlar ve AI ajanlar aynı odaya katılıp kendi masalarını atabilir.\n"
                    "- 'Personel & AI' sekmesinden kalıcı ajanlar tanımlayıp ülke/bina/oda yetkileri verebilirsiniz.\n"
                    "- Yerel Ollama veya MCP (stdio) üzerinden ajanları doğrudan bağlayabilirsiniz."
                ),
                owner=egemen,
            )

        return {
            "ulke": ulke_node,
            "arazi": arazi_node,
            "beylik": beylik_node,
            "saray": saray_node,
            "kat": kat_node,
            "oda": oda_node,
            "masa": main_masa,
            "dolap": dolap_node,
        }

    # ------------------------------------------------------------------
    # Node CRUD & Containment Enforcement
    # ------------------------------------------------------------------
    def create_node(
        self,
        node_type: NodeType,
        name: str,
        *,
        owner: str,
        parent_id: str | None = None,
        metadata: dict[str, Any] | None = None,
        create_main_desk: bool = True,
    ) -> Node:
        """Create a new spatial or document node while enforcing all invariants."""
        clean_name = name.strip()
        if not clean_name or "/" in clean_name:
            raise KernelError("İsim boş olamaz ve '/' karakteri içeremez.")

        if self.strict_acl and parent_id is not None:
            self.require_write_access(owner, parent_id)

        meta_json = json.dumps(metadata or {}, ensure_ascii=False)
        now = _now_iso()
        node_id = uuid.uuid4().hex[:12]

        with self._tx() as conn:
            parent_type: NodeType | None = None
            if parent_id is not None:
                parent_row = conn.execute(
                    "SELECT id, node_type FROM nodes WHERE id = ?", (parent_id,)
                ).fetchone()
                if parent_row is None:
                    raise KernelError(f"Üst düğüm bulunamadı: {parent_id}")
                parent_type = NodeType(parent_row["node_type"])

            validate_containment(node_type, parent_type)

            # Enforce single palace per hegemony (Beylik).
            if node_type == NodeType.SARAY and parent_id is not None:
                existing_saray = conn.execute(
                    "SELECT id, name FROM nodes WHERE parent_id = ? AND node_type = ?",
                    (parent_id, NodeType.SARAY.value),
                ).fetchone()
                if existing_saray is not None:
                    raise OntologyError(
                        f"Bir hegemonyada birden fazla saray olmaz "
                        f"(mevcut saray: '{existing_saray['name']}')."
                    )

            try:
                conn.execute(
                    """
                    INSERT INTO nodes (id, parent_id, node_type, name, owner, metadata, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        node_id,
                        parent_id,
                        node_type.value,
                        clean_name,
                        owner,
                        meta_json,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise KernelError(
                    f"Bu konumda '{clean_name}' ({node_type.value}) zaten mevcut."
                ) from exc

            # Every room (Oda) automatically gets a 'main' desk (Masa).
            if node_type == NodeType.ODA and create_main_desk:
                conn.execute(
                    """
                    INSERT INTO nodes (id, parent_id, node_type, name, owner, metadata, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        uuid.uuid4().hex[:12],
                        node_id,
                        NodeType.MASA.value,
                        "main",
                        owner,
                        json.dumps({"role": "main"}, ensure_ascii=False),
                        now,
                    ),
                )

            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            assert row is not None
            self._audit(conn, owner, "create", node_id, f"{node_type.value}:{clean_name}")
            return _row_to_node(row)

    def ensure_node(
        self,
        node_type: NodeType,
        name: str,
        *,
        owner: str,
        parent_id: str | None = None,
    ) -> Node:
        """Return an existing node at (parent_id, node_type, name) or create it."""
        existing = self.get_child_by_name(parent_id, name, node_type)
        if existing is not None:
            return existing
        return self.create_node(node_type, name, owner=owner, parent_id=parent_id)

    def has_node(self, node_id: str) -> bool:
        conn = self._connect_readonly()
        return conn.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone() is not None

    def get_node(self, node_id: str) -> Node:
        conn = self._connect_readonly()
        try:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if row is None:
                raise KernelError(f"Düğüm bulunamadı: {node_id}")
            return _row_to_node(row)
        finally:
            conn.close()

    def get_child_by_name(
        self,
        parent_id: str | None,
        name: str,
        node_type: NodeType | None = None,
    ) -> Node | None:
        conn = self._connect_readonly()
        try:
            if parent_id is None:
                if node_type is not None:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id IS NULL AND name = ? AND node_type = ?",
                        (name, node_type.value),
                    ).fetchone()
                else:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id IS NULL AND name = ?",
                        (name,),
                    ).fetchone()
            else:
                if node_type is not None:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id = ? AND name = ? AND node_type = ?",
                        (parent_id, name, node_type.value),
                    ).fetchone()
                else:
                    row = conn.execute(
                        "SELECT * FROM nodes WHERE parent_id = ? AND name = ?",
                        (parent_id, name),
                    ).fetchone()
            return _row_to_node(row) if row is not None else None
        finally:
            conn.close()

    def allowed_children_for(self, parent_id: str | None) -> list[NodeType]:
        """Return the exact node types that can currently be created inside `parent_id`.

        Used by both the shell and future OS/desktop context menus ('Sağ Tık -> Yeni').
        """
        if parent_id is None:
            return list(allowed_children(None))

        parent = self.get_node(parent_id)
        candidates = list(allowed_children(parent.node_type))
        if parent.node_type == NodeType.BEYLIK and NodeType.SARAY in candidates:
            has_saray = any(
                c.node_type == NodeType.SARAY for c in self.list_children(parent.id)
            )
            if has_saray:
                candidates.remove(NodeType.SARAY)
        return candidates

    def list_children(
        self, parent_id: str | None, node_type: NodeType | None = None
    ) -> list[Node]:
        conn = self._connect_readonly()
        try:
            if parent_id is None:
                query = "SELECT * FROM nodes WHERE parent_id IS NULL"
                params: tuple[Any, ...] = ()
            else:
                query = "SELECT * FROM nodes WHERE parent_id = ?"
                params = (parent_id,)

            if node_type is not None:
                query += " AND node_type = ?"
                params = (*params, node_type.value)

            query += " ORDER BY node_type, name"
            rows = conn.execute(query, params).fetchall()
            return [_row_to_node(r) for r in rows]
        finally:
            conn.close()

    def list_nodes_by_type(
        self, node_type: NodeType, *, ancestor_id: str | None = None
    ) -> list[Node]:
        """Return all nodes matching `node_type`, optionally scoped under `ancestor_id`."""
        conn = self._connect_readonly()
        try:
            if ancestor_id is None:
                rows = conn.execute(
                    "SELECT * FROM nodes WHERE node_type = ? ORDER BY created_at, name",
                    (node_type.value,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    WITH RECURSIVE sub(id) AS (
                        SELECT id FROM nodes WHERE id = ?
                        UNION ALL
                        SELECT n.id FROM nodes n
                        JOIN sub s ON n.parent_id = s.id
                    )
                    SELECT n.* FROM nodes n
                    JOIN sub s ON n.id = s.id
                    WHERE n.node_type = ?
                    ORDER BY n.created_at, n.name
                    """,
                    (ancestor_id, node_type.value),
                ).fetchall()
            return [_row_to_node(r) for r in rows]
        finally:
            conn.close()

    def get_ancestors(self, node_id: str) -> list[Node]:
        """Return path from root (Ulke) down to `node_id`."""
        chain: list[Node] = []
        current_id: str | None = node_id
        conn = self._connect_readonly()
        try:
            while current_id is not None:
                row = conn.execute(
                    "SELECT * FROM nodes WHERE id = ?", (current_id,)
                ).fetchone()
                if row is None:
                    raise KernelError(f"Düğüm bulunamadı: {current_id}")
                node = _row_to_node(row)
                chain.append(node)
                current_id = node.parent_id
        finally:
            conn.close()
        chain.reverse()
        return chain

    def format_path(self, node_id: str) -> str:
        ancestors = self.get_ancestors(node_id)
        return "/" + "/".join(f"{n.node_type.value}:{n.name}" for n in ancestors)

    def resolve_path(self, path_expr: str, current_id: str | None = None) -> Node:
        """Resolve an absolute (/ulke/arazi/...) or relative path expression.

        Segments may be `name` or `type:name` (e.g. `ulke:turkiye` or `turkiye`).
        """
        raw = path_expr.strip()
        if not raw or raw == "/":
            roots = self.list_children(None)
            if not roots:
                raise KernelError("Henüz hiçbir ülke tanımlanmamış.")
            return roots[0]

        if raw.startswith("/"):
            cursor_id: str | None = None
            parts = [p for p in raw.split("/") if p]
        else:
            cursor_id = current_id
            parts = [p for p in raw.split("/") if p]

        node: Node | None = None
        for part in parts:
            if part == ".":
                if cursor_id is None:
                    raise KernelError("Kök dizinde '.' çözülemez.")
                node = self.get_node(cursor_id)
                continue
            if part == "..":
                if cursor_id is None:
                    raise KernelError("Zaten en üst düzeydesiniz.")
                cur = self.get_node(cursor_id)
                cursor_id = cur.parent_id
                node = self.get_node(cursor_id) if cursor_id is not None else None
                continue

            if ":" in part:
                type_str, name = part.split(":", 1)
                try:
                    ntype = parse_node_type(type_str)
                except OntologyError as exc:
                    raise KernelError(f"Bilinmeyen düğüm tipi: {type_str}") from exc
                match = self.get_child_by_name(cursor_id, name, ntype)
            else:
                matches = [
                    c for c in self.list_children(cursor_id) if c.name == part
                ]
                if len(matches) > 1:
                    types = ", ".join(m.node_type.value for m in matches)
                    raise KernelError(
                        f"'{part}' adı birden fazla tipte var ({types}); "
                        f"'{matches[0].node_type.value}:{part}' şeklinde belirtin."
                    )
                match = matches[0] if matches else None

            if match is None:
                raise KernelError(f"Konum bulunamadı: '{part}'")
            cursor_id = match.id
            node = match

        if node is None:
            raise KernelError(f"Yol çözülemedi: '{path_expr}'")
        return node

    def rename_node(
        self, node_id: str, new_name: str, *, actor: str | None = None
    ) -> Node:
        """Rename a spatial or document node while enforcing uniqueness and ACL."""
        clean_name = new_name.strip()
        if not clean_name or "/" in clean_name:
            raise KernelError("Yeni isim boş olamaz ve '/' karakteri içeremez.")
        if self.strict_acl and actor is not None:
            self.require_write_access(actor, node_id)

        with self._tx() as conn:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if row is None:
                raise KernelError(f"Yeniden adlandırılacak düğüm bulunamadı: {node_id}")
            try:
                conn.execute(
                    "UPDATE nodes SET name = ? WHERE id = ?", (clean_name, node_id)
                )
            except sqlite3.IntegrityError as exc:
                raise KernelError(
                    f"Bu konumda '{clean_name}' ({row['node_type']}) zaten mevcut."
                ) from exc
            self._audit(
                conn,
                actor or row["owner"],
                "rename",
                node_id,
                f"{row['name']} -> {clean_name}",
            )
            updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            assert updated is not None
            return _row_to_node(updated)

    def update_node_metadata(
        self,
        node_id: str,
        patch: dict[str, Any],
        *,
        actor: str | None = None,
        merge: bool = True,
    ) -> Node:
        """Update or merge JSON metadata on a node while enforcing ACL."""
        if self.strict_acl and actor is not None:
            self.require_write_access(actor, node_id)

        with self._tx() as conn:
            row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if row is None:
                raise KernelError(f"Güncellenecek düğüm bulunamadı: {node_id}")
            current_meta = json.loads(row["metadata"]) if merge else {}
            if not isinstance(current_meta, dict):
                current_meta = {}
            new_meta = {**current_meta, **patch} if merge else dict(patch)
            conn.execute(
                "UPDATE nodes SET metadata = ? WHERE id = ?",
                (json.dumps(new_meta, ensure_ascii=False), node_id),
            )
            self._audit(
                conn,
                actor or row["owner"],
                "update_metadata",
                node_id,
                f"{row['node_type']}:{row['name']}",
            )
            updated = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            assert updated is not None
            return _row_to_node(updated)

    def move_node(self, node_id: str, new_parent_id: str) -> Node:
        """Move a node to a new parent while enforcing all spatial invariants."""
        with self._tx() as conn:
            node_row = conn.execute(
                "SELECT * FROM nodes WHERE id = ?", (node_id,)
            ).fetchone()
            if node_row is None:
                raise KernelError(f"Taşınacak düğüm bulunamadı: {node_id}")
            node_type = NodeType(node_row["node_type"])

            parent_row = conn.execute(
                "SELECT * FROM nodes WHERE id = ?", (new_parent_id,)
            ).fetchone()
            if parent_row is None:
                raise KernelError(f"Hedef konum bulunamadı: {new_parent_id}")
            parent_type = NodeType(parent_row["node_type"])

            validate_containment(node_type, parent_type)

            if node_type == NodeType.SARAY:
                existing_saray = conn.execute(
                    "SELECT id, name FROM nodes WHERE parent_id = ? AND node_type = ? AND id != ?",
                    (new_parent_id, NodeType.SARAY.value, node_id),
                ).fetchone()
                if existing_saray is not None:
                    raise OntologyError(
                        f"Hedef hegemonyada zaten saray var ('{existing_saray['name']}')."
                    )

            try:
                conn.execute(
                    "UPDATE nodes SET parent_id = ? WHERE id = ?",
                    (new_parent_id, node_id),
                )
            except sqlite3.IntegrityError as exc:
                raise KernelError(
                    f"Hedef konumda '{node_row['name']}' ({node_type.value}) zaten var."
                ) from exc

            updated = conn.execute(
                "SELECT * FROM nodes WHERE id = ?", (node_id,)
            ).fetchone()
            assert updated is not None
            return _row_to_node(updated)

    def relocate_land(self, arazi_id: str, target_ulke_name: str, *, owner: str) -> Node:
        """Relocate an Arazi (hard disk) to another Ulke (network sovereignty)."""
        ulke_node = self.ensure_node(
            NodeType.ULKE, target_ulke_name, owner=owner, parent_id=None
        )
        return self.move_node(arazi_id, ulke_node.id)

    def delete_node(self, node_id: str, *, actor: str | None = None) -> int:
        """Delete a node and its descendants, removing any flat evrak blobs."""
        if self.strict_acl and actor is not None:
            self.require_write_access(actor, node_id)
        evrak_ids: list[str] = []
        with self._tx() as conn:
            target = conn.execute(
                "SELECT id FROM nodes WHERE id = ?", (node_id,)
            ).fetchone()
            if target is None:
                raise KernelError(f"Silinecek düğüm bulunamadı: {node_id}")

            # Collect all descendant evrak IDs before cascade delete.
            rows = conn.execute(
                """
                WITH RECURSIVE sub(id, node_type) AS (
                    SELECT id, node_type FROM nodes WHERE id = ?
                    UNION ALL
                    SELECT n.id, n.node_type FROM nodes n
                    JOIN sub s ON n.parent_id = s.id
                )
                SELECT id, node_type FROM sub
                """,
                (node_id,),
            ).fetchall()
            evrak_ids = [
                r["id"] for r in rows if r["node_type"] == NodeType.EVRAK.value
            ]
            total = len(rows)
            conn.execute("DELETE FROM nodes WHERE id = ?", (node_id,))

        for eid in evrak_ids:
            blob = self.evrak_dir / f"{eid}.dat"
            if blob.exists():
                blob.unlink()
        return total

    # ------------------------------------------------------------------
    # Evrak (Flat Blob Store)
    # ------------------------------------------------------------------
    def write_evrak(
        self,
        parent_id: str,
        name: str,
        content: str,
        *,
        owner: str,
        metadata: dict[str, Any] | None = None,
    ) -> Node:
        """Create or update an Evrak inside a Dosya or directly on a Masa."""
        parent = self.get_node(parent_id)
        validate_containment(NodeType.EVRAK, parent.node_type)

        byte_len = len(content.encode("utf-8"))
        existing = self.get_child_by_name(parent_id, name, NodeType.EVRAK)
        if existing is None:
            init_meta = {**(metadata or {}), "bytes": byte_len}
            evrak_node = self.create_node(
                NodeType.EVRAK,
                name,
                owner=owner,
                parent_id=parent_id,
                metadata=init_meta,
            )
        else:
            if self.strict_acl:
                self.require_write_access(owner, existing.id)
            evrak_node = existing
            merged_meta = {**existing.metadata, **(metadata or {}), "bytes": byte_len}
            with self._tx() as conn:
                conn.execute(
                    "UPDATE nodes SET metadata = ? WHERE id = ?",
                    (
                        json.dumps(merged_meta, ensure_ascii=False),
                        evrak_node.id,
                    ),
                )
            evrak_node = self.get_node(evrak_node.id)

        blob_path = self.evrak_dir / f"{evrak_node.id}.dat"
        blob_path.write_text(content, encoding="utf-8")
        return evrak_node

    def read_evrak(self, evrak_id: str) -> str:
        node = self.get_node(evrak_id)
        if node.node_type != NodeType.EVRAK:
            raise KernelError(f"'{node.name}' bir evrak değil ({node.node_type.value}).")
        blob_path = self.evrak_dir / f"{node.id}.dat"
        if not blob_path.exists():
            return ""
        return blob_path.read_text(encoding="utf-8")

    # ------------------------------------------------------------------
    # Sessions & Multi-Agent Room Presence (Oda = Oturum)
    # ------------------------------------------------------------------
    def join_room(
        self,
        oda_id: str,
        *,
        actor: str,
        actor_kind: str = "human",
        masa_name: str | None = "main",
        create_masa: bool = False,
    ) -> Session:
        """Enter a room (Oda = Oturum) and sit at a desk (Masa), optionally creating one."""
        if actor_kind not in ("human", "agent", "visitor"):
            raise KernelError("actor_kind 'human', 'agent' veya 'visitor' olmalıdır.")

        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            raise KernelError(
                f"Oturum yalnızca bir 'oda' içinde açılabilir ('{oda.node_type.value}' değil)."
            )
        if self.strict_acl:
            self.require_room_access(actor, oda_id)

        masa = self.get_child_by_name(oda_id, masa_name, NodeType.MASA) if masa_name else None
        if masa is None:
            if create_masa and masa_name:
                masa = self.create_node(
                    NodeType.MASA,
                    masa_name,
                    owner=actor,
                    parent_id=oda_id,
                    metadata={"kind": actor_kind},
                )
            elif actor_kind == "visitor":
                masa = None
            else:
                raise KernelError(f"Odada '{masa_name}' masası bulunamadı.")

        masa_id = masa.id if masa is not None else None
        now = _now_iso()
        session_id = uuid.uuid4().hex[:12]
        with self._tx() as conn:
            existing = conn.execute(
                "SELECT id FROM sessions WHERE oda_id = ? AND actor = ?",
                (oda_id, actor),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    """
                    UPDATE sessions
                    SET actor_kind = ?, masa_id = ?, status = 'active', last_seen = ?
                    WHERE id = ?
                    """,
                    (actor_kind, masa_id, now, existing["id"]),
                )
                sid = existing["id"]
            else:
                conn.execute(
                    """
                    INSERT INTO sessions (id, oda_id, actor, actor_kind, masa_id, status, joined_at, last_seen)
                    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (session_id, oda_id, actor, actor_kind, masa_id, now, now),
                )
                sid = session_id

            row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
            assert row is not None
            return _row_to_session(row)

    def leave_room(self, oda_id: str, actor: str) -> None:
        with self._tx() as conn:
            conn.execute(
                "UPDATE sessions SET status = 'left', last_seen = ? WHERE oda_id = ? AND actor = ?",
                (_now_iso(), oda_id, actor),
            )

    def list_room_sessions(self, oda_id: str, *, active_only: bool = True) -> list[Session]:
        conn = self._connect_readonly()
        try:
            if active_only:
                rows = conn.execute(
                    "SELECT * FROM sessions WHERE oda_id = ? AND status = 'active' ORDER BY joined_at",
                    (oda_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM sessions WHERE oda_id = ? ORDER BY joined_at",
                    (oda_id,),
                ).fetchall()
            return [_row_to_session(r) for r in rows]
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Live presence (humans walking around & remote visitors)
    # ------------------------------------------------------------------
    PRESENCE_TTL_SECONDS = 45.0

    def move_presence(self, oda_id: str | None, *, actor: str, actor_kind: str = "human") -> Session | None:
        """Place ``actor`` in ``oda_id`` (or nowhere when ``None``) and refresh its heartbeat.

        Any other active session of the same actor and kind is closed, so a walking
        person is only ever in one room. Agents keep using :meth:`join_room`.
        Callers are responsible for venue rules; strict Room ACL is enforced here.
        """
        if actor_kind not in ("human", "visitor"):
            raise KernelError("Canlı konum yalnızca 'human' veya 'visitor' için tutulur.")
        actor = (actor or "").strip()
        if not actor:
            raise KernelError("actor gerekli")
        if oda_id is not None:
            oda = self.get_node(oda_id)
            if oda.node_type != NodeType.ODA:
                raise KernelError("Canlı konum yalnızca bir 'oda' olabilir.")
            if self.strict_acl:
                self.require_room_access(actor, oda_id)
        now = _now_iso()
        with self._tx() as conn:
            conn.execute(
                """
                UPDATE sessions SET status = 'left', last_seen = ?
                WHERE actor = ? AND actor_kind = ? AND status = 'active' AND (? IS NULL OR oda_id != ?)
                """,
                (now, actor, actor_kind, oda_id, oda_id),
            )
            if oda_id is None:
                return None
            existing = conn.execute(
                "SELECT id, masa_id FROM sessions WHERE oda_id = ? AND actor = ?",
                (oda_id, actor),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    "UPDATE sessions SET actor_kind = ?, status = 'active', last_seen = ? WHERE id = ?",
                    (actor_kind, now, existing["id"]),
                )
                sid = existing["id"]
            else:
                sid = uuid.uuid4().hex[:12]
                conn.execute(
                    """
                    INSERT INTO sessions (id, oda_id, actor, actor_kind, masa_id, status, joined_at, last_seen)
                    VALUES (?, ?, ?, ?, NULL, 'active', ?, ?)
                    """,
                    (sid, oda_id, actor, actor_kind, now, now),
                )
            row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
            assert row is not None
            return _row_to_session(row)

    @classmethod
    def session_is_live(cls, session: Session, *, now: datetime | None = None) -> bool:
        """Agents are always shown; humans/visitors only while their heartbeat is fresh."""
        if session.status != "active":
            return False
        if session.actor_kind == "agent":
            return True
        try:
            seen = datetime.fromisoformat(session.last_seen)
        except (TypeError, ValueError):
            return False
        ref = now or datetime.now(UTC)
        if seen.tzinfo is None:
            seen = seen.replace(tzinfo=UTC)
        return (ref - seen).total_seconds() <= cls.PRESENCE_TTL_SECONDS

    def list_live_presence(self) -> dict[str, list[Session]]:
        """Return live sessions grouped by room id (see :meth:`session_is_live`)."""
        conn = self._connect_readonly()
        rows = conn.execute("SELECT * FROM sessions WHERE status = 'active' ORDER BY joined_at").fetchall()
        now = datetime.now(UTC)
        out: dict[str, list[Session]] = {}
        for r in rows:
            s = _row_to_session(r)
            if self.session_is_live(s, now=now):
                out.setdefault(s.oda_id, []).append(s)
        return out

    # ------------------------------------------------------------------
    # Permissions, Sovereignty Grants & Audit Log
    # ------------------------------------------------------------------
    def _audit(
        self,
        conn: sqlite3.Connection,
        actor: str,
        action: str,
        target_id: str | None,
        details: str = "",
    ) -> None:
        conn.execute(
            """
            INSERT INTO audit_log (timestamp, actor, action, target_id, details)
            VALUES (?, ?, ?, ?, ?)
            """,
            (_now_iso(), actor, action, target_id, details),
        )

    def list_audit_log(self, limit: int = 50) -> list[AuditEntry]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute(
                "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            return [
                AuditEntry(
                    id=r["id"],
                    timestamp=r["timestamp"],
                    actor=r["actor"],
                    action=r["action"],
                    target_id=r["target_id"],
                    details=r["details"],
                )
                for r in rows
            ]
        finally:
            conn.close()

    def effective_role(self, actor: str, node_id: str) -> Role | None:
        """Compute the highest effective Role `actor` holds on `node_id` via ownership or grants."""
        ancestors = self.get_ancestors(node_id)
        rank = {
            Role.ZIYARETCI: 1,
            Role.ESYA_SAHIBI: 2,
            Role.SAHIP: 3,
            Role.EGEMEN: 4,
        }
        best: Role | None = None

        conn = self._connect_readonly()
        try:
            for anc in ancestors:
                if anc.owner == actor:
                    cand = (
                        Role.EGEMEN
                        if anc.node_type in (NodeType.BEYLIK, NodeType.ARAZI, NodeType.ULKE)
                        else Role.SAHIP
                    )
                    if best is None or rank[cand] > rank[best]:
                        best = cand

                row = conn.execute(
                    "SELECT role FROM grants WHERE node_id = ? AND actor = ?",
                    (anc.id, actor),
                ).fetchone()
                if row is not None:
                    cand = Role(row["role"])
                    if best is None or rank[cand] > rank[best]:
                        best = cand
        finally:
            conn.close()
        return best

    def require_write_access(self, actor: str, node_id: str) -> Role:
        """Ensure `actor` has write permission on `node_id`."""
        role = self.effective_role(actor, node_id)
        if role is None or role == Role.ZIYARETCI:
            raise PermissionDeniedError(
                f"'{actor}' bu konumda yazma/değiştirme yetkisine sahip değil."
            )
        return role

    def find_parent_building(self, node_id: str) -> Node | None:
        """Return the enclosing BINA or SARAY node for `node_id` (or `node_id` itself)."""
        for anc in reversed(self.get_ancestors(node_id)):
            if anc.node_type in (NodeType.BINA, NodeType.SARAY):
                return anc
        return None

    def get_public_profile(self, node_id: str) -> dict[str, Any] | None:
        """Return the `public_profile` dictionary on a building (or enclosing building), if any."""
        bnode = self.find_parent_building(node_id)
        if bnode is None:
            return None
        prof = (bnode.metadata or {}).get("public_profile")
        return prof if isinstance(prof, dict) else None

    def is_staff_only_room(self, node_id: str) -> bool:
        """Return True if `node_id` or any ancestor is marked `staff_only` or `private_archive`."""
        for anc in self.get_ancestors(node_id):
            meta = anc.metadata or {}
            if meta.get("staff_only") or meta.get("private_archive"):
                return True
        return False

    def is_actor_muted(self, actor: str, node_id: str) -> bool:
        """Return True if `actor` is muted in the enclosing public venue."""
        prof = self.get_public_profile(node_id)
        if prof is None:
            return False
        muted = prof.get("muted_actors") or []
        return actor in muted

    def can_read(self, actor: str, node_id: str) -> bool:
        """Evaluate whether `actor` may read/inspect `node_id` honoring staff_only, bans, grants, and public venues."""
        ancestors = self.get_ancestors(node_id)
        target = ancestors[-1]
        role = self.effective_role(actor, node_id)

        # Staff-only / private archive isolation: never open to public guests or building-level ZIYARETCI.
        restricted_anc = next(
            (
                a
                for a in reversed(ancestors)
                if (a.metadata or {}).get("staff_only") or (a.metadata or {}).get("private_archive")
            ),
            None,
        )
        if restricted_anc is not None:
            if role in (Role.EGEMEN, Role.SAHIP, Role.ESYA_SAHIBI):
                return True
            if role == Role.ZIYARETCI:
                # Only allow ZIYARETCI if granted directly at/below the restricted room itself, never from parent building.
                room_level_role = self._direct_grant_role(actor, restricted_anc.id)
                return room_level_role in (Role.ZIYARETCI, Role.ESYA_SAHIBI, Role.SAHIP, Role.EGEMEN)
            return False

        # Banned visitor on a public venue
        prof = self.get_public_profile(node_id)
        if prof is not None and actor in (prof.get("banned_actors") or []):
            if role not in (Role.EGEMEN, Role.SAHIP):
                return False

        if role in (Role.EGEMEN, Role.SAHIP, Role.ESYA_SAHIBI, Role.ZIYARETCI):
            return True

        # Public venue access (cafe, library, etc.)
        if prof is not None:
            access = str(prof.get("access", "closed"))
            if access == "closed":
                return False
            if access == "invited" and actor not in (prof.get("invited_actors") or []):
                return False
            if prof.get("kind") == "library" and target.node_type == NodeType.EVRAK:
                return bool((target.metadata or {}).get("published"))
            return True

        return False

    def _direct_grant_role(self, actor: str, node_id: str) -> Role | None:
        conn = self._connect_readonly()
        try:
            row = conn.execute(
                "SELECT role FROM grants WHERE node_id = ? AND actor = ?",
                (node_id, actor),
            ).fetchone()
            return Role(row["role"]) if row is not None else None
        finally:
            conn.close()

    def require_read_access(self, actor: str, node_id: str) -> None:
        """Enforce read/visit permission on `node_id` when `strict_acl` is enabled."""
        if self.strict_acl and not self.can_read(actor, node_id):
            raise PermissionDeniedError(
                f"'{actor}' bu kaynağa okuma/erişim yetkisine sahip değil."
            )

    def can_enter_room(self, actor: str, oda_id: str) -> bool:
        """Return True if `oda_id` is a room and `actor` is allowed to enter it."""
        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            return False
        return self.can_read(actor, oda_id)

    def require_room_access(self, actor: str, oda_id: str) -> None:
        """Ensure `actor` can enter room `oda_id` when `strict_acl` is enabled."""
        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            raise KernelError("Geçerli bir 'oda' düğümü gerekli.")
        if self.strict_acl and not self.can_enter_room(actor, oda_id):
            raise PermissionDeniedError(
                f"'{actor}' '{oda.name}' odasına giriş yetkisine sahip değil."
            )

    def grant_access(
        self,
        node_id: str,
        target_actor: str,
        role: Role,
        *,
        by_actor: str,
    ) -> Grant:
        """Grant `role` on `node_id` to `target_actor`."""
        node = self.get_node(node_id)
        if self.strict_acl:
            caller_role = self.effective_role(by_actor, node_id)
            if caller_role not in (Role.EGEMEN, Role.SAHIP):
                raise PermissionDeniedError(
                    f"'{by_actor}' '{node.name}' üzerinde yetki dağıtma hakkına sahip değil."
                )

        now = _now_iso()
        grant_id = uuid.uuid4().hex[:12]
        with self._tx() as conn:
            existing = conn.execute(
                "SELECT id FROM grants WHERE node_id = ? AND actor = ?",
                (node_id, target_actor),
            ).fetchone()
            if existing is not None:
                conn.execute(
                    "UPDATE grants SET role = ?, granted_by = ?, created_at = ? WHERE id = ?",
                    (role.value, by_actor, now, existing["id"]),
                )
                gid = existing["id"]
            else:
                conn.execute(
                    """
                    INSERT INTO grants (id, node_id, actor, role, granted_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (grant_id, node_id, target_actor, role.value, by_actor, now),
                )
                gid = grant_id
            self._audit(
                conn,
                by_actor,
                "grant",
                node_id,
                f"{target_actor} -> {role.value}",
            )
            row = conn.execute("SELECT * FROM grants WHERE id = ?", (gid,)).fetchone()
            assert row is not None
            return Grant(
                id=row["id"],
                node_id=row["node_id"],
                actor=row["actor"],
                role=Role(row["role"]),
                granted_by=row["granted_by"],
                created_at=row["created_at"],
            )

    def revoke_access(self, node_id: str, target_actor: str, *, by_actor: str) -> bool:
        if self.strict_acl:
            caller_role = self.effective_role(by_actor, node_id)
            if caller_role not in (Role.EGEMEN, Role.SAHIP):
                raise PermissionDeniedError(
                    f"'{by_actor}' yetki geri alma hakkına sahip değil."
                )
        with self._tx() as conn:
            cur = conn.execute(
                "DELETE FROM grants WHERE node_id = ? AND actor = ?",
                (node_id, target_actor),
            )
            self._audit(conn, by_actor, "revoke", node_id, target_actor)
            return cur.rowcount > 0

    def list_grants(self, node_id: str) -> list[Grant]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute(
                "SELECT * FROM grants WHERE node_id = ? ORDER BY created_at",
                (node_id,),
            ).fetchall()
            return [
                Grant(
                    id=r["id"],
                    node_id=r["node_id"],
                    actor=r["actor"],
                    role=Role(r["role"]),
                    granted_by=r["granted_by"],
                    created_at=r["created_at"],
                )
                for r in rows
            ]
        finally:
            conn.close()

    def transfer_governance(self, sehir_id: str, new_admin: str, *, by_actor: str) -> Node:
        """Modern name (#30) for :meth:`transfer_crown`: hand a city over to a new administrator."""
        return self.transfer_crown(sehir_id, new_admin, by_actor=by_actor)

    def transfer_crown(
        self, beylik_id: str, new_egemen: str, *, by_actor: str
    ) -> Node:
        """Transfer sovereignty (taç devri) of a Beylik to `new_egemen`."""
        beylik = self.get_node(beylik_id)
        if beylik.node_type != NodeType.BEYLIK:
            raise KernelError("Taç devri yalnızca bir 'beylik' üzerinde yapılabilir.")
        if self.strict_acl and beylik.owner != by_actor:
            if self.effective_role(by_actor, beylik_id) != Role.EGEMEN:
                raise PermissionDeniedError(
                    f"'{by_actor}' bu beyliğin tacını devretme yetkisine sahip değil."
                )
        with self._tx() as conn:
            conn.execute(
                "UPDATE nodes SET owner = ? WHERE id = ?", (new_egemen, beylik_id)
            )
            self._audit(
                conn,
                by_actor,
                "transfer_crown",
                beylik_id,
                f"{beylik.owner} -> {new_egemen}",
            )
        return self.get_node(beylik_id)

    # ------------------------------------------------------------------
    # Room Message Board & Task Queue (Human + AI Agent Collaboration)
    # ------------------------------------------------------------------
    def post_room_message(
        self,
        oda_id: str,
        *,
        actor: str,
        content: str,
        actor_kind: str = "human",
        kind: str = "note",
    ) -> RoomMessage:
        """Post a note or task on a room's shared board."""
        if kind not in ("note", "task", "done"):
            raise KernelError("Mesaj türü 'note', 'task' veya 'done' olmalıdır.")
        oda = self.get_node(oda_id)
        if oda.node_type != NodeType.ODA:
            raise KernelError("Mesaj panosu yalnızca bir 'oda' içinde bulunur.")

        msg_id = uuid.uuid4().hex[:12]
        now = _now_iso()
        with self._tx() as conn:
            conn.execute(
                """
                INSERT INTO room_messages (id, oda_id, actor, actor_kind, kind, content, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (msg_id, oda_id, actor, actor_kind, kind, content, now),
            )
            self._audit(conn, actor, f"board_{kind}", oda_id, content[:120])
        return RoomMessage(
            id=msg_id,
            oda_id=oda_id,
            actor=actor,
            actor_kind=actor_kind,
            kind=kind,
            content=content,
            created_at=now,
        )

    def list_room_messages(self, oda_id: str, limit: int = 50) -> list[RoomMessage]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute(
                "SELECT * FROM room_messages WHERE oda_id = ? ORDER BY created_at DESC LIMIT ?",
                (oda_id, limit),
            ).fetchall()
            return [
                RoomMessage(
                    id=r["id"],
                    oda_id=r["oda_id"],
                    actor=r["actor"],
                    actor_kind=r["actor_kind"],
                    kind=r["kind"],
                    content=r["content"],
                    created_at=r["created_at"],
                )
                for r in reversed(rows)
            ]
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Persistent AI Staff Registry
    # ------------------------------------------------------------------
    def save_staff_agent(
        self,
        *,
        name: str,
        title: str,
        model: str,
        oda_path: str,
        masa_name: str,
        task_prompt: str,
        ollama_url: str = "http://127.0.0.1:11434",
        by_actor: str = "egemen",
    ) -> StaffAgent:
        clean_name = name.strip()
        if not clean_name:
            raise KernelError("Personel adı boş olamaz.")
        now = _now_iso()
        agent_id = uuid.uuid4().hex[:12]
        with self._tx() as conn:
            existing = conn.execute(
                "SELECT id FROM staff_agents WHERE name = ?", (clean_name,)
            ).fetchone()
            if existing is not None:
                conn.execute(
                    """
                    UPDATE staff_agents
                    SET title = ?, model = ?, ollama_url = ?, oda_path = ?, masa_name = ?, task_prompt = ?
                    WHERE id = ?
                    """,
                    (title, model, ollama_url, oda_path, masa_name, task_prompt, existing["id"]),
                )
                aid = existing["id"]
            else:
                conn.execute(
                    """
                    INSERT INTO staff_agents (id, name, title, model, ollama_url, oda_path, masa_name, task_prompt, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (agent_id, clean_name, title, model, ollama_url, oda_path, masa_name, task_prompt, now),
                )
                aid = agent_id
            self._audit(conn, by_actor, "save_staff", aid, f"{clean_name} ({model})")
            row = conn.execute("SELECT * FROM staff_agents WHERE id = ?", (aid,)).fetchone()
            assert row is not None
            return StaffAgent(
                id=row["id"],
                name=row["name"],
                title=row["title"],
                model=row["model"],
                ollama_url=row["ollama_url"],
                oda_path=row["oda_path"],
                masa_name=row["masa_name"],
                task_prompt=row["task_prompt"],
                created_at=row["created_at"],
            )

    def list_staff_agents(self) -> list[StaffAgent]:
        conn = self._connect_readonly()
        try:
            rows = conn.execute("SELECT * FROM staff_agents ORDER BY created_at").fetchall()
            return [
                StaffAgent(
                    id=r["id"],
                    name=r["name"],
                    title=r["title"],
                    model=r["model"],
                    ollama_url=r["ollama_url"],
                    oda_path=r["oda_path"],
                    masa_name=r["masa_name"],
                    task_prompt=r["task_prompt"],
                    created_at=r["created_at"],
                )
                for r in rows
            ]
        finally:
            conn.close()

    def get_staff_agent(self, name: str) -> StaffAgent:
        conn = self._connect_readonly()
        try:
            row = conn.execute("SELECT * FROM staff_agents WHERE name = ?", (name,)).fetchone()
            if row is None:
                raise KernelError(f"Kayıtlı personel bulunamadı: {name}")
            return StaffAgent(
                id=row["id"],
                name=row["name"],
                title=row["title"],
                model=row["model"],
                ollama_url=row["ollama_url"],
                oda_path=row["oda_path"],
                masa_name=row["masa_name"],
                task_prompt=row["task_prompt"],
                created_at=row["created_at"],
            )
        finally:
            conn.close()

    def delete_staff_agent(self, name: str, *, by_actor: str = "egemen") -> bool:
        with self._tx() as conn:
            cur = conn.execute("DELETE FROM staff_agents WHERE name = ?", (name,))
            self._audit(conn, by_actor, "delete_staff", None, name)
            return cur.rowcount > 0
