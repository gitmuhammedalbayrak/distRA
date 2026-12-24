"""Tests for Technology Village, Sims-style decor, AI provider config, and recent outputs."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel
from distra.spatial_layout import build_world_map
from distra.village import (
    add_room_decor,
    collect_recent_agent_outputs,
    ensure_tech_village,
    load_ai_providers,
    load_decor,
    save_ai_providers,
)


class TestVillageAndProviders(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self.tmp.name))
        self.kernel.bootstrap_world(ulke="turkiye", arazi="disk0", beylik="ana-beylik", egemen="egemen")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_tech_village_decor_providers_and_outputs(self) -> None:
        res = ensure_tech_village(self.kernel)
        self.assertTrue(res["created"])
        self.assertEqual(res["lands"], ["ar-ge-koyu", "uretim-vadisi"])

        world_map = build_world_map(self.kernel)["world_map"]
        all_agents = [
            ag["actor"]
            for b in world_map
            for fl in b["floors"]
            for rm in fl["rooms"]
            for ag in rm["agents"]
        ]
        self.assertIn("ajan-veri", all_agents)

        outputs = collect_recent_agent_outputs(self.kernel)
        owners = {o["owner"] for o in outputs}
        self.assertIn("ajan-veri", owners)
        self.assertIn("ajan-robotik", owners)
        self.assertIn("ajan-prototip", owners)

        decor = add_room_decor(self.kernel, "room-1", "tablo-manzara", x=0.0, y=2.1, z=-3.9)
        self.assertEqual(len(decor), 1)
        self.assertEqual(load_decor(self.kernel.root_dir)["room-1"][0]["type"], "tablo-manzara")

        masked = save_ai_providers(
            self.kernel.root_dir,
            {
                "active_provider": "openai",
                "openai": {"api_key": "sk-test-1234567890", "model": "gpt-4o-mini"},
                "gemini": {"api_key": "AIzaSyTestKey12345", "model": "gemini-2.5-flash"},
            },
        )
        self.assertEqual(masked["active_provider"], "openai")
        self.assertTrue(masked["openai"]["configured"])
        self.assertIn("...", masked["openai"]["api_key"])
        raw = load_ai_providers(self.kernel.root_dir, mask_keys=False)
        self.assertEqual(raw["openai"]["api_key"], "sk-test-1234567890")
