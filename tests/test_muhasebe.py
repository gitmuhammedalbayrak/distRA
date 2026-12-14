"""#51: accounting books — journal, general ledger, trial balance, cash, inventory and business books."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
import urllib.request
import zipfile
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import muhasebe as M  # noqa: E402
from distra.gui import DistraGUIServer  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.paper import PaperError, _load_paper_doc, _save_paper_doc  # noqa: E402


def L(hesap: str, borc: object = 0, alacak: object = 0, aciklama: str = "") -> dict[str, object]:
    return {"hesap": hesap, "borc": borc, "alacak": alacak, "aciklama": aciklama}


class Books(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.k = DistraKernel(Path(self.tmp.name))
        world = self.k.bootstrap_world(egemen="ali")
        self.desk = world["masa"]
        node, _ = M.create_books(self.k, self.desk.id, "defterler.json", owner="ali", unvan="Örnek Ticaret Ltd.",
                                 donem="2026", vkn="1234567890")
        self.id = node.id

    def tearDown(self) -> None:
        self.k.close()
        self.tmp.cleanup()

    def doc(self) -> dict:
        return M._load(self.k, self.id)[1]

    def opening(self) -> None:
        M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-02", aciklama="Açılış: sermaye konuldu", actor="ali",
                         satirlar=[L("100", 50_000), L("102", 150_000), L("500", alacak=200_000)])
        M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-10", aciklama="Mal alındı, KDV dahil", actor="ali",
                         satirlar=[L("153", 10_000), L("191", 2_000), L("320", alacak=12_000)])
        M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-15", aciklama="Peşin satış", actor="ali",
                         satirlar=[L("100", "18.000,00"), L("600", alacak=15_000), L("391", alacak=3_000)])

    # -- journal rules --------------------------------------------------------------------------
    def test_unbalanced_entry_is_refused(self) -> None:
        with self.assertRaisesRegex(M.MuhasebeError, "dengesiz"):
            M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-02", aciklama="Hatalı", actor="ali",
                             satirlar=[L("100", 1_000), L("500", alacak=999)])
        self.assertEqual(self.doc()["yevmiye"], [])

    def test_line_and_account_rules(self) -> None:
        cases = [
            [L("100", 100)],  # one line
            [L("100", 100, 100), L("500", alacak=100)],  # both sides
            [L("100", 0), L("500", alacak=0)],  # empty
            [L("999", 100), L("500", alacak=100)],  # unknown account
            [L("100", -5), L("500", alacak=-5)],  # negative
        ]
        for satirlar in cases:
            with self.subTest(satirlar=satirlar), self.assertRaises(M.MuhasebeError):
                M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-02", aciklama="x", actor="ali", satirlar=satirlar)

    def test_journal_is_chronological_and_numbered(self) -> None:
        self.opening()
        self.assertEqual([e["no"] for e in self.doc()["yevmiye"]], [1, 2, 3])
        with self.assertRaisesRegex(M.MuhasebeError, "tarih sırası"):
            M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-05", aciklama="Geriye", actor="ali",
                             satirlar=[L("100", 1), L("500", alacak=1)])

    def test_cash_cannot_go_negative(self) -> None:
        M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-02", aciklama="Sermaye", actor="ali",
                         satirlar=[L("100", 1_000), L("500", alacak=1_000)])
        with self.assertRaisesRegex(M.MuhasebeError, "Kasa"):
            M.yevmiye_kaydet(self.k, self.id, tarih="2026-01-03", aciklama="Fazla ödeme", actor="ali",
                             satirlar=[L("632", 1_500), L("100", alacak=1_500)])

    def test_sub_accounts(self) -> None:
        M.hesap_ekle(self.k, self.id, "120.01", "Alıcılar — Anadolu Gıda", actor="ali")
        with self.assertRaises(M.MuhasebeError):
            M.hesap_ekle(self.k, self.id, "998.01", "Üst hesabı yok", actor="ali")
        with self.assertRaises(M.MuhasebeError):
            M.hesap_ekle(self.k, self.id, "12A", "Bozuk kod", actor="ali")
        M.yevmiye_kaydet(self.k, self.id, tarih="2026-02-01", aciklama="Veresiye satış", actor="ali",
                         satirlar=[L("120.01", 1_180), L("600", alacak=1_000), L("391", alacak=180)])
        self.assertIn("120.01", M.kebir(self.doc()))
        self.assertEqual(M.mizan(self.doc())["satirlar"][0]["hesap"], "120")  # rolled up to the main account

    # -- derived books --------------------------------------------------------------------------
    def test_ledger_and_trial_balance_follow_the_journal(self) -> None:
        self.opening()
        doc = self.doc()
        ledger = M.kebir(doc)
        self.assertEqual(ledger["100"]["borc"], Decimal("68000.00"))
        self.assertEqual(ledger["100"]["bakiye"], Decimal("68000.00"))
        self.assertEqual([s["madde"] for s in ledger["100"]["satirlar"]], [1, 3])
        self.assertEqual(ledger["320"]["bakiye"], Decimal("-12000.00"))
        # every journal line appears exactly once in the ledger
        lines = sum(len(e["satirlar"]) for e in doc["yevmiye"])
        self.assertEqual(sum(len(a["satirlar"]) for a in ledger.values()), lines)

        tb = M.mizan(doc)
        self.assertTrue(tb["dengeli"])
        self.assertEqual(tb["toplam"]["borc"], Decimal("230000.00"))
        self.assertEqual(tb["toplam"]["borc"], tb["toplam"]["alacak"])
        self.assertEqual(tb["toplam"]["borc_bakiye"], tb["toplam"]["alacak_bakiye"])
        rows = {r["hesap"]: r for r in tb["satirlar"]}
        self.assertEqual(rows["600"]["alacak_bakiye"], Decimal("15000.00"))
        self.assertEqual(rows["153"]["borc_bakiye"], Decimal("10000.00"))

        cash = M.kasa_defteri(doc)
        self.assertEqual([r["bakiye"] for r in cash], [Decimal("50000.00"), Decimal("68000.00")])

    def test_correction_by_reversing_entry(self) -> None:
        self.opening()
        rev = M.ters_kayit(self.k, self.id, 2, tarih="2026-01-20", actor="ali", gerekce="Fatura iptal edildi")
        self.assertEqual(rev["ters_kayit"], 2)
        doc = self.doc()
        self.assertEqual(len(doc["yevmiye"]), 4)  # the original stays
        self.assertEqual(M.kebir(doc)["153"]["bakiye"], Decimal("0.00"))
        self.assertTrue(M.mizan(doc)["dengeli"])
        with self.assertRaisesRegex(M.MuhasebeError, "zaten"):
            M.ters_kayit(self.k, self.id, 2, tarih="2026-01-21", actor="ali", gerekce="tekrar")
        with self.assertRaises(M.MuhasebeError):
            M.ters_kayit(self.k, self.id, 4, tarih="2026-01-21", actor="ali", gerekce="ters kaydın tersi")

    def test_entries_cannot_be_deleted_or_changed(self) -> None:
        self.opening()
        node, doc = _load_paper_doc(self.k, self.id)
        doc["yevmiye"].pop(1)
        with self.assertRaisesRegex(PaperError, "ciltli"):
            _save_paper_doc(self.k, self.desk.id, node.name, doc, owner="ali")
        node, doc = _load_paper_doc(self.k, self.id)
        doc["yevmiye"][0]["satirlar"][0]["borc"] = "1.00"
        with self.assertRaisesRegex(PaperError, "ciltli"):
            _save_paper_doc(self.k, self.desk.id, node.name, doc, owner="ali")

    def test_tampering_with_the_stored_file_is_reported(self) -> None:
        self.opening()
        self.assertTrue(M.dogrula(self.doc())["gecerli"])
        path = self.k.evrak_dir / f"{self.id}.dat"
        raw = json.loads(path.read_text(encoding="utf-8"))
        raw["yevmiye"][1]["satirlar"][0]["borc"] = "9000.00"
        raw["yevmiye"][1]["satirlar"][2]["alacak"] = "11000.00"
        path.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
        report = M.dogrula(self.doc())
        self.assertFalse(report["gecerli"])
        self.assertTrue(any("değiştirilmiş" in s for s in report["sorunlar"]), report)
        del raw["yevmiye"][0]
        path.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
        self.assertTrue(any("silinmiş" in s for s in M.dogrula(self.doc())["sorunlar"]))

    # -- inventory and business book ------------------------------------------------------------
    def test_inventory_and_business_book(self) -> None:
        row = M.envanter_kaydet(self.k, self.id, tarih="2026-12-31", kalem="Zeytinyağı 5 L", miktar=12, birim="adet",
                                birim_fiyat="1.250,50", actor="ali")
        self.assertEqual(row["tutar"], "15006.00")
        M.isletme_kaydet(self.k, self.id, tarih="2026-03-01", tur="gelir", aciklama="Satış", tutar_=5_000,
                         belge="F-1", actor="ali")
        M.isletme_kaydet(self.k, self.id, tarih="2026-03-02", tur="gider", aciklama="Kira", tutar_=1_500, actor="ali")
        self.assertEqual(M.isletme_ozeti(self.doc())["net"], Decimal("3500.00"))
        with self.assertRaises(M.MuhasebeError):
            M.isletme_kaydet(self.k, self.id, tarih="2026-03-03", tur="borç", aciklama="?", tutar_=1, actor="ali")
        with self.assertRaises(M.MuhasebeError):
            M.isletme_kaydet(self.k, self.id, tarih="2026-02-01", tur="gider", aciklama="geriye", tutar_=1, actor="ali")

    # -- export ---------------------------------------------------------------------------------
    def test_exports(self) -> None:
        self.opening()
        doc = self.doc()
        csv_text = M.export_csv(doc, "mizan")
        self.assertIn("100;Kasa;68.000,00;0,00;68.000,00;0,00", csv_text)
        self.assertTrue(csv_text.strip().splitlines()[-1].startswith(";Toplam;230.000,00;230.000,00"))
        with zipfile.ZipFile(io.BytesIO(M.export_xlsx(doc, "yevmiye"))) as zf:
            sheet = zf.read("xl/worksheets/sheet1.xml").decode()
        self.assertIn("50000", sheet)
        pdf = M.export_pdf(doc, "kebir")
        self.assertTrue(pdf.startswith(b"%PDF"))
        for d in M.DEFTERLER:
            self.assertGreater(len(M.tablo(doc, d)), 1, d)
        with self.assertRaises(M.MuhasebeError):
            M.tablo(doc, "hayali")

    def test_amount_parsing(self) -> None:
        self.assertEqual(M.tutar("1.250,50"), Decimal("1250.50"))
        self.assertEqual(M.tutar(1250.5), Decimal("1250.50"))
        self.assertEqual(M.tutar("0,005"), Decimal("0.01"))
        self.assertEqual(M.tl(Decimal("1234567.8")), "1.234.567,80")
        with self.assertRaises(M.MuhasebeError):
            M.tutar("abc")


class BooksOverHttp(unittest.TestCase):
    def test_routes(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            desk = k.bootstrap_world(egemen="ali")["masa"]
            gui = DistraGUIServer(k, port=0)
            gui.start_background()
            base = f"http://127.0.0.1:{gui.port}"

            def call(path: str, body: dict | None = None) -> tuple[int, bytes]:
                req = urllib.request.Request(base + path, method="POST" if body is not None else "GET",
                                             data=json.dumps(body).encode() if body is not None else None,
                                             headers={"Content-Type": "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=10) as res:
                        return res.status, res.read()
                except urllib.error.HTTPError as exc:
                    return exc.code, exc.read()

            try:
                st, body = call("/api/gui/muhasebe/create", {"parent_id": desk.id, "name": "d.json", "unvan": "X A.Ş.",
                                                             "donem": "2026", "actor": "ali"})
                self.assertEqual(st, 200, body)
                eid = json.loads(body)["node"]["id"]
                st, body = call("/api/gui/muhasebe/yevmiye", {"evrak_id": eid, "tarih": "2026-01-01", "aciklama": "Açılış",
                                                              "satirlar": [L("100", 10), L("500", alacak=10)],
                                                              "actor": "ali"})
                self.assertEqual(st, 200, body)
                self.assertTrue(json.loads(body)["mizan_dengeli"])
                st, body = call("/api/gui/muhasebe/yevmiye", {"evrak_id": eid, "tarih": "2026-01-02", "aciklama": "Kötü",
                                                              "satirlar": [L("100", 10), L("500", alacak=9)]})
                self.assertEqual(st, 400, body)
                st, body = call(f"/api/gui/muhasebe?evrak_id={eid}")
                self.assertEqual(json.loads(body)["madde_sayisi"], 1)
                for fmt, magic in (("csv", b"\xef\xbb\xbf"), ("xlsx", b"PK"), ("pdf", b"%PDF")):
                    st, body = call(f"/api/gui/muhasebe/export?evrak_id={eid}&defter=mizan&format={fmt}")
                    self.assertEqual(st, 200)
                    self.assertTrue(body.startswith(magic), fmt)
            finally:
                gui.stop()
                k.close()


if __name__ == "__main__":
    unittest.main()
