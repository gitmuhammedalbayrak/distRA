"""Bounded cross-browser smoke E2E test for Firefox and WebKit (#80).

Keeps the full Chromium suite in `test_ui_e2e.py` untouched while checking
page startup, 3D scene rendering, one core interaction, and uncaught page
errors in other engines. Run with:

    DISTRA_E2E_BROWSER=firefox python tests/e2e/test_browser_compat.py -v
    DISTRA_E2E_BROWSER=webkit python tests/e2e/test_browser_compat.py -v
"""

from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover - optional test-only dependency
    sync_playwright = None  # type: ignore[assignment]

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel

TIMEOUT = float(os.environ.get("DISTRA_E2E_TIMEOUT", "60"))
BROWSER = os.environ.get("DISTRA_E2E_BROWSER", "firefox").strip().lower()


def _wait_until(check: Any, what: str, timeout: float = TIMEOUT) -> Any:
    end = time.monotonic() + timeout
    last: Any = None
    while time.monotonic() < end:
        try:
            last = check()
        except Exception as exc:  # noqa: BLE001 - page may still be loading
            last = exc
        if last and not isinstance(last, Exception):
            return last
        time.sleep(0.25)
    raise AssertionError(f"timed out waiting for {what}; last value: {last!r}")


def _launch(pw: Any, engine: str) -> Any:
    if engine == "firefox":
        return pw.firefox.launch(
            headless=True,
            firefox_user_prefs={
                "webgl.force-enabled": True,
                "webgl.disabled": False,
                "layers.acceleration.force-enabled": True,
                "webgl.enable-webgl2": True,
            },
        )
    if engine == "webkit":
        return pw.webkit.launch(headless=True)
    raise ValueError(f"Unsupported DISTRA_E2E_BROWSER={engine!r}; expected 'firefox' or 'webkit'.")


@unittest.skipIf(sync_playwright is None, "playwright is not installed")
class CrossBrowserSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.engine = BROWSER
        cls.pw = sync_playwright().start()
        cls.browser = _launch(cls.pw, cls.engine)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.pw.stop()

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self.tmp.name) / "world", strict_acl=False)
        self.kernel.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")
        self.gui = DistraGUIServer(self.kernel, port=0)
        self.gui.start_background()
        self.base_url = f"http://127.0.0.1:{self.gui.port}"

    def tearDown(self) -> None:
        self.gui.stop()
        self.kernel.close()
        self.tmp.cleanup()

    def test_3d_startup_render_and_core_interaction(self) -> None:
        console_logs: list[str] = []
        page_errors: list[str] = []
        context = self.browser.new_context(viewport={"width": 1280, "height": 720})
        page = context.new_page()
        page.on("console", lambda msg: console_logs.append(f"[{msg.type}] {msg.text}") if msg.type in ("error", "warning") else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        def diag() -> str:
            return (
                f"\n--- browser={self.engine} diagnostics ---\n"
                f"page_errors ({len(page_errors)}):\n" + ("\n".join(page_errors) or "  (none)") + "\n"
                f"console ({len(console_logs)}):\n" + ("\n".join(console_logs[-25:]) or "  (none)")
            )

        try:
            page.goto(f"{self.base_url}/?mode=3d&quality=low", wait_until="domcontentloaded", timeout=TIMEOUT * 1000)

            # 1. Confirm 3D scene initialized and canvas has non-zero dimensions.
            scene_ready = _wait_until(
                lambda: page.evaluate(
                    """() => {
                        const c = document.querySelector('#twin3d-canvas canvas');
                        const s = window.__distraScene;
                        if (!c || !s) return null;
                        const r = c.getBoundingClientRect();
                        return r.width > 0 && r.height > 0 ? { w: r.width, h: r.height, rooms: s.rooms().length } : null;
                    }"""
                ),
                f"3D scene ready in {self.engine}",
            )
            self.assertGreater(scene_ready["rooms"], 0, diag())

            # 2. Core interaction: open the 2D desktop toggle (M) and verify the desktop view appears.
            page.keyboard.press("KeyM")
            _wait_until(
                lambda: page.evaluate(
                    "() => { const d = document.getElementById('twin3d-view'); return d && d.style.display === 'none'; }"
                ),
                f"2D desktop toggle in {self.engine}",
                timeout=15.0,
            )

            # 3. Return to 3D via the desktop tab button and verify no uncaught page errors occurred.
            page.locator("#tab-3d-btn").click(timeout=10000)
            _wait_until(
                lambda: page.evaluate(
                    "() => { const d = document.getElementById('twin3d-view'); return d && d.style.display !== 'none'; }"
                ),
                f"return to 3D view in {self.engine}",
                timeout=15.0,
            )

            self.assertEqual(page_errors, [], f"Uncaught page errors detected.{diag()}")
        except Exception as exc:
            raise AssertionError(f"{exc}{diag()}") from exc
        finally:
            context.close()


if __name__ == "__main__":
    unittest.main()
