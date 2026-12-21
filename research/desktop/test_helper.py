import copy
import hashlib
import http.client
import json
import os
import stat
import sys
from pathlib import Path
import tempfile
import threading
import time
import unittest
import uuid
from unittest.mock import patch

from archive import Archive, digest, encode
from controller import Controller
from engine import execute
from server import Service, Server
from test_engine import fixture


class ArchiveTests(unittest.TestCase):
    def test_legacy_bootstrap_annotation_keeps_captured_inputs_and_valid_export_hash(self):
        from analytics import monte_carlo
        request = fixture()
        request["source"] = request["source"].replace("zt.Strategy(i == 0, i == 2)", "zt.Strategy((i == 0) | (i == 2), (i == 1) | (i == 3))")
        original = execute(request)
        self.assertEqual(len(original["trades"]), 2)
        self.archive.save_result(original)
        changed = self.archive.save_monte_carlo(original["id"], monte_carlo(original, 100, 42))
        for key in ("source", "sourceHash", "inputHash", "config", "dataset", "params", "trades", "equity"):
            self.assertEqual(changed[key], original[key])
        Archive.validate_result(changed)
        self.assertEqual(changed["resultHash"], original["resultHash"])
        other = Archive(Path(self.temp.name) / "legacy-import.sqlite3")
        other.save_result(json.loads(encode(changed)))
        self.assertEqual(other.result(changed["id"]), changed)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "archive.sqlite3"
        self.archive = Archive(self.path)

    def tearDown(self):
        self.temp.cleanup()

    def test_script_revisions_conflicts_and_delete_preservation(self):
        a = self.archive.save_script({"name": "Example", "source": "first"})
        b = self.archive.save_script({**a, "source": "second"})
        self.assertEqual(b["revision"], 2)
        with self.assertRaisesRegex(ValueError, "changed"):
            self.archive.save_script(a)
        self.archive.delete_script(a["id"])
        self.assertEqual(len(self.archive.revisions(a["id"])), 2)
        self.assertEqual(self.archive.scripts(), [])
        self.assertEqual(self.archive.save_script({**b, "source": "restored"})["revision"], 3)

    def test_artifact_migration_revisions_and_indicator_evaluation_are_additive(self):
        script = self.archive.save_script({"name": "Strategy", "source": "first"})
        reopened = Archive(self.path)
        migrated = {item["id"]: item for item in reopened.artifacts()}
        self.assertEqual(migrated[script["id"]]["kind"], "strategy")
        indicator = reopened.save_artifact({"kind": "indicator", "name": "EMA", "description": "Example", "source": "def calculate(data, params): pass", "metadata": {"outputs": ["ema"]}})
        indicator = reopened.save_artifact({**indicator, "source": indicator["source"] + "\n"})
        self.assertEqual(indicator["revision"], 2)
        self.assertEqual(len(reopened.artifact_revisions(indicator["id"])), 2)
        result = {"version": 1, "kind": "indicator_evaluation", "id": "evaluation", "createdAt": 1, "artifact": {"id": indicator["id"], "revision": 2, "name": "EMA"}, "sourceHash": hashlib.sha256(indicator["source"].encode()).hexdigest(), "datasetHash": "d" * 64, "inputHash": "i" * 64, "outputs": {"ema": {"plot": "line", "points": []}}, "diagnostics": [], "logs": [], "engine": {}}
        result["resultHash"] = digest(result)
        reopened.save_indicator_evaluation(result, "job")
        self.assertEqual(reopened.indicator_evaluation("evaluation"), result)
        self.assertEqual(reopened.get_job("job")["resultKind"], "indicator")

    def test_result_reopens_offline_export_roundtrip_and_exact_source(self):
        request = fixture()
        request["dataset"]["retrievedAt"] = int(time.time() * 1000)
        result = execute(request)
        self.archive.save_result(result)
        reopened = Archive(self.path).result(result["id"])
        self.assertEqual(result, reopened)
        manifest = {k: result["dataset"][k] for k in ("provider", "product", "symbol", "timeframe", "from", "to")}
        self.assertEqual(self.archive.find_dataset(manifest), result["dataset"])
        self.assertIsNone(self.archive.find_dataset({**manifest, "from": manifest["from"] + 3600000}))
        other = Archive(Path(self.temp.name) / "import.sqlite3")
        other.save_result(json.loads(encode(reopened)))
        self.assertEqual(other.result(result["id"]), result)
        altered = copy.deepcopy(result)
        altered["dataset"]["retrievedAt"] -= 1
        with self.assertRaisesRegex(ValueError, "input hash mismatch"):
            other.validate_result(altered)
        corrupted = copy.deepcopy(result)
        corrupted["source"] += "\n# changed"
        with self.assertRaisesRegex(ValueError, "Source hash"):
            other.save_result(corrupted)

    def test_retrieval_metadata_is_optional_but_validated(self):
        self.archive.validate_result(execute(fixture()))
        for timestamp in (True, "unknown", -1, int(time.time() * 1000) + 120_000):
            request = fixture()
            request["dataset"]["retrievedAt"] = timestamp
            with self.assertRaisesRegex(ValueError, "retrieval timestamp"):
                execute(request)

    def test_interrupted_transaction_rolls_back(self):
        with self.assertRaises(RuntimeError):
            with self.archive.connect() as db:
                db.execute("INSERT INTO scripts VALUES('x','draft','source',1,0)")
                raise RuntimeError("simulated interrupted write")
        self.assertEqual(self.archive.scripts(), [])

    def test_restart_marks_unfinished_jobs_failed(self):
        self.archive.save_job({"id": "interrupted", "stage": "saving_result"})
        self.archive.recover_jobs()
        self.assertEqual(self.archive.get_job("interrupted")["stage"], "failed")

    def test_legacy_import_is_non_destructive_and_incomplete(self):
        old = {"language": "EasyLanguage", "source": "Buy next bar at market", "randomHash": "old"}
        self.assertEqual(self.archive.import_legacy(old)["status"], "incomplete")
        self.archive.import_legacy(old)
        self.assertEqual(len(self.archive.legacy()), 1)
        self.assertEqual(self.archive.legacy()[0]["payload"], old)


class InterpreterTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "Windows redirector policy")
    def test_venv_is_rejected_before_creating_jobs(self):
        with tempfile.TemporaryDirectory() as folder, patch("sys.prefix", sys.base_prefix + "-venv"):
            root = Path(folder) / "jobs"
            with self.assertRaisesRegex(RuntimeError, "out/research-runtime/python.exe"):
                Controller(None, root)
            self.assertFalse(root.exists())


class APITests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.service = Service(self.temp.name)
        self.server = Server(("127.0.0.1", 0), self.service)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = "https://zterminal.dpdns.org"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def request(self, method, path, body=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        defaults = {"Origin": self.origin, "Content-Type": "application/json"}
        defaults.update(headers)
        connection.request(method, path, encode(body) if body is not None else None, defaults)
        response = connection.getresponse()
        raw = response.read()
        connection.close()
        return response.status, json.loads(raw) if raw else None

    def test_origin_host_auth_and_pairing(self):
        self.assertEqual(self.request("GET", "/v1/capabilities")[0], 200)
        self.assertEqual(self.request("GET", "/v1/scripts")[0], 403)
        self.assertEqual(self.request("GET", "/v1/capabilities", Origin="https://attacker.example")[0], 403)

    @unittest.skipIf(os.name == "nt", "POSIX file permissions")
    def test_posix_helper_root_and_pairing_permissions(self):
        root = Path(self.temp.name) / "shared-root"
        root.mkdir()
        os.chmod(root, 0o755)
        tmp = root / "pairing.tmp"
        tmp.write_text("stale", encoding="utf-8")
        os.chmod(tmp, 0o644)
        service = Service(root)
        service.publish()
        self.assertEqual(stat.S_IMODE(root.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((root / "pairing.json").stat().st_mode), 0o600)
        self.assertEqual(self.request("GET", "/v1/capabilities", Host="attacker.example")[0], 403)
        status, paired = self.request("POST", "/v1/pair", {"code": self.service.code})
        self.assertEqual(status, 200)
        auth = {"Authorization": "Bearer " + paired["token"]}
        self.assertEqual(self.request("GET", "/v1/scripts", **auth)[0], 200)
        self.assertEqual(self.request("GET", "/v1/scripts", Origin="http://127.0.0.1:3100", **auth)[0], 403)
        self.assertEqual(self.request("POST", "/v1/pair", {"code": self.service.code})[0], 403)
        restarted = Service(self.temp.name)
        self.assertTrue(restarted.authorized(self.origin, auth["Authorization"]))

    def test_pairing_attempt_limit_and_non_json_rejected(self):
        for _ in range(5):
            self.assertEqual(self.request("POST", "/v1/pair", {"code": "wrong"})[0], 403)
        self.assertEqual(self.request("POST", "/v1/pair", {"code": self.service.code})[0], 403)
        self.assertEqual(self.request("POST", "/v1/pair", {"code": "x"}, **{"Content-Type": "text/plain"})[0], 400)

    def test_expiry_consumption_rotation_and_status(self):
        self.service.publish()
        self.service.expires = time.monotonic() - 1
        self.assertEqual(self.request("POST", "/v1/pair", {"code": self.service.code})[0], 403)
        self.service.new_code()
        status, paired = self.request("POST", "/v1/pair", {"code": self.service.code})
        self.assertEqual(status, 200)
        pair = json.loads((Path(self.temp.name) / "pairing.json").read_text())
        self.assertTrue(pair["consumed"])
        self.assertGreater(pair["lastSeen"], 0)
        self.assertEqual(self.request("POST", "/v1/pair", {"code": self.service.code})[0], 403)
        self.service.new_code()
        self.assertTrue(self.service.authorized(self.origin, "Bearer " + paired["token"]))
        pair = json.loads((Path(self.temp.name) / "pairing.json").read_text())
        self.assertFalse(pair["consumed"])
        self.assertFalse(pair["locked"])

    def test_failed_bind_does_not_replace_pairing_metadata(self):
        self.service.publish()
        path = Path(self.temp.name) / "pairing.json"
        before = path.read_bytes()
        with self.assertRaises(OSError):
            Server(self.server.server_address, None)
        self.assertEqual(path.read_bytes(), before)


class ProcessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shared = tempfile.TemporaryDirectory()

    @classmethod
    def tearDownClass(cls):
        cls.shared.cleanup()

    def setUp(self):
        name = str(uuid.uuid4())
        self.archive = Archive(Path(self.shared.name) / (name + ".sqlite3"))
        self.controller = Controller(self.archive, Path(self.shared.name) / ("jobs-" + name), timeout=180)

    def tearDown(self):
        if self.controller.active:
            self.controller.cancel(self.controller.active["id"])
            deadline = time.monotonic() + 10
            while self.controller.active and time.monotonic() < deadline:
                time.sleep(.05)

    def wait(self, job):
        deadline = time.monotonic() + 190
        while time.monotonic() < deadline:
            status = self.controller.status(job["id"])
            if status["stage"] in ("complete", "failed", "cancelled"):
                return status
            time.sleep(.05)
        self.fail("Helper job did not terminate")

    def test_real_child_runs_and_snapshots_input(self):
        request = fixture()
        expected = request["source"]
        job = self.controller.create(request)
        request["source"] = "invalid changed source"
        status = self.wait(job)
        self.assertEqual(status["stage"], "complete", status)
        self.assertEqual(self.archive.result(status["resultId"])["source"], expected)

    def test_indicator_job_archives_revision_and_reuses_exact_cache_key(self):
        source = "import zterminal as zt\ndef calculate(data, params):\n    return {'ema': zt.ema(data.close, 2)}\n"
        artifact = self.archive.save_artifact({"kind": "indicator", "name": "EMA", "source": source})
        request = fixture(source)
        request.update(operation="indicator", artifact={"id": artifact["id"], "kind": "indicator", "revision": artifact["revision"], "name": artifact["name"]}, outputs={"ema": {"plot": "line"}})
        first = self.controller.create(request)
        first_status = self.wait(first)
        self.assertEqual(first_status["stage"], "complete", first_status)
        result = self.archive.indicator_evaluation(first_status["resultId"])
        self.assertEqual(result["datasetHash"], request["dataset"]["hash"])
        cached = self.controller.create(request)
        self.assertEqual(cached["stage"], "complete")
        self.assertEqual(cached["resultId"], result["id"])

    def test_completed_job_allows_immediate_next_run(self):
        first = self.controller.create(fixture())
        first_status = self.wait(first)
        self.assertEqual(first_status["stage"], "complete", first_status)
        second = self.controller.create(fixture())
        second_status = self.wait(second)
        self.assertEqual(second_status["stage"], "complete", second_status)

    def test_status_read_sharing_violation_keeps_job_running(self):
        read_text = Path.read_text
        injected = []
        def read(path, *args, **kwargs):
            if path.name == "status.json" and not injected:
                injected.append(True)
                error = PermissionError(13, "status replacement in progress")
                error.winerror = 32
                raise error
            return read_text(path, *args, **kwargs)
        with patch.object(Path, "read_text", read):
            completed = self.wait(self.controller.create(fixture("import time\nimport zterminal as zt\ndef strategy(data, params):\n    time.sleep(.5)\n    return zt.Strategy(data.close < 0, data.close < 0)")))
        self.assertTrue(injected)
        self.assertEqual(completed["stage"], "complete", completed)

    def test_indicator_cache_binds_market_outputs_and_validates_data_before_reuse(self):
        source = "import zterminal as zt\nPARAMETERS={'length':zt.input.integer(2,min=1,max=20)}\ndef calculate(data, params):\n    return {'ema':zt.ema(data.close,params['length'])}"
        artifact = self.archive.save_artifact({"kind": "indicator", "name": "Bound EMA", "source": source})
        request = fixture(source)
        request.update(operation="indicator", artifact={"id": artifact["id"], "kind": "indicator", "revision": artifact["revision"]}, outputs={})
        first = self.wait(self.controller.create(request))
        self.assertEqual(first["stage"], "complete", first)
        self.assertEqual(self.controller.create(request)["resultId"], first["resultId"])
        other = copy.deepcopy(request)
        for value in (other["config"], other["dataset"]): value["symbol"] = "ETH_USDT"
        second = self.wait(self.controller.create(other))
        self.assertEqual(second["stage"], "complete", second)
        self.assertNotEqual(second["resultId"], first["resultId"])
        other["outputs"] = {"ema": {"plot": "histogram"}}
        styled = self.wait(self.controller.create(other))
        self.assertNotEqual(styled["resultId"], second["resultId"])
        self.assertEqual(self.archive.indicator_evaluation(styled["resultId"])["outputs"]["ema"]["plot"], "histogram")
        altered = copy.deepcopy(request); altered["dataset"]["bars"][0]["c"] += .1
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.controller.create(altered)

    def test_one_job_and_cancellation(self):
        request = fixture("while True:\n    pass")
        job = self.controller.create(request)
        with self.assertRaisesRegex(ValueError, "already running"):
            self.controller.create(fixture())
        self.controller.cancel(job["id"])
        self.assertEqual(self.wait(job)["stage"], "cancelled")
        self.assertEqual(self.archive.results(), [])

    def test_resource_limit_and_process_crash_return_failures(self):
        for source in ["allocation = bytearray(3_000_000_000)", "import os\nos._exit(2)"]:
            job = self.controller.create(fixture(source))
            status = self.wait(job)
            self.assertEqual(status["stage"], "failed")
            if source.endswith("os._exit(2)"):
                self.assertEqual(status["diagnostic"]["exitCode"], 2)
            while self.controller.active:
                time.sleep(.05)
        self.assertEqual(self.archive.results(), [])

    def test_disk_failure_never_reports_success(self):
        with patch.object(self.archive, "save_result", side_effect=OSError("disk full")):
            job = self.controller.create(fixture())
            status = self.wait(job)
        self.assertEqual(status["stage"], "failed")
        self.assertIn("disk full", status["diagnostic"]["message"])
        self.assertEqual(self.archive.results(), [])

    def test_cancel_before_archive_commit_does_not_publish_result(self):
        save = self.archive.save_job
        def cancel_at_commit(job):
            save(job)
            if job["stage"] == "saving_result":
                self.controller.cancel(job["id"])
        with patch.object(self.archive, "save_job", side_effect=cancel_at_commit):
            status = self.wait(self.controller.create(fixture()))
        self.assertEqual(status["stage"], "cancelled", status)
        self.assertEqual(self.archive.results(), [])

    def test_wall_timeout_and_child_process_limit_never_archive_success(self):
        self.controller.timeout = .05
        status = self.wait(self.controller.create(fixture("while True:\n    pass")))
        self.assertEqual(status["stage"], "failed", status)
        self.assertIn("wall-clock limit", status["diagnostic"]["message"])
        self.controller.timeout = 180
        status = self.wait(self.controller.create(fixture("import subprocess, sys\nsubprocess.run([sys.executable, '-c', 'raise SystemExit(0)'], check=True)")))
        self.assertEqual(status["stage"], "failed", status)
        self.assertEqual(self.archive.results(), [])


if __name__ == "__main__":
    unittest.main()
