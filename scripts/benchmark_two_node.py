#!/usr/bin/env python3
"""Repeatable two-node benchmark suite for distRA stabilization & performance (#25)."""

from __future__ import annotations

import argparse
import json
import os
import platform
import statistics
import sys
import tempfile
import time
import tracemalloc
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel
from distra.network import DistraNetClient, DistraNetServer
from distra.ontology import NodeType
from distra.paper import (
    add_suggestion,
    create_table_notebook,
    read_paper_doc,
    resolve_suggestion,
    upsert_table_row,
)
from distra.public_spaces import (
    create_cafe_venue,
    create_library_venue,
    publish_book,
    unpublish_book,
)
from distra.realtime import RoomRealtimeHub
from distra.travel import add_route, embark_travel, return_from_travel


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((pct / 100.0) * (len(ordered) - 1)))))
    return round(ordered[idx], 3)


def _stats(samples_ms: list[float]) -> dict[str, float]:
    return {
        "count": len(samples_ms),
        "cold_ms": round(samples_ms[0], 3) if samples_ms else 0.0,
        "median_ms": round(statistics.median(samples_ms[1:] or samples_ms), 3),
        "p95_ms": _percentile(samples_ms[1:] or samples_ms, 95.0),
        "mean_ms": round(statistics.mean(samples_ms[1:] or samples_ms), 3),
    }


def _seed_scaled_world(kernel: DistraKernel, *, owner: str, buildings: int, floors: int, rooms_per_floor: int, docs: int) -> None:
    world = kernel.bootstrap_world(egemen=owner)
    beylik = world["beylik"]
    created_masas = [world["masa"]]
    for bi in range(buildings):
        b = kernel.ensure_node(NodeType.BINA, f"ofis-{bi+1}", owner=owner, parent_id=beylik.id)
        for fi in range(floors):
            fl = kernel.ensure_node(NodeType.KAT, f"kat-{fi+1}", owner=owner, parent_id=b.id)
            for ri in range(rooms_per_floor):
                rm = kernel.ensure_node(NodeType.ODA, f"oda-{ri+1}", owner=owner, parent_id=fl.id)
                m = kernel.get_child_by_name(rm.id, "main", NodeType.MASA)
                if m:
                    created_masas.append(m)
    for di in range(docs):
        target_masa = created_masas[di % len(created_masas)]
        kernel.write_evrak(target_masa.id, f"rapor-{di+1}.txt", f"Otomatik test dokümanı #{di+1}", owner=owner)


def _http_get(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=10.0) as resp:
        return resp.read()


def run_benchmark(iterations: int = 20, label: str = "run") -> dict[str, Any]:
    results: dict[str, Any] = {
        "label": label,
        "iterations": iterations,
        "environment": {
            "python": platform.python_version(),
            "platform": platform.platform(),
            "cpu_count": os.cpu_count(),
        },
        "worlds": {},
        "flows": {},
    }

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)

        # 1. Small vs Large GUI state load benchmarks
        for wname, cfg in (
            ("small", {"buildings": 1, "floors": 1, "rooms_per_floor": 2, "docs": 5}),
            ("large", {"buildings": 4, "floors": 2, "rooms_per_floor": 3, "docs": 40}),
        ):
            wk = DistraKernel(tmp_path / f"world_{wname}", strict_acl=True)
            _seed_scaled_world(wk, owner="admin", **cfg)
            gui = DistraGUIServer(wk, port=0)
            gui.start_background()
            try:
                base = f"http://127.0.0.1:{gui.port}"
                times: list[float] = []
                for _ in range(iterations + 1):
                    t0 = time.perf_counter()
                    raw = _http_get(f"{base}/api/gui/state?actor=admin")
                    dt = (time.perf_counter() - t0) * 1000.0
                    assert len(json.loads(raw.decode("utf-8"))["world_map"]) >= 1
                    times.append(dt)
                results["worlds"][wname] = {**cfg, "gui_state_load": _stats(times)}
            finally:
                gui.stop()

        # 2. Full two-node cross-computer workflow benchmark (Host A + Host B)
        host_a_k = DistraKernel(tmp_path / "host_a", strict_acl=True)
        world_a = host_a_k.bootstrap_world(ulke="turkiye", arazi="marmara", beylik="istanbul", egemen="alice")
        lib_a = create_library_venue(host_a_k, name="merkez-kutuphane", access="open", owner="alice")
        cafe_a = create_cafe_venue(host_a_k, name="galata-kafe", access="open", owner="alice")

        host_b_k = DistraKernel(tmp_path / "host_b", strict_acl=True)
        world_b = host_b_k.bootstrap_world(ulke="ozbekistan", arazi="taskent-b", beylik="taskent", egemen="bob")
        host_b_k.join_room(world_b["oda"].id, actor="bob", actor_kind="human", masa_name="main")

        hub_a = RoomRealtimeHub()
        srv_a = DistraNetServer(host_a_k, port=0, realtime_hub=hub_a)
        gui_a = DistraGUIServer(host_a_k, port=0, realtime_hub=hub_a)
        gui_b = DistraGUIServer(host_b_k, port=0)
        srv_a.start_background()
        gui_a.start_background()
        gui_b.start_background()
        try:
            net_a_url = f"http://127.0.0.1:{srv_a.port}"
            route = add_route(
                host_b_k,
                name="İstanbul Kütüphane & Kafe",
                endpoint=net_a_url,
                vehicle="otobus",
                target_bina="merkez-kutuphane",
                target_oda="okuma-salonu",
            )

            notebook_times: list[float] = []
            publish_times: list[float] = []
            travel_times: list[float] = []
            guest_read_times: list[float] = []
            sse_cycle_times: list[float] = []

            tracemalloc.start()
            mem_start_kb, _ = tracemalloc.get_traced_memory()

            pub_book_ids: list[str] = []
            for i in range(iterations + 1):
                # Flow A: Table notebook create + reject-then-accept AI suggestion
                t0 = time.perf_counter()
                ev_node, doc = create_table_notebook(
                    host_a_k,
                    world_a["masa"].id,
                    f"gider-defteri-{i}.json",
                    owner="alice",
                    title=f"Gider Defteri {i}",
                    columns=[
                        {"key": "item", "label": "Kalem", "type": "text", "required": True},
                        {"key": "amount", "label": "Miktar", "type": "number"},
                        {"key": "unit_price", "label": "Birim Fiyat", "type": "number"},
                    ],
                )
                doc = upsert_table_row(
                    host_a_k,
                    ev_node.id,
                    1,
                    actor="alice",
                    cells={"item": "Sunucu", "amount": 2, "unit_price": 100},
                )
                row_id = doc["pages"][0]["rows"][0]["id"]
                doc = add_suggestion(
                    host_a_k,
                    ev_node.id,
                    actor="alice",
                    page_no=1,
                    row_id=row_id,
                    col_key="unit_price",
                    proposed_value=999,
                    note="Yanlış öneri testi",
                )
                sug_reject_id = doc["suggestions"][-1]["id"]
                doc = resolve_suggestion(host_a_k, ev_node.id, sug_reject_id, actor="alice", accept=False)
                doc = add_suggestion(
                    host_a_k,
                    ev_node.id,
                    actor="alice",
                    page_no=1,
                    row_id=row_id,
                    col_key="unit_price",
                    proposed_value=125,
                    note="Onaylı güncelleme",
                )
                sug_accept_id = doc["suggestions"][-1]["id"]
                resolve_suggestion(host_a_k, ev_node.id, sug_accept_id, actor="alice", accept=True)
                notebook_times.append((time.perf_counter() - t0) * 1000.0)

                final_doc = read_paper_doc(host_a_k, ev_node.id)
                assert final_doc["pages"][0]["rows"][0]["cells"]["unit_price"] == 125

                # Flow B: Publish notebook copy to open library
                t1 = time.perf_counter()
                pub = publish_book(
                    host_a_k,
                    lib_a["bina"]["id"],
                    ev_node.id,
                    actor="alice",
                    title=f"Yayınlanmış Defter {i}",
                    author="alice",
                    subject="finans",
                )
                publish_times.append((time.perf_counter() - t1) * 1000.0)
                pub_id = pub["book"]["id"]
                pub_book_ids.append(pub_id)

                # Flow C: Guest travel embark & return from Host B to Host A
                t2 = time.perf_counter()
                emb = embark_travel(host_b_k, route["id"], actor="bob")
                assert emb["ok"] is True
                token = emb["state"]["token"]
                travel_times.append((time.perf_counter() - t2) * 1000.0)

                # Flow D: Guest reads published library copy over HTTP
                t3 = time.perf_counter()
                g_client = DistraNetClient(net_a_url, token=token)
                book_res = g_client.library_book(pub_id)
                assert book_res["read_only"] is True
                guest_read_times.append((time.perf_counter() - t3) * 1000.0)

                # Flow E: SSE snapshot + chat emit + return cleanup
                t4 = time.perf_counter()
                room_id = cafe_a["salon"]["id"]
                _http_get(f"http://127.0.0.1:{gui_a.port}/api/gui/realtime/events?room_id={room_id}&actor=alice&once=1")
                hub_a.publish_chat(host_a_k, room_id, "alice", f"Ping #{i}")
                return_from_travel(host_b_k)
                sse_cycle_times.append((time.perf_counter() - t4) * 1000.0)

            mem_end_kb, mem_peak_kb = tracemalloc.get_traced_memory()
            tracemalloc.stop()

            # Restart Host A net server and verify disk state + unpublish + zero leaked subscribers
            srv_a.stop()
            srv_a = DistraNetServer(host_a_k, port=0, realtime_hub=hub_a)
            srv_a.start_background()
            net_a_url = f"http://127.0.0.1:{srv_a.port}"
            unpub = unpublish_book(host_a_k, lib_a["bina"]["id"], pub_book_ids[-1], actor="alice")
            assert unpub["unpublished"] is True
            assert len(hub_a._subscribers) == 0  # noqa: SLF001

            results["flows"] = {
                "table_notebook_suggestion_cycle": _stats(notebook_times),
                "library_publish_book": _stats(publish_times),
                "guest_travel_embark": _stats(travel_times),
                "guest_read_published_book": _stats(guest_read_times),
                "sse_snapshot_chat_and_return": _stats(sse_cycle_times),
                "memory_delta_kb": round((mem_end_kb - mem_start_kb) / 1024.0, 2),
                "memory_peak_kb": round(mem_peak_kb / 1024.0, 2),
                "active_sse_rooms_after_test": len(hub_a._subscribers),  # noqa: SLF001
            }
        finally:
            gui_b.stop()
            gui_a.stop()
            srv_a.stop()

    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="Run distRA two-node performance benchmark")
    parser.add_argument("--iterations", type=int, default=20)
    parser.add_argument("--label", default="benchmark")
    parser.add_argument("--json", default="")
    args = parser.parse_args()

    res = run_benchmark(iterations=args.iterations, label=args.label)
    payload = json.dumps(res, ensure_ascii=False, indent=2)
    if args.json:
        Path(args.json).write_text(payload, encoding="utf-8")
    print(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
