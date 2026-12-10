"""Unit and HTTP tests for 3D floorplan resize, item move/collision, surface rules, and furniture catalog (#17, #8, #9, #10)."""

from __future__ import annotations

import json
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from distra.furniture_catalog import FURNITURE_CATALOG, list_catalog_payload
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.ontology import NodeType, Role
from distra.spatial_layout import (
    SpatialBoundsError,
    SpatialCollisionError,
    SpatialSurfaceError,
    get_building_floorplan,
    get_room_layout,
    move_item,
    place_catalog_item,
    update_building_floorplan,
    update_item_style,
    validate_floorplan_resize,
    validate_item_placement,
)


class TestSpatialLayoutAndCatalog(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.kernel = DistraKernel(self.root, strict_acl=True)
        self.world = self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="ana-beylik",
            egemen="hakan",
        )
        self.bina = self.kernel.create_node(NodeType.BINA, "tek-kat-ev", owner="hakan", parent_id=self.world["beylik"].id)
        self.kat = self.kernel.create_node(NodeType.KAT, "kat-1", owner="hakan", parent_id=self.bina.id)
        self.oda1 = self.kernel.create_node(NodeType.ODA, "salon", owner="hakan", parent_id=self.kat.id)
        self.oda2 = self.kernel.create_node(NodeType.ODA, "calisma-odasi", owner="hakan", parent_id=self.kat.id)
        self.masa = self.kernel.create_node(NodeType.MASA, "calisma-masasi", owner="hakan", parent_id=self.oda1.id)
        self.dolap = self.kernel.create_node(NodeType.DOLAP, "arsiv-dolabi", owner="hakan", parent_id=self.oda1.id)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    @staticmethod
    def _post(base: str, path: str, payload: dict) -> dict:
        req = urllib.request.Request(
            f"{base}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_floorplan_default_expand_shrink_and_reload(self) -> None:
        fp0 = get_building_floorplan(self.kernel, self.bina.id)
        self.assertEqual(fp0["width"], 12.0)
        self.assertEqual(fp0["depth"], 8.8)

        # Expand single-floor building via corner coordinates and persist across reload
        fp1 = update_building_floorplan(
            self.kernel,
            self.bina.id,
            actor="hakan",
            min_x=-8.0,
            max_x=10.0,
            min_z=-5.0,
            max_z=6.0,
        )
        self.assertEqual(fp1["width"], 18.0)
        self.assertEqual(fp1["depth"], 11.0)

        reloaded = DistraKernel(self.root, strict_acl=True)
        fp_reloaded = get_building_floorplan(reloaded, self.bina.id)
        self.assertEqual(fp_reloaded["min_x"], -8.0)
        self.assertEqual(fp_reloaded["max_x"], 10.0)
        self.assertEqual(fp_reloaded["width"], 18.0)
        self.assertEqual(fp_reloaded["depth"], 11.0)

        # Too small building width fails validation cleanly
        bad_min = validate_floorplan_resize(self.kernel, self.bina.id, min_x=-2.0, max_x=2.0, min_z=-4.0, max_z=4.0)
        self.assertFalse(bad_min["valid"])
        with self.assertRaises(SpatialBoundsError):
            update_building_floorplan(self.kernel, self.bina.id, actor="hakan", min_x=-2.0, max_x=2.0, min_z=-4.0, max_z=4.0)

        # Placed desk near expanded edge blocks shrink that clips it
        move_item(
            self.kernel,
            item_kind="masa",
            item_id=self.masa.id,
            target_room_id=self.oda1.id,
            x=0.0,
            y=0.0,
            z=3.8,
            actor="hakan",
        )
        bad_clip = validate_floorplan_resize(self.kernel, self.bina.id, min_x=-8.0, max_x=10.0, min_z=-3.0, max_z=3.0)
        self.assertFalse(bad_clip["valid"])

        # Strict ACL enforcement
        with self.assertRaises(PermissionDeniedError):
            update_building_floorplan(self.kernel, self.bina.id, actor="yabanci", min_x=-9.0, max_x=10.0, min_z=-5.0, max_z=6.0)

    def test_item_move_rotate_collision_and_surface_rules(self) -> None:
        # Place cabinet & desk at explicit valid room spots first
        move_item(
            self.kernel,
            item_kind="dolap",
            item_id=self.dolap.id,
            target_room_id=self.oda1.id,
            x=0.0,
            y=0.0,
            z=-3.5,
            actor="hakan",
        )
        move_item(
            self.kernel,
            item_kind="masa",
            item_id=self.masa.id,
            target_room_id=self.oda1.id,
            x=-1.0,
            y=0.0,
            z=1.5,
            rot_y=90.0,
            actor="hakan",
        )

        # Rotated desk (1.8x1.0 -> 1.0x1.8) near wall +3.6 exceeds room half_d=4.4 - 0.22 = 4.18
        with self.assertRaises(SpatialBoundsError):
            validate_item_placement(
                self.kernel,
                item_kind="masa",
                target_room_id=self.oda1.id,
                x=0.0,
                y=0.0,
                z=3.6,
                rot_y=90.0,
                item_id=self.masa.id,
            )
        # Same z=3.6 at 0 degrees (half depth=0.5 -> 4.1 <= 4.18) fits cleanly
        ok_unrot = validate_item_placement(
            self.kernel,
            item_kind="masa",
            target_room_id=self.oda1.id,
            x=0.0,
            y=0.0,
            z=3.6,
            rot_y=0.0,
            item_id=self.masa.id,
        )
        self.assertTrue(ok_unrot["valid"])

        # Overlapping cabinet collides
        with self.assertRaises(SpatialCollisionError):
            move_item(
                self.kernel,
                item_kind="masa",
                item_id=self.masa.id,
                target_room_id=self.oda1.id,
                x=0.0,
                y=0.0,
                z=-3.2,
                actor="hakan",
            )

        # Cross-room DOLAP move preserves ID and nested KLASOR -> DOSYA -> EVRAK contents
        klasor = self.kernel.create_node(NodeType.KLASOR, "onemli-klasor", owner="hakan", parent_id=self.dolap.id)
        dosya = self.kernel.create_node(NodeType.DOSYA, "gizli-dosya", owner="hakan", parent_id=klasor.id)
        evrak_in_cab = self.kernel.write_evrak(dosya.id, "rapor.txt", "Değerli içerik korunur.", owner="hakan")

        moved_cab = move_item(
            self.kernel,
            item_kind="dolap",
            item_id=self.dolap.id,
            target_room_id=self.oda2.id,
            x=0.5,
            y=0.0,
            z=-3.0,
            rot_y=0.0,
            actor="hakan",
        )
        self.assertEqual(moved_cab["id"], self.dolap.id)
        self.assertEqual(self.kernel.get_node(self.dolap.id).parent_id, self.oda2.id)
        self.assertEqual(self.kernel.read_evrak(evrak_in_cab.id), "Değerli içerik korunur.")
        self.assertEqual(len(self.kernel.list_children(self.dolap.id, NodeType.KLASOR)), 1)

        reloaded = DistraKernel(self.root, strict_acl=True)
        oda2_layout = get_room_layout(reloaded, self.oda2.id)
        self.assertEqual([d["id"] for d in oda2_layout["dolaps"]], [self.dolap.id])
        self.assertEqual(oda2_layout["dolaps"][0]["x"], 0.5)

        # Surface compatibility: tabletop evrak cannot sit on floor, must snap onto desk top (y=0.75)
        ev_desk = self.kernel.write_evrak(self.masa.id, "masa-evrak.txt", "Not", owner="hakan")
        with self.assertRaises(SpatialSurfaceError):
            validate_item_placement(
                self.kernel,
                item_kind="evrak",
                target_room_id=self.oda1.id,
                x=0.0,
                y=0.0,
                z=0.0,
                item_id=ev_desk.id,
                support_id=None,
            )

        ev_moved = move_item(
            self.kernel,
            item_kind="evrak",
            item_id=ev_desk.id,
            target_room_id=self.oda1.id,
            x=-1.0,
            y=0.0,
            z=1.5,
            support_id=self.masa.id,
            actor="hakan",
        )
        self.assertEqual(ev_moved["y"], 0.75)
        self.assertEqual(ev_moved["support_id"], self.masa.id)

        # Floor item cannot be placed on another desk
        with self.assertRaises(SpatialSurfaceError):
            validate_item_placement(
                self.kernel,
                item_kind="dolap",
                target_room_id=self.oda1.id,
                x=-1.0,
                y=0.75,
                z=1.5,
                support_id=self.masa.id,
            )

    def test_catalog_models_materials_dimensions_and_style(self) -> None:
        payload = list_catalog_payload()
        self.assertGreaterEqual(len(payload["categories"]), 7)
        by_cat: dict[str, list[str]] = {}
        for it in payload["items"]:
            by_cat.setdefault(it["category"], []).append(it["model_id"])
        multi_model_cats = [c for c, mids in by_cat.items() if len(mids) >= 2]
        self.assertGreaterEqual(len(multi_model_cats), 6)
        self.assertIn("koltuk-kose", FURNITURE_CATALOG)
        self.assertIn("masa-calisma-kucuk", FURNITURE_CATALOG)
        self.assertIn("masa-toplanti", FURNITURE_CATALOG)

        # Real-dimension collision check: compact desk (1.2x0.7) fits near wall where meeting table (2.8x1.3) hits wall
        small_desk = place_catalog_item(
            self.kernel,
            room_id=self.oda2.id,
            model_id="masa-calisma-kucuk",
            material="mese",
            x=-1.9,
            z=3.6,
            actor="hakan",
        )
        self.assertEqual(small_desk["material"], "mese")
        with self.assertRaises((SpatialBoundsError, SpatialCollisionError)):
            update_item_style(
                self.kernel,
                item_kind="masa",
                item_id=small_desk["id"],
                model_id="masa-toplanti",
                actor="hakan",
            )

        # Changing material persists across kernel reload
        styled = update_item_style(
            self.kernel,
            item_kind="masa",
            item_id=small_desk["id"],
            material="beyaz",
            actor="hakan",
        )
        self.assertEqual(styled["material"], "beyaz")

        # Corner sectional sofa + tabletop lamp placed cleanly
        sofa = place_catalog_item(
            self.kernel,
            room_id=self.oda2.id,
            model_id="koltuk-kose",
            material="lacivert",
            x=0.8,
            z=0.5,
            actor="hakan",
        )
        self.assertEqual(sofa["model_id"], "koltuk-kose")

        lamp = place_catalog_item(
            self.kernel,
            room_id=self.oda2.id,
            model_id="lamba-masa",
            material="altin",
            x=-1.9,
            z=3.6,
            support_id=small_desk["id"],
            actor="hakan",
        )
        self.assertEqual(lamp["y"], 0.75)
        self.assertEqual(lamp["support_id"], small_desk["id"])

        reloaded = DistraKernel(self.root, strict_acl=True)
        oda2_layout = get_room_layout(reloaded, self.oda2.id)
        placed_desk = next(m for m in oda2_layout["masas"] if m["id"] == small_desk["id"])
        self.assertEqual(placed_desk["model_id"], "masa-calisma-kucuk")
        self.assertEqual(placed_desk["material"], "beyaz")

    def test_gui_spatial_layout_and_catalog_http(self) -> None:
        gui = DistraGUIServer(self.kernel, port=0)
        gui.start_background()
        base = f"http://127.0.0.1:{gui.port}"
        try:
            with urllib.request.urlopen(f"{base}/") as resp:
                html = resp.read().decode("utf-8")
                self.assertIn("distRA Spatial Desktop", html)
                self.assertIn("TPS (3. Şahıs)", html)
                self.assertIn("FPS (1. Şahıs)", html)
                self.assertIn("renderer.xr.enabled = true", html)
                self.assertIn("/web/js/furniture3d.js", html)

            with urllib.request.urlopen(f"{base}/web/js/furniture3d.js") as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("buildFurnitureMesh", resp.read().decode("utf-8"))

            with urllib.request.urlopen(f"{base}/api/gui/catalog") as resp:
                cat = json.loads(resp.read().decode("utf-8"))
                self.assertGreaterEqual(len(cat["categories"]), 7)
                self.assertIn("altin", cat["materials"])

            with urllib.request.urlopen(f"{base}/api/gui/layout/building?building_id={self.bina.id}") as resp:
                b_info = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(b_info["floorplan"]["width"], 12.0)

            val_b = self._post(
                base,
                "/api/gui/layout/building/validate",
                {"building_id": self.bina.id, "min_x": -7.5, "max_x": 7.5, "min_z": -5.0, "max_z": 5.0},
            )
            self.assertTrue(val_b["valid"])

            res_b = self._post(
                base,
                "/api/gui/layout/building/resize",
                {"building_id": self.bina.id, "min_x": -7.5, "max_x": 7.5, "min_z": -5.0, "max_z": 5.0, "actor": "hakan"},
            )
            self.assertEqual(res_b["floorplan"]["width"], 15.0)

            # Place catalog item via HTTP
            placed = self._post(
                base,
                "/api/gui/layout/item/place",
                {
                    "room_id": self.oda2.id,
                    "model_id": "koltuk-tekli",
                    "material": "zumrut",
                    "x": 1.2,
                    "z": 1.8,
                    "actor": "hakan",
                },
            )
            self.assertEqual(placed["item"]["material"], "zumrut")

            # Validate collision returns HTTP 200 with valid=False
            bad_val = self._post(
                base,
                "/api/gui/layout/item/validate",
                {
                    "item_kind": "dolap",
                    "item_id": self.dolap.id,
                    "target_room_id": self.oda2.id,
                    "x": 1.2,
                    "z": 1.8,
                },
            )
            self.assertFalse(bad_val["valid"])

            # Move item cleanly via HTTP
            moved = self._post(
                base,
                "/api/gui/layout/item/move",
                {
                    "item_kind": "dolap",
                    "item_id": self.dolap.id,
                    "target_room_id": self.oda2.id,
                    "x": -1.2,
                    "z": -3.2,
                    "rot_y": 0.0,
                    "actor": "hakan",
                },
            )
            self.assertEqual(moved["item"]["room_id"], self.oda2.id)

            # Update material via HTTP
            styled = self._post(
                base,
                "/api/gui/layout/item/style",
                {"item_kind": "decor", "item_id": placed["item"]["id"], "material": "bordo", "actor": "hakan"},
            )
            self.assertEqual(styled["item"]["material"], "bordo")

            # Unauthorized HTTP move -> 403
            self.kernel.grant_access(self.oda2.id, "ziyaretci", Role.ZIYARETCI, by_actor="hakan")
            with self.assertRaises(urllib.error.HTTPError) as ctx_403:
                self._post(
                    base,
                    "/api/gui/layout/item/move",
                    {
                        "item_kind": "dolap",
                        "item_id": self.dolap.id,
                        "target_room_id": self.oda2.id,
                        "x": -0.5,
                        "z": -3.2,
                        "actor": "ziyaretci",
                    },
                )
            self.assertEqual(ctx_403.exception.code, 403)
        finally:
            gui.stop()

    def test_asymmetric_wall_resize_preserves_desk_and_tabletop_alignment(self) -> None:
        # 1) Empty room: asymmetric expand & shrink works cleanly
        b_empty = self.kernel.create_node(NodeType.BINA, "bos-bina", owner="hakan", parent_id=self.world["beylik"].id)
        k_empty = self.kernel.create_node(NodeType.KAT, "kat-1", owner="hakan", parent_id=b_empty.id)
        self.kernel.create_node(NodeType.ODA, "bos-oda", owner="hakan", parent_id=k_empty.id)
        fp_exp = update_building_floorplan(
            self.kernel, b_empty.id, actor="hakan", min_x=-6.0, max_x=8.0, min_z=-4.4, max_z=5.4
        )
        self.assertEqual(fp_exp["width"], 14.0)
        self.assertEqual(fp_exp["depth"], 9.8)

        # 2) Empty desk near east/south wall: shrinking far (west) wall preserves world pos;
        #    shrinking near (east) wall past desk is rejected without mutation.
        b_single = self.kernel.create_node(NodeType.BINA, "tek-oda-bina", owner="hakan", parent_id=self.world["beylik"].id)
        k_single = self.kernel.create_node(NodeType.KAT, "kat-1", owner="hakan", parent_id=b_single.id)
        r_single = self.kernel.create_node(NodeType.ODA, "ofis", owner="hakan", parent_id=k_single.id)
        desk = self.kernel.create_node(NodeType.MASA, "kenar-masa", owner="hakan", parent_id=r_single.id)

        # Default building: min_x=-6, max_x=6, min_z=-4.4, max_z=4.4 (center 0, 0)
        move_item(
            self.kernel,
            item_kind="masa",
            item_id=desk.id,
            target_room_id=r_single.id,
            x=4.2,
            y=0.0,
            z=2.8,
            actor="hakan",
        )
        # 3) Add tabletop evrak + tabletop decor on that desk
        ev = self.kernel.write_evrak(desk.id, "plan.txt", "icerik", owner="hakan")
        move_item(
            self.kernel,
            item_kind="evrak",
            item_id=ev.id,
            target_room_id=r_single.id,
            x=4.5,
            y=0.75,
            z=2.9,
            support_id=desk.id,
            actor="hakan",
        )
        laptop = place_catalog_item(
            self.kernel,
            room_id=r_single.id,
            model_id="lamba-masa",
            x=3.9,
            y=0.75,
            z=2.7,
            support_id=desk.id,
            actor="hakan",
        )
        # 4) Add a wall-mounted painting on north wall (z = -4.4)
        art = place_catalog_item(
            self.kernel,
            room_id=r_single.id,
            model_id="tablo-manzara",
            x=0.0,
            y=1.6,
            z=-4.35,
            actor="hakan",
        )

        # Shrinking east wall past desk must fail with zero mutation
        bad = validate_floorplan_resize(self.kernel, b_single.id, min_x=-6.0, max_x=4.0, min_z=-4.4, max_z=4.4)
        self.assertFalse(bad["valid"])
        with self.assertRaises(SpatialBoundsError):
            update_building_floorplan(
                self.kernel, b_single.id, actor="hakan", min_x=-6.0, max_x=4.0, min_z=-4.4, max_z=4.4
            )
        before_layout = get_room_layout(self.kernel, r_single.id)
        desk_before = next(i for i in before_layout["masas"] if i["id"] == desk.id)
        self.assertEqual(desk_before["x"], 4.2)

        # Asymmetric shrink of far west wall (-6 -> -2) shifts room center from 0 to +2.0
        # World position of desk stays 4.2 -> new local x = 4.2 - 2.0 = 2.2
        update_building_floorplan(
            self.kernel, b_single.id, actor="hakan", min_x=-2.0, max_x=6.0, min_z=-4.4, max_z=4.4
        )
        reloaded = DistraKernel(self.root, strict_acl=True)
        after = get_room_layout(reloaded, r_single.id)
        desk_after = next(i for i in after["masas"] if i["id"] == desk.id)
        ev_after = next(i for i in after["evraks"] if i["id"] == ev.id)
        laptop_after = next(i for i in after["decor"] if i["id"] == laptop["id"])
        art_after = next(i for i in after["decor"] if i["id"] == art["id"])

        self.assertAlmostEqual(desk_after["x"], 2.2, places=3)
        self.assertAlmostEqual(desk_after["z"], 2.8, places=3)
        # Relative tabletop offsets preserved to 0.000
        self.assertAlmostEqual(ev_after["x"] - desk_after["x"], 0.3, places=3)
        self.assertAlmostEqual(ev_after["z"] - desk_after["z"], 0.1, places=3)
        self.assertAlmostEqual(laptop_after["x"] - desk_after["x"], -0.3, places=3)
        self.assertAlmostEqual(laptop_after["z"] - desk_after["z"], -0.1, places=3)
        # Wall art stays snapped to north wall
        self.assertAlmostEqual(art_after["z"], -4.35, places=3)


if __name__ == "__main__":
    unittest.main()
