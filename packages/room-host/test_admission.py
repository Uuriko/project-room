"""Concurrent admission and restart delivery are specific startup regressions."""

import json
import runpy
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

host = runpy.run_path(str(Path(__file__).with_name("spike-turn.py")))
ask = {
    "workItemId": "phase0-test",
    "requestEventId": "test-event",
    "goal": "Inspect diff",
}


class AdmissionTest(unittest.TestCase):
    def test_concurrent_wakes_and_lost_delivery(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            db_file = directory / "admissions.sqlite"
            barrier = threading.Barrier(2)

            def contend():
                with sqlite3.connect(db_file) as connection:
                    barrier.wait(timeout=5)
                    return host["admit"](connection, ask)

            with ThreadPoolExecutor(2) as pool:
                calls = [pool.submit(contend) for _ in range(2)]
                winners = [future.result() for future in calls]
            self.assertCountEqual(winners, [(True, None), (False, None)])
            result = {"diff": "example diff", "receipt": {"providerAttempts": 1}}
            with sqlite3.connect(db_file) as connection:
                host["save_and_deliver"](
                    connection, directory, ask["workItemId"], result, True
                )
            self.assertFalse((directory / "result.diff").exists())
            with sqlite3.connect(db_file) as connection:
                self.assertEqual(host["admit"](connection, ask), (False, result))
                host["deliver"](directory, result)
                with self.assertRaisesRegex(ValueError, "differs"):
                    host["admit"](connection, {**ask, "goal": "Changed"})
            self.assertEqual((directory / "result.diff").read_text(), "example diff")
            self.assertEqual(
                json.loads((directory / "host-receipt.json").read_text()),
                result["receipt"],
            )


if __name__ == "__main__":
    unittest.main()
