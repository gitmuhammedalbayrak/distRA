"""Comprehensive tests for distRA ontology, flat storage, and multi-agent sessions."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from distra.kernel import DistraKernel, KernelError, PermissionDeniedError
from distra.ontology import NodeType, OntologyError, Role
from distra.shell import main as cli_main


class TestDistraKernel(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self.tmp.name)
        self.kernel = DistraKernel(self.root)
        self.world = self.kernel.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="anadolu",
            egemen="hakan",
            saray="saray",
            kat="kat-1",
            oda="ana-oda",
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_no_self_nesting_invariants(self) -> None:
        masa = self.world["masa"]
        dolap = self.world["dolap"]
        oda = self.world["oda"]
        kat = self.world["kat"]
        beylik = self.world["beylik"]
        saray = self.world["saray"]

        klasor = self.kernel.create_node(
            NodeType.KLASOR, "mavi-klasor", owner="hakan", parent_id=dolap.id
        )
        dosya = self.kernel.create_node(
            NodeType.DOSYA, "sozlesme", owner="hakan", parent_id=masa.id
        )
        bina = self.kernel.create_node(
            NodeType.BINA, "atolye", owner="hakan", parent_id=beylik.id
        )

        # Dosya içinde dosya olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.DOSYA, "ic", owner="hakan", parent_id=dosya.id)

        # Masa içinde masa olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.MASA, "ic-masa", owner="hakan", parent_id=masa.id)

        # Klasör içinde klasör olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.KLASOR, "ic-klasor", owner="hakan", parent_id=klasor.id)

        # Oda içinde oda olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.ODA, "ic-oda", owner="hakan", parent_id=oda.id)

        # Bina içinde bina olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.BINA, "ic-bina", owner="hakan", parent_id=bina.id)

        # Saray içinde saray olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.SARAY, "ic-saray", owner="hakan", parent_id=saray.id)

        # Kat içinde kat olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.KAT, "ic-kat", owner="hakan", parent_id=kat.id)

        # Dolap içinde dolap olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.DOLAP, "ic-dolap", owner="hakan", parent_id=dolap.id)

        # Beylik içinde beylik olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.BEYLIK, "ic-beylik", owner="hakan", parent_id=beylik.id)

        # Arazi içinde arazi olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.ARAZI, "ic-arazi", owner="hakan", parent_id=self.world["arazi"].id)

        # Ülke içinde ülke olmaz
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.ULKE, "ic-ulke", owner="hakan", parent_id=self.world["ulke"].id)

        # Evrak içinde evrak olmaz
        evrak = self.kernel.write_evrak(masa.id, "acik-not.txt", "masada açık evrak", owner="hakan")
        with self.assertRaises(OntologyError):
            self.kernel.create_node(NodeType.EVRAK, "ic-evrak", owner="hakan", parent_id=evrak.id)

    def test_allowed_children_context_menu_contract(self) -> None:
        saray = self.world["saray"]
        oda = self.world["oda"]
        masa = self.world["masa"]
        dolap = self.world["dolap"]
        beylik = self.world["beylik"]

        klasor = self.kernel.create_node(
            NodeType.KLASOR, "arsiv-klasoru", owner="hakan", parent_id=dolap.id
        )
        dosya = self.kernel.create_node(
            NodeType.DOSYA, "evrak-dosyasi", owner="hakan", parent_id=masa.id
        )
        evrak = self.kernel.write_evrak(masa.id, "dilekce.txt", "merhaba", owner="hakan")

        # Beylik'te zaten saray olduğu için yalnızca bina açılabilir
        self.assertEqual(self.kernel.allowed_children_for(beylik.id), [NodeType.BINA])
        # Saray'da sağ tık -> Yeni: sadece kat
        self.assertEqual(self.kernel.allowed_children_for(saray.id), [NodeType.KAT])
        # Oda'da sağ tık -> Yeni: masa, dolap
        self.assertEqual(
            set(self.kernel.allowed_children_for(oda.id)),
            {NodeType.MASA, NodeType.DOLAP},
        )
        # Masa'da sağ tık -> Yeni: klasor, dosya, evrak
        self.assertEqual(
            set(self.kernel.allowed_children_for(masa.id)),
            {NodeType.KLASOR, NodeType.DOSYA, NodeType.EVRAK},
        )
        # Klasör'de sağ tık -> Yeni: sadece dosya
        self.assertEqual(self.kernel.allowed_children_for(klasor.id), [NodeType.DOSYA])
        # Dosya'da sağ tık -> Yeni: sadece evrak
        self.assertEqual(self.kernel.allowed_children_for(dosya.id), [NodeType.EVRAK])
        # Evrak'ta sağ tık -> Yeni: boş
        self.assertEqual(self.kernel.allowed_children_for(evrak.id), [])

    def test_empty_room_creation(self) -> None:
        kat = self.world["kat"]
        empty_room = self.kernel.create_node(
            NodeType.ODA,
            "bekleme-odasi",
            owner="hakan",
            parent_id=kat.id,
            create_main_desk=False,
        )
        self.assertEqual(self.kernel.list_children(empty_room.id), [])

    def test_strict_acl_grants_esya_sahipligi_and_crown_transfer(self) -> None:
        strict_root = self.root / "strict_world"
        sk = DistraKernel(strict_root, strict_acl=True)
        w = sk.bootstrap_world(
            ulke="turkiye",
            arazi="disk0",
            beylik="anadolu",
            egemen="hakan",
            saray="saray",
            kat="kat-1",
            oda="ana-oda",
        )
        oda = w["oda"]
        beylik = w["beylik"]

        # Ziyaretçi odada masa atamaz
        sk.grant_access(oda.id, "misafir", Role.ZIYARETCI, by_actor="hakan")
        with self.assertRaises(PermissionDeniedError):
            sk.create_node(NodeType.MASA, "kacak-masa", owner="misafir", parent_id=oda.id)

        # Eşya sahibi kendi masasının sahibidir ama odayı silemez
        ozel_masa = sk.create_node(NodeType.MASA, "ozel-masa", owner="hakan", parent_id=oda.id)
        sk.grant_access(ozel_masa.id, "uzman", Role.ESYA_SAHIBI, by_actor="hakan")
        dosya = sk.create_node(NodeType.DOSYA, "rapor", owner="uzman", parent_id=ozel_masa.id)
        self.assertEqual(dosya.owner, "uzman")

        with self.assertRaises(PermissionDeniedError):
            sk.delete_node(oda.id, actor="uzman")

        # Taç devri
        updated_beylik = sk.transfer_crown(beylik.id, "yeni-egemen", by_actor="hakan")
        self.assertEqual(updated_beylik.owner, "yeni-egemen")
        self.assertEqual(sk.effective_role("yeni-egemen", beylik.id), Role.EGEMEN)
        self.assertGreater(len(sk.list_audit_log()), 0)

    def test_single_saray_per_beylik_but_multiple_bina(self) -> None:
        beylik = self.world["beylik"]

        # İkinci saray yasak
        with self.assertRaises(OntologyError):
            self.kernel.create_node(
                NodeType.SARAY, "ikinci-saray", owner="hakan", parent_id=beylik.id
            )

        # Birden fazla bina serbest
        b1 = self.kernel.create_node(NodeType.BINA, "bina-1", owner="hakan", parent_id=beylik.id)
        b2 = self.kernel.create_node(NodeType.BINA, "bina-2", owner="hakan", parent_id=beylik.id)
        self.assertEqual(b1.node_type, NodeType.BINA)
        self.assertEqual(b2.node_type, NodeType.BINA)

    def test_evrak_flat_disk_storage_and_read_write(self) -> None:
        masa = self.world["masa"]
        dosya = self.kernel.create_node(
            NodeType.DOSYA, "notlar", owner="hakan", parent_id=masa.id
        )
        evrak = self.kernel.write_evrak(
            dosya.id, "manifesto.txt", "Klasör içinde klasör olmaz!", owner="hakan"
        )
        self.assertEqual(
            self.kernel.read_evrak(evrak.id), "Klasör içinde klasör olmaz!"
        )

        # Disk üzerinde evrak_store içinde iç içe klasör olmamalı (3 başlangıç + 1 test = 4 düz dosya)
        evrak_store = self.root / "evrak_store"
        entries = list(evrak_store.iterdir())
        self.assertEqual(len(entries), 4)
        self.assertTrue(all(e.is_file() for e in entries))
        self.assertIn(f"{evrak.id}.dat", {e.name for e in entries})

    def test_relocate_land_between_countries(self) -> None:
        arazi = self.world["arazi"]
        moved = self.kernel.relocate_land(arazi.id, "amerika", owner="hakan")
        path = self.kernel.format_path(moved.id)
        self.assertEqual(path, "/ulke:amerika/arazi:disk0")

    def test_multi_agent_and_human_sessions_in_room(self) -> None:
        oda = self.world["oda"]
        s_human = self.kernel.join_room(oda.id, actor="hakan", actor_kind="human", masa_name="main")
        s_agent1 = self.kernel.join_room(
            oda.id, actor="ajan-coder", actor_kind="agent", masa_name="ajan-masasi-1", create_masa=True
        )
        s_agent2 = self.kernel.join_room(
            oda.id, actor="ajan-reviewer", actor_kind="agent", masa_name="ajan-masasi-2", create_masa=True
        )

        sessions = self.kernel.list_room_sessions(oda.id)
        self.assertEqual(len(sessions), 3)
        actors = {s.actor for s in sessions}
        self.assertEqual(actors, {"hakan", "ajan-coder", "ajan-reviewer"})
        self.assertNotEqual(s_human.masa_id, s_agent1.masa_id)
        self.assertNotEqual(s_agent1.masa_id, s_agent2.masa_id)

    def test_a_room_whose_first_desk_is_gone_can_still_be_joined(self) -> None:
        room, floor = self.world["oda"], self.kernel.get_node(self.world["oda"].id).parent_id
        other = self.kernel.create_node(NodeType.ODA, "yan-oda", owner="hakan", parent_id=floor)
        desk = self.kernel.create_node(NodeType.MASA, "pencere", owner="hakan", parent_id=room.id)
        first = self.kernel.get_child_by_name(room.id, "main", NodeType.MASA)
        assert first is not None
        self.kernel.move_node(first.id, other.id, name="ikinci")
        self.assertEqual(self.kernel.join_room(room.id, actor="hakan").masa_id, desk.id)
        self.kernel.delete_node(desk.id)
        with self.assertRaisesRegex(KernelError, "bulunamadı"):
            self.kernel.join_room(room.id, actor="hakan")
        with self.assertRaisesRegex(KernelError, "bulunamadı"):
            self.kernel.join_room(other.id, actor="hakan", masa_name="yok")

    def test_cli_non_interactive_agent_flow(self) -> None:
        cli_root = self.root / "cli_world"
        rc = cli_main(["--root", str(cli_root), "--actor", "hakan", "init"])
        self.assertEqual(rc, 0)

        rc = cli_main([
            "--root", str(cli_root),
            "--actor", "ai-worker-1",
            "--kind", "agent",
            "join", "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda",
            "--masa", "ai-masa",
            "--create-masa",
        ])
        self.assertEqual(rc, 0)

        rc = cli_main([
            "--root", str(cli_root),
            "--actor", "ai-worker-1",
            "create", "dosya", "rapor",
            "--in", "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/ai-masa",
        ])
        self.assertEqual(rc, 0)

        rc = cli_main([
            "--root", str(cli_root),
            "--actor", "ai-worker-1",
            "write",
            "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/ai-masa/rapor",
            "ozet.txt",
            "Ajan masada çalışıyor.",
        ])
        self.assertEqual(rc, 0)

        # Klasör içinde klasör CLI üzerinden de reddedilmeli (exit code 1)
        rc_bad = cli_main([
            "--root", str(cli_root),
            "create", "dosya", "ic-dosya",
            "--in", "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/ai-masa/rapor",
        ])
        self.assertEqual(rc_bad, 1)


if __name__ == "__main__":
    unittest.main()
