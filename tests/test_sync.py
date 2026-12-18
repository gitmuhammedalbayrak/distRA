import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from distra.kernel import DistraKernel
from distra.snapshots import snapshot
from distra.sync import history, mirror, pull, push


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.a, self.b, self.remote = (self.root / name for name in ("a", "b", "shared"))
        with closing(DistraKernel(self.a)) as kernel:
            world = kernel.bootstrap_world(ulke="tr", arazi="disk", beylik="ankara", egemen="eda")
            self.desk = world["masa"].id
            self.doc = kernel.write_evrak(self.desk, "rapor", "ilk", owner="eda")
        (self.a / "room_decor.json").write_bytes(b"{}")
        self.first = push(self.a, self.remote)["revision"]
        pull(self.remote, self.b)

    def test_follow_catches_up_and_restores_offline(self):
        offline = self.root / "offline"
        with patch("distra.sync.time.sleep"):
            ticks = mirror(self.remote, offline, every=30)
            self.assertEqual(next(ticks), {"revision": self.first, "copied": 1})
            self.assertEqual(next(ticks)["copied"], 0)
            with closing(DistraKernel(self.a)) as kernel:
                kernel.write_evrak(self.desk, "rapor", "latest", owner="eda")
            latest = push(self.a, self.remote)["revision"]
            self.assertEqual(next(ticks), {"revision": latest, "copied": 1})
        self.remote.rename(self.root / "disconnected")
        target = self.root / "working"
        pull(offline, target)
        with closing(DistraKernel(target)) as kernel:
            self.assertEqual(kernel.read_evrak(self.doc.id), "latest")

    def test_follow_preserves_divergent_archive(self):
        offline = self.root / "offline"
        next(mirror(self.remote, offline))
        (self.b / "room_decor.json").write_bytes(b'{"changed":[]}')
        push(self.b, offline)
        previous = history(offline)
        with self.assertRaises(ValueError):
            next(mirror(self.remote, offline))
        self.assertEqual(history(offline), previous)

    def test_divergence_and_rollback(self):
        with closing(DistraKernel(self.b)) as kernel:
            doc = kernel.write_evrak(self.desk, "ek", "ikinci", owner="eda")
        (self.a / "room_decor.json").write_bytes(b'{"a":1}')
        second = push(self.b, self.remote)["revision"]
        with self.assertRaisesRegex(ValueError, "akışma"):
            push(self.a, self.remote)
        with self.assertRaises(ValueError):
            pull(self.remote, self.a)
        self.assertEqual((self.a / "room_decor.json").read_bytes(), b'{"a":1}')
        self.assertEqual(history(self.remote)["revisions"], [self.first, second])
        current = self.root / "current"
        pull(self.remote, current)
        with closing(DistraKernel(current)) as kernel:
            self.assertEqual(kernel.read_evrak(doc.id), "ikinci")
        old = self.root / "old"
        pull(self.remote, old, self.first)
        self.assertFalse((old / "evrak_store" / f"{doc.id}.dat").exists())
        with closing(DistraKernel(old)) as kernel:
            self.assertEqual(kernel.read_evrak(self.doc.id), "ilk")
        with self.assertRaises(ValueError):
            push(old, self.remote)

    def test_concurrent_writer_and_failed_stage(self):
        def competing(source, stage):
            with self.assertRaisesRegex(ValueError, "kilitli"):
                push(self.b, self.remote)
            self.assertEqual(history(self.remote)["revision"], self.first)
            return snapshot(source, stage)

        with patch("distra.sync.snapshot", side_effect=OSError):
            with self.assertRaises(OSError):
                push(self.a, self.remote)
        with patch("distra.sync.snapshot", side_effect=competing):
            push(self.a, self.remote)
        self.assertEqual(len(history(self.remote)["revisions"]), 2)

    def test_tampering_and_overlap(self):
        with self.assertRaises(ValueError):
            push(self.a, self.a / "remote")
        with self.assertRaises(ValueError):
            pull(self.remote, self.remote / "copy")
        folder = next(self.remote.iterdir())
        (folder / "evrak_store" / f"{self.doc.id}.dat").write_bytes(b"broken")
        with self.assertRaises(ValueError):
            pull(self.remote, self.root / "copy")
        self.assertFalse((self.root / "copy").exists())
        with self.assertRaises(ValueError):
            push(self.b, self.remote)

    def test_valid_manifest_with_changed_bytes_breaks_chain(self):
        manifest = next(self.remote.iterdir()) / "snapshot.json"
        manifest.write_bytes(manifest.read_bytes() + b" ")
        with self.assertRaisesRegex(ValueError, "zinciri"):
            history(self.remote)
