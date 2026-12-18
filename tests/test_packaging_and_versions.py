from __future__ import annotations

import re
import sys
import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import distra
from distra import mcp_server


class TestPackagingAndVersionSync(unittest.TestCase):
    def test_version_sync_across_package_and_mcp(self) -> None:
        pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
        pkg_version = pyproject["project"]["version"]
        self.assertEqual(pkg_version, distra.__version__)
        self.assertEqual(pkg_version, mcp_server.SERVER_VERSION)

    def test_security_changelog_and_docs_version_sync(self) -> None:
        ver = distra.__version__
        major_minor = ".".join(ver.split(".")[:2])

        sec = (ROOT / "SECURITY.md").read_text(encoding="utf-8")
        self.assertIn(f"`{major_minor}.x`", sec)
        self.assertIn(f"`< {major_minor}.0`", sec)

        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertIn(f"## [{ver}]", changelog)

        docs_html = (ROOT / "docs" / "index.html").read_text(encoding="utf-8")
        self.assertNotIn("0.3.0-alpha", docs_html)
        self.assertIn(ver, docs_html)

    def test_web_assets_exist_and_match_setuptools_package_data(self) -> None:
        pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
        patterns = pyproject["tool"]["setuptools"]["package-data"]["distra"]

        distra_dir = ROOT / "distra"
        index_html = (distra_dir / "web" / "index.html").read_text(encoding="utf-8")
        referenced = re.findall(r'(?:href|src)="/web/([^"]+)"', index_html)
        self.assertGreaterEqual(len(referenced), 6)

        required_rel_files = ["three.min.js", "web/index.html"] + [f"web/{rel}" for rel in referenced]
        packaged = {asset for pattern in patterns for asset in distra_dir.glob(pattern)}
        nested = sorted((distra_dir / "web/js/world3d").glob("*.js"))
        self.assertTrue(nested, "Expected nested world3d JavaScript assets")
        required = [distra_dir / rel for rel in required_rel_files] + nested
        for asset in required:
            self.assertTrue(asset.is_file(), f"Missing packaged asset: {asset}")
            self.assertTrue(asset in packaged, f"{asset} not matched by [tool.setuptools.package-data]: {patterns}")


if __name__ == "__main__":
    unittest.main()
