"""Versioned schema migrations for `registry.db` (#41).

The registry version lives in ``PRAGMA user_version``:

* ``0`` — an unversioned world created by distRA ≤ 0.7.0 (or a brand new file).
* ``1`` — the v0.7.0 table layout, recorded as the baseline.
* ``2`` — adds ``schema_migrations`` (when each step ran, with which distRA version).

Rules:

* Steps run in order, each in its own transaction, and must be idempotent.
* Before upgrading a world that already holds data, the database is copied to
  ``registry.db.bak-v<old>`` with SQLite's online backup API (WAL-safe).
* A world written by a *newer* distRA (``user_version`` above
  ``SCHEMA_VERSION``) is refused rather than silently downgraded.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from . import __version__


class MigrationError(RuntimeError):
    """Raised when the registry cannot be migrated safely."""


@dataclass(frozen=True)
class Migration:
    version: int
    name: str
    apply: Callable[[sqlite3.Connection], None]


def _baseline(conn: sqlite3.Connection) -> None:
    """v1: the v0.7.0 layout. Tables are created by `DistraKernel._init_schema`."""
    required = {"nodes", "sessions", "grants", "audit_log", "room_messages", "staff_agents"}
    present = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    missing = required - present
    if missing:
        raise MigrationError(f"Kayıt defterinde eksik tablolar: {', '.join(sorted(missing))}")


def _migration_log(conn: sqlite3.Connection) -> None:
    """v2: remember which steps ran, when, and with which distRA version."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL,
            distra_version TEXT NOT NULL
        )
        """
    )


def _evrak_registers(conn: sqlite3.Connection) -> None:
    """v3 (#54): document numbers, incoming/outgoing registers and the document flow log."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS evrak_counters (
            unit_code TEXT NOT NULL,
            year INTEGER NOT NULL,
            last_seq INTEGER NOT NULL,
            PRIMARY KEY (unit_code, year)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS evrak_register (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            direction TEXT NOT NULL CHECK (direction IN ('gelen', 'giden')),
            number TEXT,
            evrak_id TEXT NOT NULL,
            subject TEXT NOT NULL DEFAULT '',
            counterpart TEXT NOT NULL DEFAULT '',
            actor TEXT NOT NULL,
            recorded_at TEXT NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_evrak_register_dir ON evrak_register(direction, recorded_at)")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS evrak_flow (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            evrak_id TEXT NOT NULL,
            action TEXT NOT NULL,
            actor TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            at TEXT NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_evrak_flow_evrak ON evrak_flow(evrak_id, id)")


def _resmi_yazisma(conn: sqlite3.Connection) -> None:
    """v4 (#58): official numbers (E/Z/O per unit), incoming/outgoing registers, referrals and deadlines."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS resmi_sayac (
            ortam TEXT NOT NULL CHECK (ortam IN ('E', 'Z', 'O')),
            kurum_no TEXT NOT NULL,
            last_seq INTEGER NOT NULL,
            PRIMARY KEY (ortam, kurum_no)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS resmi_kayit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            yon TEXT NOT NULL CHECK (yon IN ('gelen', 'giden')),
            ortam TEXT NOT NULL,
            kurum_no TEXT NOT NULL,
            kayit_no INTEGER NOT NULL,
            sayi TEXT NOT NULL DEFAULT '',
            evrak_id TEXT,
            konu TEXT NOT NULL DEFAULT '',
            karsi_taraf TEXT NOT NULL DEFAULT '',
            belge_sayisi TEXT NOT NULL DEFAULT '',
            belge_tarihi TEXT NOT NULL DEFAULT '',
            ek_sayisi INTEGER NOT NULL DEFAULT 0,
            gonderim_yolu TEXT NOT NULL DEFAULT '',
            ivedilik TEXT NOT NULL DEFAULT '',
            son_tarih TEXT,
            kisiye_ozel INTEGER NOT NULL DEFAULT 0,
            kaydeden TEXT NOT NULL,
            kayit_zamani TEXT NOT NULL,
            cevap_kayit_id INTEGER,
            kapandi_at TEXT,
            UNIQUE (ortam, kurum_no, kayit_no)
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_resmi_kayit_yon ON resmi_kayit(yon, kayit_zamani)")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS resmi_havale (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kayit_id INTEGER NOT NULL REFERENCES resmi_kayit(id),
            hedef TEXT NOT NULL,
            amac TEXT NOT NULL CHECK (amac IN ('geregi', 'bilgi')),
            not_ TEXT NOT NULL DEFAULT '',
            havale_eden TEXT NOT NULL,
            at TEXT NOT NULL
        )
        """
    )


def _resmi_eortam(conn: sqlite3.Connection) -> None:
    """v5 (#61): verification codes of signed documents and the daily seals of the flow log chain."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS resmi_dogrulama (
            kod TEXT PRIMARY KEY,
            evrak_id TEXT NOT NULL,
            at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS resmi_gunluk_muhur (
            gun TEXT PRIMARY KEY,
            son_id INTEGER NOT NULL,
            satir_sayisi INTEGER NOT NULL,
            zincir TEXT NOT NULL,
            muhur TEXT NOT NULL,
            at TEXT NOT NULL
        )
        """
    )


def _visitors(conn: sqlite3.Connection) -> None:
    """v6: who has come from another city, and under which name they are known here (`distra/visitors.py`)."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS visitors (
            name_key TEXT NOT NULL,
            origin TEXT NOT NULL,
            actor TEXT NOT NULL,
            actor_key TEXT NOT NULL UNIQUE,
            until TEXT NOT NULL,
            PRIMARY KEY (name_key, origin)
        )
        """
    )


MIGRATIONS: tuple[Migration, ...] = (
    Migration(1, "baseline-v0.7.0", _baseline),
    Migration(2, "schema-migrations-log", _migration_log),
    Migration(3, "evrak-registers", _evrak_registers),
    Migration(4, "resmi-yazisma", _resmi_yazisma),
    Migration(5, "resmi-eortam", _resmi_eortam),
    Migration(6, "visitors", _visitors),
)

SCHEMA_VERSION = MIGRATIONS[-1].version


def current_version(conn: sqlite3.Connection) -> int:
    return int(conn.execute("PRAGMA user_version").fetchone()[0])


def pending(conn: sqlite3.Connection) -> list[Migration]:
    version = current_version(conn)
    return [m for m in MIGRATIONS if m.version > version]


def _has_data(conn: sqlite3.Connection) -> bool:
    try:
        return conn.execute("SELECT 1 FROM nodes LIMIT 1").fetchone() is not None
    except sqlite3.OperationalError:
        return False


def backup_path(db_path: Path, version: int) -> Path:
    return db_path.with_name(f"{db_path.name}.bak-v{version}")


def _backup(conn: sqlite3.Connection, db_path: Path, version: int) -> Path:
    target = backup_path(db_path, version)
    if target.exists():
        return target
    dest = sqlite3.connect(target)
    try:
        conn.backup(dest)
    finally:
        dest.close()
    return target


def plan(conn: sqlite3.Connection) -> dict:
    """What `migrate` would do, without changing anything."""
    version = current_version(conn)
    if version > SCHEMA_VERSION:
        raise MigrationError(
            f"Bu dünya daha yeni bir distRA ile oluşturulmuş (şema v{version}); "
            f"bu sürüm en fazla v{SCHEMA_VERSION} açabilir. distRA'yı güncelleyin."
        )
    steps = pending(conn)
    return {
        "current": version,
        "target": SCHEMA_VERSION,
        "pending": [{"version": m.version, "name": m.name} for m in steps],
        "backup": bool(steps) and _has_data(conn),
    }


def migrate(conn: sqlite3.Connection, db_path: Path) -> dict:
    """Bring the registry to `SCHEMA_VERSION`. Returns what was done."""
    info = plan(conn)
    if not info["pending"]:
        return {**info, "applied": [], "backup_file": None}
    backup_file = _backup(conn, db_path, info["current"]) if info["backup"] else None
    applied = []
    for step in pending(conn):
        conn.execute("BEGIN IMMEDIATE")
        try:
            step.apply(conn)
            conn.execute(f"PRAGMA user_version = {int(step.version)}")
            if step.version >= 2:
                conn.execute(
                    "INSERT OR REPLACE INTO schema_migrations (version, name, applied_at, distra_version) "
                    "VALUES (?, ?, ?, ?)",
                    (step.version, step.name, datetime.now(UTC).isoformat(timespec="seconds"), __version__),
                )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
        applied.append(step.name)
    return {**info, "applied": applied, "backup_file": str(backup_file) if backup_file else None}


def inspect_world(root_dir: str | Path) -> dict:
    """Read-only plan for `distra migrate --dry-run` (never creates or changes files)."""
    db_path = Path(root_dir).expanduser().resolve() / "registry.db"
    if not db_path.exists():
        return {"current": None, "target": SCHEMA_VERSION, "pending": [], "backup": False, "exists": False}
    conn = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    try:
        version = current_version(conn)
        if version > SCHEMA_VERSION:
            plan(conn)  # raises MigrationError
        steps = [m for m in MIGRATIONS if m.version > version]
        return {
            "current": version,
            "target": SCHEMA_VERSION,
            "pending": [{"version": m.version, "name": m.name} for m in steps],
            "backup": bool(steps) and _has_data(conn),
            "exists": True,
        }
    finally:
        conn.close()
