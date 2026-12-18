"""Offline world snapshots. Use a fresh directory for every backup and restore."""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from .migrations import SCHEMA_VERSION


class WorldChangedError(ValueError):
    """The snapshot must be retried after concurrent writes."""

_EXTRAS = (
    "room_decor.json", "ai_providers.json", "transit_routes.json", "travel_state.json",
    "gorev_panolari.json", "resmi_kurum.json", ".net_secret", ".seal_secret",
)


def _digest(path: Path) -> str:
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Eksik veya geçersiz dosya: {path.name}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _files(root: Path) -> dict[str, str]:
    # Never use paths supplied by the manifest to read or create files.
    store = root / "evrak_store"
    if store.is_symlink() or not store.is_dir():
        raise ValueError("Geçersiz evrak deposu")
    paths = [root / name for name in _EXTRAS if (root / name).exists()]
    paths.extend(store.glob("*.dat"))
    return {p.relative_to(root).as_posix(): _digest(p) for p in paths}


def _verify(root: Path) -> dict[str, str]:
    db = root / "registry.db"
    files = _files(root)
    files["registry.db"] = _digest(db)
    with closing(sqlite3.connect(db.as_uri() + "?immutable=1", uri=True)) as conn:
        if conn.execute("PRAGMA user_version").fetchone()[0] > SCHEMA_VERSION:
            raise ValueError("Daha yeni bir distRA sürümü gerekiyor")
        if conn.execute("PRAGMA integrity_check").fetchone() != ("ok",) or conn.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Kayıt defteri doğrulanamadı")
        for (eid,) in conn.execute("SELECT id FROM nodes WHERE node_type='evrak'"):
            if f"evrak_store/{eid}.dat" not in files:
                raise ValueError(f"Evrak dosyası eksik: {eid}")
    return files


def snapshot(source: Path, target: Path, *, restore: bool = False) -> dict[str, object]:
    """Copy a stopped world or restore a trusted local snapshot; never merge worlds."""
    source = source.expanduser().resolve()
    target = target.expanduser().absolute()
    if target.exists() or target.is_symlink() or target.resolve().is_relative_to(source):
        raise ValueError("Kaynak dışında, henüz var olmayan bir hedef dizin seçin")
    db = source / "registry.db"
    if not db.is_file() or db.is_symlink():
        raise ValueError("Kayıt defteri bulunamadı")
    if restore:
        manifest = source / "snapshot.json"
        if manifest.is_symlink() or not manifest.is_file():
            raise ValueError("Yedek listesi bulunamadı")
        expected = json.loads(manifest.read_text(encoding="utf-8"))
        if expected != {"version": 1, "files": _verify(source)}:
            raise ValueError("Yedek bütünlüğü doğrulanamadı")
    files = _files(source)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "world"
        (stage / "evrak_store").mkdir(parents=True)
        if restore:
            shutil.copyfile(db, stage / "registry.db")
        else:
            with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as src, closing(
                sqlite3.connect(stage / "registry.db")
            ) as dst:
                src.backup(dst)
        for name in files:
            shutil.copyfile(source / name, stage / name)
        actual = _verify(stage)
        if restore:
            if actual != expected["files"]:
                raise ValueError("Kopyalanan dosyalar yedekle eşleşmiyor")
        else:
            if files != _files(source) or any(actual[key] != value for key, value in files.items()):
                raise WorldChangedError("Yedekleme sırasında dünya değişti")
            (stage / "snapshot.json").write_text(
                json.dumps({"version": 1, "files": actual}, sort_keys=True, indent=2), encoding="utf-8"
            )
        stage.chmod(0o700)
        stage.rename(target)
    return {"path": str(target), "files": len(actual), "restored": restore}
