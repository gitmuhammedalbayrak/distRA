"""#46: browser end-to-end tests for the 3D interface (Playwright, headless Chromium).

Two local distRA worlds run in this process: A (İstanbul, the traveller's home) and B (Taşkent,
strict ACL, with an open cafe). Each test drives the real web pages and checks what the 3D scene
shows, not only what the API returns.

Not part of the normal test run: needs `pip install playwright && python -m playwright install
chromium`. Run with `python tests/e2e/test_ui_e2e.py`; without Playwright the tests skip.
"""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.network import DistraNetServer  # noqa: E402
from distra.ontology import NodeType  # noqa: E402
from distra.public_spaces import create_cafe_venue  # noqa: E402
from distra.spatial_layout import get_room_layout, place_catalog_item  # noqa: E402
from distra.travel import add_route  # noqa: E402

try:
    from playwright.sync_api import Page, sync_playwright
except ImportError:  # pragma: no cover - optional dependency
    sync_playwright = None  # type: ignore[assignment]

TIMEOUT = 30.0


def wait_until(check: Callable[[], Any], what: str, timeout: float = TIMEOUT) -> Any:
    end = time.monotonic() + timeout
    last: Any = None
    while time.monotonic() < end:
        try:
            last = check()
        except Exception as exc:  # noqa: BLE001 - page may be navigating
            last = exc
        if last and not isinstance(last, Exception):
            return last
        time.sleep(0.25)
    raise AssertionError(f"timed out waiting for {what}; last value: {last!r}")


def post(base: str, path: str, body: dict[str, Any]) -> dict[str, Any]:
    req = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read() or b"{}")


@unittest.skipIf(sync_playwright is None, "playwright is not installed")
class BrowserEndToEnd(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader",
                                                    "--ignore-gpu-blocklist"])

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.pw.stop()

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(self.tmp.name)
        self.k_b = DistraKernel(root / "b", strict_acl=True)
        self.k_b.bootstrap_world(ulke="ozbekistan", arazi="taskent-b", beylik="taskent", egemen="bob")
        self.cafe = create_cafe_venue(self.k_b, name="chorsu-kafe", access="open", owner="bob")
        self.cafe_desk = self.k_b.create_node(NodeType.MASA, "kafe-masasi", owner="bob",
                                              parent_id=self.cafe["salon"]["id"])
        self.k_b.write_evrak(self.cafe_desk.id, "menu.txt", "cay 10", owner="bob")
        self.k_a = DistraKernel(root / "a", strict_acl=False)
        self.world_a = self.k_a.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")

        self.net_b = DistraNetServer(self.k_b, port=0)
        # One hub for both servers of B, as in the cluster deployment (cluster_bootstrap.py).
        self.gui_b = DistraGUIServer(self.k_b, port=0, realtime_hub=self.net_b.realtime_hub)
        self.gui_a = DistraGUIServer(self.k_a, port=0)
        for srv in (self.net_b, self.gui_b, self.gui_a):
            srv.start_background()
        self.a = f"http://127.0.0.1:{self.gui_a.port}"
        self.b = f"http://127.0.0.1:{self.gui_b.port}"
        self.route = add_route(self.k_a, name="Taskent Otobusu", endpoint=f"http://127.0.0.1:{self.net_b.port}",
                               vehicle="otobus")
        self.errors: list[str] = []
        self.ctx = self.browser.new_context(viewport={"width": 1280, "height": 800})

    def tearDown(self) -> None:
        self.ctx.close()
        for srv in (self.gui_a, self.gui_b, self.net_b):
            srv.stop()
        self.k_a.close()
        self.k_b.close()
        self.tmp.cleanup()

    # -- helpers -----------------------------------------------------------------------------
    def open_page(self, base: str) -> Page:
        page = self.ctx.new_page()
        page.on("pageerror", lambda exc: self.errors.append(f"{base}: {exc}"))
        page.goto(base + "/")
        page.wait_for_selector("#view-cycle-btn")
        return page

    def enter_3d(self, page: Page) -> None:
        page.evaluate("window.__distraScene = undefined")
        page.click("#view-cycle-btn")  # 2B -> 3B
        wait_until(lambda: page.evaluate("!!(window.__distraScene && window.__distraScene.frames > 3)"),
                   "the 3D scene to draw frames")

    def people(self, page: Page) -> list[dict[str, str]]:
        return page.evaluate("window.__distraScene ? window.__distraScene.people() : []")

    def travel(self, page: Page) -> None:
        page.click("#tab-social-btn")
        page.click(".route-embark-btn")
        page.wait_for_selector("#travel-enter-3d-btn", timeout=TIMEOUT * 1000)
        page.click("#travel-enter-3d-btn")
        wait_until(lambda: page.evaluate("!!(window.__distraScene && window.__distraScene.frames > 3)"),
                   "the remote 3D scene")

    def run_terminal(self, page: Page, cmd: str) -> str:
        before = page.inner_text("#desk-term-out")
        page.fill("#desk-term-input", cmd)
        page.click("#desk-term-run")
        return wait_until(lambda: (t := page.inner_text("#desk-term-out")) != before and f"$ {cmd}" in t and t,
                          f"terminal output of {cmd!r}")

    def assert_no_page_errors(self) -> None:
        self.assertEqual(self.errors, [], "uncaught errors in the page")

    # -- scenarios ---------------------------------------------------------------------------
    def test_operations_search_and_refresh(self) -> None:
        page = self.open_page(self.b)
        page.click("#operations-open-btn")
        panel = page.locator("#operations-panel")
        panel.get_by_text("Odalar ve oturumlar", exact=True).wait_for()
        page.fill("#operations-search", "cay 10")
        page.press("#operations-search", "Enter")
        panel.locator(".operations-item").filter(has_text="menu.txt").first.wait_for()
        page.click("#operations-refresh-btn")
        panel.get_by_text("Görevler", exact=True).wait_for()
        page.keyboard.press("Escape")
        self.assertFalse(panel.is_visible())
        self.assert_no_page_errors()

    def test_3d_scene_draws(self) -> None:
        page = self.open_page(self.a)
        self.enter_3d(page)
        self.assertGreater(page.evaluate("window.__distraScene.meshes()"), 50)
        self.assertIn(self.world_a["masa"].id, page.evaluate("window.__distraScene.desks()"))
        canvas = page.locator("#twin3d-canvas canvas")
        self.assertTrue(canvas.is_visible())
        box = canvas.bounding_box()
        self.assertTrue(box and box["width"] > 300 and box["height"] > 200, box)
        self.assert_no_page_errors()

    def test_one_camera_button_cycles_views(self) -> None:
        """#29: three clicks go 2B -> 3B -> top-down -> 2B; the label says where you are and what is next."""
        page = self.open_page(self.a)
        btn = page.locator("#view-cycle-btn")
        self.assertIn("Sonraki: 3B", btn.get_attribute("aria-label") or "")
        self.assertFalse(page.locator("#tab-3d-btn").is_visible())
        self.enter_3d(page)
        self.assertIn("Görünüm: 3B", btn.get_attribute("aria-label") or "")
        frames = page.evaluate("window.__distraScene.frames")
        btn.focus()
        page.keyboard.press("Enter")  # keyboard works too
        wait_until(lambda: page.evaluate("window.__distraTwinView.camMode") == "topdown", "top-down view")
        self.assertIn("Sonraki: 2B", btn.get_attribute("aria-label") or "")
        # same scene, not rebuilt: frames keep counting on the same inspection object
        wait_until(lambda: page.evaluate("window.__distraScene.frames") > frames, "the scene to keep drawing")
        btn.click()
        wait_until(lambda: page.locator("#spaces-view").is_visible(), "the 2B desktop")
        wait_until(lambda: page.locator("#twin3d-canvas canvas").count() == 0, "the 3D canvas to be removed")
        self.assertIsNone(page.evaluate("window.__distraScene"))
        self.assertIn("Görünüm: 2B", btn.get_attribute("aria-label") or "")
        btn.click()
        wait_until(lambda: page.evaluate("!!(window.__distraScene && window.__distraScene.frames > 3)"),
                   "a fresh 3D scene after reentry")
        self.assertEqual(page.locator("#twin3d-canvas canvas").count(), 1)
        self.assert_no_page_errors()

    def test_mouse_pointer_lock_survives_fast_motion(self) -> None:
        page = self.open_page(self.b)
        self.enter_3d(page)
        page.click("#btn-pointer-lock")
        wait_until(lambda: page.evaluate("document.pointerLockElement === document.querySelector('#twin3d-canvas canvas')"),
                   "mouse captured by 3D canvas")
        before = page.evaluate("window.__distraScene.player().yaw")
        page.evaluate("""() => {
            for (let i = 0; i < 3; i++) {
                window.dispatchEvent(new MouseEvent("mousemove", {movementX: 150, movementY: 0}));
            }
        }""")
        self.assertTrue(page.evaluate("!!document.pointerLockElement"))
        self.assertNotEqual(page.evaluate("window.__distraScene.player().yaw"), before)
        page.keyboard.press("Escape")
        self.assert_no_page_errors()

    def test_travel_see_each_other_and_return(self) -> None:
        giris = self.cafe["giris"]["id"]
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)

        seen_by_host = wait_until(lambda: [p for p in self.people(host) if p["actor"] == "alice"],
                                  "the host to see the visitor in 3D")
        self.assertEqual(seen_by_host[0]["kind"], "visitor")
        self.assertEqual(seen_by_host[0]["room"], giris)
        wait_until(lambda: [p for p in self.people(visitor) if p["actor"] == "bob"], "the visitor to see the host in 3D")

        # Back home with the visit banner's button: the visitor disappears from the host's scene.
        self.assertIn("Ziyarette", visitor.inner_text("#twin3d-visit-banner"))
        visitor.click("#twin3d-return-home-btn")
        wait_until(lambda: not [p for p in self.people(host) if p["actor"] == "alice"],
                   "the visitor to vanish from the host's 3D scene")
        self.assert_no_page_errors()

    def test_host_sees_the_visitor_walk_inside_the_room(self) -> None:
        """#47: positions inside a room are shared live and the other side follows smoothly."""
        giris = self.cafe["giris"]["id"]
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)
        wait_until(lambda: [p for p in self.people(host) if p["actor"] == "alice"], "the visitor in the host's scene")
        wait_until(lambda: [p for p in self.people(visitor) if p["actor"] == "bob"], "host in the visitor scene")
        # Each side lays the room out at its own world position; poses travel in room-local metres.
        room = next(r for r in visitor.evaluate("window.__distraScene.rooms()") if r["id"] == giris)
        host_room = next(r for r in host.evaluate("window.__distraScene.rooms()") if r["id"] == giris)
        # both stand in the same room: the host by the door, the visitor walks around
        host.evaluate("([x, y, z]) => window.__distraScene.movePlayer(x, y, z)",
                      [host_room["x"] - 1.2, host_room["y"] + 1.6, host_room["z"]])
        wait_until(lambda: host.evaluate("window.__distraScene.player().room") == giris, "the host inside the room")
        for step, (dx, dz) in enumerate(((1.0, 0.6), (-0.9, -0.4))):
            visitor.evaluate("([x, y, z]) => window.__distraScene.movePlayer(x, y, z)",
                             [room["x"] + dx, room["y"] + 1.6, room["z"] + dz])
            target = (host_room["x"] + dx, host_room["z"] + dz)

            def close_enough(target: tuple[float, float] = target) -> bool:
                a = next((p for p in self.people(host) if p["actor"] == "alice"), None)
                return bool(a and a["live"] and abs(a["x"] - target[0]) < 0.15 and abs(a["z"] - target[1]) < 0.15)

            wait_until(close_enough, f"the host to see the visitor at step {step}", timeout=10)
        stats = visitor.evaluate("window.__distraScene.poseStats()")
        self.assertGreater(stats["sent"], 1)
        host.evaluate("([x, y, z]) => window.__distraScene.movePlayer(x, y, z)",
                      [host_room["x"] + 0.9, host_room["y"] + 1.6, host_room["z"] - 0.7])
        wait_until(lambda: any(p["actor"] == "bob" and p["live"] and
                               abs(p["x"] - room["x"] - 0.9) < 0.35 and
                               abs(p["z"] - room["z"] + 0.7) < 0.35 for p in self.people(visitor)),
                   "visitor to see the host move")
        self.assert_no_page_errors()

    def test_task_board_on_the_wall(self) -> None:
        """#28: hang a board, add a card, drag it to "Yapılıyor", reopen the room and find it there."""
        salon = self.cafe["salon"]["id"]
        bounds = get_room_layout(self.k_b, salon)["bounds"]
        board = place_catalog_item(self.k_b, room_id=salon, model_id="gorev-panosu", x=0.0, y=1.5,
                                   z=bounds["min_z"] + 0.05, actor="bob")
        page = self.open_page(self.b)
        self.enter_3d(page)
        wait_until(lambda: board["id"] in [b["id"] for b in page.evaluate("window.__distraScene.taskBoards()")],
                   "the board in the 3D room")
        self.assertTrue(page.evaluate("(id) => window.__distraScene.openTaskBoard(id)", board["id"]))
        page.wait_for_selector("#gorev-panosu-modal [data-form]")
        page.fill("#gorev-panosu-modal input[name=baslik]", "Kasa sayımı")
        page.fill("#gorev-panosu-modal input[name=sorumlu]", "bob")
        page.click("#gorev-panosu-modal button[type=submit]")
        page.wait_for_selector('#gorev-panosu-modal .gp-col[data-sutun="yapilacak"] .gp-card')
        page.locator('#gorev-panosu-modal .gp-col[data-sutun="yapilacak"] .gp-card').drag_to(
            page.locator('#gorev-panosu-modal .gp-col[data-sutun="yapiliyor"]'))
        page.wait_for_selector('#gorev-panosu-modal .gp-col[data-sutun="yapiliyor"] .gp-card')
        page.click("#gorev-panosu-modal [data-close]")

        # close and open the room again: a fresh page and scene
        page.close()
        page = self.open_page(self.b)
        self.enter_3d(page)
        wait_until(lambda: board["id"] in [b["id"] for b in page.evaluate("window.__distraScene.taskBoards()")],
                   "the board after reopening")
        page.evaluate("(id) => window.__distraScene.openTaskBoard(id)", board["id"])
        moved = page.wait_for_selector('#gorev-panosu-modal .gp-col[data-sutun="yapiliyor"] .gp-card')
        self.assertIn("Kasa sayımı", moved.inner_text())
        self.assertIn("bob", moved.inner_text())
        self.assert_no_page_errors()

    def test_remote_desk_terminal_is_restricted(self) -> None:
        visitor = self.open_page(self.a)
        self.travel(visitor)
        self.assertTrue(visitor.evaluate("id => window.__distraScene.openDesk(id)", self.cafe_desk.id))
        wait_until(lambda: "Kısıtlı" in visitor.inner_text("#desk-term-badge"), "the restricted terminal badge")
        self.assertIn("menu.txt", self.run_terminal(visitor, "ls"))
        self.assertIn("cay 10", self.run_terminal(visitor, "read menu.txt"))
        out = self.run_terminal(visitor, "uname -a")
        self.assertIn("YETKİ SINIRI", out)
        self.assertIn("Kısıtlı", visitor.inner_text("#desk-term-badge"))
        self.assert_no_page_errors()

    def test_document_opens_and_is_edited_at_a_desk(self) -> None:
        page = self.open_page(self.a)
        self.enter_3d(page)
        desk = self.world_a["masa"].id
        self.assertTrue(page.evaluate("id => window.__distraScene.openDesk(id)", desk))
        page.fill("#desk-modal-evrak-name", "not.txt")
        page.fill("#desk-modal-evrak-body", "ilk satır")
        page.click("#desk-modal-save-btn")
        button = page.locator("#desk-modal-docs button", has_text="not")
        button.wait_for(timeout=TIMEOUT * 1000)
        page.fill("#desk-modal-evrak-body", "")
        button.click()
        wait_until(lambda: page.input_value("#desk-modal-evrak-body") == "ilk satır", "the document to open")
        page.fill("#desk-modal-evrak-body", "ilk satır\nikinci satır")
        page.click("#desk-modal-save-btn")
        evrak = self.k_a.resolve_path(self.k_a.format_path(desk) + "/not.txt")
        wait_until(lambda: self.k_a.read_evrak(evrak.id) == "ilk satır\nikinci satır", "the edit to be saved")
        self.assert_no_page_errors()


if __name__ == "__main__":
    unittest.main()
