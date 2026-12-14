"""v0.9.0 quality fixes found by the new lint/type checks (#45)."""

from __future__ import annotations

import unittest

from distra.network import NetworkAuthError


class TypeCheckRegressionTests(unittest.TestCase):
    def test_network_auth_error_has_status_code(self) -> None:
        # travel.embark_travel reports exc.status_code for denied visits; it used to raise AttributeError.
        self.assertEqual(NetworkAuthError("x").status_code, 401)


if __name__ == "__main__":
    unittest.main()
