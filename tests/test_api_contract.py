"""#42: contract tests for the stable surfaces (docs/API.md).

The snapshot in tests/contracts/stable_api.json is the 1.0 freeze. A stable surface may grow
(new endpoints, tools, commands, flags, optional parameters) but nothing in the snapshot may
disappear, and an MCP tool may not gain a new required parameter.

Run `python -m tests.test_api_contract --update` only for a deliberate, documented change.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from distra import mcp_server, paper, shell  # noqa: E402
from distra.kernel import DistraKernel  # noqa: E402
from distra.network import DistraNetServer  # noqa: E402

SNAPSHOT = ROOT / "tests" / "contracts" / "stable_api.json"
API_DOC = ROOT / "docs" / "API.md"


def current_surfaces() -> dict[str, Any]:
    src = (ROOT / "distra" / "network.py").read_text(encoding="utf-8")
    get_part = src[src.index("def do_GET"):src.index("def do_POST")]
    post_part = src[src.index("def do_POST"):src.index("class DistraNetServer")]
    routes = sorted({("GET", p) for p in re.findall(r'req_path == "(/api/v1/[^"]+)"', get_part)}
                    | {("POST", p) for p in re.findall(r'self\.path == "(/api/v1/[^"]+)"', post_part)})
    tools = {t["name"]: {"required": sorted(t["inputSchema"].get("required", [])),
                         "properties": sorted(t["inputSchema"].get("properties", {}))} for t in mcp_server.TOOLS}
    parser = shell.build_parser()
    sub = next(a for a in parser._actions if isinstance(a, argparse._SubParsersAction))  # noqa: SLF001
    cli: dict[str, list[str]] = {
        "global": sorted(o for a in parser._actions for o in a.option_strings if o not in ("-h", "--help"))}  # noqa: SLF001
    for name, sp in sub.choices.items():
        acts = sp._actions  # noqa: SLF001
        cli[name] = sorted(o for a in acts for o in a.option_strings if o not in ("-h", "--help")) + sorted(
            f"<{a.dest}>" for a in acts
            if not a.option_strings and not isinstance(a, argparse._SubParsersAction) and a.dest != "help")  # noqa: SLF001
    return {"version": 1, "api_v1": [{"method": m, "path": p} for m, p in routes], "mcp_tools": tools, "cli": cli,
            "paper_schema": paper.PAPER_SCHEMA}


class ContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.frozen = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
        cls.now = current_surfaces()
        cls.doc = API_DOC.read_text(encoding="utf-8")

    def test_api_v1_endpoints_are_not_removed(self) -> None:
        now = {(r["method"], r["path"]) for r in self.now["api_v1"]}
        for r in self.frozen["api_v1"]:
            self.assertIn((r["method"], r["path"]), now, f"stable endpoint removed: {r}")

    def test_mcp_tools_keep_names_and_parameters(self) -> None:
        for name, spec in self.frozen["mcp_tools"].items():
            self.assertIn(name, self.now["mcp_tools"], f"stable MCP tool removed: {name}")
            cur = self.now["mcp_tools"][name]
            self.assertTrue(set(spec["properties"]) <= set(cur["properties"]), f"{name}: parameter removed")
            self.assertTrue(set(cur["required"]) <= set(spec["required"]), f"{name}: new required parameter")

    def test_cli_commands_and_flags_are_not_removed(self) -> None:
        for cmd, flags in self.frozen["cli"].items():
            self.assertIn(cmd, self.now["cli"], f"stable CLI command removed: {cmd}")
            self.assertTrue(set(flags) <= set(self.now["cli"][cmd]), f"{cmd}: flag removed")

    def test_paper_schema_name_is_frozen(self) -> None:
        self.assertEqual(self.now["paper_schema"], self.frozen["paper_schema"])

    def test_api_doc_lists_every_stable_surface(self) -> None:
        for r in self.now["api_v1"]:
            self.assertIn(f"| {r['method']} | `{r['path']}` |", self.doc, f"undocumented endpoint {r}")
        for name in self.now["mcp_tools"]:
            self.assertIn(f"`{name}`", self.doc, f"undocumented MCP tool {name}")
        for cmd in self.now["cli"]:
            if cmd != "global":
                self.assertIn(f"`{cmd}`", self.doc, f"undocumented CLI command {cmd}")
        self.assertIn("`/api/gui/*` is internal", self.doc)
        self.assertIn("Deprecation", self.doc)

    def test_snapshot_is_current(self) -> None:
        """Additions must be recorded too, so the next release freezes them."""
        self.assertEqual(self.now, self.frozen, "stable surface changed: update docs/API.md and run "
                                                "`python -m tests.test_api_contract --update`")


class LiveContractTests(unittest.TestCase):
    """Behaviour of /api/v1 that clients depend on: response keys and the error format."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.kernel = DistraKernel(Path(self.tmp.name))
        self.kernel.bootstrap_world(egemen="ali")
        self.srv = DistraNetServer(self.kernel, host="127.0.0.1", port=0)
        self.srv.start_background()
        self.base = f"http://127.0.0.1:{self.srv.port}"

    def tearDown(self) -> None:
        self.srv.stop()
        self.kernel.close()
        self.tmp.cleanup()

    def get(self, path: str) -> tuple[int, dict[str, Any]]:
        try:
            with urllib.request.urlopen(self.base + path, timeout=10) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_identity_shape(self) -> None:
        code, body = self.get("/api/v1/identity")
        self.assertEqual(code, 200)
        self.assertTrue({"countries", "lands", "strict_acl"} <= set(body))
        self.assertTrue({"id", "name", "node_type"} <= set(body["countries"][0]))

    def test_listing_and_places_shape(self) -> None:
        code, body = self.get("/api/v1/ls?path=/")
        self.assertEqual(code, 200)
        self.assertIn("items", body)
        code, body = self.get("/api/v1/public/places")
        self.assertEqual(code, 200)
        self.assertIn("places", body)

    def test_error_format(self) -> None:
        code, body = self.get("/api/v1/does-not-exist")
        self.assertEqual(code, 404)
        self.assertEqual(set(body), {"error"})
        code, body = self.get("/api/v1/ls?path=/yok/boyle/bir/yer")
        self.assertIn(code, (400, 404))
        self.assertIn("error", body)

    def test_health(self) -> None:
        code, body = self.get("/healthz")
        self.assertEqual(code, 200)
        self.assertIn("status", body)


if __name__ == "__main__":
    if "--update" in sys.argv:
        SNAPSHOT.write_text(json.dumps(current_surfaces(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"updated {SNAPSHOT}")
    else:
        unittest.main()
