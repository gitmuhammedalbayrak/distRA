"""Measure the cost of live positions inside a room (#47).

Two parts:
1. Hub fan-out: N people in one room each publish at 8 Hz for a few seconds while every one of them
   listens; reports CPU time per published pose and the event bytes each listener receives per second.
2. HTTP path: POST /api/gui/pose round-trip time on localhost (what one browser pays per update).

Usage: python scripts/benchmark_live_pose.py [--people 2 5 10] [--seconds 3]
"""

from __future__ import annotations

import argparse
import json
import queue
import statistics
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.realtime import RoomRealtimeHub  # noqa: E402

RATE_HZ = 8


def frame_bytes(ev: dict) -> int:
    return len(f"event: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n".encode())


def hub_fanout(kernel: DistraKernel, room_id: str, people: int, seconds: float) -> dict[str, float]:
    hub = RoomRealtimeHub()
    actors = [f"kisi{i}" for i in range(people)]
    for a in actors:
        kernel.move_presence(room_id, actor=a)
    queues = [hub.subscribe(room_id) for _ in actors]
    received = [0] * people
    rx_bytes = [0] * people
    stop = threading.Event()

    def drain(i: int) -> None:
        while not stop.is_set():
            try:
                ev = queues[i].get(timeout=0.2)
            except queue.Empty:
                continue
            received[i] += 1
            rx_bytes[i] += frame_bytes(ev)

    threads = [threading.Thread(target=drain, args=(i,), daemon=True) for i in range(people)]
    for t in threads:
        t.start()
    wall0 = time.perf_counter()
    published = 0
    period = 1.0 / RATE_HZ
    next_tick = time.perf_counter()
    while time.perf_counter() - wall0 < seconds:
        for i, a in enumerate(actors):
            res = hub.publish_pose(kernel, room_id, a, x=(published % 40) * 0.05, y=0, z=i * 0.3, yaw=0.1)
            published += int(res["accepted"])
        next_tick += period
        time.sleep(max(0.0, next_tick - time.perf_counter()))
    wall = time.perf_counter() - wall0
    time.sleep(0.3)
    stop.set()
    us_per_pose = publish_cost(kernel, room_id, people)
    return {
        "people": people,
        "published_per_s": published / wall,
        "cpu_us_per_pose": us_per_pose,
        "cpu_ms_per_s": us_per_pose * published / wall / 1000,
        "events_per_listener_per_s": statistics.mean(received) / wall,
        "kbytes_per_listener_per_s": statistics.mean(rx_bytes) / wall / 1024,
    }


def publish_cost(kernel: DistraKernel, room_id: str, listeners: int, calls: int = 20000) -> float:
    """Microseconds of one publish_pose including fan-out to `listeners` queues (rate limit off)."""
    hub = RoomRealtimeHub()
    hub.POSE_MIN_INTERVAL = 0.0  # type: ignore[misc]
    kernel.move_presence(room_id, actor="olcum")
    queues = [hub.subscribe(room_id) for _ in range(listeners)]
    t0 = time.perf_counter()
    for i in range(calls):
        hub.publish_pose(kernel, room_id, "olcum", x=i * 0.001, y=0, z=0, yaw=0)
        if i % 100 == 0:
            for q in queues:
                while not q.empty():
                    q.get_nowait()
    return (time.perf_counter() - t0) * 1e6 / calls


def http_round_trip(kernel: DistraKernel, room_id: str, n: int = 200) -> dict[str, float]:
    gui = DistraGUIServer(kernel, port=0)
    gui.start_background()
    kernel.move_presence(room_id, actor="olcum")
    url = f"http://127.0.0.1:{gui.port}/api/gui/pose"
    times = []
    try:
        for i in range(n):
            body = json.dumps({"room_id": room_id, "actor": "olcum", "x": i * 0.01, "y": 0, "z": 0, "yaw": 0}).encode()
            t0 = time.perf_counter()
            req = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as res:
                res.read()
            times.append((time.perf_counter() - t0) * 1000)
            time.sleep(RoomRealtimeHub.POSE_MIN_INTERVAL)
    finally:
        gui.stop()
    times.sort()
    return {"requests": n, "mean_ms": statistics.mean(times), "p95_ms": times[int(len(times) * 0.95) - 1],
            "request_bytes": len(body)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--people", type=int, nargs="+", default=[2, 5, 10])
    ap.add_argument("--seconds", type=float, default=3.0)
    args = ap.parse_args()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        kernel = DistraKernel(Path(tmp))
        room = kernel.bootstrap_world(egemen="ali")["oda"]
        print(f"Hub fan-out at {RATE_HZ} Hz per person ({args.seconds:.0f} s each)")
        print("people | poses/s | CPU ms/s | CPU us/pose | events/s per listener | KiB/s per listener")
        for n in args.people:
            r = hub_fanout(kernel, room.id, n, args.seconds)
            print(f"{r['people']:>6} | {r['published_per_s']:7.1f} | {r['cpu_ms_per_s']:8.1f} | {r['cpu_us_per_pose']:11.1f} | "
                  f"{r['events_per_listener_per_s']:21.1f} | {r['kbytes_per_listener_per_s']:18.2f}")
        h = http_round_trip(kernel, room.id)
        print(f"\nHTTP POST /api/gui/pose on localhost: mean {h['mean_ms']:.2f} ms, p95 {h['p95_ms']:.2f} ms "
              f"over {h['requests']} requests, {h['request_bytes']} bytes of JSON per request")
        kernel.close()


if __name__ == "__main__":
    main()
