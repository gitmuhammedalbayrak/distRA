"""Private SQLite connection lifetime helpers used by the kernel."""

from __future__ import annotations

import sqlite3
import weakref
from typing import Any


class _BorrowedConnection:
    """Proxy delegating to a pooled thread-local connection while ignoring .close()."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)

    def close(self) -> None:
        return None


class _ThreadConnection:
    """Own one thread's SQLite connection and close it when its holder is released."""

    __slots__ = ("conn", "_finalize", "__weakref__")

    def __init__(self, conn: sqlite3.Connection) -> None:
        self.conn: sqlite3.Connection | None = conn
        self._finalize = weakref.finalize(self, self._close_connection, conn)

    @staticmethod
    def _close_connection(conn: sqlite3.Connection) -> None:
        try:
            conn.close()
        except sqlite3.Error:
            pass

    def close(self) -> None:
        self.conn = None
        self._finalize()
