"""v0.10 document system over the GUI HTTP API (#49, #50, #53, #54)."""

from __future__ import annotations

import base64
import json
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel

DESK = "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main"


class EvrakGuiApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self._tmp.name))
        self.kernel.bootstrap_world(egemen="ali")
        self.desk = self.kernel.resolve_path(DESK)
        self.gui = DistraGUIServer(self.kernel, port=0, gui_token="")
        self.gui.start_background()
        self.base = f"http://127.0.0.1:{self.gui.port}"

    def tearDown(self) -> None:
        self.gui.stop()
        self.kernel.close()
        self._tmp.cleanup()

    def post(self, path: str, body: dict) -> dict:
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read())

    def get(self, path: str) -> tuple[bytes, str]:
        with urllib.request.urlopen(self.base + path, timeout=20) as resp:
            return resp.read(), resp.headers["Content-Type"]

    def test_official_letter_flow_and_exports(self) -> None:
        created = self.post("/api/gui/document/create", {
            "actor": "ali", "parent_id": self.desk.id, "name": "cagri.json", "title": "Çağrı",
            "template": "resmi_yazi", "fields": {"kurum": "Örnek Kurumu", "konu": "Deneme", "muhatap": "Birime",
                                                 "metin": "Metin."}})
        evrak_id = created["node"]["id"]
        number = self.post("/api/gui/evrak-flow/number", {"actor": "ali", "evrak_id": evrak_id, "unit_code": "YIM"})
        self.assertTrue(number["paper"]["flow"]["number"].startswith("YIM-"))
        sayi_row = next(b for b in number["paper"]["blocks"] if b.get("role") == "sayi_tarih")["rows"][0][0]
        self.assertEqual(sayi_row, f"Sayı : {number['paper']['flow']['number']}")
        self.post("/api/gui/evrak-flow/chain", {"actor": "ali", "evrak_id": evrak_id, "chain": ["sef", "mudur"]})
        self.post("/api/gui/evrak-flow/paraf", {"actor": "sef", "evrak_id": evrak_id})
        signed = self.post("/api/gui/evrak-flow/imza", {"actor": "mudur", "evrak_id": evrak_id})
        self.assertTrue(signed["paper"]["flow"]["locked"])
        verify, _ = self.get(f"/api/gui/evrak-flow/verify?evrak_id={evrak_id}")
        self.assertTrue(json.loads(verify)["valid"])
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.post("/api/gui/document/update", {"actor": "ali", "evrak_id": evrak_id, "blocks": []})
        self.assertEqual(cm.exception.code, 400)
        pdf, ctype = self.get(f"/api/gui/document/export?evrak_id={evrak_id}&format=pdf")
        self.assertEqual((pdf[:5], ctype), (b"%PDF-", "application/pdf"))
        docx, _ = self.get(f"/api/gui/document/export?evrak_id={evrak_id}&format=docx")
        self.assertEqual(docx[:2], b"PK")
        back = self.post("/api/gui/document/import-docx", {"actor": "ali", "parent_id": self.desk.id,
                                                           "name": "geri.json", "docx_base64": base64.b64encode(docx).decode()})
        self.assertEqual(back["paper"]["doc_kind"], "document")
        history, _ = self.get(f"/api/gui/evrak-flow/history?evrak_id={evrak_id}")
        self.assertEqual([e["action"] for e in json.loads(history)["events"]], ["number", "chain", "paraf", "imza"])

    def test_workbook_and_leaves(self) -> None:
        wb = self.post("/api/gui/workbook/create", {"actor": "ali", "parent_id": self.desk.id, "name": "h.json",
                                                    "title": "Hesap"})
        wid = wb["node"]["id"]
        doc = self.post("/api/gui/workbook/cells", {"actor": "ali", "evrak_id": wid, "sheet": "Sayfa1",
                                                    "cells": {"A1": {"input": "2"}, "A2": {"input": "=A1*21"}}})
        self.assertEqual(doc["paper"]["sheets"][0]["cells"]["A2"]["value"], 42.0)
        xlsx, _ = self.get(f"/api/gui/workbook/export?evrak_id={wid}")
        self.assertEqual(xlsx[:2], b"PK")
        ids = [self.post("/api/gui/leaf/create", {"actor": "ali", "parent_id": self.desk.id, "name": f"y{i}.json",
                                                  "ruling": "grid"})["node"]["id"] for i in range(2)]
        listed, _ = self.get(f"/api/gui/leaf/list?parent_id={self.desk.id}")
        self.assertEqual([x["id"] for x in json.loads(listed)["leaves"]], ids)
        bound = self.post("/api/gui/leaf/bind", {"actor": "ali", "leaf_ids": ids[::-1], "target_parent_id": self.desk.id,
                                                 "name": "defter.json", "title": "Defter"})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.post("/api/gui/paper/page/remove", {"actor": "ali", "evrak_id": bound["node"]["id"], "page_no": 1})
        self.assertEqual(cm.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
