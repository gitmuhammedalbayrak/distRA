"""v0.8.0: UTF-8 CLI (#37), secure network defaults (#38), health/logging (#39),
GUI token + cluster bootstrap (#33) and the wall-resize regression (#27)."""

from __future__ import annotations

import contextlib
import errno
import io
import json
import logging
import os
import socket
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]

from distra.cluster_bootstrap import BootstrapConfigError, load_config, parse_peers, seed_world
from distra.construction import rename, take_down
from distra.gorev_panosu import kart_ekle, kart_sayisi
from distra.gui import DistraGUIServer, gui_token_matches
from distra.kernel import DistraKernel
from distra.network import DistraNetServer
from distra.ontology import NodeType
from distra.public_spaces import list_public_places, moderate_visitor
from distra.records import world_secret, write_json
from distra.runtime import (
    configure_logging,
    ensure_utf8_stdio,
    is_loopback_host,
    log_request,
    readiness_payload,
    resolve_log_level,
    resolve_strict_acl,
)
from distra.shell import build_parser, main
from distra.spatial_layout import (
    get_building_floorplan,
    get_room_layout,
    move_item,
    place_catalog_item,
    remove_decor,
)
from distra.travel import add_route, load_routes
from distra.village import add_room_decor, load_ai_providers, load_decor, save_ai_providers


def _get(url: str, headers: dict | None = None) -> tuple[int, dict]:
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read() or b"{}")


def _post(url: str, body: dict, headers: dict | None = None) -> tuple[int, dict]:
    hdrs = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read() or b"{}")


class Utf8CliTests(unittest.TestCase):
    """#37: Turkish output must not crash on cp1252 streams."""

    def test_reconfigures_cp1252_stream(self) -> None:
        raw = io.BytesIO()
        stream = io.TextIOWrapper(raw, encoding="cp1252")
        with self.assertRaises(UnicodeEncodeError):
            stream.write("şğı")
        stream = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
        ensure_utf8_stdio((stream,))
        stream.write("Oluşturuldu: ğüşıöç")
        stream.flush()
        self.assertEqual(stream.encoding.lower().replace("_", "-"), "utf-8")

    def test_cli_subprocess_with_cp1252_pipe(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            env = dict(os.environ)
            env.pop("PYTHONUTF8", None)
            env["PYTHONIOENCODING"] = "cp1252"
            env["PYTHONUTF8"] = "0"
            proc = subprocess.run(
                [sys.executable, "-m", "distra", "--root", tmp, "--actor", "ayşe", "init", "--ulke", "türkiye"],
                cwd=ROOT, env=env, capture_output=True, timeout=60,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))
            self.assertIn("türkiye", proc.stdout.decode("utf-8"))


class StrictDefaultTests(unittest.TestCase):
    """#38: non-loopback servers turn strict ACL on unless --no-strict."""

    def test_loopback_detection(self) -> None:
        for host in ("127.0.0.1", "localhost", "::1", "[::1]", "127.5.5.5"):
            self.assertTrue(is_loopback_host(host), host)
        for host in ("0.0.0.0", "::", "192.168.1.10", "example.org", ""):
            self.assertFalse(is_loopback_host(host), host)

    def test_resolution_matrix(self) -> None:
        self.assertEqual(resolve_strict_acl(command="serve", host="127.0.0.1", strict=False, no_strict=False), (False, None))
        strict, note = resolve_strict_acl(command="serve", host="0.0.0.0", strict=False, no_strict=False)
        self.assertTrue(strict)
        self.assertIn("otomatik", note)
        strict, note = resolve_strict_acl(command="gui", host="0.0.0.0", strict=False, no_strict=True)
        self.assertFalse(strict)
        self.assertIn("UYARI", note)
        self.assertEqual(resolve_strict_acl(command="ls", host=None, strict=False, no_strict=False), (False, None))
        self.assertEqual(resolve_strict_acl(command="serve", host="0.0.0.0", strict=True, no_strict=False), (True, None))
        with self.assertRaises(ValueError):
            resolve_strict_acl(command="serve", host="0.0.0.0", strict=True, no_strict=True)

    def test_parser_accepts_new_flags(self) -> None:
        args = build_parser().parse_args(["--no-strict", "--log-level", "debug", "serve", "--host", "0.0.0.0"])
        self.assertTrue(args.no_strict)
        self.assertEqual(args.log_level, "debug")

    def test_whoever_cannot_start_a_server_reads_why(self) -> None:
        """One sentence and no traceback: the same port twice is what happens to everybody who starts distRA a second time."""
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, socket.create_server(("127.0.0.1", 0)) as taken:
            port = taken.getsockname()[1]
            for command in ("gui", "serve"):
                for more, words in (
                    (["--port", str(port)], f"[HATA] {port} portu kullanımda; başka bir distRA çalışıyor olabilir."),
                    (["--port", "99999"], "[HATA] 99999 bir port numarası değil;"),
                    (["--port", "0", "--host", "203.0.113.7"], "[HATA] 203.0.113.7 adresinde sunucu açılamadı;"),
                ):
                    with self.subTest(command=command, more=more), contextlib.redirect_stderr(io.StringIO()) as err:
                        self.assertEqual(main(["--root", tmp, "--no-strict", command, *more]), 1)
                    self.assertTrue(err.getvalue().splitlines()[-1].startswith(words), err.getvalue())

    def test_strict_net_server_rejects_anonymous_reads(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp), strict_acl=True)
            kernel.bootstrap_world(egemen="alice")
            srv = DistraNetServer(kernel, port=0)
            srv.start_background()
            try:
                code, _ = _get(f"http://127.0.0.1:{srv.port}/api/v1/presence")
                self.assertEqual(code, 401)
                code, _ = _get(f"http://127.0.0.1:{srv.port}/api/v1/world-map")
                self.assertEqual(code, 401)
            finally:
                srv.stop()
                kernel.close()


class HealthAndLoggingTests(unittest.TestCase):
    """#39: /healthz, /readyz and secret-free request logging."""

    def test_health_endpoints_on_both_servers_without_auth(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp), strict_acl=True)
            kernel.bootstrap_world(egemen="alice")
            net = DistraNetServer(kernel, port=0)
            gui = DistraGUIServer(kernel, port=0, gui_token="s3cret")
            net.start_background()
            gui.start_background()
            try:
                for port, service in ((net.port, "net"), (gui.port, "gui")):
                    code, body = _get(f"http://127.0.0.1:{port}/healthz")
                    self.assertEqual((code, body["status"], body["service"]), (200, "ok", service))
                    code, body = _get(f"http://127.0.0.1:{port}/readyz")
                    self.assertEqual((code, body["status"]), (200, "ready"))
                    self.assertNotIn("alice", json.dumps(body))
            finally:
                net.stop()
                gui.stop()
                kernel.close()

    def test_readiness_fails_when_registry_broken(self) -> None:
        broken = mock.Mock()
        broken.list_children.side_effect = RuntimeError("db gone")
        code, body = readiness_payload(broken, "net")
        self.assertEqual(code, 503)
        self.assertNotIn("db gone", json.dumps(body))

    def test_log_level_resolution(self) -> None:
        with mock.patch.dict(os.environ, {"DISTRA_LOG_LEVEL": "DEBUG"}):
            self.assertEqual(resolve_log_level(None), "debug")
            self.assertEqual(resolve_log_level("error"), "error")
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DISTRA_LOG_LEVEL", None)
            self.assertEqual(resolve_log_level(None), "info")
        with self.assertRaises(ValueError):
            resolve_log_level("loud")

    def test_request_log_never_contains_query_tokens(self) -> None:
        buf = io.StringIO()
        configure_logging("info", stream=buf)
        try:
            log_request("net", "GET", "/api/v1/presence?token=SECRET123&x=1", 200, "10.0.0.5")
            for handler in logging.getLogger("distra").handlers:
                handler.flush()
            out = buf.getvalue()
            self.assertIn("/api/v1/presence", out)
            self.assertNotIn("SECRET123", out)
        finally:
            root = logging.getLogger("distra")
            for handler in list(root.handlers):
                if getattr(handler, "_distra_handler", False):
                    root.removeHandler(handler)
            root.setLevel(logging.NOTSET)
            root.propagate = True

    def test_positions_and_files_do_not_fill_the_log(self) -> None:
        with self.assertLogs("distra.http", "INFO") as log:
            for path, status in (("/api/gui/pose", 200), ("/api/v1/typing", 200), ("/api/gui/pose?a=b", 200),
                                 ("/web/js/a.js", 200), ("/web/assets/b.glb", 304),
                                 ("/", 200), ("/web/js/c.js", 404), ("/api/gui/pose", 403), ("/api/gui/state", 200)):
                log_request("gui", "POST", path, status, "127.0.0.1")
        self.assertEqual([" ".join(line.split()[-2:]) for line in log.output],
                         ["/ 200", "/web/js/c.js 404", "/api/gui/pose 403", "/api/gui/state 200"])


class WorldFileTests(unittest.TestCase):
    """The small files next to the registry. Several programs use them at the same time."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_one_secret_for_all_programs(self) -> None:
        for n in range(20):
            path = self.root / f"secret-{n}"
            with ThreadPoolExecutor(8) as programs:
                found = set(programs.map(lambda _, path=path: world_secret(path), range(8)))
            self.assertEqual(len(found), 1)
        self.assertRegex(found.pop(), "^[0-9a-f]{64}$")
        if os.name == "posix":
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        path.write_text("", encoding="utf-8")  # the disk was full when it was made; everybody could guess an empty secret
        self.assertEqual(len(world_secret(path)), 64)
        self.assertEqual(world_secret(path), world_secret(path))
        self.assertEqual(list(self.root.glob("*.tmp")), [])

    def test_nobody_reads_half_a_file(self) -> None:
        path = self.root / "rotalar.json"
        write_json(path, ["0"] * 5000)
        with ThreadPoolExecutor(5) as programs:
            writers = [programs.submit(lambda n=n: [write_json(path, [str(n)] * 5000) for _ in range(15)]) for n in range(4)]
            while not all(writer.done() for writer in writers):
                try:
                    entries = json.loads(path.read_text(encoding="utf-8"))
                except PermissionError:  # Windows, at the moment at which the new file takes its place
                    continue
                self.assertEqual((len(entries), len(set(entries))), (5000, 1))
            for writer in writers:
                writer.result()
        self.assertEqual([file.name for file in self.root.iterdir()], ["rotalar.json"])

    def test_a_file_that_somebody_replaces_is_not_an_empty_one(self) -> None:
        """Windows does not open a file at the moment at which a new one takes its place. Whoever then adds something to
        nothing would throw away all the rest."""
        windows = mock.Mock(wraps=os)
        windows.name = "nt"
        refused: list[str] = []
        read = Path.read_text

        def at_that_moment(path: Path, *args: Any, **more: Any) -> str:
            if path.name in refused:
                return read(path, *args, **more)
            refused.append(path.name)
            raise PermissionError(errno.EACCES, "in use", str(path))

        with contextlib.closing(DistraKernel(self.root)) as kernel:
            room = kernel.bootstrap_world(egemen="ali")["oda"].id
            board = place_catalog_item(kernel, room_id=room, model_id="gorev-panosu", x=0, y=1.7, z=-4.3, actor="ali", create_node=False)

            def change(n: int) -> None:
                add_room_decor(kernel, room, "bitki")
                kart_ekle(kernel, board["id"], actor="ali", baslik=f"iş {n}")
                add_route(kernel, name=f"hat {n}", endpoint=f"http://10.0.0.{n}:7474")
                save_ai_providers(self.root, {("openai", "gemini")[n]: {"api_key": f"anahtar-{n}"}})

            change(0)
            with mock.patch("distra.records.os", windows), mock.patch.object(Path, "read_text", at_that_moment):
                change(1)
            self.assertLessEqual({"room_decor.json", "gorev_panolari.json", "transit_routes.json", "ai_providers.json"}, set(refused))
            self.assertEqual([item["model_id"] for item in load_decor(self.root)[room]], ["gorev-panosu", "bitki", "bitki"])
            self.assertEqual(kart_sayisi(kernel, [board["id"]]), 2)
            self.assertLessEqual({"hat 0", "hat 1"}, {route["name"] for route in load_routes(kernel)})
            keys = load_ai_providers(self.root, mask_keys=False)
            self.assertEqual([keys[who]["api_key"] for who in ("openai", "gemini")], ["anahtar-0", "anahtar-1"])


class GuiTokenTests(unittest.TestCase):
    """#33: DISTRA_GUI_TOKEN gates /api/gui/* but keeps local default usage."""

    def test_token_matching(self) -> None:
        self.assertTrue(gui_token_matches(None, header_auth="", header_token="", query_token=""))
        self.assertTrue(gui_token_matches("abc", header_auth="Bearer abc", header_token="", query_token=""))
        self.assertTrue(gui_token_matches("abc", header_auth="", header_token="abc", query_token=""))
        self.assertTrue(gui_token_matches("abc", header_auth="", header_token="", query_token="abc"))
        self.assertFalse(gui_token_matches("abc", header_auth="Bearer abd", header_token="", query_token=""))
        self.assertFalse(gui_token_matches("abc", header_auth="", header_token="", query_token=""))

    def test_gui_api_requires_token_when_configured(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp))
            kernel.bootstrap_world(egemen="alice")
            gui = DistraGUIServer(kernel, port=0, gui_token="tok-123")
            gui.start_background()
            base = f"http://127.0.0.1:{gui.port}"
            try:
                self.assertEqual(_get(base + "/api/gui/state")[0], 401)
                self.assertEqual(_post(base + "/api/gui/create", {"node_type": "ulke", "name": "x"})[0], 401)
                self.assertEqual(_get(base + "/api/gui/state", {"X-Distra-Token": "tok-123"})[0], 200)
                self.assertEqual(_get(base + "/api/gui/state", {"Authorization": "Bearer tok-123"})[0], 200)
                self.assertEqual(_get(base + "/api/gui/state?token=tok-123")[0], 200)
                # the page and its files stay reachable so the browser can present the token
                for path, needed in (("/", b'<script src="/web/js/token.js">'), ("/web/js/token.js", b"distra_gui_token")):
                    with urllib.request.urlopen(base + path, timeout=10) as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertIn(needed, resp.read())
            finally:
                gui.stop()
                kernel.close()

    def test_gui_without_token_keeps_local_default(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp))
            kernel.bootstrap_world(egemen="alice")
            with mock.patch.dict(os.environ, {"DISTRA_GUI_TOKEN": ""}):
                gui = DistraGUIServer(kernel, port=0)
            gui.start_background()
            try:
                self.assertEqual(_get(f"http://127.0.0.1:{gui.port}/api/gui/state")[0], 200)
            finally:
                gui.stop()
                kernel.close()


class ClusterBootstrapTests(unittest.TestCase):
    """#33: idempotent single-process city node."""

    def test_peer_parsing(self) -> None:
        peers = parse_peers("Taskent|http://b:7474|ozbekistan|taskent; Ada|http://c:7474|tr|ada|gemi")
        self.assertEqual([p["vehicle"] for p in peers], ["otobus", "gemi"])
        with self.assertRaises(BootstrapConfigError):
            parse_peers("eksik|http://b:7474")

    def test_network_gui_requires_token(self) -> None:
        with self.assertRaises(BootstrapConfigError):
            load_config({"DISTRA_GUI_HOST": "0.0.0.0"})
        cfg = load_config({"DISTRA_GUI_HOST": "0.0.0.0", "DISTRA_GUI_TOKEN": "x"})
        self.assertEqual(cfg["gui_token"], "x")
        self.assertTrue(load_config({"DISTRA_NO_GUI": "1", "DISTRA_GUI_HOST": "0.0.0.0"})["no_gui"])

    def test_seed_is_idempotent(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            cfg = load_config({
                "DISTRA_ROOT": tmp, "DISTRA_ULKE": "turkiye", "DISTRA_ARAZI": "marmara",
                "DISTRA_BEYLIK": "istanbul", "DISTRA_EGEMEN": "alice", "DISTRA_KAFE": "galata-kafe",
                "DISTRA_PEERS": "Taskent Otobusu|http://taskent:7474|ozbekistan|taskent",
            })
            kernel = DistraKernel(Path(tmp))
            first = seed_world(kernel, cfg)
            cafe = next(p for p in list_public_places(kernel, actor="alice") if p["name"] == "galata-kafe")
            moderate_visitor(kernel, cafe["id"], "kabadayi", action="kick", by_actor="alice")
            decor = load_decor(kernel.root_dir)
            self.assertEqual(len(decor), 6, "every room has furniture from the beginning")
            remove_decor(kernel, next(iter(decor.values()))[0]["id"], actor="alice")
            before = load_decor(kernel.root_dir)
            second = seed_world(kernel, cfg)
            self.assertEqual(load_decor(kernel.root_dir), before, "what somebody took away stays away")
            self.assertEqual(kernel.get_node(cafe["id"]).metadata["public_profile"]["banned_actors"], ["kabadayi"])
            self.assertEqual({**first, "routes_added": []}, second)
            self.assertEqual(first["routes_added"], ["Taskent Otobusu"])
            self.assertEqual(second["routes_added"], [])
            self.assertEqual(len(load_routes(kernel)), 1)
            names = {p["name"] for p in list_public_places(kernel, actor="alice")}
            self.assertTrue({"galata-kafe", "kutuphane"} <= names, names)
            kernel.close()

    def test_a_city_that_people_have_changed_starts_as_they_left_it(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            cfg = load_config({"DISTRA_ROOT": tmp, "DISTRA_EGEMEN": "alice", "DISTRA_KAFE": "galata-kafe"})
            kernel = DistraKernel(Path(tmp))
            seed_world(kernel, cfg)
            palace = kernel.list_nodes_by_type(NodeType.SARAY)[0]
            room = next(r for r in kernel.list_nodes_by_type(NodeType.ODA) if r.name == "ana-oda")
            houses = {house.name: house.id for house in kernel.list_nodes_by_type(NodeType.BINA)}
            self.assertEqual(sorted(houses), ["galata-kafe", "kutuphane"])
            rename(kernel, palace.id, "Belediye", actor="alice")
            rename(kernel, houses["galata-kafe"], "Çay Bahçesi", actor="alice")
            take_down(kernel, houses["kutuphane"], actor="alice")
            kernel.delete_node(kernel.get_child_by_name(room.id, "main", NodeType.MASA).id)

            def city() -> tuple[list[tuple[str, str]], dict[str, Any]]:
                return sorted((n.id, n.name) for t in NodeType for n in kernel.list_nodes_by_type(t)), load_decor(kernel.root_dir)

            before = city()
            self.assertEqual([path.split(":")[-1] for path in seed_world(kernel, cfg)["buildings"]], ["Belediye", "Çay Bahçesi"])
            self.assertEqual(city(), before)
            kernel.close()

    def test_a_first_start_that_was_cut_off_is_done_again(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            cfg = load_config({"DISTRA_ROOT": tmp})
            kernel = DistraKernel(Path(tmp))
            with mock.patch("distra.cluster_bootstrap.create_library_venue", side_effect=OSError("disk full")), \
                    self.assertRaises(OSError):
                seed_world(kernel, cfg)
            self.assertEqual(kernel.list_nodes_by_type(NodeType.ULKE), [])
            seed_world(kernel, cfg)
            self.assertEqual({p["name"] for p in list_public_places(kernel, actor="egemen")}, {"kafe", "kutuphane"})
            self.assertEqual(len(load_decor(kernel.root_dir)), 6)
            kernel.close()

    def test_init_makes_a_furnished_room_once(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            for _ in range(2):
                self.assertEqual(main(["--root", tmp, "--actor", "alice", "init"]), 0)
            kernel = DistraKernel(Path(tmp))
            decor = load_decor(kernel.root_dir)
            self.assertEqual(len(decor), 1)
            self.assertGreater(len(next(iter(decor.values()))), 8)
            remove_decor(kernel, next(iter(decor.values()))[0]["id"], actor="alice")
            left = load_decor(kernel.root_dir)
            kernel.close()
            self.assertEqual(main(["--root", tmp, "--actor", "alice", "init"]), 0)
            self.assertEqual(load_decor(Path(tmp)), left)


class WallResizeRegressionTests(unittest.TestCase):
    """#27: loaded desk near the east wall; expand keeps positions, conflicting shrink is a no-op."""

    def _world_positions(self, kernel, bina_id, oda_id, tracked):
        fp = get_building_floorplan(kernel, bina_id)
        cx = (fp["min_x"] + fp["max_x"]) / 2.0
        cz = (fp["min_z"] + fp["max_z"]) / 2.0
        layout = get_room_layout(kernel, oda_id)
        pools = {"desk": layout["masas"], "evrak": layout["evraks"], "lamp": layout["decor"]}
        out = {}
        for key, item_id in tracked.items():
            item = next(i for i in pools[key] if i["id"] == item_id)
            out[key] = (round(item["x"] + cx, 3), round(item["z"] + cz, 3))
        return out

    def test_loaded_desk_near_wall(self) -> None:
        actor = "hakan"
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            kernel = DistraKernel(Path(tmp), strict_acl=True)
            world = kernel.bootstrap_world(egemen=actor)
            bina = kernel.create_node(NodeType.BINA, "olcum", owner=actor, parent_id=world["beylik"].id)
            kat = kernel.create_node(NodeType.KAT, "kat-1", owner=actor, parent_id=bina.id)
            oda = kernel.create_node(NodeType.ODA, "ofis", owner=actor, parent_id=kat.id)
            desk = kernel.create_node(NodeType.MASA, "kenar-masa", owner=actor, parent_id=oda.id)
            move_item(kernel, item_kind="masa", item_id=desk.id, target_room_id=oda.id, x=4.2, y=0.0, z=2.8, actor=actor)
            ev = kernel.write_evrak(desk.id, "plan.txt", "icerik", owner=actor)
            move_item(kernel, item_kind="evrak", item_id=ev.id, target_room_id=oda.id,
                      x=4.5, y=0.75, z=2.9, support_id=desk.id, actor=actor)
            lamp = place_catalog_item(kernel, room_id=oda.id, model_id="lamba-masa",
                                      x=3.9, y=0.75, z=2.7, support_id=desk.id, actor=actor)
            tracked = {"desk": desk.id, "evrak": ev.id, "lamp": lamp["id"]}

            gui = DistraGUIServer(kernel, port=0, gui_token="")
            gui.start_background()
            base = f"http://127.0.0.1:{gui.port}/api/gui/layout/building"
            try:
                ext = {k: get_building_floorplan(kernel, bina.id)[k] for k in ("min_x", "max_x", "min_z", "max_z")}
                before = self._world_positions(kernel, bina.id, oda.id, tracked)

                grown = dict(ext, max_x=ext["max_x"] + 2.0)
                code, val = _post(base + "/validate", {"building_id": bina.id, **grown})
                self.assertEqual((code, val.get("valid")), (200, True), val)
                code, _ = _post(base + "/resize", {"building_id": bina.id, **grown, "actor": actor})
                self.assertEqual(code, 200)
                reopened = DistraKernel(Path(tmp), strict_acl=True)
                self.assertEqual(self._world_positions(reopened, bina.id, oda.id, tracked), before)
                reopened.close()
                _post(base + "/resize", {"building_id": bina.id, **ext, "actor": actor})

                snap_fp = get_building_floorplan(kernel, bina.id)
                shrunk = dict(ext, max_x=4.0)
                code, val = _post(base + "/validate", {"building_id": bina.id, **shrunk})
                self.assertEqual(code, 200)
                self.assertFalse(val.get("valid"))
                self.assertTrue(val.get("reason"))
                code, _ = _post(base + "/resize", {"building_id": bina.id, **shrunk, "actor": actor})
                self.assertGreaterEqual(code, 400)
                self.assertEqual(get_building_floorplan(kernel, bina.id), snap_fp)
                self.assertEqual(self._world_positions(kernel, bina.id, oda.id, tracked), before)
            finally:
                gui.stop()
                kernel.close()


if __name__ == "__main__":
    unittest.main()
