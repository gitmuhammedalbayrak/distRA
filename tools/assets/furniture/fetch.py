"""Downloads what the furniture is made from: museum photographs and a scanned plant, all in the public domain.

    python3 tools/assets/furniture/fetch.py <cache dir>

Files go to <cache dir>/src, where `registry.source` finds them. What is there already is not loaded again. The sources
are listed in distra/web/assets/furniture/CREDITS.md.
"""

from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

PICTURES = {
    "hali/star-usak.jpg": "https://images.metmuseum.org/CRDImages/is/original/DP168396.jpg",
    "hali/konya.jpg": "https://images.metmuseum.org/CRDImages/is/original/wb-22.100.25.JPG",
    "tablo/beykoz.jpg": "https://iiif.micr.io/BhKNQ/full/2000,/0/default.jpg",
}
SCAN, SIZE = "calathea_orbifolia_01", "1k"  # model of polyhaven.com and the size of its pictures


def load(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}),
                                timeout=120) as answer:
        return answer.read()


def save(path: Path, url: str) -> None:
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    data = load(url)
    path.write_bytes(data)
    print(f"{path.name}: {len(data) / 1e6:.1f} MB", flush=True)


def main() -> None:
    src = Path(sys.argv[1]) / "src"
    for name, url in PICTURES.items():
        save(src / name, url)
    if not (src / SCAN / f"{SCAN}.gltf").exists():
        gltf = json.loads(load(f"https://api.polyhaven.com/files/{SCAN}"))["gltf"][SIZE]["gltf"]
        for part, info in gltf["include"].items():
            save(src / SCAN / part, info["url"])
        save(src / SCAN / f"{SCAN}.gltf", gltf["url"])


if __name__ == "__main__":
    main()
