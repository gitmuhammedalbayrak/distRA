"""v0.9.0 quality fixes found by the new lint/type checks (#45)."""

from __future__ import annotations

import json
import re
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from distra import gui_routes
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel
from distra.network import NetworkAuthError

ROOT = Path(__file__).resolve().parents[1]


class TypeCheckRegressionTests(unittest.TestCase):
    def test_network_auth_error_has_status_code(self) -> None:
        # travel.embark_travel reports exc.status_code for denied visits; it used to raise AttributeError.
        self.assertEqual(NetworkAuthError("x").status_code, 401)


class GuiRouteSplitTests(unittest.TestCase):
    """#43: gui.py split into route modules; behaviour unchanged."""

    def test_modules_stay_small(self) -> None:
        files = [ROOT / "distra" / "gui.py", ROOT / "distra" / "gui_common.py", *(ROOT / "distra" / "gui_routes").glob("*.py")]
        for path in files:
            lines = len(path.read_text(encoding="utf-8").splitlines())
            self.assertLessEqual(lines, 400, f"{path.name}: {lines} satır")

    def test_route_table_covers_known_endpoints(self) -> None:
        for path in ("/api/gui/state", "/api/gui/paper", "/api/gui/presence", "/api/gui/library/books",
                     "/api/gui/realtime/events", "/api/gui/catalog", "/api/gui/models"):
            self.assertIsNotNone(gui_routes.find_get(path), path)
        self.assertIsNotNone(gui_routes.find_get("/api/gui/state?node_id=x".split("?")[0]))
        for path in ("/api/gui/create", "/api/gui/terminal", "/api/gui/paper/create", "/api/gui/paper/row",
                     "/api/gui/layout/building/resize", "/api/gui/travel/embark", "/api/gui/voice/signal",
                     "/api/gui/venues/library/publish", "/api/gui/staff/run"):
            self.assertIsNotNone(gui_routes.find_post(path), path)
        self.assertEqual(len(gui_routes.POST_ROUTES),
                         56 + len(gui_routes.evrak.POST_ROUTES) + len(gui_routes.resmi.POST_ROUTES)
                         + len(gui_routes.muhasebe.POST_ROUTES) + 1 + len(gui_routes.gorev.POST_ROUTES) + 5)  # + v0.10, v0.11, v1.1, v1.2, medicavet
        self.assertIsNone(gui_routes.find_post("/api/gui/yok"))

    def test_unknown_routes_are_404_and_errors_keep_their_codes(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp))
            kernel.bootstrap_world(egemen="alice")
            gui = DistraGUIServer(kernel, port=0, gui_token="")
            gui.start_background()
            base = f"http://127.0.0.1:{gui.port}"
            try:
                for method, path, body in (("GET", "/api/gui/yok", None), ("POST", "/api/gui/yok", b"{}")):
                    req = urllib.request.Request(base + path, data=body, method=method)
                    with self.assertRaises(urllib.error.HTTPError) as cm:
                        urllib.request.urlopen(req, timeout=10)
                    self.assertEqual(cm.exception.code, 404)
                req = urllib.request.Request(base + "/api/gui/rename", data=json.dumps({"node_id": "yok", "new_name": "x"}).encode(),
                                             method="POST", headers={"Content-Type": "application/json"})
                with self.assertRaises(urllib.error.HTTPError) as cm:
                    urllib.request.urlopen(req, timeout=10)
                self.assertEqual(cm.exception.code, 400)
                with urllib.request.urlopen(base + "/api/gui/state", timeout=10) as resp:
                    self.assertEqual(resp.status, 200)
            finally:
                gui.stop()
                kernel.close()


class World3DModuleTests(unittest.TestCase):
    """#44: world3d.js is a native ES module entry; it loads three.js and web/js/world3d/main.js on demand."""

    MODULES = ("main", "render", "player", "people3d", "worldsync", "chat3d")

    def test_index_loads_world3d_as_module_and_every_import_exists(self) -> None:
        html = (ROOT / "distra" / "web" / "index.html").read_text(encoding="utf-8")
        self.assertIn('<script type="module" src="/web/js/world3d.js"></script>', html)
        entry = (ROOT / "distra" / "web" / "js" / "world3d.js").read_text(encoding="utf-8")
        self.assertIn("window.render3DTwin =", entry)
        self.assertIn('import("./world3d/main.js")', entry)
        folder = ROOT / "distra" / "web" / "js" / "world3d"
        for name in self.MODULES:
            self.assertTrue((folder / f"{name}.js").is_file(), name)
        for path in folder.rglob("*.js"):
            for target in re.findall(r'from "(\.[^"]+)"', path.read_text(encoding="utf-8")):
                self.assertTrue((path.parent / target).is_file(), f"{path.name} imports {target}")

    def test_node_check_passes_on_every_module(self) -> None:
        import shutil
        import subprocess

        node = shutil.which("node")
        if node is None:
            self.skipTest("node yok")
        files = [ROOT / "distra" / "web" / "js" / "world3d.js",
                 *sorted((ROOT / "distra" / "web" / "js" / "world3d").rglob("*.js"))]
        for path in files:
            proc = subprocess.run([node, "--check", str(path)], capture_output=True, timeout=60)
            self.assertEqual(proc.returncode, 0, f"{path.name}: {proc.stderr!r}")

    def test_gui_serves_nested_modules_as_javascript(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp))
            gui = DistraGUIServer(kernel, port=0, gui_token="")
            gui.start_background()
            try:
                for name in self.MODULES:
                    url = f"http://127.0.0.1:{gui.port}/web/js/world3d/{name}.js"
                    with urllib.request.urlopen(url, timeout=10) as resp:
                        self.assertIn("javascript", resp.headers["Content-Type"])
                        self.assertIn("export ", resp.read().decode("utf-8"))
            finally:
                gui.stop()
                kernel.close()


class ModernTerminologyTests(unittest.TestCase):
    """#30: modern aliases on every input surface, stored values unchanged."""

    def test_aliases_parse_to_canonical_types_and_roles(self) -> None:
        from distra.ontology import NodeType, OntologyError, Role, parse_node_type, parse_role

        self.assertEqual(parse_node_type("sehir"), NodeType.BEYLIK)
        self.assertEqual(parse_node_type("BOLGE"), NodeType.ARAZI)
        self.assertEqual(parse_node_type("yonetim_merkezi"), NodeType.SARAY)
        self.assertEqual(parse_node_type("belge"), NodeType.EVRAK)
        self.assertEqual(parse_node_type("oda"), NodeType.ODA)
        self.assertEqual(parse_role("admin"), Role.EGEMEN)
        self.assertEqual(parse_role("misafir"), Role.ZIYARETCI)
        with self.assertRaises(OntologyError):
            parse_node_type("kale")

    def test_modern_bootstrap_paths_and_governance_transfer(self) -> None:
        from distra.ontology import NodeType

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp), strict_acl=True)
            try:
                world = kernel.bootstrap_world(ulke="turkiye", bolge="marmara", sehir="istanbul",
                                               yonetim_merkezi="valilik", admin="ayse")
                self.assertEqual(world["beylik"].node_type, NodeType.BEYLIK)  # stored value unchanged
                self.assertEqual(world["beylik"].owner, "ayse")
                node = kernel.resolve_path("/ulke:turkiye/bolge:marmara/sehir:istanbul/yonetim_merkezi:valilik")
                self.assertEqual(node.id, world["saray"].id)
                moved = kernel.transfer_governance(world["beylik"].id, "mehmet", by_actor="ayse")
                self.assertEqual(moved.owner, "mehmet")
            finally:
                kernel.close()

    def test_cli_accepts_aliases(self) -> None:
        import subprocess
        import sys

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            def run(*a):
                return subprocess.run([sys.executable, "-m", "distra", "--root", tmp, "--actor", "ayse", "--json", *a],
                                                        cwd=ROOT, capture_output=True, timeout=60)
            self.assertEqual(run("init").returncode, 0)
            proc = run("create", "bina", "kutuphane", "--in", "/turkiye/disk0/sehir:ana-beylik")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            proc = run("grant", "/turkiye/disk0/ana-beylik/kutuphane", "mehmet", "yonetici")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("sahip", proc.stdout.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
