"""Builds the furniture models: runs the model functions for both levels of detail and writes raw files to a cache.

    python3 tools/assets/furniture/fetch.py <cache dir>      photographs and scans, into <cache dir>/src
    python3 tools/assets/furniture/library.py <cache dir>    picture with the backs of all books
    <blender python> tools/assets/furniture/build.py <cache dir> [model id ...]
    node tools/assets/furniture/pack.mjs <cache dir> distra/web/assets/furniture

This step needs Blender's Python (bpy 4.5); the last one compresses the models and pictures and writes manifest.json.
Sizes come from distra/furniture_catalog.py.
"""

from __future__ import annotations

import importlib
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[2])]

import kit  # noqa: E402
from registry import MODELS, cache_dir, set_cache  # noqa: E402

MODULES = ("tables", "seating", "sofas", "beds", "storage", "lamps", "coffee", "fittings", "decor", "paper", "desktop")
TOLERANCE = 0.02


def build(model_id: str) -> str:
    spec = MODELS[model_id]
    lods: dict[str, list[dict]] = {}
    counts, started = [], time.time()
    shadow = None
    kit.Detail.fine = min(1.0, max(spec.size) / 0.3) ** 2  # one comes closer to small things
    for lod in (0, 1):
        kit.Detail.lod = lod
        model = kit.Model(model_id, spec.size, spec.stands)
        spec.make(model)
        if lod == 0:
            low, high = model.bounds()
            check_size(model_id, spec, low, high)
            shadow = kit.contact_shadow(model, spec.shadow) if spec.shadow else None
        shade = kit.AO(model, reach=spec.reach)
        lods[f"lod{lod}"] = model.meshes(kit.TakenOver(lods["lod0"], shade) if lod else shade)
        counts.append(sum(len(m["idx"]) for m in lods[f"lod{lod}"]))
    out = cache_dir() / "raw"
    out.mkdir(parents=True, exist_ok=True)
    kit.write_glb(str(out / f"{model_id}.glb"), lods)
    facts = {"size": [round(x, 4) for x in spec.size], "stands": spec.stands, "triangles": counts, **spec.facts}
    if shadow is not None:
        dark, rect = shadow
        (np.clip(dark, 0, 1) * 255).astype(np.uint8).tofile(out / f"{model_id}.shadow")
        facts["shadow"] = [round(float(x), 4) for x in rect]
    (out / f"{model_id}.json").write_text(json.dumps(facts, ensure_ascii=False))
    slots = sorted({m["slot"] for m in lods["lod0"]})
    return (f"{model_id:22s} {counts[0]:6d} {counts[1]:5d} tris  box {np.round(high - low, 3)}  "
            f"{time.time() - started:4.1f}s  {' '.join(slots)}")


def check_size(model_id: str, spec, low: np.ndarray, high: np.ndarray) -> None:
    """The footprint in the catalogue is what people collide with, so the model has to stay inside it."""
    w, d, h = spec.size
    y0 = {"wall": -h / 2, "ceiling": -h}.get(spec.stands, 0.0)
    box = np.array([[-w / 2, y0, -d / 2], [w / 2, y0 + h, d / 2]])
    over = max(float((box[0] - low).max()), float((high - box[1]).max()))
    if over > TOLERANCE:
        raise SystemExit(f"{model_id}: {over * 100:.1f} cm outside its footprint; {low.round(3)} .. {high.round(3)}")
    if spec.stands in ("floor", "table") and abs(low[1]) > 0.004:
        raise SystemExit(f"{model_id}: does not stand on the floor, lowest point y = {low[1]:.3f}")


def main() -> None:
    set_cache(Path(sys.argv[1]))
    for name in MODULES:
        if (HERE / f"{name}.py").exists():
            importlib.import_module(name)
    wanted = sys.argv[2:] or list(MODELS)
    for model_id in wanted:
        print(build(model_id), flush=True)


if __name__ == "__main__":
    main()
