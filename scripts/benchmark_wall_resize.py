#!/usr/bin/env python3
"""Wall-resize drag/save benchmark and correctness check (#27).

Drives the same HTTP calls the 3D top-down editor makes:
  * while dragging a corner: POST /api/gui/layout/building/validate per new extent
  * on mouse-up: validate + POST /api/gui/layout/building/resize

Scenarios (issue #27): empty room, empty desk near the east wall, the same desk
with a document and a desk lamp on top, and a loaded desk far from the wall.
Each runs in a "small" world (only the edited building) and a "large" world
(4 extra buildings x 2 floors x 3 rooms with desks, documents and decor).

Usage:
    python3 scripts/benchmark_wall_resize.py --label v0.7.0 --iterations 20
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.ontology import NodeType  # noqa: E402
from distra.spatial_layout import get_building_floorplan, get_room_layout, move_item, place_catalog_item  # noqa: E402

ACTOR = "hakan"
SCENARIOS = ("bos-oda", "bos-masa-duvar-yakini", "dolu-masa-duvar-yakini", "dolu-masa-uzakta")


def _post(base: str, path: str, body: dict) -> tuple[int, dict]:
    req = urllib.request.Request(
        base + path, data=json.dumps(body).encode(), method="POST", headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"{}")
        except ValueError:
            return exc.code, {}


def _pct(values: list[float], q: float) -> float:
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, round(q * (len(ordered) - 1))))
    return ordered[idx]


def _stats(values: list[float]) -> dict:
    return {"median": round(statistics.median(values), 3), "p95": round(_pct(values, 0.95), 3)}


def _populate_large_world(kernel: DistraKernel, beylik_id: str) -> None:
    for bi in range(4):
        b = kernel.create_node(NodeType.BINA, f"ek-bina-{bi}", owner=ACTOR, parent_id=beylik_id)
        for fi in range(2):
            f = kernel.create_node(NodeType.KAT, f"kat-{fi + 1}", owner=ACTOR, parent_id=b.id)
            for ri in range(3):
                r = kernel.create_node(NodeType.ODA, f"oda-{ri}", owner=ACTOR, parent_id=f.id)
                m = kernel.create_node(NodeType.MASA, "masa", owner=ACTOR, parent_id=r.id)
                for ei in range(2):
                    kernel.write_evrak(m.id, f"not-{ei}.txt", "icerik", owner=ACTOR)
                try:
                    place_catalog_item(kernel, room_id=r.id, model_id="bitki", x=-4.0, y=0.0, z=-3.0, actor=ACTOR)
                except Exception:
                    pass


def _setup(kind: str, scenario: str):
    tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
    kernel = DistraKernel(Path(tmp.name), strict_acl=True)
    world = kernel.bootstrap_world(ulke="turkiye", arazi="disk0", beylik="ana-beylik", egemen=ACTOR)
    bina = kernel.create_node(NodeType.BINA, "olcum-binasi", owner=ACTOR, parent_id=world["beylik"].id)
    kat = kernel.create_node(NodeType.KAT, "kat-1", owner=ACTOR, parent_id=bina.id)
    oda = kernel.create_node(NodeType.ODA, "ofis", owner=ACTOR, parent_id=kat.id)
    tracked: dict = {"desk": None, "evrak": None, "lamp": None}

    if scenario != "bos-oda":
        desk = kernel.create_node(NodeType.MASA, "kenar-masa", owner=ACTOR, parent_id=oda.id)
        near = scenario in ("bos-masa-duvar-yakini", "dolu-masa-duvar-yakini")
        dx, dz = (4.2, 2.8) if near else (-3.0, -1.0)
        move_item(kernel, item_kind="masa", item_id=desk.id, target_room_id=oda.id, x=dx, y=0.0, z=dz, actor=ACTOR)
        tracked["desk"] = desk.id
        if scenario.startswith("dolu"):
            ev = kernel.write_evrak(desk.id, "plan.txt", "icerik", owner=ACTOR)
            move_item(
                kernel, item_kind="evrak", item_id=ev.id, target_room_id=oda.id,
                x=dx + 0.3, y=0.75, z=dz + 0.1, support_id=desk.id, actor=ACTOR,
            )
            lamp = place_catalog_item(
                kernel, room_id=oda.id, model_id="lamba-masa",
                x=dx - 0.3, y=0.75, z=dz - 0.1, support_id=desk.id, actor=ACTOR,
            )
            tracked["evrak"] = ev.id
            tracked["lamp"] = lamp["id"]

    if kind == "large":
        _populate_large_world(kernel, world["beylik"].id)
    return tmp, kernel, bina, oda, tracked


def _world_positions(kernel: DistraKernel, bina_id: str, oda_id: str, tracked: dict) -> dict:
    fp = get_building_floorplan(kernel, bina_id)
    cx = (fp["min_x"] + fp["max_x"]) / 2.0
    cz = (fp["min_z"] + fp["max_z"]) / 2.0
    layout = get_room_layout(kernel, oda_id)
    out: dict = {}
    pools = {"desk": layout["masas"], "evrak": layout["evraks"], "lamp": layout["decor"]}
    for key, item_id in tracked.items():
        if not item_id:
            continue
        item = next((i for i in pools[key] if i["id"] == item_id), None)
        out[key] = None if item is None else (round(item["x"] + cx, 3), round(item["z"] + cz, 3))
    return out


def run_case(kind: str, scenario: str, iterations: int) -> dict:
    tmp, kernel, bina, oda, tracked = _setup(kind, scenario)
    gui = DistraGUIServer(kernel, port=0)
    gui.start_background()
    base = f"http://127.0.0.1:{gui.port}"
    try:
        start = get_building_floorplan(kernel, bina.id)
        ext = {k: start[k] for k in ("min_x", "max_x", "min_z", "max_z")}
        before_pos = _world_positions(kernel, bina.id, oda.id, tracked)

        # Drag preview: east corner moves 6.0 -> 10.0 -> 6.0 in 0.5 m steps (one validate per new extent).
        steps = [6.0 + 0.5 * i for i in range(9)] + [10.0 - 0.5 * i for i in range(1, 9)]
        drag: list[float] = []
        for _ in range(iterations):
            for mx in steps:
                t0 = time.perf_counter()
                st, _ = _post(base, "/api/gui/layout/building/validate", {"building_id": bina.id, **ext, "max_x": mx})
                drag.append((time.perf_counter() - t0) * 1000)
                assert st == 200, st

        # Drop -> save: validate + resize to max_x=8, then back to the original extents.
        save: list[float] = []
        relation_ok = True
        for i in range(iterations):
            target = dict(ext, max_x=8.0) if i % 2 == 0 else dict(ext)
            t0 = time.perf_counter()
            st, val = _post(base, "/api/gui/layout/building/validate", {"building_id": bina.id, **target})
            ok = st == 200 and val.get("valid")
            if ok:
                st, _ = _post(base, "/api/gui/layout/building/resize", {"building_id": bina.id, **target, "actor": ACTOR})
                ok = st == 200
            save.append((time.perf_counter() - t0) * 1000)
            if not ok:
                relation_ok = False
            reloaded = DistraKernel(kernel.root_dir, strict_acl=True)
            if _world_positions(reloaded, bina.id, oda.id, tracked) != before_pos:
                relation_ok = False

        # Asymmetric shrink of the far (west) wall must also keep world positions.
        _post(base, "/api/gui/layout/building/resize", {"building_id": bina.id, **dict(ext, min_x=-2.0), "actor": ACTOR})
        reloaded = DistraKernel(kernel.root_dir, strict_acl=True)
        if _world_positions(reloaded, bina.id, oda.id, tracked) != before_pos:
            relation_ok = False
        _post(base, "/api/gui/layout/building/resize", {"building_id": bina.id, **ext, "actor": ACTOR})

        # Conflicting shrink (east wall past the near desk) must be rejected without mutation.
        conflict = None
        if scenario in ("bos-masa-duvar-yakini", "dolu-masa-duvar-yakini"):
            snap_fp = get_building_floorplan(kernel, bina.id)
            snap_pos = _world_positions(kernel, bina.id, oda.id, tracked)
            st_v, val = _post(base, "/api/gui/layout/building/validate", {"building_id": bina.id, **dict(ext, max_x=4.0)})
            st_r, _ = _post(base, "/api/gui/layout/building/resize", {"building_id": bina.id, **dict(ext, max_x=4.0), "actor": ACTOR})
            unchanged = (
                get_building_floorplan(kernel, bina.id) == snap_fp
                and _world_positions(kernel, bina.id, oda.id, tracked) == snap_pos
            )
            conflict = bool(st_v == 200 and not val.get("valid") and st_r >= 400 and unchanged)

        return {
            "world": kind,
            "scenario": scenario,
            "drag_validate_ms": _stats(drag),
            "drop_save_ms": _stats(save),
            "positions_preserved": relation_ok,
            "conflict_rejected_unchanged": conflict,
        }
    finally:
        gui.stop()
        tmp.cleanup()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--label", default="current")
    ap.add_argument("--iterations", type=int, default=20)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    results = [run_case(kind, sc, args.iterations) for kind in ("small", "large") for sc in SCENARIOS]
    if args.json:
        print(json.dumps({"label": args.label, "results": results}, ensure_ascii=False, indent=2))
        return 0
    print(f"# {args.label} — iterations={args.iterations}")
    print("world  scenario                 drag p50/p95 ms    save p50/p95 ms    positions  conflict")
    for r in results:
        d, s = r["drag_validate_ms"], r["drop_save_ms"]
        print(
            f"{r['world']:<6} {r['scenario']:<24} {d['median']:>7.2f}/{d['p95']:<8.2f}  "
            f"{s['median']:>7.2f}/{s['p95']:<8.2f}  {str(r['positions_preserved']):<9}  {r['conflict_rejected_unchanged']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
