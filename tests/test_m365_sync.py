"""Unit tests for pure-stdlib Microsoft 365 (SharePoint + Outlook) sync."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from distra.kernel import DistraKernel
from distra.m365_sync import (
    M365Config,
    load_m365_config,
    sync_m365_to_medicavet_archive,
)


class _FakeResponse:
    def __init__(self, body: bytes) -> None:
        self._body = body

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class M365SyncTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.kernel = DistraKernel(self.root)
        self.kernel.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")

    def tearDown(self) -> None:
        self.kernel.close()
        self._tmp.cleanup()

    def test_unconfigured_skips_cleanly_without_secrets(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            cfg = load_m365_config()
            self.assertFalse(cfg.configured)
            pub = cfg.public_status()
            self.assertFalse(pub["configured"])
            self.assertNotIn("client_secret", pub)
            res = sync_m365_to_medicavet_archive(self.kernel, owner="alice", config=cfg)
            self.assertFalse(res["ok"])
            self.assertFalse(res["configured"])

    def test_sync_sharepoint_and_outlook_into_archive(self) -> None:
        cfg = M365Config(
            tenant_id="tenant-123",
            client_id="client-456",
            client_secret="secret-789",
            sharepoint_site="medicavet.sharepoint.com:/sites/kalite",
            mail_user="muhammeda@medicavet.com",
            mail_top=5,
        )

        def fake_urlopen(req, timeout=30.0):
            url = req.full_url
            if "oauth2/v2.0/token" in url:
                return _FakeResponse(json.dumps({"access_token": "tok-abc"}).encode("utf-8"))
            if url.endswith("/sites/medicavet.sharepoint.com:/sites/kalite"):
                return _FakeResponse(json.dumps({"id": "site-1"}).encode("utf-8"))
            if url.endswith("/sites/site-1/drive"):
                return _FakeResponse(json.dumps({"id": "drive-1"}).encode("utf-8"))
            if "/drives/drive-1/root/children" in url:
                return _FakeResponse(json.dumps({
                    "value": [
                        {"id": "item-1", "name": "SOP-101-guncel.txt", "file": {"mimeType": "text/plain"}},
                        {"id": "folder-1", "name": "Alt", "folder": {}},
                        {"id": "item-2", "name": "logo.png", "file": {"mimeType": "image/png"}},
                    ]
                }).encode("utf-8"))
            if url.endswith("/drives/drive-1/items/item-1/content"):
                return _FakeResponse(b"SOP-101: SharePoint uzerinden alinan gercek talimat.")
            if "/users/muhammeda%40medicavet.com/messages" in url:
                return _FakeResponse(json.dumps({
                    "value": [{
                        "id": "msg-001",
                        "subject": "Ihracat Teklifi",
                        "receivedDateTime": "2026-12-28T09:00:00Z",
                        "from": {"emailAddress": {"address": "partner@example.com"}},
                        "body": {"contentType": "html", "content": "<p>Ozbekistan siparisi hazir.</p>"},
                    }]
                }).encode("utf-8"))
            raise AssertionError(f"Unexpected URL: {url}")

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            res = sync_m365_to_medicavet_archive(self.kernel, owner="alice", config=cfg)

        self.assertTrue(res["ok"])
        self.assertEqual(res["imported_count"], 2)
        sp_doc = res["sharepoint"]["imported"][0]
        self.assertEqual(sp_doc["folder"], "kalite-evraklari")
        self.assertIn("SOP-101", self.kernel.read_evrak(sp_doc["id"]))

        mail_doc = res["outlook"]["imported"][0]
        self.assertEqual(mail_doc["folder"], "eposta-kayitlari")
        mail_text = self.kernel.read_evrak(mail_doc["id"])
        self.assertIn("Ihracat Teklifi", mail_text)
        self.assertIn("Ozbekistan siparisi hazir.", mail_text)


if __name__ == "__main__":
    unittest.main()
