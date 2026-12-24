"""Unit and HTTP tests for 3D floorplan resize, item move/collision, surface rules, and furniture catalog (#17, #8, #9, #10)."""

from __future__ import annotations

import json
import tempfile
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations
from pathlib import Path

from distra.construction import remove_node
from distra.furniture_catalog import FURNITURE_CATALOG, list_catalog_payload
from distra.gorev_panosu import kart_ekle, kart_sayisi
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, KernelError, PermissionDeniedError
from distra.ontology import NodeType, Role
from distra.spatial_layout import (
    SpatialBoundsError,
    SpatialCollisionError,
    SpatialLayoutError,
    SpatialSurfaceError,
    aabb_overlaps,
    get_building_floorplan,
    get_room_layout,
    item_aabb,
    move_item,
    place_catalog_item,
    remove_decor,
    update_building_floorplan,
    update_item_style,
    validate_floorplan_resize,
    validate_item_placement,
)
from distra.village import add_room_decor, all_or_nothing, load_decor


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

    def test_what_is_in_the_way_has_the_name_that_people_know(self) -> None:
        room, palace, desk = (self.world[place].id for place in ("oda", "saray", "masa"))
        spot = {"target_room_id": room, "x": 0.0, "y": 0.0, "z": 3.4, "actor": "hakan"}
        move_item(self.kernel, item_kind="masa", item_id=desk, **spot)
        with self.assertRaisesRegex(SpatialCollisionError, "^Burada “Ana masa” duruyor.$"):
            place_catalog_item(self.kernel, room_id=room, model_id="bitki", x=0.0, z=3.4, actor="hakan")
        plan = get_building_floorplan(self.kernel, palace)
        walls = {key: plan[key] for key in ("min_x", "max_x", "min_z")}
        smaller = validate_floorplan_resize(self.kernel, palace, **walls, max_z=plan["max_z"] - 1)
        self.assertRegex(smaller["reason"], "^ana-oda / Ana masa: ")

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
                self.assertIn('id="twin3d-canvas"', html)
                self.assertIn("/web/world3d.css", html)

            with urllib.request.urlopen(f"{base}/web/assets/furniture/manifest.json") as resp:
                models = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(set(FURNITURE_CATALOG) - set(models), set(), "every piece of the catalog has a 3D model")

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

            # What cannot be done is an answer here, with the reason, and no error
            for actor, reason in (("hakan", "duruyor"), ("yabanci", "yetki")):
                bad_val = self._post(
                    base,
                    "/api/gui/layout/item/validate",
                    {
                        "item_kind": "dolap",
                        "item_id": self.dolap.id,
                        "target_room_id": self.oda2.id,
                        "x": 1.2,
                        "z": 1.8,
                        "actor": actor,
                    },
                )
                self.assertFalse(bad_val["valid"])
                self.assertIn(reason, bad_val["reason"])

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

            # Decor is taken away with the same right as it is moved; everything else is a node to delete
            sofa = placed["item"]["id"]
            for body, code in (({"item_id": sofa, "actor": "ziyaretci"}, 403), ({"item_id": "dec-yok", "actor": "hakan"}, 404),
                               ({"item_id": self.dolap.id, "actor": "hakan"}, 400), ({"actor": "hakan"}, 400)):
                with self.subTest(body=body), self.assertRaises(urllib.error.HTTPError) as refused:
                    self._post(base, "/api/gui/layout/item/remove", body)
                self.assertEqual(refused.exception.code, code)
                self.assertTrue(json.loads(refused.exception.read())["error"])
            removed = self._post(base, "/api/gui/layout/item/remove", {"item_id": sofa, "actor": "hakan"})["item"]
            self.assertEqual((removed["id"], removed["room_id"]), (sofa, self.oda2.id))
            self.assertEqual(get_room_layout(self.kernel, self.oda2.id)["decor"], [])

            # A task board goes with its tasks
            spot = {"room_id": self.oda2.id, "model_id": "gorev-panosu", "x": 1.5, "y": 1.7, "z": -4.9, "auto_support": True, "actor": "hakan"}
            board = self._post(base, "/api/gui/layout/item/place", spot)["item"]["id"]
            self._post(base, "/api/gui/pano/kart", {"pano_id": board, "baslik": "Çay al", "actor": "hakan"})
            self.assertEqual(kart_sayisi(self.kernel, [board]), 1)
            self._post(base, "/api/gui/layout/item/remove", {"item_id": board, "actor": "hakan"})
            self.assertEqual(kart_sayisi(self.kernel, [board]), 0)
        finally:
            gui.stop()

    def test_only_numbers_get_into_the_world(self) -> None:
        """A place that is "nan" would end up in every answer about the world, and no browser reads such an answer."""
        gui = DistraGUIServer(self.kernel, port=0)
        gui.start_background()
        self.addCleanup(gui.stop)
        base, spot = f"http://127.0.0.1:{gui.port}", {"x": 0, "z": 2, "rot_y": 0}
        walls = {"min_x": -6, "max_x": 6, "min_z": -5, "max_z": 5}
        lamp = self._post(base, "/api/gui/layout/item/place", {"room_id": self.oda2.id, "model_id": "bitki", **spot, "actor": "hakan"})["item"]
        item = {"item_kind": "decor", "item_id": lamp["id"], "target_room_id": self.oda2.id, **spot}
        desk = {"id": self.masa.id, "room_id": self.oda1.id, "model_id": "masa-yonetici", "material": "ceviz", **spot}
        for nonsense in ("nan", "-inf", "sol", None, [1], 10 ** 400):
            for path, body in (
                *((f"item/{what}", {**item, "room_id": self.oda2.id, "model_id": "bitki", field: nonsense})
                  for what in ("place", "move", "validate") for field in ("x", "rot_y")),
                *((f"building/{what}", {"building_id": self.bina.id, **walls, "max_x": nonsense}) for what in ("resize", "validate")),
                *(("unfurnish", {"items": [], "moved": [{**desk, "now": spot} | wrong]}) for wrong in ({"z": nonsense}, {"now": {**spot, "x": nonsense}})),
                ("take-down", {"node_id": self.bina.id, "aside": [{**desk, "was": spot, "now": {**spot, "x": nonsense}}]}),
            ):
                with self.subTest(path=path, nonsense=nonsense), self.assertRaises(urllib.error.HTTPError) as refused:
                    self._post(base, f"/api/gui/layout/{path}", {**body, "actor": "hakan"})
                self.assertEqual(refused.exception.code, 400)
        with urllib.request.urlopen(f"{base}/api/gui/state") as answer:
            json.loads(answer.read(), parse_constant=self.fail)

    def test_a_list_is_no_name_and_a_name_is_no_list(self) -> None:
        gui = DistraGUIServer(self.kernel, port=0)
        gui.start_background()
        self.addCleanup(gui.stop)
        room, house = {"room_id": self.oda2.id}, {"node_id": self.bina.id}
        with self.assertNoLogs("distra.http", "ERROR"):
            for path, body in (
                ("delete", {"node_id": [self.oda2.id]}), ("create", {"node_type": "oda", "name": "x", "actor": {"a": 1}}),
                ("layout/furnish", {**room, "actor": ["hakan"]}), ("layout/build", {"kind": "bina", "name": "x", "invited": 7}),
                ("layout/build", {"kind": "bina", "name": "x", "invited": [7]}), ("layout/take-down", {**house, "along": True}),
                ("layout/take-down", {**house, "untouched": 1.5}), ("layout/unfurnish", {"items": "abc"}),
                ("layout/unfurnish", {"items": [], "moved": ["masa"]}), ("layout/unfurnish", {"items": [{"id": "x", "room_id": "y"}]}),
                ("layout/take-down", {**house, "aside": [{"id": "x", "room_id": "y", "was": 1, "now": {}}]}),
                ("layout/item/style", {**room, "item_kind": "decor", "item_id": "x", "material": ["mese"]}),
                ("layout/item/validate", {"item_kind": "decor", "target_room_id": self.oda2.id, "model_id": {"a": 1}}),
            ):
                with self.subTest(path=path, body=body), self.assertRaises(urllib.error.HTTPError) as refused:
                    self._post(f"http://127.0.0.1:{gui.port}", f"/api/gui/{path}", {"actor": "hakan", **body})
                self.assertEqual(refused.exception.code, 400)
        self.assertTrue(self.kernel.has_node(self.oda2.id))

    def test_decor_of_a_room_belongs_to_those_who_may_change_it(self) -> None:
        self.kernel.grant_access(self.oda1.id, "selin", Role.SAHIP, by_actor="hakan")
        lamp = place_catalog_item(self.kernel, room_id=self.oda2.id, model_id="bitki", x=0.0, z=2.0, actor="hakan")
        with self.assertRaises(PermissionDeniedError):  # not even to take it home
            move_item(self.kernel, item_kind="decor", item_id=lamp["id"], target_room_id=self.oda1.id, x=0, y=0, z=2, actor="selin")
        with self.assertRaises(PermissionDeniedError):
            update_item_style(self.kernel, item_kind="decor", item_id=lamp["id"], material="mese", room_id=self.oda1.id, actor="selin")
        with self.assertRaises(PermissionDeniedError):
            remove_decor(self.kernel, lamp["id"], actor="selin")

    def test_many_hands_lose_no_decor(self) -> None:
        """Every change writes the file with the decor of all rooms anew."""
        rooms = [self.oda1.id, self.oda2.id, self.world["oda"].id]
        with ThreadPoolExecutor(8) as people:
            placed = list(people.map(
                lambda i: add_room_decor(self.kernel, rooms[i % 3], "bitki", x=i)[-1]["id"], range(48)))
            for gone in people.map(lambda item: remove_decor(self.kernel, item, actor="hakan"), placed[::3]):
                self.assertEqual(gone["model_id"], "bitki")
        left = [item["id"] for items in load_decor(self.root).values() for item in items]
        self.assertEqual(sorted(left), sorted(set(placed) - set(placed[::3])))

    def test_a_damaged_decor_file_is_not_replaced_by_an_empty_one(self) -> None:
        file = self.root / "room_decor.json"
        file.write_text('{"oda-1": [{"id": "dec-1", "ty', encoding="utf-8")
        with self.assertRaises(ValueError):
            add_room_decor(self.kernel, "oda-1", "bitki")
        self.assertTrue(file.read_text(encoding="utf-8").endswith('"ty'))

    def test_people_get_past_the_desks_that_nobody_has_placed(self) -> None:
        house = self.kernel.create_node(NodeType.BINA, "ofisler", owner="hakan", parent_id=self.world["beylik"].id)
        floor = self.kernel.create_node(NodeType.KAT, "kat-1", owner="hakan", parent_id=house.id)
        rooms = [self.kernel.create_node(NodeType.ODA, f"ofis-{i}", owner="hakan", parent_id=floor.id) for i in range(3)]
        hall = self.kernel.create_node(NodeType.ODA, "giris", owner="hakan", parent_id=self.world["kat"].id, create_main_desk=False)
        self.assertEqual(get_room_layout(self.kernel, hall.id)["masas"], [])
        for count in range(1, 7):
            layout = get_room_layout(self.kernel, rooms[0].id)
            half_w = layout["bounds"]["half_w"]
            self.assertEqual(half_w, 2.4)
            desks = [item_aabb(m["x"], m["z"], m["width"], m["depth"]) for m in layout["masas"]]
            self.assertEqual(len(desks), count)
            for a, b in combinations(desks, 2):
                self.assertFalse(aabb_overlaps(a, b), (count, desks))
            for back in {d["min_z"] for d in desks}:
                row = sorted((d for d in desks if d["min_z"] == back), key=lambda d: d["min_x"])
                edges = [-half_w, *(edge for d in row for edge in (d["min_x"], d["max_x"])), half_w]
                self.assertGreaterEqual(max(right - left for left, right in zip(edges[::2], edges[1::2], strict=True)), 0.7, (count, row))
                behind = [d["max_z"] for d in desks if d["max_z"] <= back]
                self.assertGreaterEqual(back - max(behind, default=-4.4), 1.2, "a chair fits between the rows")
            self.kernel.create_node(NodeType.MASA, f"masa-{count}", owner="hakan", parent_id=rooms[0].id)

    def test_a_desk_goes_to_another_room_and_back_as_it_was(self) -> None:
        home, away = self.world["oda"].id, self.oda1.id
        desk = get_room_layout(self.kernel, home)["masas"][0]
        self.assertEqual((desk["name"], desk["explicit_placement"]), ("main", False))
        there = next(m for m in get_room_layout(self.kernel, away)["masas"] if m["name"] == "main")
        paper = self.kernel.write_evrak(desk["id"], "not.txt", "selam", owner="hakan")
        moved = move_item(self.kernel, item_kind="masa", item_id=desk["id"], target_room_id=away, x=1.0, y=0.0, z=2.5, actor="hakan")
        self.assertEqual(moved["room_id"], away)
        self.assertNotEqual(self.kernel.get_node(desk["id"]).name, "main", "this room has a first desk already")
        self.assertEqual(next(m["name"] for m in get_room_layout(self.kernel, away)["masas"] if m["id"] == there["id"]), "main")
        self.assertIn((paper.id, desk["id"]), [(e["id"], e["support_id"]) for e in get_room_layout(self.kernel, away)["evraks"]])
        move_item(self.kernel, item_kind="masa", item_id=desk["id"], target_room_id=home, x=desk["x"], y=0.0, z=desk["z"],
                  name="main", laid_out=True, actor="hakan")
        self.assertEqual(get_room_layout(self.kernel, home)["masas"], [desk])

    def test_another_colour_does_not_fix_the_place_of_a_desk(self) -> None:
        """The city goes on finding it by itself: without the second desk the first one stands where it stood."""
        room = self.world["oda"].id

        def desks() -> list[dict]:
            return get_room_layout(self.kernel, room)["masas"]
        first = desks()[0]
        second = place_catalog_item(self.kernel, room_id=room, model_id="masa-yonetici", x=1.6, z=1.2, actor="hakan")["id"]
        aside = desks()[0]
        self.assertNotEqual((aside["x"], aside["z"]), (first["x"], first["z"]))
        for material in ("mese", first["material"]):
            update_item_style(self.kernel, item_kind="masa", item_id=first["id"], material=material, actor="hakan")
            self.assertEqual(desks()[0], {**aside, "material": material})
        remove_node(self.kernel, second, actor="hakan")
        self.assertEqual(desks(), [first])
        # With a plant where it would step aside to it stays; that is not somebody's choice either.
        place_catalog_item(self.kernel, room_id=room, model_id="bitki", x=-1.6, z=-1.4, actor="hakan")
        place_catalog_item(self.kernel, room_id=room, model_id="masa-calisma-kucuk", x=1.7, z=1.6, actor="hakan")
        kept = desks()[0]
        self.assertEqual((kept["x"], kept["z"], kept["kept"]), (first["x"], first["z"], True))
        update_item_style(self.kernel, item_kind="masa", item_id=first["id"], material="mese", actor="hakan")
        self.assertEqual(desks()[0], {**kept, "material": "mese"})

    def test_documents_lie_on_desks_and_not_on_decor(self) -> None:
        table = place_catalog_item(self.kernel, room_id=self.oda2.id, model_id="masa-toplanti", x=0.0, z=0.0, create_node=False, actor="hakan")
        paper = self.kernel.write_evrak(self.masa.id, "not.txt", "selam", owner="hakan")
        there = {"target_room_id": self.oda2.id, "x": 0.0, "y": 0.75, "z": 0.0, "actor": "hakan"}
        with self.assertRaisesRegex(SpatialSurfaceError, "çalışma masasının üstüne"):
            move_item(self.kernel, item_kind="evrak", item_id=paper.id, support_id=table["id"], **there)
        with self.assertRaises(SpatialSurfaceError):
            move_item(self.kernel, item_kind="evrak", item_id=paper.id, auto_support=True, **there)
        self.assertEqual(self.kernel.get_node(paper.id).parent_id, self.masa.id)

    def test_what_stands_on_a_table_goes_with_it(self) -> None:
        table = place_catalog_item(self.kernel, room_id=self.oda2.id, model_id="masa-toplanti", x=0.0, z=0.0, create_node=False, actor="hakan")
        for x in (-0.5, 0.5):
            place_catalog_item(self.kernel, room_id=self.oda2.id, model_id="lamba-masa", x=x, z=0.0, support_id=table["id"], actor="hakan")
        plant = place_catalog_item(self.kernel, room_id=self.oda2.id, model_id="bitki", x=0.0, z=2.0, actor="hakan")
        with self.assertRaisesRegex(SpatialLayoutError, "artık boş değil"):
            remove_decor(self.kernel, table["id"], actor="hakan", only_empty=True)
        self.assertEqual(len(load_decor(self.root)[self.oda2.id]), 4)
        remove_decor(self.kernel, table["id"], actor="hakan")
        self.assertEqual([entry["id"] for entry in load_decor(self.root)[self.oda2.id]], [plant["id"]])
        remove_decor(self.kernel, plant["id"], actor="hakan", only_empty=True)

    def test_a_new_thing_is_taken_back_only_while_nobody_uses_it(self) -> None:
        gui = DistraGUIServer(self.kernel, port=0)
        gui.start_background()
        self.addCleanup(gui.stop)
        base, room = f"http://127.0.0.1:{gui.port}", self._empty_rooms()[0]

        def place(model: str, x: float, z: float, **more: object) -> dict:
            body = {"room_id": room, "model_id": model, "x": x, "z": z, "create_node": model.startswith(("masa", "dolap")), "actor": "hakan"}
            return self._post(base, "/api/gui/layout/item/place", {**body, **more})["item"]

        def take_back(item: dict) -> None:
            path, key = ("layout/item/remove", "item_id") if item["kind"] == "decor" else ("delete", "node_id")
            self._post(base, f"/api/gui/{path}", {key: item["id"], "only_empty": True, "actor": "hakan"})

        cabinet, board = place("dolap-arsiv", -1.5, -3.7), place("gorev-panosu", 1.5, -4.3, y=1.7)
        desk, lit, taken = (place("masa-calisma-kucuk", x, z) for x, z in ((-1.5, -1), (1.5, -1), (-1.5, 1.5)))
        for name in ("ayse", "ada"):
            self.kernel.grant_access(room, name, Role.ESYA_SAHIBI, by_actor="hakan")
        file = self.kernel.create_node(NodeType.DOSYA, "2026", owner="ayse", parent_id=cabinet["id"])
        for parent in (file.id, desk["id"]):
            self.kernel.write_evrak(parent, "sozlesme", "metin", owner="ayse")
        place("lamba-masa", 1.5, -1, support_id=lit["id"])
        self.kernel.join_room(room, actor="ada", actor_kind="agent", masa_name=self.kernel.get_node(taken["id"]).name)
        kart_ekle(self.kernel, board["id"], actor="ayse", baslik="Çay al")
        before = get_room_layout(self.kernel, room)["items"]
        for item in (cabinet, desk, lit, taken, board):
            with self.subTest(item["model_id"]), self.assertRaises(urllib.error.HTTPError) as refused:
                take_back(item)
            self.assertIn("artık boş değil", json.loads(refused.exception.read())["error"])
        self.assertEqual(get_room_layout(self.kernel, room)["items"], before)
        unused = [place("dolap-arsiv", 0.5, 3.0), place("bitki", 1.5, 1.5)]
        for item in unused:
            take_back(item)
        self.assertEqual(get_room_layout(self.kernel, room)["items"], before)

    def _empty_rooms(self) -> tuple[str, str]:
        house = self.kernel.create_node(NodeType.BINA, "bos-ev", owner="hakan", parent_id=self.world["beylik"].id)
        floor = self.kernel.create_node(NodeType.KAT, "kat-1", owner="hakan", parent_id=house.id)
        first, second = (self.kernel.create_node(NodeType.ODA, name, owner="hakan", parent_id=floor.id, create_main_desk=False).id for name in "ab")
        return first, second

    def _desk(self, room_id: str, x: float, z: float, papers: int = 0) -> str:
        """A small desk in a room, with documents on it."""
        desk = place_catalog_item(self.kernel, room_id=room_id, model_id="masa-calisma-kucuk", x=x, z=z, actor="hakan")
        for n in range(papers):
            self.kernel.write_evrak(desk["id"], f"belge-{n}.txt", "selam", owner="hakan")
        return str(desk["id"])

    def _on(self, table_id: str, room_id: str) -> list[dict]:
        """The things on a table, after a look whether each lies on it and beside the others."""
        things = [it for it in get_room_layout(self.kernel, room_id)["items"] if it["support_id"] == table_id]
        for it in things:
            place = validate_item_placement(
                self.kernel, item_kind=it["kind"], item_id=it["id"], model_id=it["model_id"], target_room_id=room_id,
                **{key: it[key] for key in ("x", "y", "z", "rot_y", "support_id")})
            self.assertEqual(place["y"], it["y"])
        return things

    def test_documents_lie_on_their_desk_however_it_is_turned(self) -> None:
        room, _ = self._empty_rooms()
        desk = self._desk(room, 0.0, 1.0, papers=6)
        for rot_y in (0, 90, 180, 270, 35):
            move_item(self.kernel, item_kind="masa", item_id=desk, target_room_id=room, x=0.0, y=0.0, z=1.0, rot_y=rot_y, actor="hakan")
            with self.subTest(rot_y=rot_y):
                self.assertEqual([(p["rot_y"], p["explicit_placement"]) for p in self._on(desk, room)], [(rot_y, False)] * 6)

    def test_a_table_keeps_what_stands_on_it(self) -> None:
        home, away = self._empty_rooms()
        desk = self._desk(home, 0.0, 1.5, papers=2)
        table = place_catalog_item(self.kernel, room_id=home, model_id="masa-toplanti", x=0.0, z=-1.5, create_node=False, actor="hakan")["id"]
        paper = self._on(desk, home)[0]["id"]
        move_item(self.kernel, item_kind="evrak", item_id=paper, target_room_id=home, x=-0.4, y=0.75, z=1.6, support_id=desk, actor="hakan")
        lamps = [place_catalog_item(self.kernel, room_id=home, model_id="lamba-masa", x=0.35, z=z, rot_y=20, support_id=on, actor="hakan")["id"]
                 for on, z in ((desk, 1.6), (table, -1.4))]
        before = {it["id"]: it for it in get_room_layout(self.kernel, home)["items"]}
        for kind, table_id, load in (("masa", desk, {paper, lamps[0]}), ("decor", table, {lamps[1]})):
            for room_id in (home, away):
                for rot_y in (90, 35, 200):
                    with self.subTest(kind=kind, rot_y=rot_y, abroad=room_id == away):
                        move_item(self.kernel, item_kind=kind, item_id=table_id, target_room_id=room_id, x=0.1, y=0.0,
                                  z=before[table_id]["z"], rot_y=rot_y, actor="hakan")
                        self.assertLessEqual(load, {it["id"] for it in self._on(table_id, room_id)})
            move_item(self.kernel, item_kind=kind, item_id=table_id, target_room_id=home, x=0.0, y=0.0, z=before[table_id]["z"], actor="hakan")
        after = {it["id"]: it for it in get_room_layout(self.kernel, home)["items"]}
        self.assertEqual(before.keys(), after.keys())
        for item_id, it in before.items():
            for key in ("x", "z", "rot_y"):  # there and back are a few roundings to the millimetre
                self.assertAlmostEqual(after[item_id].pop(key), it.pop(key), delta=0.004)
            self.assertEqual(after[item_id], it)

    def test_a_desk_with_a_lamp_is_not_laid_out_by_the_city_again(self) -> None:
        room = self.world["oda"].id
        desk = get_room_layout(self.kernel, room)["masas"][0]
        there = {"item_kind": "masa", "item_id": desk["id"], "target_room_id": room, "y": 0.0, "actor": "hakan"}
        move_item(self.kernel, **there, x=desk["x"], z=desk["z"] + 1.0)
        lamp = place_catalog_item(self.kernel, room_id=room, model_id="lamba-masa", x=desk["x"], z=desk["z"] + 1.0, support_id=desk["id"], actor="hakan")
        move_item(self.kernel, **there, x=desk["x"], z=desk["z"], laid_out=True)
        self.kernel.create_node(NodeType.MASA, "yeni", owner="hakan", parent_id=room)  # makes desks step aside
        layout = get_room_layout(self.kernel, room)
        self.assertEqual([(it["x"], it["z"]) for it in layout["items"] if it["id"] in (desk["id"], lamp["id"])], [(desk["x"], desk["z"])] * 2)

    def test_a_document_that_came_from_elsewhere_lies_on_its_new_desk(self) -> None:
        here, there = self._empty_rooms()
        old, new = self._desk(here, -1.0, 2.0, papers=1), self._desk(there, 1.0, -1.0)
        paper = self._on(old, here)[0]["id"]
        move_item(self.kernel, item_kind="evrak", item_id=paper, target_room_id=here, x=-1.1, y=0.75, z=2.1, support_id=old, actor="hakan")
        self.kernel.move_node(paper, new)  # as `mv` in the terminal does
        self.assertEqual([it["id"] for it in self._on(new, there)], [paper])

    def test_the_question_before_a_move_gets_the_answer_of_the_move(self) -> None:
        here, there = self._empty_rooms()
        old, new = self._desk(here, -1.0, 2.0, papers=1), self._desk(there, 1.0, -1.0, papers=1)
        paper = self._on(old, here)[0]["id"]
        plant = place_catalog_item(self.kernel, room_id=there, model_id="bitki", x=0.0, z=2.0, actor="hakan")["id"]
        self.kernel.grant_access(here, "selin", Role.SAHIP, by_actor="hakan")
        floor = {"x": 1.0, "y": 0.0, "z": 0.5}
        for text, wish in (
            ("adında bir belge zaten var", {"item_kind": "evrak", "item_id": paper, "support_id": new, "target_room_id": there,
                                            "x": 1.0, "y": 0.75, "z": -1.2, "actor": "hakan"}),
            ("yetkisine sahip değil", {"item_kind": "decor", "item_id": plant, "target_room_id": here, **floor, "actor": "selin"}),
            ("yetkisine sahip değil", {"item_kind": "masa", "item_id": old, "target_room_id": there, **floor, "actor": "selin"}),
        ):
            for ask in (validate_item_placement, move_item):
                with self.subTest(wish=wish, ask=ask.__name__), self.assertRaisesRegex(KernelError, text):
                    ask(self.kernel, **wish)

    def test_two_people_do_not_get_the_same_place(self) -> None:
        def put(_: int) -> bool:
            try:
                place_catalog_item(self.kernel, room_id=self.oda2.id, model_id="koltuk-ikili", x=0.0, z=2.0, actor="hakan")
                return True
            except SpatialCollisionError as taken:
                self.assertRegex(str(taken), "^Burada “.+” duruyor.$")
                return False
        with ThreadPoolExecutor(4) as people:
            self.assertEqual(sum(people.map(put, range(4))), 1)

    def test_a_step_that_fails_leaves_no_trace(self) -> None:
        add_room_decor(self.kernel, self.oda1.id, "bitki")
        before = load_decor(self.root)
        with self.assertRaisesRegex(RuntimeError, "Strom"), all_or_nothing(self.kernel):
            add_room_decor(self.kernel, self.oda1.id, "bitki")
            self.kernel.rename_node(self.oda1.id, "baska", actor="hakan")
            raise RuntimeError("Strom")
        self.assertEqual((load_decor(self.root), self.kernel.get_node(self.oda1.id).name), (before, "salon"))

    def test_a_desk_with_placed_things_does_not_make_room_for_others(self) -> None:
        room = self.world["oda"].id
        for item_kind in ("evrak", "decor"):
            before = get_room_layout(self.kernel, room)
            desk = next(m for m in before["masas"] if not m["explicit_placement"])
            where = {"x": desk["x"] + 0.7, "y": 0.75, "z": desk["z"] + 0.2, "support_id": desk["id"], "actor": "hakan"}
            if item_kind == "evrak":
                paper = self.kernel.write_evrak(desk["id"], "not.txt", "selam", owner="hakan")
                move_item(self.kernel, item_kind="evrak", item_id=paper.id, target_room_id=room, **where)
            else:
                place_catalog_item(self.kernel, room_id=room, model_id="lamba-masa", **where)
            self.kernel.create_node(NodeType.MASA, f"masa-{item_kind}", owner="hakan", parent_id=room)
            after = next(m for m in get_room_layout(self.kernel, room)["masas"] if m["id"] == desk["id"])
            self.assertEqual((after["x"], after["z"]), (desk["x"], desk["z"]))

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
