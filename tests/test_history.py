from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

from distra.history import document_history
from distra.kernel import DistraKernel
from distra.snapshots import snapshot


class TestDocumentHistory(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.kernel = DistraKernel(self.root / "world", strict_acl=True)
        world = self.kernel.bootstrap_world(ulke="turkiye", arazi="disk0", beylik="ana", egemen="hakan")
        self.doc = self.kernel.write_evrak(world["masa"].id, "Rapor.txt", "Eski içerik", owner="hakan")
        self.backup = self.root / "backup"
        snapshot(self.kernel.root_dir, self.backup)

    def tearDown(self):
        self.kernel.close()
        self.tmp.cleanup()

    def test_verified_history_returns_metadata_only(self):
        rows = document_history(self.kernel, actor="hakan", document_id=self.doc.id, snapshots=[self.backup])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], self.doc.id)
        self.assertEqual(rows[0]["size_bytes"], len("Eski içerik".encode()))
        self.assertEqual(rows[0]["sha256"], hashlib.sha256("Eski içerik".encode()).hexdigest())
        self.assertNotIn("content", rows[0])

    def test_invalid_backup_and_denied_actor_return_no_content(self):
        bad = self.root / "bad"
        bad.mkdir()
        self.assertEqual(document_history(self.kernel, actor="hakan", document_id=self.doc.id, snapshots=[bad]), [])
        self.assertEqual(document_history(self.kernel, actor="guest", document_id=self.doc.id, snapshots=[self.backup]), [])


if __name__ == "__main__":
    unittest.main()
