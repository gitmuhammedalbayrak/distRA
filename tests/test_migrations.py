"""#41: versioned registry migrations, using a real world created by distRA 0.7.0."""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel
from distra.migrations import MIGRATIONS, SCHEMA_VERSION, MigrationError, backup_path, inspect_world
from distra.ontology import NodeType
from distra.paper import PAPER_SCHEMA, PAPER_SCHEMA_UPGRADES, PaperValidationError, parse_paper_doc, upgrade_paper_doc

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "fixtures" / "world_v0_7_0"


def _copy_fixture(tmp: str) -> Path:
    dst = Path(tmp) / "world"
    shutil.copytree(FIXTURE, dst)
    return dst


def _version(db: Path) -> int:
    conn = sqlite3.connect(db)
    try:
        return conn.execute("PRAGMA user_version").fetchone()[0]
    finally:
        conn.close()


class RegistryMigrationTests(unittest.TestCase):
    def test_fixture_is_an_unversioned_v070_world(self) -> None:
        self.assertEqual(_version(FIXTURE / "registry.db"), 0)

    def test_v070_world_opens_without_data_loss(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            world = _copy_fixture(tmp)
            conn = sqlite3.connect(world / "registry.db")
            before = conn.execute("SELECT id, node_type, name, parent_id, owner FROM nodes ORDER BY id").fetchall()
            conn.close()

            kernel = DistraKernel(world)
            try:
                self.assertEqual(kernel.schema_info["applied"], [m.name for m in MIGRATIONS])
                backup = backup_path(world.resolve() / "registry.db", 0)
                self.assertEqual(Path(kernel.schema_info["backup_file"]).resolve(), backup.resolve())
                self.assertTrue(backup.exists())
                self.assertEqual(_version(backup), 0)

                conn = sqlite3.connect(world / "registry.db")
                after = conn.execute("SELECT id, node_type, name, parent_id, owner FROM nodes ORDER BY id").fetchall()
                log = conn.execute("SELECT version, name FROM schema_migrations ORDER BY version").fetchall()
                conn.close()
                self.assertEqual(before, after)
                self.assertEqual(log, [(m.version, m.name) for m in MIGRATIONS if m.version >= 2])

                oda = kernel.resolve_path("/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda")
                masa = kernel.get_child_by_name(oda.id, "main", NodeType.MASA)
                note = kernel.get_child_by_name(masa.id, "not.txt", NodeType.EVRAK)
                self.assertEqual(kernel.read_evrak(note.id), "Merhaba şehir ğüşıöç")
                book = kernel.get_child_by_name(masa.id, "uretim-defteri", NodeType.EVRAK)
                doc = parse_paper_doc(kernel.read_evrak(book.id))
                self.assertEqual(doc["cover"]["title"], "Üretim Defteri")
            finally:
                kernel.close()
            self.assertEqual(_version(world / "registry.db"), SCHEMA_VERSION)

    def test_reopen_is_a_no_op(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            world = _copy_fixture(tmp)
            DistraKernel(world).close()
            kernel = DistraKernel(world)
            self.assertEqual(kernel.schema_info["applied"], [])
            kernel.close()

    def test_fresh_world_has_no_backup(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp) / "yeni")
            self.assertIsNone(kernel.schema_info["backup_file"])
            self.assertEqual(kernel.schema_info["target"], SCHEMA_VERSION)
            kernel.close()

    def test_newer_world_is_refused(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            world = _copy_fixture(tmp)
            conn = sqlite3.connect(world / "registry.db")
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 5}")
            conn.close()
            with self.assertRaises(MigrationError):
                DistraKernel(world)
            with self.assertRaises(MigrationError):
                inspect_world(world)

    def test_dry_run_changes_nothing(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            world = _copy_fixture(tmp)
            proc = subprocess.run(
                [sys.executable, "-m", "distra", "--root", str(world), "--json", "migrate", "--dry-run"],
                cwd=ROOT, capture_output=True, timeout=60,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            info = json.loads(proc.stdout.decode("utf-8"))
            self.assertEqual((info["current"], info["target"], info["backup"]), (0, SCHEMA_VERSION, True))
            self.assertEqual(len(info["pending"]), SCHEMA_VERSION)
            self.assertEqual(_version(world / "registry.db"), 0)
            self.assertFalse(backup_path(world / "registry.db", 0).exists())


class PaperSchemaUpgradeTests(unittest.TestCase):
    def test_current_schema_is_untouched(self) -> None:
        doc = {"schema": PAPER_SCHEMA, "title": "x"}
        self.assertEqual(upgrade_paper_doc(dict(doc)), doc)

    def test_unknown_schema_is_rejected(self) -> None:
        with self.assertRaises(PaperValidationError):
            upgrade_paper_doc({"schema": "distra.paper.v0"})

    def test_registered_upgrade_runs(self) -> None:
        PAPER_SCHEMA_UPGRADES["distra.paper.test0"] = (PAPER_SCHEMA, lambda d: {**d, "upgraded": True})
        try:
            doc = upgrade_paper_doc({"schema": "distra.paper.test0"})
            self.assertEqual((doc["schema"], doc["upgraded"]), (PAPER_SCHEMA, True))
        finally:
            del PAPER_SCHEMA_UPGRADES["distra.paper.test0"]


if __name__ == "__main__":
    unittest.main()
