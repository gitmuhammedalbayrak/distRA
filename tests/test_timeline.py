import json
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from distra import timeline
from distra.kernel import DistraKernel
from distra.shell import main
from distra.snapshots import snapshot


class TimelineTests(unittest.TestCase):
    def setUp(self):
        base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root, self.archive = base / "live", base / "versions"
        self.k = self.enterContext(closing(DistraKernel(self.root)))
        self.desk = self.k.bootstrap_world(egemen="ali")["masa"]
        self.doc = self.k.write_evrak(self.desk.id, "note", "first", owner="ali")

    def test_scheduled_recording_skips_duplicates_and_recovers_deleted_desk(self):
        with patch("distra.timeline.time.sleep") as wait:
            ticks = timeline.record(self.root, self.archive, every=30)
            first = next(ticks)
            self.assertTrue(first["created"])
            self.assertFalse(next(ticks)["created"])
            self.k.delete_node(self.desk.id, actor="ali")
            self.assertTrue(next(ticks)["created"])
            self.assertEqual(wait.call_count, 2)
        paths = timeline.checkpoints(self.archive)
        self.assertEqual(len(paths), 2)
        self.assertEqual(str(paths[0].resolve()), first["path"])
        target = self.root.parent / "recovered"
        snapshot(paths[0], target, restore=True)
        with closing(DistraKernel(target)) as old:
            self.assertEqual(old.read_evrak(self.doc.id), "first")
        self.assertFalse(self.k.has_node(self.doc.id))

    def test_concurrent_registry_change_skips_partial_version(self):
        def mutate(source, target):
            snapshot(source, target)
            self.k.rename_node(self.doc.id, "updated")

        with patch("distra.timeline.snapshot", side_effect=mutate), patch("distra.timeline.time.sleep"):
            tick = next(timeline.record(self.root, self.archive, every=5))
            self.assertIn("retry", tick)
            self.assertEqual(timeline.checkpoints(self.archive), [])
        self.assertTrue(next(timeline.record(self.root, self.archive))["created"])

    def test_cli_and_archive_limit(self):
        with redirect_stdout(StringIO()) as out:
            self.assertEqual(main(["--root", str(self.root), "timeline", str(self.archive)]), 0)
        path = json.loads(out.getvalue())["path"]
        with redirect_stdout(StringIO()) as out:
            self.assertEqual(main(["timeline-list", str(self.archive)]), 0)
        self.assertEqual(json.loads(out.getvalue()), [path])
        with self.assertRaises(ValueError):
            next(timeline.record(self.root, self.archive, limit=1))
        with self.assertRaises(ValueError):
            next(timeline.record(self.root, self.root / "inside"))
        self.assertTrue(Path(path).is_dir())
