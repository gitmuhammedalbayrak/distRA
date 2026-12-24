"""Two-node regression tests: visitors and hosts see each other, and visitors can use the host's desks.

Reproduces the field report "I travelled to the other city but could neither use a computer there
nor was I seen by the other character".
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.desk_terminal import run_restricted_command, safe_calc
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.network import DistraNetClient, DistraNetServer, NetworkError
from distra.ontology import NodeType, Role
from distra.paper import create_envelope, create_letter, enclose_in_envelope, seal_envelope
from distra.public_spaces import create_cafe_venue
from distra.spatial_layout import build_presence, build_world_map
from distra.travel import add_route


def _call(base: str, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        raw = exc.read() or b"{}"
        try:
            return exc.code, json.loads(raw)
        except ValueError:
            return exc.code, {"raw": raw.decode(errors="replace")}


def _actors(rooms: dict, room_id: str) -> dict[str, str]:
    return {p["actor"]: p["actor_kind"] for p in rooms.get(room_id, [])}


class TestPresenceAndRemoteDesk(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(self.tmp.name)
        # Host B (Taşkent) runs strict ACL with a public cafe; host A (İstanbul) is the traveller's home.
        self.k_b = DistraKernel(root / "b", strict_acl=True)
        self.world_b = self.k_b.bootstrap_world(ulke="ozbekistan", arazi="taskent-b", beylik="taskent", egemen="bob")
        self.cafe_b = create_cafe_venue(self.k_b, name="chorsu-kafe", access="open", owner="bob")
        self.salon_desk = self.k_b.create_node(
            NodeType.MASA, "kafe-masasi", owner="bob", parent_id=self.cafe_b["salon"]["id"]
        )
        self.k_b.write_evrak(self.salon_desk.id, "menu.txt", "cay 10", owner="bob")

        self.k_a = DistraKernel(root / "a", strict_acl=False)
        self.k_a.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")

        self.net_b = DistraNetServer(self.k_b, port=0)
        self.gui_b = DistraGUIServer(self.k_b, port=0)
        self.gui_a = DistraGUIServer(self.k_a, port=0)
        for srv in (self.net_b, self.gui_b, self.gui_a):
            srv.start_background()
        self.net_url = f"http://127.0.0.1:{self.net_b.port}"
        self.a = f"http://127.0.0.1:{self.gui_a.port}"
        self.b = f"http://127.0.0.1:{self.gui_b.port}"
        self.route = add_route(self.k_a, name="Taskent Otobusu", endpoint=self.net_url, vehicle="otobus")

    def tearDown(self) -> None:
        for srv in (self.gui_a, self.gui_b, self.net_b):
            srv.stop()
        self.k_a.close()
        self.k_b.close()
        self.tmp.cleanup()

    def _embark(self) -> dict:
        st, emb = _call(self.a, "POST", "/api/gui/travel/embark", {"route_id": self.route["id"], "actor": "alice"})
        self.assertEqual(st, 200)
        self.assertTrue(emb["ok"], emb)
        return emb

    def test_viewer_actor_is_owner_at_home_and_traveller_abroad(self) -> None:
        st, state = _call(self.a, "GET", "/api/gui/state")
        self.assertEqual(st, 200)
        self.assertEqual(state["viewer_actor"], "alice")
        self._embark()
        st, state = _call(self.a, "GET", "/api/gui/state")
        self.assertEqual(state["viewer_actor"], "alice")
        self.assertEqual(state["remote_visit"]["remote_oda"]["name"], "giris")
        self.assertTrue(state["remote_visit"]["arrived_at"])
        self.assertEqual(state["remote_visit"]["origin"]["arazi"], "marmara")

    def test_host_sees_visitor_and_visitor_sees_host_live(self) -> None:
        self._embark()
        giris_id = self.cafe_b["giris"]["id"]
        salon_id = self.cafe_b["salon"]["id"]

        # Host B sees alice at the arrival room, both via presence and in the 3D world map.
        st, pres_b = _call(self.b, "GET", "/api/gui/presence")
        self.assertEqual(st, 200)
        self.assertEqual(_actors(pres_b["rooms"], giris_id), {"alice": "visitor"})
        buildings = build_world_map(self.k_b)["world_map"]
        agents = [a for b in buildings for f in b["floors"] for r in f["rooms"] if r["id"] == giris_id for a in r["agents"]]
        self.assertEqual([a["actor"] for a in agents], ["alice"])

        # Alice walks into the salon: the visit proxy moves her session on host B, not on A.
        st, moved = _call(self.a, "POST", "/api/gui/presence", {"room_id": salon_id})
        self.assertEqual(st, 200, moved)
        st, pres_b = _call(self.b, "GET", "/api/gui/presence")
        self.assertNotIn(giris_id, pres_b["rooms"])
        self.assertEqual(_actors(pres_b["rooms"], salon_id), {"alice": "visitor"})

        # Bob (host, human) walks into the salon too; alice sees him through her visit.
        st, _ = _call(self.b, "POST", "/api/gui/presence", {"room_id": salon_id})
        self.assertEqual(st, 200)
        st, pres_a = _call(self.a, "GET", "/api/gui/presence")
        self.assertEqual(st, 200)
        self.assertTrue(pres_a["remote"])
        self.assertEqual(pres_a["viewer_actor"], "alice")
        self.assertEqual(_actors(pres_a["rooms"], salon_id), {"alice": "visitor", "bob": "human"})

        # Staff office stays closed to the visitor.
        st, err = _call(self.a, "POST", "/api/gui/presence", {"room_id": self.cafe_b["personel_ofisi"]["id"]})
        self.assertEqual(st, 403, err)

        # Returning home removes alice from host B.
        st, _ = _call(self.a, "POST", "/api/gui/travel/return", {})
        self.assertEqual(st, 200)
        self.assertEqual(_actors(build_presence(self.k_b), salon_id), {"bob": "human"})

    def test_visitor_can_use_remote_desk_restricted_only(self) -> None:
        self._embark()
        desk_id = self.salon_desk.id
        st, res = _call(self.a, "POST", "/api/gui/terminal", {"node_id": desk_id, "cmd": "ls", "remote": True})
        self.assertEqual(st, 200, res)
        self.assertTrue(res.get("remote"))
        self.assertEqual(res["mode"], "restricted")
        self.assertIn("menu.txt", res["output"])

        st, res = _call(self.a, "POST", "/api/gui/terminal", {"node_id": desk_id, "cmd": "read menu.txt"})
        self.assertEqual(st, 200)
        self.assertEqual(res["output"], "cay 10")

        st, res = _call(self.a, "POST", "/api/gui/terminal", {"node_id": desk_id, "cmd": "whoami"})
        self.assertIn("alice", res["output"])

        # Raw shell is never available to visitors, even on the host's Saray desk.
        saray_desk = self.world_b["masa"].id
        st, res = _call(self.a, "POST", "/api/gui/terminal", {"node_id": saray_desk, "cmd": "uname -a", "remote": True})
        self.assertIn(st, (200, 403))
        if st == 200:
            self.assertEqual(res["mode"], "restricted")
            self.assertTrue(res["blocked"])

    def test_visitor_is_told_beforehand_where_writing_is_allowed(self) -> None:
        self._embark()
        desk = self.salon_desk.id
        listing = f"/api/gui/travel/remote-ls?path={self.k_b.format_path(desk)}"
        help_text = {"node_id": desk, "cmd": "help", "remote": True}
        st, res = _call(self.a, "GET", listing)
        self.assertEqual((st, res["writable"], [n["name"] for n in res["items"]]), (200, False, ["menu.txt"]))
        self.assertNotIn("write", _call(self.a, "POST", "/api/gui/terminal", help_text)[1]["output"])
        self.k_b.grant_access(desk, "alice", Role.ESYA_SAHIBI, by_actor="bob")
        self.assertTrue(_call(self.a, "GET", listing)[1]["writable"])
        self.assertIn("write <evrak>", _call(self.a, "POST", "/api/gui/terminal", help_text)[1]["output"])

    def test_a_visitor_changes_the_document_they_opened_and_no_other(self) -> None:
        """Names may hold blanks. The terminal takes a word for the name, so programs send it beside the command."""
        self._embark()
        desk = self.salon_desk.id
        self.k_b.grant_access(desk, "alice", Role.ESYA_SAHIBI, by_actor="bob")
        self.k_b.write_evrak(desk, "Toplantı notu.txt", "Pazartesi 10:00", owner="bob")

        def write(name: str, text: str, **more: object) -> dict:
            word = "-".join(name.split())
            body = {"node_id": desk, "cmd": f"write {word} {text}", "name": name, "remote": True, **more}
            return _call(self.a, "POST", "/api/gui/terminal", body)[1]

        def papers() -> dict[str, str]:
            return {p.name: self.k_b.read_evrak(p.id) for p in self.k_b.list_children(desk, NodeType.EVRAK)}
        self.assertEqual(write("Toplantı notu.txt", "Salı 14:00\niki satır")["output"], "Kaydedildi: Toplantı notu.txt")
        self.assertEqual(papers(), {"menu.txt": "cay 10", "Toplantı notu.txt": "Salı 14:00\niki satır"})
        refused = write("menu.txt", "Boş", new=True)
        self.assertTrue(refused["blocked"])
        self.assertIn("Başka bir ad verin", refused["output"])
        self.assertEqual(write("Alışveriş listesi.txt", "Süt", new=True)["output"], "Kaydedildi: Alışveriş listesi.txt")
        self.assertEqual(papers(), {"menu.txt": "cay 10", "Toplantı notu.txt": "Salı 14:00\niki satır", "Alışveriş listesi.txt": "Süt"})
        # As a person types it, and as cities send it that do not know the names beside the command.
        typed = {"node_id": desk, "cmd": "write not.txt bir iki", "remote": True}
        self.assertEqual(_call(self.a, "POST", "/api/gui/terminal", typed)[1]["output"], "Kaydedildi: not.txt")
        self.assertEqual(papers()["not.txt"], "bir iki")
        status, answer = _call(self.a, "POST", "/api/gui/terminal", {"node_id": None, "cmd": "read menu.txt", "remote": True})
        self.assertEqual((status, answer["error"]), (400, "node_id gerekli"))

    def test_visitor_reads_the_papers_of_a_desk_but_no_sealed_envelope(self) -> None:
        desk = self.salon_desk.id
        letter, _ = create_letter(self.k_b, desk, "davet.paper", owner="bob", body="Bahçede görüşelim.")
        envelope, _ = create_envelope(self.k_b, desk, "zarf.paper", owner="bob", sender="bob", recipient="ayse")
        enclose_in_envelope(self.k_b, envelope.id, letter.id, actor="bob")
        seal_envelope(self.k_b, envelope.id, actor="bob")
        city = DistraNetClient(self.net_url)
        city.request_visitor_token("alice")
        path = self.k_b.format_path(desk)
        self.assertIn("Bahçede", city.read_evrak(f"{path}/davet.paper")["content"])
        with self.assertRaises(NetworkError) as ctx:
            city.read_evrak(f"{path}/zarf.paper")
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIn("mühürlü", str(ctx.exception))

    def test_network_mutations_require_visitor_token(self) -> None:
        anon = DistraNetClient(self.net_url)
        with self.assertRaises(NetworkError) as ctx:
            anon.desk_terminal(self.salon_desk.id, "ls")
        self.assertEqual(ctx.exception.status_code, 401)
        with self.assertRaises(NetworkError) as ctx:
            anon.move_presence(self.cafe_b["salon"]["id"])
        self.assertEqual(ctx.exception.status_code, 401)

    def test_stale_human_presence_expires_but_agents_stay(self) -> None:
        oda_id = self.k_a.list_nodes_by_type(NodeType.ODA)[0].id
        self.k_a.move_presence(oda_id, actor="alice", actor_kind="human")
        self.assertEqual(_actors(build_presence(self.k_a), oda_id), {"alice": "human"})
        old = (datetime.now(UTC) - timedelta(seconds=DistraKernel.PRESENCE_TTL_SECONDS + 5)).isoformat()
        conn = self.k_a._connect_readonly()  # noqa: SLF001
        conn.execute("UPDATE sessions SET last_seen = ? WHERE actor = 'alice'", (old,))
        self.assertNotIn(oda_id, build_presence(self.k_a))
        self.k_a.join_room(oda_id, actor="ajan-1", actor_kind="agent", masa_name="ajan-masa", create_masa=True)
        conn.execute("UPDATE sessions SET last_seen = ? WHERE actor = 'ajan-1'", (old,))
        self.assertEqual(_actors(build_presence(self.k_a), oda_id), {"ajan-1": "agent"})

    def test_the_time_of_joining_is_that_of_the_present_stay(self) -> None:
        room = self.k_a.list_nodes_by_type(NodeType.ODA)[0].id
        conn = self.k_a._connect_readonly()  # noqa: SLF001
        old = (datetime.now(UTC) - timedelta(days=3)).isoformat(timespec="seconds")
        for enter in (
            lambda: self.k_a.move_presence(room, actor="alice"),
            lambda: self.k_a.join_room(room, actor="alice", create_masa=True),
        ):
            enter()
            conn.execute("UPDATE sessions SET joined_at = ? WHERE actor = 'alice'", (old,))
            self.assertEqual(enter().joined_at, old)  # has been here all the time
            conn.execute("UPDATE sessions SET last_seen = ? WHERE actor = 'alice'", (old,))
            self.assertGreater(enter().joined_at, old)  # went without a word and is back
            conn.execute("UPDATE sessions SET joined_at = ? WHERE actor = 'alice'", (old,))
            self.k_a.leave_room(room, "alice")
            self.assertGreater(enter().joined_at, old)

    def test_departure_clears_visitor_from_every_room(self) -> None:
        self._embark()
        _call(self.a, "POST", "/api/gui/presence", {"room_id": self.cafe_b["salon"]["id"]})
        _call(self.a, "POST", "/api/gui/travel/return", {})
        active_visitors = [
            s for room in build_presence(self.k_b).values() for s in room if s["actor_kind"] == "visitor"
        ]
        self.assertEqual(active_visitors, [])


class TestConnectionPoolDoesNotLeak(unittest.TestCase):
    def test_request_threads_release_their_sqlite_connections(self) -> None:
        import gc

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            k.bootstrap_world()
            gui = DistraGUIServer(k, port=0)
            gui.start_background()
            try:
                for _ in range(150):
                    st, _ = _call(f"http://127.0.0.1:{gui.port}", "GET", "/api/gui/presence")
                    self.assertEqual(st, 200)
                gc.collect()
                # One per live thread (main + server loop), never one per finished request.
                self.assertLessEqual(k.open_connection_count, 5)
            finally:
                gui.stop()
                k.close()
            self.assertEqual(k.open_connection_count, 0)


class TestRestrictedDeskTerminal(unittest.TestCase):
    def test_calc_is_safe_and_bounded(self) -> None:
        self.assertEqual(safe_calc("2 + 3 * 4"), 14)
        self.assertEqual(safe_calc("-(7 // 2) % 5"), 2)
        for bad in ("__import__('os')", "2 ** 1000000", "a + 1", "True + 1", "x" * 300):
            with self.assertRaises((ValueError, SyntaxError)):
                safe_calc(bad)

    def test_strict_acl_is_enforced_on_restricted_terminal(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp), strict_acl=True)
            world = k.bootstrap_world(ulke="u", arazi="a", beylik="b", egemen="sahip")
            bina = k.create_node(NodeType.BINA, "ofis", owner="sahip", parent_id=world["beylik"].id)
            kat = k.create_node(NodeType.KAT, "kat-1", owner="sahip", parent_id=bina.id)
            oda = k.create_node(NodeType.ODA, "oda", owner="sahip", parent_id=kat.id)
            masa = k.create_node(NodeType.MASA, "masa", owner="sahip", parent_id=oda.id)
            k.write_evrak(masa.id, "gizli.txt", "sir", owner="sahip")
            self.assertIn("gizli.txt", run_restricted_command(k, masa.id, "ls", actor="sahip")["output"])
            with self.assertRaises(PermissionDeniedError):
                run_restricted_command(k, masa.id, "read gizli.txt", actor="yabanci")
            k.close()


if __name__ == "__main__":
    unittest.main()
