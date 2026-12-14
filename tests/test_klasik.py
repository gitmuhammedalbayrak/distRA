"""#52: classic and Ottoman-inspired book and letter templates, right-to-left writing."""

from __future__ import annotations

import io
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.documents import TEMPLATES, create_document, export_document_docx, export_document_pdf  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.klasik import KLASIK, klasik_bilgi  # noqa: E402
from distra.paper import PaperValidationError  # noqa: E402

OTTOMAN = "عرض حال بنده"


class Klasik(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.k = DistraKernel(Path(self.tmp.name))
        self.desk = self.k.bootstrap_world(egemen="ali")["masa"]

    def tearDown(self) -> None:
        self.k.close()
        self.tmp.cleanup()

    def test_at_least_three_books_and_two_letters_with_sources(self) -> None:
        info = klasik_bilgi()
        self.assertGreaterEqual(sum(1 for v in info.values() if v["tur"] == "defter"), 3)
        self.assertGreaterEqual(sum(1 for v in info.values() if v["tur"] == "yazi"), 2)
        for key, v in info.items():
            self.assertIn(key, TEMPLATES)
            self.assertTrue(v["aciklama"] and v["alanlar"], key)
            self.assertTrue(v["kaynaklar"], key)
            self.assertTrue(any("islamansiklopedisi.org.tr" in s for s in v["kaynaklar"]), key)
            self.assertNotIn("fn", v)

    def test_every_template_builds_a_classic_document_on_the_same_model(self) -> None:
        for key in KLASIK:
            with self.subTest(key=key):
                _, doc = create_document(self.k, self.desk.id, f"{key}.paper", owner="ali", title=key, template=key,
                                         fields={"kayitlar": "1 Muharrem | Kayıt | 100", "kararlar": "| Köprü | Hüküm ki",
                                                 "metin": "Birinci satır\nİkinci satır"})
                self.assertEqual(doc["doc_kind"], "document")  # same data model as modern documents
                self.assertEqual(doc["page_setup"]["gorunum"], "klasik")
                self.assertTrue(export_document_pdf(doc).startswith(b"%PDF"))
                self.assertTrue(export_document_docx(doc).startswith(b"PK"))

    def test_book_rows_and_letter_sections(self) -> None:
        _, tahrir = create_document(self.k, self.desk.id, "t.paper", owner="ali", title="Tahrir", template="klasik_tahrir",
                                    fields={"yer": "Örnekköy", "kayitlar": "Ahmed | 1 | \nMehmed | 2 | bennâk"})
        table = next(b for b in tahrir["blocks"] if b["type"] == "table" and b.get("header"))
        self.assertEqual(table["rows"][2], ["2", "Mehmed", "2", "bennâk"])
        _, arz = create_document(self.k, self.desk.id, "a.paper", owner="ali", title="Arzuhal", template="klasik_arzuhal",
                                 fields={"metin": "Hâlimiz arz olunur.", "arz_eden": "Ali"})
        texts = [r["text"] for b in arz["blocks"] for r in b.get("runs") or []]
        self.assertIn("Ol bâbda emr ü fermân hazret-i men lehü'l-emrindir.", texts)
        self.assertEqual(arz["blocks"][-1]["role"], "muhur")
        _, berat = create_document(self.k, self.desk.id, "b.paper", owner="ali", title="Berat",
                                   template="klasik_berat_duzeni", fields={})
        self.assertEqual(berat["blocks"][0]["role"], "tugra")

    def test_right_to_left_writing(self) -> None:
        _, doc = create_document(self.k, self.desk.id, "rtl.paper", owner="ali", title="Arzuhal",
                                 template="klasik_arzuhal", fields={"metin": OTTOMAN},
                                 page_setup={"yon": "rtl"})
        self.assertEqual(doc["page_setup"]["yon"], "rtl")
        self.assertTrue(any(r["text"] == OTTOMAN for b in doc["blocks"] for r in b.get("runs") or []))
        with zipfile.ZipFile(io.BytesIO(export_document_docx(doc))) as zf:
            styles = zf.read("word/styles.xml").decode()
            body = zf.read("word/document.xml").decode()
        self.assertIn("<w:bidi/>", styles)
        self.assertIn("<w:rtl/>", styles)
        self.assertIn(OTTOMAN, body)
        with self.assertRaisesRegex(PaperValidationError, "DOCX"):
            export_document_pdf(doc)  # honest refusal instead of question marks
        with self.assertRaises(PaperValidationError):
            create_document(self.k, self.desk.id, "x.paper", owner="ali", title="x", page_setup={"yon": "yukari"})

    def test_modern_documents_are_unchanged(self) -> None:
        _, doc = create_document(self.k, self.desk.id, "m.paper", owner="ali", title="Rapor", template="rapor",
                                 fields={"baslik": "Rapor"})
        self.assertNotIn("gorunum", doc["page_setup"])
        self.assertNotIn("yon", doc["page_setup"])
        with zipfile.ZipFile(io.BytesIO(export_document_docx(doc))) as zf:
            self.assertNotIn("<w:bidi/>", zf.read("word/styles.xml").decode())


if __name__ == "__main__":
    unittest.main()
