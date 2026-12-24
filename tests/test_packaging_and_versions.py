from __future__ import annotations

import glob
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

        # As setuptools expands them: names that begin with a dot are left out.
        packaged = {Path(name).as_posix() for pattern in patterns
                    for name in glob.glob(pattern, root_dir=distra_dir, recursive=True)}
        on_disk = {path.relative_to(distra_dir).as_posix() for path in (distra_dir / "web").rglob("*") if path.is_file()}
        self.assertTrue([name for name in on_disk if name.startswith("web/js/world3d/")])
        self.assertTrue([name for name in on_disk if name.startswith("web/assets/")])
        self.assertLessEqual({"three.min.js", *(f"web/{name}" for name in referenced)}, packaged)
        self.assertEqual(sorted(on_disk - packaged), [], f"not matched by [tool.setuptools.package-data]: {patterns}")


if __name__ == "__main__":
    unittest.main()
