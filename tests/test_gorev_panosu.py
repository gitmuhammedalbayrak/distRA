"""#28: wall-mounted task board — cards, columns, permissions, persistence and the layout summary."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import gorev_panosu as G  # noqa: E402
from distra.gui_routes import find_get, find_post  # noqa: E402
from distra.kernel import DistraKernel, PermissionDeniedError, Role  # noqa: E402
from distra.spatial_layout import get_room_layout, place_catalog_item  # noqa: E402


class TaskBoard(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.k = DistraKernel(self.root, strict_acl=True)
        self.room = self.k.bootstrap_world(egemen="ali")["oda"]
        item = place_catalog_item(self.k, room_id=self.room.id, model_id=G.MODEL_ID, x=0.0, y=1.5, z=-4.35, actor="ali")
        self.pano_id = item["id"]

    def tearDown(self) -> None:
        self.k.close()
        self.tmp.cleanup()

    def test_board_hangs_on_the_wall(self) -> None:
        layout = get_room_layout(self.k, self.room.id)
        board = next(d for d in layout["decor"] if d["id"] == self.pano_id)
        self.assertEqual((board["model_id"], board["surface"]), (G.MODEL_ID, "wall"))
        self.assertEqual(board["pano"], {"yapilacak": [], "yapiliyor": [], "bitti": []})

    def test_cards_move_between_columns_and_persist(self) -> None:
        G.kart_ekle(self.k, self.pano_id, actor="ali", baslik="Mizanı kontrol et", sorumlu="veli", termin="2026-12-20")
        v = G.kart_ekle(self.k, self.pano_id, actor="ali", baslik="Dilekçeyi yaz")
        first, second = (k["id"] for k in v["kartlar"])
        v = G.kart_tasi(self.k, self.pano_id, first, actor="ali", sutun="yapiliyor")
        v = G.kart_tasi(self.k, self.pano_id, second, actor="ali", sutun="bitti")
        self.assertEqual([(k["baslik"], k["sutun"], k["sira"]) for k in v["kartlar"]],
                         [("Mizanı kontrol et", "yapiliyor", 1), ("Dilekçeyi yaz", "bitti", 1)])
        self.assertEqual(v["kartlar"][0]["termin"], "2026-12-20")
        # survives a restart of the kernel
        self.k.close()
        self.k = DistraKernel(self.root, strict_acl=True)
        self.assertEqual(len(G.pano(self.k, self.pano_id, actor="ali")["kartlar"]), 2)
        layout = get_room_layout(self.k, self.room.id)
        board = next(d for d in layout["decor"] if d["id"] == self.pano_id)
        self.assertEqual(board["pano"]["bitti"], ["Dilekçeyi yaz"])

    def test_order_within_a_column(self) -> None:
        ids = [G.kart_ekle(self.k, self.pano_id, actor="ali", baslik=t)["kartlar"][-1]["id"] for t in "abc"]
        v = G.kart_tasi(self.k, self.pano_id, ids[2], actor="ali", sutun="yapilacak", sira=0)
        self.assertEqual([k["baslik"] for k in v["kartlar"]], ["c", "a", "b"])

    def test_reader_sees_but_cannot_change(self) -> None:
        G.kart_ekle(self.k, self.pano_id, actor="ali", baslik="Gizli değil")
        self.k.grant_access(self.room.id, "okur", Role.ZIYARETCI, by_actor="ali")
        v = G.pano(self.k, self.pano_id, actor="okur")
        self.assertFalse(v["yazabilir"])
        self.assertEqual(len(v["kartlar"]), 1)
        with self.assertRaises(PermissionDeniedError):
            G.kart_ekle(self.k, self.pano_id, actor="okur", baslik="x")
        with self.assertRaises(PermissionDeniedError):
            G.kart_tasi(self.k, self.pano_id, v["kartlar"][0]["id"], actor="okur", sutun="bitti")
        with self.assertRaises(PermissionDeniedError):
            G.pano(self.k, self.pano_id, actor="yabanci")
        self.assertTrue(G.pano(self.k, self.pano_id, actor="ali")["yazabilir"])

    def test_bad_input(self) -> None:
        for kwargs in ({"baslik": ""}, {"baslik": "x", "sutun": "arsiv"}, {"baslik": "x", "termin": "yarın"}):
            with self.subTest(kwargs=kwargs), self.assertRaises(G.PanoError):
                G.kart_ekle(self.k, self.pano_id, actor="ali", **kwargs)
        with self.assertRaises(G.PanoError):
            G.pano(self.k, "yok", actor="ali")

    def test_two_programs_lose_no_card(self) -> None:
        """Visitors write through `serve`, the people of the city through `gui`."""
        code = ("import sys\nfrom distra import gorev_panosu as G\nfrom distra.kernel import DistraKernel\n"
                "root, board, name = sys.argv[1:]\nkernel = DistraKernel(root, strict_acl=True)\nprint('ready', flush=True)\n"
                "sys.stdin.readline()\nfor n in range(20): G.kart_ekle(kernel, board, actor='ali', baslik=f'{name} {n}')\n")
        programs = [subprocess.Popen([sys.executable, "-c", code, str(self.root), self.pano_id, name], cwd=ROOT, text=True,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE) for name in ("serve", "gui")]
        for program in programs:
            assert program.stdout is not None
            self.assertEqual(program.stdout.readline(), "ready\n")
        for program in programs:
            assert program.stdin is not None
            program.stdin.write("\n")
            program.stdin.flush()
        for program in programs:
            program.communicate(timeout=60)
        self.assertEqual(([p.returncode for p in programs], G.kart_sayisi(self.k, [self.pano_id])), ([0, 0], 40))

    def test_changes_are_audited(self) -> None:
        G.kart_ekle(self.k, self.pano_id, actor="ali", baslik="Denetim")
        actions = [e.action for e in self.k.list_audit_log(limit=20)]
        self.assertIn("gorev_karti_ekle", actions)

    def test_routes_registered(self) -> None:
        self.assertIsNotNone(find_get("/api/gui/pano"))
        self.assertIsNotNone(find_post("/api/gui/pano/kart"))
        self.assertIsNotNone(find_post("/api/gui/pano/tasi"))


if __name__ == "__main__":
    unittest.main()
