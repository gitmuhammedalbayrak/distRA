"""Building the city from inside: new rooms, floors and houses, their names, and taking them down again."""

from __future__ import annotations

import contextlib
import io
import json
import math
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from itertools import pairwise
from pathlib import Path
from typing import Any
from unittest import mock

from distra import construction, crew, furnishing
from distra.building_sites import beyond_plot
from distra.construction import add_node, build, contents, move_node, remove_node, rename, rename_node, take_down
from distra.doors import find_door
from distra.furnishing import NoWay
from distra.gorev_panosu import kart_ekle, kart_sayisi
from distra.gui import DistraGUIServer
from distra.gui_common import run_demo_agent
from distra.kernel import DistraKernel, KernelError, PermissionDeniedError
from distra.mcp_server import DistraMCPServer
from distra.ontology import NodeType, OntologyError, Role
from distra.realtime import RoomRealtimeHub
from distra.shell import main as cli_main
from distra.spatial_layout import (
    build_world_map,
    door_between,
    get_building_floorplan,
    get_room_layout,
    misplaced,
    move_item,
    place_catalog_item,
    pull_walls,
    remove_decor,
    update_building_floorplan,
    validate_item_placement,
)
from distra.village import all_or_nothing, decor_changes, load_decor

ROOT = Path(__file__).resolve().parents[1]

# What the page moves aside for each of these floor plans.
PAGE = """
import { readFileSync } from "node:fs";
const { planWorld } = await import(process.argv[1] + "/layout.js");
const { makeWay } = await import(process.argv[1] + "/placement.js");
const { world_map, terrain, pulls } = JSON.parse(readFileSync(0, "utf8"));
const { buildings } = planWorld(world_map, terrain);
const answers = pulls.map(([id, plan]) => makeWay(buildings.find(b => b.id === id), plan).map(({ room, it, to }) => ({ room: room.id, it, to })));
console.log(JSON.stringify(answers));
"""


class City(unittest.TestCase):
    strict = False

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.kernel = DistraKernel(Path(tmp.name), strict_acl=self.strict)
        self.addCleanup(self.kernel.close)
        self.world = self.kernel.bootstrap_world(egemen="deniz")
        self.palace, self.ground, self.main = self.world["saray"].id, self.world["kat"].id, self.world["oda"].id

    def build(self, kind: str, name: str, parent_id: str = "", bare: bool = True, **more: Any) -> dict[str, Any]:
        return build(self.kernel, kind, name, actor="deniz", parent_id=parent_id, bare=bare, **more)

    def take_back(self, made: dict[str, Any]) -> dict[str, Any]:
        return take_down(self.kernel, actor="deniz", **made["undo"])

    def rows(self, house_id: str) -> list[list[tuple[str, float]]]:
        """Names and widths of the rooms, floor by floor."""
        house = next(b for b in build_world_map(self.kernel)["world_map"] if b["id"] == house_id)
        rows = [[(room["name"], room["bounds"]["width"]) for room in floor["rooms"]] for floor in house["floors"]]
        for row in rows:
            self.assertAlmostEqual(sum(width for _, width in row), house["floorplan"]["width"], places=2)
        return rows

    def place_in_house(self, room_id: str, item_id: str) -> float:
        """How far a thing stands from the left end of the house."""
        layout = get_room_layout(self.kernel, room_id)
        plan = get_building_floorplan(self.kernel, layout["bounds"]["building_id"])
        return round(layout["bounds"]["center_x"] + next(i["x"] for i in layout["items"] if i["id"] == item_id) - plan["min_x"], 2)

    def is_free(self, *rooms: str) -> bool:
        """Can one go through the door between two rooms?"""
        return door_between(*(get_room_layout(self.kernel, room) for room in rooms))[1]

    def furnish(self, room_id: str, model: str, x: float, z: float, y: float = 0.0, turn: float = 0.0) -> str:
        return place_catalog_item(self.kernel, room_id=room_id, model_id=model, x=x, y=y, z=z, rot_y=turn, auto_support=True, actor="deniz")["id"]

    def places(self, *rooms: str) -> dict[str, tuple[Any, ...]]:
        """Where everything stands in these rooms, or in the whole palace, whether somebody has chosen that place, and the room."""
        rooms = rooms or tuple(room.id for floor in self.kernel.list_children(self.palace) for room in self.kernel.list_children(floor.id))
        return {it["id"]: (it["x"], it["y"], it["z"], it["rot_y"], it["explicit_placement"], room)
                for room in rooms for it in get_room_layout(self.kernel, room)["items"]}

    def wrong(self, room_id: str) -> list[str]:
        """What must not stand where it stands."""
        layout = get_room_layout(self.kernel, room_id)
        return [f"{item['name']}: {problem}" for item, problem in misplaced({**layout, "items": [{**it, "_validate": True} for it in layout["items"]]})]


class Rooms(City):
    def test_a_new_room_stands_at_the_end_and_the_house_grows(self) -> None:
        sofa = self.furnish(self.main, "koltuk-ikili", 4.0, 2.0)
        made = self.build("oda", "  Toplantı   odası ", self.ground)
        self.assertEqual((made["kind"], made["name"], made["building_name"]), ("oda", "Toplantı odası", "saray"))
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0), ("Toplantı odası", 6.0)]])
        plan = get_building_floorplan(self.kernel, self.palace)
        self.assertEqual((plan["min_x"], plan["max_x"], plan["depth"]), (-9.0, 9.0, 8.8))  # in the middle of its plot
        self.assertEqual(self.place_in_house(self.main, sofa), 10.0)
        self.assertEqual([m["name"] for m in get_room_layout(self.kernel, made["room_id"])["masas"]], ["main"])
        self.build("oda", "Arşiv", self.ground)
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0), ("Toplantı odası", 6.0), ("Arşiv", 6.0)]])

    def test_the_other_floors_reach_to_the_new_end(self) -> None:
        upstairs = self.build("kat", "Üst oda", self.palace)["room_id"]
        by_the_wall = self.furnish(upstairs, "tablo-manzara", 5.95, 1.0, y=1.8, turn=270)
        sofa = self.furnish(upstairs, "koltuk-ikili", 3.0, 2.0)
        desk = get_room_layout(self.kernel, upstairs)["masas"][0]["id"]
        self.kernel.write_evrak(desk, "plan", "metin", owner="deniz")
        self.build("oda", "Yan oda", self.ground)
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0), ("Yan oda", 6.0)], [("Üst oda", 18.0)]])
        self.assertEqual(self.place_in_house(upstairs, sofa), 9.0)            # where it stood
        self.assertEqual(self.place_in_house(upstairs, by_the_wall), 17.95)   # on the wall, which has moved
        # There is a lot of room upstairs now, so one more room does not need more width
        self.build("oda", "Balkonlu oda", self.kernel.get_node(upstairs).parent_id or "")
        self.assertEqual(self.rows(self.palace)[1], [("Üst oda", 12.0), ("Balkonlu oda", 6.0)])
        self.assertEqual(self.place_in_house(upstairs, sofa), 9.0)
        self.assertEqual(self.place_in_house(upstairs, by_the_wall), 11.95)

    def test_what_stands_at_a_wall_goes_along_with_it(self) -> None:
        upper = self.build("kat", "Salon", self.palace)["room_id"]
        sofa, chair = self.furnish(upper, "koltuk-ikili", 5.3, 0.0, turn=270), self.furnish(upper, "koltuk-tekli", 4.2, 1.6, turn=180)
        table, lamp = self.furnish(upper, "masa-calisma-kucuk", 5.1, -2.5), self.furnish(upper, "lamba-masa", 5.2, -2.5)
        plant, far = self.furnish(upper, "bitki", -5.5, -3.9), self.furnish(upper, "koltuk-tekli", 1.0, 3.0)
        was = {item: self.place_in_house(upper, item) for item in (sofa, chair, table, lamp, plant, far)}
        self.build("oda", "Yan oda", self.ground)
        self.assertEqual(self.rows(self.palace)[1], [("Salon", 18.0)])
        for item in was:
            self.assertAlmostEqual(self.place_in_house(upper, item), was[item] + (0.0 if item in (plant, far) else 6.0), places=2)
        self.build("oda", "Küçük oda", str(self.kernel.get_node(upper).parent_id))
        self.assertEqual(self.rows(self.palace)[1], [("Salon", 12.0), ("Küçük oda", 6.0)])
        self.assertEqual({item: self.place_in_house(upper, item) for item in was}, was)

    def test_furniture_keeps_a_wall_away(self) -> None:
        self.build("oda", "Yan oda", self.ground)
        upper = self.build("kat", "Salon", self.palace)
        shelves = [self.furnish(upper["room_id"], "raf-genis", x, -3.9) for x in (-7.0, -4.8, -2.6, -0.4, 1.8, 4.0, 6.2)]
        self.build("oda", "Küçük oda", upper["floor_id"])  # a wall full of shelves cannot get shorter, so the house grows
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0), ("Yan oda", 12.0)], [("Salon", 18.0), ("Küçük oda", 6.0)]])
        self.assertEqual(self.place_in_house(upper["room_id"], shelves[-1]), 15.2)
        for i in range(4):
            self.build("oda", f"Oda {i}", self.ground)
        full = self.build("kat", "Depo", self.palace)
        self.assertEqual(self.rows(self.palace)[2], [("Depo", 40.0)])
        for i in range(18):
            self.furnish(full["room_id"], "raf-genis", -18.7 + i * 2.2, -3.9)
        with self.assertRaisesRegex(KernelError, "“Depo” odasındaki eşyalar .* yeni bir kat"):
            self.build("oda", "Kiler", full["floor_id"])

    def test_every_wide_room_can_give_some_of_its_width(self) -> None:
        for i in range(4):
            self.build("oda", f"Oda {i}", self.ground)
        upper = self.build("kat", "Ofis", self.palace, bare=False)
        for name in ("Toplantı odası", "Arşiv", "Mutfak"):
            self.build("oda", name, upper["floor_id"], bare=False)
        self.assertEqual(self.rows(self.palace)[1], [("Ofis", 18.0), ("Toplantı odası", 6.0), ("Arşiv", 6.0), ("Mutfak", 6.0)])
        self.assertEqual(sum(width for _, width in self.rows(self.palace)[0]), 36.0)  # the house did not have to grow

    def test_rooms_of_the_command_line_leave_the_furniture_in_order_too(self) -> None:
        def room(name: str, desk: bool = True) -> str:
            return add_node(self.kernel, NodeType.ODA, name, owner="deniz", parent_id=self.ground, create_main_desk=desk).id
        sofa = self.furnish(self.main, "koltuk-ikili", -4.0, 2.0)
        archive = room("arsiv", desk=False)
        self.assertEqual((self.rows(self.palace), self.place_in_house(self.main, sofa)), ([[("ana-oda", 12.0), ("arsiv", 6.0)]], 2.0))
        self.assertEqual(get_room_layout(self.kernel, archive)["masas"], [])
        with self.assertRaisesRegex(KernelError, "zaten mevcut"):
            room("arsiv")
        self.assertEqual(remove_node(self.kernel, archive, actor="deniz")["nodes"], 1)
        self.assertEqual((self.rows(self.palace), self.place_in_house(self.main, sofa)), ([[("ana-oda", 12.0)]], 2.0))
        for i in range(9):  # more than the longest house has place for
            room(f"oda-{i}")
        self.assertEqual(len(self.rows(self.palace)[0]), 10)
        paper = add_node(self.kernel, NodeType.DOSYA, "rapor", owner="deniz", parent_id=get_room_layout(self.kernel, self.main)["masas"][0]["id"])
        self.assertEqual(remove_node(self.kernel, paper.id, actor="deniz")["nodes"], 1)

    def test_a_room_on_a_full_floor_leaves_nothing_in_the_walls(self) -> None:
        floor = self.build("bina", "Ofis", self.world["beylik"].id, bare=False)["floor_id"]
        with self.assertRaisesRegex(KernelError, "yeni bir kat ekleyebilirsiniz"):
            for name in ("Muhasebe", "Satış", "Yatak odası", "Toplantı odası", "Misafir odası", "Mutfak"):
                self.build("oda", name, floor, bare=False)

        def things() -> dict[str, dict[str, Any]]:
            rooms = self.kernel.list_children(floor, NodeType.ODA)
            return {room.id: get_room_layout(self.kernel, room.id) for room in rooms}
        before = things()
        added = add_node(self.kernel, NodeType.ODA, "Mutfak", owner="deniz", parent_id=floor)
        after = things()
        self.assertEqual({it["id"] for r in after for it in after[r]["items"]} - {it["id"] for r in before for it in before[r]["items"]},
                         {it["id"] for it in after[added.id]["items"]})
        for room_id, layout in after.items():
            self.assertLess(layout["bounds"]["width"], before.get(room_id, {"bounds": {"width": 6.0}})["bounds"]["width"])
            items = [{**it, "_validate": True} for it in layout["items"]]
            self.assertEqual([(it["name"], str(why)) for it, why in misplaced({**layout, "items": items})], [])
        self.assertTrue(all(self.is_free(*pair) for pair in pairwise(after)))

    def test_taking_back_restores_every_wall_and_thing(self) -> None:
        def city() -> Any:
            return [(b["floorplan"], b["floors"], b["street_door"]) for b in build_world_map(self.kernel)["world_map"]]
        upper = self.build("kat", "Toplantı odası", self.palace, bare=False)["floor_id"]
        for name, floor in (("Ofis", self.ground), ("Arşiv", self.ground), ("Kafe", upper), ("Misafir odası", upper), ("Depo", self.ground)):
            with self.subTest(name=name):
                was = city()
                made = self.build("oda", name, floor, bare=False)
                self.assertNotEqual(city(), was)
                if self.kernel.get_node(self.palace).metadata["street_door"] == was[0][2]:
                    self.take_back(made)
                    self.assertEqual(city(), was)
                    self.build("oda", name, floor, bare=False)

    def test_all_things_have_a_place_in_the_end(self) -> None:
        for i in range(4):
            self.build("oda", f"Oda {i}", self.ground)
        upper = self.build("kat", "Üst", self.palace)
        self.build("oda", "Üst iki", upper["floor_id"])
        rooms = [r for b in build_world_map(self.kernel)["world_map"] for f in b["floors"] for r in f["rooms"]]
        self.assertEqual(len(rooms), 7)
        for room in rooms:
            for item in get_room_layout(self.kernel, room["id"])["items"]:
                validate_item_placement(
                    self.kernel, item_kind=item["kind"], target_room_id=room["id"], x=item["x"], y=item["y"], z=item["z"],
                    rot_y=item["rot_y"], item_id=item["id"], support_id=item["support_id"])

    def test_a_house_has_an_end(self) -> None:
        names: list[str] = []
        with self.assertRaisesRegex(KernelError, "yer yok.*yeni bir kat"):
            for i in range(20):
                self.build("oda", f"Oda {i}", self.ground)
                names.append(f"Oda {i}")
        [row] = self.rows(self.palace)
        self.assertEqual(sum(width for _, width in row), 40.0)
        self.assertEqual([name for name, _ in row], ["ana-oda", *names])
        self.assertGreaterEqual(min(width for _, width in row), 4.0)

    def test_two_people_build_at_the_same_time(self) -> None:
        with ThreadPoolExecutor(4) as people:
            list(people.map(lambda i: (self.build("oda", f"Oda {i}", self.ground), self.kernel.release()), range(4)))
        [row] = self.rows(self.palace)
        self.assertEqual(sorted(name for name, _ in row), ["Oda 0", "Oda 1", "Oda 2", "Oda 3", "ana-oda"])
        self.assertEqual([width for _, width in row], [12.0, 6.0, 6.0, 6.0, 6.0])

    def test_names(self) -> None:
        for name, why in (("", "Bir ad yazın"), ("  ", "Bir ad yazın"), ("-_\u200b", "Bir ad yazın"), ("a/b", "işareti olamaz"), ("x" * 61, "en çok 60"),
                          ("Ana Oda", "Bu katta “Ana Oda” adında bir oda zaten var")):
            with self.subTest(name=name), self.assertRaisesRegex(KernelError, why):
                self.build("oda", name, self.ground)
        with self.assertRaisesRegex(KernelError, "Bu kat artık yok"):
            self.build("oda", "Oda", "kat-yok")
        with self.assertRaisesRegex(KernelError, "Bu bina artık yok"):
            self.build("kat", "Oda", self.ground)
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0)]])
        self.assertEqual(self.build("oda", " “Çay”\n\u202eodası \x00 ", self.ground)["name"], "“Çay” odası")


class Houses(City):
    def setUp(self) -> None:
        super().setUp()
        self.province = self.world["beylik"].id

    def test_a_floor_comes_with_its_first_room(self) -> None:
        for number in range(2, construction.MOST_FLOORS + 1):
            made = self.build("kat", "Ana oda", self.palace)  # the same name as downstairs
            self.assertEqual(self.kernel.get_node(made["floor_id"]).name, f"kat-{number}")
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0)]] + [[("Ana oda", 12.0)]] * (construction.MOST_FLOORS - 1))
        with self.assertRaisesRegex(KernelError, "en çok 6 katlı"):
            self.build("kat", "Çatı", self.palace)

    def test_new_buildings_are_furnished(self) -> None:
        for kind, rooms in (("bina", ["giris", "calisma-odasi"]), ("kafe", ["giris", "salon", "personel-ofisi"]),
                            ("kutuphane", ["okuma-salonu", "ozel-arsiv"])):
            with self.subTest(kind):
                made = self.build(kind, f"Yeni {kind}", self.province)
                [row] = self.rows(made["building_id"])
                self.assertEqual([name for name, _ in row], rooms)
                for room in self.kernel.list_nodes_by_type(NodeType.ODA, ancestor_id=made["building_id"]):
                    self.assertGreaterEqual(len(load_decor(self.kernel.root_dir)[room.id]), 3, room.name)
                self.assertEqual(self.kernel.get_node(made["room_id"]).name, rooms[0])
        self.assertEqual([b["name"] for b in build_world_map(self.kernel)["world_map"]],
                         ["saray", "Yeni bina", "Yeni kafe", "Yeni kutuphane"])

    def test_new_rooms_have_what_their_names_promise(self) -> None:
        def models(made: dict[str, Any]) -> set[str]:
            return {item["model_id"] for item in get_room_layout(self.kernel, made["room_id"])["items"]}
        self.assertTrue({"masa-toplanti", "gorev-panosu"} <= models(self.build("oda", "Toplantı odası", self.ground, bare=False)))
        self.assertIn("raf-genis", models(self.build("kat", "Arşiv", self.palace, bare=False)))
        self.assertEqual(len(models(self.build("oda", "Boş oda", self.ground))), 1)

    def test_who_may_come_in(self) -> None:
        made = self.build("kafe", "Kahve Durağı", self.province, access="invited", invited=["ayşe", " ", "ali"])
        profile = self.kernel.get_node(made["building_id"]).metadata["public_profile"]
        self.assertEqual((profile["title"], profile["access"], profile["invited_actors"]), ("Kahve Durağı", "invited", ["ayşe", "ali"]))
        with self.assertRaisesRegex(KernelError, "Kimlerin girebileceğini"):
            self.build("kafe", "Başka", self.province, access="herkes")

    def test_no_house_turns_into_a_cafe(self) -> None:
        house = self.build("bina", "Atölye", self.province)
        for kind in ("kafe", "kutuphane", "bina"):
            with self.subTest(kind), self.assertRaisesRegex(KernelError, "“atölye” adında bir bina zaten var"):
                self.build(kind, "atölye", self.province)
        self.assertNotIn("public_profile", self.kernel.get_node(house["building_id"]).metadata)
        with self.assertRaisesRegex(KernelError, "Bu bölge artık yok"):
            self.build("bina", "Ev", "")

    def test_the_first_house_of_an_empty_city(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            empty = DistraKernel(Path(tmp))
            self.addCleanup(empty.close)
            made = build(empty, "ilk-bina", "Bizim ofis", actor="egemen")
            city = build_world_map(empty)
            self.assertEqual([b["name"] for b in city["world_map"]], ["Bizim ofis"])
            self.assertEqual(city["sovereignty"], {"ulke": "turkiye", "arazi": "disk0", "beylik": "ana-beylik"})
            self.assertEqual(empty.get_node(made["room_id"]).name, "ana-oda")
            with self.assertRaisesRegex(KernelError, "artık bir bina var"):
                build(empty, "ilk-bina", "İkinci", actor="egemen")
            take_down(empty, made["undo"]["node_id"], actor="egemen", untouched=made["undo"]["untouched"])
            self.assertEqual(build_world_map(empty)["world_map"], [])
            build(empty, "ilk-bina", "Yeniden", actor="egemen")
            self.assertEqual([b["name"] for b in build_world_map(empty)["world_map"]], ["Yeniden"])
            self.assertEqual(len(empty.list_nodes_by_type(NodeType.ULKE)), 1)

    def test_what_a_window_says_about_a_house(self) -> None:
        cafe = self.build("kafe", "Kafe", self.province, access="invited", invited=["ayşe"])
        facts = construction.house_facts(self.kernel, cafe["building_id"], actor="deniz")
        self.assertEqual((facts["name"], facts["may_change"]), ("Kafe", True))
        self.assertEqual(facts["venue"], {"kind": "cafe", "access": "invited", "invited": ["ayşe"]})
        self.assertEqual([[room["name"] for room in floor["rooms"]] for floor in facts["floors"]], [["giris", "salon", "personel-ofisi"]])
        self.assertEqual(facts["inside"]["rooms"], 3)
        self.assertIsNone(construction.house_facts(self.kernel, self.palace, actor="deniz")["venue"])
        land = construction.building_land(self.kernel, actor="deniz")
        self.assertEqual([(place["id"], place["name"]) for place in land["lands"]], [(self.province, "disk0")])
        self.assertEqual(set(land["buildings"]), {self.palace, cafe["building_id"]})


class TakingDown(City):
    def snapshot(self) -> tuple[Any, ...]:
        layouts = {}
        for room in self.kernel.list_nodes_by_type(NodeType.ODA):
            items = sorted((i["id"], i["x"], i["y"], i["z"]) for i in get_room_layout(self.kernel, room.id)["items"])
            layouts[room.id] = items
        return self.rows(self.palace), layouts, load_decor(self.kernel.root_dir)

    def test_what_was_just_built_goes_without_a_trace(self) -> None:
        upper = self.build("kat", "Üst", self.palace)
        self.furnish(upper["room_id"], "tablo-manzara", 5.95, 1.0, y=1.8, turn=270)
        self.furnish(upper["room_id"], "koltuk-ikili", 3.0, 2.0)
        self.furnish(self.main, "koltuk-ikili", 4.0, 2.0)
        before = self.snapshot()
        for kind, parent in (("oda", self.ground), ("kat", self.palace), ("bina", self.world["beylik"].id), ("kafe", self.world["beylik"].id)):
            with self.subTest(kind):
                made = self.build(kind, "Yeni yer", parent, bare=False)
                self.take_back(made)
                self.assertEqual(self.snapshot(), before)
                self.assertFalse(self.kernel.has_node(made["room_id"]))
        first = self.build("oda", "Bir", self.ground)
        second = self.build("oda", "İki", self.ground)
        self.take_back(second)
        self.take_back(first)
        self.assertEqual(self.snapshot(), before)

    def test_only_what_is_still_empty_goes_silently(self) -> None:
        def desk(room_id: str) -> str:
            return get_room_layout(self.kernel, room_id)["masas"][0]["id"]

        def hire(room_id: str) -> None:
            self.kernel.save_staff_agent(name="ada", title="Yazar", model="m", masa_name="main", task_prompt="yaz",
                                         oda_path=self.kernel.format_path(room_id))

        made = {name: self.build("oda", name, self.ground) for name in ("Bitki", "Belge", "Personel", "Masa", "Ad", "Misafir")}
        self.furnish(made["Bitki"]["room_id"], "bitki", 2.0, 2.0)
        self.kernel.write_evrak(desk(made["Belge"]["room_id"]), "not", "metin", owner="deniz")
        hire(made["Personel"]["room_id"])
        self.kernel.rename_node(desk(made["Masa"]["room_id"]), "ayşe")
        rename(self.kernel, made["Ad"]["room_id"], "Ayşe'nin odası", actor="deniz")
        for name in ("Bitki", "Belge", "Personel", "Masa", "Ad"):
            with self.subTest(name), self.assertRaisesRegex(KernelError, "artık ilk kurulduğu gibi değil"):
                self.take_back(made[name])
        room = made["Misafir"]["room_id"]
        for person in ("deniz", "ayşe"):
            self.kernel.join_room(room, actor=person)
        with self.assertRaisesRegex(KernelError, "“Misafir” içinde başkaları var"):
            self.take_back(made["Misafir"])
        self.kernel.leave_room(room, "ayşe")
        self.assertEqual(self.take_back(made["Misafir"])["people"], ["deniz"])

    def test_everything_inside_goes_along(self) -> None:
        made = self.build("oda", "Yeni oda", self.ground)
        room = made["room_id"]
        desk = get_room_layout(self.kernel, room)["masas"][0]["id"]
        paper = self.kernel.write_evrak(desk, "not", "metin", owner="deniz")
        cabinet = self.kernel.create_node(NodeType.DOLAP, "dolap", owner="deniz", parent_id=room)
        binder = self.kernel.create_node(NodeType.KLASOR, "klasör", owner="deniz", parent_id=cabinet.id)
        self.kernel.write_evrak(self.kernel.create_node(NodeType.DOSYA, "dosya", owner="deniz", parent_id=binder.id).id, "eski", "x", owner="deniz")
        self.furnish(room, "bitki", 2.0, 2.0)
        board, other = self.furnish(room, "gorev-panosu", 0.0, -4.3, y=1.7), self.furnish(self.main, "gorev-panosu", 0.0, -4.3, y=1.7)
        for pano in (board, other):
            kart_ekle(self.kernel, pano, actor="deniz", baslik="Çay al")
        self.kernel.join_room(room, actor="bora", actor_kind="human", masa_name="main")
        self.kernel.join_room(room, actor="ada", actor_kind="agent", masa_name="main")
        self.kernel.save_staff_agent(name="ege", title="Yazar", model="m", oda_path=self.kernel.format_path(room), masa_name="main", task_prompt="yaz")
        inside = contents(self.kernel, room)
        self.assertEqual({key: inside[key] for key in ("rooms", "documents", "tasks", "furniture", "people", "staff")},
                         {"rooms": 1, "documents": 2, "tasks": 1, "furniture": 4, "people": ["bora"], "staff": ["ada", "ege"]})
        gone = take_down(self.kernel, room, actor="deniz")
        self.assertEqual((gone["name"], gone["staff"], gone["people"]), ("Yeni oda", ["ada", "ege"], ["bora"]))
        self.assertNotIn(room, load_decor(self.kernel.root_dir))
        self.assertEqual([kart_sayisi(self.kernel, [pano]) for pano in (board, other)], [0, 1])
        self.assertFalse((self.kernel.evrak_dir / f"{paper.id}.dat").exists())
        self.assertEqual(self.rows(self.palace), [[("ana-oda", 12.0)]])
        self.assertEqual(self.kernel.list_audit_log(limit=1)[0].action, "take_down")
        with self.assertRaisesRegex(KernelError, "Burası artık yok"):
            take_down(self.kernel, room, actor="deniz")

    def test_the_neighbour_gets_the_room_of_a_wide_one(self) -> None:
        second = self.build("oda", "İki", self.ground)
        chair = self.furnish(second["room_id"], "koltuk-tekli", 1.0, 2.0)
        self.assertEqual(self.place_in_house(second["room_id"], chair), 16.0)
        take_down(self.kernel, self.main, actor="deniz")
        self.assertEqual(self.rows(self.palace), [[("İki", 18.0)]])
        self.assertEqual(self.place_in_house(second["room_id"], chair), 16.0)

    def test_the_last_rooms(self) -> None:
        with self.assertRaisesRegex(KernelError, "binanın tek odası"):
            take_down(self.kernel, self.main, actor="deniz")
        upper = self.build("kat", "Üst", self.palace)
        gone = take_down(self.kernel, upper["room_id"], actor="deniz")  # the only one of its floor
        self.assertEqual(gone["name"], "Üst")
        self.assertFalse(self.kernel.has_node(upper["floor_id"]))
        take_down(self.kernel, self.palace, actor="deniz")
        self.assertEqual(build_world_map(self.kernel)["world_map"], [])


class StreetDoor(City):
    def door(self, house_id: str) -> tuple[str, float]:
        """Name of the room into which the street door opens, and where in its width."""
        house = next(b for b in build_world_map(self.kernel)["world_map"] if b["id"] == house_id)
        door = house["street_door"]
        return self.kernel.get_node(door["room"]).name, door["at"]

    def test_it_stays_where_it_is(self) -> None:
        self.assertEqual(self.door(self.palace), ("ana-oda", 0.5))
        made = self.build("oda", "Yeni", self.ground)
        self.assertEqual(self.door(self.palace), ("ana-oda", 0.5))
        rename(self.kernel, made["room_id"], "Giriş", actor="deniz")
        self.assertEqual(self.door(self.palace), ("ana-oda", 0.5))
        take_down(self.kernel, self.main, actor="deniz")  # with its room goes the door
        self.assertEqual(self.rows(self.palace), [[("Giriş", 18.0)]])
        self.build("oda", "Arka", self.ground)            # now the room is 12 m wide and the door still 9 m from its left wall
        self.assertEqual(self.door(self.palace), ("Giriş", 0.75))
        self.build("kat", "Üst", self.palace)
        for i in range(5):
            self.build("oda", f"Oda {i}", self.ground)    # in the end the room has to give some of its width
        self.assertEqual(self.rows(self.palace)[0][0], ("Giriş", 6.0))
        self.assertEqual(self.door(self.palace), ("Giriş", round(4.6 / 6.0, 5)))

    def test_between_two_rooms(self) -> None:
        self.kernel.create_node(NodeType.ODA, "yan-oda", owner="deniz", parent_id=self.ground)
        self.build("oda", "Yeni", self.ground)
        self.assertEqual(self.door(self.palace), ("yan-oda", 0.0))

    def test_new_buildings(self) -> None:
        for kind, first in (("bina", "giris"), ("kafe", "giris"), ("kutuphane", "okuma-salonu")):
            made = self.build(kind, kind, self.world["beylik"].id)
            rename(self.kernel, made["room_id"], "Karşılama", actor="deniz")
            self.assertEqual(self.door(made["building_id"]), ("Karşılama", 0.5), first)


class Doors(City):
    """Between two rooms: a door does not move without need, and one can always go through it."""

    def doors(self) -> list[float | None]:
        """Metres from the front to the door in the left wall of every room of the palace, as the map tells them."""
        house = next(b for b in build_world_map(self.kernel)["world_map"] if b["id"] == self.palace)
        return [room.get("door") for floor in house["floors"] for room in floor["rooms"]]

    def fill_wall(self) -> list[str]:
        """Shelves along the whole right wall of the first room."""
        half_w = get_room_layout(self.kernel, self.main)["bounds"]["half_w"]
        return [self.furnish(self.main, "raf", half_w - 0.4, z, turn=270.0) for z in (-3.6, -2.4, -1.2, 0.0, 1.2, 2.4, 3.6)]

    def test_where_a_door_goes(self) -> None:
        self.assertEqual(find_door(8.8, [], []), (1.3, True))
        self.assertEqual(find_door(8.8, [], [], kept=2.5), (2.5, True))
        self.assertEqual(find_door(8.8, [], [], kept=2.4), (1.3, True), "not a place for a door")
        chest = (-0.7, -0.2, 2.5, 3.5)
        self.assertEqual(find_door(8.8, [chest], [], kept=1.7), (2.9, True))
        self.assertEqual(find_door(8.8, [(-1.3, -0.79, 2.5, 3.5)], []), (1.3, True), "beside the way through it")
        self.assertEqual(find_door(8.8, [], [(0.05, 0.1, 2.0, 2.35)]), (1.3, True))
        self.assertEqual(find_door(8.8, [], [(0.05, 0.1, 2.0, 2.4)]), (3.3, True), "a picture where its frame is")
        self.assertEqual(find_door(8.8, [(-0.7, -0.2, -4.4, 4.4)], []), (1.3, False))

    def test_it_moves_only_when_something_is_put_into_it(self) -> None:
        self.build("oda", "Depo", self.ground)
        self.assertEqual(self.doors(), [None, 1.3])
        half_w = get_room_layout(self.kernel, self.main)["bounds"]["half_w"]
        beside = self.furnish(self.main, "bitki", half_w - 0.5, 4.4 - 1.3 - 0.625 - 0.25)
        self.assertEqual(self.doors(), [None, 1.3])
        chest = self.furnish(self.main, "raf", half_w - 0.4, 3.1, turn=270.0)
        moved = self.doors()[1]
        self.assertGreater(moved, 2.5)
        remove_decor(self.kernel, chest, actor="deniz")
        remove_decor(self.kernel, beside, actor="deniz")
        self.assertEqual(self.doors(), [None, moved], "it does not jump back when the thing is gone")

    def test_a_new_room_gets_a_door_through_which_one_can_go(self) -> None:
        shelves = self.fill_wall()
        before = self.places()
        made = self.build("oda", "Depo", self.ground, bare=False)
        self.assertTrue(self.is_free(self.main, made["room_id"]))
        aside = made["undo"]["aside"]
        self.assertTrue({thing["id"] for thing in aside} < {*shelves}, "only what is in the way moves")
        self.take_back(made)
        self.assertEqual(self.places(), before)

    def test_nobody_fetches_back_what_others_have_moved(self) -> None:
        self.fill_wall()
        made = self.build("oda", "Depo", self.ground)
        first = made["undo"]["aside"][0]
        move_item(self.kernel, item_kind="decor", item_id=first["id"], target_room_id=self.main, x=-2.0, y=0.0, z=-1.0, actor="ayse")
        self.take_back(made)
        there = next(it for it in get_room_layout(self.kernel, self.main)["items"] if it["id"] == first["id"])
        self.assertEqual((there["x"], there["z"]), (-2.0, -1.0))

    def test_the_first_stairs_get_a_way_too(self) -> None:
        shelves = self.fill_wall()
        before = self.places()
        made = self.build("kat", "Üst oda", self.palace)
        half_w = get_room_layout(self.kernel, self.main)["bounds"]["half_w"]
        stairs = [it for it in get_room_layout(self.kernel, self.main)["items"]
                  if it["id"] in shelves and it["x"] > half_w - 1.0 and it["z"] + 0.55 > 4.4 - 1.4]
        self.assertEqual(stairs, [])
        self.take_back(made)
        self.assertEqual(self.places(), before)

    def test_a_room_without_a_place_for_a_door_says_so(self) -> None:
        before = self.places()
        for kind, parent, says in (("oda", self.ground, "yer bırakmıyor"), ("kat", self.palace, "merdivenin kapısına")):
            with self.subTest(kind), mock.patch.object(construction, "make_way", side_effect=NoWay("ana-oda")):
                with self.assertRaisesRegex(KernelError, f"“ana-oda” odasındaki eşyalar .*{says}"):
                    self.build(kind, "Yeni", parent)
        self.assertEqual((self.places(), len(self.rows(self.palace)[0])), (before, 1))

    def test_rooms_that_one_may_not_see_are_told_as_walls_with_locked_doors(self) -> None:
        cafe = self.build("kafe", "Köşe", self.world["beylik"].id)["building_id"]
        self.kernel.strict_acl = True

        def ground(actor: str) -> dict[str, Any]:
            return next(b for b in build_world_map(self.kernel, actor=actor)["world_map"] if b["id"] == cafe)["floors"][0]
        host, guest = ground("deniz"), ground("yabancı")
        *seen, office = host["rooms"]
        self.assertEqual((office["name"], "closed" in host), ("personel-ofisi", False))
        self.assertEqual([(room["name"], room["bounds"], room.get("door")) for room in guest["rooms"]],
                         [(room["name"], room["bounds"], room.get("door")) for room in seen])
        middle, half = office["bounds"]["center_x"], office["bounds"]["half_w"]
        self.assertEqual(guest["closed"], [[middle - half, middle + half, office["door"]]])


class PulledWalls(City):
    """The outer walls of a house, as one pulls them at its corners, and what comes after that."""

    def pull(self, **by: float) -> None:
        pull_walls(self.kernel, self.palace, by, actor="deniz")

    def walls(self) -> list[float]:
        plan = get_building_floorplan(self.kernel, self.palace)
        return [plan[wall] for wall in ("min_x", "max_x", "min_z", "max_z")]

    def test_nothing_ends_up_in_something_else_and_all_of_it_comes_back(self) -> None:
        desk = get_room_layout(self.kernel, self.main)["masas"][0]
        for x, z in ((-1.3, 0), (1.3, 0), (0, -0.9), (0, 0.9)):  # all around the desk, which nobody has placed
            self.furnish(self.main, "bitki", desk["x"] + x, desk["z"] + z)
        before, walls = self.places(self.main), self.walls()
        for wall, out in (("min_x", -1), ("max_x", 1), ("min_z", -1), ("max_z", 1)):
            for metres in (0.5, 1, 3):
                with self.subTest(wall=wall, metres=metres):
                    self.pull(**{wall: out * metres})
                    self.assertEqual(self.wrong(self.main), [])
                    self.pull(**{wall: -out * metres})
                    self.assertEqual((self.places(self.main), self.walls()), (before, walls))

    def test_what_had_to_stay_belongs_to_the_city_again_when_the_walls_are_back(self) -> None:
        desk = get_room_layout(self.kernel, self.main)["masas"][0]
        self.furnish(self.main, "bitki", desk["x"], desk["z"] + 0.9)  # there the desk would stand in a room that is a little deeper
        first = self.places(self.main), self.walls()
        steps = [first]
        for by in ({"max_z": 1.5}, {"max_z": 1.5}, {"min_x": -1.0}):
            self.pull(**by)
            steps.append((self.places(self.main), self.walls()))
            self.assertEqual(self.wrong(self.main), [])
        self.assertEqual([(places[desk["id"]][2], places[desk["id"]][4]) for places, _ in steps],
                         [(-1.4, False), (-2.15, False), (-2.9, False), (-2.9, False)])
        for by, before in zip(({"min_x": 1.0}, {"max_z": -1.5}, {"max_z": -1.5}), reversed(steps[:-1]), strict=True):
            self.pull(**by)
            self.assertEqual((self.places(self.main), self.walls()), before)
        self.pull(max_z=-1.0)
        self.assertEqual(self.places(self.main)[desk["id"]][2], -1.4, "it finds its place in a smaller room as it did before")

    def test_a_desk_that_had_to_stay_keeps_no_room_wide(self) -> None:
        desk = get_room_layout(self.kernel, self.main)["masas"][0]
        self.furnish(self.main, "bitki", desk["x"], desk["z"] + 0.9)
        first = self.places(self.main), self.walls()
        floor = self.build("kat", "Üst", self.palace)
        above = self.build("oda", "Depo", floor["floor_id"])
        self.assertEqual(self.walls()[:2], [-9.0, 9.0])
        self.pull(max_z=1.5)
        self.pull(max_z=-1.5)
        self.take_back(above)
        self.take_back(floor)
        self.assertEqual((self.places(self.main), self.walls()), first)

    def test_a_desk_that_had_to_stay_can_be_moved_and_put_back(self) -> None:
        desk = get_room_layout(self.kernel, self.main)["masas"][0]["id"]
        self.furnish(self.main, "bitki", 0.0, -0.5)
        first = self.places(self.main)
        self.pull(max_z=1.5)
        x, _, z, rot_y, *_ = (kept := self.places(self.main))[desk]
        move_item(self.kernel, item_kind="masa", item_id=desk, target_room_id=self.main, x=-3.0, y=0.0, z=2.0, actor="deniz")
        self.assertTrue(self.places(self.main)[desk][4])
        move_item(self.kernel, item_kind="masa", item_id=desk, target_room_id=self.main, x=x, y=0.0, z=z, rot_y=rot_y, laid_out=True, actor="deniz")
        self.assertEqual(self.places(self.main), kept)
        self.pull(max_z=-1.5)
        self.assertEqual(self.places(self.main), first)

    def test_a_cabinet_finds_its_place_among_the_things_as_they_stand_then(self) -> None:
        desk = get_room_layout(self.kernel, self.main)["masas"][0]["id"]
        move_item(self.kernel, item_kind="masa", item_id=desk, target_room_id=self.main, x=1.4, y=0.0, z=-2.7, actor="deniz")
        self.furnish(self.main, "bitki", 3.6, -3.9)  # there the cabinet would go if the desk were in its way
        before = self.places(self.main)
        self.pull(max_z=1.0)
        self.pull(max_z=-1.0)  # the desk is only in its way as long as it is not carried along, too
        self.assertEqual((self.places(self.main), self.wrong(self.main)), (before, []))

    def test_what_stood_wrong_before_keeps_no_wall_away(self) -> None:
        plant = self.furnish(self.main, "bitki", 3.0, 0.0)
        with decor_changes(self.kernel) as decor:
            decor[self.main][0].update(x=0.0, z=-1.4)
        self.assertEqual(len(self.wrong(self.main)), 2, "the plant stands in the desk")
        self.pull(max_z=1.0)
        self.pull(max_z=-1.0)
        self.assertEqual(self.places(self.main)[plant][:3], (0.0, 0.0, -1.4))
        self.furnish(self.main, "bitki", 3.0, 3.9)
        with self.assertRaisesRegex(KernelError, "duvar"):
            self.pull(max_z=-1.0)

    def test_a_new_room_below_brings_no_desk_into_other_things(self) -> None:
        upper = self.build("kat", "Üst", self.palace)["room_id"]
        desk = get_room_layout(self.kernel, upper)["masas"][0]
        self.furnish(upper, "bitki", desk["x"] + 3.0, desk["z"])  # there is the middle when the house has grown by six metres
        before = self.places(upper)
        made = self.build("oda", "Depo", self.ground)
        self.assertEqual([row[-1][1] for row in self.rows(self.palace)], [6.0, 18.0])
        self.assertEqual(self.wrong(upper), [])
        self.take_back(made)
        self.assertEqual(self.places(upper), before)

    def test_a_house_goes_back_to_where_it_stood(self) -> None:
        first = self.walls()
        self.pull(max_x=2.0)
        one_wall = self.walls()
        floor = self.build("kat", "Üst", self.palace)
        two_floors = self.walls()
        room = self.build("oda", "Depo", self.ground)
        self.assertNotEqual(self.walls()[0], one_wall[0], "a house that gets wider stands in the middle of its plot")
        self.take_back(room)
        self.assertEqual(self.walls(), two_floors)
        self.take_back(floor)
        self.assertEqual(self.walls(), one_wall)
        self.pull(max_x=-2.0)
        self.assertEqual(self.walls(), first)

    def test_what_others_have_pulled_in_the_meantime_stays(self) -> None:
        self.pull(max_z=1.0)
        made = self.build("oda", "Depo", self.ground)
        self.pull(min_x=-0.5, min_z=-2.0)  # somebody else
        self.take_back(made)
        self.pull(max_z=-1.0)
        self.assertEqual(self.walls(), [-6.5, 5.834, -6.4, 4.4])  # the two rooms had shared the half metre on the left

    def test_a_pull_that_is_sent_again_is_done_once(self) -> None:
        for request_id in ("a", "a", "b", "a", "b"):
            pull_walls(self.kernel, self.palace, {"max_z": 0.5}, actor="deniz", request_id=request_id)
        self.assertEqual(self.walls(), [-6.0, 6.0, -4.4, 5.4])
        self.pull(max_z=0.5)
        self.pull(max_z=0.5)
        self.assertEqual(self.walls()[3], 6.4, "without an id every request counts")

    def test_a_room_whose_width_others_need_by_now_leaves_the_house_where_it_is(self) -> None:
        floor = self.build("kat", "Üst", self.palace)
        above = self.build("oda", "Depo", floor["floor_id"])
        below = self.build("oda", "Ofis", self.ground)  # somebody else; it is as wide as the other room has made the house
        self.assertEqual((self.walls()[:2], above["undo"]["moved"]), ([-9.0, 9.0], -3.0))
        for made in (above, below, floor):
            self.take_back(made)
            self.assertEqual(self.walls()[:2], [-9.0, 9.0])

    def test_a_house_stays_on_its_plot_when_floors_come_and_go(self) -> None:
        def on_its_plot() -> bool:
            floors = len(self.kernel.list_children(self.palace, NodeType.KAT))
            return beyond_plot(*self.walls()[:2], floors) is None

        for away in (lambda floor: take_down(self.kernel, floor["floor_id"], actor="deniz"), lambda floor: remove_node(self.kernel, floor["floor_id"], actor="deniz"),
                     lambda floor: take_down(self.kernel, floor["room_id"], actor="deniz")):
            floor = self.build("kat", "Üst", self.palace)
            self.pull(max_x=6.0)  # with its stairs the house has a wider plot
            away(floor)
            self.assertEqual((on_its_plot(), self.walls()), (True, [-9.0, 9.0, -4.4, 4.4]))
            self.pull(min_x=3.0, max_x=-3.0)
        self.pull(max_x=5.5)
        self.pull(min_x=5.5)  # now the stairs would stand beyond the plot
        self.assertTrue(on_its_plot())
        add_node(self.kernel, NodeType.KAT, "kat-2", owner="deniz", parent_id=self.palace)
        self.assertTrue(on_its_plot())

    def test_a_house_that_stands_beyond_its_plot_may_get_deeper(self) -> None:
        self.kernel.update_node_metadata(self.palace, {"floorplan": {"min_x": -6.0, "max_x": 12.0, "min_z": -4.4, "max_z": 4.4}}, actor="deniz")
        self.pull(max_z=1.0)
        self.assertEqual(self.walls(), [-6.0, 12.0, -4.4, 5.4])
        with self.assertRaisesRegex(KernelError, "sağ tarafta arsasının dışına"):
            self.pull(min_x=1.0)

    def test_a_house_does_not_leave_its_plot_to_go_back(self) -> None:
        made = self.build("oda", "Depo", self.ground)
        self.assertEqual(made["undo"]["moved"], -3.0)
        take_down(self.kernel, actor="deniz", **(made["undo"] | {"moved": -30.0}))
        self.assertEqual(self.walls()[:2], [-6.0, 6.0])


class PulledInThePage(City):
    """`placement.js` shows before one lets go what moves aside for a wall, or that something has no place."""

    def ask_the_page(self, node: str, pulls: list[tuple[str, dict[str, float]]]) -> list[list[dict[str, Any]]]:
        with tempfile.TemporaryDirectory() as tmp:
            page = Path(tmp) / "world3d"
            shutil.copytree(ROOT / "distra" / "web" / "js" / "world3d", page)
            (page / "package.json").write_text('{"type": "module"}', encoding="utf-8")  # tells every version of node what these files are
            run = subprocess.run([node, "--input-type=module", "-e", PAGE, page.as_uri()], input=json.dumps(build_world_map(self.kernel) | {"pulls": pulls}),
                                 capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(run.returncode, 0, run.stderr)
        return json.loads(run.stdout)

    def test_the_city_accepts_what_the_page_shows_as_possible(self) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed")
        pulls = []
        for kind in ("bina", "kafe"):
            house = self.build(kind, kind, self.world["beylik"].id, bare=False)["building_id"]
            walls = {wall: get_building_floorplan(self.kernel, house)[wall] for wall in ("min_x", "max_x", "min_z", "max_z")}
            pulls += [(house, walls | {wall: walls[wall] + metres}) for wall in walls for metres in (-2, -1, 1, 2)]

        class TakeBack(Exception):
            pass

        possible = 0
        for (house, plan), moves in zip(pulls, self.ask_the_page(node, pulls), strict=True):
            if any(move["to"] is None for move in moves):
                continue
            possible += 1
            before = get_building_floorplan(self.kernel, house)
            with self.subTest(house=self.kernel.get_node(house).name, plan=plan), contextlib.suppress(TakeBack), all_or_nothing(self.kernel):
                for move in moves:
                    it, to = move["it"], move["to"]
                    move_item(self.kernel, item_kind=it["kind"], item_id=it["id"], target_room_id=move["room"], x=to["x"], y=it["y"], z=to["z"], rot_y=it["rot_y"], actor="deniz")
                pull_walls(self.kernel, house, {wall: plan[wall] - before[wall] for wall in plan}, actor="deniz")
                raise TakeBack
        self.assertGreater(possible, len(pulls) / 2)


class Names(City):
    def test_a_new_name_goes_everywhere(self) -> None:
        cafe = self.build("kafe", "Eski kafe", self.world["beylik"].id)
        self.kernel.save_staff_agent(name="ada", title="Garson", model="m", masa_name="main", task_prompt="x",
                                     oda_path=self.kernel.format_path(cafe["room_id"]))
        self.assertEqual(rename(self.kernel, cafe["building_id"], "Yeni kafe", actor="deniz")["old_name"], "Eski kafe")
        self.assertEqual(self.kernel.get_node(cafe["building_id"]).metadata["public_profile"]["title"], "Yeni kafe")
        rename(self.kernel, cafe["room_id"], "Karşılama", actor="deniz")
        self.assertEqual(self.kernel.resolve_path(self.kernel.get_staff_agent("ada").oda_path).id, cafe["room_id"])

    def test_names_that_are_taken(self) -> None:
        made = self.build("oda", "Yeni oda", self.ground)
        with self.assertRaisesRegex(KernelError, "“ana oda” adı burada zaten"):
            rename(self.kernel, made["room_id"], "ana oda", actor="deniz")
        rename(self.kernel, made["room_id"], "yeni-oda", actor="deniz")  # its own name may change its form
        with self.assertRaisesRegex(KernelError, "Burası artık yok"):
            rename(self.kernel, "yok", "Ad", actor="deniz")


class Desks(City):
    """Desks that come into a room or leave it: the others that nobody has placed find their place anew."""

    def carry(self, desk: dict[str, Any], room_id: str, **more: Any) -> None:
        move_item(self.kernel, item_kind="masa", item_id=desk["id"], target_room_id=room_id, **{"x": desk["x"], "y": 0.0, "z": desk["z"], **more}, actor="deniz")

    def test_one_that_was_carried_away_comes_back_between_the_others(self) -> None:
        there = self.build("oda", "Arşiv", self.ground)["room_id"]
        by_hand = add_node(self.kernel, NodeType.MASA, "masa-1", owner="deniz", parent_id=self.main).id
        add_node(self.kernel, NodeType.MASA, "masa-2", owner="deniz", parent_id=self.main)
        for placed in (False, True):
            if placed:
                self.carry({"id": by_hand, "x": -4.0, "z": 2.5}, self.main)
            first = self.places()
            for desk in get_room_layout(self.kernel, self.main)["masas"]:
                with self.subTest(desk=desk["name"], placed=placed):
                    self.carry(desk, there, x=1.0, z=2.5)
                    self.assertEqual((self.wrong(self.main), self.wrong(there)), ([], []))
                    self.carry(desk, self.main, name=desk["name"], laid_out=not desk["explicit_placement"])
                    self.assertEqual(self.places(), first)

    def test_the_staff_get_no_desk_in_the_furniture(self) -> None:
        """However it comes: from the page, an agent, the command line or the example."""
        [main] = get_room_layout(self.kernel, self.main)["masas"]
        self.furnish(self.main, "bitki", main["x"] + 1.6, main["z"])  # there a second desk would stand
        rooms = [self.build("oda", name, self.ground, bare=False)["room_id"] for name in ("Kütüphane", "Mutfak", "Küçük kütüphane")]
        paths = [self.kernel.format_path(room) for room in rooms]
        crew.save(RoomRealtimeHub(), self.kernel, by="deniz", name="yazman", title="Yazman", task="Not tut.",
                  room=self.kernel.get_node(rooms[0]), desk_name="yazman-masasi")
        DistraMCPServer(self.kernel)._call_tool(  # noqa: SLF001
            "distra_join_room", {"oda_path": paths[1], "actor": "ajan", "masa_name": "ajan-masasi", "create_masa": True})
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli_main(["--root", str(self.kernel.root_dir), "--actor", "ece", "join", paths[2], "--masa", "ece-masasi", "--create-masa"]), 0)
        run_demo_agent(self.kernel)
        for room, path in zip((*rooms, self.main), (*paths, "main"), strict=True):
            with self.subTest(room=path):
                self.assertEqual((self.wrong(room), len(get_room_layout(self.kernel, room)["masas"])), ([], 2))

    def test_a_room_or_a_floor_that_moves_stays_furnished(self) -> None:
        """As with `distra mv`: the walls make room for it and close the gap that it leaves, and nothing stands in a wall."""
        self.build("oda", "Kütüphane", self.ground, bare=False)
        office = self.build("oda", "Ofis", self.ground)["room_id"]
        for z in (-3.1, -1.0, 1.05, 3.1):  # all along the wall in which it gets a door
            self.furnish(office, "raf-genis", 2.5, z, turn=270.0)
        house = self.build("bina", "Depo", self.world["beylik"].id, bare=False)["building_id"]
        floor = self.build("kat", "Toplantı", house, bare=False)["floor_id"]
        self.kernel.save_staff_agent(name="ada", title="Yazar", model="m", task_prompt="Yaz.", masa_name="main", oda_path=self.kernel.format_path(office))

        def rows(house_id: str) -> list[list[tuple[str, float]]]:
            """Names and widths of the rooms, and all things stand well and let people pass, and the staff know their room."""
            self.assertEqual(self.kernel.resolve_path(self.kernel.get_staff_agent("ada").oda_path).id, office)
            for level in self.kernel.list_children(house_id, NodeType.KAT):
                rooms = [room.id for room in self.kernel.list_children(level.id, NodeType.ODA)]
                self.assertEqual([self.wrong(room) for room in rooms], [[] for _ in rooms])
                self.assertTrue(all(self.is_free(*pair) for pair in pairwise(rooms)))
            return self.rows(house_id)

        def things() -> set[str]:
            return {it["id"] for room in self.kernel.list_nodes_by_type(NodeType.ODA) for it in get_room_layout(self.kernel, room.id)["items"]}
        at_first = things()
        self.assertEqual((rows(self.palace)[0][-1], rows(house)[1]), (("Ofis", 6.0), [("Toplantı", 12.0)]))
        move_node(self.kernel, office, floor, actor="deniz")
        self.assertEqual((rows(self.palace), rows(house)[1]), ([[("ana-oda", 12.0), ("Kütüphane", 6.0)]], [("Toplantı", 12.0), ("Ofis", 6.0)]))
        move_node(self.kernel, office, self.kernel.list_children(house, NodeType.KAT)[0].id, actor="deniz")
        [ground, [(_, wide)]] = rows(house)
        self.assertEqual((len(ground), ground[-1]), (3, ("Ofis", 6.0)), "one does not walk through it to the rooms that were there")
        move_node(self.kernel, floor, self.palace, actor="deniz")
        self.assertEqual((rows(self.palace), rows(house)), ([[("ana-oda", 12.0), ("Kütüphane", wide - 12)], [("Toplantı", wide)]], [ground]))
        self.assertGreater(wide, 18.0, "the palace has become as wide as the floor that has come")
        for what in (office, floor):
            with self.assertRaisesRegex(OntologyError, "'beylik' içine konulamaz"):
                move_node(self.kernel, what, self.world["beylik"].id, actor="deniz")
        self.assertEqual(things(), at_first)

    def test_a_table_rather_gets_in_the_way_than_into_a_wall(self) -> None:
        """If a room gets so narrow that there is no place where one can still get at everything."""
        room = self.build("kat", "Toplantı", self.palace)["room_id"]
        update_building_floorplan(self.kernel, self.palace, actor="deniz", min_x=-12.0, max_x=12.0, min_z=-4.4, max_z=4.4)
        [table] = get_room_layout(self.kernel, room)["masas"]
        move_item(self.kernel, item_kind="masa", item_id=table["id"], target_room_id=room, x=0.0, y=0.0, z=-1.0, rot_y=0.0, actor="deniz")
        shelf = self.furnish(room, "raf-genis", 11.5, 2.0, turn=270.0)
        with mock.patch.object(furnishing._Floor, "open", return_value=False):
            move_node(self.kernel, room, self.ground, actor="deniz")
        now = get_room_layout(self.kernel, room)
        self.assertEqual((now["bounds"]["width"], self.wrong(room)), (6.0, []))
        self.assertEqual([it["x"] for it in now["items"] if it["id"] == shelf], [2.5], "it still leans against the same wall")

    def test_nothing_ends_up_in_something_else_when_one_comes(self) -> None:
        [main] = get_room_layout(self.kernel, self.main)["masas"]
        self.furnish(self.main, "bitki", main["x"] - 1.6, main["z"])  # there it would stand beside a second desk
        first = self.places()
        new = self.furnish(self.main, "masa-calisma-kucuk", 3.0, 2.0)
        self.assertEqual((self.wrong(self.main), self.places()[main["id"]]), ([], first[main["id"]]))
        remove_node(self.kernel, new, actor="deniz", only_empty=True)
        self.assertEqual(self.places(), first)
        self.assertEqual((self.kernel.get_node(main["id"]).metadata or {})["placement"].keys(), {"model_id", "material"}, "it is up to the city again")

    def test_nothing_ends_up_in_something_else_when_one_leaves(self) -> None:
        there = self.build("oda", "Arşiv", self.ground)["room_id"]
        self.furnish(self.main, "masa-calisma-kucuk", 3.0, 2.0)
        main, second = get_room_layout(self.kernel, self.main)["masas"]
        self.furnish(self.main, "bitki", main["x"] + 1.6, main["z"])  # there it would stand without the second desk
        first = self.places()
        self.carry(second, there, x=1.0, z=2.5)
        self.assertEqual((self.wrong(self.main), self.places()[main["id"]]), ([], first[main["id"]]))
        self.carry(second, self.main, name=second["name"])
        self.assertEqual(self.places(), first)

    def test_one_of_the_command_line_gets_a_free_place(self) -> None:
        [main] = get_room_layout(self.kernel, self.main)["masas"]
        for x in (-3.0, -1.5, 0.0, 1.5, 3.0):
            self.furnish(self.main, "bitki", x, 0.4)
        for kind in (NodeType.MASA, NodeType.MASA, NodeType.DOLAP):
            add_node(self.kernel, kind, f"yeni-{len(self.places())}", owner="deniz", parent_id=self.main)
            self.assertEqual(self.wrong(self.main), [])
        with self.assertRaisesRegex(ValueError, "Masa içinde masa olmaz"):
            add_node(self.kernel, NodeType.MASA, "yeni", owner="deniz", parent_id=main["id"])

    def on_the_desk(self, room_id: str, desk_id: str) -> tuple[float, float, float] | None:
        """Where the lamp stands, from the middle of the desk and as the desk is turned."""
        layout = get_room_layout(self.kernel, room_id)
        lamp = next((it for it in layout["items"] if it["model_id"] == "lamba-masa"), None)
        if lamp is None:
            return None
        desk = next(it for it in layout["masas"] if it["id"] == desk_id)
        self.assertEqual(lamp["support_id"], desk_id)
        turn = math.radians(desk["rot_y"])
        dx, dz = lamp["x"] - desk["x"], lamp["z"] - desk["z"]
        return (round(dx * math.cos(turn) - dz * math.sin(turn), 2), round(dx * math.sin(turn) + dz * math.cos(turn), 2),
                round(lamp["y"] - desk["height"], 2))

    def test_what_lies_on_a_desk_comes_along(self) -> None:
        there = self.build("oda", "Kütüphane", self.ground, bare=False)["room_id"]
        desk = self.kernel.create_node(NodeType.MASA, "yazı masası", owner="deniz", parent_id=self.main)
        move_item(self.kernel, item_kind="masa", item_id=desk.id, target_room_id=self.main, x=3.0, y=0.0, z=2.0, rot_y=90.0, actor="deniz")
        place_catalog_item(self.kernel, room_id=self.main, model_id="lamba-masa", x=3.1, z=2.3, support_id=desk.id, actor="deniz")
        was = self.on_the_desk(self.main, desk.id)
        self.assertIsNotNone(was)
        move_node(self.kernel, desk.id, there, actor="deniz")
        self.assertEqual((self.on_the_desk(self.main, desk.id), self.on_the_desk(there, desk.id)), (None, was))
        layout = get_room_layout(self.kernel, there)
        self.assertEqual([it["name"] for it, _ in misplaced({**layout, "items": [{**it, "_validate": it["surface"] != "tabletop"} for it in layout["items"]]})], [])
        papers = add_node(self.kernel, NodeType.KLASOR, "Defterler", owner="deniz", parent_id=desk.id)
        cabinet = self.kernel.create_node(NodeType.DOLAP, "dolap", owner="deniz", parent_id=self.main)
        self.assertEqual(move_node(self.kernel, papers.id, cabinet.id, actor="deniz").parent_id, cabinet.id)


class Rights(City):
    strict = True

    def test_who_may_not_change_a_place_moves_nothing_out_of_it_or_into_it(self) -> None:
        house = self.build("bina", "Atölye", self.world["beylik"].id)
        for who, where, role in (("ayşe", self.main, Role.ESYA_SAHIBI), ("bora", self.palace, Role.ESYA_SAHIBI), ("bora", self.main, Role.SAHIP),
                                 ("bora", house["building_id"], Role.SAHIP)):
            self.kernel.grant_access(where, who, role, by_actor="deniz")
        desk = get_room_layout(self.kernel, self.main)["masas"][0]["id"]
        for who, what, to in (("ayşe", desk, house["room_id"]), ("yabancı", desk, self.main), ("ayşe", self.main, house["floor_id"]),
                              ("yabancı", house["building_id"], self.world["beylik"].id),
                              ("bora", self.main, house["floor_id"]), ("bora", house["room_id"], self.ground)):  # one room is not the house
            with self.subTest(who), self.assertRaises(PermissionDeniedError):
                move_node(self.kernel, what, to, actor=who)
        self.kernel.grant_access(house["building_id"], "ayşe", Role.ESYA_SAHIBI, by_actor="deniz")
        self.assertEqual(move_node(self.kernel, desk, house["room_id"], actor="ayşe").parent_id, house["room_id"])

    def test_who_takes_their_own_desk_away_needs_no_right_to_the_others(self) -> None:
        there = self.build("bina", "Atölye", self.world["beylik"].id)["room_id"]
        self.kernel.grant_access(there, "ayşe", Role.ESYA_SAHIBI, by_actor="deniz")
        for how, take in (
            ("carried", lambda desk: move_item(self.kernel, item_kind="masa", item_id=desk, target_room_id=there, x=1.0, y=0.0, z=2.5, actor="ayşe")),
            ("deleted", lambda desk: remove_node(self.kernel, desk, actor="ayşe")),
        ):
            with self.subTest(how):
                own = self.furnish(self.main, "masa-calisma-kucuk", 3.0, 2.0)
                self.kernel.grant_access(own, "ayşe", Role.ESYA_SAHIBI, by_actor="deniz")
                main = next(desk for desk in get_room_layout(self.kernel, self.main)["masas"] if desk["id"] != own)
                plant = self.furnish(self.main, "bitki", main["x"] + 1.6, main["z"])  # there the other desk would stand now, so it stays
                take(own)
                self.assertEqual((self.places(self.main)[main["id"]][:3], self.wrong(self.main)), ((main["x"], 0.0, main["z"]), []))
                remove_decor(self.kernel, plant, actor="deniz")

    def test_a_province_belongs_to_its_masters_and_not_to_who_may_put_furniture_there(self) -> None:
        province = self.world["beylik"].id
        self.kernel.grant_access(self.world["arazi"].id, "ayşe", Role.ESYA_SAHIBI, by_actor="deniz")
        self.kernel.grant_access(province, "bora", Role.SAHIP, by_actor="deniz")
        for try_it in (lambda who: rename_node(self.kernel, province, "X", actor=who),
                       lambda who: remove_node(self.kernel, province, actor=who),
                       lambda who: remove_node(self.kernel, self.world["arazi"].id, actor=who),
                       lambda who: add_node(self.kernel, NodeType.BEYLIK, "X", owner=who, parent_id=self.world["arazi"].id)):
            with self.assertRaisesRegex(PermissionDeniedError, "yetkiniz yok"):
                try_it("ayşe")
        self.assertEqual(rename_node(self.kernel, province, "Bora ili", actor="bora").name, "Bora ili")
        self.assertGreater(remove_node(self.kernel, province, actor="bora")["nodes"], 3)

    def test_who_may_only_put_furniture_does_not_build(self) -> None:
        self.kernel.grant_access(self.palace, "ayşe", Role.ESYA_SAHIBI, by_actor="deniz")
        self.kernel.grant_access(self.palace, "bora", Role.SAHIP, by_actor="deniz")
        province = self.world["beylik"].id

        def widen(who: str) -> None:
            update_building_floorplan(self.kernel, self.palace, actor=who, min_x=-7.0, max_x=7.0, min_z=-4.4, max_z=4.4)

        for actor in ("ayşe", "yabancı"):
            for try_it in (lambda who: build(self.kernel, "oda", "X", actor=who, parent_id=self.ground),
                           lambda who: build(self.kernel, "kafe", "X", actor=who, parent_id=province),
                           lambda who: rename(self.kernel, self.main, "X", actor=who),
                           lambda who: take_down(self.kernel, self.palace, actor=who),
                           widen,
                           lambda who: add_node(self.kernel, NodeType.ODA, "X", owner=who, parent_id=self.ground),
                           lambda who: add_node(self.kernel, NodeType.KAT, "X", owner=who, parent_id=self.palace),
                           lambda who: add_node(self.kernel, NodeType.BINA, "X", owner=who, parent_id=province),
                           lambda who: rename_node(self.kernel, self.palace, "X", actor=who),
                           lambda who: remove_node(self.kernel, self.main, actor=who)):
                with self.subTest(actor), self.assertRaisesRegex(PermissionDeniedError, "yetkiniz yok"):
                    try_it(actor)
        paper = add_node(self.kernel, NodeType.DOSYA, "Not", owner="ayşe", parent_id=get_room_layout(self.kernel, self.main)["masas"][0]["id"])
        self.assertEqual(rename_node(self.kernel, paper.id, "Notlar", actor="ayşe").name, "Notlar")
        self.assertEqual(remove_node(self.kernel, paper.id, actor="ayşe")["nodes"], 1)
        made = build(self.kernel, "oda", "Bora'nın odası", actor="bora", parent_id=self.ground)
        self.assertEqual(self.rows(self.palace)[0][-1], ("Bora'nın odası", 6.0))
        with self.assertRaises(PermissionDeniedError):
            build(self.kernel, "bina", "X", actor="bora", parent_id=province)
        self.assertEqual(construction.building_land(self.kernel, actor="bora"), {"lands": [], "buildings": [self.palace]})
        self.assertFalse(construction.house_facts(self.kernel, self.palace, actor="ayşe")["may_change"])
        with self.assertRaises(PermissionDeniedError):
            construction.house_facts(self.kernel, self.palace, actor="yabancı")
        take_down(self.kernel, made["room_id"], actor="bora")
        widen("bora")


class OverHttp(City):
    def setUp(self) -> None:
        super().setUp()
        self.gui = DistraGUIServer(self.kernel, port=0, gui_token="")
        self.gui.start_background()
        self.addCleanup(self.gui.stop)
        self.base = f"http://127.0.0.1:{self.gui.port}/api/gui/"

    def ask(self, path: str, body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
        request = urllib.request.Request(self.base + path, data=None if body is None else json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request) as answer:
                return answer.status, json.loads(answer.read())
        except urllib.error.HTTPError as refused:
            return refused.code, json.loads(refused.read())

    def test_the_way_of_a_room(self) -> None:
        before = self.ask("state")[1]["layout_rev"]
        status, made = self.ask("layout/build", {"kind": "oda", "name": "Yeni oda", "parent_id": self.ground, "actor": "deniz"})
        self.assertEqual(status, 200)
        state = self.ask("state")[1]
        self.assertGreater(state["layout_rev"], before)
        self.assertEqual([r["name"] for r in state["world_map"][0]["floors"][0]["rooms"]], ["ana-oda", "Yeni oda"])
        self.assertEqual(self.ask("layout/rename", {"node_id": made["room_id"], "name": "Ofis", "actor": "deniz"})[1]["name"], "Ofis")
        status, answer = self.ask("layout/build", {"kind": "oda", "name": "ofis", "parent_id": self.ground, "actor": "deniz"})
        self.assertEqual((status, answer), (400, {"error": "Bu katta “ofis” adında bir oda zaten var."}))
        house = self.ask(f"layout/building?building_id={self.palace}&actor=deniz")[1]
        self.assertEqual([[room["name"] for room in floor["rooms"]] for floor in house["floors"]], [["ana-oda", "Ofis"]])
        self.assertEqual(len(self.ask("layout/land?actor=deniz")[1]["lands"]), 1)
        self.assertEqual(self.ask("layout/take-down", {"actor": "deniz", **made["undo"]})[0], 400)  # it has another name now
        self.assertEqual(self.ask("rename", {"node_id": made["room_id"], "new_name": "Yeni oda", "actor": "deniz"})[1]["name"], "Yeni oda")
        self.assertEqual(self.ask("layout/take-down", {"actor": "deniz", **made["undo"]})[0], 200)
        self.assertEqual(self.ask("layout/take-down", {"actor": "deniz", **made["undo"]}), (400, {"error": "Burası artık yok."}))
        self.assertEqual(self.ask("layout/building?building_id=yok&actor=deniz"), (400, {"error": "Bu bina artık yok."}))

    def test_walls_are_pulled_from_where_they_stand(self) -> None:
        def walls() -> list[float]:
            plan = self.ask("state")[1]["world_map"][0]["floorplan"]
            return [plan[wall] for wall in ("min_x", "max_x", "min_z", "max_z")]

        def pull(by: Any, **more: Any) -> int:
            return self.ask("layout/building/resize", {"building_id": self.palace, "actor": "deniz", "by": by, **more})[0]
        self.assertEqual(pull({"max_x": 2}), 200)
        made = self.ask("layout/build", {"kind": "oda", "name": "Yeni oda", "parent_id": self.ground, "actor": "deniz"})[1]
        self.assertEqual(self.ask("layout/take-down", {"actor": "deniz", **made["undo"]})[0], 200)
        self.assertEqual(walls(), [-6.0, 8.0, -4.4, 4.4])
        self.assertEqual(pull({"min_z": -1.5}), 200)
        self.assertEqual(pull({"min_x": 0, "max_x": -2}), 200)
        self.assertEqual(walls(), [-6.0, 6.0, -5.9, 4.4])
        self.assertEqual([pull(3), pull({"max_x": "nan"}), pull({"max_x": 100}), pull({"max_x": 1}, request_id=7)], [400] * 4)
        self.assertEqual(walls(), [-6.0, 6.0, -5.9, 4.4])
        self.assertEqual([pull({"max_z": 1}, request_id="x1"), pull({"max_z": 1}, request_id="x1")], [200, 200])  # its first answer got lost
        self.assertEqual(walls(), [-6.0, 6.0, -5.9, 5.4])

    def test_staff_leave_with_their_room(self) -> None:
        room = self.ask("layout/build", {"kind": "oda", "name": "Yeni oda", "parent_id": self.ground, "actor": "deniz"})[1]["room_id"]
        self.kernel.join_room(room, actor="ada", actor_kind="agent", masa_name="main")
        self.kernel.save_staff_agent(name="ada", title="Yazar", model="m", oda_path=self.kernel.format_path(room), masa_name="main", task_prompt="yaz")
        self.assertEqual(self.ask("layout/take-down", {"node_id": room, "actor": "deniz"})[1]["staff"], ["ada"])
        self.assertEqual(self.kernel.list_staff_agents(), [])

    def test_what_is_gone_in_the_meantime_is_told_in_words(self) -> None:
        self.assertEqual(self.ask("layout/item/place", {"room_id": "abc", "model_id": "bitki"}), (400, {"error": "Burası artık yok."}))
        self.assertEqual(self.ask("layout/furnish", {"room_id": "abc"}), (400, {"error": "Burası artık yok."}))
        self.assertEqual(self.ask("delete", {"node_id": "abc"}), (400, {"error": "Bu artık burada değil."}))
        there = {"target_room_id": self.main, "x": 0, "y": 0, "z": 0}
        for kind in ("masa", "decor"):
            status, answer = self.ask("layout/item/move", {"item_kind": kind, "item_id": "abc", **there})
            self.assertEqual((status, answer["error"].split(" artık")[1]), (400, " burada değil."))

    def test_somebody_else_sees_it_at_once(self) -> None:
        stream = urllib.request.urlopen(self.base + "realtime/world?viewer=deniz", timeout=20)
        self.addCleanup(stream.close)
        heard: list[dict[str, Any]] = []
        told = threading.Event()

        def listen() -> None:
            for line in stream:
                if line.startswith(b"data:"):
                    heard.append(json.loads(line[5:]))
                    if heard[-1].get("type") == "layout":
                        told.set()
                        return

        threading.Thread(target=listen, daemon=True).start()
        self.ask("layout/build", {"kind": "kat", "name": "Üst", "parent_id": self.palace, "actor": "deniz"})
        self.assertTrue(told.wait(10), heard)
        self.assertIsNone(heard[-1]["room_id"])  # the whole city


if __name__ == "__main__":
    unittest.main()
