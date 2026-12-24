"""#49: loose leaves, ordering, binding, bound-notebook protections and certification."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from distra import leaves as lv
from distra.kernel import DistraKernel
from distra.ontology import NodeType
from distra.paper import PaperError, PaperValidationError, add_page, create_notebook, create_sheet, update_page_content

ROOM = "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda"


class LeafTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self._tmp.name))
        self.kernel.bootstrap_world(egemen="ali")
        self.desk = self.kernel.resolve_path(f"{ROOM}/main")
        self.file = self.kernel.create_node(NodeType.DOSYA, "taslaklar", owner="ali", parent_id=self.desk.id)

    def tearDown(self) -> None:
        self.kernel.close()
        self._tmp.cleanup()

    def _stack(self, n: int, **kw) -> list[str]:
        ids = []
        for i in range(1, n + 1):
            node, _ = lv.create_leaf(self.kernel, self.desk.id, f"yaprak-{i}.json", owner="ali", title=f"Yaprak {i}",
                                     content=f"metin {i}", **kw)
            ids.append(node.id)
        return ids

    def test_kinds_sizes_and_validation(self) -> None:
        for ruling in lv.LEAF_RULINGS:
            _, doc = lv.create_leaf(self.kernel, self.desk.id, f"{ruling}.json", owner="ali", ruling=ruling,
                                    paper_size="A5", margin="wide")
            self.assertEqual((doc["ruling"], doc["cover"]["paper_size"], doc["margin_mm"]), (ruling, "A5", 35))
        with self.assertRaises(PaperValidationError):
            lv.create_leaf(self.kernel, self.desk.id, "x.json", owner="ali", ruling="papirus")
        with self.assertRaises(PaperValidationError):
            lv.create_leaf(self.kernel, self.desk.id, "y.json", owner="ali", paper_size="A3")

    def test_stack_order_number_shuffle_and_move(self) -> None:
        a, b, c = self._stack(3)
        self.assertEqual([x["id"] for x in lv.list_leaves(self.kernel, self.desk.id)], [a, b, c])
        lv.reorder_leaves(self.kernel, self.desk.id, [c, a, b], actor="ali")
        numbered = lv.number_leaves(self.kernel, self.desk.id, actor="ali")
        self.assertEqual([(x["id"], x["leaf_no"]) for x in numbered], [(c, 1), (a, 2), (b, 3)])
        with self.assertRaises(PaperValidationError):
            lv.reorder_leaves(self.kernel, self.desk.id, [a, b], actor="ali")
        shuffled = lv.shuffle_leaves(self.kernel, self.desk.id, actor="ali", seed=7)
        self.assertEqual(sorted(x["id"] for x in shuffled), sorted([a, b, c]))
        lv.move_leaf(self.kernel, a, self.file.id, actor="ali")
        self.assertEqual([x["id"] for x in lv.list_leaves(self.kernel, self.file.id)], [a])
        self.assertEqual(len(lv.list_leaves(self.kernel, self.desk.id)), 2)

    def test_binding_fixes_order_and_bound_notebook_refuses_tearing_and_reordering(self) -> None:
        a, b, c = self._stack(3)
        node, doc = lv.bind_leaves(self.kernel, [b, a, c], self.desk.id, "defter.json", actor="ali", title="Notlar")
        self.assertEqual([p["title"] for p in doc["pages"]], ["Yaprak 2", "Yaprak 1", "Yaprak 3"])
        self.assertEqual(doc["cover"]["binding"], "bound")
        self.assertEqual(lv.list_leaves(self.kernel, self.desk.id), [])  # leaves became pages
        with self.assertRaises(lv.BindingError):
            lv.remove_page(self.kernel, node.id, 2, actor="ali")
        with self.assertRaises(lv.BindingError):
            lv.move_page(self.kernel, node.id, 1, 3, actor="ali")
        actions = [r[0] for r in self.kernel._get_conn().execute(  # noqa: SLF001
            "SELECT action FROM audit_log WHERE target_id = ? ORDER BY id", (node.id,))]
        self.assertEqual(actions[-3:], ["paper_bind", "paper_page_remove_refused", "paper_page_move_refused"])

    def test_spiral_notebook_allows_tearing_and_reordering(self) -> None:
        a, b, c = self._stack(3)
        node, _ = lv.bind_leaves(self.kernel, [a, b, c], self.desk.id, "spiral.json", actor="ali", title="Spiral",
                                 binding="spiral")
        doc = lv.move_page(self.kernel, node.id, 3, 1, actor="ali")
        self.assertEqual([p["title"] for p in doc["pages"]], ["Yaprak 3", "Yaprak 1", "Yaprak 2"])
        doc = lv.remove_page(self.kernel, node.id, 2, actor="ali")
        self.assertEqual([(p["page_no"], p["title"]) for p in doc["pages"]], [(1, "Yaprak 3"), (2, "Yaprak 2")])

    def test_certified_notebook_accepts_only_addenda(self) -> None:
        ids = self._stack(2)
        node, doc = lv.bind_leaves(self.kernel, ids, self.desk.id, "yevmiye.json", actor="ali", title="Yevmiye",
                                   certify=True)
        self.assertEqual([p["title"] for p in doc["pages"]], ["Açılış Kaydı", "Yaprak 1", "Yaprak 2", "Kapanış Kaydı"])
        self.assertEqual(doc["certification"]["page_count"], 4)
        with self.assertRaises(PaperError):
            update_page_content(self.kernel, node.id, 2, actor="ali", content="değişti")
        with self.assertRaises(PaperError):
            add_page(self.kernel, node.id, actor="ali")
        doc = lv.add_addendum(self.kernel, node.id, actor="ali", text="2. sayfadaki tutar 150 olacaktır.")
        self.assertEqual(doc["addenda"][0]["no"], 1)
        with self.assertRaises(PaperValidationError):
            lv.bind_leaves(self.kernel, self._stack(1), self.desk.id, "s.json", actor="ali", title="S",
                           binding="spiral", certify=True)

    def test_leaves_and_notebooks_are_separate_3d_objects_on_the_desk(self) -> None:
        from distra.spatial_layout import build_world_map

        leaf, _ = lv.create_leaf(self.kernel, self.desk.id, "tek.json", owner="ali")
        spiral_ids = self._stack(2)
        spiral, _ = lv.bind_leaves(self.kernel, spiral_ids, self.desk.id, "spiral.json", actor="ali", title="S",
                                   binding="spiral")
        bound, _ = lv.bind_leaves(self.kernel, self._stack(1), self.desk.id, "cilt.json", actor="ali", title="C")
        buildings = build_world_map(self.kernel)["world_map"]
        models = {ev["id"]: ev["model_id"] for b in buildings for fl in b.get("floors", [])
                  for rm in fl.get("rooms", []) for ev in rm.get("evraks", [])}
        self.assertEqual(models.get(leaf.id), "evrak-yaprak")
        self.assertEqual(models.get(spiral.id), "evrak-defter-spiral")
        self.assertEqual(models.get(bound.id), "evrak-defter-ciltli")

    def test_existing_notebook_and_sheet_still_work(self) -> None:
        nb, nb_doc = create_notebook(self.kernel, self.desk.id, "eski.json", owner="ali", title="Eski")
        _, sheet_doc = create_sheet(self.kernel, self.desk.id, "kagit.json", owner="ali", title="Kağıt")
        self.assertEqual((nb_doc["doc_kind"], sheet_doc["doc_kind"]), ("notebook", "sheet"))
        self.assertEqual(update_page_content(self.kernel, nb.id, 1, actor="ali", content="ok")["pages"][0]["content"], "ok")


if __name__ == "__main__":
    unittest.main()
