"""The AI staff: hired for a desk, at work before everybody's eyes, dismissed. The model itself is replaced."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import threading
import unittest
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import crew
from distra.ollama_agent import OllamaError, generate_with_provider
from distra.ontology import NodeType, Role
from distra.paper import create_checklist, create_envelope, create_letter, enclose_in_envelope, seal_envelope
from distra.public_spaces import create_cafe_venue
from distra.shell import DistraShell
from distra.shell import main as cli_main
from tests.test_world_realtime import Someone, Stream, WorldCase, call, until

TASK = "Masadaki belgeleri oku ve kısa bir özet yaz."


class CrewCase(WorldCase):
    def setUp(self) -> None:
        super().setUp()
        self.desk = self.k.ensure_node(NodeType.MASA, "pencere-masasi", owner="bob", parent_id=self.salon).id
        self.answer: Any = "Günlük özet\n\nÇay taze, kasada sorun yok."
        self.go = threading.Event()  # the model thinks until then
        self.go.set()
        self.prompts: list[dict[str, Any]] = []
        patcher = mock.patch("distra.crew.generate_with_provider", self.model)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.everybody_leaves)

    def model(self, **asked: Any) -> str:
        self.prompts.append(asked)
        self.go.wait(20)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer

    def everybody_leaves(self) -> None:
        self.go.set()
        for staff in self.k.list_staff_agents():
            self.bob.post("staff/delete", {"name": staff.name})
        for desk in self.k.list_children(self.salon, NodeType.MASA):
            for paper in self.k.list_children(desk.id, NodeType.EVRAK):
                self.k.delete_node(paper.id)

    def hire(self, name: str = "Zeynep", **more: Any) -> tuple[int, dict]:
        return self.bob.post("staff", {"name": name, "title": "Muhasebeci", "task_prompt": TASK, "masa_id": self.desk, **more})

    def known(self, name: str = "Zeynep") -> dict:
        return next((s for s in call(self.here, "/api/gui/staff")[1]["staff"] if s["name"] == name), {})

    def papers(self) -> dict[str, str]:
        return {p.name: self.k.read_evrak(p.id) for p in self.k.list_children(self.desk, NodeType.EVRAK)}

    def carry(self, room: str, **more: Any) -> None:
        """Somebody carries the desk into this room, to the first place that is free there."""
        tries = ({"x": x, "z": z} for x in (0.0, -1.2, 1.2, 2.2, -2.2) for z in (0.0, 1.0, -1.0, 2.0, -2.0))
        thing = {"item_kind": "masa", "item_id": self.desk, "target_room_id": room, **more}
        self.assertTrue(any(self.bob.post("layout/item/move", {**thing, **place})[0] == 200 for place in tries))

    def guest(self) -> Stream:
        cem = self.visitor("cem")
        cem.enter(self.salon)
        return self.watch(cem)

    def sees_working(self, stream: Stream, name: str = "Zeynep") -> bool:
        news = [e["presence"].get(self.salon, []) if e["type"] == "hello" else e["people"] for e in list(stream.events)
                if e["type"] == "hello" or e["type"] == "presence" and e["room_id"] == self.salon]
        return any(p["actor"] == name and p.get("working") for p in news[-1])


class Hiring(CrewCase):
    def test_somebody_new_sits_down_at_the_desk(self) -> None:
        cems = self.guest()
        status, staff = self.hire("  Zeynep   Kaya ", model="llama3.2")
        self.assertEqual((status, staff["name"], staff["title"], staff["masa_name"]),
                         (200, "Zeynep Kaya", "Muhasebeci", "pencere-masasi"))
        until(lambda: "Zeynep Kaya" in cems.people(self.salon))
        known = self.known("Zeynep Kaya")
        self.assertEqual([known[key] for key in ("room_id", "desk_id", "working", "last", "task_prompt", "model")],
                         [self.salon, self.desk, False, None, TASK, "llama3.2"])
        self.k.require_write_access("Zeynep Kaya", self.desk)

        self.assertEqual(self.bob.post("staff/delete", {"name": "Zeynep Kaya"}), (200, {"deleted": True}))
        until(lambda: "Zeynep Kaya" not in cems.people(self.salon))
        self.assertIsNone(self.k.effective_role("Zeynep Kaya", self.salon))
        self.assertEqual(self.bob.post("staff/delete", {"name": "Zeynep Kaya"}), (200, {"deleted": False}))

    def test_nobody_gets_the_name_or_the_desk_of_somebody_else(self) -> None:
        self.visitor("dila").enter(self.salon)
        self.k.grant_access(self.office, "selin", Role.ESYA_SAHIBI, by_actor="bob")  # she has not been here yet
        for name in ("bob", "BOB ", "Dila", "selin", "", "x"):
            self.assertEqual(self.hire(name)[0], 400, name)
        self.assertEqual(self.hire()[0], 200)
        status, answer = self.hire("Kemal")
        self.assertEqual((status, answer["reason"]), (409, "taken"))
        other = self.k.ensure_node(NodeType.MASA, "kapi-masasi", owner="bob", parent_id=self.salon).id
        self.assertIn("zaten var", self.hire("ZEYNEP", masa_id=other)[1]["error"])
        self.assertEqual(self.hire("Kemal", masa_id=other, task_prompt=" ")[0], 400)
        self.assertEqual(self.hire("Kemal", masa_id=self.salon)[0], 400)
        self.assertEqual(self.known("Kemal"), {})
        self.assertNotIn("Kemal", [p.actor for p in self.k.list_live_presence()[self.salon]])
        # Whoever has left may come back.
        self.bob.post("staff/delete", {"name": "Zeynep"})
        self.assertEqual(self.hire()[0], 200)

    def test_whoever_has_worked_here_for_long_keeps_a_name_that_nobody_new_gets(self) -> None:
        self.assertEqual(self.hire("Böb")[0], 400, "looks like bob")
        self.k.join_room(self.salon, actor="Böb", actor_kind="agent", masa_name="pencere-masasi")
        self.k.save_staff_agent(name="Böb", title="Garson", model="", task_prompt=TASK, oda_path=self.k.format_path(self.salon),
                                masa_name="pencere-masasi", by_actor="bob")
        self.assertEqual(self.bob.post("staff", {"name": "Böb", "title": "Kasiyer", "task_prompt": "Say."})[0], 200)
        self.assertEqual(self.bob.post("staff/run", {"name": "Böb"})[0], 200)
        until(lambda: not self.known("Böb")["working"])
        self.carry(self.office)
        self.addCleanup(self.carry, self.salon)
        self.assertEqual([self.known("Böb")[key] for key in ("title", "room_id")], ["Kasiyer", self.office])

    def test_another_task_and_another_desk(self) -> None:
        self.hire()
        self.assertEqual(self.bob.post("staff", {"name": "Zeynep", "title": "Kasiyer", "task_prompt": "Kasayı say."})[0], 200)
        known = self.known()
        self.assertEqual([known[key] for key in ("title", "task_prompt", "desk_id")], ["Kasiyer", "Kasayı say.", self.desk])
        # The 2D page names room and desk; the desk may be new.
        path = self.k.format_path(self.office)
        self.assertEqual(self.bob.post("staff", {"name": "Zeynep", "task_prompt": "Say.", "oda_path": path,
                                                 "masa_name": "yeni"})[0], 200)
        known = self.known()
        self.assertEqual([known["room_id"], known["masa_name"]], [self.office, "yeni"])
        self.assertEqual([room for room, here in self.k.list_live_presence().items() if any(p.actor == "Zeynep" for p in here)],
                         [self.office])
        # Agents that came here in another way get a task as well, but a person never becomes one.
        self.k.join_room(self.salon, actor="garson", actor_kind="agent", masa_name="pencere-masasi")
        self.assertEqual(self.bob.post("staff", {"name": "garson", "task_prompt": "Say."})[0], 200)
        self.assertEqual(self.known("garson")["desk_id"], self.desk)
        for name in ("bob", "yok"):
            self.assertEqual(self.bob.post("staff", {"name": name, "task_prompt": "Say.", "oda_path": path if name == "bob" else ""})[0],
                             400)

    def test_somebody_goes_with_their_desk_to_another_room(self) -> None:
        self.hire()
        cems = self.guest()
        until(lambda: "Zeynep" in cems.people(self.salon))
        was = self.k.get_node(self.desk).name

        def is_in(room: str) -> None:
            known, desk = self.known(), self.k.get_node(self.desk)
            self.assertEqual([at for at, here in self.k.list_live_presence().items() if any(p.actor == "Zeynep" for p in here)], [room])
            self.assertEqual([desk.parent_id, known["room_id"], known["desk_id"], known["masa_name"]], [room, room, desk.id, desk.name])
            self.assertEqual(self.k.resolve_path(known["oda_path"]).id, room)
            self.k.require_write_access("Zeynep", desk.id)

        self.carry(self.office)
        is_in(self.office)
        until(lambda: "Zeynep" not in cems.people(self.salon))
        # The next task finds them there, and no second desk appears.
        self.assertEqual(self.bob.post("staff/run", {"name": "Zeynep"})[0], 200)
        self.assertEqual((len(self.papers()), self.k.get_child_by_name(self.salon, was, NodeType.MASA)), (1, None))
        self.carry(self.salon, name=was)
        is_in(self.salon)
        until(lambda: "Zeynep" in cems.people(self.salon))

    def test_the_command_line_brings_them_along_as_well(self) -> None:
        self.hire()
        for room in (self.office, self.salon):
            with contextlib.redirect_stdout(io.StringIO()):
                done = cli_main(["--root", str(self.k.root_dir), "--actor", "bob", "mv", self.k.format_path(self.desk), self.k.format_path(room)])
            known = self.known()
            self.assertEqual((done, known["room_id"], known["desk_id"]), (0, room, self.desk))
            self.assertEqual(self.k.resolve_path(known["oda_path"]).id, room)

    def test_only_who_lives_here_with_the_right_to_it(self) -> None:
        self.hire()
        asked = {"staff": {"name": "Ali", "task_prompt": TASK, "masa_id": self.desk}, "staff/run": {"name": "Zeynep"},
                 "staff/delete": {"name": "Zeynep"}, "staff/seed-medicavet": {}, "ai-providers": {"active_provider": "openai"}}
        guest, stranger = self.visitor("esra"), Someone(self.here, "esra")
        for what, body in asked.items():
            self.assertEqual(guest.post(what, body)[0], 404, what)  # the city has no such door for visitors
            status, answer = self.bob.post(what, {**body, "remote": True})
            self.assertEqual((status, "kendi şehrinizde" in answer["error"]), (403, True), what)
            if what in ("staff", "staff/run", "staff/delete"):
                self.k.leave_room(self.salon, "esra")
                self.assertEqual(stranger.post(what, {**body, "masa_id": self.desk})[0], 403 if what != "staff" else 409, what)
        self.assertEqual(self.known()["working"], False)
        self.assertEqual(self.prompts, [])
        self.assertEqual(call(self.here, "/api/gui/ai-providers")[1]["active_provider"], "ollama")
        # The desk stays theirs while they are not sitting at it, and so does the right to dismiss them.
        self.k.leave_room(self.salon, "Zeynep")
        self.assertEqual(stranger.post("staff/delete", {"name": "Zeynep"})[0], 403)
        self.assertEqual(self.known()["name"], "Zeynep")
        self.assertEqual(self.bob.post("staff/delete", {"name": "Zeynep"}), (200, {"deleted": True}))

    def test_dismissed_after_the_room_is_gone(self) -> None:
        cellar = self.k.create_node(NodeType.ODA, "kiler", owner="bob", parent_id=self.k.get_node(self.palace).parent_id).id
        self.assertEqual(self.hire(masa_id=self.k.list_children(cellar, NodeType.MASA)[0].id)[0], 200)
        self.k.delete_node(cellar)
        self.assertEqual(self.bob.post("staff/delete", {"name": "Zeynep"}), (200, {"deleted": True}))
        self.assertEqual(self.known(), {})

    def test_the_command_line_removes_a_room_with_its_staff(self) -> None:
        cellar = self.k.create_node(NodeType.ODA, "kiler", owner="bob", parent_id=self.k.get_node(self.palace).parent_id).id
        self.hire(masa_id=self.k.list_children(cellar, NodeType.MASA)[0].id)
        self.k.grant_access(self.salon, "Zeynep", Role.ESYA_SAHIBI, by_actor="bob")
        with contextlib.redirect_stdout(io.StringIO()):
            DistraShell(self.k, actor="bob").onecmd(f"sil {self.k.format_path(cellar)}")
        self.assertEqual((self.known(), [right.actor for right in self.k.list_grants(self.salon) if right.actor == "Zeynep"]), ({}, []))
        self.assertEqual(self.hire()[0], 200)  # somebody new may have the name


class Working(CrewCase):
    def test_everybody_sees_the_work_and_what_came_of_it(self) -> None:
        cems, bobs = self.guest(), self.watch(self.bob)
        self.hire()
        self.go.clear()
        start = {"name": "Zeynep", "background": True}
        self.assertEqual(self.bob.post("staff/run", start), (200, {"started": True, "name": "Zeynep"}))
        until(lambda: self.sees_working(cems) and self.sees_working(bobs))
        self.assertTrue(self.known()["working"])
        self.assertTrue(self.sees_working(self.guest()), "also for who comes later")
        status, answer = self.bob.post("staff/run", start)
        self.assertEqual((status, answer["reason"]), (409, "working"))
        before = len(cems.events)
        self.go.set()
        self.assertEqual(cems.wait("chat", actor="Zeynep")["text"], "“Günlük özet” hazır, masamda duruyor.")
        until(lambda: any(e["type"] == "layout" and e["room_id"] == self.salon for e in cems.events[before:]))
        until(lambda: not self.sees_working(cems) and not self.sees_working(bobs))
        self.assertEqual(self.papers(), {"Günlük özet": "Çay taze, kasada sorun yok."})
        last = self.known()["last"]
        self.assertEqual((last["ok"], last["document"]["name"]), (True, "Günlük özet"))
        self.assertEqual(len(self.prompts), 1)
        self.assertIn(TASK, self.prompts[0]["prompt"])
        # The next one does not replace it, and the page of 1.x waits for the end.
        status, answer = self.bob.post("staff/run", {"name": "Zeynep"})
        self.assertEqual((status, answer["final"], len(answer["trace"])), (200, "“Günlük özet (2)” hazır.", 2))
        self.assertEqual(sorted(self.papers()), ["Günlük özet", "Günlük özet (2)"])

    def test_the_desk_is_carried_away_in_the_middle_of_the_work(self) -> None:
        bobs = self.watch(self.bob)
        self.hire()

        def work_while(something: Callable[[], Any], room: str) -> dict[str, Any]:
            """How the task ends if this happens while the model thinks. She says so in the room where her desk is then."""
            asked, before = len(self.prompts), bobs.lines_heard()
            self.go.clear()
            self.assertEqual(self.bob.post("staff/run", {"name": "Zeynep", "background": True})[0], 200)
            until(lambda: len(self.prompts) > asked)
            something()
            self.go.set()
            until(lambda: any((line["actor"], line["room_id"]) == ("Zeynep", room)
                              for key, line in bobs.lines_heard().items() if key not in before))
            return self.known()["last"]

        self.assertTrue(work_while(lambda: self.carry(self.office), self.office)["ok"])
        self.assertEqual(list(self.papers()), ["Günlük özet"])
        # What she writes in the office is not for somebody who gets a right to her desk, nor for the guests in the salon.
        self.addCleanup(self.k.revoke_access, self.desk, "elif", by_actor="bob")
        for something, room in ((lambda: self.k.grant_access(self.desk, "elif", Role.ESYA_SAHIBI, by_actor="bob"), self.office),
                                (lambda: self.carry(self.salon), self.salon)):
            last = work_while(something, room)
            self.assertEqual((last["ok"], "başka kişiler" in last["reason"], list(self.papers())), (False, True, ["Günlük özet"]))

    def test_no_answer(self) -> None:
        cems = self.guest()
        self.hire()
        for self.answer, reason in ((OllamaError("Ollama hatası: http://10.0.0.5:11434"), "Ollama hatası: http://10.0.0.5:11434"),
                                    ("  \n", "Model boş bir yanıt verdi."), (RuntimeError("?"), "Beklenmeyen bir sorun çıktı.")):
            with self.subTest(reason), self.assertLogs("distra.crew") if reason.startswith("Bek") else mock.MagicMock():
                cems.forget()
                self.assertEqual(self.bob.post("staff/run", {"name": "Zeynep"}), (400, {"error": reason}))
                said = cems.wait("chat", actor="Zeynep")["text"]
                self.assertTrue(said.startswith("Görevimi şimdi yapamadım") and "10.0.0.5" not in said, said)
                self.assertEqual((self.known()["last"]["reason"], self.known()["working"]), (reason, False))
        self.assertEqual(self.papers(), {})
        # Muted in this room: the document comes all the same.
        self.answer = "Not\nHer şey yolunda."
        with mock.patch.object(self.k, "is_actor_muted", return_value=True):
            self.assertEqual(self.bob.post("staff/run", {"name": "Zeynep"})[0], 200)

    def test_dismissed_in_the_middle_of_the_work(self) -> None:
        cems = self.guest()
        self.hire()
        self.go.clear()
        self.bob.post("staff/run", {"name": "Zeynep", "background": True})
        until(lambda: self.sees_working(cems))
        self.bob.post("staff/delete", {"name": "Zeynep"})
        self.hire()  # somebody else of that name
        until(lambda: "Zeynep" in cems.people(self.salon) and not self.sees_working(cems))
        self.go.set()
        until(lambda: not any(t.name == "distra-task" for t in threading.enumerate()))
        self.assertEqual(self.papers(), {})
        self.assertIsNone(cems.find("chat", actor="Zeynep"))
        self.assertIsNone(self.known()["last"])

    def test_one_after_the_other_and_nothing_for_somebody_who_has_left(self) -> None:
        desks = {"Zeynep": self.desk, **{name: self.k.ensure_node(NodeType.MASA, f"{name.lower()}-masasi", owner="bob", parent_id=self.salon).id
                                         for name in ("Nuri", "Selma")}}
        self.go.clear()
        for name, desk in desks.items():
            self.hire(name, masa_id=desk)
            self.assertEqual(self.bob.post("staff/run", {"name": name, "background": True})[0], 200)
            until(lambda: len(self.prompts) == 1)
        self.assertEqual([self.known(name)["working"] for name in desks], [True] * 3)
        self.bob.post("staff/delete", {"name": "Nuri"})
        self.go.set()
        until(lambda: not any(t.name == "distra-task" for t in threading.enumerate()))
        self.assertEqual([asked["system_prompt"].split()[1] for asked in self.prompts], ["Zeynep", "Selma"])
        self.assertEqual([len(self.k.list_children(desk, NodeType.EVRAK)) for desk in desks.values()], [1, 0, 1])

    def test_the_program_ends_in_the_middle_of_the_work(self) -> None:
        cems, hub = self.guest(), self.gui.realtime_hub
        self.hire()
        with mock.patch.object(self.net.realtime_hub, "POSE_TTL", 1.0):
            self.assertTrue(hub.begin_work(self.salon, "Zeynep"))
            until(lambda: self.sees_working(cems))
            with hub._lock:  # noqa: SLF001
                hub._tasks.clear()  # noqa: SLF001
                hub._working.clear()  # noqa: SLF001
            until(lambda: not self.sees_working(cems))

    def test_only_what_strangers_may_read_lies_on_a_desk_among_strangers(self) -> None:
        self.hire()
        palace_desk = self.k.ensure_node(NodeType.MASA, "zeynep-masasi", owner="bob", parent_id=self.palace).id
        self.hire("Nuri", masa_id=palace_desk)
        for desk, text in ((palace_desk, "Kasada beş akçe var."), (self.desk, "Çay taze.")):
            self.k.write_evrak(desk, "durum.txt", text, owner="bob")
        self.k.write_evrak(palace_desk, "hesap", "Kasada on akçe var.", owner="Nuri")
        create_checklist(self.k, self.desk, "liste", owner="bob", title="Alınacaklar", items=[{"item": "Bir kilo şeker"}])
        letter = create_letter(self.k, palace_desk, "mektup", owner="bob", body="Zam yok.")[0].id
        envelope = create_envelope(self.k, self.desk, "zarf", owner="bob", sender="bob", recipient="Zeynep")[0].id
        enclose_in_envelope(self.k, envelope, letter, actor="bob")
        seal_envelope(self.k, envelope, actor="bob")
        self.k.grant_access(self.palace, "Zeynep", Role.SAHIP, by_actor="bob")  # she may read there, her guests may not
        for name in ("Zeynep", "Nuri"):
            self.assertEqual(self.bob.post("staff/run", {"name": name})[0], 200)
        for_all, inside = (asked["prompt"] for asked in self.prompts)
        for word, expected in (("Çay taze", True), ("Bir kilo şeker", True), ("akçe", False), ("Zam", False), ("doc_kind", False)):
            self.assertEqual(word in for_all, expected, word)
        self.assertIn("beş akçe", inside)
        self.assertNotIn("on akçe", inside, "what she wrote herself does not help her")

    def test_nor_what_invited_guests_may_not_read(self) -> None:
        club = create_cafe_venue(self.k, name="kulup", access="invited", owner="bob", invited_actors=["leyla"])["salon"]["id"]
        desk, private = (self.k.ensure_node(NodeType.MASA, "katip-masasi", owner="bob", parent_id=room).id for room in (club, self.palace))
        self.k.write_evrak(desk, "liste", "Bir kilo şeker", owner="bob")
        self.addCleanup(self.k.delete_node, private)
        self.k.grant_access(private, "ajan-kg", Role.SAHIP, by_actor="bob")
        self.k.write_evrak(private, "hesap", "Kasada on akçe var.", owner="ajan-kg")
        self.hire(masa_id=desk)
        self.k.grant_access(self.palace, "Zeynep", Role.SAHIP, by_actor="bob")
        self.assertEqual(self.bob.post("staff/run", {"name": "Zeynep"})[0], 200)
        self.assertEqual([word in self.prompts[0]["prompt"] for word in ("şeker", "akçe")], [True, False])

    def test_nor_what_is_closed_to_somebody_with_a_right_to_the_desk(self) -> None:
        desk, payroll = (self.k.ensure_node(NodeType.MASA, "katip-masasi", owner="bob", parent_id=room).id for room in (self.palace, self.office))
        for node in (desk, payroll):
            self.addCleanup(self.k.delete_node, node)
        self.k.grant_access(payroll, "ajan-kg", Role.SAHIP, by_actor="bob")
        self.k.write_evrak(payroll, "bordro", "Maaşlar geç kaldı.", owner="ajan-kg")
        self.hire(masa_id=desk)
        self.k.grant_access(self.office, "Zeynep", Role.SAHIP, by_actor="bob")

        def knows_about_the_wages() -> bool:
            self.assertEqual(self.bob.post("staff/run", {"name": "Zeynep"})[0], 200)
            return "Maaşlar" in self.prompts[-1]["prompt"]

        for strict in (True, False):  # without strict access control everybody at home may read it, but elif may be a visitor
            with mock.patch.object(self.k, "strict_acl", strict):
                self.assertTrue(knows_about_the_wages())
                for place in (self.palace, desk):
                    self.k.grant_access(place, "elif", Role.ZIYARETCI, by_actor="bob")
                    self.assertFalse(knows_about_the_wages())
                    self.k.revoke_access(place, "elif", by_actor="bob")

        # Rights of former staff, which version 1.3 did not take away, are those of nobody.
        self.k.grant_access(self.palace, "Selma", Role.SAHIP, by_actor="bob")
        self.addCleanup(self.k.revoke_access, self.palace, "Selma", by_actor="bob")
        self.assertFalse(knows_about_the_wages())
        self.k.join_room(self.palace, actor="Selma", actor_kind="agent", create_masa=False)
        self.k.leave_room(self.palace, "Selma")
        self.assertTrue(knows_about_the_wages())


class Models(CrewCase):
    def test_own_model_or_that_of_the_city(self) -> None:
        settings = "ai-providers"
        self.addCleanup(self.bob.post, settings, {"active_provider": "ollama", "openai": {"api_key": "", "model": "gpt-4o-mini"},
                                                  "ollama": {"url": crew.OWN_COMPUTER, "model": "qwen2.5:3b"}})
        self.bob.post(settings, {"ollama": {"url": "http://127.0.0.1:9", "model": "genel"}})
        self.hire(model="ozel")
        self.bob.post("staff/run", {"name": "Zeynep"})
        self.bob.post("staff", {"name": "Zeynep", "task_prompt": TASK})
        self.bob.post("staff/run", {"name": "Zeynep"})
        status, answer = self.bob.post(settings, {"active_provider": "openai", "openai": {"api_key": "sk-0123456789"}})
        self.assertEqual((status, answer["openai"]["configured"], "456" in json.dumps(answer)), (200, True, False))
        self.assertEqual(call(self.here, "/api/gui/ai-providers")[1], answer)
        self.bob.post("staff/run", {"name": "Zeynep"})
        self.assertEqual([[asked[key] for key in ("provider", "model", "ollama_url", "api_key")] for asked in self.prompts],
                         [["ollama", "ozel", "http://127.0.0.1:9", ""], ["ollama", "genel", "http://127.0.0.1:9", ""],
                          ["openai", "gpt-4o-mini", crew.OWN_COMPUTER, "sk-0123456789"]])

    def test_the_list_of_models(self) -> None:
        class Ollama(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                pass

            def do_GET(self) -> None:  # noqa: N802
                body = json.dumps({"models": [{"name": "llama3.2:3b"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self) -> None:  # noqa: N802
                self.close_connection = True  # it stops in the middle of an answer

        ollama = HTTPServer(("127.0.0.1", 0), Ollama)
        threading.Thread(target=ollama.serve_forever, daemon=True).start()
        self.addCleanup(self.bob.post, "ai-providers", {"ollama": {"url": crew.OWN_COMPUTER}})
        self.bob.post("ai-providers", {"ollama": {"url": f"http://127.0.0.1:{ollama.server_port}"}})
        self.assertEqual(call(self.here, "/api/gui/models"),
                         (200, {"provider": "ollama", "model": "qwen2.5:3b", "models": ["llama3.2:3b"]}))
        with self.assertRaises(OllamaError):
            generate_with_provider(provider="ollama", model="x", prompt="?", ollama_url=f"http://127.0.0.1:{ollama.server_port}")
        ollama.shutdown()
        ollama.server_close()
        answer = call(self.here, "/api/gui/models")[1]
        self.assertEqual((answer["models"], bool(answer["error"])), ([], True))


class Documents(unittest.TestCase):
    def test_name_and_text_from_an_answer(self) -> None:
        for answer, expected in (
            ("Günlük özet\n\nHer şey yolunda.", ("Günlük özet", "Her şey yolunda.")),
            ("# **Günlük özet:**\n\n## Kasa\n* Çay\n---\nSon", ("Günlük özet", "Kasa\n- Çay\n\nSon")),
            ("Başlık: Gelir/gider\nTamam.", ("Gelir-gider", "Tamam.")),
            ("Tabii, işte özetiniz:\n\nHaftalık plan\nPazartesi sayım.", ("Haftalık plan", "Pazartesi sayım.")),
            ("<think>Ne yazsam?\nBir özet.</think>\nÖzet\nBitti.", ("Özet", "Bitti.")),
            ("1. Basınç: +16 Pa\n2. Sıcaklık: 21 °C", ("Rapor", "1. Basınç: +16 Pa\n2. Sıcaklık: 21 °C")),
            ("Tek satır.", ("Rapor", "Tek satır.")),
            ("Bu ilk satır bir ad olamayacak kadar uzun, çünkü içinde bütün bir cümle var.\nDevamı",
             ("Rapor", "Bu ilk satır bir ad olamayacak kadar uzun, çünkü içinde bütün bir cümle var.\nDevamı")),
            (" ", ("Rapor", "")),
        ):
            self.assertEqual(crew.document_from(answer, "Rapor"), expected, answer)


if __name__ == "__main__":
    unittest.main()
