"""#53: written documents, templates, PDF and DOCX."""

from __future__ import annotations

import io
import re
import shutil
import subprocess
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path

from distra.documents import (
    TEMPLATES,
    create_document,
    export_document_docx,
    export_document_pdf,
    import_document_docx,
    runs_from_markup,
    update_document,
)
from distra.kernel import DistraKernel
from distra.paper import PaperValidationError, add_suggestion, read_paper_doc, resolve_suggestion

RESMI = {
    "kurum": "Örnek Belediyesi",  # fictitious
    "birim": "Yazı İşleri Müdürlüğü",
    "sayi": "YIM-2026-00042",
    "tarih": "14.12.2026",
    "konu": "Toplantı çağrısı",
    "muhatap": "Fen İşleri Müdürlüğüne",
    "ilgi": ["01.12.2026 tarihli yazınız."],
    "metin": "İlgi yazı gereği 20 Aralık günü saat 10.00'da toplantı yapılacaktır.\nBilgilerinizi rica ederim.",
    "imza_ad": "Ayşe Yılmaz",
    "imza_unvan": "Müdür",
    "ekler": ["Gündem (1 sayfa)"],
    "dagitim_geregi": ["Fen İşleri Müdürlüğü"],
    "dagitim_bilgi": ["Özel Kalem"],
}


def pdf_streams(data: bytes) -> list[bytes]:
    return [zlib.decompress(m.group(1)) for m in re.finditer(rb"stream\n(.*?)\nendstream", data, re.S)]


class DocumentTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self._tmp.name))
        self.kernel.bootstrap_world(egemen="ali")
        self.desk = self.kernel.resolve_path("/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main")

    def tearDown(self) -> None:
        self.kernel.close()
        self._tmp.cleanup()

    def test_markup(self) -> None:
        self.assertEqual(runs_from_markup("a **b** *c* __d__[^not]"), [
            {"text": "a "}, {"text": "b", "bold": True}, {"text": " "}, {"text": "c", "italic": True}, {"text": " "},
            {"text": "d", "underline": True}, {"text": "", "footnote": "not"}])

    def test_official_letter_template_section_order(self) -> None:
        _, doc = create_document(self.kernel, self.desk.id, "yazi.json", owner="ali", title="Çağrı",
                                 template="resmi_yazi", fields=RESMI)
        text = [" | ".join(r[0] for r in b["rows"]) if b["type"] == "table" else
                " ".join("".join(x["text"] for x in i) for i in b["items"]) if b["type"] == "list" else
                "".join(r["text"] for r in b.get("runs", [])) for b in doc["blocks"]]
        order = ["Örnek Belediyesi", "Sayı : YIM-2026-00042", "Konu : Toplantı çağrısı", "FEN İŞLERİ MÜDÜRLÜĞÜNE",
                 "İlgi : a)", "İlgi yazı gereği", "Ayşe Yılmaz", "Ek:", "Dağıtım:"]
        positions = [next(i for i, t in enumerate(text) if t.startswith(o)) for o in order]
        self.assertEqual(positions, sorted(positions), text)
        with self.assertRaises(PaperValidationError):
            create_document(self.kernel, self.desk.id, "x.json", owner="ali", title="X", template="resmi_yazi",
                            fields={})
        for name in TEMPLATES:
            if name != "resmi_yazi":
                create_document(self.kernel, self.desk.id, f"{name}.json", owner="ali", title=name, template=name,
                                fields={"kalemler": [{"ad": "Kalem", "miktar": 2, "birim_fiyat": 10}]})

    def test_pdf_layout_turkish_text_and_page_numbers(self) -> None:
        _, doc = create_document(self.kernel, self.desk.id, "yazi.json", owner="ali", title="Çağrı",
                                 template="resmi_yazi", fields=RESMI, header="ÖRNEK", footer="Gizli değildir",
                                 page_setup={"paper_size": "A5", "orientation": "landscape"})
        doc["blocks"].append({"type": "page_break"})
        doc["blocks"].append({"type": "paragraph", "runs": runs_from_markup("İkinci sayfa[^Dipnot ğüşıöç]")})
        data = export_document_pdf(doc)
        self.assertTrue(data.startswith(b"%PDF-1.4"))
        self.assertIn(b"/MediaBox [0 0 595.28 419.53]", data)  # A5 landscape in points
        pages = data.count(b"/Type /Page ")
        content = b"".join(pdf_streams(data))
        self.assertIn("Yılmaz".encode("cp1254"), content)
        self.assertIn(f"Sayfa {pages} / {pages}".encode(), content)
        last_page = pdf_streams(data)[-1]
        self.assertIn(b"kinci) Tj", last_page)  # the page break put this on its own last page
        self.assertNotIn(b"Belediyesi", last_page)
        self.assertIn(b"/Gbreve", data)
        tool = shutil.which("pdftotext")
        if tool:
            path = Path(self._tmp.name) / "out.pdf"
            path.write_bytes(data)
            text = subprocess.run([tool, "-enc", "UTF-8", str(path), "-"], capture_output=True, timeout=60).stdout
            extracted = text.decode("utf-8")
            for expected in ("Örnek Belediyesi", "Ayşe Yılmaz", "Toplantı çağrısı", "Dipnot ğüşıöç"):
                self.assertIn(expected, extracted)

    def test_docx_export_structure_and_round_trip(self) -> None:
        blocks = [
            {"type": "heading", "level": 1, "runs": "Başlık"},
            {"type": "paragraph", "runs": "Normal **kalın** *italik* __altı__[^Kaynak: test]", "align": "justify"},
            {"type": "list", "ordered": True, "items": ["bir", "iki"]},
            {"type": "table", "rows": [["A", "B"], ["1", "2"]]},
            {"type": "page_break"},
            {"type": "paragraph", "runs": "Son"},
        ]
        node, doc = create_document(self.kernel, self.desk.id, "d.json", owner="ali", title="D", blocks=blocks,
                                    header="Üst", footer="Alt", page_setup={"orientation": "landscape"})
        data = export_document_docx(doc)
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            body = zf.read("word/document.xml").decode("utf-8")
            footer = zf.read("word/footer1.xml").decode("utf-8")
            notes = zf.read("word/footnotes.xml").decode("utf-8")
        for needle in ('w:val="Heading1"', "<w:b/>", "<w:i/>", '<w:u w:val="single"/>', '<w:jc w:val="both"/>',
                       "<w:tbl>", '<w:br w:type="page"/>', 'w:orient="landscape"', "<w:footnoteReference"):
            self.assertIn(needle, body)
        self.assertIn("PAGE", footer)
        self.assertIn("Kaynak: test", notes)
        _, back = import_document_docx(self.kernel, self.desk.id, "geri.json", data, owner="ali", title="Geri")
        kinds = [b["type"] for b in back["blocks"]]
        self.assertEqual(kinds, ["heading", "paragraph", "list", "table", "page_break", "paragraph"])
        para = back["blocks"][1]["runs"]
        self.assertIn({"text": "kalın", "bold": True}, para)
        self.assertIn({"text": "", "footnote": "Kaynak: test"}, para)
        self.assertEqual([r[0]["text"] for r in back["blocks"][2]["items"]], ["bir", "iki"])
        self.assertEqual(back["blocks"][3]["rows"], [["A", "B"], ["1", "2"]])

    def test_suggestions_on_rich_text(self) -> None:
        node, _ = create_document(self.kernel, self.desk.id, "s.json", owner="ali", title="S",
                                  blocks=[{"type": "paragraph", "runs": "eski metin"}])
        doc = add_suggestion(self.kernel, node.id, actor="editor", page_no=1, note="daha net",
                             proposed_value="**yeni** metin", kind="text_suggestion")
        sug = doc["suggestions"][0]
        self.assertEqual(read_paper_doc(self.kernel, node.id)["blocks"][0]["runs"], [{"text": "eski metin"}])
        doc = resolve_suggestion(self.kernel, node.id, sug["id"], actor="ali", accept=True)
        self.assertEqual(doc["blocks"][0]["runs"], [{"text": "yeni", "bold": True}, {"text": " metin"}])
        with self.assertRaises(PaperValidationError):
            add_suggestion(self.kernel, node.id, actor="editor", page_no=5, note="yok")

    def test_update_validates_blocks_and_setup(self) -> None:
        node, _ = create_document(self.kernel, self.desk.id, "u.json", owner="ali", title="U")
        with self.assertRaises(PaperValidationError):
            update_document(self.kernel, node.id, actor="ali", blocks=[{"type": "script"}])
        with self.assertRaises(PaperValidationError):
            update_document(self.kernel, node.id, actor="ali", page_setup={"margins_mm": {"top": 1}})
        doc = update_document(self.kernel, node.id, actor="ali", page_setup={"paper_size": "A5"}, page_numbers=False)
        self.assertEqual((doc["page_setup"]["paper_size"], doc["page_numbers"]), ("A5", False))


if __name__ == "__main__":
    unittest.main()
