"""#47: live positions inside a room — hub rules, GUI route and the visitor path through the host."""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer  # noqa: E402
from distra.kernel import DistraKernel, PermissionDeniedError  # noqa: E402
from distra.network import DistraNetServer  # noqa: E402
from distra.public_spaces import create_cafe_venue  # noqa: E402
from distra.realtime import OUTDOORS, RoomRealtimeHub  # noqa: E402
from distra.travel import add_route  # noqa: E402


def call(base: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    req = urllib.request.Request(base + path, method="POST" if body is not None else "GET",
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read() or b"{}")


NEXT_POSE = RoomRealtimeHub.POSE_MIN_INTERVAL + 0.02  # the clock of Windows goes on by 16 ms at a time


class HubRules(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.k = DistraKernel(Path(self.tmp.name))
        self.room = self.k.bootstrap_world(egemen="ali")["oda"]
        self.k.move_presence(self.room.id, actor="ali")
        self.hub = RoomRealtimeHub()

    def tearDown(self) -> None:
        self.k.close()
        self.tmp.cleanup()

    def test_member_shares_pose_and_subscribers_receive_it(self) -> None:
        q = self.hub.subscribe(self.room.id)
        self.assertTrue(self.hub.publish_pose(self.k, self.room.id, "ali", x=1.5, y=0, z=-0.5, yaw=0.3)["accepted"])
        ev = q.get_nowait()
        self.assertEqual((ev["type"], ev["actor"], ev["x"], ev["z"], ev["yaw"]), ("pose", "ali", 1.5, -0.5, 0.3))
        self.assertEqual(self.hub.snapshot(self.room.id)["poses"]["ali"]["x"], 1.5)

    def test_outsider_cannot_share_a_pose(self) -> None:
        with self.assertRaises(PermissionDeniedError):
            self.hub.publish_pose(self.k, self.room.id, "yabanci", x=0, y=0, z=0, yaw=0)

    def test_rate_is_limited(self) -> None:
        results = [self.hub.publish_pose(self.k, self.room.id, "ali", x=i * 0.1, y=0, z=0, yaw=0)["accepted"]
                   for i in range(5)]
        self.assertEqual(results, [True, False, False, False, False])
        time.sleep(NEXT_POSE)
        self.assertTrue(self.hub.publish_pose(self.k, self.room.id, "ali", x=1, y=0, z=0, yaw=0)["accepted"])
        self.assertEqual(self.hub.pose_stats["dropped_rate"], 4)

    def test_bad_coordinates(self) -> None:
        for bad in ({"x": "a"}, {"x": float("nan")}, {"x": 1e6}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.hub.publish_pose(self.k, self.room.id, "ali", **{"x": 0, "y": 0, "z": 0, "yaw": 0, **bad})

    def test_who_has_no_stream_any_more_leaves(self) -> None:
        """At once, if the line was dead for a while, and never, while they are connected to another process."""
        now = time.monotonic()
        for dead, moved, elsewhere, stays in ((False, 20, None, True), (True, 20, None, False), (True, 1, None, True),
                                              (True, 20, "alive", True), (True, 20, "pose", True)):
            with self.subTest(dead=dead, moved=moved, elsewhere=elsewhere):
                self.k.move_presence(self.room.id, actor="ali")
                stream = self.hub.subscribe_world("ali", "human")
                self.hub.publish_pose(self.k, self.room.id, "ali", x=0, y=0, z=0, yaw=0)
                pose = self.hub.get_poses(self.room.id)["ali"]
                self.hub._active["ali"] = ("human", now - moved)  # noqa: SLF001
                self.hub._elsewhere.clear()  # noqa: SLF001
                if elsewhere:
                    self.hub._receive({**pose, "t": 0, "actors": ["ali"], "type": elsewhere})  # noqa: SLF001
                self.hub.unsubscribe_world(stream, dead=dead)
                self.hub._tick(self.k)  # noqa: SLF001
                self.assertEqual("ali" in self.hub.get_poses(self.room.id), stays)
                self.assertEqual([s.actor for s in self.k.list_room_sessions(self.room.id)] == ["ali"], stays)
                time.sleep(NEXT_POSE)

    def test_who_is_silent_on_an_open_stream_leaves_once(self) -> None:
        """A proxy on the way keeps the line of a computer that has fallen asleep open."""
        self.addCleanup(self.hub.unsubscribe_world, self.hub.subscribe_world("ali", "human"))

        def is_there(quiet: float) -> list[bool]:
            """With a position and with a session, when the page has been silent for so long."""
            self.hub._active["ali"] = ("human", time.monotonic() - quiet)  # noqa: SLF001
            self.hub._tick(self.k)  # noqa: SLF001
            return ["ali" in self.hub.get_poses(self.room.id), bool(self.k.list_room_sessions(self.room.id))]

        where: dict = {"x": 0, "y": 0, "z": 0, "yaw": 0, "seat": "masa:0"}
        self.hub.publish_pose(self.k, self.room.id, "ali", **where)
        self.assertEqual(is_there(quiet=20), [True, True])
        self.hub._receive({"type": "alive", "actors": ["ali"]})  # noqa: SLF001
        self.assertEqual(is_there(quiet=40), [True, True])  # another process hears from them
        self.hub._elsewhere.clear()  # noqa: SLF001
        self.assertEqual(is_there(quiet=40), [False, False])
        self.assertEqual(self.hub._seats, {})  # noqa: SLF001
        # The 2D page of the same person may go on: what it keeps alive is not taken from them again and again.
        self.k.move_presence(self.room.id, actor="ali")
        self.assertEqual(is_there(quiet=40), [False, True])
        time.sleep(NEXT_POSE)
        self.assertTrue(self.hub.publish_pose(self.k, self.room.id, "ali", **where)["accepted"])
        self.assertEqual(is_there(quiet=0), [True, True])

    def test_old_poses_leave_the_snapshot(self) -> None:
        self.hub.publish_pose(self.k, self.room.id, "ali", x=0, y=0, z=0, yaw=0)
        self.hub._poses[self.room.id]["ali"]["_at"] -= RoomRealtimeHub.POSE_TTL + 1  # noqa: SLF001
        self.assertEqual(self.hub.get_poses(self.room.id), {})


class VisitorPath(unittest.TestCase):
    """A visitor's pose goes through their own GUI to the host's hub, where the host sees it."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(self.tmp.name)
        self.k_b = DistraKernel(root / "b", strict_acl=True)
        self.k_b.bootstrap_world(ulke="ozbekistan", arazi="taskent-b", beylik="taskent", egemen="bob")
        self.cafe = create_cafe_venue(self.k_b, name="chorsu-kafe", access="open", owner="bob")
        self.k_a = DistraKernel(root / "a")
        self.k_a.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")
        self.net_b = DistraNetServer(self.k_b, port=0)
        self.gui_a = DistraGUIServer(self.k_a, port=0)
        for srv in (self.net_b, self.gui_a):
            srv.start_background()
        self.a = f"http://127.0.0.1:{self.gui_a.port}"
        self.route = add_route(self.k_a, name="Taskent", endpoint=f"http://127.0.0.1:{self.net_b.port}", vehicle="otobus")

    def tearDown(self) -> None:
        for srv in (self.gui_a, self.net_b):
            srv.stop()
        self.k_a.close()
        self.k_b.close()
        self.tmp.cleanup()

    def test_visitor_pose_reaches_the_host(self) -> None:
        st, emb = call(self.a, "/api/gui/travel/embark", {"route_id": self.route["id"], "actor": "alice"})
        self.assertEqual(st, 200, emb)
        giris = self.cafe["giris"]["id"]
        st, res = call(self.a, "/api/gui/pose", {"room_id": giris, "x": 0.8, "y": 0, "z": 1.2, "yaw": 1.0,
                                                 "remote": True})
        self.assertEqual(st, 200, res)
        self.assertTrue(res["accepted"])
        self.assertEqual(self.net_b.realtime_hub.get_poses(giris)["alice"]["z"], 1.2)
        # the visitor cannot publish for a room they are not in
        st, res = call(self.a, "/api/gui/pose", {"room_id": self.cafe["salon"]["id"], "x": 0, "y": 0, "z": 0,
                                                 "yaw": 0, "remote": True})
        self.assertIn(st, (403, 502), res)

    def test_who_still_walks_to_the_bus_is_seen_until_they_get_on(self) -> None:
        here = {"actor": "alice", "room_id": None, "x": -7, "y": 0, "z": 13, "yaw": 0}
        for boarding in (True, False):
            with self.subTest(boarding=boarding):
                time.sleep(NEXT_POSE)
                self.assertEqual(call(self.a, "/api/gui/pose", here)[0], 200)
                st, emb = call(self.a, "/api/gui/travel/embark",
                               {"route_id": self.route["id"], "actor": "alice", "boarding": boarding})
                self.assertEqual(st, 200, emb)
                self.assertEqual("alice" in self.gui_a.realtime_hub.get_poses(OUTDOORS), boarding)
                call(self.a, "/api/gui/pose", {**here, "gone": True})
                self.assertNotIn("alice", self.gui_a.realtime_hub.get_poses(OUTDOORS))


if __name__ == "__main__":
    unittest.main()
