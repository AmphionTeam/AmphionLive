import hashlib
import io
import json
from pathlib import Path
import subprocess
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
import zipfile

import test_supervisor
from warm_pool import PoolError


class WarmPoolTests(test_supervisor.SupervisorTests):
    def setUp(self):
        super().setUp()
        self.supervisor.config.update(pool_size=2, pool_image="dsh:pool")

    def fill(self, ready=True):
        with patch("warm_pool.os.chown"):
            self.supervisor.pool.fill_once()
        if ready:
            for slot in self.supervisor.pool.slots.values():
                (Path(slot["directory"]) / "status" / "ready").write_text(slot["id"])

    def test_unbound_pool_has_no_user_and_cannot_call_model(self):
        self.fill()
        self.assertEqual(self.supervisor.pool.status()["ready"], 2)
        self.assertEqual(self.supervisor.states, {})
        for slot in self.supervisor.pool.slots.values():
            bootstrap = json.loads((Path(slot["directory"]) / "bootstrap.json").read_text())
            self.assertNotIn("gateway_token", bootstrap)
            self.assertNotIn("agent_id", bootstrap)
            self.assertEqual(list((Path(slot["directory"]) / "workspace").iterdir()), [])
            with self.assertRaises(PoolError):
                self.supervisor.authorize_model(slot["model_token"])

    def test_claim_binds_session_store_and_stop_keeps_it_for_the_next_slot(self):
        self.start("alice")
        self.supervisor.stop("alice")
        sessions = Path(self.supervisor.states["alice"]["directory"]) / "sessions"
        (sessions / "dsh").mkdir()
        (sessions / "dsh" / "log").write_text("turn-1")
        inode = sessions.stat().st_ino
        self.fill()
        for slot in self.supervisor.pool.slots.values():
            bootstrap = json.loads((Path(slot["directory"]) / "bootstrap.json").read_text())
            self.assertTrue(bootstrap["sessions"], "DSH points at the store from boot")
            self.assertFalse((Path(slot["directory"]) / "sessions").exists(), "an unbound slot has no store")
        self.assertEqual(self.start("alice")["startup"], "pool")
        state = self.supervisor.states["alice"]
        bound = Path(state["pool_directory"]) / "sessions"
        self.assertTrue(sessions.is_symlink())
        self.assertEqual(bound.stat().st_ino, inode)
        binding = json.loads((Path(state["pool_directory"]) / "binding.json").read_text())
        self.assertTrue(binding["sessions"])
        (bound / "dsh" / "log").write_text("turn-2")
        with zipfile.ZipFile(io.BytesIO(self.supervisor.archive("alice"))) as archive:
            self.assertEqual(archive.namelist(), [])
        self.supervisor.stop("alice")
        self.assertFalse(sessions.is_symlink())
        self.assertEqual(sessions.stat().st_ino, inode)
        self.fill()
        self.start("alice")
        bound = Path(self.supervisor.states["alice"]["pool_directory"]) / "sessions"
        self.assertEqual((bound / "dsh" / "log").read_text(), "turn-2")

    def test_crash_during_claim_recovers_session_store(self):
        self.start("alice")
        self.supervisor.stop("alice")
        sessions = Path(self.supervisor.states["alice"]["directory"]) / "sessions"
        (sessions / "log").write_text("must-survive")
        self.fill()
        original = __import__("warm_pool").atomic_json
        def crash(path, *args, **kwargs):
            if path.name == "binding.json":
                raise SystemExit("simulated-process-death")
            return original(path, *args, **kwargs)
        with patch("warm_pool.atomic_json", side_effect=crash):
            with self.assertRaises(SystemExit):
                self.start("alice")
        self.assertTrue(sessions.is_symlink())
        restarted = test_supervisor.FakeDocker(self.supervisor.config)
        restarted.running = self.supervisor.running
        restarted.pool.recover()
        self.assertFalse(sessions.is_symlink())
        self.assertEqual((sessions / "log").read_text(), "must-survive")
        self.assertEqual(list(restarted.pool.root.iterdir()), [])

    def test_unexpected_session_data_in_a_standby_is_quarantined(self):
        self.fill()
        slot = next(iter(self.supervisor.pool.slots.values()))
        (Path(slot["directory"]) / "sessions").mkdir()
        (Path(slot["directory"]) / "sessions" / "log").write_text("x")
        with self.assertRaises(PoolError):
            self.supervisor.pool.discard(slot)
        self.assertTrue((Path(slot["directory"]) / "sessions" / "log").exists())

    def test_claim_preserves_inode_archive_and_stop_restores_files(self):
        self.start("alice")
        self.supervisor.stop("alice")
        workspace = Path(self.supervisor.states["alice"]["directory"]) / "workspace"
        (workspace / "previous.txt").write_text("persistent-alice")
        inode = workspace.stat().st_ino
        self.fill()
        started = self.start("alice")
        self.assertEqual(started["startup"], "pool")
        self.assertTrue(workspace.is_symlink())
        self.assertEqual(workspace.stat().st_ino, inode)
        self.assertEqual((workspace / "previous.txt").read_text(), "persistent-alice")
        (workspace / "new.txt").write_text("new-result")
        with zipfile.ZipFile(io.BytesIO(self.supervisor.archive("alice"))) as archive:
            self.assertEqual(archive.read("previous.txt"), b"persistent-alice")
            self.assertEqual(archive.read("new.txt"), b"new-result")
        token = self.supervisor.states["alice"]["model_token"]
        self.assertEqual(self.supervisor.authorize_model(token), started["agent_id"])
        self.supervisor.stop("alice")
        self.assertFalse(workspace.is_symlink())
        self.assertEqual(workspace.stat().st_ino, inode)
        self.assertEqual((workspace / "new.txt").read_text(), "new-result")
        with self.assertRaises(PoolError):
            self.supervisor.authorize_model(token)
        self.assertEqual(self.supervisor.pool.status()["assigned"], 0)
        self.assertEqual(self.supervisor.pool.status()["ready"], 1, "used instance is never returned")
        self.fill()
        self.assertEqual(self.supervisor.pool.status()["ready"], 2)

    def test_concurrent_claims_are_distinct_and_idempotent(self):
        self.fill()
        def start(user):
            return self.supervisor.start({"user_id": user,
                "agent_id": "srv-" + hashlib.sha256(user.encode()).hexdigest()[:24],
                "gateway_token": "lch1.test.signature"})
        with patch("supervisor.os.chown"), ThreadPoolExecutor(max_workers=4) as executor:
            rows = list(executor.map(start, ["alice", "bob", "alice", "bob"]))
        self.assertEqual(rows[0]["agent_id"], rows[2]["agent_id"])
        self.assertEqual(rows[1]["agent_id"], rows[3]["agent_id"])
        self.assertNotEqual(rows[0]["agent_id"], rows[1]["agent_id"])
        a, b = (self.supervisor.states[u] for u in ("alice", "bob"))
        self.assertNotEqual(a["pool_directory"], b["pool_directory"])
        self.assertNotEqual(a["model_token"], b["model_token"])
        self.assertEqual(self.supervisor.pool.status()["claimed"], 2)
        with self.assertRaises(PoolError):
            self.start("charlie")

    def test_unready_or_dead_slot_falls_back_without_reuse(self):
        self.fill(ready=False)
        self.assertEqual(self.start("alice")["startup"], "cold")
        self.assertEqual(self.supervisor.pool.status()["fallback"], 1)
        self.supervisor.stop("alice")
        self.fill()
        for slot in self.supervisor.pool.slots.values():
            self.supervisor.running.discard(slot["container"])
        self.assertEqual(self.start("bob")["startup"], "cold")
        self.assertEqual(self.supervisor.pool.status()["ready"], 0)

    def test_failed_binding_restores_files_and_revokes_token(self):
        self.fill()
        original = __import__("warm_pool").atomic_json
        def fail_binding(path, *args, **kwargs):
            if path.name == "binding.json":
                raise OSError("controlled-failure")
            return original(path, *args, **kwargs)
        with patch("warm_pool.atomic_json", side_effect=fail_binding):
            with self.assertRaises(PoolError):
                self.start("alice")
        state = self.supervisor.states["alice"]
        self.assertEqual(state["expires"], 0)
        self.assertFalse((Path(state["directory"]) / "workspace").is_symlink())
        self.assertFalse(self.supervisor.alive(state))
        self.assertEqual(self.start("alice")["startup"], "pool")

    def test_crash_during_claim_recovers_files_before_serving(self):
        self.start("alice")
        self.supervisor.stop("alice")
        workspace = Path(self.supervisor.states["alice"]["directory"]) / "workspace"
        (workspace / "keep.txt").write_text("must-survive")
        self.fill()
        original = __import__("warm_pool").atomic_json
        def crash(path, *args, **kwargs):
            if path.name == "binding.json":
                raise SystemExit("simulated-process-death")
            return original(path, *args, **kwargs)
        with patch("warm_pool.atomic_json", side_effect=crash):
            with self.assertRaises(SystemExit):
                self.start("alice")
        self.assertTrue(workspace.is_symlink())
        restarted = test_supervisor.FakeDocker(self.supervisor.config)
        restarted.running = self.supervisor.running
        restarted.pool.recover()
        self.assertFalse(workspace.is_symlink())
        self.assertEqual((workspace / "keep.txt").read_text(), "must-survive")
        self.assertFalse(restarted.alive(restarted.states["alice"]))
        self.assertEqual(list(restarted.pool.root.iterdir()), [])

    def test_restart_preserves_assigned_runtime_and_replaces_empty_standbys(self):
        self.fill()
        self.start("alice")
        state = self.supervisor.states["alice"]
        restarted = test_supervisor.FakeDocker(self.supervisor.config)
        restarted.running = self.supervisor.running
        restarted.pool.recover()
        self.assertTrue(restarted.alive(state))
        self.assertTrue((Path(state["directory"]) / "workspace").is_symlink())
        self.assertEqual(len(list(restarted.pool.root.iterdir())), 1)

    def test_stop_failure_does_not_move_live_workspace(self):
        self.fill()
        self.start("alice")
        state = self.supervisor.states["alice"]
        workspace = Path(state["directory"]) / "workspace"
        original = self.supervisor.docker
        def failed_rm(*args, **kwargs):
            if args[0] == "rm":
                return subprocess.CompletedProcess(args, 1, "", "Docker daemon unavailable")
            return original(*args, **kwargs)
        with patch.object(self.supervisor, "docker", side_effect=failed_rm):
            with self.assertRaises(PoolError):
                self.supervisor.stop("alice")
        self.assertTrue(workspace.is_symlink())
        self.assertTrue(self.supervisor.alive(state))
        with self.assertRaises(PoolError):
            self.supervisor.authorize_model(state["model_token"])

    def test_path_escape_is_rejected(self):
        with self.assertRaises(PoolError):
            self.supervisor.pool.directory(str(Path(self.temp.name) / "outside"))

    def test_retry_start_finishes_failed_stop_before_claiming(self):
        self.fill()
        self.start("alice")
        previous = self.supervisor.states["alice"]["pool_directory"]
        self.supervisor.states["alice"]["phase"] = "stopping"
        self.assertEqual(self.start("alice")["startup"], "pool")
        self.assertNotEqual(self.supervisor.states["alice"]["pool_directory"], previous)
        self.assertFalse(Path(previous).exists())
