import json
import tempfile
import unittest
from contextlib import closing, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path

from distra.kernel import DistraKernel
from distra.shell import main
from distra.snapshots import snapshot


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.src, self.copy, self.dst = base / "live", base / "backup", base / "restored"
        with closing(DistraKernel(self.src)) as kernel:
            world = kernel.bootstrap_world(ulke="tr", arazi="disk", beylik="ankara", egemen="eda")
            self.doc = kernel.write_evrak(world["masa"].id, "rapor", "İlk sürüm", owner="eda")
        (self.src / ".seal_secret").write_text("test-only", encoding="utf-8")
        (self.src / "room_decor.json").write_text("{}", encoding="utf-8")
        self.blob = Path("evrak_store") / f"{self.doc.id}.dat"

    def test_roundtrip_via_cli(self):
        with redirect_stdout(StringIO()) as out:
            self.assertEqual(main(["--root", str(self.src), "--json", "backup", str(self.copy)]), 0)
            self.assertFalse(json.loads(out.getvalue())["restored"])
        (self.src / self.blob).write_bytes(b"edited")
        with redirect_stdout(StringIO()):
            self.assertEqual(main(["--root", str(self.dst), "restore", str(self.copy)]), 0)
        with closing(DistraKernel(self.dst)) as kernel:
            self.assertEqual(kernel.read_evrak(self.doc.id), "İlk sürüm")
        for name in (".seal_secret", "room_decor.json"):
            self.assertEqual((self.dst / name).read_bytes(), (self.src / name).read_bytes())
        self.assertFalse((self.dst / "snapshot.json").exists())

    def test_corruption_and_missing_blob_are_rejected(self):
        snapshot(self.src, self.copy)
        (self.copy / self.blob).write_bytes(b"edited")
        with self.assertRaises(ValueError):
            snapshot(self.copy, self.dst, restore=True)
        self.assertFalse(self.dst.exists())
        (self.src / self.blob).unlink()
        with self.assertRaises(ValueError):
            snapshot(self.src, self.dst)
        self.assertFalse(self.dst.exists())

    def test_refuses_overwrite_or_nested_copy(self):
        snapshot(self.src, self.copy)
        with redirect_stderr(StringIO()):
            self.assertEqual(main(["--root", str(self.src), "restore", str(self.copy)]), 2)
        with self.assertRaises(ValueError):
            snapshot(self.src, self.src / "nested")
        self.assertEqual((self.src / self.blob).read_text(encoding="utf-8"), "İlk sürüm")
