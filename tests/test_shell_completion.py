"""Tests for DistraShell readline tab-completion (#4)."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel
from distra.ontology import NodeType
from distra.shell import DistraShell


class TestDistraShellCompletion(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self.tmp.name))
        self.world = self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="ana-beylik",
            egemen="hakan",
            saray="saray",
            kat="kat-1",
            oda="ana-oda",
        )
        # Add extra rooms, desks, folders, files, and evraks
        self.kat2 = self.kernel.create_node(
            NodeType.KAT, "kat-2", owner="hakan", parent_id=self.world["saray"].id
        )
        self.oda2 = self.kernel.create_node(
            NodeType.ODA, "ankara-oda", owner="hakan", parent_id=self.world["kat"].id
        )
        self.masa = self.world["masa"]
        self.dosya = self.kernel.create_node(
            NodeType.DOSYA, "rapor", owner="hakan", parent_id=self.masa.id
        )
        self.kernel.write_evrak(self.masa.id, "ozet.txt", "Merhaba", owner="hakan")
        self.kernel.write_evrak(self.dosya.id, "detay.md", "# Detay", owner="hakan")

        self.shell = DistraShell(self.kernel, actor="hakan", start_path="/")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_complete_gir_and_cd_at_root_and_saray(self) -> None:
        # At / -> starts on turkiye; set current_id=None to test root listing
        self.shell.current_id = None
        root_matches = self.shell.complete_gir("", "gir ", 4, 4)
        self.assertIn("turkiye", root_matches)

        # Navigate into saray
        saray = self.world["saray"]
        self.shell.current_id = saray.id
        kat_matches = self.shell.complete_gir("kat", "gir kat", 4, 7)
        self.assertEqual(kat_matches, ["kat-1", "kat-2"])

        # Simulate readline splitting on '-' (text="1" for "gir kat-1")
        split_dash = self.shell.complete_gir("", "gir kat-", 8, 8)
        self.assertEqual(split_dash, ["1", "2"])

        # Relative subpath with '/' when readline splits on '/'
        sub_matches = self.shell.complete_gir("a", "gir kat-1/a", 10, 11)
        self.assertEqual(sub_matches, ["ana-oda", "ankara-oda"])

        # Relative subpath when readline does NOT split on '/'
        sub_full = self.shell.complete_cd("kat-1/an", "cd kat-1/an", 3, 11)
        self.assertEqual(sub_full, ["kat-1/ana-oda", "kat-1/ankara-oda"])

        # Absolute path completion
        abs_matches = self.shell.complete_gir("d", "gir /turkiye/d", 13, 14)
        self.assertEqual(abs_matches, ["disk0"])

        # '..' completion
        self.assertEqual(self.shell.complete_gir(".", "gir .", 4, 5), [".."])

    def test_complete_gir_excludes_evrak_but_bak_includes_it(self) -> None:
        self.shell.current_id = self.masa.id
        gir_opts = self.shell.complete_gir("", "gir ", 4, 4)
        self.assertIn("rapor", gir_opts)
        self.assertNotIn("ozet.txt", gir_opts)

        bak_opts = self.shell.complete_bak("", "bak ", 4, 4)
        self.assertIn("rapor", bak_opts)
        self.assertIn("ozet.txt", bak_opts)
        self.assertEqual(self.shell.complete_ls("o", "ls o", 3, 4), ["ozet.txt"])

    def test_complete_evrak_oku(self) -> None:
        self.shell.current_id = self.masa.id
        opts = self.shell.complete_evrak_oku("", "evrak_oku ", 10, 10)
        self.assertIn("ozet.txt", opts)
        self.assertIn("rapor/", opts)

        nested = self.shell.complete_evrak_oku("d", "evrak_oku rapor/d", 16, 17)
        self.assertEqual(nested, ["detay.md"])

        # Second arg should return empty
        self.assertEqual(self.shell.complete_evrak_oku("x", "evrak_oku ozet.txt x", 19, 20), [])

    def test_invalid_parent_path_never_raises(self) -> None:
        self.shell.current_id = self.masa.id
        self.assertEqual(self.shell.complete_gir("x", "gir olmayan/x", 12, 13), [])
        self.assertEqual(self.shell.complete_bak("x", "bak olmayan/x", 12, 13), [])
        self.assertEqual(self.shell.complete_evrak_oku("x", "evrak_oku olmayan/x", 18, 19), [])


if __name__ == "__main__":
    unittest.main()
