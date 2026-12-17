from __future__ import annotations

import unittest
from unittest.mock import patch

from distra.kernel import KernelError
from distra.reports import list_reports, run_report


class FakeEntryPoint:
    def __init__(self, name, value=None, error=None):
        self.name, self.value, self.error = name, value, error
        self.loaded = False

    def load(self):
        self.loaded = True
        if self.error:
            raise self.error
        return self.value


class ReportTests(unittest.TestCase):
    def test_listing_does_not_load_plugins(self):
        plugin = FakeEntryPoint("example", lambda data: data)
        with patch("distra.reports.entry_points", return_value=[plugin]):
            self.assertEqual(list_reports(), ["example", "workload"])
        self.assertFalse(plugin.loaded)

    def test_workload_summary(self):
        data = {"rooms": [{"tasks": [{"assignee": "Ada"}, {"assignee": "Ada"}, {"assignee": ""}]}]}
        self.assertEqual(run_report("workload", data), {
            "tasks_by_assignee": {"(unassigned)": 1, "Ada": 2}, "total_tasks": 3,
        })

    def test_plugin_run_and_unique_name_validation(self):
        plugin = FakeEntryPoint("example", lambda data: {"got": data["x"]})
        with patch("distra.reports.entry_points", return_value=[plugin]):
            self.assertEqual(run_report("example", {"x": 4}), {"got": 4})
        with patch("distra.reports.entry_points", return_value=[plugin, plugin]):
            with self.assertRaises(KernelError):
                run_report("example", {})

    def test_bad_output_and_plugin_error(self):
        with patch("distra.reports.entry_points", return_value=[FakeEntryPoint("bad", lambda _: object())]):
            with self.assertRaises(KernelError):
                run_report("bad", {})
        with patch("distra.reports.entry_points", return_value=[FakeEntryPoint("err", error=RuntimeError())]):
            with self.assertRaises(KernelError):
                run_report("err", {})


if __name__ == "__main__":
    unittest.main()
