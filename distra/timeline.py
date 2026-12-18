"""Periodic verified checkpoints. Only completed copies become visible to readers."""

from __future__ import annotations

import json
import re
import sqlite3
import tempfile
import time
from collections.abc import Iterator
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from .snapshots import WorldChangedError, _verify, snapshot

_STAMP = re.compile(r"[0-9]{8}T[0-9]{12}Z")


def checkpoints(directory: Path) -> list[Path]:
    """Return a dedicated archive's completed checkpoints, oldest first."""
    result = []
    for path in sorted(directory.iterdir()):
        if path.name == ".recording":
            continue
        if not _STAMP.fullmatch(path.name) or path.is_symlink() or not path.is_dir():
            raise ValueError("Zaman çizelgesi için ayrı bir dizin seçin")
        result.append(path)
    return result


def _capture(root: Path, archive: Path, limit: int) -> dict[str, object]:
    db = root / "registry.db"
    if not db.is_file() or db.is_symlink():
        raise ValueError("Dünya bulunamadı")
    archive.mkdir(mode=0o700, exist_ok=True)
    lock = archive / ".recording"
    lock.mkdir(mode=0o700)
    try:
        versions = checkpoints(archive)
        if len(versions) >= limit:
            raise ValueError("Kayıt sınırına ulaşıldı. Yeni arşiv seçin veya sınırı artırın.")
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        if versions and stamp <= versions[-1].name:
            raise ValueError("Sistem saati son kayıttan önce")
        with tempfile.TemporaryDirectory(dir=lock) as temp, closing(
            sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
        ) as monitor:
            stage = Path(temp) / "copy"
            version = monitor.execute("PRAGMA data_version").fetchone()
            snapshot(root, stage)
            if monitor.execute("PRAGMA data_version").fetchone() != version:
                raise WorldChangedError("Kopyalama sırasında kayıt defteri değişti")
            if versions:
                last = versions[-1]
                manifest = json.loads((last / "snapshot.json").read_text(encoding="utf-8"))
                if manifest != {"version": 1, "files": _verify(last)}:
                    raise ValueError("Önceki kayıt doğrulanamadı")
                if manifest == json.loads((stage / "snapshot.json").read_text(encoding="utf-8")):
                    return {"path": str(last), "created": False}
            target = archive / stamp
            stage.rename(target)
            return {"path": str(target), "created": True}
    finally:
        lock.rmdir()


def record(root: Path, archive: Path, *, every: int = 0, limit: int = 48) -> Iterator[dict[str, object]]:
    """Record once or keep recording while this process runs. Never evict previous versions."""
    root = root.expanduser().resolve()
    archive = archive.expanduser().resolve()
    if root.is_relative_to(archive) or archive.is_relative_to(root):
        raise ValueError("Arşiv ve dünya ayrı dizinlerde olmalı")
    if every < 0 or limit < 1:
        raise ValueError("Geçersiz kayıt aralığı veya sınır")
    while True:
        try:
            event = _capture(root, archive, limit)
        except WorldChangedError as exc:
            if not every:
                raise
            event = {"created": False, "retry": str(exc)}
        yield event
        if not every:
            break
        time.sleep(every)
