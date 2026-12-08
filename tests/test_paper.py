"""Tests for paper-native documents: Table Notebook (#5), Notebooks/Books/Sheets (#6), Correspondence (#7), and Official Docs/CSV-XLSX (#16)."""

from __future__ import annotations

import json
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.mcp_server import DistraMCPServer
from distra.ontology import Role
from distra.paper import (
    PaperValidationError,
    add_page,
    add_suggestion,
    create_table_notebook,
    delete_table_row,
    read_paper_doc,
    resolve_suggestion,
    upsert_table_row,
)


class TestDistraPaper(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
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
        finally:
            gui.stop()


if __name__ == "__main__":
    unittest.main()
