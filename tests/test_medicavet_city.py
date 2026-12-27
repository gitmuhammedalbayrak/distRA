"""End-to-end tests for Kent A Medicavet single-floor building, hourly mail cycle, Gemini defaults, and assistant mail watch."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from distra.agent_talk import agent_chat
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel
from distra.medicavet_city import (
    CITY_ROLES,
    CITY_ROOMS,
    get_mail_watch_status,
    get_medicavet_city_status,
    list_palace_mail,
    run_medicavet_hourly_cycle,
    setup_medicavet_city,
)
from distra.ollama_agent import DEFAULT_GEMINI_MODEL, generate_with_provider
from distra.ontology import NodeType
from distra.paper import open_envelope, read_envelope_for_actor
from distra.realtime import RoomRealtimeHub
from distra.realtime_api import Person
from distra.village import load_ai_providers


class _FakeHTTPResponse:
    def __init__(self, payload: dict) -> None:
        self._bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    def read(self) -> bytes:
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class MedicavetCityTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.kernel = DistraKernel(self.root)
        self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="marmara",
            beylik="istanbul",
            egemen="alice",
        )
        self.hub = RoomRealtimeHub()

    def tearDown(self) -> None:
        self.kernel.close()
        self._tmp.cleanup()

    def test_setup_creates_single_floor_medicavet_rooms_staff_and_palace_mailbox(self) -> None:
        res = setup_medicavet_city(self.kernel, owner="alice")
        self.assertEqual(res["city"], "istanbul")
        self.assertEqual(res["floor"], "kat-1")
        self.assertEqual(set(res["rooms"].keys()), set(CITY_ROOMS))

        # Single floor only
        bina = self.kernel.resolve_path(res["building_path"])
        kats = self.kernel.list_children(bina.id, NodeType.KAT)
        self.assertEqual(len(kats), 1)
        self.assertEqual(kats[0].name, "kat-1")

        # 4 assigned staff members in their respective rooms
        staff = {s.name: s for s in self.kernel.list_staff_agents()}
        self.assertEqual(set(staff.keys()), {r.actor for r in CITY_ROLES})
        for role in CITY_ROLES:
            self.assertTrue(staff[role.actor].oda_path.endswith(role.oda_name))
            self.assertEqual(staff[role.actor].model, DEFAULT_GEMINI_MODEL)

        # Palace mailbox exists and archive has seeded docs
        mailbox = self.kernel.get_node(res["palace_mailbox_id"])
        self.assertEqual(mailbox.name, "posta-kutusu")
        self.assertGreaterEqual(len(res["archive_docs"]), 4)

        # Auto mail watch is ON by default
        self.assertTrue(get_mail_watch_status(self.root)["auto_enabled"])

    def test_full_hourly_cycle_delivers_sealed_envelope_and_assistant_collects(self) -> None:
        seen_prompts: list[str] = []

        def fake_generate(*, provider, model, prompt, system_prompt, api_key, ollama_url, timeout=120.0):
            seen_prompts.append(prompt)
            if "arsivci" in system_prompt:
                return "1. SOP-001, TL-001, PR-001 ve ihracat-hedefleri.txt doğrulandı."
            if "dis-ticaretci" in system_prompt:
                return "1. Orta Asya ve Kafkaslar için 3 yeni distribütör fırsatı belirlendi."
            if "kalite-guvenceci" in system_prompt:
                return "1. SOP-001 ve PR-001 uyumlu; TL-001 yıllık revizyon takvimi kontrol edildi."
            return "Sayın alice, saatlik özet: arşiv güncel, dış ticaret ve kalite çalışmaları uyumludur."

        with mock.patch("distra.medicavet_city.generate_with_provider", side_effect=fake_generate):
            cycle = run_medicavet_hourly_cycle(
                self.kernel,
                owner="alice",
                provider="gemini",
                model="gemini-3.5-flash-lite",
                api_key="test-key-1234",
            )

        self.assertTrue(cycle["ok"])
        self.assertEqual(cycle["provider"], "gemini")
        self.assertEqual(cycle["model"], "gemini-3.5-flash-lite")
        self.assertEqual(len(seen_prompts), 4)
        self.assertEqual(set(cycle["reports"].keys()), {"arsivci", "dis-ticaretci", "kalite-guvenceci", "mudur"})

        # Sealed envelope arrived at palace mailbox
        env_id = cycle["palace_envelope_id"]
        redacted = read_envelope_for_actor(self.kernel, env_id, actor="stranger")
        self.assertTrue(redacted["sealed"])
        self.assertTrue(redacted["locked"])
        self.assertIsNone(redacted["enclosed_doc"])

        # Palace owner alice can read and open the sealed envelope
        opened = open_envelope(self.kernel, env_id, actor="alice")
        self.assertFalse(opened["sealed"])
        self.assertIn("saatlik özet", opened["enclosed_doc"]["body"])

        # Assistant auto-picked up the envelope during the cycle
        self.assertTrue(cycle["assistant_pickup"]["auto_enabled"])
        self.assertEqual(len(cycle["assistant_pickup"]["collected"]), 1)
        self.assertEqual(cycle["assistant_pickup"]["collected"][0]["id"], env_id)

    def test_assistant_mail_watch_stop_start_and_check_commands(self) -> None:
        setup_medicavet_city(self.kernel, owner="alice")
        owner_person = Person(actor="alice", kind="human", enter=lambda _: None)

        # Stop automatic mail tracking via assistant chat command
        reply_stop = agent_chat(
            self.hub,
            self.kernel,
            owner_person,
            {"agent": "Asistan Ajan", "question": "Otomatik posta takibini durdur"},
        )
        self.assertFalse(get_mail_watch_status(self.root)["auto_enabled"])
        self.assertIn("durdurdum", reply_stop["reply"])

        # Run a cycle while auto-watch is OFF -> envelope waits uncollected in palace mailbox
        with mock.patch(
            "distra.medicavet_city.generate_with_provider",
            return_value="Saatlik test raporu.",
        ):
            cycle = run_medicavet_hourly_cycle(
                self.kernel,
                owner="alice",
                provider="gemini",
                api_key="test-key-1234",
            )
        self.assertFalse(cycle["assistant_pickup"]["auto_enabled"])
        self.assertEqual(cycle["assistant_pickup"]["collected"], [])
        mail = list_palace_mail(self.kernel)
        self.assertEqual(len(mail), 1)
        self.assertFalse(mail[0]["collected"])

        # Ask assistant to check mail manually
        reply_check = agent_chat(
            self.hub,
            self.kernel,
            owner_person,
            {"agent": "Asistan Ajan", "question": "Posta var mı? Gidip al gel."},
        )
        self.assertIn("1 yeni mühürlü zarf", reply_check["reply"])
        self.assertTrue(list_palace_mail(self.kernel)[0]["collected"])

        # Re-enable automatic mail watch
        reply_start = agent_chat(
            self.hub,
            self.kernel,
            owner_person,
            {"agent": "Asistan Ajan", "question": "Otomatik posta takibini başlat"},
        )
        self.assertTrue(get_mail_watch_status(self.root)["auto_enabled"])
        self.assertIn("yeniden başlattım", reply_start["reply"])

    def test_gemini_default_model_and_env_key_fallback(self) -> None:
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "AIzaEnvTestKey999"}, clear=False):
            cfg = load_ai_providers(self.root, mask_keys=False)
            self.assertEqual(cfg["gemini"]["model"], "gemini-3.5-flash-lite")
            self.assertEqual(cfg["gemini"]["api_key"], "AIzaEnvTestKey999")

            captured: dict[str, str] = {}

            def fake_urlopen(req, timeout=120.0):
                captured["url"] = req.full_url
                return _FakeHTTPResponse({"candidates": [{"content": {"parts": [{"text": "OK"}]}}]})

            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                out = generate_with_provider(provider="gemini", model="", prompt="Merhaba")
            self.assertEqual(out, "OK")
            self.assertIn("gemini-3.5-flash-lite:generateContent", captured["url"])
            self.assertIn("key=AIzaEnvTestKey999", captured["url"])

    def test_gui_medicavet_status_and_mail_watch_routes(self) -> None:
        import urllib.request

        server = DistraGUIServer(self.kernel, host="127.0.0.1", port=0, gui_token="tok-test")
        server.start_background()
        port = server.port
        try:
            def call(method: str, path: str, body: dict | None = None) -> dict:
                data = json.dumps(body).encode("utf-8") if body is not None else None
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}{path}",
                    data=data,
                    headers={"X-Distra-Token": "tok-test", "Content-Type": "application/json"},
                    method=method,
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    return json.loads(resp.read().decode("utf-8"))

            res_setup = call("POST", "/api/gui/medicavet/setup", {})
            self.assertEqual(res_setup["city"], "istanbul")
            st = call("GET", "/api/gui/medicavet/status")
            self.assertTrue(st["configured"])
            self.assertTrue(st["mail_watch"]["auto_enabled"])

            mw = call("POST", "/api/gui/medicavet/mail-watch", {"enabled": False})
            self.assertFalse(mw["auto_enabled"])
            self.assertFalse(get_medicavet_city_status(self.kernel)["mail_watch"]["auto_enabled"])

            imp = call("POST", "/api/gui/medicavet/import-doc", {
                "name": "ihracat-kazakistan-notlari.txt",
                "content": "Kazakistan distribütör görüşmesi: 3 ürün ruhsat süreci aktif.",
            })
            self.assertEqual(imp["folder"], "dis-ticaret-evraklari")
            self.assertEqual(imp["subfolder"], "pazarlar")
        finally:
            server.stop()

    def test_import_docx_xlsx_and_directory(self) -> None:
        import io
        import zipfile

        from distra.medicavet_city import import_archive_directory

        src_dir = self.root / "incoming_docs"
        src_dir.mkdir()

        # Minimal valid .docx
        docx_buf = io.BytesIO()
        with zipfile.ZipFile(docx_buf, "w") as zf:
            zf.writestr(
                "word/document.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                '<w:body><w:p><w:r><w:t>SOP-042 Gerçek Kalite Talimatı</w:t></w:r></w:p></w:body>'
                '</w:document>',
            )
        (src_dir / "SOP-042-kalite.docx").write_bytes(docx_buf.getvalue())

        # Minimal valid .xlsx
        xlsx_buf = io.BytesIO()
        with zipfile.ZipFile(xlsx_buf, "w") as zf:
            zf.writestr(
                "xl/sharedStrings.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                '<si><t>Ürün</t></si><si><t>Hedef Ülke</t></si><si><t>Enrofloksasin</t></si><si><t>Özbekistan</t></si>'
                '</sst>',
            )
            zf.writestr(
                "xl/worksheets/sheet1.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                '<sheetData>'
                '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
                '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>'
                '</sheetData></worksheet>',
            )
        (src_dir / "ihracat-urun-listesi.xlsx").write_bytes(xlsx_buf.getvalue())

        res = import_archive_directory(self.kernel, src_dir, owner="alice")
        self.assertEqual(res["imported_count"], 2)
        by_name = {item["name"]: item for item in res["imported"]}
        self.assertEqual(by_name["SOP-042-kalite.txt"]["folder"], "kalite-evraklari")
        self.assertEqual(by_name["ihracat-urun-listesi.txt"]["folder"], "dis-ticaret-evraklari")

        qa_text = self.kernel.read_evrak(by_name["SOP-042-kalite.txt"]["id"])
        ex_text = self.kernel.read_evrak(by_name["ihracat-urun-listesi.txt"]["id"])
        self.assertIn("SOP-042 Gerçek Kalite Talimatı", qa_text)
        self.assertIn("Enrofloksasin | Özbekistan", ex_text)


if __name__ == "__main__":
    unittest.main()
