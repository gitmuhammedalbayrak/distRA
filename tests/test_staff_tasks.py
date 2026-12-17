import tempfile
import unittest
from unittest.mock import patch

from distra import gorev_panosu
from distra.kernel import DistraKernel, KernelError, PermissionDeniedError
from distra.mcp_server import DistraMCPServer
from distra.ontology import NodeType, Role
from distra.spatial_layout import place_catalog_item
from distra.staff_tasks import assign, complete, draft


class StaffTasks(unittest.TestCase):
    def setUp(self) -> None:
        self.root = self.enterContext(tempfile.TemporaryDirectory())
        self.k = DistraKernel(self.root, strict_acl=True)
        self.addCleanup(self.k.close)
        self.room = self.k.bootstrap_world(egemen="ali")["oda"]
        self.board = place_catalog_item(
            self.k, room_id=self.room.id, model_id=gorev_panosu.MODEL_ID, x=0, y=1.5, z=-4.35, actor="ali"
        )["id"]
        self.register(self.room.id)
        for actor in ("bot", "other"):
            self.k.grant_access(self.room.id, actor, Role.ESYA_SAHIBI, by_actor="ali")

    def register(self, room_id):
        self.k.save_staff_agent(name="bot", title="QA", model="unused", oda_path=self.k.format_path(room_id),
                                masa_name="main", task_prompt="private", by_actor="ali")

    def create(self, actor="ali", staff="bot"):
        return assign(self.k, actor=actor, board_id=self.board, staff=staff, title="Check", deadline="2030-01-02")

    def finish(self, card, actor="bot", result=" OK "):
        return complete(self.k, actor=actor, board_id=self.board, card_id=card["id"], result=result)

    def test_persistent_completion_and_owner(self):
        card = self.create()
        self.assertEqual((card["sorumlu"], card["termin"], card["sutun"]), ("bot", "2030-01-02", "yapilacak"))
        self.assertEqual(self.finish(card)["sonuc"], "OK")
        self.assertEqual(self.finish(self.create(), actor="ali")["tamamlayan"], "ali")
        self.k.close()
        reopened = DistraKernel(self.root, strict_acl=True)
        self.addCleanup(reopened.close)
        saved = gorev_panosu.pano(reopened, self.board, actor="ali")["kartlar"][0]
        self.assertEqual((saved["sutun"], saved["sonuc"], saved["tamamlayan"]), ("bitti", "OK", "bot"))
        self.assertFalse(reopened.list_live_presence())

    @patch("distra.ollama_agent.generate_with_provider", return_value="Proposal")
    def test_only_assignee_can_request_text_without_completing(self, generate):
        card = self.create()
        with self.assertRaises(KernelError):
            draft(self.k, actor="other", board_id=self.board, card_id=card["id"])
        generate.assert_not_called()
        self.assertEqual(draft(self.k, actor="bot", board_id=self.board, card_id=card["id"]), "Proposal")
        self.assertEqual(generate.call_args.kwargs["prompt"], "Check")
        self.assertEqual(self.finish(card)["sonuc"], "OK")

    def test_mcp_task_round_trip(self):
        call = DistraMCPServer(self.k)._call_tool
        card = call("distra_assign_task", {"actor": "ali", "board_id": self.board, "staff": "bot", "title": "QA"})
        call("distra_complete_task", {
            "actor": "bot", "board_id": self.board, "card_id": card["id"], "result": "Verified",
        })
        task = call("distra_operations", {"actor": "ali"})["rooms"][0]["tasks"][0]
        self.assertEqual((task["status"], task["result"]), ("bitti", "Verified"))

    def test_assignment_requires_registration_room_and_permissions(self):
        with self.assertRaises(KernelError):
            self.create(staff="missing")
        self.k.grant_access(self.room.id, "guest", Role.ZIYARETCI, by_actor="ali")
        with self.assertRaises(PermissionDeniedError):
            self.create(actor="guest")
        other = self.k.create_node(NodeType.ODA, "Other", owner="ali", parent_id=self.room.parent_id)
        self.register(other.id)
        with self.assertRaises(PermissionDeniedError):
            self.create()
        self.register(self.room.id)
        self.k.revoke_access(self.room.id, "bot", by_actor="ali")
        with self.assertRaises(PermissionDeniedError):
            self.create()
        self.assertEqual(gorev_panosu.pano(self.k, self.board, actor="ali")["kartlar"], [])

    def test_no_overwrite_or_unauthorized_completion(self):
        card = self.create()
        with self.assertRaises(KernelError):
            gorev_panosu.kart_tasi(self.k, self.board, card["id"], actor="other", sutun="bitti")
        with self.assertRaises(PermissionDeniedError):
            self.finish(card, actor="other")
        for invalid in (" ", None, "x" * 4001):
            with self.assertRaises(KernelError):
                self.finish(card, result=invalid)
        self.k.revoke_access(self.room.id, "bot", by_actor="ali")
        self.k.grant_access(self.room.id, "bot", Role.ZIYARETCI, by_actor="ali")
        with self.assertRaises(PermissionDeniedError):
            self.finish(card)
        self.finish(card, actor="ali")
        with self.assertRaises(KernelError):
            gorev_panosu.kart_tasi(self.k, self.board, card["id"], actor="other", sutun="yapilacak")
        with self.assertRaises(KernelError):
            self.finish(card, actor="ali", result="replacement")
