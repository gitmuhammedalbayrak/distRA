"""Strict mode: who may do what. The same request, with all the usual fields, goes to every POST route of the GUI."""

from __future__ import annotations

import base64
import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path
from typing import Any

from distra import documents, evrak_flow, muhasebe, paper, resmi, workbook
from distra.gui import DistraGUIServer
from distra.gui_routes import POST_ROUTES
from distra.kernel import DistraKernel
from distra.ontology import NodeType, Role
from distra.public_spaces import create_cafe_venue
from distra.resmi import akis, fiziksel, kayit
from distra.spatial_layout import place_catalog_item
from distra.village import save_ai_providers
from tests.test_resmi_yazi import base_fields
from tests.test_world_realtime import Someone

ROUTES = {path.removeprefix("/api/gui/") for path in POST_ROUTES}

# Nobody needs a right for these: the person at this computer goes somewhere, or something is only tried out. The shell
# of a desk and the tools of a model find out by themselves what the actor may do.
FREE = set("presence travel/embark travel/return layout/building/validate layout/item/validate run-ollama terminal".split())

# Who may look may also talk there, propose something in the margin and pass a copy on.
LOOKING_IS_ENOUGH = set("""
    act agent-chat chat/send pose seat typing voice/signal voice/state paper/suggest evrak-flow/refer
""".split())


class Rights(unittest.TestCase):
    """The city of ayse. burak has no right in it, gezgin may look at everything, robot may change what stands and lies
    in it, deniz was made its master, and komsu lives in a province of his own beside it."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.k = k = DistraKernel(Path(tmp.name))
        self.addCleanup(k.close)
        world = k.bootstrap_world(egemen="ayse")
        city, floor, room, desk = (world[part].id for part in ("beylik", "kat", "oda", "masa"))
        self.room = room
        place = world["arazi"]
        for kind in (NodeType.BEYLIK, NodeType.BINA, NodeType.KAT, NodeType.ODA):
            place = k.create_node(kind, "komsu", owner="komsu", parent_id=place.id)
        self.home = place.id
        for name, role in (("deniz", Role.SAHIP), ("robot", Role.ESYA_SAHIBI), ("gezgin", Role.ZIYARETCI)):
            k.grant_access(city, name, role, by_actor="ayse")
        k.save_staff_agent(name="robot", title="Yazar", model="m", oda_path=k.format_path(room), masa_name="main",
                           task_prompt="yaz", by_actor="ayse")
        k.join_room(room, actor="robot", actor_kind="agent", masa_name="main")
        save_ai_providers(k.root_dir, {"ollama": {"url": "http://127.0.0.1:9"}})  # nobody answers there
        cafe = create_cafe_venue(k, parent_id=city, name="kafe", title="Kafe", owner="ayse")["bina"]["id"]
        cabinet = k.create_node(NodeType.DOLAP, "dolap", owner="ayse", parent_id=room).id
        self.free_desk = k.create_node(NodeType.MASA, "bos-masa", owner="ayse", parent_id=room).id
        plant, board = (place_catalog_item(k, room_id=room, model_id=model, x=x, y=y, z=z, actor="ayse", create_node=False)["id"]
                        for model, x, y, z in (("bitki", 2, 0, 2), ("gorev-panosu", 0, 1.7, -4.3)))

        def made(create: Callable[..., Any], name: str, **about: Any) -> str:
            return create(k, desk, name, owner="ayse", **about)[0].id

        table = made(paper.create_table_notebook, "defter", title="Defter")
        letter = made(paper.create_letter, "mektup", body="Merhaba")
        evrak_flow.set_approval_chain(k, letter, actor="ayse", chain=["deniz", "ayse"])
        referred = evrak_flow.refer(k, table, desk, actor="ayse", recipient="deniz")[0].id
        envelope = made(paper.create_envelope, "zarf", sender="ayse", recipient="deniz")
        sheet = workbook.export_workbook_xlsx(workbook.read_workbook(k, made(workbook.create_workbook, "tablo", title="Tablo")))
        text = documents.export_document_docx(paper.read_paper_doc(k, made(documents.create_document, "yazi", title="Yazı")))
        ledger = made(muhasebe.create_books, "muhasebe", unvan="Bakkal", donem="2026")
        lines = [{"hesap": "100", "borc": "10", "alacak": "0"}, {"hesap": "600", "borc": "0", "alacak": "10"}]
        muhasebe.yevmiye_kaydet(k, ledger, tarih="2026-12-01", aciklama="Satış", satirlar=lines, actor="ayse")

        # Official letters: a draft, a signed one that is due for destruction, the record of that, and two envelopes.
        resmi.save_settings(k, {"idare": "ÖRNEK KURUM", "birim": "Yazı İşleri", "imza_yetkileri": [{"tur": "*", "unvan": "Müdür"}],
                                "kisiler": {"ayse": {"ad": "Ayşe", "soyad": "KAYA", "unvan": "Müdür"}},
                                "dosya_plani": {"903.07.02": {"ad": "Bilgi işlem", "sonuc": "imha"}}})
        usual_letter = {key: value for key, value in base_fields().items() if key not in ("baslik", "imzacilar")}
        draft, signed = (made(resmi.create, name, fields=usual_letter) for name in ("taslak", "imzali"))
        members = [{"ad": "A", "soyad": "B", "unvan": "Üye"}, {"ad": "C", "soyad": "D", "unvan": "Üye"}]
        record = made(resmi.create, "tutanak", fields={
            **usual_letter, "tur": "tutanak", "ek_alanlar": {"yer": "Arşiv"}, "imzacilar": members})
        kayit.sayi_al(k, signed, actor="ayse")
        for official in (draft, signed, record):
            akis.akis_baslat(k, official, actor="ayse", imzaci="ayse")
        for official in (signed, record):
            akis.imzala(k, official, actor="ayse")
        sealed, carried = (fiziksel.zarf_hazirla(k, signed, desk, name, actor="ayse")[0].id for name in ("kapali", "yolda"))
        fiziksel.kuryeye_ver(k, carried, actor="ayse", kurye="deniz")

        self.usual: dict[str, Any] = {
            "parent_id": desk, "target_parent_id": desk, "hedef_masa_id": desk, "masa_id": self.free_desk, "dolap_id": cabinet,
            "room_id": room, "target_room_id": room, "building_id": cafe, "item_id": desk, "item_kind": "masa", "pano_id": board,
            "node_id": table, "evrak_id": table, "source_evrak_id": table, "published_evrak_id": table, "leaf_id": table,
            "leaf_ids": [table], "ordered_ids": [table], "letter_id": letter, "envelope_id": envelope,
            "zarf_id": sealed, "evrak_ids": [signed], "tutanak_evrak_id": record,
            "xlsx_base64": base64.b64encode(sheet).decode(), "docx_base64": base64.b64encode(text).decode(),
            "name": "robot", "agent": "robot", "new_name": "x", "title": "x", "text": "x", "note": "x", "task_prompt": "x",
            "ad": "x", "unvan": "x", "konu": "x", "gonderen": "x", "recipient": "x", "hedef": "kurum", "kurye": "x", "teslim_alan": "x",
            "chain": ["x"], "imzaci": "ayse", "adim": "imza", "komisyon_karari": "x", "unit_code": "X", "kayit_id": 1,
            "to_actor": "ayse", "target_actor": "x", "action": "mute", "access": "open", "signal_type": "offer", "act": "wave",
            "on": True, "endpoint": "http://127.0.0.1:9", "node_type": "evrak", "model_id": "bitki", "x": 0, "y": 0, "z": 0,
            "yaw": 0, "min_x": -5, "max_x": 5, "min_z": -5, "max_z": 5, "page_no": 1, "new_position": 1, "suggestion_id": "x",
            "kart_id": "x", "sutun": "bitti", "sheet": "x", "cells": {}, "csv": "kod;ad", "csv_text": "x", "retention_years": 1,
            "tarih": "2026-12-01", "kod": "100.99", "satirlar": lines, "aciklama": "x", "madde_no": 1, "gerekce": "x", "kalem": "x",
            "tur": "gelir", "tutar": "1",
        }
        self.special: dict[str, dict[str, Any]] = {
            "staff": {"name": "Kaan"}, "seat": {"seat": "x"}, "create": {"node_type": "masa", "parent_id": room},
            "layout/build": {"kind": "oda", "parent_id": floor}, "layout/item/remove": {"item_id": plant},
            "layout/unfurnish": {"items": [{"kind": "decor", "id": plant, "room_id": room, "x": 2, "z": 2, "rot_y": 0}]},
            **{what: {"node_id": room} for what in ("layout/rename", "layout/take-down")},
            **{what: {"parent_id": city} for what in ("venues/cafe/create", "venues/library/create")},
            **{f"muhasebe/{what}": {"evrak_id": ledger} for what in ("hesap", "yevmiye", "ters", "envanter", "isletme")},
            **{f"evrak-flow/{what}": {"evrak_id": letter} for what in ("paraf", "imza")}, "evrak-flow/acknowledge": {"evrak_id": referred},
            **{f"resmi/{what}": {"evrak_id": signed} for what in ("zarf", "dosyala")}, "resmi/adim": {"evrak_id": draft},
            "resmi/teslim": {"zarf_id": carried},
        }
        k.strict_acl = True
        gui = DistraGUIServer(k, port=0)
        gui.start_background()
        self.addCleanup(gui.stop)
        self.base = f"http://127.0.0.1:{gui.port}"

    def ask(self, who: str, what: str, **more: Any) -> int:
        return Someone(self.base, who).post(what, {**self.usual, **self.special.get(what, {}), **more})[0]

    def stored(self) -> dict[str, Any]:
        """Everything that is written down, but not who is where."""
        conn = self.k._get_conn()  # noqa: SLF001
        tables = [name for name, in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'") if name != "sessions"]
        files = [file for file in self.k.root_dir.rglob("*") if file.is_file() and not file.name.startswith((".", "registry.db"))]
        return {**{name: [tuple(row) for row in conn.execute(f"SELECT * FROM [{name}]")] for name in tables},
                **{str(file): file.read_bytes() for file in files}}

    def test_without_any_right_nothing_changes(self) -> None:
        """A new route without a check is found here. If it needs none, it belongs in FREE, with the reason. If the answer is
        400, the route asks for fields that `usual` does not have yet."""
        self.assertLessEqual(FREE | LOOKING_IS_ENOUGH, ROUTES)
        before = self.stored()
        for what in sorted(ROUTES - FREE):
            with self.subTest(what):
                self.assertEqual(self.ask("burak", what), 403)
        self.assertEqual(self.stored(), before)

    def test_what_looking_is_enough_for(self) -> None:
        for name in ("ayse", "gezgin"):
            Someone(self.base, name).enter(self.room)
        for what in sorted(ROUTES - FREE):
            with self.subTest(what):
                self.assertEqual(self.ask("gezgin", what) != 403, what in LOOKING_IS_ENOUGH)

    def test_a_desk_of_ones_own_does_not_open_those_of_others(self) -> None:
        """komsu may write at home, but no paper comes to him from the palace, neither itself nor as a copy."""
        desk = self.k.list_children(self.home, NodeType.MASA)[0].id
        cabinet = self.k.create_node(NodeType.DOLAP, "dolap", owner="komsu", parent_id=self.home).id
        own = {"parent_id": desk, "target_parent_id": desk, "dolap_id": cabinet}
        self.assertEqual(self.ask("komsu", "evrak", **own, name="not.txt"), 200)
        for what in ("leaf/move", "leaf/bind", "paper/deliver", "evrak-flow/refer", "resmi/dosyala", "resmi/tekit", "resmi/zarf"):
            with self.subTest(what):
                self.assertEqual(self.ask("komsu", what, **own), 403)

    def test_the_whole_city_is_a_matter_of_its_master(self) -> None:
        """Write access does not suffice, nor does a province of one's own. A request without a name comes from ayse."""
        for what in ("ai-providers", "village/seed", "travel/routes", "resmi/gelen", "resmi/havale", "resmi/defter-kur",
                     "resmi/ayarlar", "resmi/dosya-plani", "resmi/gunluk-muhurle"):
            for who, expected in (("robot", 403), ("komsu", 403), ("ayse", 200), ("deniz", 200), ("", 200)):
                with self.subTest(what, who=who):
                    self.assertEqual(self.ask(who, what), expected)
        for who, expected in (("robot", 403), ("burak", 403), ("deniz", 200), ("ayse", 200)):
            with self.subTest("a new country", who=who):
                self.assertEqual(self.ask(who, "create", node_type="ulke", name=f"{who} ülkesi", parent_id=None), expected)

    def test_the_registers_belong_to_the_desk_of_the_document_service(self) -> None:
        self.k.grant_access(self.free_desk, "memur", Role.ESYA_SAHIBI, by_actor="ayse")
        self.assertEqual(self.ask("memur", "resmi/gelen"), 403)
        self.assertEqual(self.ask("ayse", "resmi/defter-kur"), 200)
        self.assertEqual([self.ask("memur", what) for what in ("resmi/gelen", "resmi/havale", "resmi/ayarlar")], [200, 200, 403])
        self.k.delete_node(self.free_desk, actor="ayse")
        self.assertEqual([self.ask(who, "resmi/gelen") for who in ("memur", "ayse")], [403, 200])


if __name__ == "__main__":
    unittest.main()
