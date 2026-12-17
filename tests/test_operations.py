import json
import tempfile
import unittest
from datetime import date

from distra import gorev_panosu
from distra.kernel import DistraKernel
from distra.ontology import NodeType, Role
from distra.operations import overview
from distra.spatial_layout import place_catalog_item


class OperationsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.kernel = DistraKernel(self.enterContext(tempfile.TemporaryDirectory()), strict_acl=True)
        self.addCleanup(self.kernel.close)
        self.room = self.kernel.bootstrap_world(egemen="ali")["oda"]
        self.board = place_catalog_item(
            self.kernel, room_id=self.room.id, model_id=gorev_panosu.MODEL_ID, x=0, y=1.5, z=-4.35, actor="ali"
        )["id"]
        self.kernel.join_room(self.room.id, actor="ali", actor_kind="agent")

    def test_read_only_grant_and_deadlines(self) -> None:
        self.kernel.grant_access(self.room.id, "veli", Role.ZIYARETCI, by_actor="ali")
        for title, deadline, status in (
            ("late", "2000-01-01", "yapiliyor"),
            ("finished", "2000-01-01", "bitti"),
            ("today", date.today().isoformat(), "yapilacak"),
            ("open", "", "yapilacak"),
        ):
            gorev_panosu.kart_ekle(
                self.kernel, self.board, actor="ali", baslik=title, sorumlu="veli", termin=deadline, sutun=status
            )
        result = overview(self.kernel, actor="veli")
        json.dumps(result)
        room, = result["rooms"]
        self.assertEqual((room["id"], room["name"]), (self.room.id, self.room.name))
        self.assertEqual(room["boards"], [{"id": self.board, "writable": False}])
        session, = room["sessions"]
        self.assertEqual(set(session), {"actor", "actor_kind", "last_seen"})
        self.assertEqual((session["actor"], session["actor_kind"]), ("ali", "agent"))
        cards = {card["title"]: card for card in room["tasks"]}
        self.assertEqual(set(cards), {"late", "finished", "today", "open"})
        self.assertEqual([name for name, card in cards.items() if card["overdue"]], ["late"])
        self.assertEqual(cards["late"]["assignee"], "veli")
        self.assertEqual(cards["late"]["status"], "yapiliyor")
        self.assertEqual(cards["late"]["deadline"], "2000-01-01")
        self.kernel.leave_room(self.room.id, "ali")
        self.assertEqual(overview(self.kernel, actor="veli")["rooms"][0]["sessions"], [])

    def test_assignee_cannot_see_private_room(self) -> None:
        gorev_panosu.kart_ekle(self.kernel, self.board, actor="ali", baslik="private", sorumlu="veli")
        other = self.kernel.create_node(
            NodeType.ODA, "Other", owner="ali", parent_id=self.room.parent_id, metadata={"secret": "hidden"}
        )
        self.kernel.grant_access(other.id, "veli", Role.ZIYARETCI, by_actor="ali")
        self.assertEqual(overview(self.kernel, actor="veli"), {
            "rooms": [{"id": other.id, "name": "Other", "sessions": [], "boards": [], "tasks": []}]
        })
