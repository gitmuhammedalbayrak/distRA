"""Tests for paper-native documents: Table Notebook (#5), Notebooks/Books/Sheets (#6), Correspondence (#7), and Official Docs/CSV-XLSX (#16)."""

from __future__ import annotations

import io
import json
import tempfile
import unittest
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from distra.desk_terminal import run_restricted_command
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.mcp_server import DistraMCPServer
from distra.ontology import NodeType, Role
from distra.paper import (
    PaperValidationError,
    add_page,
    add_suggestion,
    create_book,
    create_checklist,
    create_envelope,
    create_letter,
    create_minutes,
    create_notebook,
    create_petition,
    create_postcard,
    create_sheet,
    create_table_notebook,
    delete_table_row,
    deliver_correspondence,
    enclose_in_envelope,
    export_table_csv,
    export_table_xlsx,
    import_table_csv,
    import_table_xlsx,
    open_envelope,
    read_envelope_for_actor,
    read_paper_doc,
    resolve_suggestion,
    seal_envelope,
    update_page_content,
    update_paper_fields,
    upsert_table_row,
)


class TestDistraPaper(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.kernel = DistraKernel(self.root)
        self.world = self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="ana-beylik",
            egemen="hakan",
            saray="saray",
            kat="kat-1",
            oda="ana-oda",
        )
        self.masa = self.world["masa"]

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _post(self, base: str, path: str, payload: dict) -> dict:
        req = urllib.request.Request(
            f"{base}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_table_notebook_persistence_totals_and_ai_suggestions(self) -> None:
        node, doc = create_table_notebook(
            self.kernel,
            self.masa.id,
            "uretim-defteri.paper",
            owner="hakan",
            title="Haftalık Üretim Planı",
            period="2026-W50",
            page_date="2026-12-07",
        )
        self.assertEqual(doc["doc_kind"], "table_notebook")
        self.assertEqual(doc["cover"]["title"], "Haftalık Üretim Planı")
        self.assertEqual(doc["cover"]["period"], "2026-W50")
        self.assertEqual(doc["pages"][0]["page_no"], 1)
        self.assertEqual(doc["pages"][0]["date"], "2026-12-07")

        # Validation rejects non-numeric input on number columns
        with self.assertRaises(PaperValidationError):
            upsert_table_row(
                self.kernel,
                node.id,
                1,
                actor="hakan",
                cells={"tarih": "2026-12-07", "urun": "Tablet-A", "planlanan": "on-bes"},
            )

        # Insert rows and check totals
        doc = upsert_table_row(
            self.kernel,
            node.id,
            1,
            actor="hakan",
            cells={"tarih": "2026-12-07", "urun": "Tablet-A", "planlanan": 100, "gerceklesen": 90},
        )
        row1_id = doc["pages"][0]["rows"][0]["id"]
        doc = upsert_table_row(
            self.kernel,
            node.id,
            1,
            actor="hakan",
            cells={"tarih": "2026-12-08", "urun": "Tablet-B", "planlanan": 50, "gerceklesen": 45},
        )
        self.assertEqual(doc["pages"][0]["totals"]["planlanan"], 150)
        self.assertEqual(doc["pages"][0]["totals"]["gerceklesen"], 135)

        # Add a second dated page
        doc = add_page(
            self.kernel,
            node.id,
            actor="hakan",
            date="2026-12-14",
            title="2. Hafta",
            page_kind="table",
        )
        self.assertEqual(len(doc["pages"]), 2)
        self.assertEqual(doc["pages"][1]["page_no"], 2)
        self.assertEqual(doc["pages"][1]["date"], "2026-12-14")

        # AI leaves a cell suggestion anchored to row1 WITHOUT mutating source cell
        doc = add_suggestion(
            self.kernel,
            node.id,
            actor="ajan-plan",
            page_no=1,
            row_id=row1_id,
            col_key="planlanan",
            proposed_value=120,
            note="Talep artışı nedeniyle hedef 120 olmalı.",
        )
        self.assertEqual(doc["pages"][0]["rows"][0]["cells"]["planlanan"], 100)
        sug1_id = doc["suggestions"][0]["id"]
        self.assertEqual(doc["suggestions"][0]["status"], "pending")
        self.assertEqual(doc["suggestions"][0]["row_id"], row1_id)

        # Rejecting leaves data untouched
        doc = add_suggestion(
            self.kernel,
            node.id,
            actor="ajan-plan",
            page_no=1,
            row_id=row1_id,
            col_key="gerceklesen",
            proposed_value=95,
            note="Deneme önerisi",
        )
        sug2_id = doc["suggestions"][1]["id"]
        doc = resolve_suggestion(self.kernel, node.id, sug2_id, actor="hakan", accept=False)
        self.assertEqual(doc["pages"][0]["rows"][0]["cells"]["gerceklesen"], 90)
        self.assertEqual(doc["suggestions"][1]["status"], "rejected")

        # Accepting applies exact proposed value and recalculates totals
        doc = resolve_suggestion(self.kernel, node.id, sug1_id, actor="hakan", accept=True)
        self.assertEqual(doc["pages"][0]["rows"][0]["cells"]["planlanan"], 120)
        self.assertEqual(doc["pages"][0]["totals"]["planlanan"], 170)
        self.assertEqual(doc["suggestions"][0]["status"], "accepted")

        # Delete second row
        row2_id = doc["pages"][0]["rows"][1]["id"]
        doc = delete_table_row(self.kernel, node.id, 1, row2_id, actor="hakan")
        self.assertEqual(len(doc["pages"][0]["rows"]), 1)
        self.assertEqual(doc["pages"][0]["totals"]["planlanan"], 120)

        # Re-open kernel from disk and verify layout, pages, rows & suggestions persist
        reopened = DistraKernel(self.root)
        reloaded = read_paper_doc(reopened, node.id)
        self.assertEqual(reloaded["cover"]["title"], "Haftalık Üretim Planı")
        self.assertEqual(len(reloaded["pages"]), 2)
        self.assertEqual(reloaded["pages"][0]["rows"][0]["cells"]["planlanan"], 120)
        self.assertEqual(reloaded["suggestions"][0]["status"], "accepted")

    def test_strict_acl_suggestion_and_mcp_tools(self) -> None:
        sk = DistraKernel(self.root / "strict", strict_acl=True)
        w = sk.bootstrap_world(ulke="tr", arazi="d0", beylik="b0", egemen="hakan")
        masa = w["masa"]
        node, _ = create_table_notebook(
            sk, masa.id, "plan.paper", owner="hakan", title="Sıkı Yetki Defteri"
        )
        doc = upsert_table_row(
            sk, node.id, 1, actor="hakan", cells={"tarih": "2026-12-07", "urun": "A", "planlanan": 10}
        )
        row_id = doc["pages"][0]["rows"][0]["id"]

        # Unrelated stranger cannot suggest
        with self.assertRaises(PermissionDeniedError):
            add_suggestion(
                sk, node.id, actor="yabanci", page_no=1, row_id=row_id, note="Yetkisiz"
            )

        # Grant reviewer ZIYARETCI role: can leave non-destructive suggestion via MCP, cannot accept
        sk.grant_access(masa.id, "ajan-denetci", Role.ZIYARETCI, by_actor="hakan")
        mcp = DistraMCPServer(sk)
        resp = mcp.handle_request(
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "distra_paper_suggest",
                    "arguments": {
                        "evrak_path": "/tr/d0/b0/saray/kat-1/ana-oda/main/plan.paper",
                        "actor": "ajan-denetci",
                        "page_no": 1,
                        "row_id": row_id,
                        "col_key": "planlanan",
                        "proposed_value": 25,
                        "note": "MCP önerisi: 25 adet",
                    },
                },
            }
        )
        assert resp is not None
        self.assertFalse(resp["result"]["isError"])
        # Source cell untouched!
        after_sug = read_paper_doc(sk, node.id)
        self.assertEqual(after_sug["pages"][0]["rows"][0]["cells"]["planlanan"], 10)
        sug_id = after_sug["suggestions"][0]["id"]

        # ZIYARETCI cannot accept suggestion
        with self.assertRaises(PermissionDeniedError):
            resolve_suggestion(sk, node.id, sug_id, actor="ajan-denetci", accept=True)

        # Owner accepts
        resolved = resolve_suggestion(sk, node.id, sug_id, actor="hakan", accept=True)
        self.assertEqual(resolved["pages"][0]["rows"][0]["cells"]["planlanan"], 25)

    def test_gui_table_notebook_http_lifecycle(self) -> None:
        gui = DistraGUIServer(self.kernel, host="127.0.0.1", port=0)
        gui.start_background()
        try:
            base = f"http://127.0.0.1:{gui.port}"
            created = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "table_notebook",
                    "name": "gui-plan.paper",
                    "title": "GUI Üretim Defteri",
                    "period": "2026-W50",
                    "actor": "hakan",
                },
            )
            eid = created["evrak"]["id"]
            self.assertEqual(created["paper"]["doc_kind"], "table_notebook")

            row_res = self._post(
                base,
                "/api/gui/paper/row",
                {
                    "evrak_id": eid,
                    "page_no": 1,
                    "cells": {"tarih": "2026-12-07", "urun": "Sensör", "planlanan": 40, "gerceklesen": 38},
                    "actor": "hakan",
                },
            )
            row_id = row_res["paper"]["pages"][0]["rows"][0]["id"]
            self.assertEqual(row_res["paper"]["pages"][0]["totals"]["planlanan"], 40)

            sug_res = self._post(
                base,
                "/api/gui/paper/suggest",
                {
                    "evrak_id": eid,
                    "actor": "ajan-ai",
                    "page_no": 1,
                    "row_id": row_id,
                    "col_key": "gerceklesen",
                    "proposed_value": 42,
                    "note": "Sayım güncellemesi",
                },
            )
            sug_id = sug_res["paper"]["suggestions"][0]["id"]
            self.assertEqual(sug_res["paper"]["pages"][0]["rows"][0]["cells"]["gerceklesen"], 38)

            res_accept = self._post(
                base,
                "/api/gui/paper/resolve-suggestion",
                {"evrak_id": eid, "suggestion_id": sug_id, "actor": "hakan", "accept": True},
            )
            self.assertEqual(res_accept["paper"]["pages"][0]["rows"][0]["cells"]["gerceklesen"], 42)
            self.assertEqual(res_accept["paper"]["pages"][0]["totals"]["gerceklesen"], 42)

            # Create mixed notebook, sheet, and book via GUI API (#6)
            nb = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "notebook",
                    "name": "gui-defter.paper",
                    "title": "Karışık Not Defteri",
                    "binding": "spiral",
                    "paper_size": "A5",
                    "page_kind": "lined",
                    "actor": "hakan",
                },
            )
            self.assertEqual(nb["paper"]["cover"]["binding"], "spiral")
            self.assertEqual(nb["paper"]["cover"]["paper_size"], "A5")
            updated_nb = self._post(
                base,
                "/api/gui/paper/page-content",
                {
                    "evrak_id": nb["evrak"]["id"],
                    "page_no": 1,
                    "content": "Birinci çizgili sayfa notu",
                    "actor": "hakan",
                },
            )
            self.assertEqual(updated_nb["paper"]["pages"][0]["content"], "Birinci çizgili sayfa notu")

            bk = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "book",
                    "name": "gui-kitap.paper",
                    "title": "distRA Mimarisi",
                    "author": "hakan",
                    "subject": "İşletim Sistemleri",
                    "paper_size": "A5",
                    "actor": "hakan",
                },
            )
            self.assertEqual(bk["paper"]["doc_kind"], "book")
        finally:
            gui.stop()

    def test_notebook_binding_sizes_mixed_pages_sheet_and_book(self) -> None:
        # 1. Spiral A5 notebook with mixed lined, blank, and table pages
        nb_node, nb = create_notebook(
            self.kernel,
            self.masa.id,
            "saha-defteri.paper",
            owner="hakan",
            title="Saha Defteri",
            binding="spiral",
            paper_size="A5",
            default_page_kind="lined",
        )
        self.assertEqual(nb["cover"]["binding"], "spiral")
        self.assertEqual(nb["cover"]["paper_size"], "A5")
        self.assertEqual(nb["pages"][0]["page_kind"], "lined")

        nb = update_page_content(
            self.kernel, nb_node.id, 1, actor="hakan", content="Çizgili giriş notu"
        )
        nb = add_page(
            self.kernel,
            nb_node.id,
            actor="hakan",
            title="Kroki Alanı",
            page_kind="blank",
            content="Serbest çizim taslağı",
        )
        nb = add_page(
            self.kernel,
            nb_node.id,
            actor="hakan",
            title="Ölçüm Tablosu",
            page_kind="table",
        )
        nb = upsert_table_row(
            self.kernel,
            nb_node.id,
            3,
            actor="hakan",
            cells={"tarih": "2026-12-07", "urun": "Boru", "planlanan": 12, "gerceklesen": 12},
        )
        self.assertEqual([p["page_kind"] for p in nb["pages"]], ["lined", "blank", "table"])
        self.assertEqual(nb["pages"][2]["totals"]["planlanan"], 12)

        # Bound A6 notebook preserves independent binding & size
        b_node, b_doc = create_notebook(
            self.kernel,
            self.masa.id,
            "cep-defteri.paper",
            owner="hakan",
            title="Cep Defteri",
            binding="bound",
            paper_size="A6",
            default_page_kind="blank",
        )
        self.assertEqual(b_doc["cover"]["binding"], "bound")
        self.assertEqual(b_doc["cover"]["paper_size"], "A6")
        self.assertEqual(b_doc["pages"][0]["page_kind"], "blank")

        # 2. Single leaf sheets across A4/A5/A6; cannot add extra pages to a single sheet
        s_node, s_doc = create_sheet(
            self.kernel,
            self.masa.id,
            "tek-yaprak.paper",
            owner="hakan",
            title="Tek Yaprak Fiş",
            paper_size="A6",
            page_kind="blank",
            content="Hızlı tek yaprak not",
        )
        self.assertEqual(s_doc["doc_kind"], "sheet")
        self.assertEqual(s_doc["cover"]["paper_size"], "A6")
        with self.assertRaises(PaperValidationError):
            add_page(self.kernel, s_node.id, actor="hakan", page_kind="lined")

        # 3. Book object distinct from notebook, with cover & ordered chapters
        bk_node, bk = create_book(
            self.kernel,
            self.masa.id,
            "kitap.paper",
            owner="hakan",
            title="Mekânsal İnternet",
            author="Muhammed Albayrak",
            subject="Sistem Mimarisi",
            paper_size="A4",
            pages=[
                {"chapter": "Önsöz", "body": "Klasör içinde klasör olmaz."},
                {"chapter": "Araziler", "body": "Her bilgisayar bir arazidir."},
            ],
        )
        self.assertEqual(bk["doc_kind"], "book")
        self.assertEqual(bk["cover"]["author"], "Muhammed Albayrak")
        self.assertEqual(len(bk["pages"]), 2)
        self.assertEqual(bk["pages"][1]["chapter"], "Araziler")

        # Re-open from disk and confirm order, page kinds, and content persist
        reopened = DistraKernel(self.root)
        reloaded_nb = read_paper_doc(reopened, nb_node.id)
        self.assertEqual([p["page_kind"] for p in reloaded_nb["pages"]], ["lined", "blank", "table"])
        self.assertEqual(reloaded_nb["pages"][0]["content"], "Çizgili giriş notu")
        self.assertEqual(reloaded_nb["pages"][2]["totals"]["planlanan"], 12)
        reloaded_bk = read_paper_doc(reopened, bk_node.id)
        self.assertEqual(reloaded_bk["pages"][0]["body"], "Klasör içinde klasör olmaz.")

    def test_letter_sealed_envelope_postcard_and_delivery_isolation(self) -> None:
        # Prepare recipient desk ("ayse")
        ayse_oda = self.kernel.create_node(
            NodeType.ODA, "ayse-odasi", owner="ayse", parent_id=self.world["kat"].id
        )
        ayse_masa = self.kernel.get_child_by_name(ayse_oda.id, "main", NodeType.MASA)
        assert ayse_masa is not None

        # 1. Draft a letter
        lt_node, lt_doc = create_letter(
            self.kernel,
            self.masa.id,
            "davet-mektubu.paper",
            owner="hakan",
            date="2026-12-07",
            salutation="Sayın Ayşe,",
            body="Teknoloji Köyü toplantısına davetlisiniz.",
            signature="Hakan",
        )
        self.assertEqual(lt_doc["doc_kind"], "letter")
        self.assertEqual(lt_doc["salutation"], "Sayın Ayşe,")

        # 2. Enclose in envelope, seal, and deliver to ayse's desk
        env_node, _ = create_envelope(
            self.kernel,
            self.masa.id,
            "ayse-zarfi.paper",
            owner="hakan",
            sender="hakan",
            recipient="ayse",
            subject="Toplantı Daveti",
        )
        enclose_in_envelope(self.kernel, env_node.id, lt_node.id, actor="hakan")
        seal_envelope(self.kernel, env_node.id, actor="hakan")

        deliv_node, deliv_doc = deliver_correspondence(
            self.kernel, env_node.id, ayse_masa.id, actor="hakan"
        )
        self.assertTrue(deliv_doc["delivered"])
        self.assertNotEqual(deliv_node.id, env_node.id)

        # Mutate sender's original draft letter -> delivered envelope copy remains unchanged!
        update_paper_fields(
            self.kernel, lt_node.id, actor="hakan", fields={"body": "Değişmiş taslak"}
        )

        # Unauthorized actor ("yabanci") cannot open or peek into sealed envelope
        redacted = read_envelope_for_actor(self.kernel, deliv_node.id, actor="yabanci")
        self.assertTrue(redacted["locked"])
        self.assertIsNone(redacted["enclosed_doc"])
        with self.assertRaises(PermissionDeniedError):
            open_envelope(self.kernel, deliv_node.id, actor="yabanci")
        peek = run_restricted_command(self.kernel, ayse_masa.id, f"read {deliv_node.name}", actor="yabanci")
        self.assertTrue(peek["blocked"])
        self.assertNotIn("davetlisiniz", peek["output"])
        for reader, text in (("ayse", deliv_node), ("yabanci", lt_node)):       # their own post, and what lies open on a desk
            desk = self.kernel.get_node(text.id).parent_id
            assert desk is not None
            read = run_restricted_command(self.kernel, desk, f"read {text.name}", actor=reader)
            self.assertIn("doc_kind", read["output"])

        # Authorized recipient ("ayse") opens sealed envelope and reads original enclosed letter
        opened = open_envelope(self.kernel, deliv_node.id, actor="ayse")
        self.assertFalse(opened["sealed"])
        self.assertEqual(opened["opened_by"], "ayse")
        self.assertEqual(
            opened["enclosed_doc"]["body"], "Teknoloji Köyü toplantısına davetlisiniz."
        )

        # 3. Two-sided Postcard delivered WITHOUT an envelope + draft isolation
        pc_node, pc_doc = create_postcard(
            self.kernel,
            self.masa.id,
            "koy-kartpostali.paper",
            owner="hakan",
            front_design="teknokoy",
            front_caption="Teknoloji Köyü'nden Selam!",
            message="Köprü ve dere harika görünüyor.",
            recipient="ayse",
            address="/turkiye/disk0/ana-beylik/saray/kat-1/ayse-odasi/main",
            sender="hakan",
        )
        self.assertEqual(pc_doc["front"]["design"], "teknokoy")
        self.assertEqual(pc_doc["back"]["message"], "Köprü ve dere harika görünüyor.")
        deliv_pc, _ = deliver_correspondence(
            self.kernel, pc_node.id, ayse_masa.id, actor="hakan"
        )
        update_paper_fields(
            self.kernel, pc_node.id, actor="hakan", fields={"message": "Yeni taslak mesajı"}
        )
        self.assertEqual(
            read_paper_doc(self.kernel, deliv_pc.id)["back"]["message"],
            "Köprü ve dere harika görünüyor.",
        )

    def test_gui_correspondence_http_and_sealed_403(self) -> None:
        ayse_oda = self.kernel.create_node(
            NodeType.ODA, "ayse-gui", owner="ayse", parent_id=self.world["kat"].id
        )
        ayse_masa = self.kernel.get_child_by_name(ayse_oda.id, "main", NodeType.MASA)
        assert ayse_masa is not None

        gui = DistraGUIServer(self.kernel, host="127.0.0.1", port=0)
        gui.start_background()
        try:
            base = f"http://127.0.0.1:{gui.port}"
            lt = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "letter",
                    "name": "gui-mektup.paper",
                    "salutation": "Merhaba Ayşe,",
                    "body": "Gizli mektup metni.",
                    "signature": "Hakan",
                    "actor": "hakan",
                },
            )
            env = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "envelope",
                    "name": "gui-zarf.paper",
                    "sender": "hakan",
                    "recipient": "ayse",
                    "subject": "Gizli",
                    "actor": "hakan",
                },
            )
            eid = env["evrak"]["id"]
            self._post(
                base,
                "/api/gui/paper/envelope/enclose",
                {"envelope_id": eid, "letter_id": lt["evrak"]["id"], "actor": "hakan"},
            )
            self._post(
                base,
                "/api/gui/paper/envelope/seal",
                {"envelope_id": eid, "actor": "hakan"},
            )
            deliv = self._post(
                base,
                "/api/gui/paper/deliver",
                {"source_evrak_id": eid, "target_parent_id": ayse_masa.id, "actor": "hakan"},
            )
            deliv_id = deliv["delivered_evrak"]["id"]

            # Unauthorized peek via GET returns locked=True, enclosed_doc=None
            with urllib.request.urlopen(f"{base}/api/gui/paper?evrak_id={deliv_id}&actor=yabanci") as resp:
                peek = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(peek["paper"]["locked"])
                self.assertIsNone(peek["paper"]["enclosed_doc"])

            # Unauthorized open via POST returns HTTP 403
            with self.assertRaises(urllib.error.HTTPError) as ctx_403:
                self._post(
                    base,
                    "/api/gui/paper/envelope/open",
                    {"envelope_id": deliv_id, "actor": "yabanci"},
                )
            self.assertEqual(ctx_403.exception.code, 403)

            # Authorized open succeeds
            opened = self._post(
                base,
                "/api/gui/paper/envelope/open",
                {"envelope_id": deliv_id, "actor": "ayse"},
            )
            self.assertFalse(opened["paper"]["sealed"])
            self.assertEqual(opened["paper"]["enclosed_doc"]["body"], "Gizli mektup metni.")
        finally:
            gui.stop()


class TestOfficialDocsAndTableExport(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.kernel = DistraKernel(self.root, strict_acl=True)
        self.world = self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="ana-beylik",
            egemen="hakan",
        )
        bina = self.kernel.create_node(NodeType.BINA, "merkez", owner="hakan", parent_id=self.world["beylik"].id)
        kat = self.kernel.create_node(NodeType.KAT, "kat-1", owner="hakan", parent_id=bina.id)
        oda = self.kernel.create_node(NodeType.ODA, "ofis", owner="hakan", parent_id=kat.id)
        self.masa = self.kernel.create_node(NodeType.MASA, "masa", owner="hakan", parent_id=oda.id)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    @staticmethod
    def _post(base: str, path: str, payload: dict) -> dict:
        req = urllib.request.Request(
            f"{base}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_the_letters_of_others(self) -> None:
        self.kernel.grant_access(self.masa.id, "konuk", Role.ZIYARETCI, by_actor="hakan")  # may read what lies here
        letter, _ = create_letter(self.kernel, self.masa.id, "mektup.paper", owner="hakan", body="Zam yok.")
        envelope, _ = create_envelope(self.kernel, self.masa.id, "zarf.paper", owner="hakan", sender="hakan", recipient="ayse")
        enclose_in_envelope(self.kernel, envelope.id, letter.id, actor="hakan")
        for actor in ("yabanci", "konuk"):
            with self.subTest(actor):
                with self.assertRaises(PermissionDeniedError):
                    open_envelope(self.kernel, envelope.id, actor=actor)
                with self.assertRaises(PermissionDeniedError):  # the copy would be theirs to open
                    deliver_correspondence(self.kernel, envelope.id, self.masa.id, actor=actor, recipient=actor)
        self.assertIsNone(read_paper_doc(self.kernel, envelope.id)["opened_by"])
        seal_envelope(self.kernel, envelope.id, actor="hakan")
        post, _ = deliver_correspondence(self.kernel, envelope.id, self.masa.id, actor="hakan")
        for paper in (envelope, post):
            self.assertEqual(open_envelope(self.kernel, paper.id, actor="ayse")["enclosed_doc"]["body"], "Zam yok.")

    def test_petition_minutes_and_checklist(self) -> None:
        with self.assertRaises(PaperValidationError):
            create_petition(self.kernel, self.masa.id, "bad-pet.paper", owner="hakan", recipient="  ")

        p_node, p_doc = create_petition(
            self.kernel,
            self.masa.id,
            "izin-dilekcesi.paper",
            owner="hakan",
            recipient="Genel Müdürlük",
            subject="Laboratuvar Ekipmanı",
            request_body="Talep arzıdır.",
        )
        self.assertEqual(p_doc["doc_kind"], "petition")
        self.assertIsNone(p_doc["signed_at"])
        p_signed = update_paper_fields(
            self.kernel,
            p_node.id,
            actor="hakan",
            fields={"request_body": "Güncel talep.", "sign": True},
        )
        self.assertIsNotNone(p_signed["signed_at"])
        self.assertEqual(p_signed["signed_by"], "hakan")

        m_node, m_doc = create_minutes(
            self.kernel,
            self.masa.id,
            "haftalik-tutanak.paper",
            owner="hakan",
            title="Haftalık Toplantı",
            location="Oda 101",
            participants=["hakan", "ayse"],
            decisions=[{"topic": "Bütçe", "decision": "Onaylandı", "owner": "hakan"}],
        )
        self.assertEqual(m_doc["doc_kind"], "minutes")
        m_upd = update_paper_fields(
            self.kernel,
            m_node.id,
            actor="hakan",
            fields={
                "participants": ["hakan", "ayse", "mehmet"],
                "decisions": m_doc["decisions"] + [{"topic": "Takvim", "decision": "Cuma", "owner": "ayse"}],
                "sign_actor": "ayse",
            },
        )
        self.assertEqual(len(m_upd["decisions"]), 2)
        self.assertEqual([s["actor"] for s in m_upd["signatures"]], ["ayse"])

        c_node, c_doc = create_checklist(
            self.kernel,
            self.masa.id,
            "kalite-foyu.paper",
            owner="hakan",
            title="Üretim Kontrolü",
            items=[
                {"item": "Güvenlik vanası", "result": "pass", "note": "Normal"},
                {"item": "Etiketleme", "result": "fail", "note": "Eksik"},
                {"item": "Soğuk depo", "result": "na"},
            ],
        )
        self.assertEqual([it["result"] for it in c_doc["items"]], ["pass", "fail", "na"])
        self.assertTrue(all(it["checked_at"] for it in c_doc["items"]))
        with self.assertRaises(PaperValidationError):
            create_checklist(
                self.kernel,
                self.masa.id,
                "hatali-foy.paper",
                owner="hakan",
                title="Hatalı",
                items=[{"item": "Test", "result": "invalid"}],
            )

    def test_csv_and_xlsx_roundtrip(self) -> None:
        src_node, _ = create_table_notebook(
            self.kernel,
            self.masa.id,
            "uretim-kaynak.paper",
            owner="hakan",
            title="Kaynak Üretim",
        )
        upsert_table_row(
            self.kernel,
            src_node.id,
            1,
            actor="hakan",
            cells={"tarih": "2026-12-01", "urun": "Aşı Kutusu", "planlanan": 100, "gerceklesen": 95},
        )
        upsert_table_row(
            self.kernel,
            src_node.id,
            1,
            actor="hakan",
            cells={"tarih": "2026-12-02", "urun": "Serolojik Kit", "planlanan": 50, "gerceklesen": 50},
        )
        src_doc = read_paper_doc(self.kernel, src_node.id)
        assert src_doc is not None

        csv_text = export_table_csv(src_doc, page_no=1)
        self.assertIn("tarih,urun,planlanan,gerceklesen", csv_text)
        self.assertIn("Aşı Kutusu", csv_text)

        csv_dst, _ = create_table_notebook(
            self.kernel,
            self.masa.id,
            "csv-hedef.paper",
            owner="hakan",
            title="CSV Hedef",
        )
        csv_imported = import_table_csv(self.kernel, csv_dst.id, 1, csv_text, actor="hakan", replace=True)
        self.assertEqual(len(csv_imported["pages"][0]["rows"]), 2)
        self.assertEqual(csv_imported["pages"][0]["totals"]["planlanan"], 150)
        self.assertEqual(csv_imported["pages"][0]["totals"]["gerceklesen"], 145)

        xlsx_bytes = export_table_xlsx(src_doc, page_no=1)
        with zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r") as zf:
            self.assertIn("xl/worksheets/sheet1.xml", zf.namelist())
            ws_root = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
            self.assertTrue(ws_root.tag.endswith("worksheet"))

        xlsx_dst, _ = create_table_notebook(
            self.kernel,
            self.masa.id,
            "xlsx-hedef.paper",
            owner="hakan",
            title="XLSX Hedef",
        )
        xlsx_imported = import_table_xlsx(self.kernel, xlsx_dst.id, 1, xlsx_bytes, actor="hakan", replace=True)
        self.assertEqual(len(xlsx_imported["pages"][0]["rows"]), 2)
        self.assertEqual(xlsx_imported["pages"][0]["totals"]["planlanan"], 150)
        self.assertEqual(xlsx_imported["pages"][0]["totals"]["gerceklesen"], 145)

    def test_gui_official_docs_and_export_import_http(self) -> None:
        gui = DistraGUIServer(self.kernel, port=0)
        gui.start_background()
        base = f"http://127.0.0.1:{gui.port}"
        try:
            for kind, name in (
                ("petition", "gui-dilekce.paper"),
                ("minutes", "gui-tutanak.paper"),
                ("checklist", "gui-foy.paper"),
            ):
                created = self._post(
                    base,
                    "/api/gui/paper/create",
                    {
                        "parent_id": self.masa.id,
                        "doc_kind": kind,
                        "name": name,
                        "title": f"Test {kind}",
                        "recipient": "Başkanlık",
                        "actor": "hakan",
                    },
                )
                self.assertEqual(created["paper"]["doc_kind"], kind)

            tbl = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "table_notebook",
                    "name": "http-tablo.paper",
                    "title": "HTTP Tablo",
                    "actor": "hakan",
                },
            )
            ev_id = tbl["evrak"]["id"]
            self._post(
                base,
                "/api/gui/paper/row",
                {
                    "evrak_id": ev_id,
                    "page_no": 1,
                    "actor": "hakan",
                    "cells": {"tarih": "2026-12-03", "urun": "Cam Şişe", "planlanan": 40, "gerceklesen": 38},
                },
            )

            with urllib.request.urlopen(f"{base}/api/gui/paper/export?evrak_id={ev_id}&page_no=1&format=csv&actor=hakan") as resp:
                self.assertIn("text/csv", resp.headers.get("Content-Type", ""))
                self.assertIn("attachment;", resp.headers.get("Content-Disposition", ""))
                body = resp.read().decode("utf-8")
                self.assertIn("Cam Şişe", body)

            with urllib.request.urlopen(f"{base}/api/gui/paper/export?evrak_id={ev_id}&page_no=1&format=xlsx&actor=hakan") as resp:
                self.assertIn("spreadsheetml.sheet", resp.headers.get("Content-Type", ""))
                with zipfile.ZipFile(io.BytesIO(resp.read()), "r") as zf:
                    self.assertIn("xl/worksheets/sheet1.xml", zf.namelist())

            # Missing node -> 404, invalid format -> 400
            with self.assertRaises(urllib.error.HTTPError) as ctx_404:
                urllib.request.urlopen(f"{base}/api/gui/paper/export?evrak_id=nonexistent-id&format=csv")
            self.assertEqual(ctx_404.exception.code, 404)

            with self.assertRaises(urllib.error.HTTPError) as ctx_400:
                urllib.request.urlopen(f"{base}/api/gui/paper/export?evrak_id={ev_id}&format=pdf")
            self.assertEqual(ctx_400.exception.code, 400)

            # Sealed envelope export blocked -> 403
            lt = self._post(
                base,
                "/api/gui/paper/create",
                {"parent_id": self.masa.id, "doc_kind": "letter", "name": "l.paper", "body": "x", "actor": "hakan"},
            )
            env = self._post(
                base,
                "/api/gui/paper/create",
                {
                    "parent_id": self.masa.id,
                    "doc_kind": "envelope",
                    "name": "z.paper",
                    "sender": "hakan",
                    "recipient": "ayse",
                    "actor": "hakan",
                },
            )
            self._post(base, "/api/gui/paper/envelope/enclose", {"envelope_id": env["evrak"]["id"], "letter_id": lt["evrak"]["id"], "actor": "hakan"})
            self._post(base, "/api/gui/paper/envelope/seal", {"envelope_id": env["evrak"]["id"], "actor": "hakan"})
            with self.assertRaises(urllib.error.HTTPError) as ctx_403:
                urllib.request.urlopen(f"{base}/api/gui/paper/export?evrak_id={env['evrak']['id']}&actor=yabanci")
            self.assertEqual(ctx_403.exception.code, 403)

            # Import CSV over HTTP + ACL 403 check
            imported = self._post(
                base,
                "/api/gui/paper/import-csv",
                {
                    "evrak_id": ev_id,
                    "page_no": 1,
                    "csv_text": "tarih,urun,planlanan,gerceklesen\n2026-12-04,Kapak,60,60\n",
                    "actor": "hakan",
                    "replace": False,
                },
            )
            self.assertEqual(len(imported["paper"]["pages"][0]["rows"]), 2)
            self.assertEqual(imported["paper"]["pages"][0]["totals"]["planlanan"], 100)

            self.kernel.grant_access(ev_id, "ziyaretci", Role.ZIYARETCI, by_actor="hakan")
            with self.assertRaises(urllib.error.HTTPError) as ctx_acl:
                self._post(
                    base,
                    "/api/gui/paper/import-csv",
                    {
                        "evrak_id": ev_id,
                        "page_no": 1,
                        "csv_text": "tarih,urun,planlanan,gerceklesen\n2026-12-05,Yetkisiz,1,1\n",
                        "actor": "ziyaretci",
                    },
                )
            self.assertEqual(ctx_acl.exception.code, 403)
        finally:
            gui.stop()


if __name__ == "__main__":
    unittest.main()

