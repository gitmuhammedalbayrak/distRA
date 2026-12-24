"""The HTTP side of both servers: connections that stay open, requests that make no sense, files, a quick end."""

from __future__ import annotations

import contextlib
import http.client
import json
import os
import socket
import statistics
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import gui_common
from distra.gui import DistraGUIServer
from distra.gui_common import MIME_TYPES, WEB_DIR
from distra.kernel import DistraKernel
from distra.network import DistraNetServer
from distra.runtime import DistraRequestHandler, DistraServer


class Line:
    """One connection to a server, on which the test decides about every byte."""

    def __init__(self, server: DistraServer) -> None:
        self.socket = socket.create_connection(("127.0.0.1", server.port), timeout=10)
        self._file = self.socket.makefile("rb")

    def send(self, *parts: bytes) -> None:
        self.socket.sendall(b"".join(parts))

    def answer(self) -> tuple[int, http.client.HTTPMessage, bytes]:
        """Status, headers and body of the next answer. The body ends where the headers say so."""
        status = int(self._file.readline().split()[1])
        headers = http.client.parse_headers(self._file)
        return status, headers, self._file.read(int(headers.get("Content-Length", 0)))

    def ask(self, *parts: bytes) -> tuple[int, http.client.HTTPMessage, bytes]:
        self.send(*parts)
        return self.answer()

    def rest(self) -> bytes:
        """What comes until the server ends the connection."""
        with contextlib.suppress(ConnectionError):
            return self._file.read()
        return b""

    def close(self) -> None:
        self._file.close()
        self.socket.close()


def get(path: str, *headers: str) -> bytes:
    return "\r\n".join([f"GET {path} HTTP/1.1", "Host: 127.0.0.1", *headers, "", ""]).encode()


def post(path: str, body: bytes = b"", *headers: str) -> bytes:
    return "\r\n".join([f"POST {path} HTTP/1.1", "Host: 127.0.0.1", f"Content-Length: {len(body)}", *headers, "", ""]).encode() + body


class ServerCase(unittest.TestCase):
    """A city with its two servers."""

    @classmethod
    def setUpClass(cls) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.addClassCleanup(tmp.cleanup)
        cls.kernel = DistraKernel(Path(tmp.name), strict_acl=True)
        cls.addClassCleanup(cls.kernel.close)
        cls.kernel.bootstrap_world(egemen="bob")
        cls.gui, cls.net = DistraGUIServer(cls.kernel, port=0), DistraNetServer(cls.kernel, port=0)
        for server in (cls.gui, cls.net):
            server.start_background()
            cls.addClassCleanup(server.stop)

    def line(self, server: DistraServer) -> Line:
        line = Line(server)
        self.addCleanup(line.close)
        return line

    def both(self):  # noqa: ANN201
        for server, api in ((self.gui, "/api/gui"), (self.net, "/api/v1")):
            with self.subTest(server=type(server).__name__):
                yield server, api


class Connections(ServerCase):
    def test_many_requests_on_one_connection(self) -> None:
        for server, api in self.both():
            line = self.line(server)
            for request, expected in (
                (get("/healthz"), 200), (get(f"{api}/none"), 404), (post(f"{api}/none", b'{"a": 1}'), 404),
                (post(f"{api}/pose", b"{broken"), 400), (post(f"{api}/presence", b"[1]"), 400),
                (get("/readyz"), 200), (post(f"{api}/pose", b'{"room_id": "x", "x": NaN}'), 400),
                (post(f"{api}/pose", b'{"x": ' + b"[" * 100 + b"]" * 100 + b"}"), 400),
            ):
                status, headers, body = line.ask(request)
                self.assertEqual(status, expected, (request, body))
                self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
                self.assertNotIn("Connection", headers)
                json.loads(body)
            self.assertEqual(line.ask(get("/healthz", "Connection: close"))[1]["Connection"], "close")
            self.assertEqual(line.rest(), b"")

    def test_the_body_of_a_refused_request_is_not_the_next_request(self) -> None:
        for server, _ in self.both():
            line = self.line(server)
            body = b"GET /smuggled HTTP/1.1\r\nHost: x\r\n\r\n" * 3000  # more than fits into the buffers
            self.assertEqual(line.ask(post("/nowhere", body))[0], 400)
            self.assertEqual(line.ask(get("/healthz"))[0], 200)
            line.socket.settimeout(0.2)
            with self.assertRaises(TimeoutError):
                line.socket.recv(1)

    def test_an_address_that_cannot_be_read(self) -> None:
        for server, api in self.both():
            with self.assertNoLogs("distra.http", "ERROR"):
                for address in ("http://[", f"http://[{api}/state", "http://a]b/"):
                    for request in (get(address), post(address, b"{}")):
                        line = self.line(server)
                        self.assertEqual(line.ask(request)[0], 400, request)
                        self.assertEqual(line.rest(), b"")
                line = self.line(server)
                line.send(b"GET /healthz\r\n\r\n")  # without a version there is no line with the status in the answer
                self.assertIn(b"error", line.rest())
            self.assertEqual(self.line(server).ask(get(f"http://127.0.0.1:{server.port}/healthz"))[0], 200)

    def test_requests_sent_ahead_are_answered_one_after_the_other(self) -> None:
        for server, api in self.both():
            line = self.line(server)
            line.send(get("/healthz"), post(f"{api}/none", b"{}"), get("/readyz"), get("/healthz", "Connection: close"))
            self.assertEqual([line.answer()[0] for _ in range(4)], [200, 404, 200, 200])
            self.assertEqual(line.rest(), b"")

    def test_a_request_whose_end_nobody_can_know(self) -> None:
        for server, api in self.both():
            for headers in ("Transfer-Encoding: chunked", "Content-Length: -5", "Content-Length: 1e3", "Content-Length: ",
                            "Content-Length: 5\r\nContent-Length: 6", "Content-Length: 99999999999999999999"):
                line = self.line(server)
                status, answer, body = line.ask(f"POST {api}/pose HTTP/1.1\r\nHost: x\r\n{headers}\r\n\r\n".encode())
                self.assertEqual((status, answer["Connection"]), (411, "close"), headers)
                self.assertTrue(json.loads(body)["error"])
                self.assertEqual(line.rest(), b"")

    def test_a_line_that_is_no_header(self) -> None:
        """The length after it gets lost, and what is meant as the body would be the next request."""
        body = b"GET /secret HTTP/1.1\r\nHost: x\r\n\r\n"
        for server, api in self.both():
            for line in ("X Y: 1", "No header", " 1", ": 1", "Content-Length : 5", "ğ: 1", "Host: x\r\nFrom somebody"):
                there = self.line(server)
                there.send(f"POST {api}/pose HTTP/1.1\r\n{line}\r\nContent-Length: {len(body)}\r\n\r\n".encode(), body)
                status, headers, _ = there.answer()
                self.assertEqual((status, headers["Connection"]), (400, "close"), line)
                self.assertEqual(there.rest(), b"", line)
            unusual = ("X: ğ", "X:", "X: 1\r\n 2", "Content-Type: multipart/form-data", "Content-Type: multipart/x; boundary=x")
            there = self.line(server)
            self.assertEqual([there.ask(post("/nowhere", body, *["X-A: 1", line, "X-B: 2"]))[0] for line in unusual], [400] * 5)
            self.assertEqual(there.ask(get("/healthz"))[0], 200)

    def test_too_much(self) -> None:
        for server, api in self.both():
            line = self.line(server)
            length = server.httpd.RequestHandlerClass.max_body + 1
            line.send(f"POST {api}/pose HTTP/1.1\r\nHost: x\r\nContent-Length: {length}\r\n\r\n".encode())
            # The answer is there before the end of the request, and a client that goes on sending gets to read it.
            for _ in range(length >> 20):
                line.send(bytes(1 << 20))
            status, headers, body = line.answer()
            self.assertEqual((status, headers["Connection"]), (413, "close"))
            self.assertIn("MB", json.loads(body)["error"])

    def test_a_client_that_asks_first(self) -> None:
        for server, _ in self.both():
            line = self.line(server)
            line.send(b"POST /nowhere HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n")
            self.assertEqual(line.answer()[0], 100)
            self.assertEqual(line.ask(b"{}")[0], 404)

    def test_old_clients(self) -> None:
        for server, _ in self.both():
            line = self.line(server)
            status, headers, body = line.ask(b"GET /healthz HTTP/1.0\r\n\r\n")
            self.assertEqual((status, headers["Connection"], json.loads(body)["status"]), (200, "close", "ok"))
            self.assertEqual(line.rest(), b"")

    def test_no_request_waits_in_a_buffer(self) -> None:
        """A small answer in two parts would lie there for 40 ms, until the client has confirmed the first one."""
        for server, api in self.both():
            line, times = self.line(server), []
            for _ in range(40):
                begin = time.perf_counter()
                line.send(post(f"{api}/none", b'{"a": 1}'))
                line.answer()
                times.append(time.perf_counter() - begin)
            self.assertLess(statistics.median(times), 0.025)

    def test_clients_that_leave_or_fall_asleep(self) -> None:
        for server, api in self.both():
            until_empty = lambda server=server: not server.httpd._open  # noqa: E731, SLF001
            with (mock.patch.object(server.httpd.RequestHandlerClass, "timeout", 0.3),
                  self.assertNoLogs("distra.http", "ERROR")):
                silent, halfway, gone, reset = (self.line(server) for _ in range(4))
                self.assertEqual(silent.ask(get("/healthz"))[0], 200)
                halfway.send(post(f"{api}/pose", bytes(1000))[:-10])
                gone.send(post(f"{api}/pose", bytes(1000))[:-10])
                gone.close()
                reset.send(get("/healthz") * 50)
                reset.socket.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\1\0\0\0\0\0\0\0")
                reset.close()
                begin = time.monotonic()
                self.assertEqual((silent.rest(), halfway.rest()), (b"", b""))
                self.assertLess(time.monotonic() - begin, 5)
                while not until_empty() and time.monotonic() - begin < 5:
                    time.sleep(0.01)
                self.assertTrue(until_empty())

    def test_the_end_of_a_server_with_many_connections(self) -> None:
        for number, make in enumerate((DistraGUIServer, DistraNetServer)):
            with (self.subTest(server=make.__name__), tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp,
                  contextlib.closing(DistraKernel(Path(tmp))) as kernel):
                room = kernel.bootstrap_world(egemen="bob")["oda"].id
                before = threading.active_count()
                server = make(kernel, port=0)
                server.start_background()
                idle, streams, asked = ([self.line(server) for _ in range(n)] for n in (12, 6, 3))
                for line in idle:
                    self.assertEqual(line.ask(get("/healthz"))[0], 200)
                for line in streams:
                    self.assertEqual(line.ask(get(f"{('/api/gui', '/api/v1')[number]}/realtime/events?room_id={room}"))[1]
                                     ["Connection"], "close")
                self.assertLess(kernel.open_connection_count, 5)  # who only waits does not keep the database open
                begin = time.monotonic()
                server.stop()
                self.assertLess(time.monotonic() - begin, 2 if os.name == "posix" else 4)
                for line in (*idle, *streams, *asked):
                    line.rest()
                    line.close()
                with self.assertRaises(OSError):
                    socket.create_connection(("127.0.0.1", server.port), timeout=1).close()
                end = time.monotonic() + 3
                while threading.active_count() > before and time.monotonic() < end:
                    time.sleep(0.01)
                self.assertLessEqual(threading.active_count(), before)
                self.assertLessEqual(kernel.open_connection_count, 1)


class OtherPages(ServerCase):
    def test_no_other_page_of_the_browser_gets_in(self) -> None:
        """Any page can send requests to this computer. Browsers say where a request comes from."""
        line = self.line(self.gui)
        for site, expected in (("same-origin", 200), ("none", 200), ("cross-site", 403), ("same-site", 403)):
            for request in (get, post):
                path = "/api/gui/presence" if request is get else "/api/gui/village/seed"
                headers = [f"Sec-Fetch-Site: {site}"]
                self.assertEqual(line.ask(request(path, *([b"{}"] if request is post else []), *headers))[0], expected, site)
        self.assertEqual(line.ask(get("/", "Sec-Fetch-Site: cross-site"))[0], 200)  # a link to the city
        line = self.line(self.net)
        for site, expected in (("same-origin", 404), ("cross-site", 403)):
            self.assertEqual(line.ask(post("/api/v1/none", b"{}", f"Sec-Fetch-Site: {site}"))[0], expected)

    def test_browsers_that_do_not_say_where_a_request_comes_from(self) -> None:
        """Old ones, and all of them at an address like 0.0.0.0, which leads to this computer too."""
        line = self.line(self.gui)
        for host, headers, expected in (
            ("127.0.0.1:8484", ["Origin: http://127.0.0.1:8484"], 200), ("0.0.0.0:8484", ["Origin: http://0.0.0.0:8484"], 200),
            ("0.0.0.0:8484", ["Origin: https://evil.example"], 403), ("127.0.0.1:8484", ["Origin: null"], 403),
            ("127.0.0.1:8484", ["Origin: http://127.0.0.1:3000"], 403), ("127.0.0.1:8484", ["Origin: http://["], 403),
            # A proxy in front of the GUI has changed the host; the browser knows better.
            ("127.0.0.1:8484", ["Origin: https://sehir.example", "Sec-Fetch-Site: same-origin"], 200),
        ):
            request = post("/api/gui/village/seed", b"{}", *headers).replace(b"Host: 127.0.0.1", f"Host: {host}".encode())
            self.assertEqual(line.ask(request)[0], expected, (host, headers))

    def test_no_page_gets_in_under_a_name_of_its_own(self) -> None:
        """Whoever owns a name can let it point to 127.0.0.1. For the browser their page then comes from here."""
        line = self.line(self.gui)
        request = get("/api/gui/presence", "Sec-Fetch-Site: same-origin")
        for host, expected in (
            ("127.0.0.1:8484", 200), ("localhost:8484", 200), ("[::1]:8484", 200), ("192.168.1.5", 200),
            (f"{socket.gethostname()}:8484", 200), ("ajan.localhost", 200),
            ("evil.example:8484", 403), ("127.0.0.1.evil.example", 403), ("localhost.evil.example", 403), ("[", 403), ("", 403),
        ):
            self.assertEqual(line.ask(request.replace(b"Host: 127.0.0.1", f"Host: {host}".encode()))[0], expected, host)
        self.assertEqual(line.ask(request.replace(b"Host: 127.0.0.1\r\n", b""))[0], 200)  # no browser: they always say it
        guarded = DistraGUIServer(self.kernel, port=0, gui_token="gizli")
        guarded.start_background()
        self.addCleanup(guarded.stop)
        line = self.line(guarded)
        for key, expected in (("gizli", 200), ("tahmin", 401)):
            request = get("/api/gui/presence", f"Authorization: Bearer {key}").replace(b"127.0.0.1", b"sehir.example")
            self.assertEqual(line.ask(request)[0], expected)


class Files(ServerCase):
    def setUp(self) -> None:
        self.browser = self.line(self.gui)

    def test_every_kind_of_file_the_page_needs(self) -> None:
        one_of_each = {path.suffix.lower(): path for path in sorted(WEB_DIR.rglob("*"), key=str) if path.is_file()}
        self.assertLess({".html", ".js", ".css"}, set(one_of_each))
        for suffix in one_of_each.keys() & MIME_TYPES.keys():
            path = one_of_each[suffix]
            status, headers, body = self.browser.ask(get(f"/web/{path.relative_to(WEB_DIR).as_posix()}"))
            self.assertEqual((status, headers["Content-Type"], headers["Cache-Control"]), (200, MIME_TYPES[suffix], "no-cache"))
            self.assertEqual(body, path.read_bytes())
        self.assertEqual(self.browser.ask(get("/"))[2], (WEB_DIR / "index.html").read_bytes())
        self.assertEqual(self.browser.ask(get("/three.min.js"))[1]["Content-Type"], MIME_TYPES[".js"])

    def test_a_page_runs_only_what_comes_with_distra(self) -> None:
        """A name or a paper of somebody else that is taken for markup by mistake cannot run as a program."""
        _, headers, body = self.browser.ask(get("/"))
        policy = dict(part.split(" ", 1) for part in headers["Content-Security-Policy"].split("; "))
        self.assertEqual([policy[k] for k in ("default-src", "script-src", "object-src", "base-uri")],
                         ["'self'", "'self' 'wasm-unsafe-eval'", "'none'", "'none'"])
        # So neither the page nor the markup that its programs write may have programs in it.
        self.assertNotRegex(body.decode(), r"<script(?![^>]*\ssrc=\"/web/)")
        ours = [path for path in WEB_DIR.rglob("*") if path.suffix in (".js", ".html") and "vendor" not in path.parts]
        self.assertGreater(len(ours), 50)
        for path in ours:
            self.assertNotRegex(path.read_text(encoding="utf-8"), r"<[a-z][^<>]*\son[a-z]+=[\"'\\`$]", path.name)
        _, headers, _ = self.browser.ask(get("/web/js/world3d.js"))
        self.assertEqual((headers["X-Content-Type-Options"], "Content-Security-Policy" in headers), ("nosniff", False))

    def test_a_file_travels_once(self) -> None:
        tag = self.browser.ask(get("/web/index.html"))[1]["ETag"]
        for known in (tag, f"W/{tag}", f'"other", {tag}'):
            status, headers, body = self.browser.ask(get("/web/index.html", f"If-None-Match: {known}"))
            self.assertEqual((status, headers["ETag"], body), (304, tag, b""))
        self.assertEqual(self.browser.ask(get("/web/index.html", 'If-None-Match: "other"'))[0], 200)


class Folder(ServerCase):
    """A folder of the test in the place of distra/web."""

    def setUp(self) -> None:
        self.browser = self.line(self.gui)
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.web = Path(tmp.name).resolve() / "web"
        (self.web / "assets" / "deep" / "er").mkdir(parents=True)
        (self.web.parent / "secret.txt").write_text("secret", encoding="utf-8")
        patcher = mock.patch.object(gui_common, "WEB_DIR", self.web)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_big_and_deep(self) -> None:
        data = os.urandom(3_000_000)
        (self.web / "assets" / "deep" / "er" / "büyük dosya.glb").write_bytes(data)
        path = "/web/assets/deep/er/b%C3%BCy%C3%BCk%20dosya.glb"
        status, headers, body = self.browser.ask(get(path))
        self.assertEqual((status, headers["Content-Type"], body == data), (200, "model/gltf-binary", True))
        (self.web / "assets" / "deep" / "er" / "büyük dosya.glb").write_bytes(data + b"!")
        self.assertEqual(self.browser.ask(get(path, f"If-None-Match: {headers['ETag']}"))[0], 200)

    def test_nothing_outside_the_folder(self) -> None:
        names = ["../secret.txt", "%2e%2e/secret.txt", "..%2fsecret.txt", "..%5csecret.txt", "assets/../../secret.txt",
                 "assets/%2e%2e/%2e%2e/secret.txt", "//secret.txt", str(self.web.parent / "secret.txt"), "%00", "a%00.js",
                 "assets", "assets/", "", ".", "x" * 5000, "%ff%fe", "C:%5csecret.txt", "assets/none.js", "%252e%252e/secret.txt"]
        with contextlib.suppress(OSError, NotImplementedError):  # Windows does not let everybody make links
            (self.web / "link.txt").symlink_to(self.web.parent / "secret.txt")
            (self.web / "folder").symlink_to(self.web.parent, target_is_directory=True)
            names += ["link.txt", "folder/secret.txt"]
        for name in names:
            status, _, body = self.browser.ask(get(f"/web/{name}"))
            self.assertEqual((status, b"secret" in body), (404, False), name)

    def test_a_file_that_gets_shorter_on_the_way(self) -> None:
        """The answer has promised more than there is. The browser must not take the next answer for the rest."""
        file = self.web / "a.js"
        file.write_bytes(bytes(5_000_000))
        begun = threading.Event()

        def cut(handler: DistraRequestHandler, *args: object) -> None:
            begun.set()
            os.truncate(file, 100_000)

        with mock.patch.object(DistraRequestHandler, "log_request", cut):
            self.browser.send(get("/web/a.js"), get("/healthz"))
            self.assertLess(len(self.browser.rest()), 1_000_000)
        self.assertTrue(begun.is_set())


if __name__ == "__main__":
    unittest.main()
