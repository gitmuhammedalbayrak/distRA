import tempfile
import unittest
from contextlib import closing
from types import SimpleNamespace

from distra import apps
from distra.kernel import DistraKernel, PermissionDeniedError


class AppsTests(unittest.TestCase):
    def setUp(self):
        self.entries = []
        self.original = apps._entries
        apps._entries = lambda: self.entries

    def tearDown(self):
        apps._entries = self.original

    def test_list_does_not_load(self):
        self.entries = [SimpleNamespace(name="demo", load=lambda: self.fail("loaded"))]
        self.assertEqual(apps.list_apps(), ["demo"])

    def test_context_checks_real_permissions_even_in_permissive_cli(self):
        with tempfile.TemporaryDirectory() as tmp, closing(DistraKernel(tmp)) as kernel:
            desk = kernel.bootstrap_world(egemen="ali")["masa"]
            doc = kernel.write_evrak(desk.id, "note", "first", owner="ali")
            guest = apps.AppContext(kernel, "guest")
            with self.assertRaises(PermissionDeniedError):
                guest.read_document(doc.id)
            with self.assertRaises(PermissionDeniedError):
                guest.write_document(doc.id, "changed")
            owner = apps.AppContext(kernel, "ali")
            self.assertEqual(owner.read_document(doc.id), "first")
            owner.write_document(doc.id, "second")
            self.assertEqual(owner.read_document(doc.id), "second")
            with self.assertRaises(apps.AppError):
                owner.write_document(desk.id, "invalid target")

    def test_rejects_bad_and_ambiguous(self):
        ep = SimpleNamespace(name="x", load=lambda: lambda *_: {})
        self.entries = [ep, ep]
        with self.assertRaisesRegex(apps.AppError, "ambiguous"):
            apps.run_app(None, actor="a", name="x", payload={})
        with self.assertRaisesRegex(apps.AppError, "JSON"):
            apps.run_app(None, actor="a", name="x", payload={"x": object()})

    def test_invokes_handler_and_wraps_exception(self):
        ep = SimpleNamespace(name="x", load=lambda: SimpleNamespace(run=lambda ctx, p: {"actor": ctx.actor, **p}))
        self.entries = [ep]
        self.assertEqual(apps.run_app(None, actor="a", name="x", payload={"ok": True}), {"actor": "a", "ok": True})
        self.entries = [SimpleNamespace(name="x", load=lambda: lambda *_: 1 / 0)]
        with self.assertRaisesRegex(apps.AppError, "app failed"):
            apps.run_app(None, actor="a", name="x", payload={})


if __name__ == "__main__":
    unittest.main()
