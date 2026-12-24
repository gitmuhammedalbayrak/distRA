"""What visitors are called in a city, and that a name never gives them the rights of somebody who lives there."""

from __future__ import annotations

import base64
import contextlib
import hmac
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import visitors
from distra.kernel import DistraKernel
from distra.network import DistraNetServer, NetworkAuth, NetworkAuthError
from distra.ontology import NodeType, Role
from distra.visitors import admission, clean_name, name_key, stay, stranger
from tests.test_world_realtime import Someone, WorldCase, call, until


class Names(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.k = DistraKernel(Path(tmp.name))
        self.addCleanup(self.k.close)
        self.world = self.k.bootstrap_world(egemen="egemen")
        self.desk = self.world["masa"].id

    def come(self, name: object, land: str = "turkiye/ege", traveller: str = "", seconds: float = 3600) -> str:
        with admission(self.k, name, origin_land=land, traveller=traveller, seconds=seconds) as actor:
            return actor

    def test_a_free_name_stays_as_it_is(self) -> None:
        self.assertEqual([self.come(name) for name in ("ayşe", "Ayşe", " Can  Ak ", "Иван")],
                         ["ayşe", "ayşe", "Can Ak", "Иван"])

    def test_every_way_to_write_the_name_of_the_owner(self) -> None:
        for name in ("egemen", "Egemen", "EGEMEN ", "ｅｇｅｍｅｎ", "eg\u200bemen", "\u202eegemen", "egemen\u0000"):
            with self.subTest(name=name):
                self.assertRegex(self.come(name, traveller=name), "(?i)^egemen@ege(-[0-9])?$")
        self.assertEqual(self.come("eg\u0435men"), "eg\u0435men@ege")  # a Cyrillic letter only looks the same
        self.k.create_node(NodeType.DOSYA, "defter", owner="Işık-Can", parent_id=self.desk)
        self.assertEqual(self.come("IŞIK CAN"), "IŞIK CAN@ege")

    def test_everybody_who_lives_here_keeps_their_name(self) -> None:
        room = self.world["oda"].id
        self.k.grant_access(room, "ayla", Role.ZIYARETCI, by_actor="egemen")
        self.k.write_evrak(self.desk, "not.txt", "", owner="egemen")
        with self.k._tx() as conn:
            conn.execute("UPDATE nodes SET owner = 'berk' WHERE node_type = 'evrak'")
        self.k.join_room(room, actor="ajan-kg", actor_kind="agent", create_masa=False)
        self.k.grant_access(room, "cem", Role.ZIYARETCI, by_actor="egemen")
        self.k.join_room(room, actor="cem")
        self.k.revoke_access(room, "cem", by_actor="egemen")
        self.assertEqual([self.come(name) for name in ("ayla", "berk", "ajan-kg", "cem")],
                         ["ayla@ege", "berk@ege", "ajan-kg@ege", "cem@ege"])

    def test_two_cities_of_the_same_name(self) -> None:
        first, second = (self.come("egemen", "turkiye/disk0", secret) for secret in ("a" * 32, "b" * 32))
        self.assertEqual((first, second), ("egemen@disk0", "egemen@disk0-2"))
        self.assertEqual(self.come("Egemen", "turkiye/disk0", "a" * 32), first)
        self.assertEqual([self.come("ada", "x/disk0", secret) for secret in ("a" * 32, "b" * 32, "a" * 32)],
                         ["ada", "ada@disk0", "ada"])
        self.assertEqual(self.come("egemen", ""), "egemen@misafir")
        self.assertEqual(self.come("egemen", "x/a@b\u202e"), "egemen@a-b")

    def test_names_that_differ_only_in_turkish_letters(self) -> None:
        self.k.grant_access(self.desk, "Ayşe", Role.ZIYARETCI, by_actor="egemen")
        self.assertEqual(self.come("ayse"), "ayse@ege")  # a whisper to Ayşe must not reach somebody else
        # Two people of another city stay two people.
        self.assertEqual([self.come(name) for name in ("Çağrı", "cagri", "Çağrı")], ["Çağrı", "cagri@ege", "Çağrı"])

    def test_what_a_visitor_is_given_stays_theirs(self) -> None:
        self.assertEqual(self.come("deniz"), "deniz")
        self.k.grant_access(self.desk, "deniz", Role.SAHIP, by_actor="egemen")
        self.k.write_evrak(self.desk, "deniz.txt", "Merhaba", owner="deniz")
        self.assertEqual(self.come("deniz"), "deniz")
        self.assertEqual(self.come("deniz", "turkiye/karadeniz"), "deniz@karadeniz")  # somebody else

    def test_a_name_does_not_wait_for_rights(self) -> None:
        with mock.patch.object(visitors, "_later", return_value="2020-01-01T00:00:00+00:00"):  # the visit is long over
            self.assertEqual((self.come("elif"), self.come("egemen")), ("elif", "egemen@ege"))
        self.k.grant_access(self.desk, "elif", Role.SAHIP, by_actor="egemen")  # an Elif of this city
        self.assertFalse(stay(self.k, "elif", 3600))
        self.assertEqual(self.come("elif"), "elif@ege")
        # Nobody else can be meant by a name with a city, so its owner need not be there.
        self.k.grant_access(self.desk, "egemen@ege", Role.ZIYARETCI, by_actor="egemen")
        self.assertTrue(stay(self.k, "egemen@ege", 3600))
        self.assertEqual(self.come("egemen"), "egemen@ege")

    def test_who_is_not_let_in_is_not_remembered(self) -> None:
        with (self.assertRaises(PermissionError),
              admission(self.k, "fuat", origin_land="", traveller="", seconds=60)):
            raise PermissionError
        self.assertEqual(self.come("fuat", "turkiye/karadeniz"), "fuat")

    def test_not_everybody_is_remembered_for_ever(self) -> None:
        def known() -> list[str]:
            return [row["actor"] for row in self.k._connect_readonly().execute("SELECT actor FROM visitors ORDER BY rowid")]

        with mock.patch.object(visitors, "REMEMBERED", 3):
            self.come("selin")  # can come back with her token; those of the others have ended
            for name in ("ada", "banu", "egemen"):
                self.come(name, seconds=-1)
            self.k.grant_access(self.desk, "ada", Role.ZIYARETCI, by_actor="egemen")
            self.k.move_presence(self.world["oda"].id, actor="egemen@ege", actor_kind="visitor")
            for name in ("cem", "defne", "cem", "cem", "cem", "emre"):
                self.come(name, seconds=-1)
            self.assertEqual(known(), ["selin", "ada", "egemen@ege", "defne", "cem", "emre"])
            self.k.move_presence(None, actor="egemen@ege", actor_kind="visitor")
            self.come("filiz", seconds=-1)
            self.assertEqual(known(), ["selin", "ada", "cem", "emre", "filiz"])

    def test_names_that_are_none(self) -> None:
        for name in ("", " \u200b\n", "a" * 61, "\ufdfa" * 900, 5, None, ["egemen"], {}):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.come(name)
        self.assertEqual(clean_name("ali@firma.com"), "ali-firma.com")
        self.assertEqual(clean_name("<img src=x onerror=steal()>"), "-img src=x onerror=steal()-")
        self.assertEqual(name_key("İREM_su"), name_key("irem  SU"))


class SameName(WorldCase):
    """A second bob comes to the city of bob."""

    def setUp(self) -> None:
        super().setUp()
        self.guest = self.visitor("bob")

    def visitor(self, name: str, **more: str) -> Someone:
        status, answer = call(self.there, "/api/v1/auth/visitor", {
            "actor": name, "target_bina": "chorsu-kafe", "origin_land": "turkiye/marmara", **more})
        self.assertEqual(status, 200, answer)
        someone = Someone(self.there, answer["actor"], answer["token"])
        self.addCleanup(someone.post, "travel/depart", {})
        return someone

    def test_two_people(self) -> None:
        self.assertEqual(self.guest.name, "bob@marmara")
        bobs, guests = self.watch(self.bob), self.watch(self.guest)
        self.assertEqual((bobs.events[0]["you"], guests.events[0]["you"]), ("bob", "bob@marmara"))
        self.bob.enter(self.salon, x=1)
        self.guest.enter(self.giris, x=2)
        self.assertEqual(bobs.wait("pose", actor="bob@marmara")["kind"], "visitor")
        self.assertEqual(guests.wait("pose", actor="bob")["kind"], "human")
        until(lambda: (bobs.people(self.salon), bobs.people(self.giris)) == (["bob"], ["bob@marmara"]))
        self.guest.post("travel/depart", {})
        bobs.wait("pose_gone", actor="bob@marmara")
        self.assertEqual((bobs.find("pose_gone", actor="bob"), bobs.people(self.salon)), (None, ["bob"]))

    def test_no_rights_of_the_owner(self) -> None:
        with self.k._tx() as conn:
            nodes = [row[0] for row in conn.execute("SELECT id FROM nodes")]
        self.assertEqual({self.k.effective_role(self.guest.name, node) for node in nodes}, {None})
        desk = next(n for n in self.k.list_children(self.palace) if n.node_type == NodeType.MASA)
        secret = self.k.write_evrak(desk.id, "gizli.txt", "Gizli", owner="bob")
        path = self.k.format_path(secret.id)
        for request in (f"evrak?path={path}", f"ls?path={self.k.format_path(self.palace)}",
                        f"chat/history?room_id={self.palace}", f"realtime/events?room_id={self.office}"):
            self.assertEqual(call(self.there, f"/api/v1/{request}", token=self.guest.token)[0], 403, request)
        self.assertEqual(self.guest.post("evrak/receive", {
            "parent_path": self.k.format_path(desk.id), "evrak_name": "sahte.txt", "content": "bob"})[0], 403)
        for room in (self.palace, self.office):
            self.assertEqual(self.guest.pose(room, enter=True)[0], 403)
        till = self.k.create_node(NodeType.MASA, f"kasa-{time.monotonic_ns()}", owner="bob", parent_id=self.salon)
        self.assertTrue(self.guest.post("desk/terminal", {"node_id": till.id, "cmd": "write a.txt b"})[1]["blocked"])

    def test_no_whispers_of_the_owner(self) -> None:
        ada, guests = self.visitor("ada"), self.watch(self.guest)
        for someone in (self.bob, ada, self.guest):
            someone.enter(self.salon)
        self.assertEqual(ada.post("chat/send", {"room_id": self.salon, "text": "Sana özel", "mode": "whisper",
                                                "to": "bob"})[0], 200)
        self.bob.post("chat/send", {"room_id": self.salon, "text": "Herkese"})
        guests.wait("chat", text="Herkese")
        self.assertIsNone(guests.find("chat", text="Sana özel"))
        history = call(self.there, f"/api/v1/chat/history?room_id={self.salon}", token=self.guest.token)[1]["history"]
        self.assertNotIn("Sana özel", [line["text"] for line in history])

    def test_a_guest_list(self) -> None:
        place = {"building_id": self.cafe["bina"]["id"], "access": "invited", "invited_actors": ["bob", "alice"]}
        self.assertEqual(self.bob.post("venues/access", place)[0], 200)
        self.addCleanup(self.bob.post, "venues/access", {**place, "access": "open"})
        self.assertEqual(self.visitor("alice").name, "alice")
        status, answer = call(self.there, "/api/v1/auth/visitor", {
            "actor": "bob", "target_bina": "chorsu-kafe", "origin_land": "turkiye/marmara"})
        self.assertEqual(status, 403)
        self.assertIn("'bob@marmara' davetli değil", answer["error"])
        self.bob.post("venues/access", {**place, "invited_actors": ["bob@marmara"]})
        self.assertEqual(self.visitor("bob").name, "bob@marmara")

    def test_nonsense(self) -> None:
        for body in ({"actor": "x" * 61}, {"actor": ["bob"]}, {"actor": "\u202e"}, {"actor": {}}, {}):
            self.assertEqual(call(self.there, "/api/v1/auth/visitor", body)[0], 400, body)
        self.assertEqual(call(self.there, "/api/v1/auth/visitor", {
            "actor": "gizem", "origin_land": [5], "traveller": {"a": 1}, "target_bina": "chorsu-kafe"})[0], 200)
        answer = call(self.there, "/api/v1/auth/visitor", {
            "actor": "gizem", "origin_land": "x" * 1_000_000, "target_bina": "chorsu-kafe"})[1]
        self.assertLess(len(answer["token"]), 1000)  # and as little is kept in the database


class Stay(WorldCase):
    """How long a visit lasts."""

    def test_a_new_token_in_time(self) -> None:
        hale = Someone(self.there, "hale", NetworkAuth(self.k.root_dir).issue_visitor_token("hale", ttl_sec=2))
        stream = self.watch(hale)
        status, answer = hale.post("auth/renew", {})
        self.assertEqual((status, answer["actor"]), (200, "hale"))
        self.assertAlmostEqual(answer["expires_in"], 3600, delta=2)
        time.sleep(3.2)
        self.assertFalse(stream.ended)  # it was opened with the first token
        self.assertEqual(hale.post("auth/renew", {})[0], 401)
        hale.token = answer["token"]
        self.assertEqual(hale.pose(self.giris, enter=True)[0], 200)

    def test_not_for_ever(self) -> None:
        auth = NetworkAuth(self.k.root_dir)
        begin = int(time.time()) - auth.VISIT_SECONDS
        old = auth.issue_visitor_token("ilke", since=begin + 100)
        answer = call(self.there, "/api/v1/auth/renew", {}, old)[1]
        self.assertAlmostEqual(answer["expires_in"], 100, delta=2)
        with self.assertRaises(NetworkAuthError):
            auth.verify_visitor_token(auth.issue_visitor_token("ilke", since=begin - 5))

    def test_not_for_everybody(self) -> None:
        for name in ("jale", "bob"):  # `bob` cannot get a token, but if there were one it would not last
            token = NetworkAuth(self.k.root_dir).issue_visitor_token(name, scope_node_id=self.cafe["bina"]["id"])
            self.assertEqual(call(self.there, "/api/v1/auth/renew", {}, token)[0], 200 if name == "jale" else 403)
        self.moderate("jale", "kick")
        self.addCleanup(self.moderate, "jale", "unban")
        jale = NetworkAuth(self.k.root_dir).issue_visitor_token("jale", scope_node_id=self.cafe["bina"]["id"])
        self.assertEqual(call(self.there, "/api/v1/auth/renew", {}, jale)[0], 403)
        self.assertEqual(call(self.there, "/api/v1/auth/renew", {})[0], 401)

    def test_a_token_of_an_old_version(self) -> None:
        """Old versions gave every name to everybody, also that of the owner."""
        claims = base64.urlsafe_b64encode(json.dumps({"actor": "bob", "exp": int(time.time()) + 60}).encode()).decode()
        secret = NetworkAuth(self.k.root_dir).secret_path.read_text(encoding="utf-8").strip()
        token = f"{claims}.{hmac.new(secret.encode(), claims.encode(), 'sha256').hexdigest()}"
        self.assertEqual(call(self.there, "/api/v1/realtime/world", token=token)[0], 401)


class WithoutToken(unittest.TestCase):
    """In a world without strict ACL, clients of version 1.0 just say who they are."""

    def test_only_free_names(self) -> None:
        with (tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp,
              contextlib.closing(DistraKernel(Path(tmp))) as kernel):
            room = kernel.bootstrap_world(egemen="bob")["oda"].id
            with admission(kernel, "alice", origin_land="", traveller="", seconds=60):
                pass
            self.assertEqual([stranger(kernel, name) for name in ("carol", "Bob", "alice", "", None)],
                             ["carol", "Bob@misafir", "alice@misafir", "", ""])
            server = DistraNetServer(kernel, port=0)
            server.start_background()
            self.addCleanup(server.stop)
            base = f"http://127.0.0.1:{server.port}"
            self.assertEqual(call(base, "/api/v1/travel/arrive", {"actor": "bob"})[1]["actor"], "bob@misafir")
            self.assertEqual(call(base, "/api/v1/chat/send", {"actor": "bob", "room_id": room, "text": "?"})[1][
                "message"]["actor"], "bob@misafir")
            path = kernel.format_path(room) + "/main"
            for _ in range(2):  # to have written something here does not make somebody live here
                got = call(base, "/api/v1/evrak/receive", {"actor": "carol", "parent_path": path, "evrak_name": "a.txt",
                                                           "content": "a"})[1]["received"]
                self.assertEqual(got["owner"], "carol")


if __name__ == "__main__":
    unittest.main()
