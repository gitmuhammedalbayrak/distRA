"""v0.12.0 official correspondence: physical carriers (#60), electronic medium (#61), archive (#62)."""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from typing import Any

from distra import resmi
from distra.kernel import DistraKernel, KernelError, PermissionDeniedError
from distra.ontology import NodeType
from distra.paper import PaperError, _load_paper_doc
from distra.resmi import akis, arsiv, eortam, fiziksel, kayit
from tests.test_resmi_yazi import ROOM, base_fields, pdf_text


class Case(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.k = DistraKernel(Path(self._tmp.name))
        self.k.bootstrap_world(egemen="ali")
        self.room = self.k.resolve_path(ROOM)
        self.desk = self.k.resolve_path(f"{ROOM}/main")
        resmi.save_settings(self.k, {
            "ust_baslik": "T.C.",
            "idare": "ÖRNEK KURUMU GENEL MÜDÜRLÜĞÜ", "birim": "Bilgi İşlem Dairesi Başkanlığı",
            "iletisim": {"adres": "Örnek Mah. No:1 Ankara"},
            "kisiler": {"ayse": {"ad": "Ayşe", "soyad": "KAYA", "unvan": "Daire Başkanı"},
                        "can": {"ad": "Can", "soyad": "DEMİR", "unvan": "Şube Müdürü"}},
            "imza_yetkileri": [{"tur": "*", "unvan": "Daire Başkanı"}],
        })
        self.n = 0

    def tearDown(self) -> None:
        self.k.close()
        self._tmp.cleanup()

    def signed(self, **kw: Any) -> str:
        self.n += 1
        f = base_fields(**kw)
        f.pop("imzacilar", None)
        f.pop("baslik", None)
        node, _ = resmi.create(self.k, self.desk.id, f"yazi-{self.n}.json", owner="can", fields=f)
        if f.get("tur", "ust_yazi") not in ("tutanak",):
            kayit.sayi_al(self.k, node.id, actor="can")
        akis.akis_baslat(self.k, node.id, actor="can", imzaci="ayse")
        akis.imzala(self.k, node.id, actor="ayse")
        return node.id


class PhysicalTests(Case):
    """#60"""

    def test_envelope_face_layout_in_2d_and_3d(self) -> None:
        eid = self.signed(ivedilik="ACELE")
        zarf, doc = fiziksel.zarf_hazirla(self.k, eid, self.desk.id, "zarf.json", actor="can")
        yuz = doc["cover"]["zarf_yuzu"]
        self.assertEqual(yuz["sol_ust"][:3], ["T.C.", "ÖRNEK KURUMU GENEL MÜDÜRLÜĞÜ", "Bilgi İşlem Dairesi Başkanlığı"])
        self.assertIn("Sayı: E-DST00001-903.07.02-1", yuz["sol_ust"][-1])
        self.assertEqual(yuz["orta"], ["ÖRNEK BAKANLIĞINA"])
        self.assertEqual(yuz["sag_ust"], ["ACELE"])
        self.assertEqual(doc["boyut"], "DL")
        pdf, t = fiziksel.zarf_pdf(yuz, doc["boyut"])
        self.assertLess(t["sol_ust"]["x"], t["orta"]["x"])
        self.assertGreater(t["sag_ust"]["x"], t["orta"]["x"])
        self.assertGreater(t["sag_ust"]["y"], t["orta"]["y"])
        self.assertIn(b"1 0 0 rg", __import__("zlib").decompress(pdf.split(b"stream\n")[1].split(b"\nendstream")[0]))
        self.assertIn("ACELE", pdf_text(pdf))
        from distra.spatial_layout import build_world_map

        buildings = build_world_map(self.k)["world_map"]
        ev = next(ev for b in buildings for fl in b.get("floors", []) for rm in fl.get("rooms", [])
                  for ev in rm.get("evraks", []) if ev["id"] == zarf.id)
        self.assertEqual(ev["model_id"], "evrak-zarf-resmi")
        self.assertEqual(ev["zarf_yuzu"], yuz)

    def test_envelope_sizes(self) -> None:
        self.assertEqual(fiziksel.zarf_boyutu_oner(2), "DL")
        self.assertEqual(fiziksel.zarf_boyutu_oner(2, 4), "C5")
        self.assertEqual(fiziksel.zarf_boyutu_oner(5, 30), "C4")
        self.assertEqual(fiziksel.zarf_boyutu_oner(10, 90), "TORBA")

    def test_personal_envelope_is_not_opened_by_the_registry(self) -> None:
        eid = self.signed()
        zarf, doc = fiziksel.zarf_hazirla(self.k, eid, self.desk.id, "zarf.json", actor="can", kisiye_ozel=True,
                                          muhatap_actor="veli")
        self.assertIn("KİŞİYE ÖZEL", doc["cover"]["zarf_yuzu"]["sag_ust"])
        self.k.strict_acl = True  # the addressee needs no other right
        with self.assertRaises(PermissionDeniedError):
            fiziksel.zarf_ac(self.k, zarf.id, actor="evrak-servisi")
        self.assertEqual(_load_paper_doc(self.k, zarf.id)[1]["durum"], "kapali")
        self.assertEqual(fiziksel.zarf_ac(self.k, zarf.id, actor="veli")["evrak_id"], eid)

    def test_no_teleporting_without_a_courier(self) -> None:
        other_room = self.k.create_node(NodeType.ODA, "veli-odasi", owner="veli", parent_id=self.room.parent_id)
        target = self.k.create_node(NodeType.MASA, "veli-masasi", owner="veli", parent_id=other_room.id)
        zarf, _ = fiziksel.zarf_hazirla(self.k, self.signed(), self.desk.id, "zarf.json", actor="can")
        with self.assertRaises(PermissionDeniedError):
            fiziksel.teslim_et(self.k, zarf.id, target.id, kurye="can", teslim_alan="veli")  # nobody carries it
        fiziksel.kuryeye_ver(self.k, zarf.id, actor="can", kurye="kurye1")
        with self.assertRaises(PaperError):
            fiziksel.teslim_et(self.k, zarf.id, target.id, kurye="kurye1", teslim_alan="veli")  # not in the room
        with self.assertRaises(PaperError):
            fiziksel.zarf_ac(self.k, zarf.id, actor="veli")  # still on the way
        self.k.move_presence(other_room.id, actor="kurye1")
        fiziksel.teslim_et(self.k, zarf.id, target.id, kurye="kurye1", teslim_alan="veli")
        self.assertEqual(self.k.get_node(zarf.id).parent_id, target.id)
        zimmet = _load_paper_doc(self.k, zarf.id)[1]["zimmet"]
        self.assertEqual([z["islem"] for z in zimmet], ["zarflandı", "kuryeye verildi", "teslim edildi"])

    def test_unsigned_and_service_only_documents_are_not_enveloped(self) -> None:
        f = base_fields()
        f.pop("imzacilar")
        node, _ = resmi.create(self.k, self.desk.id, "taslak.json", owner="can", fields=f)
        with self.assertRaises(PaperError):
            fiziksel.zarf_hazirla(self.k, node.id, self.desk.id, "z.json", actor="can")
        with self.assertRaises(PaperError):
            fiziksel.zarf_hazirla(self.k, self.signed(gizlilik="HİZMETE ÖZEL"), self.desk.id, "z2.json", actor="can")


class ElectronicTests(Case):
    """#61"""

    def test_metadata_and_page_agree(self) -> None:
        eid = self.signed(ilgi=[{"metin": "01.12.2026 tarihli yazınız.", "tarih": "2026-12-01"}], ekler=["Plan"])
        meta = eortam.belge_ustverisi(self.k, eid)
        for key in ("gonderen", "muhatap", "konu", "tarih", "sayi", "gizlilik", "ivedilik", "ilgiler", "ekler",
                    "dosya_plani_kodu", "paraf_zinciri"):
            self.assertIn(key, meta)
        self.assertEqual(meta["imzalayan"], "ayse")
        text = pdf_text(resmi.pdf(self.k, eid)[0])
        for value in (meta["sayi"], meta["tarih"], meta["konu"], meta["dogrulama_kodu"]):
            self.assertIn(value, text)

    def test_changed_document_fails_verification(self) -> None:
        eid = self.signed()
        kod = eortam.belge_ustverisi(self.k, eid)["dogrulama_kodu"]
        self.assertTrue(eortam.kodla_dogrula(self.k, kod)["gecerli"])
        self.assertFalse(eortam.kodla_dogrula(self.k, "0000-0000")["bulundu"])
        path = self.k.evrak_dir / f"{eid}.dat"
        raw = json.loads(path.read_text(encoding="utf-8"))
        raw["resmi"]["konu"] = "Değiştirilmiş Konu"
        path.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
        result = eortam.kodla_dogrula(self.k, kod)
        self.assertFalse(result["gecerli"], result)

    def test_deleting_a_log_row_is_detected(self) -> None:
        eid = self.signed()
        resmi.pdf(self.k, eid, actor="veli")  # viewing is logged
        self.assertIn("resmi_goruntuleme", [g["action"] for g in akis.islem_gunlugu(self.k, eid)])
        eortam.gunluk_muhurle(self.k, gun=date(2026, 12, 13))
        self.assertTrue(eortam.gunluk_dogrula(self.k)["gecerli"])
        conn = self.k._get_conn()  # noqa: SLF001
        victim = conn.execute("SELECT id FROM evrak_flow WHERE action = 'resmi_paraf' OR action = 'resmi_imza' "
                              "ORDER BY id LIMIT 1").fetchone()["id"]
        conn.execute("DELETE FROM evrak_flow WHERE id = ?", (victim,))
        report = eortam.gunluk_dogrula(self.k)
        self.assertFalse(report["gecerli"])
        self.assertTrue(any("eksik" in s or "silinmiş" in s for s in report["sorunlar"]), report)

    def test_changing_a_log_row_is_detected(self) -> None:
        self.signed()
        eortam.gunluk_muhurle(self.k)
        self.k._get_conn().execute("UPDATE evrak_flow SET actor = 'baskasi' WHERE id = 1")  # noqa: SLF001
        self.assertFalse(eortam.gunluk_dogrula(self.k)["gecerli"])


class ArchiveTests(Case):
    """#62"""

    def test_file_plan_csv_round_trip(self) -> None:
        text = ("kod;ad;birim_saklama_yil;kurum_saklama_yil;sonuc\n"
                "903.07.02;Bilgi işlem hizmetleri;2;5;imha\n010.01;Genel yazışmalar;1;10;devlet_arsivi\n")
        plan = arsiv.dosya_plani_ice_aktar(self.k, text)
        self.assertEqual(plan["903.07.02"]["kurum_saklama_yil"], 5)
        out = arsiv.dosya_plani_csv(self.k)
        self.assertIn("903.07.02;Bilgi işlem hizmetleri;2;5;imha", out)
        again = arsiv.dosya_plani_ice_aktar(self.k, out, birlestir=False)
        self.assertEqual(again, arsiv.dosya_plani(self.k))
        with self.assertRaises(PaperError):
            arsiv.dosya_plani_ice_aktar(self.k, "kod;ad\n90;Kötü kod\n")
        with self.assertRaises(PaperError):
            arsiv.dosya_plani_ice_aktar(self.k, "kod;ad;sonuc\n100.01;X;yak\n")

    def _due_for_destruction(self) -> tuple[str, date]:
        arsiv.dosya_plani_ice_aktar(self.k, "kod;ad;birim_saklama_yil;kurum_saklama_yil;sonuc\n"
                                            "903.07.02;Bilgi işlem hizmetleri;1;0;imha\n")
        eid = self.signed()
        return eid, date.today().replace(year=date.today().year + 2)

    def test_weeding_list_for_expired_files(self) -> None:
        arsiv.dosya_plani_ice_aktar(self.k, "kod;ad;birim_saklama_yil;kurum_saklama_yil;sonuc\n"
                                            "903.07.02;Bilgi işlem hizmetleri;1;3;devlet_arsivi\n")
        eid = self.signed()
        self.assertEqual(arsiv.ayiklama_listesi(self.k), [])
        later = date.today().replace(year=date.today().year + 2)
        items = arsiv.ayiklama_listesi(self.k, bugun=later)
        self.assertEqual([(i["evrak_id"], i["islem"]) for i in items], [(eid, "kurum_arsivine_devir")])
        self.k.strict_acl = True
        with self.assertRaises(PermissionDeniedError):
            arsiv.arsive_kaldir(self.k, [eid], actor="yabanci")
        devir = arsiv.arsive_kaldir(self.k, [eid], actor="ali")
        self.assertEqual(devir["liste"][0]["dosya_plani_kodu"], "903.07.02")
        self.assertEqual(arsiv.ayiklama_listesi(self.k, bugun=later), [])
        much_later = date.today().replace(year=date.today().year + 5)
        self.assertEqual(arsiv.ayiklama_listesi(self.k, bugun=much_later)[0]["islem"], "devlet_arsivi")

    def test_destruction_needs_a_signed_record(self) -> None:
        eid, later = self._due_for_destruction()
        with self.assertRaises(PaperError):
            arsiv.imha_et(self.k, [eid], actor="ali", komisyon_karari="2026/1", tutanak_evrak_id=None, bugun=later)
        f = base_fields(tur="tutanak", ek_alanlar={"yer": "Arşiv"}, metin=["Ayıklanan dosyalar imha edilmiştir."],
                        imzacilar=[{"ad": "A", "soyad": "B", "unvan": "Üye"}, {"ad": "C", "soyad": "D", "unvan": "Üye"}])
        f.pop("baslik")
        tut, _ = resmi.create(self.k, self.desk.id, "tutanak.json", owner="can", fields=f)
        with self.assertRaises(PaperError):
            arsiv.imha_et(self.k, [eid], actor="ali", komisyon_karari="2026/1", tutanak_evrak_id=tut.id, bugun=later)
        akis.akis_baslat(self.k, tut.id, actor="can", imzaci="can")
        akis.imzala(self.k, tut.id, actor="can")
        with self.assertRaises(PaperError):
            arsiv.imha_et(self.k, [eid], actor="ali", komisyon_karari="", tutanak_evrak_id=tut.id, bugun=later)
        with self.assertRaises(PaperError):
            arsiv.imha_et(self.k, [eid], actor="ali", komisyon_karari="2026/1", tutanak_evrak_id=tut.id)  # not due
        self.k.strict_acl = True
        with self.assertRaises(PermissionDeniedError):
            arsiv.imha_et(self.k, [eid], actor="yabanci", komisyon_karari="2026/1", tutanak_evrak_id=tut.id, bugun=later)
        self.assertNotIn("resmi_imha", [g["action"] for g in akis.islem_gunlugu(self.k, eid)])
        arsiv.imha_et(self.k, [eid], actor="ali", komisyon_karari="2026/1", tutanak_evrak_id=tut.id, bugun=later)
        with self.assertRaises(KernelError):
            self.k.get_node(eid)
        actions = [g["action"] for g in akis.islem_gunlugu(self.k, eid)]
        self.assertEqual(actions[-1], "resmi_imha")

    def test_filing_and_search(self) -> None:
        eid = self.signed(konu="Sunucu Odası Bakımı")
        dolap = self.k.resolve_path(f"{ROOM}/ana-dolap")
        dosya_id = arsiv.dosyala(self.k, eid, dolap.id, actor="can")
        klasor = self.k.get_node(self.k.get_node(dosya_id).parent_id or "")
        self.assertEqual((klasor.node_type, klasor.name), (NodeType.KLASOR, "903.07.02"))
        self.assertEqual(self.k.get_node(eid).parent_id, dosya_id)
        self.assertEqual([r["evrak_id"] for r in arsiv.ara(self.k, "sunucu")], [eid])
        self.assertEqual(arsiv.ara(self.k, "", dosya_plani_kodu="010.01"), [])
        sayi = eortam.belge_ustverisi(self.k, eid)["sayi"]
        self.assertEqual(len(arsiv.ara(self.k, sayi)), 1)


if __name__ == "__main__":
    unittest.main()
