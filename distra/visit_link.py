"""The line to another city.

Every step of a visitor goes to the host of the visited city. On a new connection it needs two to four round trips
until it is there, on an open one half of one. So a few connections stay open and wait for the next request.
"""

from __future__ import annotations

import base64
import functools
import http.client
import io
import math
import socket
import ssl
import threading
import time
import urllib.parse
import urllib.request
from collections import deque
from typing import Any, cast

from .runtime import is_loopback_host

KEEP = 3  # a browser has at most three positions on the way
KEEP_SECONDS = 25.0  # a host ends a connection after 30 seconds without a request
MAX_ANSWER = 64 << 20  # bytes: a host must not be able to fill the memory of its visitors
SLOWEST = 4000  # bytes per second: a long document and the map of a city may take longer than other things, as long as they come
MORE_TIME = 60.0  # seconds, for all of it


@functools.cache
def _tls() -> ssl.SSLContext:
    return ssl.create_default_context()  # reads all certificates of the system: once is enough


def _proxy_for(url: urllib.parse.SplitResult) -> urllib.parse.SplitResult | None:
    """Some offices let nothing out except through a proxy: HTTPS_PROXY and NO_PROXY, or the settings of the system.

    A second city on this computer is not out: the proxy could not reach it.
    """
    proxy = urllib.request.getproxies().get(url.scheme)
    if not proxy or is_loopback_host(url.hostname or "") or urllib.request.proxy_bypass(url.netloc.rpartition("@")[2]):
        return None
    return urllib.parse.urlsplit(proxy if "://" in proxy else f"http://{proxy}")


class _InTime(io.RawIOBase):
    """What a host sends, until its time is up.

    The timeout of a socket begins anew with every byte: with one now and then a host could hold its visitors for ever.
    """

    def __init__(self, sock: socket.socket, source: io.RawIOBase, more: float) -> None:
        self._sock, self._source = sock, source
        self._patience = sock.gettimeout() or 0.0
        self.more = more  # seconds that a long answer may still gain
        self.until = time.monotonic() + self._patience

    def readable(self) -> bool:
        return True

    def fileno(self) -> int:
        return self._source.fileno()

    def readinto(self, buffer: Any) -> int | None:
        left = min(self._patience, self.until - time.monotonic())
        if left <= 0:
            raise TimeoutError("Yanıt zamanında tamamlanmadı.")
        self._sock.settimeout(left)
        count: int | None = self._source.readinto(buffer)
        gained = min((count or 0) / SLOWEST, self.more)
        self.more -= gained
        self.until += gained
        return count

    def close(self) -> None:
        if not self.closed:
            self._sock.settimeout(self._patience)  # for what comes next on this connection
            self._source.close()
        super().close()


class _Answer(http.client.HTTPResponse):
    """An answer that is complete in time, or fails."""

    def __init__(self, sock: socket.socket, debuglevel: int = 0, method: str | None = None, url: str | None = None) -> None:
        super().__init__(sock, debuglevel, method, url)
        self._source = _InTime(sock, self.fp.detach(), MORE_TIME if method == "GET" else 0.0)
        # As much as fits into one record of TLS and more: nobody sees from outside what of a record is left inside.
        self.fp = io.BufferedReader(self._source, 1 << 16)

    def may_be_long(self) -> None:
        self._source.more = MORE_TIME

    def go_on(self) -> None:
        """This one has no end."""
        self._source.until = math.inf


def read_answer(response: http.client.HTTPResponse) -> bytes:
    """The complete body of an answer."""
    data = response.read(MAX_ANSWER)
    if (not response.isclosed() and response.read(1)) or response.length:
        raise http.client.HTTPException("Yanıt çok uzun ya da yarıda kesildi.")
    return data


class HostLink:
    """Connections to one host, for any number of threads. `keep` of them stay open between requests."""

    def __init__(self, base_url: str, *, keep: int = 0) -> None:
        url = urllib.parse.urlsplit(base_url)
        if url.scheme not in ("http", "https") or not url.hostname:
            raise ValueError(f"Geçersiz adres: {base_url}")
        self._secure = url.scheme == "https"
        self._host, self._port = url.hostname, url.port or (443 if self._secure else 80)
        self._prefix = url.path.rstrip("/")
        self._proxy = _proxy_for(url)
        self._to_proxy: dict[str, str] = {}
        if self._proxy is not None:
            if self._proxy.username:
                login = ":".join(urllib.parse.unquote(part or "") for part in (self._proxy.username, self._proxy.password))
                self._to_proxy["Proxy-Authorization"] = f"Basic {base64.b64encode(login.encode()).decode()}"
            if not self._secure:
                self._prefix = f"http://{url.netloc}{self._prefix}"  # it wants to know where to
        self._keep = keep
        self._waiting: deque[tuple[http.client.HTTPConnection, float]] = deque()
        self._lock = threading.Lock()

    def request(self, method: str, path: str, body: bytes | None, headers: dict[str, str], timeout: float, *,
                repeatable: bool, long: bool = False) -> tuple[int, bytes]:
        """Status and body of the answer. `repeatable`: it does no harm if the host gets the request twice.

        `timeout` is for reaching the host, and then again for the complete answer. A long body gets more to get there, and
        what is asked with GET, or `long`, while it comes.
        """
        connection, response = self._ask(method, path, body, headers, timeout, repeatable)
        if long:
            response.may_be_long()
        try:
            data = read_answer(response)
        except BaseException:
            connection.close()
            raise
        self._give_back(connection, reusable=not response.will_close)
        return response.status, data

    def stream(self, path: str, headers: dict[str, str], timeout: float) -> http.client.HTTPResponse:
        """An answer that goes on and on, on a connection of its own. The caller closes it."""
        connection, response = self._ask("GET", path, None, headers, timeout, True)
        if connection.sock is not None:  # from here on the connection lives as long as the response
            connection.sock.close()
            connection.sock = None
        if response.status == 200:  # anything else is an answer like all others
            response.go_on()
        return response

    def close(self) -> None:
        """End the waiting connections, and those in use after their answer."""
        self._keep = 0
        self._hang_up()

    def _ask(self, method: str, path: str, body: bytes | None, headers: dict[str, str], timeout: float,
             repeatable: bool) -> tuple[http.client.HTTPConnection, _Answer]:
        if not self._secure:
            headers = headers | self._to_proxy
        patience = timeout + min(MORE_TIME, len(body or b"") / SLOWEST)
        connection = self._take(patience)
        if connection is not None:
            sent = False
            try:
                connection.request(method, self._prefix + path, body, headers)
                sent = True
                return connection, cast(_Answer, connection.getresponse())
            except (OSError, http.client.HTTPException) as exc:
                connection.close()
                self._hang_up()  # what has ended this one has ended the others too
                # The host may have carried out what it received completely, and there is no time for a second wait.
                if isinstance(exc, TimeoutError) or (sent and not repeatable):
                    raise
        connection = self._connect(timeout)
        try:
            connection.connect()
            connection.sock.settimeout(patience)
            connection.request(method, self._prefix + path, body, headers)
            return connection, cast(_Answer, connection.getresponse())
        except BaseException:
            connection.close()
            raise

    def _connect(self, timeout: float) -> http.client.HTTPConnection:
        host, port = self._host, self._port
        if self._proxy is not None:
            host, port = self._proxy.hostname or "", self._proxy.port or 80
        connection = (http.client.HTTPSConnection(host, port, timeout=timeout, context=_tls()) if self._secure
                      else http.client.HTTPConnection(host, port, timeout=timeout))
        connection.response_class = _Answer
        if self._secure and self._proxy is not None:
            connection.set_tunnel(self._host, self._port, self._to_proxy)
        return connection

    def _take(self, timeout: float) -> http.client.HTTPConnection | None:
        """The connection that has waited longest: so all of them stay in use. None if there is none."""
        while True:
            with self._lock:
                if not self._waiting:
                    return None
                connection, since = self._waiting.popleft()
            if time.monotonic() - since < KEEP_SECONDS and _is_open(connection):
                connection.sock.settimeout(timeout)
                return connection
            connection.close()

    def _give_back(self, connection: http.client.HTTPConnection, *, reusable: bool) -> None:
        with self._lock:
            if reusable and len(self._waiting) < self._keep:
                self._waiting.append((connection, time.monotonic()))
                return
        connection.close()

    def _hang_up(self) -> None:
        with self._lock:
            waiting, self._waiting = self._waiting, deque()
        for connection, _ in waiting:
            connection.close()


def _is_open(connection: http.client.HTTPConnection) -> bool:
    """Nobody has asked for anything, so there is something to read only if the host has ended the connection."""
    connection.sock.settimeout(0)
    try:
        connection.sock.recv(1)
    except (BlockingIOError, ssl.SSLWantReadError):
        return True
    except OSError:
        pass
    return False
