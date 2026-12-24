"""Where buildings stand and how their floors lie: the same for everybody, on the server and in the browser."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from itertools import combinations
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.building_sites import STAIRS, place_buildings
from distra.kernel import DistraKernel
from distra.ontology import NodeType, Role
from distra.spatial_layout import (
    SpatialBoundsError,
    _map_floor,
    build_world_map,
    get_room_bounds,
    update_building_floorplan,
    validate_floorplan_resize,
)
from tests.test_world_realtime import WorldCase, call

BROWSER = """
import { readFileSync } from "node:fs";
const { planWorld } = await import(process.argv[1]);
const answer = JSON.parse(readFileSync(0, "utf8")).map((city) => {
  const plan = planWorld(city);
  return { sites: plan.buildings.map(b => [b.id, b.x, b.z]), river_z: plan.river.z, front_z: plan.frontZ };
});
console.log(JSON.stringify(answer));
"""


class City(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.k = DistraKernel(Path(tmp.name), strict_acl=True)
        self.addCleanup(self.k.close)
        self.world = self.k.bootstrap_world(egemen="egemen", arazi="marmara")

    def add(self, kind: NodeType, name: str, parent_id: str) -> str:
        return self.k.create_node(kind, name, owner="egemen", parent_id=parent_id).id

    def build(self, name: str, floors: tuple[int, ...] = (1,), plan: tuple[float, float, float, float] | None = None,
              beylik: str = "") -> str:
        """A building with so many rooms on each floor; plan: min_x, max_x, min_z, max_z."""
        building = self.add(NodeType.BINA, name, beylik or self.world["beylik"].id)
        for number, rooms in enumerate(floors):
            floor = self.add(NodeType.KAT, f"kat-{number}", building)
            for room in range(rooms):
                self.add(NodeType.ODA, f"oda-{room}", floor)
        if plan:
            keys = ("min_x", "max_x", "min_z", "max_z")
            self.k.update_node_metadata(building, {"floorplan": dict(zip(keys, plan, strict=True))}, actor="egemen", merge=True)
        return building

    def sites(self, actor: str | None = None) -> dict[str, dict[str, float]]:
        return {b["name"]: b["site"] for b in build_world_map(self.k, actor=actor)["world_map"]}


class Sites(City):
    def test_the_first_street(self) -> None:
        self.build("kafe")
        self.build("okul", floors=(6, 2))
        city = build_world_map(self.k)
        self.assertEqual([(b["name"], b["site"]) for b in city["world_map"]], [
            ("saray", {"x": -16.0, "z": 0.0}), ("kafe", {"x": 16.0, "z": 0.0}), ("okul", {"x": -52.0, "z": 0.0})])
        self.assertEqual(city["terrain"], {"river_z": -15, "front_z": 4.4})

    def test_a_new_building_leaves_the_others_where_they_are(self) -> None:
        self.build("m")
        before = self.sites()
        for name in ("a", "z"):  # by name they would stand in front of and behind the first
            self.build(name)
        self.assertEqual({name: site for name, site in self.sites().items() if name in before}, before)

    def test_who_sees_less_sees_it_at_the_same_place(self) -> None:
        for name, floors in (("a", (1,)), ("b", (7, 1)), ("c", (1,)), ("d", (2,))):
            building = self.build(name, floors, plan=(-20, 20, -20, 12) if name == "b" else None)
            if name in "cd":
                self.k.grant_access(building, "selin", Role.ZIYARETCI, by_actor="egemen")
        everything, selins = build_world_map(self.k), build_world_map(self.k, actor="selin")
        self.assertEqual([b["name"] for b in selins["world_map"]], ["c", "d"])
        self.assertEqual(everything["terrain"], {"river_z": -30, "front_z": 12.0})
        self.assertEqual({key: selins["terrain"][key] for key in ("river_z", "front_z")}, everything["terrain"])
        places = self.sites()
        self.assertEqual(self.sites("selin"), {name: places[name] for name in "cd"})

    def test_a_street_door_into_a_closed_room_does_not_say_which_room_it_is(self) -> None:
        house = self.build("kitaplik", floors=(2,))
        right = self.k.list_children(self.k.list_children(house, NodeType.KAT)[0].id, NodeType.ODA)[1]
        self.k.update_node_metadata(right.id, {"staff_only": True}, actor="egemen")
        self.k.grant_access(house, "selin", Role.ZIYARETCI, by_actor="egemen")

        def door(actor: str | None) -> dict[str, Any]:
            return next(b for b in build_world_map(self.k, actor=actor)["world_map"] if b["id"] == house)["street_door"]
        self.assertEqual(door(None)["room"], right.id)
        self.assertEqual(door("selin"), {"x": door(None)["x"]})

    def test_a_closed_house_shows_its_outside_and_nothing_else(self) -> None:
        tower = self.build("Gizli Kule", floors=(2, 1))
        self.k.grant_access(self.build("kahve"), "selin", Role.ZIYARETCI, by_actor="egemen")
        everything, selins = build_world_map(self.k), build_world_map(self.k, actor="selin")
        palace, closed = selins["terrain"]["closed"]
        host = next(b for b in everything["world_map"] if b["id"] == tower)
        self.assertEqual((palace["node_type"], closed["node_type"]), ("saray", "bina"))
        for key in ("site", "floorplan", "style", "look", "land_index"):
            self.assertEqual(closed[key], host[key])
        self.assertEqual([b["id"] for b in everything["world_map"]].index(tower), closed["index"])
        self.assertEqual(closed["street_door"], {"x": host["street_door"]["x"]})
        self.assertEqual(closed["floors"], [{"closed": [[-6.0, 0.0], [0.0, 6.0]]}, {"closed": [[-6.0, 6.0]]}])
        told = json.dumps(selins, ensure_ascii=False)
        for node in (n for kind in (NodeType.KAT, NodeType.ODA, NodeType.MASA, NodeType.DOLAP) for n in self.k.list_nodes_by_type(kind)):
            if tower in {above.id for above in self.k.get_ancestors(node.id)}:
                self.assertNotIn(node.id, told)
        self.assertNotIn(tower, told)
        self.assertNotIn("Gizli Kule", told)

    def test_a_closed_room_tells_where_its_doors_to_open_rooms_are(self) -> None:
        (floor,) = self.k.list_children(self.build("ev", floors=(4,)), NodeType.KAT)
        ids = [room.id for room in self.k.list_children(floor.id, NodeType.ODA)]

        def told(*shut: int) -> tuple[list[Any], list[Any]]:
            seen = _map_floor(self.k, floor, {}, {}, lambda room: ids.index(room) not in shut)
            return [room.get("door") for room in seen["rooms"]], [part[2:] for part in seen.get("closed", [])]
        (none, *doors), _ = told()
        self.assertEqual((none, [type(door) for door in doors]), (None, [float] * 3))
        for shut, beside in (((0,), [[]]), ((1,), [[doors[0]]]), ((3,), [[doors[2]]]), ((1, 2), [[doors[0]], []]), ((0, 1), [[], []])):
            with self.subTest(shut=shut):
                self.assertEqual(told(*shut), ([door for i, door in enumerate([None, *doors]) if i not in shut], beside))

    def test_a_house_looks_like_what_it_is_for_or_like_its_name(self) -> None:
        for name in ("Kahve Evi", "ÇOCUK KÜTÜPHANESİ", "ambar", "durak"):
            self.build(name)
        house = next(n for n in self.k.list_nodes_by_type(NodeType.BINA) if n.name == "durak")
        self.k.update_node_metadata(house.id, {"public_profile": {"kind": "library"}}, actor="egemen", merge=True)
        styles = [(b["name"], b["style"]) for b in build_world_map(self.k)["world_map"]]
        self.assertEqual(styles, [("saray", "saray"), ("Kahve Evi", "kafe"), ("ÇOCUK KÜTÜPHANESİ", "kutuphane"), ("ambar", "bina"), ("durak", "kutuphane")])

    def test_no_two_buildings_touch(self) -> None:
        for i in range(9):
            self.build(f"b{i}", floors=(1 + i % 4,) * (1 + i % 3), plan=(-6 - i, 5 + 0.7 * i, -5 - i, 5 + 2 * i))
        south = self.add(NodeType.ARAZI, "guney", self.world["ulke"].id)
        coast = self.add(NodeType.BEYLIK, "sahil", south)
        for i in range(4):
            self.build(f"s{i}", floors=(2, 2), plan=(-9, 9, -16, 16), beylik=coast)
        city = build_world_map(self.k)
        boxes = []
        for b in city["world_map"]:
            x, z, plan = b["site"]["x"], b["site"]["z"], b["floorplan"]
            right = STAIRS if len(b["floors"]) > 1 else 0.3
            boxes.append((x + plan["min_x"] - 0.3, x + plan["max_x"] + right, z + plan["min_z"] - 0.3, z + plan["max_z"] + 0.3))
        for (l1, r1, b1, f1), (l2, r2, b2, f2) in combinations(boxes, 2):
            self.assertTrue(r1 <= l2 or r2 <= l1 or f1 <= b2 or f2 <= b1)
        river = city["terrain"]["river_z"]
        self.assertTrue(all(back > river + 3.25 or front < river - 3.25 for _, _, back, front in boxes))

    def test_floors_lie_in_the_order_in_which_they_were_built(self) -> None:
        tower = self.add(NodeType.BINA, "kule", self.world["beylik"].id)
        names = ["zemin", "asma-kat", "kat-1"]
        rooms = [self.add(NodeType.ODA, "salon", self.add(NodeType.KAT, name, tower)) for name in names]
        shown = next(b for b in build_world_map(self.k)["world_map"] if b["id"] == tower)
        self.assertEqual([floor["name"] for floor in shown["floors"]], names)
        self.assertEqual([get_room_bounds(self.k, room)["floor_index"] for room in rooms], [0, 1, 2])
        self.assertEqual([node.name for node in self.k.list_children(tower)], names)


class SameInTheBrowser(City):
    """`layout.js` works out the places for hosts that do not send them."""

    def test_several_cities(self) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed")
        cities = [build_world_map(self.k)]
        for i, (floors, plan) in enumerate((
            ((1,), None), ((3, 2), None), ((1,), (-4.3, 9.1, -7.7, 6.2)), ((9,), None), ((2, 2, 2), (-14.9, 14.95, -12.0, 5.1)),
            ((1,), (-3, 3, -2.5, 2.5)), ((1, 1), (-20, 20, -16, 16)),
        )):
            self.build(f"bina-{9 - i}", floors, plan)
            cities.append(build_world_map(self.k))
        for land in ("ege", "bos", "karadeniz"):
            land_id = self.add(NodeType.ARAZI, land, self.world["ulke"].id)
            for beylik in ("b", "a") if land != "bos" else ():
                beylik_id = self.add(NodeType.BEYLIK, beylik, land_id)
                self.build(f"{land}-{beylik}-1", (2, 1), (-7, 8.2, -9, 13), beylik_id)
                self.build(f"{land}-{beylik}-2", (4,), None, beylik_id)
            cities.append(build_world_map(self.k))
        rest = [dict(b) for b in cities[-1]["world_map"] if b["land_index"] > 0]  # nothing stands in the first street
        cities.append({"world_map": rest, "terrain": place_buildings(rest)})

        asked = [[{key: value for key, value in b.items() if key != "site"} for b in city["world_map"]] for city in cities]
        with tempfile.TemporaryDirectory() as tmp:
            module = Path(tmp) / "layout.mjs"  # the ending tells every version of node that it is a module
            shutil.copyfile(ROOT / "distra" / "web" / "js" / "world3d" / "layout.js", module)
            run = subprocess.run([node, "--input-type=module", "-e", BROWSER, module.as_uri()], input=json.dumps(asked),
                                 capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(run.returncode, 0, run.stderr)
        for city, browser in zip(cities, json.loads(run.stdout), strict=True):
            self.assertEqual(browser["sites"], [[b["id"], b["site"]["x"], b["site"]["z"]] for b in city["world_map"]])
            self.assertEqual({key: browser[key] for key in ("river_z", "front_z")}, city["terrain"])


class Resizing(City):
    def resize(self, building: str, min_x: float, max_x: float, min_z: float = -4.4, max_z: float = 4.4) -> dict[str, Any]:
        return validate_floorplan_resize(self.k, building, min_x=min_x, max_x=max_x, min_z=min_z, max_z=max_z)

    def test_a_building_stays_on_its_plot(self) -> None:
        kafe = self.build("kafe")
        self.assertTrue(self.resize(kafe, -6, 11.7)["valid"])
        for side, (min_x, max_x) in {"sağ": (-6, 11.9), "sol": (-20, 3)}.items():
            answer = self.resize(kafe, min_x, max_x)
            self.assertFalse(answer["valid"])
            self.assertIn(f"{side} tarafta arsasının dışına taşıyor", answer["reason"])
            with self.assertRaises(SpatialBoundsError):
                update_building_floorplan(self.k, kafe, actor="egemen", min_x=min_x, max_x=max_x, min_z=-4.4, max_z=4.4)
        self.assertTrue(self.resize(kafe, -20, 20, -16, 16)["valid"])  # to both sides there is always room: the plot grows

    def test_the_stairs_need_room_too(self) -> None:
        self.assertTrue(self.resize(self.build("ev"), -3, 10.5)["valid"])
        tower = self.build("kule", floors=(1, 1))
        self.assertFalse(self.resize(tower, -3, 10.5)["valid"])
        self.assertTrue(self.resize(tower, -6, 8.9)["valid"])


class Answers(WorldCase):
    """Both servers tell where the buildings stand."""

    def test_state_and_world_map(self) -> None:
        home = call(self.here, "/api/gui/state")[1]
        visited = call(self.there, "/api/v1/world-map", token=self.visitor("ece").token)[1]
        self.assertEqual([b["name"] for b in home["world_map"]], ["saray", "chorsu-kafe"])
        self.assertEqual([b["name"] for b in visited["world_map"]], ["chorsu-kafe"])
        (palace,) = visited["terrain"].pop("closed")
        self.assertEqual(visited["terrain"], home["terrain"])
        self.assertEqual([palace["site"], visited["world_map"][0]["site"]], [b["site"] for b in home["world_map"]])
        self.assertEqual((home["viewer_actor"], home["local_actor"], home["remote_visit"]), ("bob", "bob", None))


if __name__ == "__main__":
    unittest.main()
