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
from distra.realtime import RoomRealtimeHub  # noqa: E402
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
        time.sleep(RoomRealtimeHub.POSE_MIN_INTERVAL + 0.02)
        self.assertTrue(self.hub.publish_pose(self.k, self.room.id, "ali", x=1, y=0, z=0, yaw=0)["accepted"])
        self.assertEqual(self.hub.pose_stats["dropped_rate"], 4)

    def test_bad_coordinates(self) -> None:
        for bad in ({"x": "a"}, {"x": float("nan")}, {"x": 1e6}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.hub.publish_pose(self.k, self.room.id, "ali", **{"x": 0, "y": 0, "z": 0, "yaw": 0, **bad})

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


if __name__ == "__main__":
    unittest.main()
