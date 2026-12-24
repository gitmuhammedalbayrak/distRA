"""Measure how fast live positions travel and what they cost the server (#47, docs/LIVE_POSE.md).

1. Way: `distra gui` and `distra serve` of one city and the `distra gui` of a visitor run as separate processes, as
   people start them. Somebody walks; how long until the position is in the other person's browser? Between the two
   cities lies a line on which everything needs its time, as between two computers that are far from each other.
2. Cost: N people walk through one room, each of them listens to the whole city. CPU time of the server and the
   amount of data for each of them. The browsers are simulated by a second process.

Usage: python scripts/benchmark_live_pose.py [--people 2 5 10 20] [--round-trip 0 50 100] [--seconds 5]
"""

from __future__ import annotations

import argparse
import contextlib
import http.client
import json
import queue
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel
from distra.public_spaces import create_cafe_venue
from distra.travel import add_route

RATE_HZ = 10  # so often a browser sends the position of somebody who walks
IN_FLIGHT = 3  # so many positions of one person may be on the way


class Line:
    """A line to another computer: a TCP proxy in which everything takes half a round trip."""

    def __init__(self, target: str, round_trip: float) -> None:
        self.target = urllib.parse.urlparse(target)
        self.delay = round_trip / 2
        self.listener = socket.create_server(("127.0.0.1", 0), backlog=32)
        self.address = f"http://127.0.0.1:{self.listener.getsockname()[1]}"
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self) -> None:
        with contextlib.suppress(OSError):  # until the listener is closed
            while True:
                near, _ = self.listener.accept()
                far = socket.create_connection((self.target.hostname, self.target.port))
                # Who called is connected at once here. In truth the greeting there and back comes first.
                greeted = time.perf_counter() + 2 * self.delay
                for source, sink, ready in ((near, far, greeted), (far, near, 0.0)):
                    sink.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    threading.Thread(target=self._carry, args=(source, sink, ready), daemon=True).start()

    def _carry(self, source: socket.socket, sink: socket.socket, ready: float) -> None:
        on_the_way: queue.Queue[tuple[float, bytes]] = queue.Queue()

        def deliver() -> None:
            with contextlib.suppress(OSError):
                while True:
                    arrives, data = on_the_way.get()
                    time.sleep(max(0.0, arrives - time.perf_counter()))
                    if not data:
                        sink.shutdown(socket.SHUT_WR)
                        return
                    sink.sendall(data)

        threading.Thread(target=deliver, daemon=True).start()
        data = b"-"
        while data:
            try:
                data = source.recv(1 << 16)
            except OSError:
                data = b""
            on_the_way.put((max(time.perf_counter(), ready) + self.delay, data))


class Browser:
    """One person: the city arrives on one connection, positions leave on others."""

    def __init__(self, base: str, name: str, *, remote: bool = False) -> None:
        self.address = urllib.parse.urlparse(base).netloc
        self.name, self.remote = name, remote
        self.number = int(time.time() * 1000)
        self.poses = self.size = 0
        self.arrived: dict[tuple[str, float], float] = {}  # (person, x) -> time
        self.greeted = threading.Event()  # the state of the city is there
        self.kept = threading.local()  # connection of each thread that sends
        self.stream = http.client.HTTPConnection(self.address, timeout=30)

    def post(self, what: str, body: dict[str, Any]) -> dict[str, Any]:
        body = {**body, "actor": self.name, **({"remote": True} if self.remote else {})}
        if not hasattr(self.kept, "connection"):
            self.kept.connection = http.client.HTTPConnection(self.address, timeout=10)
        connection = self.kept.connection
        connection.request("POST", f"/api/gui/{what}", json.dumps(body), {"Content-Type": "application/json"})
        response = connection.getresponse()
        answer = json.loads(response.read())
        if response.status != 200:
            raise RuntimeError(f"{what}: {answer}")
        return answer

    def pose(self, room_id: str, x: float, *, enter: bool = False) -> bool:
        self.number += 1
        return self.post("pose", {"room_id": room_id, "x": x, "y": 0, "z": 0, "yaw": 1.25, "mode": "walk", "look": "f02",
                                  "seq": self.number, "ct": int(time.time() * 1000), "enter": enter})["accepted"]

    def listen(self, *, note: bool) -> None:
        """Open the stream. With `note`, remember when each position arrived."""
        self.stream.request("GET", f"/api/gui/realtime/world?actor={self.name}{'&remote=1' if self.remote else ''}")
        response = self.stream.getresponse()

        def read() -> None:
            with contextlib.suppress(OSError, ValueError):
                for line in response:
                    now = time.perf_counter()
                    self.size += len(line)
                    self.poses += line == b"event: pose\n"
                    if line == b"event: hello\n":
                        self.greeted.set()
                    if note and line.startswith(b'data: {"type": "pose"'):
                        event = json.loads(line[6:])
                        self.arrived[event["actor"], event["x"]] = now

        threading.Thread(target=read, daemon=True).start()


def start(root: Path, command: str) -> tuple[subprocess.Popen[str], str]:
    """Start `distra gui` or `distra serve` and return its address."""
    process = subprocess.Popen([sys.executable, "-u", "-m", "distra", "--root", str(root), command, "--port", "0"],
                               cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
    assert process.stdout is not None
    for line in process.stdout:
        if "http://" in line:
            return process, "http://" + line.split("http://")[1].strip()
    raise RuntimeError(f"distra {command} did not start")


def walk(who: Browser, room_id: str, watcher: Browser, seconds: float) -> list[float]:
    """`who` walks; milliseconds until each position was in the browser of `watcher`."""
    sent: dict[float, float] = {}
    who.pose(room_id, -1, enter=True)
    with ThreadPoolExecutor(IN_FLIGHT) as requests:
        begin = time.perf_counter()
        for n in range(int(seconds * RATE_HZ)):
            time.sleep(max(0.0, begin + n / RATE_HZ - time.perf_counter()))
            sent[n / 100] = time.perf_counter()
            requests.submit(who.pose, room_id, n / 100)
    time.sleep(0.5)
    ways = [(watcher.arrived[who.name, x] - at) * 1000 for x, at in sent.items() if (who.name, x) in watcher.arrived]
    return sorted(ways)


def show(title: str, ways: list[float]) -> None:
    print(f"  {title:45} {len(ways):6} {ways[len(ways) // 2]:7.1f} {ways[int(len(ways) * 0.95)]:7.1f} {ways[-1]:7.1f}")


def measure_way(tmp: Path, round_trips: list[float], seconds: float) -> None:
    host = DistraKernel(tmp / "host")
    host.bootstrap_world(ulke="ozbekistan", egemen="bob")
    room_id = create_cafe_venue(host, name="kafe", access="open", owner="bob")["salon"]["id"]
    host.close()
    servers = []
    try:
        (process, gui), (net_process, net) = start(tmp / "host", "gui"), start(tmp / "host", "serve")
        servers += [process, net_process]
        lines = {ms: Line(net, ms / 1000) for ms in round_trips}
        guest = DistraKernel(tmp / "guest")
        guest.bootstrap_world(egemen="alice")
        routes = {ms: add_route(guest, name=f"kafe {ms:g}", endpoint=line.address, target_bina="kafe")
                  for ms, line in lines.items()}
        guest.close()
        process, abroad = start(tmp / "guest", "gui")
        servers.append(process)

        bob, carol = Browser(gui, "bob"), Browser(gui, "carol")
        for browser in (bob, carol):
            browser.listen(note=True)
            browser.greeted.wait(10)
        print("Way of a position from one browser to another   arrived     p50     p95     max (ms)")
        show("two people at home, one process", walk(bob, room_id, carol, seconds))
        journeys = []
        for ms, route in routes.items():
            alice = Browser(abroad, "alice", remote=True)
            begin = time.perf_counter()
            alice.post("travel/embark", {"route_id": route["id"]})
            alice.listen(note=True)
            alice.greeted.wait(10)
            journeys.append(f"{(time.perf_counter() - begin) * 1000:.0f} ms ({ms:g} ms)")
            print(f"  three processes, {ms:g} ms there and back between the cities")
            show("  visitor to host", walk(alice, room_id, bob, seconds))
            show("  host to visitor", walk(bob, room_id, alice, seconds))
            alice.post("travel/return", {})
        print(f"\nJourney until the visited city is there: {', '.join(journeys)}")
    finally:
        for process in servers:
            process.kill()
            process.wait()


def drive(base: str, room_id: str, people: int, seconds: float) -> None:
    """The browsers of the cost measurement; prints as JSON what they sent and received."""
    crowd = [Browser(base, f"kisi{n}") for n in range(people)]
    accepted = [0] * people
    for browser in crowd:
        browser.listen(note=False)

    def stroll(n: int) -> None:
        begin = time.perf_counter() + n / people / RATE_HZ
        for step in range(int(seconds * RATE_HZ)):
            time.sleep(max(0.0, begin + step / RATE_HZ - time.perf_counter()))
            accepted[n] += crowd[n].pose(room_id, step / 100, enter=step == 0)

    walkers = [threading.Thread(target=stroll, args=(n,)) for n in range(people)]
    begin = time.perf_counter()
    for walker in walkers:
        walker.start()
    for walker in walkers:
        walker.join()
    print(json.dumps({"seconds": time.perf_counter() - begin, "poses": sum(accepted),
                      "heard": sum(b.poses for b in crowd) / people, "bytes": sum(b.size for b in crowd) / people}))


def measure_cost(tmp: Path, crowds: list[int], seconds: float) -> None:
    kernel = DistraKernel(tmp / "crowd")
    room_id = kernel.bootstrap_world(egemen="ali")["oda"].id
    print(f"\nCost, everybody walks ({RATE_HZ} positions a second)\n"
          "  people   positions/s   CPU of the server   heard/s by each   download of each")
    for people in crowds:
        server = DistraGUIServer(kernel, port=0)
        server.start_background()
        try:
            begin = time.process_time()
            done = subprocess.run([sys.executable, __file__, "--drive", f"http://127.0.0.1:{server.port}", room_id,
                                   str(people), str(seconds)], check=True, capture_output=True, text=True)
            cpu = time.process_time() - begin
        finally:
            server.stop()
        result = json.loads(done.stdout)
        took = result["seconds"]
        print(f"  {people:6} {result['poses'] / took:13.0f} {100 * cpu / took:18.1f}% {result['heard'] / took:17.0f} "
              f"{result['bytes'] / took / 1024:12.1f} KiB/s")
    kernel.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--people", type=int, nargs="+", default=[2, 5, 10, 20])
    parser.add_argument("--round-trip", type=float, nargs="+", default=[0, 50, 100], metavar="MS")
    parser.add_argument("--seconds", type=float, default=5.0)
    parser.add_argument("--drive", nargs=4, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.drive:
        base, room_id, people, seconds = args.drive
        drive(base, room_id, int(people), float(seconds))
        return
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        measure_way(Path(tmp), args.round_trip, args.seconds)
        measure_cost(Path(tmp), args.people, args.seconds)


if __name__ == "__main__":
    main()
