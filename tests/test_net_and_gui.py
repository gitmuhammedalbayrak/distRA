"""Tests for distRA inter-land network federation and spatial GUI server."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel
from distra.network import DistraNetClient, DistraNetServer
from distra.ontology import NodeType


class TestDistraNetworkAndGUI(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(self.tmp.name)

        self.tr_kernel = DistraKernel(root / "tr")
        self.tr_world = self.tr_kernel.bootstrap_world(
            ulke="turkiye", arazi="disk-tr", beylik="anadolu", egemen="hakan"
        )

        self.us_kernel = DistraKernel(root / "us")
        self.us_world = self.us_kernel.bootstrap_world(
            ulke="amerika", arazi="disk-us", beylik="newyork", egemen="alex"
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_inter_land_network_identity_ls_and_send_evrak(self) -> None:
        srv = DistraNetServer(self.us_kernel, host="127.0.0.1", port=0)
        srv.start_background()
        try:
            client = DistraNetClient(f"http://127.0.0.1:{srv.port}")
            ident = client.identity()
            self.assertEqual(ident["countries"][0]["name"], "amerika")
            self.assertEqual(ident["lands"][0]["name"], "disk-us")

            # Write an Evrak in Turkey and send it to America's main desk
            tr_masa = self.tr_world["masa"]
            self.tr_kernel.write_evrak(
                tr_masa.id, "anlasma.txt", "Türkiye'den Amerika'ya selam.", owner="hakan"
            )
            res = client.send_evrak(
                self.tr_kernel,
                "/turkiye/disk-tr/anadolu/saray/kat-1/ana-oda/main/anlasma.txt",
                "/amerika/disk-us/newyork/saray/kat-1/ana-oda/main",
                actor="hakan",
            )
            self.assertEqual(res["received"]["name"], "anlasma.txt")

            # Verify it landed on America's main desk
            us_evrak = self.us_kernel.resolve_path(
                "/amerika/disk-us/newyork/saray/kat-1/ana-oda/main/anlasma.txt"
            )
            self.assertEqual(
                self.us_kernel.read_evrak(us_evrak.id), "Türkiye'den Amerika'ya selam."
            )
        finally:
            srv.stop()

    def test_gui_state_right_click_contract_and_create(self) -> None:
        gui = DistraGUIServer(self.tr_kernel, host="127.0.0.1", port=0)
        gui.start_background()
        try:
            base = f"http://127.0.0.1:{gui.port}"
            with urllib.request.urlopen(f"{base}/") as resp:
                html = resp.read().decode("utf-8")
                self.assertIn("distRA Spatial Desktop", html)
                self.assertIn("TPS (3. Şahıs)", html)
                self.assertIn("FPS (1. Şahıs)", html)
                self.assertIn("renderer.xr.enabled = true", html)

            # Default GUI state (no node_id) must land directly on sovereign's main desk
            # with distRA-Nedir.txt and Sistem-Ayrintilari binder
            with urllib.request.urlopen(f"{base}/api/gui/state") as resp:
                default_state = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(default_state["current"]["node_type"], "masa")
                self.assertEqual(default_state["current"]["name"], "main")
                child_names = {c["name"] for c in default_state["children"]}
                self.assertIn("distRA-Nedir.txt", child_names)
                self.assertIn("Sistem-Ayrintilari", child_names)

            # Query saray state -> allowed must be ["kat"]
            saray_id = self.tr_world["saray"].id
            with urllib.request.urlopen(f"{base}/api/gui/state?node_id={saray_id}") as resp:
                data = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(data["allowed"], ["kat"])

            # Create a dosya on main desk via GUI API
            masa_id = self.tr_world["masa"].id
            req = urllib.request.Request(
                f"{base}/api/gui/create",
                data=json.dumps(
                    {
                        "parent_id": masa_id,
                        "node_type": "dosya",
                        "name": "gui-dosyasi",
                        "actor": "hakan",
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req) as resp:
                created = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(created["node_type"], "dosya")

            # Attempt to nest dosya inside dosya -> must fail with HTTP 400
            bad_req = urllib.request.Request(
                f"{base}/api/gui/create",
                data=json.dumps(
                    {
                        "parent_id": created["id"],
                        "node_type": "dosya",
                        "name": "yasak-ic-dosya",
                        "actor": "hakan",
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(bad_req)
            self.assertEqual(ctx.exception.code, 400)

            # Rename gui-dosyasi -> guncel-dosya
            ren_req = urllib.request.Request(
                f"{base}/api/gui/rename",
                data=json.dumps(
                    {
                        "node_id": created["id"],
                        "new_name": "guncel-dosya",
                        "actor": "hakan",
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(ren_req) as resp:
                renamed = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(renamed["name"], "guncel-dosya")

            # Run AI agent workflow via GUI endpoint
            agent_req = urllib.request.Request(
                f"{base}/api/gui/run-agent",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(agent_req) as resp:
                agent_res = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(agent_res["agent"], "ajan-mimar")

            # Verify agent created archive document and desk summary
            evrak_archive = self.tr_kernel.resolve_path(
                "/turkiye/disk-tr/anadolu/ajan-ofisi/kat-1/arsiv-odasi/mavi-dolap/proje-klasoru/mimari-rapor/kat-plani.md"
            )
            self.assertIn("Kat ve Oda Planı", self.tr_kernel.read_evrak(evrak_archive.id))

            # Saray desk terminal -> mode == "full", Linux command works
            saray_term_req = urllib.request.Request(
                f"{base}/api/gui/terminal",
                data=json.dumps({"node_id": masa_id, "cmd": "uname -s", "actor": "hakan"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(saray_term_req) as resp:
                saray_term = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(saray_term["mode"], "full")
                self.assertFalse(saray_term["blocked"])
                if sys.platform.startswith("linux"):
                    # The Saray shell is a real Linux shell; on Windows/macOS dev machines only the mode is checked.
                    self.assertIn("Linux", saray_term["output"])

            # Non-Saray desk terminal (ajan-ofisi masa) -> mode == "restricted"
            arsiv_odasi = self.tr_kernel.resolve_path(
                "/turkiye/disk-tr/anadolu/ajan-ofisi/kat-1/arsiv-odasi"
            )
            ofis_masa = self.tr_kernel.create_node(
                NodeType.MASA, "ofis-masasi", owner="hakan", parent_id=arsiv_odasi.id
            )
            blocked_req = urllib.request.Request(
                f"{base}/api/gui/terminal",
                data=json.dumps({"node_id": ofis_masa.id, "cmd": "uname -a", "actor": "ajan-mimar"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(blocked_req) as resp:
                blocked_res = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(blocked_res["mode"], "restricted")
                self.assertTrue(blocked_res["blocked"])
                self.assertIn("YETKİ SINIRI", blocked_res["output"])

            calc_req = urllib.request.Request(
                f"{base}/api/gui/terminal",
                data=json.dumps({"node_id": ofis_masa.id, "cmd": "calc 6*7", "actor": "ajan-mimar"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(calc_req) as resp:
                calc_res = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(calc_res["mode"], "restricted")
                self.assertEqual(calc_res["output"], "42")

            # Delete renamed file via GUI API
            del_req = urllib.request.Request(
                f"{base}/api/gui/delete",
                data=json.dumps({"node_id": created["id"], "actor": "hakan"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(del_req) as resp:
                deleted = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(deleted["deleted"], 1)

            # Static modular web assets (#15)
            for asset_path, expected_snippet in [
                ("/web/app.css", ".desk-surface"),
                ("/web/js/desktop.js", "function switchTab"),
                ("/web/js/world3d.js", "async function render3DTwin"),
                ("/web/js/staff.js", "async function loadStaffView"),
            ]:
                with urllib.request.urlopen(f"{base}{asset_path}") as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn(expected_snippet, resp.read().decode("utf-8"))

            # Path-traversal protection on /web/*
            with self.assertRaises(urllib.error.HTTPError) as ctx_trav:
                urllib.request.urlopen(f"{base}/web/../kernel.py")
            self.assertEqual(ctx_trav.exception.code, 404)
        finally:
            gui.stop()

    def test_kernel_update_metadata_and_list_nodes_by_type(self) -> None:
        masa = self.tr_world["masa"]
        updated = self.tr_kernel.update_node_metadata(
            masa.id, {"paper_theme": "oak", "x": 1.5}, actor="hakan"
        )
        self.assertEqual(updated.metadata["paper_theme"], "oak")
        self.assertEqual(updated.metadata["role"], "main")

        saray_id = self.tr_world["saray"].id
        desks = self.tr_kernel.list_nodes_by_type(NodeType.MASA, ancestor_id=saray_id)
        self.assertEqual(len(desks), 1)
        self.assertEqual(desks[0].id, masa.id)


if __name__ == "__main__":
    unittest.main()
