import hashlib
import io
import json
from pathlib import Path
import tempfile
import subprocess
import time
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import zipfile

# Staged against the running supervisor (sha c64450bb): tests of repo-only model
# save/test/switch features that are not in that release are omitted here.
from supervisor import BoundedServer, Failure, Supervisor, handler, provider_open, search_settings


class FakeDocker(Supervisor):
    def __init__(self, config, config_path=None):
        super().__init__(config, config_path=config_path)
        self.running, self.commands = set(), []

    def alive(self, state):
        return state["container"] in self.running

    def docker(self, *args, **kwargs):
        self.commands.append(args)
        if args[0] == "run":
            self.running.add(args[args.index("--name") + 1])
        if args[0] == "rm":
            self.running.discard(args[-1])
        if args[0] == "rename":
            self.running.discard(args[1])
            self.running.add(args[2])
        return subprocess.CompletedProcess(args, 0, "", "")


class SupervisorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.supervisor = FakeDocker({"root": self.temp.name, "gateway_url": "https://example.test",
            "provider_url": "https://api.deepseek.com/v1",
            "model": "test-model", "provider_key": "upstream-secret", "bridge_host": "172.30.80.1",
            "network": "livecode-isolated", "image": "dsh:test", "max_instances": 2, "calls_per_hour": 2})

    def tearDown(self):
        self.temp.cleanup()

    def start(self, user):
        with patch("supervisor.os.chown"):
            return self.supervisor.start({"user_id": user, "agent_id": "srv-" + hashlib.sha256(user.encode()).hexdigest()[:24],
                "gateway_token": "lch1.test.signature"})

    def restart(self, user):
        # Production runs as root, which rewrites the 0400 worker.json of a cold start.
        (Path(self.supervisor.states[user]["directory"]) / "worker.json").chmod(0o600)
        return self.start(user)

    def test_isolation_idempotence_capacity_and_stop(self):
        first = self.start("alice")
        self.assertEqual(self.start("alice"), first)
        self.assertNotEqual(self.start("bob")["agent_id"], first["agent_id"])
        runs = [c for c in self.supervisor.commands if c[0] == "run"]
        self.assertEqual(len(runs), 2)
        for flag in ("--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=1g", "--pids-limit=128"):
            self.assertIn(flag, runs[0])
        self.assertNotIn("upstream-secret", json.dumps(runs))
        self.assertNotIn("--runtime", runs[0], "the host's default runtime unless config.json names one")
        worker = Path(self.supervisor.states["alice"]["directory"]) / "worker.json"
        self.assertNotIn("upstream-secret", worker.read_text())
        with self.assertRaises(Failure) as error:
            self.start("charlie")
        self.assertEqual(error.exception.code, "hosted_capacity")
        token = self.supervisor.states["alice"]["model_token"]
        self.supervisor.stop("alice")
        with self.assertRaises(Failure):
            self.supervisor.authorize_model(token)
        self.assertEqual(self.supervisor.status("bob")["state"], "running")

    def test_proxy_tokens_rate_limit_and_expiry(self):
        self.start("alice")
        state = self.supervisor.states["alice"]
        for _ in range(2):
            self.supervisor.authorize_model(state["model_token"])
        with self.assertRaises(Failure) as error:
            self.supervisor.authorize_model(state["model_token"])
        self.assertEqual(error.exception.status, 429)
        state["expires"] = time.time() - 1
        with self.assertRaises(Failure) as error:
            self.supervisor.authorize_model(state["model_token"])
        self.assertEqual(error.exception.status, 401)

    def test_archive_contains_only_own_regular_files(self):
        self.start("alice")
        self.start("bob")
        workspace = Path(self.supervisor.states["alice"]["directory"]) / "workspace"
        (workspace / "result.txt").write_text("real-result")
        (workspace / "leak").symlink_to(Path(self.temp.name) / "secret")
        (Path(self.temp.name) / "secret").write_text("private")
        (workspace / "outside").symlink_to(Path(self.temp.name), target_is_directory=True)
        with zipfile.ZipFile(io.BytesIO(self.supervisor.archive("alice"))) as archive:
            self.assertEqual(archive.namelist(), ["result.txt"])
            self.assertEqual(archive.read("result.txt"), b"real-result")
        with zipfile.ZipFile(io.BytesIO(self.supervisor.archive("bob"))) as archive:
            self.assertEqual(archive.namelist(), [])

    def test_session_store_is_private_persistent_and_outside_the_export(self):
        first = self.start("alice")
        state = self.supervisor.states["alice"]
        directory = Path(state["directory"])
        sessions = directory / "sessions"
        self.assertTrue(sessions.is_dir())
        self.assertEqual(sessions.stat().st_mode & 0o777, 0o700)
        run = [c for c in self.supervisor.commands if c[0] == "run"][-1]
        self.assertIn(f"type=bind,src={sessions},dst=/run/livecode/sessions", run)
        worker = json.loads((directory / "worker.json").read_text())
        self.assertEqual((worker["sessions"], worker["session_max_bytes"]), (True, 8 * 1024 * 1024))
        log = sessions / "dsh" / "--workspace--" / ("hosted-" + first["agent_id"]) / "session.v4.jsonl.zstd"
        log.parent.mkdir(parents=True)
        log.write_bytes(b"conversation")
        (directory / "workspace" / "result.txt").write_text("file")
        with zipfile.ZipFile(io.BytesIO(self.supervisor.archive("alice"))) as archive:
            self.assertEqual(archive.namelist(), ["result.txt"])
        # Reclaim stops the container; the conversation stays for the next start.
        self.supervisor.stop("alice")
        self.restart("alice")
        self.assertEqual(log.read_bytes(), b"conversation")

    def test_trace_prefers_private_store_over_agent_writable_workspace(self):
        self.start("alice")
        state = self.supervisor.states["alice"]
        directory = Path(state["directory"])
        record = "20261124-101500_ws-0123abcd"
        line = lambda text: json.dumps({"record_id": record, "type": "tool", "text": text}) + "\n"
        # An older container wrote the trace into the workspace: still readable.
        legacy = directory / "workspace" / ".livecode"
        legacy.mkdir(parents=True)
        (legacy / "trace.jsonl").write_text(line("legacy"))
        reply = self.supervisor.trace("alice", {"record_id": record})
        self.assertEqual([l["text"] for l in reply["lines"]], ["legacy"])
        # Once the bridge writes the private store, a workspace copy (which the agent can edit) is ignored.
        private = directory / "sessions" / "livecode"
        private.mkdir(parents=True)
        (private / "trace.jsonl").write_text(line("private"))
        (legacy / "trace.jsonl").write_text(line("forged by the agent"))
        reply = self.supervisor.trace("alice", {"record_id": record})
        self.assertEqual([l["text"] for l in reply["lines"]], ["private"])

    def test_idle_hint_after_the_last_call_frees_the_place_sooner(self):
        self.start("alice")
        state = self.supervisor.states["alice"]
        state["last_used"] = time.time() - 300
        self.supervisor.reap_once()
        self.assertTrue(self.supervisor.alive(state), "5 min idle is within the default 30 min")
        self.assertEqual(self.supervisor.idle("alice", 180)["idle_after"], 180)
        self.supervisor.idle("alice", 5)
        self.assertEqual(state["idle_after"], 60, "never shorter than a minute")
        self.supervisor.idle("alice", 180)
        self.start("alice")  # back in use: the default again
        self.assertNotIn("idle_after", self.supervisor.states["alice"])
        self.supervisor.idle("alice", 180)
        self.supervisor.reap_once()
        self.assertFalse(self.supervisor.alive(state))
        self.assertEqual(self.supervisor.idle("nobody", 180), {"state": "missing"})

    def test_execution_runtime_is_configurable_and_allow_listed(self):
        self.supervisor.config["runtime"] = "runsc"
        self.start("alice")
        run = [c for c in self.supervisor.commands if c[0] == "run"][-1]
        self.assertEqual(run[run.index("--runtime") + 1], "runsc")
        self.assertTrue(any(a.endswith("dst=/etc/resolv.conf,readonly") for a in run), "gVisor needs upstream DNS")
        self.supervisor.config["runtime"] = "../../usr/bin/evil"
        with self.assertRaises(Failure):
            self.start("bob")

    def test_reclaim_counts_sessions_toward_quota_and_idle_is_configurable(self):
        self.start("alice")
        state = self.supervisor.states["alice"]
        (Path(state["directory"]) / "workspace" / "a.bin").write_bytes(b"x" * 600)
        self.supervisor.reap_once()
        self.assertTrue(self.supervisor.alive(state))
        (Path(state["directory"]) / "sessions" / "log").write_bytes(b"x" * 600)
        # Over the quota only warns (once per hour); the container keeps running.
        with patch("supervisor.STORAGE_QUOTA", 1000), patch("sys.stdout", new_callable=io.StringIO) as out:
            self.supervisor.reap_once()
            self.supervisor.reap_once()
        self.assertTrue(self.supervisor.alive(state))
        self.assertEqual(out.getvalue().count('"hosted_storage_warning"'), 1)
        # Over the hard limit it stops.
        with patch("supervisor.STORAGE_QUOTA", 1000), patch("supervisor.STORAGE_LIMIT", 1100):
            self.supervisor.reap_once()
        self.assertFalse(self.supervisor.alive(state))
        self.restart("alice")
        state = self.supervisor.states["alice"]
        state["last_used"] = time.time() - 1000
        self.supervisor.reap_once()
        self.assertTrue(self.supervisor.alive(state), "default idle timeout is unchanged (30 min)")
        self.supervisor.config["idle_timeout_seconds"] = 600
        self.supervisor.reap_once()
        self.assertFalse(self.supervisor.alive(state))


    def test_search_proxy_scoped_fixed_route_budget_and_failure(self):
        self.start("alice")
        self.supervisor.config["management_token"] = "private-management"
        token = self.supervisor.states["alice"]["model_token"]
        server = BoundedServer(("127.0.0.1", 0), handler(self.supervisor))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def post(body, credential=token):
            request = Request(f"http://127.0.0.1:{server.server_address[1]}/v1/search/messages",
                data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + credential})
            return urlopen(request, timeout=3)
        body = {"messages": [{"role": "user", "content": [{"type": "text", "text": "深圳今日天气"}]}],
                "model": "unapproved", "max_tokens": 999999, "tools": [{"name": "evil"}]}
        response = {"content": [{"type": "web_search_tool_result", "content": [
            {"type": "web_search_result", "url": "https://www.nmc.cn/weather", "title": "天气"}]}]}
        try:
            with self.assertRaises(HTTPError) as error:
                post(body, "wrong-token")
            self.assertEqual(error.exception.code, 401)
            with patch("supervisor.provider_open") as upstream:
                upstream.return_value.__enter__.return_value.read.return_value = json.dumps(response).encode()
                with post(body) as result:
                    self.assertEqual(json.load(result), response)
                sent = upstream.call_args.args[0]
                self.assertEqual(sent.full_url, "https://api.deepseek.com/anthropic/v1/messages")
                sent_body = json.loads(sent.data)
                self.assertEqual(sent_body["model"], "deepseek-v4-flash")
                self.assertEqual(sent_body["max_tokens"], 4096)
                self.assertEqual(sent_body["tools"], [{"type": "web_search_20250305", "name": "web_search", "max_uses": 2}])
                self.assertNotIn(token, str(sent.headers))
            with patch("supervisor.provider_open", side_effect=HTTPError("private", 401, "upstream-secret", {}, None)):
                with self.assertRaises(HTTPError) as error:
                    post(body)
                self.assertEqual(error.exception.code, 502)
                self.assertNotIn(b"upstream-secret", error.exception.read())
            self.supervisor.config["calls_per_hour"] = 10
            for bad in ({"messages": [42]}, {"messages": [{"role": "user", "content": [42]}]}):
                with self.assertRaises(HTTPError) as error:
                    post(bad)
                self.assertEqual(error.exception.code, 400)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


class ProviderSettingsTests(unittest.TestCase):
    def test_xingluo_uses_explicit_endpoint_model_and_same_origin_key(self):
        config = {"provider_url": "https://api.xingluozhineng.com/v1", "provider_key": "synthetic-new-key",
                  "search_provider_url": "https://api.xingluozhineng.com/v1/messages",
                  "search_model": "deepseek-v4-1-flash-261017"}
        self.assertEqual(search_settings(config), (config["search_provider_url"], config["search_model"], "synthetic-new-key"))
        config.pop("search_provider_url")
        with self.assertRaises(ValueError):
            search_settings(config)

    def test_cross_origin_never_reuses_model_key(self):
        config = {"provider_url": "https://api.xingluozhineng.com/v1", "provider_key": "synthetic-new-key",
                  "search_provider_url": "https://api.deepseek.com/anthropic/v1/messages", "search_model": "test"}
        with self.assertRaises(ValueError):
            search_settings(config)
        config["search_provider_key"] = "synthetic-separate-key"
        self.assertEqual(search_settings(config)[2], "synthetic-separate-key")

    def test_insecure_or_credential_bearing_search_url_is_rejected(self):
        for endpoint in ("http://api.example/messages", "https://user:pass@api.example/messages",
                         "https://api.example/messages?key=private", "https://api.example/messages#private"):
            with self.subTest(endpoint=endpoint), self.assertRaises(ValueError):
                search_settings({"provider_url":"https://api.example/v1", "provider_key":"synthetic-key",
                                 "search_provider_url":endpoint, "search_model":"test"})

    def test_credentials_are_not_forwarded_on_redirect(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        requests = []
        class Redirect(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append(self.path)
                self.send_response(302)
                self.send_header("Location", "/credential-sink")
                self.end_headers()
            def log_message(self, *args):
                pass
        server = ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with self.assertRaises(HTTPError) as error:
                provider_open(Request(f"http://127.0.0.1:{server.server_port}/redirect",
                                      headers={"Authorization":"Bearer synthetic-secret"}), timeout=3)
            self.assertEqual(error.exception.code, 302)
            self.assertEqual(requests, ["/redirect"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


class ModelProfileTests(unittest.TestCase):

    def test_unconfigured_profile_is_rejected_without_mutation(self):
        config = {"root": "/tmp/livecode-test", "provider_url": "https://api.xingluozhineng.com/v1",
                  "model": "test", "provider_key": "deepseek-secret", "search_provider_url": "https://api.xingluozhineng.com/v1/messages",
                  "search_model": "test", "bridge_host": "127.0.0.1",
                  "network": "n", "image": "i", "max_instances": 1, "calls_per_hour": 2}
        supervisor = FakeDocker(config)
        with self.assertRaises(Failure) as error:
            supervisor.model_config({"action": "update", "profile": "kimi-moonshot"})
        self.assertEqual(error.exception.code, "model_profile_unconfigured")
        self.assertEqual(supervisor.config["provider_url"], "https://api.xingluozhineng.com/v1")



if __name__ == "__main__":
    unittest.main()
