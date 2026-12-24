"""#50: formula engine and work sheets with formulas."""

from __future__ import annotations

import io
import tempfile
import time
import unittest
import zipfile
from pathlib import Path

from distra.formula import CIRC, DIV0, NAME, FormulaSyntaxError, Workbook, format_value, parse_formula, unparse
from distra.kernel import DistraKernel
from distra.paper import PaperValidationError
from distra.public_spaces import create_library_venue, publish_book, read_published_book
from distra.workbook import (
    add_sheet,
    create_workbook,
    export_workbook_xlsx,
    import_workbook_xlsx,
    read_workbook,
    update_cells,
)


def wb_with(cells: dict[str, object], sheets: tuple[str, ...] = ("Sayfa1",)) -> Workbook:
    wb = Workbook(sheets=list(sheets))
    wb.load({tuple(k.split("!")) if "!" in k else ("Sayfa1", k): v for k, v in cells.items()})  # type: ignore[misc]
    return wb


class FormulaEngineTests(unittest.TestCase):
    def test_arithmetic_precedence_and_percent(self) -> None:
        wb = wb_with({"A1": "=1+2*3^2", "A2": "=-2^2", "A3": "=50%*200", "A4": "=(1+2)*3", "A5": '="a"&"b"&1'})
        self.assertEqual([wb.get("Sayfa1", a) for a in ("A1", "A3", "A4", "A5")], [19.0, 100.0, 9.0, "ab1"])
        self.assertEqual(wb.get("Sayfa1", "A2"), 4.0)  # Excel: unary minus binds tighter than ^

    def test_turkish_and_english_functions(self) -> None:
        wb = wb_with({
            "A1": "10", "A2": "20", "A3": "30", "B1": "elma", "B2": "armut", "B3": "elma",
            "C1": "=TOPLA(A1:A3)", "C2": "=SUM(A1:A3)", "C3": "=ORTALAMA(A1:A3)", "C4": "=MAKS(A1:A3)",
            "C5": "=MIN(A1:A3)", "C6": '=EĞER(A1>5;"evet";"hayır")', "C7": "=YUVARLA(2,345;2)",
            "C8": '=EĞERSAY(B1:B3;"elma")', "C9": "=DÜŞEYARA(20;A1:B3;2;YANLIŞ)", "C10": "=VLOOKUP(25,A1:B3,2)",
            "C11": '=ETOPLA(B1:B3;"elma";A1:A3)', "C12": "=YIL(TARİH(2026;12;14))", "C13": "=IF(AND(A1>5,A2<5),1,2)",
        })
        got = [wb.get("Sayfa1", f"C{i}") for i in range(1, 14)]
        self.assertEqual(got, [60.0, 60.0, 20.0, 30.0, 10.0, "evet", 2.35, 2.0, "armut", "armut", 40.0, 2026.0, 2.0])

    def test_cross_sheet_references(self) -> None:
        wb = wb_with({"Sayfa1!A1": "5", "Gider Listesi!B2": "=Sayfa1!A1*2", "Sayfa1!A2": "='Gider Listesi'!B2+1"},
                     sheets=("Sayfa1", "Gider Listesi"))
        self.assertEqual(wb.get("Gider Listesi", "B2"), 10.0)
        self.assertEqual(wb.get("Sayfa1", "A2"), 11.0)

    def test_errors_cycles_and_unknown_names(self) -> None:
        wb = wb_with({"A1": "=1/0", "A2": "=A1+1", "B1": "=B2", "B2": "=B1", "B3": "=B1+1", "C1": "=BILINMEZ(1)",
                      "C2": "=EĞERHATA(A1;0)"})
        self.assertEqual(wb.get("Sayfa1", "A1"), DIV0)
        self.assertEqual(wb.get("Sayfa1", "A2"), DIV0)
        self.assertEqual({wb.get("Sayfa1", a) for a in ("B1", "B2", "B3")}, {CIRC})
        self.assertEqual(wb.get("Sayfa1", "C1"), NAME)
        self.assertEqual(wb.get("Sayfa1", "C2"), 0.0)
        wb.set("Sayfa1", "B2", "7")  # breaking the cycle recovers the dependents
        self.assertEqual((wb.get("Sayfa1", "B1"), wb.get("Sayfa1", "B3")), (7.0, 8.0))

    def test_no_code_execution(self) -> None:
        for bad in ('=__import__("os")', "=().__class__", "=A1.__dict__", "=exec(1)", "=open(1)", "=A1;;"):
            try:
                ast = parse_formula(bad)
            except (FormulaSyntaxError, ValueError):
                continue
            wb = wb_with({"A1": bad})
            self.assertIsInstance(wb.get("Sayfa1", "A1"), type(NAME), (bad, ast))

    def test_only_dependents_recalculate_and_10k_cells_are_fast(self) -> None:
        cells: dict[str, object] = {}
        for r in range(1, 10_001):
            cells[f"A{r}"] = str(r)
            cells[f"B{r}"] = f"=A{r}*2"
        cells["C1"] = "=TOPLA(B1:B10000)"
        wb = wb_with(cells)
        self.assertEqual(wb.get("Sayfa1", "C1"), 2 * sum(range(1, 10_001)))
        start = time.process_time()  # not the clock: a busy computer must not fail the test
        affected = wb.set("Sayfa1", "A5000", "0")
        elapsed = time.process_time() - start
        self.assertEqual(wb.last_recalc_count, 2)  # B5000 and C1 only
        self.assertIn(("Sayfa1", "C1"), affected)
        self.assertEqual(wb.get("Sayfa1", "C1"), 2 * (sum(range(1, 10_001)) - 5000))
        self.assertLess(elapsed, 0.1, f"tek hücre değişikliği {elapsed * 1000:.1f} ms sürdü")

    def test_round_trip_between_languages(self) -> None:
        tr = "=EĞER(TOPLA(A1:A3;1,5)>2;\"büyük\";Sayfa2!B1)"
        en = unparse(parse_formula(tr), english=True)
        self.assertEqual(en, 'IF(SUM(A1:A3,1.5)>2,"büyük",Sayfa2!B1)')
        self.assertEqual(unparse(parse_formula("=" + en), english=False), 'EĞER(TOPLA(A1:A3;1.5)>2;"büyük";Sayfa2!B1)')

    def test_display_formats(self) -> None:
        self.assertEqual(format_value(1234.5, {"type": "currency", "currency": "TRY"}), "1.234,50 ₺")
        self.assertEqual(format_value(1234.5, {"type": "currency", "currency": "USD"}), "$1.234,50")
        self.assertEqual(format_value(0.256, {"type": "percent", "decimals": 1}), "25,6%")
        self.assertEqual(format_value(46370.0, {"type": "date"}), "14.12.2026")
        self.assertEqual(format_value(DIV0, None), "#SAYI/0!")


class WorkbookDocumentTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self._tmp.name))
        self.kernel.bootstrap_world(egemen="ali")
        self.desk = self.kernel.resolve_path("/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main")

    def tearDown(self) -> None:
        self.kernel.close()
        self._tmp.cleanup()

    def test_create_update_read_and_validate(self) -> None:
        node, doc = create_workbook(self.kernel, self.desk.id, "butce.json", owner="ali", title="Bütçe")
        self.assertEqual(doc["doc_kind"], "workbook")
        add_sheet(self.kernel, node.id, actor="ali", name="Giderler")
        update_cells(self.kernel, node.id, actor="ali", sheet="Giderler", cells={"A1": {"input": "1500"}})
        doc = update_cells(self.kernel, node.id, actor="ali", sheet="Sayfa1", cells={
            "a1": {"input": "=Giderler!A1*1,2", "format": {"type": "currency", "currency": "TRY"},
                   "style": {"bold": True, "align": "right"}},
        })
        cell = doc["sheets"][0]["cells"]["A1"]
        self.assertEqual(cell["value"], 1800.0)
        self.assertEqual(cell["display"], "1.800,00 ₺")
        self.assertEqual(read_workbook(self.kernel, node.id)["sheets"][0]["cells"]["A1"]["value"], 1800.0)
        with self.assertRaises(PaperValidationError):
            update_cells(self.kernel, node.id, actor="ali", sheet="Sayfa1", cells={"B1": {"input": "=TOPLA(("}})
        with self.assertRaises(PaperValidationError):
            update_cells(self.kernel, node.id, actor="ali", sheet="Sayfa1", cells={"B1": {"input": "1", "style": {"x": 1}}})

    def test_a_reader_in_the_library_sees_results_and_no_formulas(self) -> None:
        node, _ = create_workbook(self.kernel, self.desk.id, "gelir.paper", owner="ali", title="Gelir")
        update_cells(self.kernel, node.id, actor="ali", sheet="Sayfa1", cells={"A1": {"input": "40"}, "A2": {"input": "=A1*2"}})
        library = create_library_venue(self.kernel, owner="ali")["bina"]["id"]
        book = publish_book(self.kernel, library, node.id, actor="ali")["book"]
        paper = read_published_book(self.kernel, book["id"], actor="ziyaretci")["paper"]
        self.assertEqual(paper["sheets"][0]["cells"]["A2"]["display"], "80")

    def test_xlsx_keeps_formulas_both_ways(self) -> None:
        node, _ = create_workbook(self.kernel, self.desk.id, "x.json", owner="ali", title="X", sheets=["Ana", "Veri"])
        update_cells(self.kernel, node.id, actor="ali", sheet="Veri", cells={"A1": {"input": "4"}, "A2": {"input": "6"}})
        update_cells(self.kernel, node.id, actor="ali", sheet="Ana",
                     cells={"B2": {"input": "=TOPLA(Veri!A1:A2)"}, "B3": {"input": "Not"}})
        data = export_workbook_xlsx(read_workbook(self.kernel, node.id))
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            sheet1 = zf.read("xl/worksheets/sheet1.xml").decode("utf-8")
        self.assertIn("<f>SUM(Veri!A1:A2)</f><v>10.0</v>", sheet1)
        imported, doc = import_workbook_xlsx(self.kernel, self.desk.id, "geri.json", data, owner="ali", title="Geri")
        ana = doc["sheets"][0]
        self.assertEqual(ana["cells"]["B2"]["input"], "=TOPLA(Veri!A1:A2)")
        self.assertEqual(ana["cells"]["B2"]["value"], 10.0)
        self.assertEqual(ana["cells"]["B3"]["value"], "Not")


if __name__ == "__main__":
    unittest.main()
