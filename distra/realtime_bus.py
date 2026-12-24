"""Connects the realtime hubs of all processes that serve the same world directory.

`distra gui` and `distra serve` are separate programs with separate memory, but a visitor's step arrives in
one of them and the browser that must show it is connected to the other. So one process leads: it holds a
lock file in the world directory and listens on a loopback port. The others connect to it, and it passes
every message on to all but the sender. The operating system frees the lock when the leader ends, however it
ends; then one of the others takes over and everybody tells everybody their state again.

A message is one line of JSON. Any user of the computer can connect to a loopback port, so before any data
both sides prove that they can read the key in the world directory.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import random
import secrets
import selectors
import socket
import sys
import threading
import time
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

LOGGER = logging.getLogger("distra.realtime")

LOCK_FILE = ".realtime.lock"
INFO_FILE = ".realtime.json"  # {port, key} of the current leader

HANDSHAKE_SECONDS = 2.0
MAX_STRANGERS = 16  # connections that have not proved the key yet
MAX_GREETING = 1024  # bytes a stranger may send
MAX_LINE = 1 << 20
MAX_BACKLOG = 4 << 20  # unsent bytes after which a peer that does not read is dropped

Message = dict[str, Any]


if sys.platform == "win32":
    import msvcrt

    def _take_lock(fd: int) -> None:
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            raise BlockingIOError(str(exc)) from exc
else:
    import fcntl

    def _take_lock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)


class _Peer:
    """One connection. `out` waits while the other side reads slowly."""

    def __init__(self, sock: socket.socket, *, leads: bool) -> None:
        self.sock = sock
        self.leads = leads  # the other side is the leader
        self.nonce = secrets.token_hex(16)
        self.expected = ""  # proof the leader still owes us
        self.deadline = time.monotonic() + HANDSHAKE_SECONDS
        self.trusted = False
        self.dead = False
        self.inbox = bytearray()
        self.out = bytearray()


class RealtimeBus:
    """Carries messages between the processes of one world.

    `lock` is the hub's own lock. A message is applied and passed on as one step under it, so that every
    process sees the same order; that is what makes "who sat down first" have one answer.
    """

    def __init__(self, root: Path, lock: threading.RLock, *, receive: Callable[[Message], None],
                 state: Callable[[], Iterable[Message]]) -> None:
        self._root = root
        self._lock = lock
        self._receive = receive  # called with the lock held
        self._state = state  # messages that bring a new peer up to date; called with the lock held
        self._key = b""
        self._peers: set[_Peer] = set()
        self._stop = threading.Event()
        self._doorbell, self._bell = socket.socketpair()
        self._doorbell.setblocking(False)
        self._bell.setblocking(False)
        self.leading = False
        self._thread = threading.Thread(target=self._run, name="distra-bus", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._ring()
        self._thread.join(timeout=5)
        self._doorbell.close()
        self._bell.close()

    @property
    def peers(self) -> int:
        """Processes connected right now (a follower sees only its leader)."""
        return len(self._peers)

    def publish(self, message: Message) -> None:
        """Send a message to all other processes. The caller holds the lock; never waits for a peer."""
        if self._peers:
            self._send(_line(message), self._peers)

    # ------------------------------------------------------------------ sending
    def _send(self, line: bytes, peers: Iterable[_Peer]) -> None:
        for peer in list(peers):
            peer.out += line
            self._flush(peer)
            if peer.out:
                self._ring()  # the loop goes on when the peer reads again

    def _flush(self, peer: _Peer) -> None:
        try:
            while peer.out:
                del peer.out[:peer.sock.send(peer.out)]
        except BlockingIOError:
            if len(peer.out) > MAX_BACKLOG:
                LOGGER.warning("Realtime peer does not read; dropping it")
                self._drop(peer)
        except OSError:
            self._drop(peer)

    def _drop(self, peer: _Peer) -> None:
        peer.dead = True  # the loop closes it: the selector must not be changed from another thread
        self._peers.discard(peer)
        self._ring()

    def _ring(self) -> None:
        try:
            self._bell.send(b"!")
        except OSError:
            pass  # already ringing, or closed

    # ------------------------------------------------------------------ election
    def _run(self) -> None:
        delay = 0.05
        complaint = ""
        while not self._stop.is_set():
            connected = False
            try:
                connected = self._take_part()
            except Exception as exc:  # for example a file system without locks; never leave without a word
                if repr(exc) != complaint:
                    complaint = repr(exc)
                    LOGGER.warning("Realtime state is not shared with other processes now: %r", exc)
            # A lost leader is replaced quickly; one that cannot be reached is asked less and less often.
            delay = 0.05 if connected else min(2.0, delay * 1.5)
            self._stop.wait(delay * random.uniform(0.5, 1.5))

    def _take_part(self) -> bool:
        """Lead if nobody does, otherwise follow, until that ends. True if there was a working connection."""
        lock_fd = os.open(self._root / LOCK_FILE, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            try:
                _take_lock(lock_fd)
            except BlockingIOError:
                return self._follow()
            return self._lead()
        finally:
            os.close(lock_fd)

    def _lead(self) -> bool:
        info = self._root / INFO_FILE
        with socket.create_server(("127.0.0.1", 0), backlog=MAX_STRANGERS) as server:
            self._key = secrets.token_bytes(32)
            draft = info.with_suffix(".tmp")
            with os.fdopen(os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as out:
                json.dump({"port": server.getsockname()[1], "key": self._key.hex()}, out)
            os.replace(draft, info)
            self.leading = True
            try:
                self._loop(server, [])
            finally:
                self.leading = False
        info.unlink(missing_ok=True)
        return True

    def _follow(self) -> bool:
        try:
            info = json.loads((self._root / INFO_FILE).read_text())
            self._key = bytes.fromhex(info["key"])
            sock = socket.create_connection(("127.0.0.1", int(info["port"])), timeout=HANDSHAKE_SECONDS)
        except (OSError, ValueError, KeyError, TypeError):
            return False  # the leader is just starting or has just gone
        leader = _Peer(sock, leads=True)
        self._loop(None, [leader])
        return leader.trusted

    # ------------------------------------------------------------------ the thread's loop
    def _loop(self, server: socket.socket | None, connections: list[_Peer]) -> None:
        """Serve all connections until we stop or, as a follower, until the leader is gone."""
        with selectors.DefaultSelector() as selector:
            selector.register(self._doorbell, selectors.EVENT_READ)
            if server is not None:
                server.setblocking(False)
                selector.register(server, selectors.EVENT_READ)
            for peer in connections:
                self._open(selector, peer)
            try:
                while not self._stop.is_set():
                    timeout = self._prepare(selector, connections)
                    if server is None and not connections:
                        return
                    for key, _ in selector.select(timeout):
                        if key.fileobj is self._doorbell:
                            _drain(self._doorbell)
                        elif key.fileobj is server:
                            assert server is not None
                            self._accept(server, selector, connections)
                        else:
                            self._read(key.data)
            finally:
                with self._lock:
                    self._peers.clear()
                for peer in connections:
                    peer.sock.close()

    @staticmethod
    def _open(selector: selectors.BaseSelector, peer: _Peer) -> None:
        peer.sock.setblocking(False)
        peer.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        selector.register(peer.sock, selectors.EVENT_READ, peer)

    def _accept(self, server: socket.socket, selector: selectors.BaseSelector, connections: list[_Peer]) -> None:
        try:
            sock, _ = server.accept()
        except OSError:
            return
        if sum(not peer.trusted for peer in connections) >= MAX_STRANGERS:
            sock.close()
            return
        peer = _Peer(sock, leads=False)
        self._open(selector, peer)
        connections.append(peer)
        with self._lock:
            self._send(_line({"nonce": peer.nonce}), [peer])

    def _prepare(self, selector: selectors.BaseSelector, connections: list[_Peer]) -> float | None:
        """Close what is finished and say how long the next select may wait."""
        now = time.monotonic()
        timeout = None
        with self._lock:
            for peer in list(connections):
                if not peer.trusted and now >= peer.deadline:
                    peer.dead = True
                if peer.dead:
                    self._peers.discard(peer)
                    selector.unregister(peer.sock)
                    peer.sock.close()
                    connections.remove(peer)
                    continue
                if peer.out:
                    self._flush(peer)
                selector.modify(peer.sock, selectors.EVENT_READ | (selectors.EVENT_WRITE if peer.out else 0), peer)
                if not peer.trusted:
                    timeout = min(timeout or HANDSHAKE_SECONDS, peer.deadline - now)
        return timeout

    def _read(self, peer: _Peer) -> None:
        try:
            data = peer.sock.recv(1 << 16)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if not data:
            peer.dead = True
            return
        peer.inbox += data
        *lines, rest = peer.inbox.split(b"\n")
        peer.inbox = rest
        try:
            for line in lines:
                if peer.dead:
                    return
                self._handle(peer, bytes(line))
            if len(rest) > (MAX_LINE if peer.trusted else MAX_GREETING):
                raise ValueError("line too long")
        except Exception as exc:  # whatever a stranger sends, it must not end this thread
            LOGGER.debug("Realtime peer dropped: %r", exc)
            peer.dead = True

    def _handle(self, peer: _Peer, line: bytes) -> None:
        if not peer.trusted and len(line) > MAX_GREETING:
            raise ValueError("greeting too long")
        message = json.loads(line)
        if not isinstance(message, dict):
            raise ValueError("not a message")
        if not peer.trusted:
            self._greet(peer, message)
            return
        with self._lock:
            try:
                self._receive(message)
            except Exception:  # one odd message must not cut the connection between the processes
                LOGGER.exception("Realtime message failed")
            if self.leading:
                self._send(line + b"\n", self._peers - {peer})

    # ------------------------------------------------------------------ mutual proof of the key
    def _proof(self, role: str, *nonces: str) -> str:
        return hmac.new(self._key, ":".join((role, *nonces)).encode(), hashlib.sha256).hexdigest()

    def _greet(self, peer: _Peer, message: Message) -> None:
        """One step of the greeting: leader {nonce}, follower {nonce, proof}, leader {proof}."""
        if not peer.leads:
            theirs = str(message["nonce"])
            _check(message["proof"], self._proof("follower", peer.nonce, theirs))
            self._admit(peer, {"proof": self._proof("leader", theirs, peer.nonce)})
        elif not peer.expected:
            theirs = str(message["nonce"])
            peer.expected = self._proof("leader", peer.nonce, theirs)
            with self._lock:
                self._send(_line({"nonce": peer.nonce, "proof": self._proof("follower", theirs, peer.nonce)}), [peer])
        else:
            _check(message["proof"], peer.expected)
            self._admit(peer)

    def _admit(self, peer: _Peer, *first: Message) -> None:
        with self._lock:
            peer.trusted = True
            self._peers.add(peer)
            self._send(b"".join(_line(m) for m in (*first, *self._state())), [peer])


def _line(message: Message) -> bytes:
    return json.dumps(message, separators=(",", ":")).encode() + b"\n"


def _check(proof: Any, expected: str) -> None:
    if not hmac.compare_digest(str(proof).encode(), expected.encode()):
        raise ValueError("wrong key")


def _drain(sock: socket.socket) -> None:
    try:
        while sock.recv(1024):
            pass
    except OSError:
        pass
