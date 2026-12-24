"""v0.11.0 official correspondence: model and rules (#56), types (#57), registers (#58), approval (#59)."""

from __future__ import annotations

import re
import tempfile
import threading
import unittest
import zlib
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import distra.resmi.kurallar as L
from distra import resmi
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.paper import PaperError
from distra.resmi import akis, kayit
from distra.resmi.model import normalize, tr_upper
from distra.resmi.render import PAGE_W, render

ROOM = "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda"


def pdf_text(pdf: bytes) -> str:
    """All text operands of a PDF made by distRA (cp1254 bytes, decompressed)."""
    out = []
    for m in re.finditer(rb"stream\n(.*?)\nendstream", pdf, re.S):
        try:
            body = zlib.decompress(m.group(1))
        except zlib.error:
            continue
        out += [s.decode("cp1254") for s in re.findall(rb"\(((?:[^()\\]|\\.)*)\) Tj", body)]
    return "\n".join(out)


def base_fields(**kw: Any) -> dict[str, Any]:
    f: dict[str, Any] = {
        "tur": "ust_yazi", "konu": "Altyapı Yenileme Çalışması", "dosya_plani_kodu": "903.07.02",
        "baslik": {"idare": "ÖRNEK KURUMU GENEL MÜDÜRLÜĞÜ", "birim": "Bilgi İşlem Dairesi Başkanlığı"},
        "muhatap": {"tip": "idare", "ad": "Örnek Bakanlığına"}, "muhatap_duzeyi": "ast",
        "metin": ["Altyapı yenileme planı ekte gönderilmektedir."],
        "imzacilar": [{"ad": "Ayşe", "soyad": "KAYA", "unvan": "Daire Başkanı"}],
        "iletisim": {"adres": "Örnek Mah. No:1 Ankara"},
    }
    f.update(kw)
    return f


def codes(r: dict[str, Any]) -> set[str]:
    return {f["kod"] for f in L.lint(r)}


class RuleTests(unittest.TestCase):
    """#56: one test per rule of the checker."""

    def r(self, **kw: Any) -> dict[str, Any]:
        return normalize(base_fields(**kw))

    def test_clean_letter_has_only_the_missing_number_warning(self) -> None:
        self.assertEqual(codes(self.r()), {"sayi_yok"})
        self.assertEqual(L.blocking(L.lint(self.r())), [])

    def test_md10_header(self) -> None:
        self.assertIn("baslik_idare_yok", codes(self.r(baslik={"idare": ""})))
        self.assertIn("baslik_idare_kucuk", codes(self.r(baslik={"idare": "Örnek Kurumu"})))
        self.assertIn("logo_fazla", codes(self.r(logo_sayisi=3)))

    def test_md11_number_form(self) -> None:
        self.assertEqual(L.kural_sayi(self.r(sayi="E-DST00001-903.07.02-4752"), "ust_yazi"), [])
        self.assertEqual(L.kural_sayi(self.r(sayi="12-34"), "ust_yazi")[0]["kod"], "sayi_bicim")
        self.assertEqual(L.kural_sayi(self.r(sayi="X-DST00001-903-1"), "ust_yazi")[0]["kod"], "sayi_bicim")

    def test_md12_date_form(self) -> None:
        self.assertEqual(L.kural_tarih(self.r(tarih="14.12.2026"), ""), [])
        self.assertEqual(L.kural_tarih(self.r(tarih="10 Ekim 2019"), ""), [])
        self.assertEqual(L.kural_tarih(self.r(tarih="2026-12-14"), "")[0]["kod"], "tarih_bicim")

    def test_md13_subject(self) -> None:
        self.assertIn("konu_yok", codes(self.r(konu="")))
        self.assertIn("konu_noktalama", codes(self.r(konu="Altyapı Yenileme.")))
        self.assertIn("konu_buyuk_harf", codes(self.r(konu="altyapı yenileme")))
        self.assertNotIn("konu_buyuk_harf", codes(self.r(konu="Eğitim ve Öğretim İşleri")))

    def test_md14_recipient(self) -> None:
        self.assertIn("muhatap_yonelme", codes(self.r(muhatap={"tip": "idare", "ad": "Örnek Bakanlığı"})))
        self.assertIn("muhatap_kisi_bicim", codes(self.r(muhatap={"tip": "kisi", "ad": "Ali Yılmaz"})))
        self.assertNotIn("muhatap_kisi_bicim", codes(self.r(muhatap={"tip": "kisi", "ad": "Ali YILMAZ"})))
        self.assertIn("dagitim_listesi_yok", codes(self.r(muhatap={"tip": "dagitim"})))

    def test_md15_references(self) -> None:
        self.assertIn("ilgi_nokta", codes(self.r(ilgi=["01.12.2026 tarihli yazınız"])))
        late_first = [{"metin": "b.", "tarih": "2026-12-01"}, {"metin": "a.", "tarih": "2026-11-01"}]
        self.assertIn("ilgi_sira", codes(self.r(ilgi=late_first)))
        self.assertNotIn("ilgi_sira", codes(self.r(ilgi=late_first[::-1])))

    def test_md16_text_and_closing(self) -> None:
        self.assertIn("metin_yok", codes(self.r(metin=[])))
        self.assertIn("kapanis_ust", codes(self.r(muhatap_duzeyi="ust", metin=["Bilgilerinizi rica ederim."])))
        self.assertIn("kapanis_ast", codes(self.r(muhatap_duzeyi="ast", metin=["Bilgilerinize arz ederim."])))
        self.assertIn("binlik_ayirici", codes(self.r(metin=["1,250 adet bilgisayar alınacaktır."])))

    def test_md17_signature(self) -> None:
        self.assertIn("imza_soyad", codes(self.r(imzacilar=[{"ad": "Ayşe", "soyad": "Kaya", "unvan": "Müdür"}])))
        self.assertIn("imza_makam", codes(self.r(imzacilar=[{"ad": "A", "soyad": "B", "unvan": "Müdür", "yetki": "a."}])))
        self.assertIn("imza_yetki", codes(self.r(imzacilar=[{"ad": "A", "soyad": "B", "unvan": "M", "yetki": "x"}])))
        self.assertIn("imza_unvan", codes(self.r(imzacilar=[{"ad": "A", "soyad": "B"}])))

    def test_md18_19_attachments_and_distribution(self) -> None:
        self.assertIn("ek_ad", codes(self.r(ekler=[{"ad": ""}])))
        self.assertIn("dagitim_cift", codes(self.r(dagitim={"geregi": ["A Valiliğine"], "bilgi": ["A Valiliğine"]})))

    def test_md24_26_contact_and_urgency(self) -> None:
        self.assertIn("iletisim_adres", codes(self.r(iletisim={})))
        self.assertIn("gunludur_sure", codes(self.r(ivedilik="GÜNLÜDÜR")))
        self.assertNotIn("gunludur_sure", codes(self.r(ivedilik="GÜNLÜDÜR", sure_gun=3)))

    def test_turkish_upper_case(self) -> None:
        self.assertEqual(tr_upper("içişleri bakanlığına"), "İÇİŞLERİ BAKANLIĞINA")


class LayoutTests(unittest.TestCase):
    """#56: sections are placed by the Yönetmelik rules."""

    def test_positions_on_a_single_page(self) -> None:
        r = normalize(base_fields(sayi="E-DST00001-903.07.02-7", tarih="14.12.2026",
                                  ilgi=[{"metin": "01.12.2026 tarihli yazınız.", "tarih": "2026-12-01"}],
                                  ekler=["Plan"], dagitim={"geregi": ["Örnek Bakanlığına"], "bilgi": ["B Valiliğine"]}))
        pdf, t = render(r)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertEqual(t["sayi"]["y"], t["tarih"]["y"])  # md. 12: same line
        self.assertLess(t["sayi"]["x"], 60)  # left
        self.assertGreater(t["tarih"]["x"], PAGE_W / 2)  # far right
        self.assertAlmostEqual(t["muhatap"]["x"], PAGE_W / 2, delta=1)  # centred
        order = ["baslik", "sayi", "konu", "muhatap", "ilgi", "metin", "imza_0", "ek", "dagitim"]
        ys = [t[k]["y"] for k in order]
        self.assertEqual(ys, sorted(ys, reverse=True), "sections out of order")
        self.assertGreater(t["imza_0"]["x"], PAGE_W * 0.7)  # signature at the far right
        self.assertAlmostEqual(t["dagitim_bilgi"]["x"], PAGE_W / 2, delta=1)  # "Bilgi:" in the middle
        text = pdf_text(pdf)
        self.assertIn("ÖRNEK BAKANLIĞINA", text)
        self.assertIn("Ayşe KAYA", text)
        self.assertIn("Bilgilerinizi rica ederim.", text)  # closing for a lower office

    def test_multi_page_rules(self) -> None:
        long_text = ["Bu paragraf çok sayfalı belge düzenini denemek için uzun tutulmuştur. " * 12] * 8
        r = normalize(base_fields(metin=long_text, ivedilik="ACELE", gizlilik="HİZMETE ÖZEL",
                                  iletisim={"adres": "Örnek Mah. No:1 Ankara", "bilgi_kisi": "Can DEMİR"}))
        pdf, t = render(r)
        n = t["sayfa_sayisi"]
        self.assertGreater(n, 1)
        self.assertEqual(t["sayi"]["page"], 1)
        self.assertEqual(t["imza_0"]["page"], n)  # signature only on the last page
        text = pdf_text(pdf)
        self.assertEqual(text.count("Adres: Örnek Mah. No:1 Ankara"), n)  # contact on every page
        self.assertEqual(text.count("ACELE"), 1)  # urgency only on the first page
        self.assertEqual(text.count("HİZMETE ÖZEL"), 2 * n)  # classification top and bottom of every page
        for i in range(1, n + 1):
            self.assertIn(f"{i}/{n}", text)

    def test_state_header_only_when_configured(self) -> None:
        """#55: "T.C." is printed only when the installation is configured for a real institution."""
        self.assertNotIn("T.C.", pdf_text(render(normalize(base_fields()))[0]))
        with_header = base_fields(baslik={"ust": "T.C.", "idare": "ÖRNEK KURUMU GENEL MÜDÜRLÜĞÜ"})
        self.assertIn("T.C.", pdf_text(render(normalize(with_header))[0]))

    def test_two_signers_put_the_higher_title_on_the_right(self) -> None:
        r = normalize(base_fields(imzacilar=[{"ad": "Ali", "soyad": "YILMAZ", "unvan": "Genel Müdür"},
                                             {"ad": "Ayşe", "soyad": "KAYA", "unvan": "Daire Başkanı"}]))
        _, t = render(r)
        self.assertLess(t["imza_0"]["x"], t["imza_1"]["x"])
        text = pdf_text(render(r)[0])
        self.assertLess(text.index("Ayşe KAYA"), text.index("Ali YILMAZ"))


class WorldCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.k = DistraKernel(Path(self._tmp.name))
        self.k.bootstrap_world(egemen="ali")
        self.desk = self.k.resolve_path(f"{ROOM}/main")
        resmi.save_settings(self.k, {
            "idare": "ÖRNEK KURUMU GENEL MÜDÜRLÜĞÜ", "birim": "Bilgi İşlem Dairesi Başkanlığı",
            "iletisim": {"adres": "Örnek Mah. No:1 Ankara"},
            "kisiler": {"ali": {"ad": "Ali", "soyad": "YILMAZ", "unvan": "Genel Müdür"},
                        "ayse": {"ad": "Ayşe", "soyad": "KAYA", "unvan": "Daire Başkanı"},
                        "can": {"ad": "Can", "soyad": "DEMİR", "unvan": "Şube Müdürü"},
                        "ece": {"ad": "Ece", "soyad": "AK", "unvan": "Hukuk Müşaviri"},
                        "veli": {"ad": "Veli", "soyad": "TAŞ", "unvan": "Şube Müdürü"}},
            "imza_yetkileri": [{"tur": "olur", "unvan": "Genel Müdür"},
                               {"duzey": "ust", "unvan": "Genel Müdür"},
                               {"tur": "*", "unvan": "Daire Başkanı"}],
        })
        self.n = 0

    def tearDown(self) -> None:
        self.k.close()
        self._tmp.cleanup()

    def letter(self, **kw: Any) -> str:
        self.n += 1
        f = base_fields(**kw)
        f.pop("imzacilar", None)
        f.pop("baslik", None)
        node, _ = resmi.create(self.k, self.desk.id, f"yazi-{self.n}.json", owner="can", fields=f)
        return node.id


class TypeTests(WorldCase):
    """#57: every type has a template, required fields and rules."""

    REQUIRED = {
        "ust_yazi": {},
        "olur": {"muhatap": {"tip": "makam", "ad": "Genel Müdürlük"}},
        "dagitimli": {"muhatap": {"tip": "dagitim"}, "dagitim": {"geregi": ["A Valiliğine", "B Valiliğine"]}},
        "talep": {"ek_alanlar": {"talep_turu": "belge"}},
        "tekit": {"ilgi": [{"metin": "01.12.2026 tarihli ve E-DST00001-010.01-3 sayılı yazımız.",
                            "tarih": "2026-12-01"}]},
        "tutanak": {"ek_alanlar": {"yer": "Toplantı salonu"},
                    "imzacilar": [{"ad": "A", "soyad": "B", "unvan": "Üye"}, {"ad": "C", "soyad": "D", "unvan": "Üye"}]},
        "dilekce": {"muhatap": {"tip": "idare", "ad": "Örnek Müdürlüğüne"}, "ek_alanlar": {"adres": "Ev adresi"},
                    "imzacilar": [{"ad": "Ali", "soyad": "VELİ", "unvan": "Dilekçe sahibi"}]},
        "ret_iade": {"ilgi": [{"metin": "01.12.2026 tarihli başvurunuz.", "tarih": "2026-12-01"}],
                     "ek_alanlar": {"gerekce": "Eksik belge"}},
        "asli_gibidir": {"ek_alanlar": {"kaynak_evrak_id": "x", "tasdik_eden": "ali"}},
        "genelge": {"muhatap": {"tip": "dagitim"}, "dagitim": {"geregi": ["Tüm birimlere"]},
                    "ek_alanlar": {"genelge_no": "2026/3"}},
        "bilgi_notu": {"ek_alanlar": {"hazirlayan": "Can DEMİR"}},
    }

    def test_every_type_is_covered(self) -> None:
        self.assertEqual(set(self.REQUIRED), set(resmi.TURLER))

    def test_each_type_passes_with_its_fields_and_fails_without(self) -> None:
        for tur, extra in self.REQUIRED.items():
            with self.subTest(tur=tur):
                r = normalize(base_fields(tur=tur, **extra))
                self.assertEqual(L.blocking(L.lint(r)), [], L.blocking(L.lint(r)))
                if tur != "asli_gibidir":
                    pdf, _ = render(r)
                    self.assertTrue(pdf.startswith(b"%PDF-"))
                if extra:
                    bare = normalize(base_fields(tur=tur))
                    self.assertNotEqual(L.blocking(L.lint(bare)), [], f"{tur} should need its fields")

    def test_type_titles_are_printed(self) -> None:
        for tur, title in (("genelge", "GENELGE 2026/3"), ("bilgi_notu", "BİLGİ NOTU"), ("tutanak", "TUTANAK")):
            text = pdf_text(render(normalize(base_fields(tur=tur, **self.REQUIRED[tur])))[0])
            self.assertIn(title, text)

    def test_olur_flow_end_to_end(self) -> None:
        eid = self.letter(tur="olur", konu="Yazılım Lisansı Alımı", muhatap={"tip": "makam", "ad": "Genel Müdürlük"},
                          muhatap_duzeyi="ust", metin=["Yazılım lisansı alınması hususunu olurlarınıza arz ederim."])
        akis.akis_baslat(self.k, eid, actor="can", parafcilar=[], imzaci="can", gorus=["ayse"], olur_makami="ali")
        with self.assertRaises(PermissionDeniedError):
            akis.olur_ver(self.k, eid, actor="ali")  # proposer and opinion first
        akis.imzala(self.k, eid, actor="can")
        akis.gorus_ver(self.k, eid, actor="ayse")
        doc = akis.olur_ver(self.k, eid, actor="ali")
        self.assertTrue(doc["flow"]["locked"])
        self.assertTrue(akis.dogrula(self.k, eid)["gecerli"])
        text = pdf_text(resmi.pdf(self.k, eid)[0])
        for s in ("GENEL MÜDÜRLÜK MAKAMINA", "Uygun görüşle arz ederim.", "OLUR", "Ayşe KAYA", "Ali YILMAZ",
                  doc["flow"]["resmi"]["tarih"]):
            self.assertIn(s, text)

    def test_tekit_flow_end_to_end(self) -> None:
        eid = self.letter(tur="talep", konu="Envanter Bilgisi Talebi", ek_alanlar={"talep_turu": "bilgi"},
                          metin=["Birim envanterinin gönderilmesini rica ederim."])
        kayit.sayi_al(self.k, eid, actor="can")
        row = kayit.defter(self.k, "giden")[0]
        self.assertTrue(row["son_tarih"])  # 15 working days for information requests
        later = date.fromisoformat(row["son_tarih"]) + timedelta(days=1)
        warn = [w for w in kayit.sure_takibi(self.k, bugun=later) if w["id"] == row["id"]]
        self.assertEqual(warn[0]["durum"], "gecikti")
        self.assertIn("tekit", warn[0]["oneri"])
        tekit = kayit.tekit_hazirla(self.k, row["id"], self.desk.id, "tekit.json", actor="can")
        r = tekit["resmi"]
        self.assertEqual(r["tur"], "tekit")
        self.assertIn(row["sayi"], r["ilgi"][0]["metin"])
        self.assertEqual(L.blocking(L.lint(r)), [])

    def test_certified_copy_of_a_signed_letter(self) -> None:
        eid = self.letter()
        with self.assertRaises(PaperError):
            resmi.asli_gibidir(self.k, eid, self.desk.id, "suret.json", actor="ali")
        kayit.sayi_al(self.k, eid, actor="can")
        akis.akis_baslat(self.k, eid, actor="can", imzaci="ayse")
        akis.imzala(self.k, eid, actor="ayse")
        copy_node, _ = resmi.asli_gibidir(self.k, eid, self.desk.id, "suret.json", actor="ali")
        text = pdf_text(resmi.pdf(self.k, copy_node.id)[0])
        self.assertIn("ASLI GİBİDİR", text)
        self.assertIn("Altyapı Yenileme Çalışması", text)


class RegisterTests(WorldCase):
    """#58: numbers, registers, referral and deadlines."""

    def test_number_form_and_uniqueness_under_parallel_requests(self) -> None:
        results: list[int] = []
        errors: list[Exception] = []

        def worker() -> None:
            try:
                for _ in range(8):
                    results.append(kayit.gelen_kaydet(self.k, actor="ali", gonderen="A Valiliği", konu="Deneme")["kayit_no"])
            except Exception as exc:  # pragma: no cover - reported below
                errors.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertEqual(sorted(results), list(range(1, 49)))
        eid = self.letter()
        doc = kayit.sayi_al(self.k, eid, actor="can")
        self.assertEqual(doc["flow"]["resmi"]["sayi"], "E-DST00001-903.07.02-49")
        self.assertRegex(doc["flow"]["resmi"]["sayi"], L.SAYI_RE)
        with self.assertRaises(PaperError):
            kayit.sayi_al(self.k, eid, actor="can")

    def test_medium_rules(self) -> None:
        eid = self.letter()
        with self.assertRaises(PaperError):
            kayit.sayi_al(self.k, eid, actor="can", ortam="Z")  # Z only after the wet signature
        o = kayit.sayi_al(self.k, eid, actor="can", ortam="O")
        self.assertTrue(o["flow"]["resmi"]["sayi"].startswith("O-DST00001-"))
        with self.assertRaises(PaperError):
            kayit.sayi_al(self.k, self.letter(), actor="can", dosya_plani_kodu="999.99")

    def test_incoming_referral_and_overdue_warning(self) -> None:
        other = self.k.create_node(
            self.desk.node_type, "veli-masasi", owner="veli", parent_id=self.desk.parent_id)
        eid = self.letter()
        row = kayit.gelen_kaydet(self.k, actor="ali", gonderen="Örnek Bakanlığı", konu="Bilgi İstemi",
                                 belge_sayisi="E-DST00099-010.01-5", belge_tarihi="10.12.2026", ivedilik="GÜNLÜDÜR",
                                 sure_gun=3, evrak_id=eid)
        self.assertEqual(row["yon"], "gelen")
        due = date.fromisoformat(row["son_tarih"])
        self.assertGreaterEqual((due - date.today()).days, 3)
        self.assertLess(due.weekday(), 5)
        h = kayit.havale(self.k, row["id"], actor="ali", hedef="veli", amac="geregi", hedef_parent_id=other.id)
        self.assertEqual(kayit.havaleler(self.k, row["id"])[0]["hedef"], "veli")
        self.assertEqual(h["amac"], "geregi")
        self.assertTrue(any(c.name.startswith("yazi-") for c in self.k.list_children(other.id)))
        warn = kayit.sure_takibi(self.k, bugun=due + timedelta(days=1))
        self.assertEqual([w["durum"] for w in warn if w["id"] == row["id"]], ["gecikti"])
        answer = kayit.gelen_kaydet(self.k, actor="ali", gonderen="Biz", konu="Cevap")
        kayit.cevap_bagla(self.k, row["id"], answer["id"], actor="ali")
        self.assertEqual([w for w in kayit.sure_takibi(self.k, bugun=due + timedelta(days=1)) if w["id"] == row["id"]], [])

    def test_working_days_skip_weekends_and_holidays(self) -> None:
        friday = date(2026, 12, 11)
        self.assertEqual(kayit.is_gunu_ekle(friday, 1), date(2026, 12, 14))
        self.assertEqual(kayit.is_gunu_ekle(date(2026, 10, 28), 1), date(2026, 10, 30))  # 29 Ekim
        self.assertEqual(kayit.is_gunu_ekle(date(2026, 12, 14), 1, ["2026-12-15"]), date(2026, 12, 16))

    def test_personal_envelope_is_recorded_unopened(self) -> None:
        row = kayit.gelen_kaydet(self.k, actor="ali", gonderen="X", konu="Özel", kisiye_ozel=True)
        self.assertEqual(row["konu"], "(kişiye özel)")
        with self.assertRaises(PaperError):
            kayit.gelen_kaydet(self.k, actor="ali", gonderen="X", konu="Özel", kisiye_ozel=True, evrak_id=self.letter())

    def test_register_books_sit_on_the_registry_desk_in_3d(self) -> None:
        from distra.spatial_layout import build_world_map

        ids = kayit.defterleri_kur(self.k, self.desk.id, actor="ali")
        kayit.gelen_kaydet(self.k, actor="ali", gonderen="Örnek Bakanlığı", konu="Bilgi İstemi")
        kayit.sayi_al(self.k, self.letter(), actor="can")
        from distra.paper import _load_paper_doc

        self.assertEqual(len(_load_paper_doc(self.k, ids[0])[1]["rows"]), 1)
        self.assertEqual(len(_load_paper_doc(self.k, ids[1])[1]["rows"]), 1)
        buildings = build_world_map(self.k)["world_map"]
        models = {ev["id"]: ev["model_id"] for b in buildings for fl in b.get("floors", [])
                  for rm in fl.get("rooms", []) for ev in rm.get("evraks", [])}
        self.assertEqual(models.get(ids[0]), "evrak-defter-ciltli")
        self.assertEqual(models.get(ids[1]), "evrak-defter-ciltli")


class ApprovalTests(WorldCase):
    """#59: initial chain, coordination, signature authority, delegation and proxy."""

    def test_chain_coordination_and_signature_as_a_workflow(self) -> None:
        eid = self.letter()
        kayit.sayi_al(self.k, eid, actor="can")
        akis.akis_baslat(self.k, eid, actor="can", parafcilar=["can", "veli"], koordinasyon=["ece"], imzaci="ayse")
        with self.assertRaises(PermissionDeniedError):
            akis.paraf(self.k, eid, actor="veli")  # junior first
        akis.paraf(self.k, eid, actor="can")
        with self.assertRaises(PermissionDeniedError):
            akis.imzala(self.k, eid, actor="ayse")  # not before all initials and coordination
        akis.paraf(self.k, eid, actor="veli")
        akis.koordine_et(self.k, eid, actor="ece")
        doc = akis.imzala(self.k, eid, actor="ayse")
        self.assertTrue(doc["flow"]["locked"])
        steps = [(g["action"], g["actor"]) for g in akis.islem_gunlugu(self.k, eid)]
        self.assertEqual(steps, [("resmi_akis", "can"), ("resmi_paraf", "can"), ("resmi_paraf", "veli"),
                                 ("resmi_koordinasyon", "ece"), ("resmi_imza", "ayse")])
        audit = self.k._get_conn().execute(  # noqa: SLF001
            "SELECT action FROM audit_log WHERE target_id = ? AND action LIKE 'evrak_resmi_%'", (eid,)).fetchall()
        self.assertEqual(len(audit), 5)
        with self.assertRaises(PaperError):
            resmi.update(self.k, eid, actor="ayse", fields={"konu": "Değişti"})

    def test_signer_without_authority_is_refused(self) -> None:
        eid = self.letter()
        kayit.sayi_al(self.k, eid, actor="can")
        with self.assertRaises(PermissionDeniedError):
            akis.akis_baslat(self.k, eid, actor="can", imzaci="veli")  # Şube Müdürü may not sign
        akis.akis_baslat(self.k, eid, actor="can", imzaci="ayse")
        with self.assertRaises(PermissionDeniedError):
            akis.imzala(self.k, eid, actor="ece")
        self.assertFalse(resmi.load(self.k, eid)[1]["flow"].get("locked"))

    def test_recipient_copy_has_no_initials(self) -> None:
        eid = self.letter()
        kayit.sayi_al(self.k, eid, actor="can")
        akis.akis_baslat(self.k, eid, actor="can", parafcilar=["can"], koordinasyon=["ece"], imzaci="ayse")
        akis.paraf(self.k, eid, actor="can")
        akis.koordine_et(self.k, eid, actor="ece")
        akis.imzala(self.k, eid, actor="ayse")
        muhatap = pdf_text(resmi.pdf(self.k, eid, nusha="muhatap")[0])
        idare = pdf_text(resmi.pdf(self.k, eid, nusha="idare")[0])
        for name in ("Can DEMİR", "Ece AK", "Koordinasyon:"):
            self.assertNotIn(name, muhatap)
            self.assertIn(name, idare)
        self.assertIn("yasal elektronik imza değildir", muhatap)
        self.assertNotIn("güvenli elektronik imza", muhatap)

    def test_delegation_and_proxy_lines(self) -> None:
        resmi.save_settings(self.k, {
            "yetki_devri": [{"makam": "Genel Müdür", "devralan_unvan": "Daire Başkanı"}],
            "vekalet": [{"makam": "Genel Müdür", "vekil": "veli", "baslangic": "2000-01-01", "bitis": "2999-12-31"}],
        })
        up = {"muhatap_duzeyi": "ust", "metin": ["Bilgilerinize arz ederim."]}
        eid = self.letter(**up)
        kayit.sayi_al(self.k, eid, actor="can")
        akis.akis_baslat(self.k, eid, actor="can", imzaci="ayse")
        akis.imzala(self.k, eid, actor="ayse")
        self.assertIn("Genel Müdür a.", pdf_text(resmi.pdf(self.k, eid)[0]))
        eid2 = self.letter(**up)
        kayit.sayi_al(self.k, eid2, actor="can")
        akis.akis_baslat(self.k, eid2, actor="can", imzaci="veli")
        akis.imzala(self.k, eid2, actor="veli")
        self.assertIn("Genel Müdür V.", pdf_text(resmi.pdf(self.k, eid2)[0]))

    def test_change_after_initial_needs_new_initials_and_seal_detects_tampering(self) -> None:
        eid = self.letter()
        kayit.sayi_al(self.k, eid, actor="can")
        akis.akis_baslat(self.k, eid, actor="can", parafcilar=["can"], imzaci="ayse")
        akis.paraf(self.k, eid, actor="can")
        resmi.update(self.k, eid, actor="can", fields={"konu": "Değişen Konu"})
        with self.assertRaises(PaperError):
            akis.imzala(self.k, eid, actor="ayse")

    def test_number_is_required_before_signing(self) -> None:
        eid = self.letter()
        akis.akis_baslat(self.k, eid, actor="can", imzaci="ayse")
        with self.assertRaises(PaperError):
            akis.imzala(self.k, eid, actor="ayse")


if __name__ == "__main__":
    unittest.main()
