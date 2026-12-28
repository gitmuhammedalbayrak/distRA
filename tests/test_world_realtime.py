"""The live world on one stream: who sees, hears and may do what, at home and on a visit.

The host city runs its two servers with separate hubs, as `distra gui` and `distra serve` do. So everything that
passes between a visitor and the people of the city also passes between two hubs.
"""

from __future__ import annotations

import contextlib
import http.client
import json
import socket
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer
from distra.gui_routes import POST_ROUTES
from distra.gui_routes._changes import CHANGES
from distra.kernel import DistraKernel
from distra.network import DistraNetClient, DistraNetServer, NetworkAuth, NetworkError
from distra.ollama_agent import OllamaError
from distra.ontology import NodeType, Role
from distra.public_spaces import create_cafe_venue
from distra.realtime import Frame, RoomRealtimeHub, WorldSubscription
from distra.travel import _current_visit, add_route, hang_up
from distra.village import add_room_decor, decor_changes


def call(base: str, path: str, body: Any = None, token: str = "") -> tuple[int, dict]:
    headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})}
    data = body if body is None or isinstance(body, bytes) else json.dumps(body).encode()
    request = urllib.request.Request(base + path, data=data, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=20) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read())


def now_ms() -> int:
    return int(time.time() * 1000)


def until(condition: Any, seconds: float = 5.0, what: str = "") -> None:
    end = time.monotonic() + seconds
    while not condition():
        if time.monotonic() > end:
            raise AssertionError(f"not within {seconds} s: {what or condition}")
        time.sleep(0.01)


class Stream:
    """An event stream, read as a browser does."""

    def __init__(self, base: str, path: str, token: str = "") -> None:
        connection = http.client.HTTPConnection(base.removeprefix("http://"), timeout=20)
        connection.request("GET", path, headers={"Authorization": f"Bearer {token}"} if token else {})
        self._socket = connection.sock
        self._response = connection.getresponse()
        self.status = self._response.status
        self.lines: list[str] = []
        self.events: list[dict] = []
        self.ended = False
        self._news = threading.Condition()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        try:
            for line in self._response:
                with self._news:
                    self.lines.append(line.decode().rstrip("\n"))
                    if line.startswith(b"data: "):
                        self.events.append(json.loads(line[6:]))
                    self._news.notify_all()
        except OSError:
            pass
        with self._news:
            self.ended = True
            self._news.notify_all()

    def find(self, kind: str, **fields: Any) -> dict | None:
        return next((e for e in self.events if e["type"] == kind and all(e.get(k) == v for k, v in fields.items())), None)

    def wait(self, kind: str, seconds: float = 5.0, **fields: Any) -> dict:
        """The first event of this kind with these values."""
        with self._news:
            self._news.wait_for(lambda: self.find(kind, **fields) or self.ended, seconds)
            event = self.find(kind, **fields)
            if event is None:
                raise AssertionError(f"no {kind} {fields} on the stream, last: {self.events[-4:]}")
            return event

    def room(self, room_id: str) -> list[dict]:
        """The list of a room according to the last news."""
        news = [e["presence"].get(room_id, []) if e["type"] == "hello" else e["people"] for e in list(self.events)
                if e["type"] == "hello" or e["type"] == "presence" and e["room_id"] == room_id]
        return news[-1] if news else []

    def people(self, room_id: str) -> list[str]:
        return [person["actor"] for person in self.room(room_id)]

    def lines_heard(self) -> dict[str, dict]:
        """Everything said, by id. What is said while a new full state is on its way comes as a part of that."""
        return {line["id"]: line for e in list(self.events)
                for line in (e["chat"] if e["type"] == "hello" else [e] if e["type"] == "chat" else [])}

    def wait_end(self, seconds: float = 5.0) -> None:
        with self._news:
            self._news.wait_for(lambda: self.ended, seconds)
        if not self.ended:
            raise AssertionError("the stream goes on")

    def forget(self) -> None:
        with self._news:
            self.events.clear()

    def close(self) -> None:
        with contextlib.suppress(OSError):  # it may have ended already
            self._socket.shutdown(socket.SHUT_RDWR)
        self._socket.close()


class Someone:
    """A person and their browser page. With a token they are a visitor and talk to the `distra serve` of the host."""

    def __init__(self, base: str, name: str, token: str = "") -> None:
        self.base, self.name, self.token = base, name, token
        self.load_page()

    def load_page(self) -> None:
        self.number = now_ms()  # a page counts its positions from the time at which it was loaded

    def post(self, what: str, body: Any) -> tuple[int, dict]:
        if self.token:
            return call(self.base, f"/api/v1/{what}", body, self.token)
        return call(self.base, f"/api/gui/{what}", {**body, "actor": self.name} if isinstance(body, dict) else body)

    def pose(self, room_id: str | None, **more: Any) -> tuple[int, dict]:
        self.number += 1
        return self.post("pose", {"room_id": room_id, "x": 0, "y": 0, "z": 0, "yaw": 0, "seq": self.number,
                                  "ct": now_ms(), **more})

    def enter(self, room_id: str | None, **more: Any) -> None:
        answer = self.pose(room_id, enter=True, **more)
        if answer != (200, {"accepted": True}):
            raise AssertionError(f"{self.name} could not enter: {answer}")


class WorldCase(unittest.TestCase):
    """Taşkent with a palace and a café that is open to visitors, and bob, its owner."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.root = Path(cls.tmp.name)
        cls.k = DistraKernel(cls.root / "b", strict_acl=True)
        cls.k_net = DistraKernel(cls.root / "b", strict_acl=True)
        world = cls.k.bootstrap_world(ulke="ozbekistan", arazi="taskent-b", beylik="taskent", egemen="bob")
        cls.cafe = create_cafe_venue(cls.k, name="chorsu-kafe", access="open", owner="bob")
        cls.giris, cls.salon, cls.office = (cls.cafe[room]["id"] for room in ("giris", "salon", "personel_ofisi"))
        cls.palace = world["oda"].id
        cls.gui, cls.net = DistraGUIServer(cls.k, port=0), DistraNetServer(cls.k_net, port=0)
        cls.here, cls.there = f"http://127.0.0.1:{cls.gui.port}", f"http://127.0.0.1:{cls.net.port}"
        for server, kernel in ((cls.gui, cls.k), (cls.net, cls.k_net)):
            server.start_background()
            cls.addClassCleanup(kernel.close)
            cls.addClassCleanup(server.stop)
        until(lambda: cls.gui.realtime_hub.peers and cls.net.realtime_hub.peers, what="the hubs find each other")

    def setUp(self) -> None:
        self.bob = Someone(self.here, "bob")
        self.addCleanup(self.bob.post, "presence", {"room_id": None})
        self.addCleanup(self.bob.post, "pose", {"gone": True})

    def visitor(self, name: str) -> Someone:
        status, answer = call(self.there, "/api/v1/auth/visitor", {"actor": name, "target_bina": "chorsu-kafe"})
        self.assertEqual(status, 200, answer)
        someone = Someone(self.there, name, answer["token"])
        self.addCleanup(someone.post, "travel/depart", {})
        return someone

    def watch(self, someone: Someone, path: str = "") -> Stream:
        """What this person's browser hears."""
        world = "/api/v1/realtime/world" if someone.token else f"/api/gui/realtime/world?actor={someone.name}"
        stream = Stream(someone.base, path or world, someone.token)
        self.addCleanup(stream.close)
        stream.wait("snapshot" if "events" in path else "hello")
        return stream

    def moderate(self, name: str, action: str) -> None:
        status, answer = self.bob.post("venues/moderate", {"building_id": self.cafe["bina"]["id"], "target_actor": name,
                                                           "action": action})
        self.assertEqual(status, 200, answer)


class Positions(WorldCase):
    def test_everybody_sees_a_visitor_walk_in_and_away(self) -> None:
        ayla = self.visitor("ayla")
        bobs, aylas = self.watch(self.bob), self.watch(ayla)
        self.bob.enter(self.salon, x=1.25, w=7.5, mode="walk", look="m03")
        ayla.enter(self.giris, x=-0.5, yaw=1.5)
        step = bobs.wait("pose", actor="ayla")
        self.assertEqual((step["room_id"], step["x"], step["yaw"], step["kind"], step["mode"], step["seq"]),
                         (self.giris, -0.5, 1.5, "visitor", "stand", ayla.number))
        self.assertLess(abs(step["t"] - now_ms()), 5000)
        until(lambda: bobs.people(self.giris) == ["ayla"])
        step = aylas.wait("pose", actor="bob")
        self.assertEqual((step["room_id"], step["x"], step["w"], step["kind"], step["mode"], step["look"]),
                         (self.salon, 1.25, 7.5, "human", "walk", "m03"))
        ayla.enter(None, x=80, z=-12)
        self.assertEqual(bobs.wait("pose", actor="ayla", room_id=None)["z"], -12)
        until(lambda: bobs.people(self.giris) == [])
        self.assertEqual(ayla.post("pose", {"gone": True, "ct": now_ms()}), (200, {"accepted": True}))
        bobs.wait("pose_gone", actor="ayla")

    def test_a_new_page_gets_the_whole_picture_first(self) -> None:
        defne, chair = self.visitor("defne"), f"{self.salon}:sandalye#1"
        defne.enter(self.salon, mode="sit", seat=chair)
        defne.post("chat/send", {"room_id": self.salon, "text": "Merhaba!"})
        defne.post("voice/state", {"room_id": self.salon, "mic_on": True})
        defne.post("typing", {"room_id": self.salon, "on": True})
        until(lambda: (self.salon, "defne") in self.gui.realtime_hub._typing)  # noqa: SLF001
        stream = self.watch(self.bob)
        hello = stream.events[0]
        self.assertEqual([hello[key] for key in ("type", "you", "kind", "land")], ["hello", "bob", "human", "taskent-b"])
        self.assertEqual([(p["actor"], p["mode"], p["seat"]) for p in hello["poses"]], [("defne", "sit", chair)])
        self.assertEqual(hello["seats"], {chair: "defne"})
        self.assertEqual([p["actor"] for p in hello["presence"][self.salon]], ["defne"])
        self.assertEqual(hello["typing"], {self.salon: ["defne"]})
        self.assertTrue(hello["voice"][self.salon]["defne"]["mic_on"])
        self.assertIn("Merhaba!", [line["text"] for line in hello["chat"]])
        self.assertLess(abs(hello["now"] - now_ms()), 5000)
        self.assertEqual(stream.lines[0], "retry: 1000")  # a lost line is dialled again at once
        stream.wait("ping")

    def test_people_stay_where_they_are_until_somebody_looks(self) -> None:
        hub, chair = self.gui.realtime_hub, f"{self.salon}:sandalye#2"
        until(lambda: not hub._world, what="nobody is watching")  # noqa: SLF001
        gonca = self.visitor("gonca")
        self.watch(gonca)
        gonca.enter(self.salon, x=2, mode="sit", seat=chair)
        until(lambda: "gonca" in hub.get_poses(self.salon))
        time.sleep(1.6)  # long enough to compare the position with the list of people, which is an old one here
        sub = hub.subscribe_world("bob", "human")
        self.addCleanup(hub.unsubscribe_world, sub)
        hub._tick(self.k)  # noqa: SLF001
        self.assertEqual(hub.get_poses(self.salon)["gonca"]["seat"], chair)
        self.assertEqual(self.watch(self.bob).events[0]["seats"], {chair: "gonca"})

    def test_a_room_goes_while_somebody_is_in_it(self) -> None:
        """Until their page knows it, the positions of this person are dropped without an error."""
        floor = self.k.get_node(self.palace).parent_id
        status, made = self.bob.post("layout/build", {"kind": "oda", "name": "Geçici", "parent_id": floor})
        self.assertEqual(status, 200, made)
        self.bob.enter(made["room_id"], x=1)
        self.assertEqual(self.bob.post("layout/take-down", {"node_id": made["room_id"]})[0], 200)
        gone = (200, {"accepted": False, "reason": "gone"})
        until(lambda: self.bob.pose(made["room_id"], x=2) == gone)
        self.assertEqual(self.bob.pose(made["room_id"], x=2, enter=True), gone)
        self.bob.enter(self.palace)

    def test_a_position_counts_only_where_one_is(self) -> None:
        emre = self.visitor("emre")
        self.assertEqual(emre.pose(self.giris)[0], 403)  # not there yet
        for closed in (self.office, self.palace):
            self.assertIn(emre.pose(closed, enter=True)[0], (400, 403), closed)
        self.assertEqual(emre.pose("yok", enter=True)[1], {"accepted": False, "reason": "gone"})
        emre.enter(self.giris)
        self.assertEqual(emre.pose(self.salon)[0], 403)
        self.assertEqual(emre.pose(None)[0], 403)
        self.assertEqual(emre.pose(self.giris, x=1), (200, {"accepted": True}))

    def test_an_overtaken_position_is_dropped(self) -> None:
        def old(newest: int) -> tuple[int, dict]:
            return 200, {"accepted": False, "reason": "old", "newest": newest}

        filiz, hub = self.visitor("filiz"), self.net.realtime_hub
        filiz.enter(self.giris, x=1)
        filiz.pose(self.giris, x=2)
        mine = filiz.number
        self.assertEqual(filiz.pose(self.giris, x=9, seq=mine - 1), old(mine))
        # The page is loaded again: its first position counts, a late goodbye of the old page does not.
        page = filiz.number
        goodbye = {"gone": True, "ct": now_ms()}
        time.sleep(0.05)
        filiz.load_page()
        filiz.enter(self.salon, x=3)
        other = filiz.number
        filiz.post("pose", goodbye)
        self.assertEqual(hub.get_poses(self.salon)["filiz"]["x"], 3)
        # The old window hears every time that a newer one has taken over (the number is not one of its own), and stops.
        for n in range(4):
            self.assertEqual(filiz.pose(self.giris, seq=page + n, enter=n == 0), old(other))
        self.assertEqual(hub.get_poses(self.salon)["filiz"]["x"], 3)
        # Another computer, with another clock, takes over by entering.
        self.assertEqual(filiz.pose(self.salon, x=4, seq=5000, ct=6000), old(other))
        self.assertEqual(filiz.pose(self.salon, x=5, seq=5001, ct=6001, enter=True), (200, {"accepted": True}))

    def test_a_farewell_is_the_last_word(self) -> None:
        ferda, hub = self.visitor("ferda"), self.net.realtime_hub
        ferda.enter(self.giris, x=1)
        before = now_ms()
        ferda.post("pose", {"gone": True, "seq": ferda.number, "ct": now_ms()})
        # A step that was still on the way when the page was closed.
        self.assertEqual(ferda.pose(self.giris, x=2, ct=before)[1], {"accepted": False, "reason": "old", "newest": None})
        self.assertNotIn("ferda", hub.get_poses(self.giris))
        # Somebody closes an older page in the background: the person goes on in the newer one.
        page = ferda.number
        time.sleep(0.05)
        ferda.load_page()
        ferda.enter(self.giris, x=3)
        ferda.post("pose", {"gone": True, "seq": page, "ct": now_ms()})
        self.assertEqual(hub.get_poses(self.giris)["ferda"]["x"], 3)

    def test_a_step_that_comes_after_the_way_home(self) -> None:
        rana, hub = self.visitor("rana"), self.net.realtime_hub
        rana.enter(None, x=1)
        before = now_ms()
        rana.enter(None, x=2)
        hub.leave(self.k_net, "rana", "visitor")
        for ct in (before, now_ms()):  # the one before the last, and the last one, of which nobody has heard yet
            self.assertEqual(rana.pose(None, x=2, ct=ct)[1], {"accepted": False, "reason": "old", "newest": None})
        time.sleep(0.05)
        rana.enter(None, x=3)  # the next visit
        self.assertEqual(rana.pose(None, x=4), (200, {"accepted": True}))

    def test_too_many_positions(self) -> None:
        gul = self.visitor("gul")
        gul.enter(self.giris)
        answers = [gul.pose(self.giris, x=n / 10)[1] for n in range(25)]
        self.assertIn({"accepted": False, "reason": "rate"}, answers)
        self.assertGreater(answers.count({"accepted": True}), 3)

    def test_a_closed_browser_leaves_soon(self) -> None:
        hale = self.visitor("hale")
        bobs, hales = self.watch(self.bob), self.watch(hale)
        hale.enter(self.giris)
        bobs.wait("pose", actor="hale")
        with mock.patch.object(self.net.realtime_hub, "LEAVE_AFTER", 0.3):
            hales.close()
            bobs.wait("pose_gone", actor="hale")
        until(lambda: bobs.people(self.giris) == [])

    def test_a_computer_falls_asleep_behind_a_proxy(self) -> None:
        """Its stream stays open, but nobody answers any more. A hidden tab does answer, so its person stays."""
        ipek, jülide = self.visitor("ipek"), self.visitor("jülide")
        bobs = self.watch(self.bob)
        with mock.patch.multiple(self.net.realtime_hub, SILENT_AFTER=1.5, HEARTBEAT=0.5):
            for someone in (ipek, jülide):
                self.watch(someone)
                someone.enter(self.giris, mode="sit", seat=f"{self.giris}:{someone.name}#0")
                bobs.wait("pose", actor=someone.name)

            def answer_until_ipek_is_gone() -> bool:
                self.assertEqual(jülide.pose(self.giris), (200, {"accepted": True}))
                time.sleep(0.5)
                return bobs.find("pose_gone", actor="ipek") is not None
            until(answer_until_ipek_is_gone)
            until(lambda: bobs.people(self.giris) == ["jülide"])
            bobs.wait("seat", seat=f"{self.giris}:ipek#0", actor=None)
            self.assertIsNone(bobs.find("pose_gone", actor="jülide"))
            self.assertEqual(self.bob.post("chat/send", {"text": "Uyudun mu?", "mode": "whisper", "to": "ipek",
                                                         "room_id": self.giris})[1]["reason"], "absent")
            # The computer wakes up. The city has forgotten her, so the page enters again on the same stream.
            self.assertEqual(ipek.pose(self.giris)[0], 403)
            bobs.forget()
            ipek.enter(self.giris)
            bobs.wait("pose", actor="ipek")

    def test_only_who_has_no_position_for_long_may_be_shown_anywhere(self) -> None:
        def placeless(stream: Stream) -> dict[str, bool]:
            return {person["actor"]: person.get("placeless", False) for person in stream.room(self.salon)}

        jale, kaan = self.visitor("jale"), self.visitor("kaan")
        bobs = self.watch(self.bob)
        self.watch(kaan)  # his 3D view is open, but still loading
        with mock.patch.object(RoomRealtimeHub, "PLACELESS_AFTER", 2.0):
            for someone in (jale, kaan):
                self.assertEqual(someone.post("presence", {"room_id": self.salon})[0], 200)
            until(lambda: placeless(bobs) == {"jale": False, "kaan": False})
            until(lambda: placeless(bobs) == {"jale": True, "kaan": False}, 10)
            self.assertEqual(placeless(self.watch(self.bob)), {"jale": True, "kaan": False})  # a new page knows it at once
            with mock.patch.object(self.gui.realtime_hub, "_began", time.monotonic()):  # the other server has told nothing yet
                self.assertEqual(placeless(self.watch(self.bob)), {"jale": False, "kaan": False})
            jale.enter(self.salon)
            until(lambda: placeless(bobs) == {"jale": False, "kaan": False})
            jale.post("pose", {"gone": True, "ct": now_ms()})
            bobs.wait("pose_gone", actor="jale")
            self.assertEqual(placeless(self.watch(self.bob)), {"jale": False, "kaan": False})  # she was here just now

    def test_other_programs_move_people_too(self) -> None:
        bobs = self.watch(self.bob)
        self.k.join_room(self.salon, actor="ajan-kapi", actor_kind="agent", create_masa=False)
        until(lambda: bobs.people(self.salon) == ["ajan-kapi"], 3)
        self.k.leave_room(self.salon, "ajan-kapi")
        until(lambda: bobs.people(self.salon) == [], 3)

    def test_positions_do_not_write_to_the_database(self) -> None:
        ilgaz = self.visitor("ilgaz")
        ilgaz.enter(self.giris)
        with mock.patch.object(self.k_net, "_tx", side_effect=AssertionError("a write")):
            for n in range(5):
                time.sleep(self.net.realtime_hub.POSE_MIN_INTERVAL)  # as fast as a page sends them
                self.assertEqual(ilgaz.pose(self.giris, x=n), (200, {"accepted": True}))

    def test_nonsense_is_refused(self) -> None:
        irem = self.visitor("irem")
        for someone in (irem, self.bob):
            someone.enter(self.giris)
            at = {"room_id": self.giris, "x": 0, "y": 0, "z": 0, "yaw": 0}
            for what, body in (
                ("pose", {**at, "x": "a"}), ("pose", {**at, "z": None}), ("pose", {**at, "yaw": []}),
                ("pose", {**at, "x": 1e6}), ("pose", {**at, "x": 10 ** 400}), ("pose", {**at, "x": float("nan")}),
                ("pose", {**at, "mode": "fly"}),
                ("pose", {**at, "room_id": 7}), ("pose", {**at, "room_id": ["a"]}), ("pose", {**at, "look": "<b>"}),
                ("seat", {**at, "seat": {"a": 1}}), ("seat", {**at, "seat": "s" * 500}), ("act", {**at, "act": "fly"}),
                ("act", {**at, "act": {}}), ("typing", {**at, "on": True, "room_id": {}}),
                ("chat/send", {**at, "text": ""}), ("chat/send", {**at, "text": 5}), ("chat/send", at),
                ("chat/send", {**at, "text": "a", "mode": "sing"}), ("chat/send", {**at, "text": "a", "mode": "whisper"}),
                ("agent-chat", {**at, "agent": ["x"]}), ("agent-chat", {**at, "question": 5}),
                ("voice/state", {**at, "room_id": []}), ("voice/signal", {**at, "to_actor": 5, "signal_type": {}}),
                *((what, body) for what in ("pose", "seat", "act", "typing", "chat/send", "agent-chat")
                  for body in ([], "a", 1)),
            ):
                with self.subTest(what=what, body=body, name=someone.name):
                    status, answer = someone.post(what, json.loads(json.dumps(body)))
                    self.assertIn(status, (400, 403), answer)
            for act in ("wave", "read"):
                self.assertEqual(someone.post("act", {"room_id": self.giris, "act": act}), (200, {"accepted": True}))
            for body in (b"{", b"\xff", b"9" * 5000, b"[" * 100_000):
                self.assertEqual(someone.post("pose", body)[0], 400, body[:9])
        self.assertEqual(irem.post("evrak/receive", {"parent_path": 5, "evrak_name": [], "content": {}})[0], 400)

    def test_a_name_is_not_enough(self) -> None:
        jale = self.visitor("jale")
        jale.enter(self.giris)
        for what in ("seat", "act", "typing", "pose", "chat/send", "agent-chat", "presence", "travel/depart"):
            body = {"actor": "jale", "room_id": self.giris, "text": "ben jale"}
            self.assertEqual(call(self.there, f"/api/v1/{what}", body)[0], 401, what)
        self.assertEqual(call(self.there, "/api/v1/realtime/world?actor=jale")[0], 401)
        # With a token one is always the person of the token.
        jale.post("chat/send", {"actor": "bob", "room_id": self.giris, "text": "ben bob"})
        self.assertEqual(self.net.realtime_hub.get_chat_history(self.giris)[-1]["actor"], "jale")


class Seats(WorldCase):
    def test_first_come_first_served(self) -> None:
        kaan, salon = self.visitor("kaan"), self.salon
        chair, bench = f"{salon}:sandalye#0", f"{salon}:bank#1"
        bobs = self.watch(self.bob)
        self.bob.enter(salon)
        kaan.enter(salon)
        self.assertEqual(kaan.post("seat", {"room_id": salon, "seat": chair}), (200, {"ok": True, "seat": chair}))
        bobs.wait("seat", seat=chair, actor="kaan")
        self.assertEqual(self.bob.post("seat", {"room_id": salon, "seat": chair}), (409, {"error": "seat_taken", "by": "kaan"}))
        self.bob.pose(salon, mode="sit", seat=chair)  # a position does not take a seat from anybody either
        self.assertIsNone(self.gui.realtime_hub.get_poses(salon)["bob"]["seat"])
        # One seat per person; it is free again after standing up, walking away and leaving.
        kaan.post("seat", {"room_id": salon, "seat": bench})
        bobs.wait("seat", seat=chair, actor=None)
        kaan.post("seat", {"room_id": salon, "seat": None})
        bobs.wait("seat", seat=bench, actor=None)
        for leave in (lambda: kaan.enter(None), lambda: kaan.post("pose", {"gone": True})):
            kaan.enter(salon, mode="sit", seat=chair)
            until(lambda: self.gui.realtime_hub.get_poses(salon).get("kaan", {}).get("seat") == chair)
            bobs.forget()
            leave()
            bobs.wait("seat", seat=chair, actor=None)

    def test_a_seat_can_only_be_taken_where_it_stands(self) -> None:
        nur = self.visitor("nur")
        sofa = add_room_decor(self.k, self.salon, "koltuk-tekli")[-1]["id"]
        desk = self.k.ensure_node(NodeType.MASA, "gizli-masa", owner="bob", parent_id=self.office).id
        nur.enter(self.giris)
        for seat in (f"{desk}:0", f"{sofa}:0", f"{self.palace}:0"):
            status, answer = nur.post("seat", {"room_id": self.giris, "seat": seat})
            self.assertEqual((status, answer["reason"]), (404, "absent"))
            nur.pose(self.giris, mode="sit", seat=seat)
            self.assertIsNone(self.net.realtime_hub.get_poses(self.giris)["nur"]["seat"])
        nur.enter(None)
        self.assertEqual(nur.post("seat", {"room_id": None, "seat": f"{sofa}:0"})[0], 404)
        self.assertEqual(nur.post("seat", {"room_id": None, "seat": "bank-meydan:1"})[0], 200)
        nur.enter(self.salon, mode="sit", seat=f"{sofa}:0")
        self.assertEqual(self.net.realtime_hub.get_poses(self.salon)["nur"]["seat"], f"{sofa}:0")
        # Somebody carries the sofa away under her: she stays seated until her page knows it.
        with decor_changes(self.k) as decor:
            decor[self.giris] = [decor[self.salon].pop()]
        nur.pose(self.salon, mode="sit", seat=f"{sofa}:0")
        self.assertEqual(self.net.realtime_hub.get_poses(self.salon)["nur"]["seat"], f"{sofa}:0")

    def test_two_people_reach_for_one_seat(self) -> None:
        """Through two servers at the same moment: in the end both agree on who sits there."""
        leyla, hubs = self.visitor("leyla"), (self.gui.realtime_hub, self.net.realtime_hub)
        for someone in (self.bob, leyla):
            someone.enter(self.salon)
        for n in range(10):
            seat = f"{self.salon}:koltuk#{n}"
            hands = [threading.Thread(target=someone.post, args=("seat", {"room_id": self.salon, "seat": seat}))
                     for someone in (self.bob, leyla)]
            for hand in hands:
                hand.start()
            for hand in hands:
                hand.join()

            def sitting(seat: str = seat) -> set[str]:
                return {hub._seats[seat]["actor"] if seat in hub._seats else "" for hub in hubs}  # noqa: SLF001
            until(lambda: len(sitting()) == 1 and "" not in sitting(), what=seat)

    def test_a_chair_is_still_taken_after_one_of_the_programs_has_slept(self) -> None:
        """It then takes everybody of whom it has not heard for gone, and their chairs for free, until it hears of them again."""
        olga, chair, here = self.visitor("olga"), f"{self.salon}:tabure#0", {"room_id": self.salon}
        gui, net = self.gui.realtime_hub, self.net.realtime_hub

        def sitting() -> list[str]:
            return [hub._seats[chair]["actor"] if chair in hub._seats else "" for hub in (gui, net)]  # noqa: SLF001

        def sleep() -> None:
            net._poses[self.salon]["bob"]["_at"] -= net.POSE_TTL + 1  # noqa: SLF001
            net._tick(self.k_net)  # noqa: SLF001
            self.assertEqual(sitting(), ["bob", ""])
        olga.enter(self.salon)
        olgas = self.watch(olga)
        self.bob.enter(self.salon, mode="sit", seat=chair)
        olgas.wait("seat", seat=chair, actor="bob")
        olgas.forget()
        sleep()
        self.bob.pose(self.salon, mode="sit", seat=chair)
        olgas.wait("seat", seat=chair, actor="bob")
        self.assertEqual(olga.post("seat", {**here, "seat": chair}), (409, {"error": "seat_taken", "by": "bob"}))
        # The other program knows since when bob has been sitting there. That is no reason to let the chair go for a moment.
        olgas.forget()
        with net._lock:  # noqa: SLF001
            net._receive(dict(gui._seats[chair]))  # noqa: SLF001
        self.bob.post("act", {**here, "act": "wave"})
        olgas.wait("act", actor="bob")
        self.assertIsNone(olgas.find("seat", seat=chair, actor=None))
        # Somebody who has been given the chair in the meantime hears that it is bob's.
        sleep()
        self.assertEqual(olga.post("seat", {**here, "seat": chair})[0], 200)
        until(lambda: sitting() == ["bob", "bob"])
        olgas.wait("seat", seat=chair, actor="olga")
        olgas.wait("seat", seat=chair, actor="bob")


class Talk(WorldCase):
    def test_a_whisper_stays_between_two(self) -> None:
        mert, nazli, salon = self.visitor("mert"), self.visitor("nazli"), self.salon
        for someone in (self.bob, mert, nazli):
            someone.enter(salon)
        bobs, merts, nazlis = self.watch(self.bob), self.watch(mert), self.watch(nazli)
        nazlis_old = self.watch(nazli, f"/api/v1/realtime/events?room_id={salon}")
        status, answer = mert.post("chat/send", {"room_id": salon, "text": "yalnız sana", "mode": "whisper", "to": "bob",
                                                 "client_id": "m-1"})
        self.assertEqual((status, answer["message"]["to"], answer["message"]["client_id"]), (200, "bob", "m-1"))
        mert.post("chat/send", {"room_id": salon, "text": "herkese"})
        for stream in (bobs, merts):
            self.assertEqual(stream.wait("chat", mode="whisper")["text"], "yalnız sana")
        for stream in (nazlis, nazlis_old):
            stream.wait("chat", text="herkese")
            self.assertNotIn("yalnız sana", json.dumps(stream.events, ensure_ascii=False))
        for someone, reads in ((self.bob, True), (mert, True), (nazli, False)):
            prefix = "/api/v1" if someone.token else "/api/gui"
            pages = [self.watch(someone).events[0], call(someone.base, f"{prefix}/chat/history?room_id={salon}&actor=bob",
                                                         token=someone.token)[1]]
            for page in pages:
                self.assertIn("herkese", json.dumps(page))
                self.assertEqual("yalnız sana" in json.dumps(page, ensure_ascii=False), reads, someone.name)
        for to, expected in (("kimse", (404, "absent")), ("mert", (400, None)), ("", (400, None))):
            status, answer = mert.post("chat/send", {"room_id": salon, "text": "a", "mode": "whisper", "to": to})
            self.assertEqual((status, answer.get("reason")), expected)

    def test_half_an_emoji(self) -> None:
        """Browsers cut texts between the two halves of an emoji."""
        half, ufuk = "\ud83d", self.visitor("ufuk")
        bobs = self.watch(self.bob)
        for someone in (self.bob, ufuk):
            someone.enter(self.giris)
            status, answer = someone.post("chat/send", {"room_id": self.giris, "text": f"ses {someone.name}" + half,
                                                        "client_id": "c" + half})
            self.assertEqual((status, answer["message"]["client_id"]), (200, "c?"))
            bobs.wait("chat", text=f"ses {someone.name}")
            self.assertEqual(someone.post("chat/send", {"room_id": half, "text": "a"})[0], 400)
        self.assertEqual(Someone(self.here, half).post("act", {"room_id": self.giris, "act": "wave"}),
                         (403, {"error": "'?' bu odada değil."}))

    def test_say_and_shout(self) -> None:
        oya, pelin, rana, sema = (self.visitor(name) for name in ("oya", "pelin", "rana", "sema"))
        for someone, z in ((oya, 100), (pelin, 120), (rana, 130)):
            someone.enter(None, x=100, z=z)
        sema.enter(self.giris)
        self.bob.enter(self.salon)
        streams = {someone.name: self.watch(someone) for someone in (oya, pelin, rana, sema, self.bob)}

        def hear(speaker: Someone, room_id: str | None, mode: str) -> set[str]:
            text = f"{speaker.name} {mode}"
            status, answer = speaker.post("chat/send", {"room_id": room_id, "text": text, "mode": mode})
            self.assertEqual(status, 200, answer)
            speaker.post("act", {"room_id": room_id, "act": "wave"})  # everybody sees this, later than the words
            for stream in streams.values():
                stream.wait("act", actor=speaker.name)
            heard = {name for name, stream in streams.items() if stream.find("chat", text=text)}
            for stream in streams.values():
                stream.forget()
            return heard

        self.assertEqual(hear(oya, None, "say"), {"oya", "pelin"})  # 20 m, but not 30 m
        self.assertEqual(hear(oya, None, "shout"), {"oya", "pelin", "rana"})
        self.assertEqual(hear(sema, self.giris, "say"), {"sema"})
        self.assertEqual(hear(sema, self.giris, "shout"), {"sema", "bob"})  # the whole building

    def test_who_was_gone_reads_nothing_that_was_said_elsewhere(self) -> None:
        """Their line was away for longer than the city keeps their place."""
        ahu, cem, hub = self.visitor("ahu"), self.visitor("cem"), self.net.realtime_hub

        def say(speaker: Someone, room_id: str, text: str) -> None:
            self.assertEqual(speaker.post("chat/send", {"room_id": room_id, "text": text})[0], 200)

        def lines(stream: Stream) -> list[str]:
            return [chat["text"] for chat in [*stream.events[0]["chat"], *stream.events] if chat.get("text", "").startswith("Ahu")]

        ahu.enter(self.salon)
        stream = self.watch(ahu)
        self.bob.enter(self.salon)
        say(self.bob, self.salon, "Ahu, hoş geldin")
        stream.wait("chat", actor="bob")
        ahu.enter(self.giris)
        cem.enter(self.giris)
        with mock.patch.object(hub, "LEAVE_AFTER", 0.3):
            stream.close()
            until(lambda: "ahu" not in {s.actor for here in self.k.list_live_presence().values() for s in here}, what="ahu is gone")
        say(self.bob, self.salon, "Ahu duymasın")
        say(cem, self.giris, "Ahu, orada mısın?")
        stream = self.watch(ahu)
        self.assertEqual(lines(stream), ["Ahu, hoş geldin", "Ahu, orada mısın?"])  # also what she has heard before
        say(self.bob, self.salon, "Ahu hâlâ duymasın")  # she has no position yet
        say(cem, self.giris, "Ahu, hoş geldin yine")
        stream.wait("chat", actor="cem")
        self.assertEqual(lines(stream)[2:], ["Ahu, hoş geldin yine"])
        self.assertEqual(lines(self.watch(self.visitor("yeni"))), [])  # nobody has seen this guest anywhere

    def test_limits(self) -> None:
        tarik, salon = self.visitor("tarik"), self.salon
        tarik.enter(salon)
        self.bob.enter(salon)
        bobs = self.watch(self.bob)
        answers = [tarik.post("chat/send", {"room_id": salon, "text": f"{n}" * 600}) for n in range(6)]
        self.assertEqual([status for status, _ in answers], [200] * 5 + [429])
        self.assertEqual(answers[5][1]["reason"], "rate")
        self.assertEqual(len(bobs.wait("chat", actor="tarik")["text"]), 500)
        answers = [tarik.post("act", {"room_id": salon, "act": "clap"}) for _ in range(5)]
        self.assertEqual([answer["accepted"] for _, answer in answers], [True] * 4 + [False])
        for on in (True, False):
            tarik.post("typing", {"room_id": salon, "on": on})
            bobs.wait("typing", actor="tarik", on=on)

    def test_messages_between_microphones_are_small(self) -> None:
        vedat, yasin = self.visitor("vedat"), self.visitor("yasin")
        for someone in (vedat, yasin):
            someone.enter(self.giris)
        message = {"room_id": self.giris, "to_actor": "yasin", "signal_type": "offer"}
        for size, expected in ((60_000, 200), (70_000, 400)):
            self.assertEqual(vedat.post("voice/signal", {**message, "payload": {"sdp": "x" * size}})[0], expected)
        waiting = call(self.there, f"/api/v1/voice/signals?room_id={self.giris}", token=yasin.token)[1]["signals"]
        self.assertEqual([len(signal["payload"]["sdp"]) for signal in waiting], [60_000])

    def test_who_comes_back_has_the_microphone_off(self) -> None:
        """Nobody else was watching the city when they left."""
        tarik, hubs = self.visitor("tarik"), (self.net.realtime_hub, self.gui.realtime_hub)
        stream = self.watch(tarik)
        tarik.enter(self.giris)
        tarik.post("voice/state", {"room_id": self.giris, "mic_on": True})
        until(lambda: all(hub.get_voice_states(self.giris).get("tarik", {}).get("mic_on") for hub in hubs))
        with mock.patch.object(hubs[0], "LEAVE_AFTER", 0.3):
            stream.close()
            until(lambda: not any("tarik" in hub.get_voice_states(self.giris) for hub in hubs))

    def test_a_room_does_not_remember_everybodys_microphone(self) -> None:
        """While nobody watches the city, nobody notices who leaves it."""
        hub = RoomRealtimeHub()
        with mock.patch.object(hub, "VOICE_LIMIT", 3):
            for i in range(5):
                hub.set_voice_state(self.k, self.giris, f"kisi{i}", mic_on=True)
        self.assertEqual(list(hub.get_voice_states(self.giris)), ["kisi2", "kisi3", "kisi4"])

    def test_a_muted_guest(self) -> None:
        umut = self.visitor("umut")
        umut.enter(self.salon)
        stream = self.watch(umut)
        self.moderate("umut", "mute")
        stream.wait("moderation", action="mute", target_actor="umut")
        for what, body in (("chat/send", {"text": "a"}), ("act", {"act": "wave"}), ("typing", {"on": True})):
            self.assertEqual(umut.post(what, {**body, "room_id": self.salon})[0], 403, what)
        # From the street nobody in the café hears the guest either. The others may still whisper with everybody.
        ziya, suna = self.visitor("ziya"), self.visitor("suna")
        ziya.enter(self.salon)
        ziyas = self.watch(ziya)
        umut.enter(None)
        suna.enter(None)

        def whisper(someone: Someone, to: Someone, room_id: str | None = None) -> int:
            return someone.post("chat/send", {"room_id": room_id, "text": "psst", "mode": "whisper", "to": to.name})[0]
        self.assertEqual([whisper(umut, ziya), whisper(umut, suna), whisper(ziya, umut, self.salon)], [403, 200, 200])
        self.assertEqual(whisper(suna, ziya), 200)
        ziyas.wait("chat", actor="suna")
        self.assertIsNone(ziyas.find("chat", actor="umut"))
        self.assertEqual([self.watch(who).events[0]["silenced"] for who in (umut, suna)], [[self.cafe["bina"]["id"]], []])
        self.moderate("umut", "unmute")
        self.assertEqual(whisper(umut, ziya), 200)
        umut.enter(self.salon)
        self.assertEqual(umut.post("act", {"room_id": self.salon, "act": "wave"})[0], 200)


class ClosedRooms(WorldCase):
    def test_nothing_leaks_out_of_a_closed_room(self) -> None:
        vera, bob = self.visitor("vera"), self.bob
        vera.enter(self.giris)
        bob.enter(self.salon)
        veras, bobs = self.watch(vera), self.watch(bob)
        veras.forget()
        bob.enter(self.palace, x=2.5, mode="sit", seat=f"{self.palace}:taht")
        self.assertEqual(veras.wait("pose_gone"), {"type": "pose_gone", "actor": "bob"})
        for what, body in (("chat/send", {"text": "gizli konuşma"}), ("act", {"act": "think"}), ("typing", {"on": True}),
                           ("voice/state", {"mic_on": True}), ("layout/item/place", {"model_id": "bitki", "x": 1, "z": 1})):
            self.assertEqual(bob.post(what, {**body, "room_id": self.palace})[0], 200, what)
        bobs.wait("layout", room_id=self.palace)
        hello = self.watch(vera).events[0]
        bob.enter(self.salon)
        veras.wait("pose", actor="bob", room_id=self.salon)
        for heard in (veras.events, hello):
            self.assertNotIn(self.palace, json.dumps(heard))
            self.assertNotIn("gizli", json.dumps(heard, ensure_ascii=False))
        for path in ("realtime/events", "chat/history", "voice/signals"):
            self.assertEqual(call(self.there, f"/api/v1/{path}?room_id={self.palace}", token=vera.token)[0], 403, path)

    def test_a_door_opens(self) -> None:
        """New rights show at once what was hidden."""
        yelda = self.visitor("yelda")
        yelda.enter(self.giris)
        self.bob.enter(self.office)
        stream = self.watch(yelda)
        self.assertNotIn(self.office, json.dumps(stream.events[0]))
        stream.forget()
        self.bob.post("venues/staff", {"building_id": self.cafe["bina"]["id"], "target_actor": "yelda"})
        self.assertEqual([p["room_id"] for p in stream.wait("hello")["poses"] if p["actor"] == "bob"], [self.office])
        yelda.enter(self.office)

    def test_a_guest_is_thrown_out(self) -> None:
        zeki = self.visitor("zeki")
        zeki.enter(self.salon)
        zekis, bobs = self.watch(zeki), self.watch(self.bob)
        self.moderate("zeki", "kick")
        self.assertEqual(zekis.wait("bye")["reason"], "kicked")
        zekis.wait_end()
        bobs.wait("pose_gone", actor="zeki")
        until(lambda: bobs.people(self.salon) == [])
        self.assertEqual(call(self.there, "/api/v1/realtime/world", token=zeki.token)[0], 403)
        self.assertEqual(zeki.pose(self.salon, enter=True)[0], 403)

    def test_the_stay_is_over(self) -> None:
        token = NetworkAuth(self.k.root_dir).issue_visitor_token("asli", ttl_sec=2)
        stream = self.watch(Someone(self.there, "asli", token))
        self.assertEqual(stream.wait("bye")["reason"], "expired")
        stream.wait_end()


class Layout(WorldCase):
    # Requests that leave the picture as it is: they change what is written in a document, or tell the live state
    # themselves what is new.
    UNCHANGED = set("""
        act agent-chat ai-providers chat/send pose presence seat staff staff/delete staff/run terminal typing
        voice/signal voice/state travel/embark travel/return travel/routes venues/moderate
        layout/building/validate layout/item/validate
        document/update workbook/cells workbook/sheet leaf/number leaf/reorder leaf/shuffle
        paper/addendum paper/envelope/enclose paper/envelope/open paper/envelope/seal paper/import-csv paper/import-xlsx
        paper/page paper/page-content paper/page/move paper/page/remove paper/resolve-suggestion paper/row paper/suggest
        paper/update evrak-flow/acknowledge evrak-flow/archive evrak-flow/chain evrak-flow/imza evrak-flow/number
        evrak-flow/paraf muhasebe/envanter muhasebe/hesap muhasebe/isletme muhasebe/ters muhasebe/yevmiye
        resmi/adim resmi/akis resmi/arsiv resmi/ayarlar resmi/dosya-plani resmi/gelen resmi/gunluk-muhurle resmi/kurye
        resmi/sayi resmi/update resmi/zarf-ac
        medicavet/setup medicavet/run-cycle medicavet/mail-watch medicavet/mail-collect medicavet/scheduler medicavet/import-doc medicavet/m365-sync
    """.split())

    def test_every_request_is_sorted(self) -> None:
        """A new POST route belongs either to CHANGES (browsers load the state again) or to UNCHANGED."""
        self.assertEqual({path.removeprefix("/api/gui/") for path in POST_ROUTES}, set(CHANGES) | self.UNCHANGED)
        self.assertEqual(set(CHANGES) & self.UNCHANGED, set())

    def told(self, stream: Stream) -> set[str | None]:
        """For which rooms the browser was told to load the state again."""
        return {event["room_id"] for event in list(stream.events) if event["type"] == "layout"}

    def test_browsers_hear_what_changed_and_where(self) -> None:
        bobs, giris, salon = self.watch(self.bob), self.giris, self.salon
        answer: dict = {}

        def change(what: str, body: dict, *rooms: str | None, expected: int = 200) -> None:
            nonlocal answer
            bobs.forget()
            status, answer = self.bob.post(what, body)
            self.assertEqual(status, expected, answer)
            until(lambda: self.told(bobs) == set(rooms), what=f"{what} is told for {rooms}")
            self.gui.realtime_hub.publish_layout(self.k, self.palace)
            until(lambda: self.palace in self.told(bobs))
            self.assertEqual(self.told(bobs), {*rooms, self.palace}, what)

        change("create", {"node_type": "masa", "name": "tezgah", "parent_id": salon}, salon)
        table = {"item_kind": "masa", "item_id": answer["id"], "material": "mese", "x": 0, "z": 0}
        change("layout/item/move", {**table, "target_room_id": giris}, giris, salon)
        change("layout/item/style", table, giris)
        change("evrak", {"parent_id": table["item_id"], "name": "menu.txt", "content": "çay"}, giris)
        menu = answer["id"]
        change("terminal", {"node_id": table["item_id"], "cmd": "write not.txt merhaba"}, giris)
        change("terminal", {"node_id": table["item_id"], "cmd": "ls"})
        change("delete", {"node_id": menu}, giris)
        change("layout/item/place", {"room_id": salon, "model_id": "bitki", "x": 1, "z": 1}, salon)
        plant = {"item_kind": "decor", "item_id": answer["item"]["id"], "room_id": salon, "material": "mese"}
        change("layout/item/style", plant, salon)
        change("layout/item/remove", {"item_id": plant["item_id"]}, salon)
        change("layout/item/validate", {**table, "target_room_id": giris})
        change("layout/furnish", {"room_id": salon}, salon)
        change("layout/furnish", {"building_id": self.cafe["bina"]["id"]}, None)
        change("layout/unfurnish", {"items": answer["items"], "moved": answer["moved"]}, None)
        change("create", {"node_type": "masa", "name": "x", "parent_id": "yok"}, expected=400)
        # A room gets another name, a building opens: that concerns more than one room.
        store = {"node_type": "oda", "name": "depo", "parent_id": self.cafe["kat"]["id"]}
        change("create", store, None)
        store = {"node_id": answer["id"], "new_name": "ambar"}
        change("rename", store, None)
        change("delete", store, None)
        change("venues/access", {"building_id": self.cafe["bina"]["id"], "access": "open"}, None)

    def test_whoever_has_a_document_open_hears_that_somebody_has_written_in_it(self) -> None:
        def workbook(room_id: str) -> dict[str, Any]:
            table = self.k.create_node(NodeType.MASA, "hesap-masasi", owner="bob", parent_id=room_id)
            made = self.bob.post("workbook/create", {"parent_id": table.id, "name": "hesap.paper", "title": "Hesap"})[1]
            return {"evrak_id": made["node"]["id"], "sheet": made["paper"]["sheets"][0]["name"], "cells": {"A1": {"input": 5}}}

        private, public = workbook(self.palace), workbook(self.salon)
        bobs, berrins = self.watch(self.bob), self.watch(self.visitor("berrin"))
        self.assertEqual(self.bob.post("workbook/cells", {**private, "sheet": "yok"})[0], 400)  # nobody hears of that
        for cells in (private, public):
            self.assertEqual(self.bob.post("workbook/cells", cells)[0], 200)
        berrins.wait("document", room_id=self.salon, id=public["evrak_id"])
        bobs.wait("document", room_id=self.salon, id=public["evrak_id"])
        self.assertEqual([e["id"] for e in bobs.events if e["type"] == "document"], [private["evrak_id"], public["evrak_id"]])
        self.assertIsNone(berrins.find("document", id=private["evrak_id"]), "that room is closed to visitors")
        self.assertIsNone(bobs.find("layout"), "the rooms look as before")

    def test_other_programs_change_the_world_too(self) -> None:
        """The command line and agents work in the same directory; what they create shows up within a second."""
        bobs = self.watch(self.bob)
        desk = self.k.create_node(NodeType.MASA, "ajan-masasi", owner="bob", parent_id=self.salon)
        bobs.wait("layout", room_id=self.salon)
        self.k.write_evrak(desk.id, "rapor.txt", "Bitti.", owner="bob")
        plant = {"room_id": self.giris, "model_id": "bitki", "x": 1, "z": 1}
        self.assertEqual(self.bob.post("layout/item/place", plant)[0], 200)  # does not hide the document
        until(lambda: self.told(bobs) == {self.salon, self.giris})
        self.k.delete_node(desk.id)
        bobs.wait("layout", room_id=None)
        # Both servers look at the world, but each change is told once.
        time.sleep(1.2)
        self.assertLessEqual(len([event for event in bobs.events if event["type"] == "layout"]), 4)

    def test_a_page_notices_that_its_state_is_old(self) -> None:
        """Between loading the state and opening the stream, or while the line is down, something may change."""
        berrin = self.visitor("berrin")

        def by_request() -> None:
            plant = self.bob.post("layout/item/place", {"room_id": self.salon, "model_id": "bitki", "x": 1, "z": 1})[1]["item"]
            self.bob.post("layout/item/remove", {"item_id": plant["id"]})

        def created_by_a_program() -> None:
            self.k.create_node(NodeType.MASA, "gecici", owner="bob", parent_id=self.salon)

        def moved_by_a_program() -> None:
            self.k.move_node(self.k.get_child_by_name(self.salon, "gecici", NodeType.MASA).id, self.giris)

        def deleted_by_a_program() -> None:
            self.k.delete_node(self.k.get_child_by_name(self.giris, "gecici", NodeType.MASA).id)

        for path, someone in (("/api/gui/state", self.bob), ("/api/v1/world-map", berrin)):
            for change in (by_request, created_by_a_program, moved_by_a_program, deleted_by_a_program):
                rev = call(someone.base, path, token=someone.token)[1]["layout_rev"]
                self.assertEqual(self.watch(someone).events[0]["layout_rev"], rev)
                change()
                until(lambda who=someone, rev=rev: self.watch(who).events[0]["layout_rev"] > rev, what=change.__name__)

    def test_a_visitor_writes_on_a_desk(self) -> None:
        berk, bobs = self.visitor("berk"), self.watch(self.bob)
        table = self.bob.post("create", {"node_type": "masa", "name": "misafir-masasi", "parent_id": self.salon})[1]["id"]
        bobs.wait("layout", room_id=self.salon)
        bobs.forget()
        for blocked in (True, False):
            status, answer = berk.post("desk/terminal", {"node_id": table, "cmd": "write not.txt merhaba"})
            self.assertEqual((status, answer["blocked"]), (200, blocked))
            if blocked:  # not without the right to write there
                self.assertIsNone(bobs.find("layout"))
                self.k.grant_access(table, "berk", Role.SAHIP, by_actor="bob")
        bobs.wait("layout", room_id=self.salon)


class AgentTalk(WorldCase):
    """Questions to the AI staff; the model itself is replaced."""

    def setUp(self) -> None:
        super().setUp()
        self.k.join_room(self.salon, actor="ajan-kg", actor_kind="agent", create_masa=False)
        self.addCleanup(self.k.leave_room, self.salon, "ajan-kg")
        for server in (self.gui, self.net):  # how much the tests before have talked does not count
            server.realtime_hub._recent.clear()  # noqa: SLF001
        patcher = mock.patch("distra.agent_talk.generate_with_provider", return_value="Her şey yolunda.")
        self.model = patcher.start()
        self.addCleanup(patcher.stop)

    def test_question_and_answer_in_a_room(self) -> None:
        cem = self.visitor("cem")
        for someone in (self.bob, cem):
            someone.enter(self.salon)
        cems = self.watch(cem)
        self.assertEqual(self.bob.post("agent-chat", {"agent": "ajan-kg", "question": "Ne haber?", "room_id": self.salon}),
                         (200, {"agent": "ajan-kg", "reply": "Her şey yolunda."}))
        cems.wait("chat", actor="ajan-kg")
        cems.wait("typing", actor="ajan-kg", on=False)
        self.assertEqual([(e["type"], e["actor"], e.get("on"), e.get("kind"), e.get("text")) for e in cems.events
                          if e["type"] in ("chat", "typing")],
                         [("chat", "bob", None, "human", "Ne haber?"), ("typing", "ajan-kg", True, None, None),
                          ("typing", "ajan-kg", False, None, None), ("chat", "ajan-kg", None, "agent", "Her şey yolunda.")])
        # A long answer is heard to its end, and nobody hears what the model has thought before.
        cems.forget()
        self.model.return_value = "<think>Kısa mı yazsam?</think>\n" + "On iki gemi yükünü boşaltıyor. " * 40
        self.assertEqual(self.bob.post("agent-chat", {"agent": "ajan-kg", "question": "Liman?", "room_id": self.salon})[0], 200)
        self.assertEqual(cems.wait("chat", actor="ajan-kg")["text"], ("On iki gemi yükünü boşaltıyor. " * 40).strip())
        # In private nobody hears it.
        cems.forget()
        self.assertEqual(self.bob.post("agent-chat", {"agent": "ajan-kg", "question": "Gizli mi?"})[0], 200)
        self.bob.post("act", {"room_id": self.salon, "act": "nod"})
        cems.wait("act")
        self.assertIsNone(cems.find("chat"))

    def report(self, room_id: str, text: str) -> None:
        desk = self.k.ensure_node(NodeType.MASA, "rapor-masasi", owner="bob", parent_id=room_id)
        self.k.grant_access(desk.id, "ajan-kg", Role.SAHIP, by_actor="bob")
        self.k.write_evrak(desk.id, "rapor.txt", text, owner="ajan-kg")

    def knows(self, someone: Someone, room_id: str | None = None) -> str:
        """All that the agent gets to know when somebody asks: aloud in a room, or in private."""
        status, answer = someone.post("agent-chat", {"agent": "ajan-kg", "question": "Kasada ne var?", "room_id": room_id})
        self.assertEqual(status, 200, answer)
        return "\n".join(self.model.call_args.kwargs[part] for part in ("system_prompt", "prompt"))

    def test_an_answer_is_made_of_what_all_may_read_who_can_hear_it(self) -> None:
        self.report(self.palace, "kasada beş akçe var")
        self.report(self.office, "maaşlar geç kaldı")
        self.report(self.salon, "çay taze")
        for name, task in (("ajan-kg", "Borçluları ara"), ("derya", "Mektup yaz")):
            self.k.save_staff_agent(name=name, title="Katip", model="", oda_path="", masa_name="", task_prompt=task, by_actor="bob")
        everything = {"akçe", "maaşlar", "çay", "Borçluları"}

        def of(text: str) -> set[str]:
            return {word for word in everything if word in text}

        # Nobody else is there, but what is said stays in the talk of the café for whoever comes in later.
        self.bob.enter(self.salon)
        aloud = self.knows(self.bob, self.salon)
        self.assertEqual((of(aloud), "baş başa" in aloud), ({"çay"}, True))
        self.assertEqual(of(self.knows(self.bob)), everything)
        dila = self.visitor("dila")
        dila.enter(self.salon)
        for room in (None, self.salon):
            aloud = self.knows(dila, room)
            self.assertEqual((of(aloud), "baş başa" in aloud), ({"çay"}, False))

        # A closed room: only bob may come in, and the staff, whose rights do not count. Then elif may as well.
        club = create_cafe_venue(self.k, name="kulup", access="invited", owner="bob", invited_actors=["leyla"])["salon"]["id"]
        for room in (self.palace, club):
            for name in ("ajan-kg", "derya"):
                self.k.grant_access(room, name, Role.ESYA_SAHIBI, by_actor="bob")
            self.k.join_room(room, actor="ajan-kg", actor_kind="agent", create_masa=False)
            self.addCleanup(self.k.leave_room, room, "ajan-kg")
        self.bob.enter(self.palace)
        self.assertEqual(of(self.knows(self.bob, self.palace)), everything)
        self.k.grant_access(self.palace, "elif", Role.ESYA_SAHIBI, by_actor="bob")
        self.assertEqual(of(self.knows(self.bob, self.palace)), everything - {"maaşlar"})
        self.assertEqual(of(self.knows(Someone(self.here, "elif"))), everything - {"maaşlar"})
        self.assertEqual(of(self.knows(self.bob)), everything)

        # Only some visitors may come in.
        self.bob.enter(club)
        self.assertEqual(of(self.knows(self.bob, club)), {"çay"})

        # Without strict access control everybody at home may read everything; that does not hold for guests, and not for
        # who has got a right to this one room: that may be somebody from outside, too.
        self.gui.realtime_hub._recent.clear()  # noqa: SLF001
        with mock.patch.object(self.k, "strict_acl", False):
            self.assertEqual(of(self.knows(self.bob, club)), {"çay"})
            self.bob.enter(self.palace)
            self.assertEqual(of(self.knows(self.bob, self.palace)), everything - {"maaşlar"})
            self.k.revoke_access(self.palace, "elif", by_actor="bob")
            self.assertEqual(of(self.knows(self.bob, self.palace)), everything)

    def test_no_answer(self) -> None:
        esra = self.visitor("esra")
        esra.enter(self.salon)
        question = {"agent": "ajan-kg", "question": "Orada mısın?", "room_id": self.salon}
        for body in ({**question, "agent": "ajan-yok"}, {**question, "agent": "ajan-yok", "room_id": None}):
            status, answer = esra.post("agent-chat", body)
            self.assertEqual((status, answer["reason"]), (404, "absent"))
        self.model.side_effect = OllamaError("http://10.0.0.5:11434 yanıt vermiyor")
        stream = self.watch(esra)
        status, answer = esra.post("agent-chat", question)
        self.assertEqual((status, answer["reason"]), (503, "agent_failed"))
        self.assertNotIn("10.0.0.5", answer["error"])
        stream.wait("typing", actor="ajan-kg", on=False)
        # All visitors together may ask only so much.
        with mock.patch.dict(self.net.realtime_hub.RATES, {"ask": (1, 600.0)}):
            self.net.realtime_hub._recent.clear()  # noqa: SLF001
            self.model.side_effect = None
            self.assertEqual([esra.post("agent-chat", {"agent": "ajan-kg", "question": "?"})[0] for _ in range(2)], [200, 429])


class Visits(WorldCase):
    """alice from Istanbul visits Taşkent with her own `distra gui` in between."""

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.k_a = DistraKernel(cls.root / "a")
        cls.addClassCleanup(cls.k_a.close)
        cls.study = cls.k_a.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")["oda"].id
        cls.gui_a = DistraGUIServer(cls.k_a, port=0)
        cls.gui_a.start_background()
        cls.addClassCleanup(cls.gui_a.stop)
        cls.istanbul = f"http://127.0.0.1:{cls.gui_a.port}"
        cls.route = add_route(cls.k_a, name="Taskent", endpoint=cls.there, vehicle="otobus", target_bina="chorsu-kafe")

    def setUp(self) -> None:
        super().setUp()
        self.alice = Someone(self.istanbul, "alice")
        self.addCleanup(self.alice.post, "travel/return", {})

    def travel(self) -> None:
        status, answer = self.alice.post("travel/embark", {"route_id": self.route["id"]})
        self.assertEqual((status, answer["travel_status"]), (200, "arrived"), answer)

    def abroad(self) -> Stream:
        stream = Stream(self.istanbul, "/api/gui/realtime/world?actor=alice&remote=1")
        self.addCleanup(stream.close)
        return stream

    def test_there_and_back(self) -> None:
        bobs, home = self.watch(self.bob), self.watch(Someone(self.istanbul, "ada"))
        self.alice.enter(self.study)
        until(lambda: home.people(self.study) == ["alice"])
        self.travel()
        home.wait("pose_gone", actor="alice")  # she is on the way
        until(lambda: home.people(self.study) == [] and bobs.people(self.giris) == ["alice"])

        stream = self.abroad()
        hello = stream.wait("hello")
        self.assertEqual((hello["you"], hello["kind"], hello["land"]), ("alice", "visitor", "taskent-b"))
        self.bob.enter(self.salon, x=2, mode="sit", seat=f"{self.salon}:koltuk#0")
        self.assertEqual(stream.wait("pose", actor="bob")["x"], 2)
        self.alice.enter(self.salon, x=-1, remote=True)
        self.assertEqual(bobs.wait("pose", actor="alice")["kind"], "visitor")
        for what, body, expected in (
            ("seat", {"seat": f"{self.salon}:koltuk#0"}, (409, {"error": "seat_taken", "by": "bob"})),  # the host's words
            ("seat", {"seat": f"{self.salon}:koltuk#1"}, (200, {"ok": True, "seat": f"{self.salon}:koltuk#1"})),
            ("act", {"act": "wave"}, (200, {"accepted": True})), ("typing", {"on": True}, (200, {"accepted": True})),
        ):
            self.assertEqual(self.alice.post(what, {**body, "room_id": self.salon, "remote": True}), expected)
        self.assertEqual(self.alice.post("chat/send", {"room_id": self.salon, "text": "Selam!\ud83d", "remote": True})[0], 200)
        self.assertEqual(bobs.wait("chat", actor="alice")["text"], "Selam!")
        self.assertEqual(self.alice.pose(self.palace, remote=True, enter=True)[0], 403)
        newest = self.alice.number
        overtaken = self.alice.pose(self.salon, remote=True, seq=newest - 2)[1]
        self.assertEqual((overtaken["reason"], overtaken["newest"]), ("old", newest - 1))

        self.assertEqual(self.alice.post("travel/return", {})[0], 200)
        bobs.wait("pose_gone", actor="alice")
        bobs.wait("seat", seat=f"{self.salon}:koltuk#1", actor=None)
        until(lambda: bobs.people(self.salon) == ["bob"])
        self.assertEqual(stream.wait("bye")["reason"], "closed")
        # The page sends its goodbye and sets out at the same moment, so the goodbye may come too late. No step may.
        self.assertEqual(self.alice.post("pose", {"gone": True, "room_id": self.salon, "remote": True}),
                         (200, {"accepted": False, "reason": "old"}))
        self.assertEqual(self.alice.pose(self.salon, remote=True)[0], 400)
        self.alice.enter(self.study)
        until(lambda: home.people(self.study) == ["alice"])

    def test_from_one_city_to_the_next(self) -> None:
        kernel = DistraKernel(self.root / "c")
        self.addCleanup(kernel.close)
        kernel.bootstrap_world(ulke="italya", arazi="roma", egemen="carla")
        hall = create_cafe_venue(kernel, name="bar", access="open", owner="carla")["giris"]["id"]
        rome = DistraNetServer(kernel, port=0)
        rome.start_background()
        self.addCleanup(rome.stop)
        route = add_route(self.k_a, name="Roma", endpoint=f"http://127.0.0.1:{rome.port}", target_bina="bar")["id"]
        bobs = self.watch(self.bob)
        self.travel()
        before = self.abroad()
        before.wait("hello")
        self.alice.enter(self.salon, remote=True)
        until(lambda: bobs.people(self.salon) == ["alice"])
        self.assertEqual(self.alice.post("travel/embark", {"route_id": route})[1]["travel_status"], "arrived")
        bobs.wait("pose_gone", actor="alice")
        until(lambda: bobs.people(self.salon) == [])
        self.assertEqual(before.wait("bye")["reason"], "closed")
        self.assertEqual(self.abroad().wait("hello")["land"], "roma")
        self.alice.enter(hall, remote=True)
        self.assertEqual([s.actor for s in kernel.list_room_sessions(hall)], ["alice"])

    def test_the_visitor_closes_the_browser(self) -> None:
        self.travel()
        bobs, stream = self.watch(self.bob), self.abroad()
        stream.wait("hello")
        self.alice.enter(self.salon, remote=True)
        until(lambda: bobs.people(self.salon) == ["alice"])
        with mock.patch.object(self.net.realtime_hub, "LEAVE_AFTER", 0.3):
            stream.close()
            bobs.wait("pose_gone", actor="alice")
        until(lambda: bobs.people(self.salon) == [])

    def test_ends_that_a_browser_must_be_told(self) -> None:
        def ending(endpoint: str, token: str = "x") -> str:
            state = {"active": True, "endpoint": endpoint, "token": token, "actor": "alice"}
            (self.k_a.root_dir / "travel_state.json").write_text(json.dumps(state))
            stream = self.abroad()
            self.assertEqual(stream.status, 200)
            stream.wait_end()
            return stream.wait("bye")["reason"]

        class OldHost(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self.send_error(404)

            def log_message(self, *args: Any) -> None:
                pass

        old = ThreadingHTTPServer(("127.0.0.1", 0), OldHost)
        threading.Thread(target=old.serve_forever, daemon=True).start()
        self.addCleanup(old.server_close)
        self.addCleanup(old.shutdown)
        self.assertEqual(ending(f"http://127.0.0.1:{old.server_port}"), "host_too_old")
        self.moderate("alice", "kick")
        for token in (NetworkAuth(self.k.root_dir).issue_visitor_token("alice", scope_node_id=self.cafe["bina"]["id"]),
                      "too.old"):
            self.assertEqual(ending(self.there, token), "kicked")
        self.moderate("alice", "unban")
        self.alice.post("travel/return", {})
        stream = self.abroad()  # nobody is travelling
        self.assertEqual(stream.wait("bye")["reason"], "closed")
        # A host that is not there now may come back: the browser dials again.
        closed = socket.create_server(("127.0.0.1", 0))
        port = closed.getsockname()[1]
        closed.close()
        (self.k_a.root_dir / "travel_state.json").write_text(json.dumps(
            {"active": True, "endpoint": f"http://127.0.0.1:{port}", "token": "x", "actor": "alice"}))
        self.assertEqual(self.abroad().status, 502)
        self.assertEqual(self.alice.pose(self.salon, remote=True)[0], 502)

    def test_after_a_night(self) -> None:
        """The computer was asleep, and the token of the visit is too old. The page goes on where it was."""
        file = self.k_a.root_dir / "travel_state.json"
        for name in ("alice", "ali@firma"):
            who = Someone(self.istanbul, name)
            self.assertEqual(who.post("travel/embark", {"route_id": self.route["id"]})[1]["travel_status"], "arrived")
            state = json.loads(file.read_text(encoding="utf-8"))
            here = state["actor"]
            old = NetworkAuth(self.k.root_dir).issue_visitor_token(here, ttl_sec=-60, scope_node_id=self.cafe["bina"]["id"])
            for look in (lambda: call(self.istanbul, "/api/gui/state")[1]["viewer_actor"], lambda: self.abroad().wait("hello")["you"],
                         lambda: call(self.istanbul, "/api/gui/presence")[1]["viewer_actor"]):
                file.write_text(json.dumps({**state, "token": old, "token_expires": time.time() - 60}), encoding="utf-8")
                self.assertEqual(look(), here)
                self.assertEqual(who.pose(self.giris, remote=True, enter=True), (200, {"accepted": True}))
                self.assertEqual(json.loads(file.read_text(encoding="utf-8"))["actor"], here)

    def test_the_visit_is_renewed_while_it_goes_on(self) -> None:
        self.travel()
        stream = self.abroad()
        stream.wait("hello")
        visit = _current_visit(self.k_a)
        visit.renew_at = 0
        self.alice.enter(self.giris, remote=True)
        until(lambda: visit.renew_at > time.time() + 1800)
        # At the end of the longest visit, the next one begins.
        late = NetworkAuth(self.k.root_dir).issue_visitor_token(
            "alice", since=int(time.time()) - NetworkAuth.VISIT_SECONDS + 30, scope_node_id=self.cafe["bina"]["id"])
        visit.state["token"], visit.renew_at = late, 0
        self.alice.enter(self.salon, remote=True)
        until(lambda: visit.state["token_expires"] > time.time() + 1800 and visit.renew_at > time.time() + 1800)
        self.assertEqual(json.loads((self.k_a.root_dir / "travel_state.json").read_text())["token"], visit.state["token"])
        self.assertFalse(stream.ended)

    def test_the_host_cannot_be_reached_for_a_while(self) -> None:
        """The visitor stays in the city as they saw it last, and does not find themselves at home."""
        self.travel()
        seen = call(self.istanbul, "/api/gui/state")[1]
        with mock.patch.object(DistraNetClient, "_get", side_effect=NetworkError("no way")):
            blind = call(self.istanbul, "/api/gui/state")[1]
        self.assertEqual([b["name"] for b in blind["world_map"]], ["chorsu-kafe"])
        for key in ("remote_visit", "viewer_actor", "terrain", "layout_rev"):
            self.assertEqual(blind[key], seen[key])
        self.assertEqual((seen["viewer_actor"], seen["local_actor"]), ("alice", "alice"))

    def test_a_page_opened_while_the_host_is_out_of_reach_shows_home_and_tells_why(self) -> None:
        self.travel()
        there = call(self.istanbul, "/api/gui/state")[1]
        hang_up(self.k_a)  # after a restart, the server at home has never seen the city
        with mock.patch.object(DistraNetClient, "_get", side_effect=NetworkError("no way")):
            missed = call(self.istanbul, "/api/gui/state")[1]
        self.assertNotIn("chorsu-kafe", [b["name"] for b in missed["world_map"]])
        self.assertEqual(missed["viewer_actor"], missed["local_actor"])
        self.assertEqual(missed["remote_visit"], {**there["remote_visit"], "active": False})
        # Now the host answers again. Who has been at home meanwhile stays there until they ask for the other city.
        with mock.patch.object(DistraNetClient, "_get") as asked:
            home = call(self.istanbul, "/api/gui/state?home=1")[1]
        asked.assert_not_called()
        for key in ("world_map", "remote_visit", "viewer_actor", "layout_rev"):
            self.assertEqual(home[key], missed[key])
        self.assertEqual(call(self.istanbul, "/api/gui/state")[1]["remote_visit"], there["remote_visit"])
        call(self.istanbul, "/api/gui/travel/return", {})
        self.assertIsNone(call(self.istanbul, "/api/gui/state?home=1")[1]["remote_visit"])

    def test_a_proxy_in_front_of_the_host_cuts_the_stream_into_chunks(self) -> None:
        events = b"".join(Frame({"type": "act", "actor": "bob", "n": n}).data for n in range(3))
        shown = threading.Event()
        self.addCleanup(shown.set)

        class Proxy(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self) -> None:  # noqa: N802
                self.send_response(200)
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                cuts = [events[:7], events[7:60], events[60:]]
                self.wfile.write(b"".join(b"%x;proxy=1\r\n%s\r\n" % (len(part), part) for part in cuts))
                shown.wait(10)  # nothing more happens in the city for a while
                self.wfile.write(b"0\r\n\r\n")

            def log_message(self, *args: Any) -> None:
                pass

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        self.addCleanup(proxy.server_close)
        self.addCleanup(proxy.shutdown)
        (self.k_a.root_dir / "travel_state.json").write_text(json.dumps(
            {"active": True, "endpoint": f"http://127.0.0.1:{proxy.server_port}", "token": "x", "actor": "alice"}))
        stream = self.abroad()
        stream.wait("act", seconds=2, n=2)  # the last one does not wait for the next
        self.assertEqual([event["n"] for event in stream.events], [0, 1, 2])
        shown.set()
        stream.wait_end(2)

    def test_the_host_goes_away(self) -> None:
        self.travel()
        stream = self.abroad()
        stream.wait("hello")
        self.net.realtime_hub.end_streams("alice", "visitor", "")
        stream.wait_end()
        self.assertIsNone(stream.find("bye"))  # without a word: the browser dials again


class Subscription(unittest.TestCase):
    """What waits for a slow browser."""

    def test_only_the_newest_position_waits(self) -> None:
        sub = WorldSubscription("ali", "human", None)
        sub.restart()
        chat = {"type": "chat", "id": "1"}
        for event in ({"type": "pose", "actor": "ali", "x": 1}, chat, {"type": "pose", "actor": "ali", "x": 2},
                      {"type": "pose", "actor": "veli", "x": 3}):
            sub.push(Frame(event))
        self.assertEqual([frame.event.get("x") for frame in sub.take(0)], [2, None, 3])
        self.assertEqual(sub.take(0), [])
        # After somebody left, a new position comes after the farewell.
        for event in ({"type": "pose", "actor": "ali", "x": 4}, {"type": "pose_gone", "actor": "ali"},
                      {"type": "pose", "actor": "ali", "x": 5}):
            sub.push(Frame(event))
        self.assertEqual([frame.event.get("x") for frame in sub.take(0)], [4, None, 5])

    def test_too_much_piled_up(self) -> None:
        sub = WorldSubscription("ali", "human", None)
        sub.restart()
        for n in range(WorldSubscription.LIMIT + 1):
            sub.push(Frame({"type": "act", "actor": "ali", "n": n}))
        self.assertTrue(sub.lost)
        self.assertEqual(sub.take(0), [])


class ServerStop(unittest.TestCase):
    def test_open_streams_do_not_hold_a_server(self) -> None:
        with (tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp,
              contextlib.closing(DistraKernel(Path(tmp))) as kernel):
            room_id = kernel.bootstrap_world(egemen="ali")["oda"].id
            threads = threading.active_count()
            server = DistraGUIServer(kernel, port=0)
            server.start_background()
            base = f"http://127.0.0.1:{server.port}"
            streams = [Stream(base, "/api/gui/realtime/world?actor=ali"),
                       Stream(base, f"/api/gui/realtime/events?actor=ali&room_id={room_id}")]
            streams[0].wait("hello")
            streams[1].wait("snapshot")
            begin = time.monotonic()
            server.stop()
            for stream in streams:
                stream.wait_end(3)
                self.assertIsNone(stream.find("bye"))  # the browser dials again until the server is back
            self.assertLess(time.monotonic() - begin, 3)
            until(lambda: threading.active_count() <= threads, what="all threads end")
            self.assertEqual(server.realtime_hub._world, set())  # noqa: SLF001


if __name__ == "__main__":
    unittest.main()
