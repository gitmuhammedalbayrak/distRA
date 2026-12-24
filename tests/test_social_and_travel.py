from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.construction import building_land, house_facts, rename
from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, Node, PermissionDeniedError
from distra.network import DistraNetClient, DistraNetServer, NetworkAuth, NetworkError, _move_visitor
from distra.ontology import NodeType, Role
from distra.public_spaces import (
    configure_public_venue,
    create_cafe_venue,
    create_library_venue,
    grant_cafe_staff,
    list_public_places,
    moderate_visitor,
    publish_book,
    read_published_book,
    search_library_books,
    unpublish_book,
)
from distra.realtime import RealtimeRefused, RoomRealtimeHub
from distra.travel import add_route, embark_travel, get_travel_state, visit_client
from distra.village import decor_changes, load_decor


def _http_raw(
    url: str,
    *,
    method: str = "GET",
    payload: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], str]:
    data = None
    hdrs = dict(headers or {})
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json; charset=utf-8")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            return resp.status, dict(resp.headers), resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read().decode("utf-8")


def _http_json(
    url: str,
    *,
    method: str = "GET",
    payload: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict]:
    status, _, body = _http_raw(url, method=method, payload=payload, headers=headers)
    return status, json.loads(body) if body else {}


def _unused_port() -> int:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _in_the_middle(k: DistraKernel, step: str, first: Callable[[], Any], second: Callable[[], Any]) -> None:
    """Somebody does `second` when `first` has read what it needs and not yet written what it makes of it: at `step`, a method
    of the kernel that it calls in between."""
    real, me, others = getattr(k, step), threading.current_thread(), []

    def act() -> None:
        second()
        k.release()

    def meanwhile(*args: Any, **more: Any) -> Any:
        if threading.current_thread() is me and not others:
            others.append(threading.Thread(target=act))
            others[0].start()
            others[0].join(0.4)  # it has to wait if this change is one step
        return real(*args, **more)

    with patch.object(k, step, meanwhile):
        first()
    others[0].join()


class TestSocialTravelAndFederation(unittest.TestCase):
    def test_hmac_visitor_auth_and_read_write_acl(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            host_k = DistraKernel(Path(tmp) / "host", strict_acl=True)
            world = host_k.bootstrap_world(egemen="host")
            host_k.write_evrak(world["masa"].id, "secret.txt", "top secret", owner="host")
            cafe = create_cafe_venue(host_k, owner="host", access="open", name="acik-kafe")

            srv = DistraNetServer(host_k, port=0)
            srv.start_background()
            try:
                base = f"http://127.0.0.1:{srv.port}"

                # Missing token -> 401
                code, _ = _http_json(f"{base}/api/v1/ls?path=/")
                self.assertEqual(code, 401)

                # Invalid HMAC signature -> 401
                code, _ = _http_json(
                    f"{base}/api/v1/ls?path=/",
                    headers={"Authorization": "Bearer fake.signature"},
                )
                self.assertEqual(code, 401)

                # Expired token -> 401
                auth = NetworkAuth(host_k.root_dir)
                expired = auth.issue_visitor_token("guest", ttl_sec=-30)
                code, _ = _http_json(
                    f"{base}/api/v1/ls?path=/",
                    headers={"Authorization": f"Bearer {expired}"},
                )
                self.assertEqual(code, 401)

                # Valid visitor token -> public venue OK, private saray/staff_only 403, write 403
                client = DistraNetClient(base)
                tok_res = client.request_visitor_token("guest", origin_land="other/disk0")
                self.assertEqual(tok_res["building_id"], cafe["bina"]["id"])

                items = client.ls(cafe["path"])
                self.assertTrue(any(it["name"] == "kat-1" for it in items))

                with self.assertRaises(NetworkError) as ctx_staff:
                    client.ls(f"{cafe['path']}/kat-1/personel-ofisi")
                self.assertEqual(ctx_staff.exception.status_code, 403)

                with self.assertRaises(NetworkError) as ctx_sec:
                    client.read_evrak("/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main/secret.txt")
                self.assertEqual(ctx_sec.exception.status_code, 403)

                local_k = DistraKernel(Path(tmp) / "guest_local", strict_acl=True)
                gw = local_k.bootstrap_world(egemen="guest")
                local_k.write_evrak(gw["masa"].id, "note.txt", "hello", owner="guest")
                with self.assertRaises(NetworkError) as ctx_w:
                    client.send_evrak(
                        local_k,
                        "/turkiye/disk0/ana-beylik/saray/kat-1/ana-oda/main/note.txt",
                        f"{cafe['path']}/kat-1/salon",
                        actor="guest",
                    )
                self.assertEqual(ctx_w.exception.status_code, 403)
            finally:
                srv.stop()

    def test_inter_computer_travel_bus_ship_offline_denied_and_return(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            origin_k = DistraKernel(Path(tmp) / "origin", strict_acl=True)
            ow = origin_k.bootstrap_world(egemen="alice")
            origin_k.join_room(ow["oda"].id, actor="alice", actor_kind="human", masa_name="main")
            origin_ev = origin_k.write_evrak(ow["masa"].id, "origin.txt", "keep me safe", owner="alice")

            dest_k = DistraKernel(Path(tmp) / "dest", strict_acl=True)
            dest_k.bootstrap_world(egemen="bob")
            cafe = create_cafe_venue(dest_k, owner="bob", access="open", name="liman-kafe")

            dest_srv = DistraNetServer(dest_k, port=0)
            dest_srv.start_background()
            origin_gui = DistraGUIServer(origin_k, port=0)
            origin_gui.start_background()
            try:
                dead_port = _unused_port()
                add_route(
                    origin_k,
                    name="Kapalı Hat",
                    endpoint=f"http://127.0.0.1:{dead_port}",
                    vehicle="gemi",
                )
                off_res = embark_travel(origin_k, "kapal-hat", actor="alice", timeout=1.0)
                self.assertFalse(off_res["ok"])
                self.assertEqual(off_res["travel_status"], "offline")
                self.assertTrue(off_res["origin_preserved"])
                self.assertFalse(get_travel_state(origin_k)["active"])
                self.assertEqual(len(origin_k.list_room_sessions(ow["oda"].id, active_only=True)), 1)

                # Configure destination closed -> denied preserves origin
                configure_public_venue(dest_k, cafe["bina"]["id"], actor="bob", access="closed")
                dest_url = f"http://127.0.0.1:{dest_srv.port}"
                route = add_route(
                    origin_k,
                    name="Liman Otobüsü",
                    endpoint=dest_url,
                    vehicle="otobus",
                    target_bina="liman-kafe",
                    target_oda="salon",
                )
                denied_res = embark_travel(origin_k, route["id"], actor="alice")
                self.assertFalse(denied_res["ok"])
                self.assertEqual(denied_res["travel_status"], "denied")
                self.assertTrue(denied_res["origin_preserved"])
                self.assertFalse(get_travel_state(origin_k)["active"])

                # Open cafe -> embark succeeds via GUI HTTP
                configure_public_venue(dest_k, cafe["bina"]["id"], actor="bob", access="open")
                gui_base = f"http://127.0.0.1:{origin_gui.port}"
                st_code, embark_json = _http_json(
                    f"{gui_base}/api/gui/travel/embark",
                    method="POST",
                    payload={"route_id": route["id"], "actor": "alice", "vehicle": "gemi"},
                )
                self.assertEqual(st_code, 200)
                self.assertTrue(embark_json["ok"])
                self.assertEqual(embark_json["travel_status"], "arrived")
                self.assertEqual(embark_json["vehicle"], "gemi")
                key = get_travel_state(origin_k)["token"]
                for answer in (embark_json, _http_json(f"{gui_base}/api/gui/travel/routes")[1], _http_json(f"{gui_base}/api/gui/state")[1]):
                    self.assertNotIn(key, json.dumps(answer))  # no page needs it

                # Host has visitor session without creating any desk (masa_id is None)
                dest_sessions = dest_k.list_room_sessions(cafe["salon"]["id"], active_only=True)
                self.assertEqual(len(dest_sessions), 1)
                self.assertEqual(dest_sessions[0].actor, "alice")
                self.assertEqual(dest_sessions[0].actor_kind, "visitor")
                self.assertIsNone(dest_sessions[0].masa_id)
                self.assertEqual(
                    [m for m in dest_k.list_children(cafe["salon"]["id"], NodeType.MASA) if m.owner == "alice"],
                    [],
                )

                # Remote ls on permitted building succeeds, origin disk untouched
                r_code, r_ls = _http_json(
                    f"{gui_base}/api/gui/travel/remote-ls?path={urllib.parse.quote(cafe['path'])}"
                )
                self.assertEqual(r_code, 200)
                self.assertTrue(any(x["name"] == "kat-1" for x in r_ls["items"]))
                self.assertEqual(origin_k.read_evrak(origin_ev.id), "keep me safe")

                # Return cleanly ends visitor session on host
                ret_code, ret_json = _http_json(
                    f"{gui_base}/api/gui/travel/return",
                    method="POST",
                    payload={},
                )
                self.assertEqual(ret_code, 200)
                self.assertEqual(ret_json["travel_status"], "home")
                self.assertFalse(get_travel_state(origin_k)["active"])
                self.assertEqual(dest_k.list_room_sessions(cafe["salon"]["id"], active_only=True), [])
            finally:
                origin_gui.stop()
                dest_srv.stop()

    def test_a_place_set_up_again_keeps_its_bans_and_its_staff(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            k.bootstrap_world(egemen="host")
            for create, name in ((create_cafe_venue, "kafe"), (create_library_venue, "kutuphane")):
                house = create(k, owner="host", name=name)["bina"]["id"]
                grant_cafe_staff(k, house, "elif", by_actor="host")
                moderate_visitor(k, house, "kabadayi", action="kick", by_actor="host")
                moderate_visitor(k, house, "geveze", action="mute", by_actor="host")
                self.assertEqual(create(k, owner="host", name=name, title="Yeni ad")["bina"]["id"], house)
                profile = k.get_node(house).metadata["public_profile"]
                self.assertEqual(profile["title"], "Yeni ad")
                self.assertEqual([profile[who] for who in ("banned_actors", "muted_actors", "staff_actors")],
                                 [["kabadayi"], ["geveze"], ["host", "elif"]])
            k.close()

    def test_a_private_house_stays_private_when_somebody_is_silenced_or_sent_away_there(self) -> None:
        for strict in (True, False):
            with self.subTest(strict=strict), tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                k = DistraKernel(Path(tmp), strict_acl=strict)
                room = k.bootstrap_world(egemen="host")["oda"]
                house = k.find_parent_building(room.id)
                for guest in ("elif", "geveze", "kabadayi"):
                    k.grant_access(room.id, guest, Role.ZIYARETCI, by_actor="host")

                def comes_in(actor: str, k: DistraKernel = k, room: Node = room) -> bool:
                    try:
                        _move_visitor(k, room.id, actor=actor)
                    except PermissionDeniedError:
                        return False
                    return True

                self.assertEqual([comes_in(who) for who in ("elif", "yabanci")], [True, not strict])
                moderate_visitor(k, house.id, "geveze", action="mute", by_actor="host")
                moderate_visitor(k, house.id, "kabadayi", action="kick", by_actor="host")
                self.assertTrue(k.is_actor_muted("geveze", room.id))
                self.assertEqual([comes_in(who) for who in ("elif", "geveze", "kabadayi", "yabanci")], [True, True, False, not strict])
                self.assertFalse(k.can_enter_room("yabanci", room.id))
                self.assertEqual(list_public_places(k, actor="yabanci"), [])
                self.assertIsNone(house_facts(k, house.id, actor="host")["venue"])
                configure_public_venue(k, house.id, actor="host", access="open")
                self.assertEqual([comes_in(who) for who in ("yabanci", "kabadayi")], [True, False])
                k.close()

    def test_no_ban_gets_lost_when_two_managers_send_people_away_at_once(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            k.bootstrap_world(egemen="host")
            house = create_cafe_venue(k, owner="host")["bina"]["id"]
            guests = [f"misafir-{nr}" for nr in range(24)]
            with ThreadPoolExecutor(max_workers=6) as pool:
                list(pool.map(lambda who: moderate_visitor(k, house, who, action="kick", by_actor="host"), guests))
            self.assertEqual(sorted(k.get_node(house).metadata["public_profile"]["banned_actors"]), sorted(guests))
            k.close()

    def test_no_ban_gets_lost_when_somebody_else_changes_the_house_at_the_same_moment(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            k.bootstrap_world(egemen="host")
            cafe, library = (create(k, owner="host")["bina"]["id"] for create in (create_cafe_venue, create_library_venue))
            changes: dict[str, tuple[str, Callable[[], Any]]] = {
                "open": (cafe, lambda: configure_public_venue(k, cafe, actor="host", access="open")),
                "set up again": (cafe, lambda: create_cafe_venue(k, owner="host")),
                "library": (library, lambda: create_library_venue(k, owner="host")),
                "staff": (cafe, lambda: grant_cafe_staff(k, cafe, "elif", by_actor="host")),
                "rename": (cafe, lambda: rename(k, cafe, "Kahve", actor="host")),
            }
            for what, (house, change) in changes.items():
                step = "list_children" if what == "rename" else "update_node_metadata"
                _in_the_middle(k, step, change, lambda who=what, house=house: moderate_visitor(k, house, who, action="kick", by_actor="host"))
                self.assertTrue(k.is_actor_banned(what, house), what)
            k.close()

    def test_two_books_of_the_same_name_that_are_published_at_the_same_moment(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            world = k.bootstrap_world(egemen="host")
            library = create_library_venue(k, owner="host")["bina"]["id"]
            shelves = [k.create_node(NodeType.KLASOR, name, owner="host", parent_id=world["masa"].id).id for name in ("a", "b")]
            texts = [k.write_evrak(k.create_node(NodeType.DOSYA, "d", owner="host", parent_id=shelf).id, "siir.txt", f"Şiir {n}", owner="host")
                     for n, shelf in enumerate(shelves)]
            _in_the_middle(k, "write_evrak", lambda: publish_book(k, library, texts[0].id, actor="host"),
                           lambda: publish_book(k, library, texts[1].id, actor="host"))
            books = search_library_books(k, building_id=library, actor="host")
            self.assertEqual(sorted(read_published_book(k, book["id"], actor="host")["content"] for book in books), ["Şiir 0", "Şiir 1"])
            k.close()

    def test_whoever_was_sent_out_is_not_heard_there_any_more(self) -> None:
        """Not even in a city without strict rules, into which anybody may look."""
        for strict in (True, False):
            with self.subTest(strict=strict), tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                self.send_out_and_listen(DistraKernel(Path(tmp), strict_acl=strict), RoomRealtimeHub())

    def send_out_and_listen(self, k: DistraKernel, hub: RoomRealtimeHub) -> None:
        k.bootstrap_world(egemen="host")
        cafe = create_cafe_venue(k, owner="host")
        salon = cafe["salon"]["id"]
        for who in ("kabadayi", "elif"):
            k.join_room(salon, actor=who, actor_kind="visitor", masa_name=None)
        ways: dict[str, Callable[[], Any]] = {
            "say": lambda: hub.publish_chat(k, salon, "kabadayi", "hâlâ buradayım"),
            "shout": lambda: hub.publish_chat(k, salon, "kabadayi", "herkes duysun", mode="shout"),
            "microphone": lambda: hub.set_voice_state(k, salon, "kabadayi", mic_on=True),
            "whisper from the street": lambda: hub._require_reachable(k, "kabadayi", "elif"),  # noqa: SLF001
        }
        for way in ways.values():
            way()
        moderate_visitor(k, cafe["bina"]["id"], "kabadayi", action="kick", by_actor="host")
        for name, way in ways.items():
            with self.assertRaises((PermissionDeniedError, RealtimeRefused), msg=name):
                way()
        self.assertEqual([line["actor"] for line in hub.get_chat_history(salon)], ["kabadayi"] * 2)
        hub.publish_chat(k, salon, "elif", "nihayet")
        k.close()

    def test_strangers_do_not_learn_who_is_invited_silenced_or_sent_out(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp), strict_acl=True)
            k.bootstrap_world(egemen="host")
            house = create_cafe_venue(k, owner="host", invited_actors=["mudur", "elif"])["bina"]["id"]
            for who, action in (("geveze", "mute"), ("elif", "mute"), ("kabadayi", "kick")):
                moderate_visitor(k, house, who, action=action, by_actor="host")
            server = DistraNetServer(k, port=0)
            server.start_background()
            self.addCleanup(k.close)
            self.addCleanup(server.stop)

            def names(place: dict) -> list[list[str]]:
                return [place[key] for key in ("invited_actors", "muted_actors", "banned_actors")]
            city = DistraNetClient(f"http://127.0.0.1:{server.port}")
            self.assertEqual(names(city.public_places()[0]), [[], [], []])
            city.request_visitor_token("elif")
            self.assertEqual(names(city.public_places()[0]), [["elif"], ["elif"], []])
            arrival = city.travel_arrive(actor="elif", vehicle="otobus", target_bina="", target_oda="")
            self.assertEqual(names(arrival["places"][0]), [["elif"], ["elif"], []])
            self.assertEqual(names(list_public_places(k, actor="host")[0]), [["mudur", "elif"], ["geveze", "elif"], ["kabadayi"]])

    def test_a_second_country_does_not_hide_the_city(self) -> None:
        """Every view shows the city of the first country in which there is a land, whatever the names of the others."""
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp))
            k.bootstrap_world(ulke="turkiye", egemen="host")
            create_cafe_venue(k, owner="host", name="kahve")
            net, gui = DistraNetServer(k, port=0), DistraGUIServer(k, port=0)
            for server in (net, gui):
                server.start_background()
            self.addCleanup(k.close)
            self.addCleanup(net.stop)
            self.addCleanup(gui.stop)

            def seen() -> tuple[str, list[str], int, str, str]:
                """The country and its houses on the page, how many provinces one may build in, whose city it is, its name on the bus."""
                state = _http_json(f"http://127.0.0.1:{gui.port}/api/gui/state")[1]
                return (state["sovereignty"]["ulke"], [house["name"] for house in state["world_map"]],
                        len(building_land(k, actor="host")["lands"]), state["local_actor"],
                        DistraNetClient(f"http://127.0.0.1:{net.port}").identity()["countries"][0]["name"])
            at_first = seen()
            self.assertEqual((at_first[0], at_first[2:]), ("turkiye", (1, "host", "turkiye")))
            self.assertIn("kahve", at_first[1])
            other = k.create_node(NodeType.ULKE, "almanya", owner="elif", parent_id=None)
            self.assertEqual(seen(), at_first)
            k.create_node(NodeType.ARAZI, "ada", owner="elif", parent_id=other.id)
            self.assertEqual(seen(), at_first)
            k.delete_node(other.id)
            k.relocate_land(k.list_children(k.home_country().id, NodeType.ARAZI)[0].id, "yunanistan", owner="leyla")
            self.assertEqual(seen(), ("yunanistan", at_first[1], 1, "leyla", "yunanistan"))

    def test_travellers_read_what_the_other_city_says_and_not_how_it_was_sent(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            home, there = DistraKernel(Path(tmp) / "home"), DistraKernel(Path(tmp) / "there")
            home.bootstrap_world(egemen="alice")
            desk = there.bootstrap_world(egemen="bob")["masa"].id
            library = create_library_venue(there, owner="bob", name="kutuphane")["bina"]["id"]
            text = there.write_evrak(desk, "siir.txt", "Şiir", owner="bob")
            book = publish_book(there, library, text.id, actor="bob")["book"]["id"]
            net, gui = DistraNetServer(there, port=0), DistraGUIServer(home, port=0)
            for server, kernel in ((net, there), (gui, home)):
                server.start_background()
                self.addCleanup(kernel.close)
                self.addCleanup(server.stop)
            page = f"http://127.0.0.1:{gui.port}/api/gui"
            route = add_route(home, name="Yol", endpoint=f"http://127.0.0.1:{net.port}")["id"]
            self.assertTrue(embark_travel(home, route, actor="alice", target_bina="kutuphane")["ok"])
            self.assertEqual(_http_json(f"{page}/library/book?remote=1&actor=alice&evrak_id={book}")[1]["content"], "Şiir")
            unpublish_book(there, library, book, actor="bob")
            self.assertEqual(_http_json(f"{page}/library/book?remote=1&actor=alice&evrak_id={book}")[1],
                             {"error": "Aradığınız kitap artık rafta değil."})
            moderate_visitor(there, library, "alice", action="kick", by_actor="bob")
            refused = embark_travel(home, route, actor="alice", target_bina="kutuphane")
            self.assertEqual((refused["travel_status"], refused["error"]), ("denied", "'alice' bu mekândan yasaklı."))
            with self.assertRaisesRegex(NetworkError, r"127\.0\.0\.1.*\[HTTP 400\]: Aradığınız"):  # for logs and the command line
                visit_client(home).library_book(book)

    def test_sse_ephemeral_chat_and_webrtc_voice_isolation(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp) / "social", strict_acl=True)
            k.bootstrap_world(egemen="host")
            cafe = create_cafe_venue(k, owner="host", access="open", name="sohbet-kafe")
            room_a = cafe["salon"]["id"]
            room_b = cafe["giris"]["id"]

            k.join_room(room_a, actor="alice", actor_kind="visitor", masa_name=None)
            k.join_room(room_a, actor="charlie", actor_kind="visitor", masa_name=None)
            k.join_room(room_b, actor="dana", actor_kind="visitor", masa_name=None)

            hub = RoomRealtimeHub()
            gui = DistraGUIServer(k, port=0, realtime_hub=hub)
            srv = DistraNetServer(k, port=0, realtime_hub=hub)
            gui.start_background()
            srv.start_background()
            try:
                gui_base = f"http://127.0.0.1:{gui.port}"
                q_a = hub.subscribe(room_a)
                q_b = hub.subscribe(room_b)

                # SSE one-shot snapshot over GUI
                code, hdrs, sse_body = _http_raw(
                    f"{gui_base}/api/gui/realtime/events?room_id={room_a}&actor=alice&once=1"
                )
                self.assertEqual(code, 200)
                self.assertIn("text/event-stream", hdrs.get("Content-Type", ""))
                self.assertIn("event: snapshot", sse_body)
                self.assertIn('"recording_disabled": true', sse_body)

                # Room-isolated chat bubble & zero evrak disk persistence
                c_code, c_res = _http_json(
                    f"{gui_base}/api/gui/chat/send",
                    method="POST",
                    payload={"room_id": room_a, "actor": "alice", "text": "Selam salon!", "ttl_ms": 5000},
                )
                self.assertEqual(c_code, 200)
                self.assertEqual(c_res["event"]["text"], "Selam salon!")
                ev_a = q_a.get(timeout=1.0)
                self.assertEqual(ev_a["type"], "chat")
                self.assertTrue(q_b.empty())
                self.assertEqual(k.list_children(room_a, NodeType.EVRAK), [])

                # Voice state defaults off & never records
                v_code, v_res = _http_json(
                    f"{gui_base}/api/gui/voice/state",
                    method="POST",
                    payload={"room_id": room_a, "actor": "alice"},
                )
                self.assertEqual(v_code, 200)
                self.assertFalse(v_res["state"]["mic_on"])
                self.assertTrue(v_res["state"]["recording_disabled"])

                # Same-room WebRTC signaling
                s_code, _ = _http_json(
                    f"{gui_base}/api/gui/voice/signal",
                    method="POST",
                    payload={
                        "room_id": room_a,
                        "from_actor": "alice",
                        "to_actor": "charlie",
                        "signal_type": "offer",
                        "payload": {"sdp": "v=0...", "type": "offer"},
                    },
                )
                self.assertEqual(s_code, 200)
                p_code, p_res = _http_json(f"{gui_base}/api/gui/voice/signals?room_id={room_a}&actor=charlie")
                self.assertEqual(p_code, 200)
                self.assertEqual(len(p_res["signals"]), 1)
                self.assertEqual(p_res["signals"][0]["signal_type"], "offer")

                # Invalid signal type -> 400; cross-room peer -> 403
                bad_type, _ = _http_json(
                    f"{gui_base}/api/gui/voice/signal",
                    method="POST",
                    payload={
                        "room_id": room_a,
                        "from_actor": "alice",
                        "to_actor": "charlie",
                        "signal_type": "invalid",
                        "payload": {},
                    },
                )
                self.assertEqual(bad_type, 400)

                cross_code, _ = _http_json(
                    f"{gui_base}/api/gui/voice/signal",
                    method="POST",
                    payload={
                        "room_id": room_a,
                        "from_actor": "alice",
                        "to_actor": "dana",
                        "signal_type": "offer",
                        "payload": {"sdp": "cross"},
                    },
                )
                self.assertEqual(cross_code, 403)
            finally:
                gui.stop()
                srv.stop()

    def test_social_cafe_staff_office_and_host_moderation(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            k = DistraKernel(Path(tmp) / "cafe", strict_acl=True)
            k.bootstrap_world(egemen="host")
            hub = RoomRealtimeHub()
            gui = DistraGUIServer(k, port=0, realtime_hub=hub)
            gui.start_background()
            try:
                base = f"http://127.0.0.1:{gui.port}"
                c_code, cafe = _http_json(
                    f"{base}/api/gui/venues/cafe/create",
                    method="POST",
                    payload={
                        "name": "mahalle-kafe",
                        "title": "Mahalle Kafesi",
                        "access": "invited",
                        "invited_actors": ["guest1"],
                        "owner": "host",
                    },
                )
                self.assertEqual(c_code, 200)
                bldg_id = cafe["bina"]["id"]
                salon_id = cafe["salon"]["id"]
                staff_room_id = cafe["personel_ofisi"]["id"]

                # It comes with its furniture. Asking for it once more does not bring back what was put away.
                decor = load_decor(k.root_dir)
                self.assertIn("sandalye-ahsap", {thing["model_id"] for thing in decor[salon_id]})
                with decor_changes(k) as rooms:
                    del rooms[salon_id]
                again_code, again = _http_json(
                    f"{base}/api/gui/venues/cafe/create", method="POST",
                    payload={"name": "mahalle-kafe", "access": "invited", "invited_actors": ["guest1"], "owner": "host"},
                )
                self.assertEqual((again_code, again["bina"]["id"]), (200, bldg_id))
                self.assertNotIn(salon_id, load_decor(k.root_dir))

                # Visibility by invite/open/closed
                self.assertEqual(len(list_public_places(k, actor="guest1")), 1)
                self.assertEqual(len(list_public_places(k, actor="outsider")), 0)
                # The 3D view of the host asks for all houses, to know in which of them guests can be silenced and shown out.
                found = _http_json(f"{base}/api/gui/public/places?include_closed=1")[1]["places"]
                self.assertEqual([place["id"] for place in found], [bldg_id])

                configure_public_venue(k, bldg_id, actor="host", access="open")
                self.assertEqual(len(list_public_places(k, actor="outsider")), 1)

                # Customer enters salon, blocked from personel-ofisi
                k.join_room(salon_id, actor="guest1", actor_kind="visitor", masa_name=None)
                with self.assertRaises(PermissionDeniedError):
                    k.join_room(staff_room_id, actor="guest1", actor_kind="visitor", masa_name=None)

                # Staff grant allows barista into personel-ofisi while customer remains blocked
                g_code, _ = _http_json(
                    f"{base}/api/gui/venues/staff",
                    method="POST",
                    payload={"building_id": bldg_id, "target_actor": "barista1", "actor": "host"},
                )
                self.assertEqual(g_code, 200)
                k.join_room(staff_room_id, actor="barista1", actor_kind="human", masa_name="kasa", create_masa=True)
                with self.assertRaises(PermissionDeniedError):
                    k.require_read_access("guest1", staff_room_id)

                # Host mute blocks chat & mic-on and forces mic off
                _http_json(
                    f"{base}/api/gui/voice/state",
                    method="POST",
                    payload={"room_id": salon_id, "actor": "guest1", "mic_on": True},
                )
                m_code, _ = _http_json(
                    f"{base}/api/gui/venues/moderate",
                    method="POST",
                    payload={"building_id": bldg_id, "target_actor": "guest1", "action": "mute", "actor": "host"},
                )
                self.assertEqual(m_code, 200)
                self.assertFalse(hub.get_voice_states(salon_id)["guest1"]["mic_on"])

                muted_chat, _ = _http_json(
                    f"{base}/api/gui/chat/send",
                    method="POST",
                    payload={"room_id": salon_id, "actor": "guest1", "text": "konuşabilir miyim?"},
                )
                self.assertEqual(muted_chat, 403)

                # Host kick ends active session and blocks re-entry
                k_code, k_res = _http_json(
                    f"{base}/api/gui/venues/moderate",
                    method="POST",
                    payload={"building_id": bldg_id, "target_actor": "guest1", "action": "kick", "actor": "host"},
                )
                self.assertEqual(k_code, 200)
                self.assertIn(salon_id, k_res["kicked_rooms"])
                self.assertEqual(k.list_room_sessions(salon_id, active_only=True), [])
                with self.assertRaises(PermissionDeniedError):
                    k.join_room(salon_id, actor="guest1", actor_kind="visitor", masa_name=None)
            finally:
                gui.stop()

    def test_public_library_cross_land_search_read_only_and_unpublish(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            host_k = DistraKernel(Path(tmp) / "lib_host", strict_acl=True)
            host_k.bootstrap_world(egemen="librarian")
            pub_lib = create_library_venue(
                host_k, name="merkez-kutuphane", title="Merkez Halk Kütüphanesi", access="open", owner="librarian"
            )
            closed_lib = create_library_venue(
                host_k, name="gizli-kutuphane", title="Gizli Arşiv", access="closed", owner="librarian"
            )

            # Write private drafts onto main desk inside ozel-arsiv
            pub_arsiv_masa = host_k.get_child_by_name(pub_lib["ozel_arsiv"]["id"], "main", NodeType.MASA)
            closed_arsiv_masa = host_k.get_child_by_name(closed_lib["ozel_arsiv"]["id"], "main", NodeType.MASA)
            assert pub_arsiv_masa is not None and closed_arsiv_masa is not None
            draft = host_k.write_evrak(
                pub_arsiv_masa.id,
                "anadolu-tarihi.txt",
                "Anadolu uygarlıkları tarihi — Bölüm 1.",
                owner="librarian",
            )
            secret_draft = host_k.write_evrak(
                closed_arsiv_masa.id,
                "sakli.txt",
                "Gizli kitap metni.",
                owner="librarian",
            )
            publish_book(
                host_k,
                closed_lib["bina"]["id"],
                secret_draft.id,
                actor="librarian",
                title="Gizli Eser",
                author="Bilinmeyen",
                subject="gizli",
            )

            srv = DistraNetServer(host_k, port=0)
            srv.start_background()
            reader_k = DistraKernel(Path(tmp) / "reader", strict_acl=True)
            reader_k.bootstrap_world(egemen="reader")
            reader_gui = DistraGUIServer(reader_k, port=0)
            reader_gui.start_background()
            try:
                net_base = f"http://127.0.0.1:{srv.port}"
                gui_base = f"http://127.0.0.1:{reader_gui.port}"
                client = DistraNetClient(net_base)

                # Before publishing -> zero open books; closed library never leaked
                self.assertEqual(client.library_books(actor="reader"), [])

                # Publish book from ozel-arsiv onto yayin-raflari
                pub_res = publish_book(
                    host_k,
                    pub_lib["bina"]["id"],
                    draft.id,
                    actor="librarian",
                    title="Anadolu Tarihi",
                    author="Prof. Yılmaz",
                    subject="tarih",
                )
                pub_book_id = pub_res["book"]["id"]

                # Cross-land search via Land A's GUI -> discovers only open library published copy
                s_code, s_res = _http_json(
                    f"{gui_base}/api/gui/library/books?endpoint={urllib.parse.quote(net_base)}&q=Anadolu&subject=tarih&actor=reader"
                )
                self.assertEqual(s_code, 200)
                self.assertEqual(len(s_res["books"]), 1)
                self.assertEqual(s_res["books"][0]["title"], "Anadolu Tarihi")
                self.assertEqual(s_res["books"][0]["author"], "Prof. Yılmaz")
                self.assertTrue(s_res["books"][0]["read_only"])
                self.assertNotIn("source_evrak_id", s_res["books"][0])

                # Reader reads published book via cross-land token
                client.request_visitor_token("reader", target_building_id=pub_lib["bina"]["id"])
                book_data = client.library_book(pub_book_id)
                self.assertEqual(book_data["content"], "Anadolu uygarlıkları tarihi — Bölüm 1.")
                self.assertTrue(book_data["read_only"])

                # Reader cannot read private archive draft or mutate published book (403)
                with self.assertRaises(NetworkError) as ctx_arch:
                    client.read_evrak(host_k.format_path(draft.id))
                self.assertEqual(ctx_arch.exception.status_code, 403)

                with self.assertRaises(PermissionDeniedError):
                    host_k.write_evrak(
                        pub_lib["yayinlar"]["id"],
                        pub_res["book"]["name"],
                        "tahrif!",
                        owner="reader",
                    )

                # Unpublish removes shelf copy while private ozel-arsiv draft stays intact
                unpub_res = unpublish_book(host_k, pub_lib["bina"]["id"], pub_book_id, actor="librarian")
                self.assertTrue(unpub_res["unpublished"])
                self.assertEqual(client.library_books(actor="reader"), [])
                self.assertEqual(host_k.read_evrak(draft.id), "Anadolu uygarlıkları tarihi — Bölüm 1.")
            finally:
                reader_gui.stop()
                srv.stop()


if __name__ == "__main__":
    unittest.main()
