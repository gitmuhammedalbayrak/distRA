"""Offline, append-only world exchange on a trusted, coherent shared filesystem."""

import hashlib
import json
import shutil
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path

from .snapshots import _verify, snapshot

_BASE = ".distra-base"


def _separate(local: Path, remote: Path) -> None:
    if local.is_relative_to(remote) or remote.is_relative_to(local):
        raise ValueError("Dünya ve paylaşım ayrı dizinlerde olmalı")


def _revision(folder: Path, parent: str | None) -> str:
    manifest = folder / "snapshot.json"
    if folder.is_symlink() or manifest.is_symlink() or not manifest.is_file():
        raise ValueError("Geçersiz sürüm dizini")
    data = manifest.read_bytes()
    if json.loads(data) != {"version": 1, "files": _verify(folder)}:
        raise ValueError("Sürüm bütünlüğü doğrulanamadı")
    return hashlib.sha256((parent or "").encode("ascii") + data).hexdigest()


def _chain(remote: Path) -> dict[str, Path]:
    chain: dict[str, Path] = {}
    parent = None
    for folder in sorted(remote.iterdir()):
        if folder.name == ".push-lock":
            continue
        if not folder.name.startswith(f"{len(chain) + 1:012d}-"):
            raise ValueError("Paylaşım boş olmalı veya geçerli bir sürüm geçmişi içermeli")
        parent = _revision(folder, parent)
        if folder.name.split("-", 1)[1] != parent:
            raise ValueError("Sürüm zinciri doğrulanamadı")
        chain[parent] = folder
    return chain


def history(remote: Path) -> dict[str, object]:
    revisions = list(_chain(remote.expanduser().resolve()))
    return {"revision": revisions[-1] if revisions else None, "revisions": revisions}


def mirror(remote: Path, destination: Path, *, every: int = 0) -> Iterator[dict[str, object]]:
    """Replicate missing revisions in sequence. Never rewrite a divergent local copy."""
    remote = remote.expanduser().resolve()
    destination = destination.expanduser().resolve()
    _separate(destination, remote)
    if every < 0:
        raise ValueError("Geçersiz eşitleme aralığı")
    destination.mkdir(mode=0o700, exist_ok=True)
    while True:
        upstream = _chain(remote)
        lock = destination / ".push-lock"
        lock.mkdir(mode=0o700)
        try:
            local = _chain(destination)
            if list(local) != list(upstream)[:len(local)]:
                raise ValueError("Yerel geçmiş paylaşım ile uyuşmuyor")
            parent = next(reversed(local), None)
            for revision, folder in upstream.items():
                if revision in local:
                    continue
                with tempfile.TemporaryDirectory(dir=lock) as tmp:
                    stage = Path(tmp) / "copy"
                    # Copy only the files that participate in the verified manifest.
                    snapshot(folder, stage, restore=True)
                    shutil.copyfile(folder / "snapshot.json", stage / "snapshot.json")
                    if _revision(stage, parent) != revision:
                        raise ValueError("Sürüm aktarım sırasında değişti")
                    stage.rename(destination / folder.name)
                    parent = revision
        finally:
            lock.rmdir()
        yield {"revision": parent, "copied": len(upstream) - len(local)}
        if not every:
            break
        time.sleep(every)


def push(source: Path, remote: Path) -> dict[str, object]:
    source = source.expanduser().resolve()
    remote = remote.expanduser().resolve()
    _separate(source, remote)
    marker = source / _BASE
    if marker.is_symlink():
        raise ValueError("Geçersiz yerel sürüm")
    base = marker.read_text(encoding="ascii") if marker.exists() else None
    remote.mkdir(mode=0o700, exist_ok=True)
    lock = remote / ".push-lock"
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError:
        raise ValueError("Paylaşım kilitli, başka bir aktarım olabilir")
    try:
        chain = _chain(remote)
        if base != next(reversed(chain), None):
            raise ValueError("Sürüm çakışması. Son sürümü yeni bir dizine alın.")
        # Stage below the lock so readers only see complete, numbered revisions.
        with tempfile.TemporaryDirectory(dir=lock) as tmp, tempfile.TemporaryDirectory(dir=source) as local:
            stage = Path(tmp) / "world"
            result = snapshot(source, stage)
            revision = _revision(stage, base)
            pending = Path(local) / _BASE
            pending.write_text(revision, encoding="ascii")
            stage.rename(remote / f"{len(chain) + 1:012d}-{revision}")
            pending.replace(marker)
            return {"revision": revision, "files": result["files"], "path": str(remote)}
    finally:
        lock.rmdir()


def pull(remote: Path, target: Path, revision: str | None = None) -> dict[str, object]:
    remote = remote.expanduser().resolve()
    target = target.expanduser().absolute()
    _separate(target.resolve(), remote)
    if target.exists() or target.is_symlink():
        raise ValueError("Hedef dizin zaten var")
    chain = _chain(remote)
    if revision is None:
        revision = next(reversed(chain), None)
    if revision is None or revision not in chain:
        raise ValueError("Sürüm bulunamadı")
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "world"
        result = snapshot(chain[revision], stage, restore=True)
        (stage / _BASE).write_text(revision, encoding="ascii")
        stage.rename(target)
    return {**result, "path": str(target), "revision": revision}
