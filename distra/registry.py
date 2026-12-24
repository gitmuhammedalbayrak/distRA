"""Thread-local database lifecycle, nested transactions and initial world schema."""

from __future__ import annotations

import sqlite3
import threading
import weakref
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from .connections import _BorrowedConnection, _ThreadConnection
from .migrations import migrate as migrate_registry
from .records import remove_file


class WorldRegistry:
    """Open one world and manage its registry and flat document storage."""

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
        try:
            self._init_schema()
            self.schema_info = migrate_registry(self._get_conn(), self.db_path)
        except BaseException:
            self.close()
            raise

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
        holder = _ThreadConnection(conn)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA synchronous = NORMAL")
            conn.execute("PRAGMA temp_store = MEMORY")
        except BaseException:
            holder.close()
            raise
        self._local.holder = holder
        self._local.tx_depth = 0
        with self._pool_lock:
            self._holders.add(holder)
        return conn

    def release(self) -> None:
        """Close the connection of the calling thread; it gets a new one when it needs it."""
        holder: _ThreadConnection | None = getattr(self._local, "holder", None)
        if holder is not None:
            del self._local.holder
            holder.close()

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
            self._local.gone = []
        else:
            conn.execute(f"SAVEPOINT {sp_name}")
        gone: list[Path] = self._local.gone  # texts of documents that are deleted here
        before = len(gone)
        self._local.tx_depth = depth + 1
        try:
            yield conn
            if depth == 0:
                if conn.in_transaction:
                    conn.execute("COMMIT")
            else:
                conn.execute(f"RELEASE SAVEPOINT {sp_name}")
        except Exception:
            del gone[before:]
            if depth == 0:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
            else:
                conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                conn.execute(f"RELEASE SAVEPOINT {sp_name}")
            raise
        finally:
            self._local.tx_depth = depth
        if depth == 0:  # they do not come back, so they go when nothing can fail any more
            for text in gone:
                remove_file(text)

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

            CREATE INDEX IF NOT EXISTS idx_sessions_active
            ON sessions(actor)
            WHERE status = 'active';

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
