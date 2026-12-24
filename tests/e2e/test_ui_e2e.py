"""#46: browser end-to-end tests for the 3D interface (Playwright, headless Chromium).

Two local distRA worlds run in this process: A (İstanbul, the traveller's home) and B (Taşkent,
strict ACL, with an open cafe). Each test drives the real web pages and checks what the 3D scene
shows, not only what the API returns.

Not part of the normal test run: needs `pip install playwright && python -m playwright install
chromium`. Run with `python tests/e2e/test_ui_e2e.py`; without Playwright the tests skip.
"""

from __future__ import annotations

import json
import re
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.network import DistraNetServer  # noqa: E402
from distra.ontology import NodeType  # noqa: E402
from distra.paper import create_table_notebook  # noqa: E402
from distra.public_spaces import create_cafe_venue, create_library_venue, publish_book  # noqa: E402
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

        # Each server of B has its own hub, as with `distra gui` and `distra serve` in two processes: they find each
        # other through the world directory. (One hub for both, as in the cluster deployment, is the easier case.)
        self.net_b = DistraNetServer(self.k_b, port=0)
        self.gui_b = DistraGUIServer(self.k_b, port=0)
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
    def open_page(self, base: str, query: str = "?mode=2d") -> Page:
        page = self.ctx.new_page()
        page.on("pageerror", lambda exc: self.errors.append(f"{base}: {exc}"))
        page.on("console", lambda said: self.errors.append(f"{base}: {said.text}") if "Content Security Policy" in said.text else None)
        page.goto(f"{base}/{query}")
        page.wait_for_selector("#view-cycle-btn")
        return page

    def wait_for_scene(self, page: Page, what: str = "the 3D scene to draw frames") -> None:
        wait_until(lambda: page.evaluate("!!(window.__distraScene && window.__distraScene.frames > 3)"), what)
        page.wait_for_selector(".w3-loading", state="detached", timeout=3 * TIMEOUT * 1000)

    def enter_3d(self, page: Page) -> None:
        page.evaluate("window.__distraScene = undefined")
        page.click("#view-cycle-btn")  # 2B -> 3B
        self.wait_for_scene(page)

    def people(self, page: Page) -> list[dict[str, str]]:
        return page.evaluate("window.__distraScene ? window.__distraScene.people() : []")

    def travel(self, page: Page) -> None:
        page.click("#tab-social-btn")
        page.click(".route-embark-btn")
        page.wait_for_selector("#travel-enter-3d-btn", timeout=TIMEOUT * 1000)
        page.click("#travel-enter-3d-btn")
        self.wait_for_scene(page, "the remote 3D scene")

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
        canvas = page.locator("#twin3d-canvas canvas[data-engine]")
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
        wait_until(lambda: page.locator("#twin3d-canvas canvas[data-engine]").count() == 0, "the 3D canvas to be removed")
        self.assertIsNone(page.evaluate("window.__distraScene"))
        self.assertIn("Görünüm: 2B", btn.get_attribute("aria-label") or "")
        btn.click()
        self.wait_for_scene(page, "a fresh 3D scene after reentry")
        self.assertEqual(page.locator("#twin3d-canvas canvas[data-engine]").count(), 1)
        self.assert_no_page_errors()

    def test_page_opens_in_3d_until_2d_is_chosen(self) -> None:
        page = self.open_page(self.a, "")
        self.wait_for_scene(page)
        page.click("#view-cycle-btn")
        page.click("#view-cycle-btn")
        wait_until(lambda: page.locator("#spaces-view").is_visible(), "the 2B desktop")
        page.goto(self.a + "/")
        page.wait_for_selector("#desk-surface")
        time.sleep(0.5)
        self.assertTrue(page.locator("#spaces-view").is_visible(), "the view used last")
        self.assertEqual(page.locator("#twin3d-canvas canvas[data-engine]").count(), 0)
        page.goto(self.a + "/?mode=3d")
        self.wait_for_scene(page)
        self.assert_no_page_errors()

    def test_mouse_pointer_lock_survives_fast_motion(self) -> None:
        page = self.open_page(self.b)
        self.enter_3d(page)
        page.click("#btn-pointer-lock")
        wait_until(lambda: page.evaluate("document.pointerLockElement === document.querySelector('#twin3d-canvas canvas[data-engine]')"),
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

    def test_host_sees_the_visitor_walk_to_the_table_and_sit(self) -> None:
        """The visitor walks from the entrance into another room and sits down there; the host must not see them at the door."""
        salon = self.cafe["salon"]["id"]
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)
        wait_until(lambda: [p for p in self.people(host) if p["actor"] == "alice"], "the visitor in the host's scene")
        seat = visitor.evaluate("""(room) => {
            const { world } = window.__distraScene;
            const seat = [...world.items.seats.values()].find(s => s.roomId === room);
            world.player.sit(seat.id);
            return { id: seat.id, x: seat.x, z: seat.z };
        }""", salon)

        def seated() -> bool:
            p = next((p for p in self.people(host) if p["actor"] == "alice"), None)
            if not (p and p["room"] == salon and p["seat"] == seat["id"]
                    and abs(p["x"] - seat["x"]) < 0.15 and abs(p["z"] - seat["z"]) < 0.15):
                raise LookupError(f"the host sees {p}, the visitor is at {visitor.evaluate('window.__distraScene.player()')}")
            return True

        wait_until(seated, "the host to see the visitor sitting at the table", timeout=20)
        taken = host.evaluate("(id) => window.__distraScene.world.player.sit(id)", seat["id"])
        self.assertFalse(taken, "two people on one chair")
        visitor.keyboard.press("Space")  # stands up
        wait_until(lambda: any(p["actor"] == "alice" and p["seat"] is None for p in self.people(host)),
                   "the host to see the visitor stand up", timeout=10)
        self.assert_no_page_errors()

    def test_people_talk_to_each_other_in_3d(self) -> None:
        """What one says is a line in the other's chat and a bubble above their head; whispers reach one person."""
        giris = self.cafe["giris"]["id"]
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)
        wait_until(lambda: [p for p in self.people(host) if p["actor"] == "alice"], "the visitor in the host's scene")
        room = next(r for r in host.evaluate("window.__distraScene.rooms()") if r["id"] == giris)
        host.evaluate("([x, y, z]) => window.__distraScene.movePlayer(x, y, z)", [room["x"] - 1.2, room["y"] + 1.6, room["z"]])
        wait_until(lambda: host.evaluate("window.__distraScene.player().room") == giris, "the host inside the room")

        def say(page: Page, text: str) -> None:
            page.locator("#twin3d-chat-input").fill(text)
            page.locator("#twin3d-chat-input").press("Enter")

        def lines(page: Page) -> list[str]:
            return page.locator("#twin3d-chat .w3-chat-text").all_inner_texts()

        # A bubble stays for a few seconds only, so the page itself notes what it has shown.
        host.evaluate("""() => {
            const seen = window.__seenBubbles = new Set();
            const look = () => {
                document.querySelectorAll(".w3-label:not(.w3-off) .w3-bubble").forEach(b => seen.add(b.textContent));
                requestAnimationFrame(look);
            };
            look();
        }""")
        visitor.keyboard.press("Enter")  # opens the chat line
        say(visitor, "Merhaba, <b>kolay</b> gelsin")
        wait_until(lambda: "Merhaba, <b>kolay</b> gelsin" in lines(host), "the host to read the visitor", timeout=10)
        wait_until(lambda: host.evaluate("[...window.__seenBubbles]") == ["Merhaba, <b>kolay</b> gelsin"],
                   "a speech bubble above the visitor", timeout=10)
        self.assertEqual(lines(visitor).count("Merhaba, <b>kolay</b> gelsin"), 1, "own words appear once")
        self.assertEqual(visitor.locator("#twin3d-chat .w3-sending, #twin3d-chat .w3-failed").count(), 0)

        host.keyboard.press("Enter")
        say(host, "/f alice çay ister misin?")
        wait_until(lambda: "çay ister misin?" in lines(visitor), "the whisper to arrive", timeout=10)
        self.assert_no_page_errors()

    def test_same_owner_name_in_both_cities(self) -> None:
        """Both computers have the default owner "egemen": they still are two people and see each other."""
        root = Path(self.tmp.name)
        twin = DistraKernel(root / "c", strict_acl=False)
        self.addCleanup(twin.close)
        twin.bootstrap_world(ulke="turkiye", arazi="ege", beylik="izmir", egemen="bob")
        add_route(twin, name="Taskent Otobusu", endpoint=f"http://127.0.0.1:{self.net_b.port}", vehicle="otobus")
        gui = DistraGUIServer(twin, port=0)
        gui.start_background()
        self.addCleanup(gui.stop)
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(f"http://127.0.0.1:{gui.port}")
        self.travel(visitor)
        guest = wait_until(lambda: [p for p in self.people(host) if p["kind"] == "visitor"], "the host to see the guest")[0]
        self.assertNotEqual(guest["actor"], "bob")
        wait_until(lambda: [p for p in self.people(visitor) if p["actor"] == "bob"], "the guest to see the host")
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

        # What the host does not allow is not offered: this visitor may only read here.
        self.assertFalse(visitor.is_visible("#desk-modal-docs .w3-new"))
        visitor.click("#desk-modal-docs button[title='menu.txt']")
        wait_until(lambda: visitor.input_value("#desk-modal-evrak-body") == "cay 10", "the menu to open")
        self.assertFalse(visitor.is_editable("#desk-modal-evrak-body"))
        self.assertFalse(visitor.is_visible("#desk-modal-save-btn"))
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

    def test_from_one_desk_to_the_next_and_a_table_stored_with_the_keyboard(self) -> None:
        room = self.world_a["oda"].id
        first = self.world_a["masa"].id
        second = self.k_a.create_node(NodeType.MASA, "yan-masa", owner="alice", parent_id=room).id
        plan, _ = create_table_notebook(self.k_a, second, "plan.paper", owner="alice", title="Plan",
                                        columns=[{"key": "is", "label": "İş", "type": "text"}, {"key": "adet", "label": "Adet", "type": "number"}])
        page = self.open_page(self.a)
        self.enter_3d(page)
        page.evaluate("id => window.__distraScene.world.player.goToRoom(id)", room)
        for desk in (first, second):
            self.assertTrue(page.evaluate("id => window.__distraScene.openDesk(id)", desk))
            wait_until(lambda at=desk: page.evaluate("id => window.__distraScene.world.player.seat?.deskId === id", at), "to sit at the desk", 2 * TIMEOUT)
        page.click("#desk-modal-docs button[title='plan.paper']")          # the window is still there
        page.fill("#twin3d-desk-modal .paper-add-row [aria-label^='İş']", "Montaj")
        page.fill("#twin3d-desk-modal .paper-add-row [aria-label^='Adet']", "12")
        page.keyboard.press("Control+s")
        cell = page.locator("#twin3d-desk-modal tbody [aria-label='Adet, satır 1']")
        cell.wait_for(timeout=TIMEOUT * 1000)
        cell.fill("15")
        page.keyboard.press("Control+s")
        rows = lambda: json.loads(self.k_a.read_evrak(plan.id))["pages"][0]["rows"]  # noqa: E731
        wait_until(lambda: [r["cells"]["adet"] for r in rows()] in (["15"], [15], [15.0]), "the new row and its change to be stored")
        self.assert_no_page_errors()

    def test_letter_is_written_at_the_desk_and_found_by_its_text(self) -> None:
        """The form for a new letter opens above the 3D view; the search leads back to the desk and opens the letter."""
        page = self.open_page(self.a)
        self.enter_3d(page)
        desk = self.world_a["masa"].id
        self.assertTrue(page.evaluate("id => window.__distraScene.openDesk(id)", desk))
        page.click("#desk-modal-docs .w3-new")
        page.locator(".w3-kind", has_text=re.compile("^Mektup")).click()
        page.fill("#evrak-ask-modal #ask-title", "Davet")
        page.click("#evrak-ask-modal [data-ok]")
        page.fill("#twin3d-desk-modal #lt-body", "Çarşamba günü bahçede görüşelim.")
        page.click("#desk-modal-save-btn")
        letter = wait_until(lambda: next((n for n in self.k_a.list_children(desk) if n.name == "davet.paper"), None), "the letter on the desk")
        wait_until(lambda: "bahçede" in self.k_a.read_evrak(letter.id), "the letter to be stored")
        wait_until(lambda: page.locator("#desk-modal-docs button", has_text="Davet").count() == 1, "the letter in the list of the desk")

        page.click("#twin3d-desk-modal .w3-x")
        page.keyboard.press("f")
        page.keyboard.type("bahcede")
        page.locator(".w3-hit[aria-selected=true]", has_text="Davet").wait_for(timeout=TIMEOUT * 1000)
        page.keyboard.press("Enter")
        wait_until(lambda: "bahçede" in page.input_value("#twin3d-desk-modal #lt-body"), "the letter to open again", 2 * TIMEOUT)
        post(self.a, "/api/gui/paper/update", {"evrak_id": letter.id, "actor": "ayla", "fields": {"body": "Perşembe daha iyi."}})
        wait_until(lambda: "Perşembe" in page.input_value("#twin3d-desk-modal #lt-body"), "what somebody else has written in it")
        wait_until(lambda: page.inner_text("#twin3d-desk-modal .w3-sheet-foot p") == "Bu belge az önce değişti.", "a word about it")
        self.assert_no_page_errors()

    def test_visitor_reads_a_book_of_the_library(self) -> None:
        library = create_library_venue(self.k_b, name="nevai-kutuphanesi", access="open", owner="bob")
        self.k_b.write_evrak(self.cafe_desk.id, "gezi.txt", "Sabah erkenden yola çıktık.", owner="bob")
        source = self.k_b.resolve_path(self.k_b.format_path(self.cafe_desk.id) + "/gezi.txt")
        publish_book(self.k_b, library["bina"]["id"], source.id, actor="bob", title="Seyahatname", author="Bob")
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)

        visitor.keyboard.press("f")
        visitor.keyboard.type("seyahat")
        visitor.locator(".w3-hit[aria-selected=true]", has_text="Seyahatname").wait_for(timeout=TIMEOUT * 1000)
        visitor.keyboard.press("Enter")
        wait_until(lambda: "yola çıktık" in visitor.inner_text("#twin3d-library-modal .w3-read"), "the book to open", 2 * TIMEOUT)
        self.assertNotIn("Raftan kaldır", visitor.inner_text("#twin3d-library-modal"), "only the host takes books away")

        room = visitor.evaluate("window.__distraScene.player().room")
        host.evaluate("id => window.__distraScene.world.player.goToRoom(id)", room)
        wait_until(lambda: host.evaluate("window.__distraScene.world.people.find('alice')?.readsUntil > 0"), "the host to see the visitor read")
        self.assert_no_page_errors()

    def test_staff_are_hired_work_and_leave_a_document(self) -> None:
        """Hired in the window of a desk, started in the menu; a visitor sees them at work and hears that they are done."""
        thought = threading.Event()

        def model(**_: Any) -> str:
            thought.wait(TIMEOUT * 4)
            return "Günlük özet\n\nÇay taze, kasada sorun yok."

        patcher = mock.patch("distra.crew.generate_with_provider", model)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(thought.set)
        desk, salon = self.cafe_desk.id, self.cafe["salon"]["id"]
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)
        visitor.evaluate("id => window.__distraScene.world.player.goToRoom(id)", salon)
        wait_until(lambda: visitor.evaluate("window.__distraScene.player().room") == salon, "the visitor in the room")

        self.assertTrue(host.evaluate("id => window.__distraScene.openDesk(id)", desk))
        host.click(".w3-crew button")
        host.fill(".w3-hire input", "Derya")
        host.click(".w3-hire .w3-chip")
        host.click(".w3-hire [type=submit]")
        for page in (host, visitor):
            wait_until(lambda page=page: page.evaluate("window.__distraScene.world.people.find('Derya').sitting?.deskId") == desk,
                       "Derya to come in and sit down at the desk", timeout=TIMEOUT * 4)  # with few pictures a second it is a long way

        host.evaluate("window.__distraScene.world.social.menu('Derya')")
        host.click("#w3-person button:has-text('Göreve başlat')")
        for page in (host, visitor):
            sign = page.locator(".w3-label.w3-working", has_text="Derya")
            wait_until(lambda sign=sign: sign.count() == 1, "the sign at the name of somebody who works", timeout=10)
        thought.set()
        wait_until(lambda: visitor.locator("#twin3d-chat .w3-chat-text", has_text="“Günlük özet” hazır").count() == 1,
                   "Derya to say that the document is ready", timeout=10)
        paper = self.k_b.resolve_path(self.k_b.format_path(desk) + "/Günlük özet")
        self.assertEqual(self.k_b.read_evrak(paper.id), "Çay taze, kasada sorun yok.")

        # Hiring, starting and dismissing are up to the host.
        visitor.evaluate("window.__distraScene.world.social.menu('Derya')")
        self.assertNotIn("Göreve başlat", visitor.inner_text("#w3-person"))
        self.assertNotIn("İşten çıkar", visitor.inner_text("#w3-person"))
        self.assert_no_page_errors()

    def test_a_room_is_built_while_a_visitor_sits_in_the_house(self) -> None:
        """New walls come into the running city: the visitor keeps the chair and the half written line; undo takes them away."""
        salon = self.cafe["salon"]["id"]
        host = self.open_page(self.b)
        self.enter_3d(host)
        visitor = self.open_page(self.a)
        self.travel(visitor)
        seat = visitor.evaluate("""(room) => {
            const { world } = window.__distraScene;
            const seat = [...world.items.seats.values()].find(s => s.roomId === room);
            world.player.sit(seat.id);
            return seat.id;
        }""", salon)

        def sitting() -> bool:
            return visitor.evaluate("window.__distraScene.world.player.seat?.id") == seat \
                and any(p["actor"] == "alice" and p["seat"] == seat for p in self.people(host))

        def rooms(page: Page) -> list[str]:
            return page.evaluate("Object.values(window.__distraScene.world.plan.rooms).map(r => r.name)")

        wait_until(sitting, "the visitor to sit", 2 * TIMEOUT)
        visitor.keyboard.press("Enter")
        visitor.fill("#twin3d-chat-input", "Yarım kalan cümle")
        for page in (host, visitor):
            page.evaluate("window.__before = window.__distraScene")

        host.keyboard.press("b")
        host.click("#twin3d-decor-modal .w3-segment button:has-text('Yapı')")
        host.click(".w3-structure[data-kind=oda]")
        host.select_option(".w3-build select", self.k_b.get_node(salon).parent_id)
        host.fill(".w3-build input[type=text]", "Arka oda")
        host.keyboard.press("Enter")
        for page in (host, visitor):
            wait_until(lambda page=page: "Arka oda" in rooms(page), "the new room", 2 * TIMEOUT)
            self.assertTrue(page.evaluate("window.__before === window.__distraScene"), "the view goes on")
        wait_until(sitting, "the visitor to sit on the same chair", timeout=5)
        self.assertEqual(visitor.input_value("#twin3d-chat-input"), "Yarım kalan cümle")

        host.click("#btn-edit-undo")
        for page in (host, visitor):
            wait_until(lambda page=page: "Arka oda" not in rooms(page), "the room to go again", 2 * TIMEOUT)
        wait_until(sitting, "the visitor to sit on the same chair", timeout=5)
        self.assert_no_page_errors()

    def test_the_first_house_of_an_empty_city(self) -> None:
        empty = DistraKernel(Path(self.tmp.name) / "c")
        self.addCleanup(empty.close)
        gui = DistraGUIServer(empty, port=0)
        gui.start_background()
        self.addCleanup(gui.stop)
        page = self.open_page(f"http://127.0.0.1:{gui.port}", "?mode=3d")
        self.wait_for_scene(page)
        page.fill(".w3-first input", "Atölye")
        page.click("#btn-first-house")
        page.locator(".w3-news", has_text="“Atölye” kuruldu.").wait_for(timeout=2 * TIMEOUT * 1000)
        self.assertFalse(page.locator(".w3-first").is_visible())
        page.click(".w3-news button:has-text('Oraya git')")
        wait_until(lambda: page.evaluate("""() => {
            const { plan, player } = window.__distraScene.world;
            const [{ door, maxZ }] = plan.buildings;
            return Math.hypot(player.position.x - door.x, player.position.z - maxZ) < 9;
        }"""), "to stand in front of the house", 2 * TIMEOUT)
        self.assert_no_page_errors()


if __name__ == "__main__":
    unittest.main()
