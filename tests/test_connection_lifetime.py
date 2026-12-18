import gc
import sqlite3
import tempfile
import unittest
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from distra.kernel import DistraKernel


class ConnectionLifetimeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def assert_closed(self, conn: sqlite3.Connection) -> None:
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

    def test_worker_reuses_reopens_and_releases(self) -> None:
        kernel = DistraKernel(self.root)
        self.addCleanup(kernel.close)
        main = kernel._get_conn()
        with ThreadPoolExecutor(max_workers=1) as pool:
            worker = pool.submit(kernel._get_conn).result()
            self.assertIsNot(main, worker)
            self.assertIs(worker, pool.submit(kernel._get_conn).result())
            self.assertEqual(kernel.open_connection_count, 2)
            kernel.close()
            kernel.close()
            self.assert_closed(main)
            self.assert_closed(worker)
            reopened = pool.submit(kernel._get_conn).result()
            self.assertIsNot(worker, reopened)
            self.assertEqual(kernel.open_connection_count, 1)
        self.assert_closed(reopened)
        self.assertEqual(kernel.open_connection_count, 0)

    def test_failed_setup_closes_before_traceback_is_released(self) -> None:
        (self.root / "registry.db").write_bytes(b"invalid database" * 100)
        connect = sqlite3.connect
        connections = []

        def capture(*args, **kwargs):
            conn = connect(*args, **kwargs)
            connections.append(conn)
            return conn

        with patch("distra.kernel.sqlite3.connect", side_effect=capture):
            try:
                DistraKernel(self.root)
            except sqlite3.DatabaseError:
                self.assert_closed(connections[0])
            else:
                self.fail("Invalid registry accepted")

    def test_kernel_cycle_releases_without_resource_warning(self) -> None:
        gc.collect()
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", ResourceWarning)
            kernel = DistraKernel(self.root)
            kernel.callback = kernel.close
            del kernel
            gc.collect()
        self.assertEqual([str(w.message) for w in caught if issubclass(w.category, ResourceWarning)], [])
