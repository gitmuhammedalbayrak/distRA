"""#54: document number, registers, referral, initials, signature, seal and archive."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from distra import evrak_flow as ef
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.ontology import NodeType
from distra.paper import (
    PaperError,
    create_envelope,
    create_letter,
    deliver_correspondence,
    enclose_in_envelope,
    update_paper_fields,
)

ROOM = "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda"


class EvrakFlowTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self._tmp.name))
        self.kernel.bootstrap_world(egemen="ali")
        self.room = self.kernel.resolve_path(ROOM)
        self.desk = self.kernel.resolve_path(f"{ROOM}/main")
        self.other_desk = self.kernel.create_node(NodeType.MASA, "veli-masasi", owner="veli", parent_id=self.room.id)
        self.letter, _ = create_letter(self.kernel, self.desk.id, "yazi.json", owner="ali", title="Toplantı daveti",
                                       salutation="Sayın Veli,", body="Toplantıya davetlisiniz.", signature="Ali")

    def tearDown(self) -> None:
        self.kernel.close()
        self._tmp.cleanup()

    def test_number_is_sequential_per_unit_and_year(self) -> None:
        doc = ef.assign_number(self.kernel, self.letter.id, actor="ali", unit_code="IK", year=2026)
        self.assertEqual(doc["flow"]["number"], "IK-2026-00001")
        other, _ = create_letter(self.kernel, self.desk.id, "yazi2.json", owner="ali", title="İkinci")
        self.assertEqual(ef.assign_number(self.kernel, other.id, actor="ali", unit_code="ik", year=2026)["flow"]["number"],
                         "IK-2026-00002")
        with self.assertRaises(ef.FlowError):
            ef.assign_number(self.kernel, other.id, actor="ali", unit_code="IK", year=2026)
        rows = ef.list_register(self.kernel, "giden")
        self.assertEqual([r["number"] for r in rows], ["IK-2026-00002", "IK-2026-00001"])

    def test_number_referral_initials_signature_and_audit(self) -> None:
        ef.assign_number(self.kernel, self.letter.id, actor="ali", unit_code="IK", year=2026)
        copy, _ = ef.refer(self.kernel, self.letter.id, self.other_desk.id, actor="ali", recipient="veli",
                           purpose="geregi", note="Katılım bildirin")
        with self.assertRaises(PermissionDeniedError):
            ef.acknowledge(self.kernel, copy.id, actor="ayse")
        received = ef.acknowledge(self.kernel, copy.id, actor="veli")
        self.assertIsNotNone(received["flow"]["referral"]["received_at"])

        ef.set_approval_chain(self.kernel, self.letter.id, actor="ali", chain=["memur", "sef", "mudur"])
        with self.assertRaises(PermissionDeniedError):
            ef.initial(self.kernel, self.letter.id, actor="sef")  # out of order
        ef.initial(self.kernel, self.letter.id, actor="memur")
        with self.assertRaises(PermissionDeniedError):
            ef.sign(self.kernel, self.letter.id, actor="mudur")  # sef has not initialled yet
        ef.initial(self.kernel, self.letter.id, actor="sef")
        with self.assertRaises(ef.FlowError):
            ef.initial(self.kernel, self.letter.id, actor="mudur")  # the signer signs, does not initial
        signed = ef.sign(self.kernel, self.letter.id, actor="mudur")
        self.assertTrue(signed["flow"]["locked"])
        self.assertEqual([a["kind"] for a in signed["flow"]["approvals"]], ["paraf", "paraf", "imza"])
        self.assertIn("yasal elektronik imza değildir", signed["flow"]["seal"]["notice"])
        self.assertTrue(ef.verify_seal(self.kernel, self.letter.id)["valid"])

        actions = [r["action"] for r in ef.flow_history(self.kernel, self.letter.id)]
        self.assertEqual(actions, ["number", "refer", "chain", "paraf", "paraf", "imza"])
        audit = self.kernel._get_conn().execute(  # noqa: SLF001
            "SELECT action FROM audit_log WHERE target_id = ? ORDER BY id", (self.letter.id,)).fetchall()
        self.assertIn("evrak_imza", [r[0] for r in audit])

    def test_signed_content_is_locked_and_tampering_breaks_the_seal(self) -> None:
        ef.set_approval_chain(self.kernel, self.letter.id, actor="ali", chain=["mudur"])
        ef.sign(self.kernel, self.letter.id, actor="mudur")
        with self.assertRaises(PaperError):
            update_paper_fields(self.kernel, self.letter.id, actor="ali", fields={"body": "Değişti"})
        # Writing the stored file directly bypasses the paper API: the seal must then fail.
        raw = json.loads(self.kernel.read_evrak(self.letter.id))
        raw["body"] = "Gizlice değişti"
        self.kernel.write_evrak(self.desk.id, self.letter.name, json.dumps(raw, ensure_ascii=False), owner="ali")
        result = ef.verify_seal(self.kernel, self.letter.id)
        self.assertFalse(result["valid"])
        self.assertIn("değiştirilmiş", result["reason"])

    def test_content_change_after_initials_requires_new_initials(self) -> None:
        ef.set_approval_chain(self.kernel, self.letter.id, actor="ali", chain=["sef", "mudur"])
        ef.initial(self.kernel, self.letter.id, actor="sef")
        update_paper_fields(self.kernel, self.letter.id, actor="ali", fields={"body": "Yeni metin"})
        with self.assertRaises(ef.FlowError):
            ef.sign(self.kernel, self.letter.id, actor="mudur")

    def test_delivery_is_entered_in_both_registers(self) -> None:
        ef.assign_number(self.kernel, self.letter.id, actor="ali", unit_code="BIM", year=2026)
        env, _ = create_envelope(self.kernel, self.desk.id, "zarf.json", owner="ali", sender="ali", recipient="veli",
                                 subject="Davet")
        enclose_in_envelope(self.kernel, env.id, self.letter.id, actor="ali")
        delivered, _ = deliver_correspondence(self.kernel, env.id, self.other_desk.id, actor="ali", recipient="veli")
        incoming = ef.list_register(self.kernel, "gelen")
        self.assertEqual(incoming[0]["evrak_id"], delivered.id)
        self.assertEqual(incoming[0]["number"], "BIM-2026-00001")
        self.assertEqual(ef.list_register(self.kernel, "giden", query="BIM-2026")[0]["number"], "BIM-2026-00001")

    def test_archive_with_retention_and_search(self) -> None:
        ef.assign_number(self.kernel, self.letter.id, actor="ali", unit_code="IK", year=2026)
        doc = ef.archive(self.kernel, self.letter.id, actor="ali", retention_years=10)
        self.assertEqual(doc["flow"]["archive"]["retention_years"], 10)
        with self.assertRaises(ef.FlowError):
            ef.archive(self.kernel, self.letter.id, actor="ali", retention_years=10)
        self.assertEqual(ef.search_archive(self.kernel, "IK-2026")[0]["evrak_id"], self.letter.id)
        self.assertEqual(ef.search_archive(self.kernel, "yok-boyle"), [])


if __name__ == "__main__":
    unittest.main()
