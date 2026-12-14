"""v0.9.0 quality fixes found by the new lint/type checks (#45)."""

from __future__ import annotations

import json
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
        self.assertEqual(len(gui_routes.POST_ROUTES), 48)  # every POST route of the pre-split gui.py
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


if __name__ == "__main__":
    unittest.main()
