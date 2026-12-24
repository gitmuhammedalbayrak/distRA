"""The servers of one world share their live state, whoever starts first, leads or dies."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.kernel import DistraKernel
from distra.public_spaces import create_cafe_venue
from distra.realtime import RoomRealtimeHub
from distra.realtime_bus import INFO_FILE, MAX_STRANGERS, RealtimeBus
from tests.test_world_realtime import Someone, Stream, call, until


class SeveralHubs(unittest.TestCase):
    """Hubs of one world inside this process, as if each belonged to another program."""

    number = 0.0

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.tmp.cleanup)
        self.k = DistraKernel(Path(self.tmp.name))
        self.addCleanup(self.k.close)
        self.room = self.k.bootstrap_world(egemen="ali")["oda"].id
        for actor in ("ali", "veli"):
            self.k.join_room(self.room, actor=actor, create_masa=False)

    def hub(self) -> RoomRealtimeHub:
        hub = RoomRealtimeHub()
        hub.attach(self.k)
        self.addCleanup(hub.detach)
        return hub

    def connected(self, *hubs: RoomRealtimeHub) -> None:
        until(lambda: [hub._bus.leading for hub in hubs].count(True) == 1 and all(hub.peers for hub in hubs),  # noqa: SLF001
              what="one leads and the others follow")

    def pose(self, hub: RoomRealtimeHub, actor: str, x: float, seat: str | None = None) -> None:
        now = self.number = max(time.time() * 1000, self.number + 1)  # the clock may stand still between two positions
        answer = hub.publish_pose(self.k, self.room, actor, x=x, y=0, z=0, yaw=0, seat=seat, seq=now, ct=now)
        self.assertEqual(answer, {"accepted": True})

    def sees(self, hub: RoomRealtimeHub, actor: str, x: float) -> bool:
        return hub.get_poses(self.room).get(actor, {}).get("x") == x

    def test_a_new_process_learns_what_is_going_on(self) -> None:
        first = self.hub()
        self.pose(first, "ali", 1)
        first.take_seat(self.room, "ali", "sandalye")
        first.publish_chat(self.k, self.room, "ali", "kimse var mı?")
        first.publish_chat(self.k, self.room, "ali", "gizli", mode="whisper", to="veli")
        first.set_voice_state(self.k, self.room, "ali", mic_on=True)
        second = self.hub()
        self.connected(first, second)
        until(lambda: second.get_voice_states(self.room).get("ali", {}).get("mic_on"))
        self.assertTrue(self.sees(second, "ali", 1))
        self.assertEqual(second.take_seat(self.room, "veli", "sandalye"), "ali")
        self.assertEqual([line["text"] for line in second.get_chat_history(self.room)], ["kimse var mı?"])
        self.assertEqual([line["text"] for line in second.get_chat_history(self.room, "veli")], ["kimse var mı?", "gizli"])
        listener = first.subscribe(self.room)
        self.pose(second, "veli", 2)
        self.assertEqual(listener.get(timeout=3)["actor"], "veli")
        # Nothing is told twice after both have exchanged what they know.
        self.assertEqual([line["text"] for line in first.get_chat_history(self.room)], ["kimse var mı?"])

    def test_servers_started_at_the_same_moment(self) -> None:
        for _ in range(8):
            hubs = [RoomRealtimeHub(), RoomRealtimeHub()]
            starts = [threading.Thread(target=hub.attach, args=(self.k,)) for hub in hubs]
            for start in starts:
                start.start()
            for start in starts:
                start.join()
            self.connected(*hubs)
            for hub in hubs:
                hub.detach()
        self.assertFalse((self.k.root_dir / INFO_FILE).exists())

    def test_the_leader_stops(self) -> None:
        hubs = [self.hub() for _ in range(3)]
        self.connected(*hubs)
        self.pose(hubs[0], "ali", 3)
        until(lambda: all(self.sees(hub, "ali", 3) for hub in hubs))
        next(hub for hub in hubs if hub._bus.leading).detach()  # noqa: SLF001
        rest = [hub for hub in hubs if hub._bus is not None]  # noqa: SLF001
        self.connected(*rest)
        self.assertTrue(all(self.sees(hub, "ali", 3) for hub in rest))
        self.pose(rest[0], "veli", 4)
        until(lambda: self.sees(rest[1], "veli", 4))

    def test_a_seat_becomes_free_although_the_news_got_lost(self) -> None:
        """For a moment after the leader has crashed, the others do not hear each other."""
        here, there = self.hub(), self.hub()
        self.connected(here, there)
        self.pose(here, "ali", 1, seat="sandalye")
        until(lambda: self.sees(there, "ali", 1))
        self.assertEqual(there.take_seat(self.room, "veli", "sandalye"), "ali")
        with mock.patch.object(here._bus, "publish"):  # noqa: SLF001
            here.take_seat(self.room, "ali", None)
        self.pose(here, "ali", 2)
        until(lambda: self.sees(there, "ali", 2))
        self.assertIsNone(there.take_seat(self.room, "veli", "sandalye"))

    def test_strangers_hear_nothing(self) -> None:
        hub = self.hub()
        until(lambda: (self.k.root_dir / INFO_FILE).exists())
        port = json.loads((self.k.root_dir / INFO_FILE).read_text())["port"]
        silent = [socket.create_connection(("127.0.0.1", port), timeout=5) for _ in range(MAX_STRANGERS + 4)]
        for stranger in silent:
            self.addCleanup(stranger.close)
        for greeting in (b'{"nonce":"a","proof":"b"}\n', b"GET / HTTP/1.1\r\n\r\n", b"[1]\n", b"\xff\xfe\n", b"x" * 5000):
            silent[0].close()  # makes room for one more
            silent.pop(0)
            with socket.create_connection(("127.0.0.1", port), timeout=5) as stranger:
                stranger.sendall(greeting)
                heard = b""
                try:
                    while data := stranger.recv(4096):
                        heard += data
                except ConnectionResetError:
                    pass
                self.assertLessEqual(set(json.loads(heard) if heard else {}), {"nonce"}, greeting)
        self.assertEqual(hub.peers, 0)
        # They do not keep the other server of this world out for long.
        self.connected(hub, self.hub())

    def test_a_process_that_does_not_read_is_dropped(self) -> None:
        hub = self.hub()
        until(lambda: (self.k.root_dir / INFO_FILE).exists())
        info = json.loads((self.k.root_dir / INFO_FILE).read_text())
        with socket.create_connection(("127.0.0.1", info["port"]), timeout=5) as frozen:
            nonce = json.loads(frozen.recv(4096).split(b"\n")[0])["nonce"]
            proof = hmac.new(bytes.fromhex(info["key"]), f"follower:{nonce}:n".encode(), hashlib.sha256).hexdigest()
            frozen.sendall(json.dumps({"nonce": "n", "proof": proof}).encode() + b"\n")
            until(lambda: hub.peers == 1)
            bus = hub._bus  # noqa: SLF001
            slowest = 0.0
            rounds = None
            with self.assertLogs("distra.realtime", "WARNING"):
                for _ in range(200):
                    begin = time.monotonic()
                    hub.set_typing(self.room, "a" * 100_000, True)
                    slowest = max(slowest, time.monotonic() - begin)
                    if hub.peers == 0:
                        break
                    if rounds is None and sum(len(peer.out) for peer in list(bus._peers)) > 1_500_000:  # noqa: SLF001
                        with mock.patch.object(bus, "_prepare", wraps=bus._prepare) as loop:  # noqa: SLF001
                            time.sleep(0.3)
                        rounds = loop.call_count
            self.assertEqual(hub.peers, 0)
            self.assertLess(slowest, 1.0)  # nobody waits for it
            self.assertIsNotNone(rounds)
            self.assertLess(rounds or 0, 200)  # to wait for it does not keep the processor busy

    def test_a_directory_without_locks(self) -> None:
        """Then each server keeps to itself; it says so once and goes on."""
        received: list[dict[str, Any]] = []
        bus = RealtimeBus(self.k.root_dir / "yok", threading.RLock(), receive=received.append, state=list)
        with self.assertLogs("distra.realtime", "WARNING") as log:
            bus.start()
            time.sleep(0.5)
            bus.publish({"type": "pose"})
            begin = time.monotonic()
            bus.stop()
        self.assertEqual((len(log.output), bus.peers, received), (1, 0, []))
        self.assertLess(time.monotonic() - begin, 1)


class SeparateProcesses(unittest.TestCase):
    """`distra gui` and `distra serve` as people start them."""

    def start(self, command: str, port: str = "0") -> str:
        """Start a server and return its address."""
        process = subprocess.Popen([sys.executable, "-u", "-m", "distra", "--root", str(self.root), command, "--port", port],
                                   cwd=ROOT, env={**os.environ, "PYTHONIOENCODING": "utf-8"}, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        self.processes[command] = process
        assert process.stdout is not None
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        for line in process.stdout:
            if "http://" in line:
                return "http://" + line.split("http://")[1].strip()
        raise AssertionError(f"distra {command} did not start")

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.processes: dict[str, subprocess.Popen[str]] = {}
        kernel = DistraKernel(self.root)
        kernel.bootstrap_world(egemen="bob")
        self.salon = create_cafe_venue(kernel, name="kafe", access="open", owner="bob")["salon"]["id"]
        kernel.close()

    def test_a_visitor_is_seen_whichever_server_dies(self) -> None:
        gui, net = self.start("gui"), self.start("serve")
        token = call(net, "/api/v1/auth/visitor", {"actor": "alice"})[1]["token"]
        alice = Someone(net, "alice", token)

        def watch() -> Stream:
            stream = Stream(gui, "/api/gui/realtime/world?actor=bob")
            self.addCleanup(stream.close)
            stream.wait("hello")
            return stream

        def walks(stream: Stream, x: float) -> None:
            """alice goes on until bob sees her at x."""
            def seen() -> bool:
                alice.pose(self.salon, x=x, enter=True)
                return stream.find("pose", actor="alice", x=x) is not None
            until(seen, 10, f"alice at {x}")

        bobs = watch()
        walks(bobs, 1)
        for x, command in enumerate(("gui", "serve"), 2):  # one of the two leads
            port = (gui if command == "gui" else net).rsplit(":", 1)[1]
            self.processes[command].kill()
            self.processes[command].wait()
            self.start(command, port)
            if command == "gui":
                bobs.wait_end()
                bobs = watch()
            walks(bobs, x)


if __name__ == "__main__":
    unittest.main()
