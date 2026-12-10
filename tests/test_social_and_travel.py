from __future__ import annotations

import json
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra.gui import DistraGUIServer
from distra.kernel import DistraKernel, PermissionDeniedError
from distra.network import DistraNetClient, DistraNetServer, NetworkAuth, NetworkError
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
from distra.realtime import RoomRealtimeHub
from distra.travel import add_route, embark_travel, get_travel_state, return_from_travel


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

                # Visibility by invite/open/closed
                self.assertEqual(len(list_public_places(k, actor="guest1")), 1)
                self.assertEqual(len(list_public_places(k, actor="outsider")), 0)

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
