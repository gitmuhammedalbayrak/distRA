"""The line to another city: which requests share a connection, what happens when it breaks, and cities that answer oddly."""

from __future__ import annotations

import base64
import contextlib
import http.client
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import travel, visit_link
from distra.kernel import DistraKernel
from distra.network import DistraNetClient, NetworkError
from distra.travel import (
    add_route,
    embark_travel,
    get_travel_state,
    list_routes_with_status,
    probe_route,
    return_from_travel,
)
from distra.visit_link import KEEP, HostLink


class Host(ThreadingHTTPServer):
    """A city that remembers on which connection it was asked what."""

    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), Answers)
        self.asked: list[tuple[int, str]] = []
        self.headers: list[dict[str, str]] = []
        self.connections: list[Any] = []
        self.go_on = threading.Event()  # what "/slow" waits for
        self.raw: dict[str, bytes] = {}  # path -> what comes after the first line of the answer
        self.parts: dict[str, list[bytes]] = {}  # path -> what comes after it bit by bit, one every 0.05 seconds
        threading.Thread(target=self.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()

    def handle_error(self, request: Any, client_address: Any) -> None:
        pass

    def hang_up(self) -> None:
        """As after a restart: all connections are gone, the address is the same."""
        for connection in self.connections:
            with contextlib.suppress(OSError):
                connection.shutdown(2)

    def of(self, path: str) -> int:
        return len([asked for _, asked in self.asked if asked == path])


class Answers(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: Host

    def setup(self) -> None:
        super().setup()
        self.server.connections.append(self.request)
        self.number = len(self.server.connections)

    def do_GET(self) -> None:  # noqa: N802
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.server.asked.append((self.number, self.path))
        self.server.headers.append(dict(self.headers))
        if self.path == "/slow":
            self.server.go_on.wait(10)
        if self.path == "/broken" and self.server.of("/broken") == 1:
            self.close_connection = True  # everything has arrived, and then the host is gone
            return
        if self.path in self.server.raw:
            self.close_connection = True
            self.wfile.write(b"HTTP/1.1 200 OK\r\n" + self.server.raw[self.path])
            return
        if self.path in self.server.parts:
            self.close_connection = True
            with contextlib.suppress(ConnectionError):  # nobody listens to the end
                for part in (b"HTTP/1.1 200 OK\r\n", *self.server.parts[self.path]):
                    self.wfile.write(part)
                    time.sleep(0.05)
            return
        body = b"<p>Hi" if self.path.startswith("/page") else json.dumps({"connection": self.number}).encode()
        self.send_response({"/page-of-a-proxy": 503, "/page-that-has-moved": 308}.get(self.path, 200))
        self.send_header("Content-Length", str(len(body)))
        if self.path == "/last":
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    do_POST = do_GET  # noqa: N815

    def log_message(self, *args: Any) -> None:
        pass


class LinkCase(unittest.TestCase):
    def setUp(self) -> None:
        self.host = Host()
        self.addCleanup(self.host.server_close)
        self.addCleanup(self.host.shutdown)
        self.addCleanup(self.host.hang_up)
        self.addCleanup(self.host.go_on.set)
        self.address = f"http://127.0.0.1:{self.host.server_port}"
        self.link = HostLink(self.address, keep=KEEP)
        self.addCleanup(self.link.close)

    def ask(self, path: str = "/", *, timeout: float = 5.0, repeatable: bool = True, body: bytes | None = b"{}") -> int:
        """Returns the number of the connection on which the host was asked."""
        status, answer = self.link.request("POST" if body else "GET", path, body, {}, timeout, repeatable=repeatable)
        self.assertEqual(status, 200)
        return json.loads(answer)["connection"]


class Sharing(LinkCase):
    def test_one_after_the_other(self) -> None:
        self.assertEqual({self.ask() for _ in range(20)}, {1})
        self.assertEqual({self.ask(body=None) for _ in range(3)}, {1})

    def test_at_the_same_time(self) -> None:
        with ThreadPoolExecutor(5) as people:
            waiting = [people.submit(self.ask, "/slow") for _ in range(5)]
            while len(self.host.asked) < 5:
                time.sleep(0.005)
            self.host.go_on.set()
            self.assertEqual({one.result() for one in waiting}, {1, 2, 3, 4, 5})
        again = {self.ask() for _ in range(20)}
        self.assertEqual(len(again), KEEP)  # all of the kept ones are used, so none of them gets too old
        self.assertEqual(len(self.host.connections), 5)

    def test_without_keeping(self) -> None:
        link = HostLink(self.address)
        for _ in range(3):
            link.request("GET", "/", None, {}, 5, repeatable=True)
        self.assertEqual(len(self.host.connections), 3)

    def test_not_kept_for_too_long(self) -> None:
        self.ask()
        with mock.patch.object(visit_link, "KEEP_SECONDS", 0.0):
            self.assertEqual(self.ask(), 2)
        self.assertEqual((self.ask("/last"), self.ask()), (2, 3))  # the host did not want to go on with that one

    def test_addresses(self) -> None:
        with_path = HostLink(f"{self.address}/city/", keep=1)
        self.addCleanup(with_path.close)
        with_path.request("GET", "/a", None, {}, 5, repeatable=True)
        self.assertEqual(self.host.asked[-1][1], "/city/a")
        for wrong in ("", "x", "ftp://a", "file:///etc/passwd", "http://", "http://a:b"):
            with self.subTest(wrong), self.assertRaises(ValueError):
                HostLink(wrong)


def through(proxy: str, *direct: str) -> Any:
    """As in an office where only a proxy may go out to the internet."""
    settings = {"http_proxy": proxy, "https_proxy": proxy, "no_proxy": ",".join(direct)}
    return mock.patch.dict(os.environ, {**settings, **{key.upper(): value for key, value in settings.items()}})


class Proxies(LinkCase):
    def test_everything_goes_through_the_proxy(self) -> None:
        proxy = self.address.replace("//", "//ay%C5%9Fe:gizli@")
        with through(proxy, "yakin.example"):
            far, near = HostLink("http://taskent.example/kapi", keep=1), HostLink("http://yakin.example")
            here = [HostLink(address) for address in ("http://127.0.0.1:7475", "https://localhost:7475", "http://[::1]:7475/kapi")]
        self.addCleanup(far.close)
        for _ in range(2):
            self.assertEqual(far.request("GET", "/api/v1/identity", None, {"X-A": "1"}, 5, repeatable=True)[0], 200)
        self.assertEqual(self.host.asked, [(1, "http://taskent.example/kapi/api/v1/identity")] * 2)
        login = base64.b64encode("ayşe:gizli".encode()).decode()
        sent = self.host.headers[-1]
        self.assertEqual((sent["Host"], sent["X-A"], sent["Proxy-Authorization"]), ("taskent.example", "1", f"Basic {login}"))
        self.assertEqual([link._proxy for link in (near, *here)], [None] * 4)  # noqa: SLF001


class Breaking(LinkCase):
    def test_a_host_that_was_started_again(self) -> None:
        """Nobody notices. A line that is known to be dead has not carried anything, so nothing can happen twice."""
        for number, repeatable in ((1, True), (2, False), (3, True)):
            self.assertEqual(self.ask(repeatable=repeatable), number)
            self.host.hang_up()
            time.sleep(0.05)
        self.assertEqual(len(self.host.asked), 3)

    def test_a_host_that_goes_away_before_it_has_answered(self) -> None:
        self.ask()
        self.assertEqual(self.ask("/broken"), 2)
        self.assertEqual(self.host.of("/broken"), 2)
        self.host.asked.clear()
        with self.assertRaises(OSError):  # it may have carried it out: a line of the chat must not appear twice
            self.ask("/broken", repeatable=False)
        self.assertEqual(self.host.of("/broken"), 1)

    def test_a_host_that_does_not_answer(self) -> None:
        with ThreadPoolExecutor(3) as people:
            list(people.map(lambda _: self.ask("/"), range(3)))
            begin = time.monotonic()
            for one in [people.submit(self.ask, "/slow", timeout=0.3) for _ in range(3)]:
                with self.assertRaises(TimeoutError):
                    one.result()
            self.assertLess(time.monotonic() - begin, 1.5)
        old = len(self.host.connections)
        self.assertGreater(self.ask(), old)  # not on one of those on which nothing came back

    def test_answers_without_end(self) -> None:
        def answer(size: int) -> dict[str, bytes]:
            text = b"x" * size
            return {"/length": b"Content-Length: %d\r\n\r\n%s" % (size, text), "/close": b"Connection: close\r\n\r\n" + text,
                    "/chunks": b"Transfer-Encoding: chunked\r\n\r\n%x\r\n%s\r\n0\r\n\r\n" % (size, text)}

        with mock.patch.object(visit_link, "MAX_ANSWER", 1000):
            for path in answer(0):
                for size in (0, 1, 1000):
                    self.host.raw = answer(size)
                    self.assertEqual(self.link.request("GET", path, None, {}, 5, repeatable=True), (200, b"x" * size), path)
                self.host.raw = answer(1001)
                with self.subTest(path), self.assertRaises(http.client.HTTPException):
                    self.link.request("GET", path, None, {}, 5, repeatable=True)
            self.host.raw = {"/half": b"Content-Length: 900\r\n\r\n{}"}
            with self.assertRaises(http.client.HTTPException):
                self.link.request("GET", "/half", None, {}, 5, repeatable=True)

    def test_answers_drop_by_drop(self) -> None:
        """Every byte comes in time, but the answer does not."""
        body = [b"Content-Length: 400\r\n\r\n", *[b" "] * 400]
        self.host.parts = {"/body": body, "/headers": [b"X-%d: 1\r\n" % number for number in range(400)],
                           "/chunks": [b"Transfer-Encoding: chunked\r\n\r\n", *[b"1\r\n \r\n"] * 400]}
        for path in self.host.parts:
            for method in ("POST", "GET"):
                begin = time.monotonic()
                with self.subTest(path, method=method), self.assertRaises(TimeoutError):
                    self.link.request(method, path, None, {}, 0.2, repeatable=True)
                self.assertLess(time.monotonic() - begin, 3)
        self.assertGreater(self.ask(), 6)  # on a new line

    def test_a_long_answer_on_a_slow_line(self) -> None:
        self.host.parts = {"/map": [b"Content-Length: 1600\r\n\r\n", *[b"x" * 100] * 16]}  # takes 0.8 seconds
        with mock.patch.object(visit_link, "SLOWEST", 500):
            self.assertEqual(self.link.request("GET", "/map", None, {}, 0.5, repeatable=True), (200, b"x" * 1600))
            self.assertEqual(self.link.request("POST", "/map", b"{}", {}, 0.5, repeatable=True, long=True), (200, b"x" * 1600))
            with self.assertRaises(TimeoutError):  # nobody waits so long for the answer to a step
                self.link.request("POST", "/map", b"{}", {}, 0.5, repeatable=True)
            with mock.patch.object(visit_link, "MORE_TIME", 0.1), self.assertRaises(TimeoutError):
                self.link.request("GET", "/map", None, {}, 0.5, repeatable=True)
        self.host.parts = {"/stream": [b"\r\n", *[b"data: x\n\n"] * 16]}
        with self.link.stream("/stream", {}, 0.5) as stream:  # this one has no end, and nobody expects one
            self.assertEqual(stream.read(), b"data: x\n\n" * 16)

    def test_a_long_document_on_a_slow_line(self) -> None:
        with mock.patch.object(visit_link, "SLOWEST", 500):
            for _ in "new line", "the same line again":
                self.host.go_on.clear()
                threading.Timer(0.8, self.host.go_on.set).start()
                self.assertEqual(self.ask("/slow", timeout=0.3, body=b"x" * 1000), 1)
            self.host.go_on.clear()
            with mock.patch.object(visit_link, "MORE_TIME", 0.1), self.assertRaises(TimeoutError):
                self.ask("/slow", timeout=0.3, body=b"x" * 1000)

    def test_nobody_there(self) -> None:
        self.host.shutdown()
        self.host.server_close()
        begin = time.monotonic()
        with self.assertRaises(OSError):
            self.ask()
        once = 3 if sys.platform == "win32" else 1  # Windows takes two seconds to say that nobody listens at a port
        self.assertLess(time.monotonic() - begin, once)

    def test_the_end_of_a_visit(self) -> None:
        self.ask()
        with ThreadPoolExecutor(1) as people:
            last = people.submit(self.ask, "/slow")
            while not self.host.of("/slow"):
                time.sleep(0.005)
            stream = self.link.stream("/stream", {}, 5)
            self.link.close()
            self.host.go_on.set()
            self.assertEqual(last.result(), 1)  # what is on the way arrives
        self.assertEqual(json.loads(stream.read()), {"connection": 2})  # a stream belongs to the one who opened it
        stream.close()
        self.assertFalse(self.link._waiting)  # noqa: SLF001


class Client(LinkCase):
    def test_something_else_lives_at_the_address(self) -> None:
        city = DistraNetClient(self.address)
        with self.assertRaisesRegex(NetworkError, "distRA şehri değil"):
            city._get("/page")  # noqa: SLF001
        with self.assertRaisesRegex(NetworkError, "503") as refused:
            city._get("/page-of-a-proxy")  # noqa: SLF001
        self.assertEqual((refused.exception.status_code, refused.exception.answer), (503, None))
        with self.assertRaisesRegex(NetworkError, "308.*https://"):
            city._post("/page-that-has-moved", {})  # noqa: SLF001
        self.assertTrue(probe_route(self.address)["online"])
        self.assertFalse(probe_route("http://")["online"])

    def test_what_may_be_long_on_a_slow_line(self) -> None:
        """The city, a document, and what comes with an arrival: a list of all public places."""
        paths = ("/api/v1/world-map", "/api/v1/desk/terminal", "/api/v1/travel/arrive")
        body = json.dumps({"world_map": [], "bina": {"id": "b1"}, "oda": {"id": "o1"}, "long": "x" * 1600}).encode()
        parts = [body[at:at + 100] for at in range(0, len(body), 100)]  # more than 0.8 seconds
        self.host.parts = {path: [b"Content-Length: %d\r\n\r\n" % len(body), *parts] for path in paths}
        city = DistraNetClient(self.address, timeout=0.5)
        with mock.patch.object(visit_link, "SLOWEST", 500):
            for answer in (city.world_map(), city.desk_terminal("m1", "read uzun.txt"), city.travel_arrive(actor="ayşe")):
                self.assertEqual(len(answer["long"]), 1600)
        self.assertEqual([path for _, path in self.host.asked], list(paths))


def answer(data: Any) -> bytes:
    body = data if isinstance(data, bytes) else json.dumps(data).encode()
    return b"Content-Length: %d\r\n\r\n%s" % (len(body), body)


class OddCities(LinkCase):
    """Whatever a city answers, the traveller comes home and the page of the traveller stays readable."""

    ADMISSION = {"token": "abc.def", "actor": "ayşe", "expires_in": 3600}
    ARRIVAL = {"identity": {}, "bina": {"id": "b1", "name": "kafe"}, "oda": {"id": "o1", "name": "giris"}, "session": None}
    DEEP = b'{"a": ' + b"[" * 100_000 + b"]" * 100_000 + b"}"

    def setUp(self) -> None:
        super().setUp()
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.home = DistraKernel(Path(tmp.name))
        self.addCleanup(self.home.close)
        self.addCleanup(travel.hang_up, self.home)
        self.route = add_route(self.home, name="Taşkent", endpoint=self.address)["id"]
        self.city()

    def city(self, **answers: Any) -> None:
        """Gives these answers; an ordinary one to everything else."""
        usual = {"visitor": self.ADMISSION, "arrive": self.ARRIVAL, "depart": {"ok": True}, "world_map": {"world_map": []},
                 "identity": {"countries": [], "lands": [{"name": "taşkent"}]}, "places": {"places": [{"name": "kafe"}]}}
        paths = {"visitor": "/api/v1/auth/visitor", "arrive": "/api/v1/travel/arrive", "depart": "/api/v1/travel/depart",
                 "world_map": "/api/v1/world-map", "identity": "/api/v1/identity", "places": "/api/v1/public/places"}
        self.host.raw = {paths[name]: answer(data) for name, data in (usual | answers).items()}

    def embark(self) -> dict[str, Any]:
        return embark_travel(self.home, self.route, actor="ayşe")

    def assert_home_again(self) -> None:
        self.assertEqual(return_from_travel(self.home, timeout=0.5)["travel_status"], "home")
        self.assertFalse(get_travel_state(DistraKernel(self.home.root_dir))["active"])  # also after a restart

    def test_nobody_is_kept_by_the_answer_to_a_goodbye(self) -> None:
        for goodbye in (self.DEEP, b"[]", b"", {"error": 1}):
            self.city(depart=goodbye)
            self.assertTrue(self.embark()["ok"])
            self.assert_home_again()
        self.assertTrue(self.embark()["ok"])
        del self.host.raw["/api/v1/travel/depart"]
        self.host.parts = {"/api/v1/travel/depart": [b"Content-Length: 400\r\n\r\n", *[b" "] * 400]}
        begin = time.monotonic()
        self.assert_home_again()
        self.assertLess(time.monotonic() - begin, 3)

    def test_a_goodbye_that_fails(self) -> None:
        """Even if the file with the state has been written by somebody else."""
        self.embark()
        state = get_travel_state(self.home)
        travel.write_json(self.home.root_dir / "travel_state.json", {**state, "remote_oda": "giris"})
        with self.assertLogs("distra.travel", "ERROR"):
            self.assert_home_again()
            for thread in threading.enumerate():
                if thread.name == "distra-goodbye":
                    thread.join(10)
        (self.home.root_dir / "travel_state.json").write_text('{"active": true, "endpoint": "http://a", "x": NaN}')
        self.assertFalse(get_travel_state(self.home)["active"])

    def test_no_journey_to_something_else(self) -> None:
        for wrong in ({"arrive": {**self.ARRIVAL, "oda": "giris"}}, {"arrive": {**self.ARRIVAL, "bina": [1]}},
                      {"arrive": {**self.ARRIVAL, "oda": {"id": 5}}}, {"arrive": {}}, {"arrive": self.DEEP},
                      {"arrive": b'{"bina": {"id": "b", "x": NaN}, "oda": {"id": "o"}}'}, {"visitor": {}},
                      {"visitor": {"token": 5}}, {"visitor": {"token": "a\nb"}}, {"visitor": {"token": "a", "actor": ["x"]}}):
            with self.subTest(str(wrong)[:99]):
                self.city(**wrong)
                answer = self.embark()
                self.assertEqual((answer["ok"], answer["travel_status"]), (False, "offline"))
                self.assertIn("distRA şehri değil", answer["error"])
                self.assertFalse(get_travel_state(self.home)["active"])

    def test_tokens_that_do_not_tell_their_end(self) -> None:
        for seconds in (None, "soon", [], 0):
            self.city(visitor={**self.ADMISSION, "expires_in": seconds})
            self.assertTrue(self.embark()["ok"])
            self.assertIsNone(get_travel_state(self.home)["token_expires"])

    def test_a_map_that_is_none(self) -> None:
        self.embark()
        for wrong in ({}, {"world_map": None}, {"world_map": {}}, {"world_map": [None]}, self.DEEP, b'{"world_map": [], "x": -Infinity}'):
            self.city(world_map=wrong)
            with self.subTest(str(wrong)[:99]), self.assertRaisesRegex(NetworkError, "distRA şehri değil"):
                travel.remote_world_map(self.home)
        self.city()
        self.assertEqual(travel.remote_world_map(self.home), {"world_map": []})
        self.city(world_map=self.DEEP)
        self.assertEqual(travel.remote_world_map(self.home), {"world_map": []})  # as it was the last time

    def board(self) -> dict[str, dict[str, Any]]:
        return {route["name"]: route["probe"] for route in list_routes_with_status(self.home)}

    def test_one_city_costs_only_its_own_line_on_the_board(self) -> None:
        other = Host()
        for end in (other.server_close, other.shutdown, other.hang_up):
            self.addCleanup(end)
        add_route(self.home, name="Odd", endpoint=f"http://127.0.0.1:{other.server_port}")
        for identity in (self.DEEP, b'{"lands": [], "x": NaN}', b"[]", b"<p>"):
            other.raw = {"/api/v1/identity": answer(identity)}
            board = self.board()
            self.assertEqual([board[name]["online"] for name in ("Taşkent", "Odd")], [True, False])
            self.assertEqual(board["Taşkent"]["places"], [{"name": "kafe"}])
        for places, shown in (({"places": None}, []), ({}, []), ({"places": [None, 5, {"name": "han"}]}, [{"name": "han"}])):
            other.raw = {"/api/v1/identity": answer({}), "/api/v1/public/places": answer(places)}
            self.assertEqual((self.board()["Odd"]["online"], self.board()["Odd"]["places"]), (True, shown))
        other.raw, other.parts = {}, {"/api/v1/identity": [b"Content-Length: 400\r\n\r\n", *[b" "] * 400]}
        with mock.patch.object(travel, "BOARD_SECONDS", 1.0):
            begin = time.monotonic()
            board = self.board()
            self.assertLess(time.monotonic() - begin, 2)
        self.assertEqual([board[name]["online"] for name in ("Taşkent", "Odd")], [True, False])


@unittest.skipUnless(shutil.which("openssl"), "makes a certificate with openssl")
class Encrypted(LinkCase):
    def setUp(self) -> None:
        super().setUp()
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        key, cert = Path(tmp.name) / "key.pem", Path(tmp.name) / "cert.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
                        "-addext", "subjectAltName=DNS:localhost", "-keyout", str(key), "-out", str(cert)],
                       check=True, capture_output=True, timeout=60)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        self.host.socket = context.wrap_socket(self.host.socket, server_side=True)
        self.address = f"https://localhost:{self.host.server_port}"
        self.link = HostLink(self.address, keep=KEEP)
        self.addCleanup(self.link.close)
        self.trusted = ssl.create_default_context(cafile=str(cert))

    def test_kept_and_dialled_again(self) -> None:
        with self.assertRaises(ssl.SSLError):  # nobody has vouched for this certificate
            self.ask()
        with mock.patch.object(visit_link, "_tls", lambda: self.trusted):
            first = self.ask()
            self.assertEqual({self.ask() for _ in range(10)}, {first})
            self.host.hang_up()
            time.sleep(0.05)
            self.assertGreater(self.ask(repeatable=False), first)
            with self.link.stream("/stream", {}, 5) as stream:
                self.link.close()
                self.assertGreater(json.loads(stream.read())["connection"], first)
            self.host.parts = {"/drops": [b"Content-Length: 400\r\n\r\n", *[b" "] * 400]}
            with self.assertRaises(TimeoutError):
                self.link.request("GET", "/drops", None, {}, 0.4, repeatable=True)

    def test_nothing_of_a_record_stays_behind(self) -> None:
        """The relay of a stream waits for the socket, which does not know what the encryption still holds back."""
        self.host.raw = {"/stream": b"\r\n" + b"x" * 12_000}
        with mock.patch.object(visit_link, "_tls", lambda: self.trusted), self.link.stream("/stream", {}, 5) as stream:
            self.assertEqual(len(stream.fp.read1(1 << 16)), 12_000)

    def test_a_tunnel_through_a_proxy(self) -> None:
        asked: list[bytes] = []

        def carry(source: socket.socket, sink: socket.socket) -> None:
            with contextlib.suppress(OSError):
                while data := source.recv(1 << 16):
                    sink.sendall(data)
                sink.shutdown(socket.SHUT_WR)

        def serve() -> None:
            with contextlib.suppress(OSError):
                near, _ = proxy.accept()
                asked.append(near.recv(1 << 16))
                far = socket.create_connection(("127.0.0.1", self.host.server_port))
                near.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
                threading.Thread(target=carry, args=(near, far), daemon=True).start()
                carry(far, near)
                near.close()
                far.close()

        with socket.create_server(("127.0.0.1", 0)) as proxy:
            threading.Thread(target=serve, daemon=True).start()
            with (through(f"127.0.0.1:{proxy.getsockname()[1]}"), mock.patch.object(visit_link, "is_loopback_host", return_value=False),
                  mock.patch.object(visit_link, "_tls", lambda: self.trusted)):
                self.link = HostLink(self.address, keep=KEEP)  # the name of the host is still checked at the other end
                self.addCleanup(self.link.close)
                self.assertEqual({self.ask() for _ in range(3)}, {1})
        self.assertTrue(asked[0].startswith(f"CONNECT localhost:{self.host.server_port} HTTP/1.".encode()), asked[0])


if __name__ == "__main__":
    unittest.main()
