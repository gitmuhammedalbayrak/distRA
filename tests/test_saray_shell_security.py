"""The Saray desk's raw shell must never be reachable by network clients by default."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer, full_shell_allowed
from distra.kernel import DistraKernel


class TestFullShellPolicy(unittest.TestCase):
    def test_only_loopback_clients_by_default(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DISTRA_DISABLE_SARAY_SHELL", None)
            os.environ.pop("DISTRA_ALLOW_REMOTE_SHELL", None)
            for host in ("127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"):
                self.assertTrue(full_shell_allowed(host), host)
            for host in ("10.42.0.17", "192.168.1.5", "10.0.2.2", "fe80::1", "::ffff:10.0.0.1", "", "not-an-ip"):
                self.assertFalse(full_shell_allowed(host), host)

    def test_env_switches(self) -> None:
        with mock.patch.dict(os.environ, {"DISTRA_DISABLE_SARAY_SHELL": "1"}):
            self.assertFalse(full_shell_allowed("127.0.0.1"))
        with mock.patch.dict(os.environ, {"DISTRA_ALLOW_REMOTE_SHELL": "1"}):
            os.environ.pop("DISTRA_DISABLE_SARAY_SHELL", None)
            self.assertTrue(full_shell_allowed("10.42.0.17"))
        with mock.patch.dict(os.environ, {"DISTRA_ALLOW_REMOTE_SHELL": "1", "DISTRA_DISABLE_SARAY_SHELL": "1"}):
            self.assertFalse(full_shell_allowed("10.42.0.17"))


class TestSarayTerminalHttp(unittest.TestCase):
    def test_disabled_shell_falls_back_to_restricted_terminal(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            world = k.bootstrap_world()
            gui = DistraGUIServer(k, port=0)
            gui.start_background()
            try:
                marker = Path(tmp) / "pwned.txt"
                with mock.patch.dict(os.environ, {"DISTRA_DISABLE_SARAY_SHELL": "1"}):
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{gui.port}/api/gui/terminal",
                        data=json.dumps({"node_id": world["masa"].id, "cmd": f"echo x > {marker.name}"}).encode(),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=10) as resp:
                        res = json.loads(resp.read())
                self.assertEqual(res["mode"], "restricted")
                self.assertTrue(res["blocked"])
                self.assertIn("GÜVENLİK", res["output"])
                self.assertFalse(marker.exists())
            finally:
                gui.stop()
                k.close()


if __name__ == "__main__":
    unittest.main()
