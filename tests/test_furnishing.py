"""Rooms with furniture: at places where nobody is in its way and it is in nobody's way."""

from __future__ import annotations

import math
import random
import tempfile
import unittest
from itertools import combinations
from pathlib import Path
from typing import Any

from distra.furnishing import (
    LONE,
    PLANS,
    Room,
    _doorways,
    _Floor,
    _place,
    _touch,
    furnish,
    furnish_room,
    kind_of,
    suggest,
    unfurnish,
)
from distra.furniture_catalog import FURNITURE_CATALOG
from distra.gorev_panosu import kart_ekle
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.ontology import NodeType
from distra.public_spaces import create_cafe_venue
from distra.spatial_layout import (
    WALL_MARGIN,
    get_room_bounds,
    get_room_layout,
    move_item,
    place_catalog_item,
    remove_decor,
)


def thing(model: str, x: float, z: float, rot_y: float = 0.0, kind: str = "decor") -> dict[str, Any]:
    spec = FURNITURE_CATALOG[model]
    return {"model_id": model, "x": x, "y": 0.0, "z": z, "rot_y": rot_y, "kind": kind} | {k: spec[k] for k in ("width", "depth", "height", "surface")}


def room(kind: str, half_w: float, half_d: float, things: list[dict[str, Any]] | None = None, name: str = "oda", doors: str = "street") -> Room:
    ways = {
        "street": (-1.3, 1.3, half_d - 1.8, half_d),
        "left": (-half_w, 1.2 - half_w, half_d - 2.1, half_d - 0.4), "right": (half_w - 1.2, half_w, half_d - 2.1, half_d - 0.4),
    }
    inner = (*((90.0,) if "left" in doors else ()), *((270.0,) if "right" in doors else ()))
    return Room(name, kind, half_w, half_d, things or [], [ways[d] for d in doors.split()], inner)


class TestSuggest(unittest.TestCase):
    def check(self, r: Room) -> list[str]:
        """Nothing stands in something else, in a wall or in front of a door, and people get everywhere."""
        out = suggest(r)
        floor = [_place(p) for p in out if FURNITURE_CATALOG[p.model]["surface"] == "floor"]
        there = [b for b, _ in _Floor(r).solid]
        for a, b in combinations(floor + there, 2):
            self.assertFalse(_touch(a, b, -0.01) and not (a in there and b in there), (r, out))
        for left, right, back, front in floor:
            self.assertGreaterEqual(min(left + r.half_w, r.half_w - right, back + r.half_d, r.half_d - front), WALL_MARGIN - 1e-3)
            self.assertFalse(any(_touch((left, right, back, front), door) for door in r.doorways), (r, out))
        if _Floor(r).open([], []):
            self.assertTrue(_Floor(r).open(floor, []), (r, out))
        for p in out:
            self.assertIn(p.material, FURNITURE_CATALOG[p.model]["materials"])
        models = [p.model for p in out]
        pictures = [m for m in [*models, *(it["model_id"] for it in r.things)] if m.startswith("tablo-")]
        self.assertEqual(len(pictures), len(set(pictures)), "no picture hangs twice in a room")
        for p in out:
            others = [(q.model, q.x, q.z) for q in out if q is not p] + [(it["model_id"], it["x"], it["z"]) for it in r.things]
            self.assertFalse([o for o in others if p.model in LONE and o[0] == p.model and math.hypot(o[1] - p.x, o[2] - p.z) < 1.8], (r, out))
        return models

    def test_every_kind_of_room_in_many_sizes(self) -> None:
        rng = random.Random(4)
        for i in range(160):
            kind = rng.choice(list(PLANS))
            r = room(kind, rng.uniform(1.2, 10), rng.uniform(2.2, 6), name=str(i), doors=rng.choice(["street", "left", "right", "left right", "street left right"]))
            for _ in range(rng.randrange(5)):
                it = thing(rng.choice(["masa-yonetici", "masa-toplanti", "dolap-arsiv", "bitki"]), rng.uniform(-r.half_w, r.half_w) * 0.7, rng.uniform(-r.half_d, r.half_d) * 0.7, rng.choice([0, 90]))
                floor = _Floor(r)
                box = (it["x"] - 1.6, it["x"] + 1.6, it["z"] - 1.6, it["z"] + 1.6)
                if not any(_touch(box, b) for b in [*(b for b, _ in floor.solid), *floor.free]):
                    r.things.append(it)
            self.check(r)

    def test_what_a_room_is_for(self) -> None:
        for name, kind in {"Giriş": "hall", "yatak-odasi": "bed", "ARŞİV": "archive", "Okuma Salonu": "library", "salon": "cafe",
                           "Toplantı Odası": "council", "misafir-odasi": "guest", "ana-oda": "office", "ofis-3": "office"}.items():
            self.assertEqual(kind_of(name), kind, name)

    def test_a_room_gets_what_belongs_there(self) -> None:
        for kind, wanted in {"office": ["koltuk-ikili", "raf-genis", "kahve"], "bed": ["yatak-cift", "dolap-gardrop"], "library": ["raf-genis", "masa-calisma-kucuk"],
                             "guest": ["koltuk-kose"], "council": ["gorev-panosu", "tablo-arma"], "hall": ["koltuk-tekli", "tablo-manzara"], "archive": ["raf-genis"]}.items():
            models = self.check(room(kind, 4.5, 4.4, doors="left right"))
            for model in wanted:
                self.assertIn(model, models, kind)
        cafe = self.check(room("cafe", 6, 4.4, doors="right"))
        self.assertGreaterEqual(cafe.count("masa-calisma-kucuk"), 4)
        self.assertGreaterEqual(cafe.count("sandalye-ahsap"), 2 * cafe.count("masa-calisma-kucuk"))

    def test_a_wide_room_does_not_stay_empty(self) -> None:
        for kind, piece in {"office": "masa-toplanti", "hall": "koltuk-tekli", "guest": "koltuk-tekli", "council": "koltuk-tekli"}.items():
            desk = thing("masa-toplanti" if kind == "council" else "masa-yonetici", 0, -1.5, kind="masa")
            few, more = (self.check(room(kind, half_w, 4.4, [desk], doors="right")).count(piece) for half_w in (5, 9))
            self.assertLess(few, more, kind)

    def test_the_same_room_gets_the_same_things(self) -> None:
        self.assertEqual(suggest(room("office", 5, 4.4)), suggest(room("office", 5, 4.4)))
        self.assertNotEqual(suggest(room("office", 5, 4.4)), suggest(room("office", 5, 4.4, name="other")))

    def test_pictures_and_shelves_leave_the_windows_free_where_they_can(self) -> None:
        for name in "abcdef":
            for p in suggest(room("office", 5, 4.4, name=name, doors="left")):
                if p.model.startswith(("tablo", "raf")):
                    self.assertEqual(p.rot_y, 90.0, "the left wall is the only one without windows")

    def test_there_is_no_second_sofa(self) -> None:
        sofa = thing("koltuk-tekli", 0, 0)
        models = self.check(room("office", 6, 4.4, [sofa]))
        self.assertFalse([m for m in models if m.startswith("koltuk")])
        self.assertIn("raf-genis", models)


class TestFurnishRoom(unittest.TestCase):
    def setUp(self) -> None:
        self.kernel = DistraKernel(Path(self.enterContext(tempfile.TemporaryDirectory())))
        self.addCleanup(self.kernel.close)
        self.world = self.kernel.bootstrap_world(egemen="egemen")

    def rooms(self, *names: str) -> list[str]:
        house = self.kernel.create_node(NodeType.BINA, "Konak", owner="egemen", parent_id=self.world["beylik"].id)
        floors = [self.kernel.create_node(NodeType.KAT, f"kat-{i}", owner="egemen", parent_id=house.id) for i in (1, 2)]
        return [self.kernel.create_node(NodeType.ODA, name, owner="egemen", parent_id=floors[0].id).id for name in names]

    def test_first_room(self) -> None:
        room_id = self.world["oda"].id
        before = get_room_layout(self.kernel, room_id)["items"]
        placed = furnish_room(self.kernel, room_id, actor="egemen")
        self.assertGreater(len(placed), 8)
        after = {it["id"]: it for it in get_room_layout(self.kernel, room_id)["items"]}
        for it in before:
            self.assertEqual((it["x"], it["z"]), (after[it["id"]]["x"], after[it["id"]]["z"]), "what was there stays")
        self.assertEqual({p["id"] for p in placed}, set(after) - {it["id"] for it in before})
        self.assertEqual(furnish_room(self.kernel, room_id, actor="egemen"), [], "nothing twice")

    def test_everything_suggested_is_accepted_by_the_world(self) -> None:
        cafe = create_cafe_venue(self.kernel, parent_id=self.world["beylik"].id, name="Kafe", title="Kafe", owner="egemen")
        house = self.kernel.get_node(cafe["bina"]["id"])
        rooms = [room.id for floor in self.kernel.list_children(house.id) for room in self.kernel.list_children(floor.id, NodeType.ODA)]
        for room_id in [*rooms, *self.rooms("giris", "toplanti-odasi", "yatak-odasi")]:
            with self.assertNoLogs():
                placed = furnish_room(self.kernel, room_id, actor="egemen")
            self.assertGreaterEqual(len(placed), 5, self.kernel.get_node(room_id).name)

    def test_the_desk_makes_room_unless_somebody_chose_its_place(self) -> None:
        meeting, bedroom = self.rooms("toplanti-odasi", "yatak-odasi")
        desk = get_room_layout(self.kernel, bedroom)["masas"][0]
        move_item(self.kernel, item_kind="masa", item_id=desk["id"], target_room_id=bedroom, x=0.4, y=0, z=0.1, actor="egemen")
        for room_id in (meeting, bedroom):
            furnish_room(self.kernel, room_id, actor="egemen")
        self.assertEqual(get_room_layout(self.kernel, meeting)["masas"][0]["model_id"], "masa-toplanti")
        kept = get_room_layout(self.kernel, bedroom)["masas"][0]
        self.assertEqual((kept["model_id"], kept["x"], kept["z"]), (desk["model_id"], 0.4, 0.1))

    def test_the_street_door_stays_free_where_it_was_kept(self) -> None:
        first, second = self.rooms("depo", "arsiv")
        house = get_room_bounds(self.kernel, first)["building_id"]
        for at in (0.25, 0.5, 0.75):
            self.kernel.update_node_metadata(house, {"street_door": {"room": second, "at": at}}, actor="egemen")
            for room_id in (first, second):
                bounds = get_room_bounds(self.kernel, room_id)
                street = _doorways(self.kernel, bounds, []).get("street")
                self.assertEqual(street is not None, room_id == second, at)
                if street:
                    self.assertAlmostEqual((street[0] + street[1]) / 2, bounds["half_w"] * (2 * at - 1), places=2)

    def test_a_whole_building_with_the_desks_that_made_room(self) -> None:
        rooms = self.rooms("giris", "yatak-odasi", "ofis")
        chosen = get_room_layout(self.kernel, rooms[1])["masas"][0]
        move_item(self.kernel, item_kind="masa", item_id=chosen["id"], target_room_id=rooms[1], x=1, y=0, z=1, actor="egemen")
        before = {room_id: get_room_layout(self.kernel, room_id)["masas"][0] for room_id in rooms}
        done = furnish(self.kernel, get_room_bounds(self.kernel, rooms[0])["building_id"], actor="egemen")
        self.assertGreater(len(done["items"]), 12)
        self.assertEqual([(m["id"], m["room_id"], m["x"], m["z"], m["model_id"]) for m in done["moved"]],
                         [(d["id"], rooms[0], d["x"], d["z"], d["model_id"]) for d in [before[rooms[0]]]], "only the desk of the hall")
        self.assertEqual(furnish(self.kernel, rooms[2], actor="egemen"), {"items": [], "moved": []})

    def test_it_can_be_taken_back_as_if_nothing_had_happened(self) -> None:
        rooms = self.rooms("giris", "toplanti-odasi", "ofis")
        house = get_room_bounds(self.kernel, rooms[0])["building_id"]
        before = [get_room_layout(self.kernel, room_id)["items"] for room_id in rooms]
        done = furnish(self.kernel, house, actor="egemen")
        self.assertEqual(len(done["moved"]), 2)
        remove_decor(self.kernel, done["items"][0]["id"], actor="ayse")
        left = unfurnish(self.kernel, done["items"], [*done["moved"], done["moved"][0] | {"id": "yok"}], actor="egemen")
        self.assertEqual(left, {"left": 0})
        self.assertEqual([get_room_layout(self.kernel, room_id)["items"] for room_id in rooms], before)
        self.assertEqual(len(furnish(self.kernel, house, actor="egemen")["items"]), len(done["items"]), "and be done again")

    def test_what_somebody_has_used_since_stays_as_it_is(self) -> None:
        room_id, bedroom = self.rooms("toplanti-odasi", "yatak-odasi")
        done = furnish(self.kernel, room_id, actor="egemen")
        desk = done["moved"][0]
        things = {it["model_id"]: it for it in done["items"]}
        lamp = place_catalog_item(self.kernel, room_id=room_id, model_id="lamba-masa", x=desk["now"]["x"], z=desk["now"]["z"],
                                  support_id=desk["id"], actor="ayse")
        coffee, plant, board = things["kahve"], things["bitki"], things["gorev-panosu"]
        move_item(self.kernel, item_kind="decor", item_id=plant["id"], target_room_id=bedroom, x=0, y=0, z=1.5, actor="ayse")
        move_item(self.kernel, item_kind="decor", item_id=coffee["id"], target_room_id=room_id, x=0, y=0, z=2, actor="ayse")
        kart_ekle(self.kernel, board["id"], actor="egemen", baslik="Çay al")
        was = get_room_layout(self.kernel, room_id)["masas"]
        # The desk with the lamp, the coffee corner and the board with a card; the plant belongs to another room by now.
        self.assertEqual(unfurnish(self.kernel, done["items"], done["moved"], actor="egemen"), {"left": 3})
        self.assertEqual({it["id"] for it in get_room_layout(self.kernel, room_id)["items"]}, {desk["id"], lamp["id"], coffee["id"], board["id"]})
        self.assertEqual(get_room_layout(self.kernel, room_id)["masas"], was)
        self.assertIn(plant["id"], {it["id"] for it in get_room_layout(self.kernel, bedroom)["items"]})

    def test_a_desk_stays_when_its_old_place_is_taken(self) -> None:
        [room_id] = self.rooms("toplanti-odasi")
        done = furnish(self.kernel, room_id, actor="egemen")
        [desk] = done["moved"]
        plant = place_catalog_item(self.kernel, room_id=room_id, model_id="bitki", x=desk["x"] - 0.9, z=desk["z"] - 0.6, actor="ayse")
        now = get_room_layout(self.kernel, room_id)["masas"]
        self.assertEqual(unfurnish(self.kernel, done["items"], done["moved"], actor="egemen"), {"left": 1})
        self.assertEqual({it["id"] for it in get_room_layout(self.kernel, room_id)["items"]}, {desk["id"], plant["id"]})
        self.assertEqual(get_room_layout(self.kernel, room_id)["masas"], now)

    def test_only_who_may_write_furnishes(self) -> None:
        self.kernel.strict_acl = True
        with self.assertRaises(PermissionDeniedError):
            furnish_room(self.kernel, self.world["oda"].id, actor="yabanci")


if __name__ == "__main__":
    unittest.main()
