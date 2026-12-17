import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from distra.directory import directory
from distra.kernel import DistraKernel
from distra.network import DistraNetServer, NetworkError
from distra.public_spaces import create_cafe_venue
from distra.travel import add_route


class DirectoryTests(unittest.TestCase):
    def setUp(self) -> None:
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.local = DistraKernel(root / "local", strict_acl=True)
        self.addCleanup(self.local.close)
        self.local.bootstrap_world(egemen="local")
        self.remote = DistraKernel(root / "remote", strict_acl=True)
        self.addCleanup(self.remote.close)
        self.remote.bootstrap_world(egemen="host")

    def test_two_nodes_visibility_and_no_visit(self):
        create_cafe_venue(self.remote, owner="host", name="cafe", title="Cafe", description="hidden")
        create_cafe_venue(self.remote, owner="host", name="club", access="invited", invited_actors=["guest"])
        create_cafe_venue(self.remote, owner="host", name="closed", access="closed")
        server = DistraNetServer(self.remote, port=0)
        server.start_background()
        self.addCleanup(server.stop)
        add_route(self.local, name="Neighbor", endpoint=f"http://127.0.0.1:{server.port}")
        entry, = directory(self.local, actor="outsider")
        self.assertEqual(entry["status"], "online")
        place, = entry["places"]
        self.assertEqual(set(place), {"id", "name", "title", "kind", "access"})
        self.assertEqual(place["name"], "cafe")
        self.assertNotIn("hidden", json.dumps(entry))
        invited, = directory(self.local, actor="guest")
        self.assertEqual({p["name"] for p in invited["places"]}, {"cafe", "club"})
        self.assertEqual(self.remote.list_live_presence(), {})
        self.assertFalse((self.local.root_dir / "travel_state.json").exists())

    def test_independent_failures_and_no_credentials(self):
        with patch("distra.directory.DistraNetClient") as client:
            self.assertEqual(directory(self.local, actor="guest"), [])
            client.assert_not_called()
            add_route(self.local, name="Bad", endpoint="http://user:secret@localhost")
            add_route(self.local, name="Down", endpoint="http://down")
            add_route(self.local, name="Good", endpoint="http://up")
            client.return_value.public_places.side_effect = NetworkError("secret")
            good = Mock()
            good.public_places.return_value = []
            client.side_effect = lambda endpoint, timeout: good if endpoint == "http://up" else client.return_value
            entries = directory(self.local, actor="guest")
            self.assertEqual([e["status"] for e in entries], ["unavailable", "unavailable", "online"])
            self.assertEqual(client.call_count, 2)
            good.public_places.assert_called_once_with(actor="guest")
            self.assertNotIn("secret", json.dumps(entries))
