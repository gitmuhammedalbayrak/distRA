"""Several people change the same document or the same room at the same moment."""

from __future__ import annotations

import json
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from base64 import b64encode
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from threading import Barrier, get_ident
from typing import Any
from unittest.mock import patch

from distra import construction, documents, evrak_flow, leaves, muhasebe, paper, resmi, spatial_layout, workbook
from distra.furnishing import furnish, unfurnish
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, KernelError, Node
from distra.ontology import NodeType
from distra.resmi import akis, arsiv, fiziksel, kayit
from distra.village import load_decor

PEOPLE = 3


def at_once(kernel: DistraKernel, change: Callable[[int], Any]) -> list[Any]:
    """Let everybody do this at the same moment; the answers, None for who was refused."""
    start = Barrier(PEOPLE)

    def act(number: int) -> Any:
        start.wait()
        try:
            return change(number)
        except KernelError:
            return None
        finally:
            kernel.release()

    with ThreadPoolExecutor(PEOPLE) as people:
        return list(people.map(act, range(1, PEOPLE + 1)))


class SavesAtOnce(unittest.TestCase):
    """Whoever gets an answer without an error finds in the document what they have stored."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.k = DistraKernel(Path(tmp.name))
        self.addCleanup(self.k.close)
        world = self.k.bootstrap_world(egemen="ali")
        self.post_room = self.k.create_node(NodeType.ODA, "Kargo", owner="ali", parent_id=world["kat"].id).id
        self.desk, self.there = world["masa"].id, self.k.list_children(self.post_room)[0].id
        self.count = 0
        self.takes = 0.0  # seconds to read a document or to look whether a name is free
        read, write, look = DistraKernel.read_evrak, DistraKernel.write_evrak, DistraKernel.get_child_by_name
        alone: dict[tuple[int, str], bool] = {}

        def reading(kernel: DistraKernel, evrak_id: str) -> str:
            alone[get_ident(), evrak_id] = kernel._get_conn().in_transaction
            text = read(kernel, evrak_id)
            time.sleep(self.takes)
            return text

        def storing(kernel: DistraKernel, parent_id: str, name: str, content: str, **about: Any) -> Node:
            node = write(kernel, parent_id, name, content, **about)
            self.assertTrue(alone.get((get_ident(), node.id), True), f"{name} was read while others could still change it")
            return node

        def looking(kernel: DistraKernel, *about: Any) -> Node | None:
            node = look(kernel, *about)
            time.sleep(self.takes)
            return node

        for name, step in (("read_evrak", reading), ("write_evrak", storing), ("get_child_by_name", looking)):
            patched = patch.object(DistraKernel, name, step)
            patched.start()
            self.addCleanup(patched.stop)

    def new(self, create: Callable[..., Any], **about: Any) -> str:
        self.count += 1
        return str(create(self.k, self.desk, f"belge-{self.count}.json", owner="ali", **about)[0].id)

    def letter(self, **fields: Any) -> str:
        return self.new(resmi.create, fields={
            "tur": "ust_yazi", "konu": "Altyapı Çalışması", "muhatap": {"tip": "idare", "ad": "Örnek Bakanlığına"},
            "baslik": {"idare": "ÖRNEK KURUMU"}, "metin": ["Bilgilerinizi rica ederim."], "muhatap_duzeyi": "ast",
            "imzacilar": [{"ad": "Ayşe", "soyad": "KAYA", "unvan": "Müdür"}], **fields})

    def know(self, *people: str) -> None:
        resmi.save_settings(self.k, {"kisiler": {name: {"ad": name.title(), "soyad": "KAYA", "unvan": "Uzman"} for name in people}})

    def at_once(self, change: Callable[[int], Any]) -> list[Any]:
        """Reading takes so long that everybody would start from the same old text if they did not wait for each other."""
        self.takes = 0.02
        try:
            return at_once(self.k, change)
        finally:
            self.takes = 0.0

    def doc(self, evrak_id: str) -> dict[str, Any]:
        return paper.read_paper_doc(self.k, evrak_id)

    def test_notebooks(self) -> None:
        book = self.new(paper.create_table_notebook, title="Liste", columns=[{"key": "ad", "label": "Ad"}])
        rows = self.at_once(lambda n: paper.upsert_table_row(self.k, book, 1, actor="ali", cells={"ad": f"satır {n}"}, row_id=str(n)))
        self.assertTrue(all(rows))
        self.assertEqual({row["id"] for row in self.doc(book)["pages"][0]["rows"]}, {"1", "2", "3"})
        self.at_once(lambda n: paper.delete_table_row(self.k, book, 1, str(n), actor="ali"))
        self.assertEqual(self.doc(book)["pages"][0]["rows"], [])
        for bring in (lambda n: paper.import_table_csv(self.k, book, 1, f"ad\ncsv {n}\n", actor="ali"),
                      lambda n: paper.import_table_xlsx(self.k, book, 1, paper.export_table_xlsx({"pages": [
                          {"page_no": 1, "page_kind": "table", "columns": [{"key": "ad"}], "rows": [{"cells": {"ad": f"xlsx {n}"}}]}]}),
                          actor="ali")):
            self.at_once(bring)
        self.assertEqual(sorted(row["cells"]["ad"] for row in self.doc(book)["pages"][0]["rows"]),
                         ["csv 1", "csv 2", "csv 3", "xlsx 1", "xlsx 2", "xlsx 3"])
        self.at_once(lambda n: paper.add_page(self.k, book, actor="ali", title=f"Sayfa {n}", page_kind="lined"))
        self.assertEqual([page["page_no"] for page in self.doc(book)["pages"]], [1, 2, 3, 4])
        self.at_once(lambda n: paper.update_page_content(self.k, book, n + 1, actor="ali", content=f"metin {n}"))
        self.assertEqual([page["content"] for page in self.doc(book)["pages"][1:]], ["metin 1", "metin 2", "metin 3"])
        self.at_once(lambda n: paper.add_suggestion(self.k, book, actor="ali", page_no=1, note=f"not {n}"))
        notes = self.doc(book)["suggestions"]
        self.assertEqual(sorted(note["note"] for note in notes), ["not 1", "not 2", "not 3"])
        self.at_once(lambda n: paper.resolve_suggestion(self.k, book, notes[n - 1]["id"], actor="ali", accept=True))
        self.assertEqual([note["status"] for note in self.doc(book)["suggestions"]], ["accepted"] * 3)

    def test_a_new_document_never_takes_the_place_of_another(self) -> None:
        gui = DistraGUIServer(self.k, port=0, gui_token="")
        gui.start_background()
        self.addCleanup(gui.stop)
        text = paper.read_paper_doc(self.k, self.new(documents.create_document, title="Yazı"))
        table = workbook.read_workbook(self.k, self.new(workbook.create_workbook, title="Tablo"))

        def make(route: str, about: dict[str, Any], number: int) -> int:
            body = {"actor": "ali", "parent_id": self.desk, "name": route.replace("/", "-"), **about, "title": f"{number}"}
            request = urllib.request.Request(f"http://127.0.0.1:{gui.port}/api/gui/{route}", json.dumps(body).encode(),
                                             {"Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(request, timeout=20) as answer:
                    return int(answer.status)
            except urllib.error.HTTPError as refused:
                refused.close()
                return refused.code

        for route, about in {
            "evrak": {"new": True, "content": "x"}, "leaf/create": {}, "document/create": {}, "workbook/create": {}, "resmi/create": {},
            "muhasebe/create": {"unvan": "Köşe"}, "paper/create": {"doc_kind": "letter"},
            "document/import-docx": {"docx_base64": b64encode(documents.export_document_docx(text)).decode()},
            "workbook/import-xlsx": {"xlsx_base64": b64encode(workbook.export_workbook_xlsx(table)).decode()},
        }.items():
            with self.subTest(route):
                self.assertEqual(sorted(self.at_once(partial(make, route, about))), [200, 400, 400])

    def test_letters_and_minutes(self) -> None:
        minutes = self.new(paper.create_minutes, title="Toplantı")
        self.at_once(lambda n: paper.update_paper_fields(self.k, minutes, actor="ali", fields={"sign_actor": f"kişi {n}"}))
        self.assertEqual(sorted(mark["actor"] for mark in self.doc(minutes)["signatures"]), ["kişi 1", "kişi 2", "kişi 3"])
        text = self.new(documents.create_document, title="Yazı")
        parts = ("header", "footer", "page_setup")
        self.at_once(lambda n: documents.update_document(self.k, text, actor="ali", **{
            parts[n - 1]: {"paper_size": "A5"} if n == 3 else f"kısım {n}"}))  # type: ignore[arg-type]
        self.assertEqual([self.doc(text)[part] for part in parts[:2]], ["kısım 1", "kısım 2"])
        self.assertEqual(self.doc(text)["page_setup"]["paper_size"], "A5")
        envelope = self.new(paper.create_envelope, sender="ali", recipient="veli")
        inside = [self.new(paper.create_letter, body=f"mektup {n}") for n in range(PEOPLE)]
        self.at_once(lambda n: (paper.enclose_in_envelope(self.k, envelope, inside[n - 1], actor="ali"),
                                paper.seal_envelope(self.k, envelope, actor="ali")))
        sealed = self.doc(envelope)
        self.assertTrue(sealed["sealed"])
        self.assertEqual(sealed["enclosed_doc"]["body"], f"mektup {inside.index(sealed['enclosed_from_id'])}")

    def test_copies_do_not_take_the_place_of_each_other(self) -> None:
        letter, card = self.new(paper.create_letter, body="İş"), self.new(paper.create_postcard, message="Selam", recipient="veli")
        for send in (lambda n: paper.deliver_correspondence(self.k, card, self.there, actor="ali"),
                     lambda n: evrak_flow.refer(self.k, letter, self.there, actor="ali", recipient=f"kişi {n}")):
            before = len(self.k.list_children(self.there))
            sent = self.at_once(send)
            self.assertEqual(len({copy.id for copy, _ in sent}), PEOPLE)
            self.assertEqual(len(self.k.list_children(self.there)), before + PEOPLE)

    def test_work_sheets(self) -> None:
        sheet = self.new(workbook.create_workbook, title="Bütçe")
        self.at_once(lambda n: workbook.update_cells(self.k, sheet, actor="ali", sheet="Sayfa1", cells={f"A{n}": {"input": n}}))
        self.assertEqual({at: cell["input"] for at, cell in self.doc(sheet)["sheets"][0]["cells"].items()}, {"A1": 1, "A2": 2, "A3": 3})
        self.at_once(lambda n: workbook.add_sheet(self.k, sheet, actor="ali", name=f"Ek {n}"))
        self.assertEqual({page["name"] for page in self.doc(sheet)["sheets"]}, {"Sayfa1", "Ek 1", "Ek 2", "Ek 3"})

    def test_accounts(self) -> None:
        book = self.new(muhasebe.create_books, unvan="Örnek Ltd.", donem="2026")
        self.at_once(lambda n: muhasebe.hesap_ekle(self.k, book, f"120.0{n}", f"Müşteri {n}", actor="ali"))
        self.at_once(lambda n: muhasebe.yevmiye_kaydet(self.k, book, tarih="2026-01-05", aciklama=f"Satış {n}", actor="ali", satirlar=[
            {"hesap": f"120.0{n}", "borc": "10"}, {"hesap": "600", "alacak": "10"}]))
        self.at_once(lambda n: muhasebe.ters_kayit(self.k, book, n, tarih="2026-01-06", actor="ali", gerekce="yanlış"))
        self.at_once(lambda n: muhasebe.envanter_kaydet(
            self.k, book, tarih="2026-12-31", kalem=f"Kalem {n}", miktar=1, birim="adet", birim_fiyat=5, actor="ali"))
        self.at_once(lambda n: muhasebe.isletme_kaydet(self.k, book, tarih="2026-02-01", tur="gelir", aciklama=f"İş {n}", tutar_=5, actor="ali"))
        doc = self.doc(book)
        self.assertEqual(muhasebe.dogrula(doc), {"gecerli": True, "madde_sayisi": 6, "sorunlar": []})
        self.assertEqual([row["sira"] for name in ("envanter", "isletme_defteri") for row in doc[name]], [1, 2, 3] * 2)

    def test_leaves(self) -> None:
        made = self.at_once(lambda n: leaves.create_leaf(self.k, self.desk, f"yaprak-{n}", owner="ali")[0].id)
        self.assertEqual([leaf["order"] for leaf in leaves.list_leaves(self.k, self.desk)], [1, 2, 3])
        bound = self.at_once(lambda n: leaves.bind_leaves(self.k, made, self.desk, f"defter-{n}", actor="ali", title="Defter", certify=True))
        [(book, _)] = [answer for answer in bound if answer]  # a leaf gets into one book only
        self.assertEqual([node.name for node in self.k.list_children(self.desk) if node.name.startswith("defter-")], [book.name])
        self.at_once(lambda n: leaves.add_addendum(self.k, book.id, actor="ali", text=f"ek {n}"))
        self.assertEqual([entry["no"] for entry in self.doc(book.id)["addenda"]], [1, 2, 3])
        loose = self.new(paper.create_notebook, title="Spiralli", initial_pages=[{"title": str(n)} for n in range(4)])
        self.at_once(lambda n: leaves.remove_page(self.k, loose, 1, actor="ali"))
        self.assertEqual([(page["page_no"], page["title"]) for page in self.doc(loose)["pages"]], [(1, "3")])

    def test_what_happens_only_once(self) -> None:
        """A number, an initial, a signature or an envelope that is handed over."""
        note = self.new(paper.create_letter, title="Davet", body="Gelin.")
        with self.subTest("number"):
            given = self.at_once(lambda n: evrak_flow.assign_number(self.k, note, actor="ali", unit_code="IK", year=2026))
            self.assertEqual([doc["flow"]["number"] for doc in given if doc], ["IK-2026-00001"])
            self.assertEqual(len(evrak_flow.list_register(self.k, "giden")), 1)
        evrak_flow.set_approval_chain(self.k, note, actor="ali", chain=["ayse", "ali"])
        for step, who in ((evrak_flow.initial, "ayse"), (evrak_flow.sign, "ali")):
            with self.subTest(step.__name__):
                self.assertEqual(sum(doc is not None for doc in self.at_once(lambda n, step=step, who=who: step(self.k, note, actor=who))), 1)
        self.at_once(lambda n: evrak_flow.archive(self.k, note, actor="ali", retention_years=n))
        doc = self.doc(note)
        self.assertEqual([event["action"] for event in doc["flow"]["events"]], ["number", "chain", "paraf", "imza", "archive"])
        self.assertTrue(evrak_flow.verify_seal(self.k, note)["valid"])

    def test_official_letters(self) -> None:
        with self.subTest("register books"):
            books = self.at_once(lambda n: kayit.defterleri_kur(self.k, self.desk, actor="ali"))
            self.assertEqual(books, [books[0]] * PEOPLE)
            self.at_once(lambda n: kayit.gelen_kaydet(self.k, actor="ali", gonderen=f"Kurum {n}", konu="Yazı"))
            self.assertEqual([row["kayit_no"] for row in self.doc(books[0][0])["rows"]], [1, 2, 3])
        letter = self.letter()
        with self.subTest("number"):
            self.assertEqual(sum(doc is not None for doc in self.at_once(lambda n: kayit.sayi_al(self.k, letter, actor="ali"))), 1)
            self.assertEqual([row["kayit_no"] for row in self.doc(books[0][1])["rows"]], [4])
        with self.subTest("fields"):
            changes = {"konu": "Yeni Konu", "gizlilik": "HİZMETE ÖZEL", "sure_gun": 9}
            self.at_once(lambda n: resmi.update(self.k, letter, actor="ali", fields=dict([list(changes.items())[n - 1]])))
            self.assertLessEqual(changes.items(), self.doc(letter)["resmi"].items())
        with self.subTest("workflow"):
            letter, people = self.letter(), ["can", "ece", "nur"]
            self.know(*people, "ali")
            kayit.sayi_al(self.k, letter, actor="ali")
            akis.akis_baslat(self.k, letter, actor="ali", koordinasyon=people, imzaci="ali")
            self.at_once(lambda n: akis.koordine_et(self.k, letter, actor=people[n - 1]))
            self.assertEqual({step["actor"] for step in self.doc(letter)["flow"]["resmi"]["adimlar"]}, set(people))
            self.assertEqual(sum(doc is not None for doc in self.at_once(lambda n: akis.imzala(self.k, letter, actor="ali"))), 1)
        with self.subTest("courier"):
            envelope, _ = fiziksel.zarf_hazirla(self.k, letter, self.desk, "zarf.json", actor="ali")
            carried = self.at_once(lambda n: fiziksel.kuryeye_ver(self.k, envelope.id, actor="ali", kurye=f"kurye {n}"))
            self.assertEqual([doc["kurye"] for doc in carried if doc], [self.doc(envelope.id)["kurye"]])
        with self.subTest("cabinet"):
            cabinet = self.k.create_node(NodeType.DOLAP, "Arşiv dolabı", owner="ali", parent_id=self.post_room).id
            papers = [self.letter() for _ in range(PEOPLE)]
            files = self.at_once(lambda n: arsiv.dosyala(self.k, papers[n - 1], cabinet, actor="ali"))
            self.assertEqual({node.id for node in self.k.list_children(files[0])}, set(papers))
        with self.subTest("settings"):
            def slowly(kernel: DistraKernel) -> dict[str, Any]:
                settings = resmi.load_settings(kernel)
                time.sleep(0.02)
                return settings

            changes = {"idare": "KURUM", "birim": "Arşiv", "ust_baslik": "T.C."}
            with patch("distra.resmi.model.load_settings", slowly), patch("distra.resmi.arsiv.load_settings", slowly):
                self.at_once(lambda n: resmi.save_settings(self.k, dict([list(changes.items())[n - 1]])))
                self.at_once(lambda n: arsiv.dosya_plani_ice_aktar(self.k, f"kod;ad\n90{n};Konu {n}\n"))
            settings = resmi.load_settings(self.k)
            self.assertLessEqual(changes.items(), settings.items())
            self.assertLessEqual({"901", "902", "903"}, settings["dosya_plani"].keys())

    def test_whoever_changes_a_document_reads_it_in_their_turn(self) -> None:
        """The changes that no test above lets several people make at once; `setUp` looks whether they wait."""
        there = self.there
        with self.subTest("leaves"):
            stack = [leaves.create_leaf(self.k, self.desk, name, owner="ali")[0].id for name in ("a", "b", "c")]
            leaves.reorder_leaves(self.k, self.desk, stack[::-1], actor="ali")
            leaves.shuffle_leaves(self.k, self.desk, actor="ali")
            leaves.number_leaves(self.k, self.desk, actor="ali")
            self.assertEqual(leaves.move_leaf(self.k, stack[0], there, actor="ali")["order"], 1)
            loose = self.new(paper.create_notebook, title="Spiralli", initial_pages=[{"title": "1"}, {"title": "2"}])
            self.assertEqual([page["title"] for page in leaves.move_page(self.k, loose, 1, 2, actor="ali")["pages"]], ["2", "1"])
        with self.subTest("post"):
            envelope = self.new(paper.create_envelope, sender="ali", recipient="veli")
            paper.enclose_in_envelope(self.k, envelope, self.new(paper.create_letter, body="Gizli"), actor="ali")
            paper.seal_envelope(self.k, envelope, actor="ali")
            post, _ = paper.deliver_correspondence(self.k, envelope, there, actor="ali")
            self.assertEqual(paper.open_envelope(self.k, post.id, actor="veli")["enclosed_doc"]["body"], "Gizli")
            copy, _ = evrak_flow.refer(self.k, self.new(paper.create_letter, body="İş"), there, actor="ali", recipient="veli")
            self.assertTrue(evrak_flow.acknowledge(self.k, copy.id, actor="veli")["flow"]["referral"]["received_at"])
        with self.subTest("approval and archive"):
            self.know("can", "ece", "ali")
            letter = self.letter(tur="olur", muhatap={"tip": "makam", "ad": "Genel Müdürlük"}, muhatap_duzeyi="ust",
                                 metin=["Lisans alınması hususunu olurlarınıza arz ederim."])
            akis.akis_baslat(self.k, letter, actor="can", parafcilar=["nur"], imzaci="can", gorus=["ece"], olur_makami="ali")
            akis.paraf(self.k, letter, actor="nur")
            akis.imzala(self.k, letter, actor="can")
            akis.gorus_ver(self.k, letter, actor="ece")
            akis.olur_ver(self.k, letter, actor="ali")
            self.assertEqual(len(arsiv.arsive_kaldir(self.k, [letter], actor="ali")["liste"]), 1)
        with self.subTest("courier"):
            package, _ = fiziksel.zarf_hazirla(self.k, letter, self.desk, "zarf.json", actor="ali")
            fiziksel.kuryeye_ver(self.k, package.id, actor="ali", kurye="kurye")
            self.k.join_room(self.post_room, actor="kurye")
            fiziksel.teslim_et(self.k, package.id, there, kurye="kurye", teslim_alan="veli")
            fiziksel.zarf_ac(self.k, package.id, actor="veli")
            self.assertEqual((self.k.get_node(package.id).parent_id, self.doc(package.id)["durum"]), (there, "acildi"))


class RoomsAtOnce(unittest.TestCase):
    """Whoever puts something down looks at the room as the others have left it."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.k = DistraKernel(Path(tmp.name))
        self.addCleanup(self.k.close)
        above = self.k.bootstrap_world(egemen="ali")["beylik"].id
        for kind, name in ((NodeType.BINA, "Konak"), (NodeType.KAT, "kat-1"), (NodeType.ODA, "Toplantı odası")):
            above = self.k.create_node(kind, name, owner="ali", parent_id=above).id
        self.room = above
        look = spatial_layout.get_room_layout

        def slowly(*about: Any, **more: Any) -> dict[str, Any]:
            room = look(*about, **more)
            time.sleep(0.02)
            return room

        patched = patch.object(spatial_layout, "get_room_layout", slowly)
        patched.start()
        self.addCleanup(patched.stop)

    def put(self, model: str, x: float, z: float) -> dict[str, Any]:
        return spatial_layout.place_catalog_item(self.k, room_id=self.room, model_id=model, x=x, y=0, z=z, actor="ali")

    def test_a_spot_is_for_one_thing(self) -> None:
        put = at_once(self.k, lambda n: self.put("koltuk-ikili", 0, 2.5))
        self.assertEqual(sum(map(bool, put)), 1)
        plants = [self.put("bitki", x, -3)["id"] for x in (-2, 0, 2)]
        moved = at_once(self.k, lambda n: spatial_layout.move_item(self.k, item_kind="decor", item_id=plants[n - 1], x=2, y=0, z=0,
                                                                   target_room_id=self.room, actor="ali"))
        self.assertEqual(sum(map(bool, moved)), 1)

    def test_everybody_furnishes_the_same_room(self) -> None:
        def result(answers: list[dict[str, Any]]) -> tuple[Any, ...]:
            """What stands in the room, and for how many people a desk had to make room."""
            things = [(it["model_id"], it["x"], it["z"]) for it in load_decor(self.k.root_dir).get(self.room, [])]
            return things, sum(bool(done["moved"]) for done in answers)

        one_by_one = [furnish(self.k, self.room, actor="ali") for _ in range(PEOPLE)]
        expected = result(one_by_one)
        for done in reversed(one_by_one):
            unfurnish(self.k, done["items"], done["moved"], actor="ali")
        self.assertEqual(result([]), ([], 0))
        self.assertEqual(result(at_once(self.k, lambda n: furnish(self.k, self.room, actor="ali"))), expected)

    def test_a_wall_comes_in_where_somebody_puts_a_plant(self) -> None:
        house = spatial_layout.get_room_bounds(self.k, self.room)["building_id"]
        plan = spatial_layout.get_building_floorplan(self.k, house)
        walls = {key: plan[key] for key in ("min_x", "max_x", "min_z", "max_z")}
        done = at_once(self.k, lambda n: spatial_layout.update_building_floorplan(
            self.k, house, actor="ali", **walls | {"max_z": walls["max_z"] - 1.5},
        ) if n == 1 else self.put("bitki", n - 2.5, walls["max_z"] - 0.5))
        self.assertTrue(any(done))
        room = spatial_layout.get_room_layout(self.k, self.room)
        outside = spatial_layout.misplaced(room | {"items": [it | {"_validate": True} for it in room["items"]]})
        self.assertEqual([str(why) for _, why in outside], [])

    def test_nothing_is_left_of_a_room_that_goes(self) -> None:
        self.k.create_node(NodeType.ODA, "Kiler", owner="ali", parent_id=self.k.get_node(self.room).parent_id)
        gone = at_once(self.k, lambda n: construction.take_down(self.k, self.room, actor="ali") if n == 1 else self.put("bitki", n - 2, 1))
        self.assertTrue(gone[0])
        self.assertNotIn(self.room, load_decor(self.k.root_dir))


class DocumentFiles(unittest.TestCase):
    """The text of a document changes in one step, together with what the registry says about it."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.k = DistraKernel(Path(tmp.name))
        self.addCleanup(self.k.close)
        self.desk = self.k.bootstrap_world(egemen="ali")["masa"].id

    def test_nobody_reads_half_a_document(self) -> None:
        note = self.k.write_evrak(self.desk, "not.txt", "0" * 300_000, owner="ali")
        with ThreadPoolExecutor(3) as people:
            writers = [people.submit(lambda n=n: [self.k.write_evrak(self.desk, "not.txt", str(n) * 300_000, owner="ali")
                                                  for _ in range(15)]) for n in range(3)]
            while not all(writer.done() for writer in writers):
                text = self.k.read_evrak(note.id)
                self.assertEqual((len(text), len(set(text))), (300_000, 1))
            for writer in writers:
                writer.result()

    def test_a_deleted_text_comes_back_with_its_document(self) -> None:
        note = self.k.write_evrak(self.desk, "not.txt", "Süt", owner="ali")
        with self.k._tx():  # noqa: SLF001
            for _ in range(2):
                with self.assertRaises(OSError), self.k._tx():  # noqa: SLF001
                    self.k.delete_node(note.id)
                    raise OSError("disk full")
            self.assertEqual(self.k.read_evrak(note.id), "Süt")
        self.assertEqual(self.k.read_evrak(note.id), "Süt")
        self.k.delete_node(note.id)
        self.assertEqual(list(self.k.evrak_dir.glob(f"{note.id}*")), [])

    def test_a_text_that_cannot_be_removed_is_told_in_the_log(self) -> None:
        note = self.k.write_evrak(self.desk, "not.txt", "Süt", owner="ali")
        with patch.object(Path, "unlink", side_effect=PermissionError), patch("distra.records.time.sleep"), \
                self.assertLogs("distra.records", "WARNING") as log:
            self.k.delete_node(note.id)
        self.assertIn(note.id, log.output[0])
        self.assertFalse(self.k.has_node(note.id))

    def test_a_save_that_fails_changes_nothing(self) -> None:
        note = self.k.write_evrak(self.desk, "not.txt", "eski", owner="ali")
        with patch("distra.records.os.replace", side_effect=OSError("disk full")):
            for name in ("not.txt", "yeni.txt"):
                with self.assertRaises(OSError):
                    self.k.write_evrak(self.desk, name, "yeni metin", owner="ali", metadata={"title": "Yeni"})
        self.assertEqual(self.k.read_evrak(note.id), "eski")
        self.assertEqual(self.k.get_node(note.id), note)
        self.assertNotIn("yeni.txt", [node.name for node in self.k.list_children(self.desk)])
        self.assertEqual([file.name for file in self.k.evrak_dir.glob("*.tmp")], [])


if __name__ == "__main__":
    unittest.main()
