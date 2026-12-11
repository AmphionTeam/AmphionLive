import array
import asyncio
import base64
import contextlib
import hashlib
import http
import http.server
import json
import logging
import math
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed, InvalidStatus

from auth_gateway import Gateway, OPUS_PROTOCOL, PCM_PROTOCOL, opus_available, parse_worker_status
# CPU gateway tests use the real model-side codec only in worker fixtures.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "model_serving"))
from amphionlive1.opus_transport import (OpusCodec, opus_available as model_opus_available,
                                         model_transport, select_subprotocol)
from auth_http import AuthApi, Request, TicketStore, ws_credentials
from agent_bridge import AGENT_PROTOCOL, TASK_EXTRAS_MAX_BYTES, AgentBridge, SessionLink, scrub, task_extras, hosted_turn_kind, hosted_voice_result, weather_voice_summary
from auth_store import AuthError, AuthStore
from monitor import Monitor, client_kind
import sso as sso_mod

HERE = Path(__file__).resolve().parent
TOKEN = "test-token-that-is-longer-than-thirty-two-characters"
ADMIN = "admin-token-that-is-longer-than-thirty-two-characters"
ORIGIN = "https://livecode.amphiondev.com"
logging.getLogger("websockets").setLevel(logging.CRITICAL + 1)


def unused_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def write_secret(path, value):
    path.write_text(value)
    path.chmod(0o600)


def manage(directory, *args):
    return subprocess.run([sys.executable, str(HERE / "manage_users.py"), "--db", str(directory / "auth.db"),
                           "--signing-key", str(directory / "auth-signing-key"), *args],
                          capture_output=True, text=True, check=True)


def new_store(directory, legacy=True, **kwargs):
    if legacy:
        write_secret(directory / "access-token", TOKEN)
    return AuthStore(directory / "auth.db", directory / "auth-signing-key",
                     directory / "access-token" if legacy else None, **kwargs)


class CredentialParsingTests(unittest.TestCase):
    def test_ws_credentials(self):
        H = Headers
        self.assertEqual(ws_credentials(H({"Authorization": "Bearer abc"}), "/"), ("bearer", "abc"))
        self.assertEqual(ws_credentials(H(), "/?access_token=abc"), ("query", "abc"))
        self.assertEqual(ws_credentials(H(), "/?ticket=lct_x"), ("ticket", "lct_x"))
        for headers, path in [({}, "/"), ({"Authorization": "Basic abc"}, "/"), ({}, "/?access_token="),
                              ({}, "/?access_token=a&access_token=b"), ({}, "/?ticket=a&access_token=b"),
                              ({"Authorization": "Bearer a"}, "/?ticket=b"), ({}, "/?ticket=a&ticket=a")]:
            self.assertIsNone(ws_credentials(H(headers), path), (headers, path))
        self.assertIsNone(ws_credentials(H([("Authorization", "Bearer a"), ("Authorization", "Bearer a")]), "/"))

    def test_worker_status_parsing(self):
        def core(status):  # the prompt fields: test_prompt_workbench.py
            return {k: status[k] for k in ("active", "capacity", "model", "line")}
        self.assertEqual(core(parse_worker_status({"active_sessions": 3, "capacity": 8})),
                         {"active": 3, "capacity": 8, "model": None, "line": None})
        self.assertEqual(core(parse_worker_status({"sessions": [1, 2], "max_sessions": 4})),
                         {"active": 2, "capacity": 4, "model": None, "line": None})
        self.assertEqual(core(parse_worker_status({})), {"active": None, "capacity": None, "model": None, "line": None})
        # A model server that names its checkpoint (and 0 capacity while it swaps checkpoints)
        self.assertEqual(core(parse_worker_status({"active_sessions": 0, "capacity": 0, "checkpoint": "checkpoint-9000"})),
                         {"active": 0, "capacity": 0, "model": "checkpoint-9000", "line": None})
        # Its TTS chain; unknown names are ignored
        self.assertEqual(parse_worker_status({"talker_line": "paraling"})["line"], "paraling")
        self.assertIsNone(parse_worker_status({"talker_line": "other"})["line"])

    def test_tickets_single_use_and_expiry(self):
        tickets = TicketStore(ttl=0.2)
        ticket = tickets.issue("alice", ("access", None))
        self.assertTrue(ticket.startswith("lct_"))
        self.assertEqual(tickets.consume(ticket), ("alice", ("access", None), "voice"))
        with self.assertRaises(AuthError):
            tickets.consume(ticket)
        late = tickets.issue("alice", ("access", None))
        time.sleep(0.3)
        with self.assertRaises(AuthError):
            tickets.consume(late)


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.store = new_store(self.dir)

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def test_files_private_and_hash_only(self):
        for name in ("auth.db", "auth-signing-key"):
            self.assertEqual((self.dir / name).stat().st_mode & 0o777, 0o600)
        self.store.create_user("alice", "Alice")
        key_id, key = self.store.create_key("alice", "laptop", 30)
        refresh = self.store.issue_refresh("alice")
        _, code = self.store.create_invite("trial")
        raw = (self.dir / "auth.db").read_bytes()
        for secret in (key, refresh, code, TOKEN, code.replace("-", "")):
            self.assertNotIn(secret.encode(), raw)
        (self.dir / "loose").write_text("x" * 40)
        (self.dir / "loose").chmod(0o644)
        with self.assertRaises(RuntimeError):
            AuthStore(self.dir / "auth.db", self.dir / "loose")

    def test_legacy_key_access_and_switch(self):
        user, cred = self.store.authenticate_bearer(TOKEN)
        self.assertEqual((user["id"], cred[0]), ("legacy", "legacy"))
        self.store.create_user("alice", "Alice")
        key_id, key = self.store.create_key("alice", "k", 30)
        self.assertTrue(key.startswith("lck_"))
        self.assertEqual(self.store.authenticate_bearer(key)[0]["id"], "alice")
        access = self.store.sign_access("alice")
        self.assertEqual(self.store.authenticate_bearer(access)[0]["id"], "alice")
        prefix, payload, signature = access.split(".")
        for bad in (f"{prefix}.{payload}.{signature[:-2]}AA", "lcv1.x.y", self.store.sign_access("alice", ttl=-1),
                    "lck_unknown", "nope"):
            with self.assertRaises(AuthError):
                self.store.authenticate_bearer(bad)
        self.store.revoke_key(key_id)
        with self.assertRaises(AuthError):
            self.store.authenticate_bearer(key)
        self.assertFalse(self.store.credential_valid("alice", ("key", key_id)))
        self.store.update_user("alice", status="disabled")
        with self.assertRaises(AuthError):
            self.store.authenticate_bearer(access)
        self.store.legacy_enabled = False
        with self.assertRaises(AuthError):
            self.store.authenticate_bearer(TOKEN)

    def test_refresh_rotation_and_reuse_detection(self):
        self.store.create_user("alice", "Alice")
        first = self.store.issue_refresh("alice", "app")
        user, second = self.store.rotate_refresh(first)
        self.assertEqual(user["id"], "alice")
        _, third = self.store.rotate_refresh(second)
        with self.assertRaises(AuthError) as caught:
            self.store.rotate_refresh(first)  # replay of a rotated token
        self.assertEqual(caught.exception.code, "token_reused")
        with self.assertRaises(AuthError):
            self.store.rotate_refresh(third)  # whole family revoked
        actions = [r["action"] for r in self.store.db.execute("SELECT action FROM audit")]
        self.assertIn("refresh.reuse_detected", actions)

    def test_search_logout_and_migration(self):
        for uid, name in [("alice", "Alice"), ("al_x", "under_score"), ("bob", "100% Bob")]:
            self.store.create_user(uid, name)
        self.assertEqual(self.store.search_users("al")[0], 2)
        self.assertEqual([u["id"] for u in self.store.search_users("_")[1]], ["al_x"])  # LIKE wildcards escaped
        self.assertEqual([u["id"] for u in self.store.search_users("%")[1]], ["bob"])
        total, rows = self.store.search_users(limit=2, offset=1)
        self.assertEqual((total, len(rows)), (4, 2))
        access = self.store.sign_access("alice")
        refresh = self.store.issue_refresh("alice")
        _, cred = self.store.authenticate_bearer(access)
        time.sleep(0.01)
        self.assertEqual(self.store.logout_everywhere("alice"), 1)
        for token in (access,):
            with self.assertRaises(AuthError):
                self.store.authenticate_bearer(token)
        with self.assertRaises(AuthError):
            self.store.rotate_refresh(refresh)
        self.assertFalse(self.store.credential_valid("alice", cred))
        time.sleep(0.01)
        self.assertEqual(self.store.authenticate_bearer(self.store.sign_access("alice"))[0]["id"], "alice")
        old = self.dir / "old.db"
        import sqlite3
        db = sqlite3.connect(old)
        db.executescript(AuthStoreSchemaV1)
        db.close()
        old.chmod(0o600)
        migrated = AuthStore(old, self.dir / "auth-signing-key")
        self.assertEqual(migrated.get_user("x")["revoked_before"], 0)
        migrated.db.close()

    def test_system_prompt_store_migration_switch_and_block(self):
        self.store.db.close()
        (self.dir / "auth.db").unlink()
        # A database from before 「用于我的所有通话」: prompt_tests without apply_to_calls.
        import sqlite3
        old = sqlite3.connect(str(self.dir / "auth.db"))
        old.executescript("CREATE TABLE users (id TEXT PRIMARY KEY, source TEXT NOT NULL, display_name TEXT NOT NULL,"
                          " status TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', max_sessions INTEGER NOT NULL"
                          " DEFAULT 2, daily_seconds INTEGER NOT NULL DEFAULT 0, external_id TEXT, created REAL"
                          " NOT NULL);"
                          "CREATE TABLE prompt_tests (user_id TEXT PRIMARY KEY, instructions TEXT NOT NULL);"
                          "INSERT INTO users VALUES ('alice','invite','Alice','active','user',2,0,NULL,0);"
                          "INSERT INTO prompt_tests VALUES ('alice','Be brief.');")
        old.close()
        (self.dir / "auth.db").chmod(0o600)
        self.store = store = new_store(self.dir)
        columns = {r["name"] for r in store.db.execute("PRAGMA table_info(prompt_tests)")}
        self.assertTrue({"prompt_mode", "apply_to_calls"} <= columns)
        profile = store.prompt_test("alice")
        self.assertEqual((profile["instructions"], profile["prompt_mode"], profile["apply_to_calls"]),
                         ("Be brief.", "append", False))
        self.assertIsNone(store.call_prompt("alice"))
        # The older page's switch mirrors into the per-mode prompts (append -> both modes); a save without the
        # switch (the prompt lab) leaves what calls carry alone.
        self.assertTrue(store.save_prompt_test("alice", "Be brief.", apply_to_calls=True)["apply_to_calls"])
        self.assertEqual(store.call_prompt("alice", "delegation")["instructions"], "Be brief.")
        self.assertTrue(store.save_prompt_test("alice", "Be kind.", prompt_mode="replace_qa")["apply_to_calls"])
        self.assertEqual(store.call_prompt("alice")["instructions"], "Be brief.")
        store.save_prompt_test("alice", "Be kind.", prompt_mode="replace_qa", apply_to_calls=True)
        self.assertEqual(store.call_prompt("alice")["prompt_mode"], "replace_qa")
        self.assertIsNone(store.call_prompt("alice", "delegation"))
        # An admin block stops it for calls, survives delete + re-save, and is audited.
        self.assertIsNotNone(store.set_prompt_block("alice", True, actor="root"))
        self.assertIsNone(store.call_prompt("alice"))
        store.save_prompt_test("alice", None)
        store.save_prompt_test("alice", "Again.", apply_to_calls=True)
        self.assertIsNone(store.call_prompt("alice"))
        summary = store.prompt_summaries(["alice", "nobody"])
        self.assertEqual(summary["alice"], {"saved": True, "apply_to_calls": True, "prompt_mode": "append",
                                            "length": 6, "blocked": True, "agent_style_length": 0,
                                            "call_prompts": {"qa": {"kind": "append", "length": 6},
                                                             "delegation": {"kind": "append", "length": 6}}})
        self.assertEqual(summary["nobody"]["saved"], False)
        self.assertIsNone(store.set_prompt_block("alice", False, actor="root"))
        self.assertEqual(store.call_prompt("alice")["instructions"], "Again.")
        actions = [r["action"] for r in store.db.execute("SELECT action FROM audit WHERE user_id='alice' ORDER BY id")]
        self.assertIn("system_prompt.block", actions)
        self.assertIn("system_prompt.restore", actions)

    def test_call_prompts_per_mode_and_migration(self):
        self.store.db.close()
        (self.dir / "auth.db").unlink()
        # A database from before per-mode prompts: one rule each, some switched on for calls.
        import sqlite3
        old = sqlite3.connect(str(self.dir / "auth.db"))
        old.executescript("CREATE TABLE users (id TEXT PRIMARY KEY, source TEXT NOT NULL, display_name TEXT NOT NULL,"
                          " status TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', max_sessions INTEGER NOT NULL"
                          " DEFAULT 2, daily_seconds INTEGER NOT NULL DEFAULT 0, external_id TEXT, created REAL"
                          " NOT NULL);"
                          "CREATE TABLE prompt_tests (user_id TEXT PRIMARY KEY, instructions TEXT NOT NULL,"
                          " prompt_mode TEXT NOT NULL DEFAULT 'append', apply_to_calls INTEGER NOT NULL DEFAULT 0);"
                          + "".join(f"INSERT INTO users VALUES ('{u}','invite','{u}','active','user',2,0,NULL,0);"
                                    for u in ("bob", "carol", "dave"))
                          + "INSERT INTO prompt_tests VALUES ('bob','Whole.','replace_qa',1);"
                            "INSERT INTO prompt_tests VALUES ('carol','Short.','append',1);"
                            "INSERT INTO prompt_tests VALUES ('dave','Lab only.','append',0);")
        old.close()
        (self.dir / "auth.db").chmod(0o600)
        self.store = store = new_store(self.dir)
        bob, carol, dave = (store.call_prompts(u) for u in ("bob", "carol", "dave"))
        self.assertEqual((bob["qa"]["kind"], bob["qa"]["instructions"], bob["delegation"]), ("replace", "Whole.", None))
        self.assertEqual({m: (e["kind"], e["instructions"]) for m, e in carol.items()},
                         {"qa": ("append", "Short."), "delegation": ("append", "Short.")})
        self.assertEqual(dave, {"qa": None, "delegation": None})
        self.assertEqual(store.call_prompt("bob")["prompt_mode"], "replace_qa")
        self.assertEqual(store.call_prompt("bob")["sha256"], store.prompt_test("bob")["sha256"])  # model echo check
        # Reopening never migrates again: a deleted mode stays deleted.
        store.save_call_prompt("carol", "qa")
        store.db.close()
        self.store = store = new_store(self.dir)
        self.assertIsNone(store.call_prompts("carol")["qa"])
        # Both modes at once; one mode's delete leaves the other.
        store.save_call_prompt("dave", "qa", "replace", "You are Dave's assistant.")
        store.save_call_prompt("dave", "delegation", "append", "Answer in one sentence.")
        self.assertEqual(store.call_prompt("dave", "qa")["prompt_mode"], "replace_qa")
        self.assertEqual(store.call_prompt("dave", "delegation")["prompt_mode"], "append")
        self.assertEqual(store.prompt_test("dave")["instructions"], "Lab only.")  # the prompt lab rule is apart
        store.save_call_prompt("dave", "qa")
        self.assertIsNone(store.call_prompt("dave", "qa"))
        self.assertEqual(store.call_prompt("dave", "delegation")["instructions"], "Answer in one sentence.")
        with self.assertRaises(ValueError):
            store.save_call_prompt("dave", "agent", "append", "x")
        actions = [r["action"] for r in store.db.execute("SELECT action FROM audit WHERE user_id='dave' ORDER BY id")]
        self.assertEqual(actions.count("call_prompt.save"), 2)
        self.assertIn("call_prompt.delete", actions)

    def test_memories_store(self):
        import auth_store
        self.store.create_user("alice", "Alice")
        memory, created = self.store.add_memory("alice", "  I like TypeScript  ", source="model")
        self.assertEqual((memory["text"], memory["source"], created), ("I like TypeScript", "model", True))
        self.assertFalse(self.store.add_memory("alice", "I like TypeScript")[1])  # exact duplicate
        self.store.add_memory("alice", "x" * 900)
        self.assertEqual(len(self.store.list_memories("alice")[0]["text"]), auth_store.MEMORY_MAX_CHARS)
        self.assertTrue(self.store.remove_memory_text("alice", "i  like   typescript"))  # normalised fallback
        self.assertFalse(self.store.remove_memory_text("alice", "nothing like this"))
        self.store.clear_memories("alice")
        for i in range(auth_store.MEMORY_MAX_PER_USER + 5):
            self.store.add_memory("alice", f"note {i}")
        notes = self.store.list_memories("alice")
        self.assertEqual(len(notes), auth_store.MEMORY_MAX_PER_USER)
        self.assertEqual(notes[0]["text"], f"note {auth_store.MEMORY_MAX_PER_USER + 4}")  # newest first
        self.assertNotIn("note 0", [n["text"] for n in notes])  # oldest evicted
        prompt = self.store.memories_for_prompt("alice", budget=40, items=30)
        self.assertEqual(prompt[0], f"note {auth_store.MEMORY_MAX_PER_USER + 4}")
        self.assertLessEqual(sum(len(p) + 3 for p in prompt), 40)
        self.assertEqual(len(self.store.memories_for_prompt("alice", budget=10**6, items=7)), 7)
        audit = json.dumps([dict(r) for r in self.store.db.execute("SELECT * FROM audit WHERE action LIKE 'memory.%'")])
        self.assertIn("memory.evict", audit)
        self.assertNotIn("TypeScript", audit)
        self.assertNotIn("note 1", audit)

    def test_conversation_history_store(self):
        import auth_store
        self.store.create_user("alice", "Alice")
        self.store.create_user("bob", "Bob")
        now = time.time()
        raw = [{"seq": 1, "ts": now, "role": "user", "kind": "speech", "text": "  深圳今天天气怎么样  "},
               {"seq": 2, "ts": now, "role": "tool", "kind": "tool_call", "text": "internal", "name": "delegate"},
               {"seq": 3, "ts": now, "role": "task", "kind": "task", "text": "查天气", "task_id": "t1",
                "status": "running", "detail": ""},
               {"seq": 4, "ts": now, "role": "assistant", "kind": "reply", "text": "我查一下", "interrupted": True},
               {"seq": 5, "ts": now, "role": "task", "kind": "task", "text": "", "task_id": "t1", "status": "done",
                "detail": "最高 28℃"},
               {"seq": 6, "ts": now, "role": "assistant", "kind": "reply", "text": "", "interrupted": True}]
        self.assertTrue(self.store.add_conversation("c1", "alice", "delegation", "web", now - 60, 60, raw))
        self.assertFalse(self.store.add_conversation("c1", "alice", "delegation", "web", now - 60, 60, raw))  # once
        self.assertFalse(self.store.add_conversation("c2", "alice", "qa", "web", now, 3, [raw[1]]))  # nothing said
        self.assertFalse(self.store.add_conversation("c3", auth_store.LEGACY_ID, "qa", "web", now, 3, raw))
        items, total = self.store.list_conversations("alice")
        self.assertEqual(total, 1)
        self.assertEqual({k: items[0][k] for k in ("id", "mode", "title", "messages", "tasks")},
                         {"id": "c1", "mode": "delegation", "title": "深圳今天天气怎么样", "messages": 2, "tasks": 1})
        detail = self.store.get_conversation("alice", "c1")
        self.assertEqual([(e["role"], e.get("status")) for e in detail["entries"]],
                         [("user", None), ("task", "done"), ("assistant", None)])
        self.assertEqual((detail["entries"][1]["text"], detail["entries"][1]["detail"]), ("查天气", "最高 28℃"))
        self.assertTrue(detail["entries"][2]["interrupted"])
        self.assertIsNone(self.store.get_conversation("bob", "c1"))  # only its own user
        self.assertFalse(self.store.hide_conversation("bob", "c1"))
        self.assertTrue(self.store.hide_conversation("alice", "c1"))
        self.assertEqual(self.store.list_conversations("alice"), ([], 0))
        self.assertIsNone(self.store.get_conversation("alice", "c1"))
        # long titles are clipped; entries older than the retention window are pruned on the next write
        self.store.add_conversation("old", "alice", "qa", "web", now - auth_store.HISTORY_RETENTION_SECONDS - 10, 5,
                                    [{"role": "user", "kind": "speech", "text": "旧的"}])
        self.store.add_conversation("new", "alice", "qa", "web", now, 5,
                                    [{"role": "assistant", "kind": "reply", "text": "长" * 100}])
        items, total = self.store.list_conversations("alice")
        self.assertEqual(([i["id"] for i in items], total), (["new"], 1))
        self.assertEqual(len(items[0]["title"]), auth_store.HISTORY_TITLE_CHARS + 1)
        self.assertIsNone(self.store.db.execute("SELECT 1 FROM conversations WHERE id='old'").fetchone())
        audit = json.dumps([dict(r) for r in self.store.db.execute("SELECT * FROM audit WHERE action LIKE 'conversation.%'")])
        self.assertIn("conversation.hide", audit)
        self.assertNotIn("深圳", audit)

    def test_invites(self):
        _, code = self.store.create_invite("trial", max_uses=2, max_sessions=1, daily_seconds=600)
        user = self.store.redeem_invite(code.lower(), "Guest")
        self.assertEqual((user["source"], user["max_sessions"], user["daily_seconds"]), ("invite", 1, 600))
        self.store.redeem_invite(code.replace("-", ""), "Guest 2")
        with self.assertRaises(AuthError):
            self.store.redeem_invite(code, "Guest 3")  # used up
        invite_id, expired = self.store.create_invite("old", expires_hours=-1)
        with self.assertRaises(AuthError):
            self.store.redeem_invite(expired, "x")
        invite_id, revoked = self.store.create_invite("rev")
        self.store.revoke_invite(invite_id)
        with self.assertRaises(AuthError):
            self.store.redeem_invite(revoked, "x")
        self.assertEqual(self.store.delete_invite(invite_id), 1)
        self.assertNotIn(invite_id, {row["id"] for row in self.store.list_invites()})
        live_id, _ = self.store.create_invite("live")
        self.assertEqual(self.store.delete_invite(live_id), 0)

    def test_device_flow(self):
        self.store.create_user("alice", "Alice")
        grant = self.store.create_device_code("pi laptop")
        with self.assertRaises(AuthError) as caught:
            self.store.poll_device(grant["device_code"])
        self.assertEqual(caught.exception.code, "authorization_pending")
        with self.assertRaises(AuthError) as caught:
            self.store.poll_device(grant["device_code"])  # faster than the interval
        self.assertEqual(caught.exception.code, "slow_down")
        self.store.decide_device(grant["user_code"].lower().replace("-", ""), "alice")
        self.store.db.execute("UPDATE device_codes SET last_poll=0")
        user, refresh = self.store.poll_device(grant["device_code"])
        self.assertEqual(user["id"], "alice")
        self.assertEqual(self.store.rotate_refresh(refresh)[0]["id"], "alice")
        with self.assertRaises(AuthError) as caught:
            self.store.poll_device(grant["device_code"])
        self.assertEqual(caught.exception.code, "invalid_grant")


AuthStoreSchemaV1 = """
CREATE TABLE users (id TEXT PRIMARY KEY, source TEXT NOT NULL, display_name TEXT NOT NULL, status TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', max_sessions INTEGER NOT NULL DEFAULT 2, daily_seconds INTEGER NOT NULL DEFAULT 0,
  external_id TEXT, created REAL NOT NULL);
INSERT INTO users VALUES ('x', 'admin', 'X', 'active', 'user', 2, 0, NULL, 0);
"""


class CliTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_cli_history_import(self):
        manage(self.dir, "init")
        manage(self.dir, "user", "add", "alice")
        now = time.time()
        calls = {"20261117-090000_qa-0000aaaa": {"started_at": now - 3600, "user_id": "alice"},
                 "20261101-090000_qa-0000bbbb": {"started_at": now - 20 * 86400, "user_id": "alice"},
                 "20261117-091000_qa-0000cccc": {"started_at": now - 600, "user_id": "legacy"}}
        for record_id, extra in calls.items():
            folder = self.dir / "rec" / record_id
            folder.mkdir(parents=True)
            (folder / "gateway.json").write_text(json.dumps({
                "record_id": record_id, "mode": "qa", "client": "web", "duration_s": 12.5,
                "transcript": [{"role": "assistant", "kind": "reply", "text": "你好"}], **extra}))
        (self.dir / "rec" / "broken").mkdir()
        (self.dir / "rec" / "broken" / "gateway.json").write_text("{")
        out = manage(self.dir, "history", "import", "--recordings", str(self.dir / "rec")).stdout
        self.assertIn("1 added, 1 unreadable", out)
        self.assertIn("0 added", manage(self.dir, "history", "import", "--recordings", str(self.dir / "rec")).stdout)
        store = AuthStore(self.dir / "auth.db", self.dir / "auth-signing-key")
        self.assertEqual([c["id"] for c in store.list_conversations("alice")[0]], ["20261117-090000_qa-0000aaaa"])
        store.db.close()

    def test_cli_users_keys_invites_legacy(self):
        outputs = [manage(self.dir, "init").stdout]
        outputs.append(manage(self.dir, "user", "add", "alice", "--name", "Alice", "--max-sessions", "1").stdout)
        outputs.append(manage(self.dir, "key", "create", "alice", "--token-out", str(self.dir / "alice.token")).stdout)
        key = (self.dir / "alice.token").read_text().strip()
        self.assertEqual((self.dir / "alice.token").stat().st_mode & 0o777, 0o600)
        with self.assertRaises(subprocess.CalledProcessError):  # never overwrites
            manage(self.dir, "key", "create", "alice", "--token-out", str(self.dir / "alice.token"))
        with self.assertRaises(subprocess.CalledProcessError):  # no destination given
            manage(self.dir, "key", "create", "alice")
        printed = manage(self.dir, "key", "create", "alice", "--print-token").stdout.strip()
        self.assertTrue(printed.startswith("lck_"))
        outputs.append(manage(self.dir, "invite", "create", "--label", "trial",
                              "--code-out", str(self.dir / "invite.code")).stdout)
        outputs.append(manage(self.dir, "invite", "create", "--label", "annual", "--expires-hours", "8760",
                              "--code-out", str(self.dir / "annual.code")).stdout)
        with self.assertRaises(subprocess.CalledProcessError):
            manage(self.dir, "invite", "create", "--label", "too-long", "--expires-hours", "8760.1",
                   "--code-out", str(self.dir / "too-long.code"))
        outputs += [manage(self.dir, "user", "list").stdout, manage(self.dir, "key", "list").stdout,
                    manage(self.dir, "invite", "list").stdout, manage(self.dir, "audit").stdout]
        code = (self.dir / "invite.code").read_text().strip()
        joined = "\n".join(outputs)
        for secret in (key, code):
            self.assertNotIn(secret, joined)
        self.assertIn("alice", joined)
        manage(self.dir, "legacy", "disable")
        store = new_store(self.dir)
        with self.assertRaises(AuthError):
            store.authenticate_bearer(TOKEN)
        self.assertEqual(store.authenticate_bearer(key)[0]["max_sessions"], 1)
        manage(self.dir, "legacy", "enable")
        self.assertEqual(store.authenticate_bearer(TOKEN)[0]["id"], "legacy")
        manage(self.dir, "user", "set-role", "alice", "admin")
        with self.assertRaises(subprocess.CalledProcessError):  # last active admin
            manage(self.dir, "user", "set-role", "alice", "user")
        with self.assertRaises(subprocess.CalledProcessError):
            manage(self.dir, "user", "disable", "alice")
        manage(self.dir, "user", "set-role", "alice", "user", "--force")
        manage(self.dir, "user", "disable", "alice")
        with self.assertRaises(AuthError):
            store.authenticate_bearer(key)
        store.db.close()


class MockSso:
    """/auth/authorize and /auth/me like the shared SSO."""

    def __init__(self):
        outer = self
        self.identities = {
            "valid": {"user_id": "verified-subject", "tenant_key": "amphion", "name": "企业成员"},
            "foreign": {"user_id": "other", "tenant_key": "foreign"},
            "empty": {"user_id": "", "tenant_key": "amphion"},
            "oversized": {"user_id": "x" * 40000, "tenant_key": "amphion"},
        }

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                url = urlsplit(self.path)
                if url.path == "/auth/authorize":
                    outer.last_redirect = parse_qs(url.query)["redirect_uri"][0]
                    self.send_response(302)
                    self.send_header("Location", "https://feishu.example/")
                    self.end_headers()
                    return
                token = (self.headers.get("Authorization") or "")[7:]
                if url.path == "/auth/me" and token == "redirect":
                    self.send_response(302)
                    self.send_header("Location", "/auth/me")
                    self.end_headers()
                    return
                identity = outer.identities.get(token) if url.path == "/auth/me" else None
                body = json.dumps(identity).encode() if identity else b""
                self.send_response(200 if identity else 401)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class SsoTests(unittest.IsolatedAsyncioTestCase):
    CALLBACK = "https://livecode.amphiondev.com/auth/feishu/callback"

    def test_callback_validation(self):
        self.assertTrue(sso_mod.validate_callback(self.CALLBACK))
        for value in ["http://livecode.amphiondev.com/auth/feishu/callback",
                      "https://user:pass@livecode.amphiondev.com/auth/feishu/callback",
                      "https://livecode.amphiondev.com/other",
                      "https://livecode.amphiondev.com/auth/feishu/callback?redirect=evil",
                      "https://livecode.amphiondev.com/auth/feishu/callback#token",
                      "https://livecode.amphiondev.com/auth/feishu/callback?", ""]:
            self.assertFalse(sso_mod.validate_callback(value), value)
        self.assertFalse(sso_mod.Sso(self.CALLBACK, "", enabled=True).enabled)
        self.assertFalse(sso_mod.Sso("http://x/auth/feishu/callback", "amphion").enabled)
        self.assertFalse(sso_mod.Sso(self.CALLBACK, "amphion", enabled=False).enabled)
        self.assertTrue(sso_mod.Sso(self.CALLBACK, "amphion").enabled)

    def test_state_bound_expiring_single_use_and_bounded(self):
        sso = sso_mod.Sso(self.CALLBACK, "amphion")
        state = sso.issue()
        self.assertEqual(len(state), 64)
        self.assertFalse(sso.consume(state, ""))
        cookie = f"other=1; {sso_mod.STATE_COOKIE}={state}"
        self.assertFalse(sso.consume(state[:-1] + ("1" if state[-1] == "0" else "0"), cookie))
        self.assertTrue(sso.consume(state, cookie))
        self.assertFalse(sso.consume(state, cookie))
        expired = sso.issue(now=time.time() - sso_mod.STATE_TTL - 1)
        self.assertFalse(sso.consume(expired, f"{sso_mod.STATE_COOKIE}={expired}"))
        for _ in range(sso_mod.MAX_PENDING):
            sso.issue()
        self.assertIsNone(sso.issue())

    def test_verify_only_trusted_identity_and_tenant(self):
        mock = MockSso()
        try:
            sso = sso_mod.Sso(self.CALLBACK, "amphion", base=mock.base, timeout=2)
            self.assertEqual(sso.verify("valid"), ("verified-subject", "amphion", "企业成员"))
            for token in ["foreign", "empty", "oversized", "redirect", "invalid", "", "a\nb"]:
                with self.assertRaises(ValueError, msg=token):
                    sso.verify(token)
        finally:
            mock.close()

    async def test_start_and_callback_flow(self):
        mock = MockSso()
        temp = tempfile.TemporaryDirectory()
        store = new_store(Path(temp.name))
        logs = []

        class FakeGateway:
            user_active = {}

            class metrics:
                @staticmethod
                def inc(*args, **kwargs):
                    pass

        api = AuthApi(FakeGateway, store, sso_mod.Sso(self.CALLBACK, "amphion", base=mock.base, timeout=2),
                      lambda event, **f: logs.append((event, f)))

        def request(path, cookie=None):
            headers = {"cookie": cookie} if cookie else {}
            return Request("GET", path, headers, b"", "10.0.0.1")

        try:
            methods = await api.handle(request("/auth/methods"))
            self.assertEqual(json.loads(methods.body), {"ok": True, "feishu": True, "invite": True, "qwen_captions": False, "tts_lines": []})
            start = await api.handle(request("/auth/feishu/start"))
            self.assertEqual(start.status, 302)
            location = urlsplit(start.headers["Location"])
            self.assertEqual(f"{location.scheme}://{location.netloc}{location.path}", f"{mock.base}/auth/authorize")
            redirect_uri = parse_qs(location.query)["redirect_uri"][0]
            self.assertTrue(redirect_uri.startswith(self.CALLBACK + "?state="))
            state = parse_qs(urlsplit(redirect_uri).query)["state"][0]
            cookie = start.cookies[0].split(";")[0]
            self.assertIn("HttpOnly; Secure; SameSite=Lax; Path=/", start.cookies[0])
            self.assertTrue(cookie.startswith("__Host-livecode_sso="))

            def callback(token, state_value=state, cookie_value=cookie):
                return request(f"/auth/feishu/callback?state={state_value}&token={token}", cookie_value)

            done = await api.handle(callback("valid"))
            self.assertEqual(done.headers["Location"], "/app/")
            refresh = [c for c in done.cookies if c.startswith("__Secure-livecode_refresh=")][0]
            self.assertIn("HttpOnly; Secure; SameSite=Strict; Path=/auth", refresh)
            user = store.rotate_refresh(refresh.split(";")[0].split("=", 1)[1])[0]
            self.assertEqual((user["source"], user["display_name"]), ("feishu", "企业成员"))
            access = store.sign_access(user["id"])
            created = await api.handle(Request("POST", "/auth/keys", {"authorization": "Bearer " + access},
                                                b'{"name":"Feishu SDK","expires_days":7}', "10.0.0.1"))
            self.assertEqual(created.status, 200)
            key = json.loads(created.body)["key"]
            owner, credential = store.authenticate_bearer(key)
            self.assertEqual((owner["id"], credential[0]), (user["id"], "key"))
            catalog = await api.handle(Request("GET", "/v1/models", {"authorization": "Bearer " + key},
                                               b"", "10.0.0.1"))
            self.assertEqual(catalog.status, 200)
            self.assertEqual((await api.handle(callback("valid"))).headers["Location"],
                             "/app/?loginError=expired")  # state is single use

            async def fresh(token):
                started = await api.handle(request("/auth/feishu/start"))
                value = parse_qs(urlsplit(parse_qs(urlsplit(started.headers["Location"]).query)["redirect_uri"][0])
                                 .query)["state"][0]
                return await api.handle(callback(token, value, started.cookies[0].split(";")[0]))

            self.assertEqual((await fresh("foreign")).headers["Location"], "/app/?loginError=identity")
            again = await fresh("valid")  # same (tenant, user_id) -> same account
            self.assertEqual(again.headers["Location"], "/app/")
            self.assertEqual(len([u for u in store.list_users() if u["source"] == "feishu"]), 1)
            store.update_user(user["id"], status="disabled")
            self.assertEqual((await fresh("valid")).headers["Location"], "/app/?loginError=account")
            self.assertNotIn(state, json.dumps(logs, ensure_ascii=False))
            off = AuthApi(FakeGateway, store, sso_mod.Sso(enabled=False), lambda *a, **k: None)
            self.assertEqual(json.loads((await off.handle(request("/auth/methods"))).body)["feishu"], False)
            self.assertEqual((await off.handle(request("/auth/feishu/start"))).headers["Location"],
                             "/app/?loginError=unavailable")
        finally:
            mock.close()
            store.db.close()
            temp.cleanup()


class FakeWorker:
    """Echo worker with /healthz and optional /status; 'whoami' returns its port."""

    def __init__(self, status=None, stats_lag=None):
        self.port, self.status, self.stats_lag = unused_port(), status, stats_lag
        self.server = None

    async def __aenter__(self):
        async def echo(ws):
            with contextlib.suppress(Exception):
                if self.stats_lag is not None:
                    await ws.send(json.dumps({"type": "stats", "frame": 1, "backlog_frames": 0,
                                              "input_lag_ms": self.stats_lag, "frame_ms_p50": 20.5,
                                              "frame_ms_max": 31.0}))
                async for message in ws:
                    await ws.send(str(self.port) if message == "whoami" else message)

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")
            if request.path == "/status" and self.status is not None:
                return connection.respond(http.HTTPStatus.OK, json.dumps(self.status))

        self.server = await serve(echo, "127.0.0.1", self.port, process_request=health).__aenter__()
        return self

    async def __aexit__(self, *exc):
        self.server.close()
        await self.server.wait_closed()

    @property
    def url(self):
        return f"ws://127.0.0.1:{self.port}"


class GatewayHarness(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.legacy = self.dir / "access-token"
        self.admin = self.dir / "admin-token"
        write_secret(self.legacy, TOKEN)
        write_secret(self.admin, ADMIN)
        self.process = None
        self.log = self.dir / "gateway.log"
        self.secrets = [TOKEN, ADMIN]

    def log_handle(self):
        if getattr(self, "log_file", None):
            self.log_file.close()
        self.log_file = self.log.open("a")
        return self.log_file

    async def asyncTearDown(self):
        if self.process:
            self.process.terminate()
            await asyncio.to_thread(self.process.wait, 10)
            output = self.log.read_text()
            for secret in self.secrets + [p.read_text().strip() for p in self.dir.glob("*.token")]:
                self.assertNotIn(secret, output)
            for marker in ("access_token", "ticket=", "lck_", "lcr_", "lct_", "lcv1."):
                self.assertNotIn(marker, output)
        if getattr(self, "log_file", None):
            self.log_file.close()
        self.temp.cleanup()

    async def start(self, upstreams, **extra):
        if self.process:
            self.process.terminate()
            await asyncio.to_thread(self.process.wait, 10)
        self.port = unused_port()
        env = dict(os.environ, DUPLEX_TOKEN_FILE=str(self.legacy), DUPLEX_AUTH_DB=str(self.dir / "auth.db"),
                   DUPLEX_AUTH_SIGNING_KEY=str(self.dir / "auth-signing-key"),
                   DUPLEX_ADMIN_TOKEN_FILE=str(self.admin), DUPLEX_GATEWAY_HOST="127.0.0.1",
                   DUPLEX_GATEWAY_PORT=str(self.port), DUPLEX_UPSTREAMS=upstreams,
                   DUPLEX_HEALTH_CACHE_SECONDS="0", DUPLEX_STORE_CHECK_SECONDS="0.1")
        for key in ("DUPLEX_UPSTREAM", "LIVECODE_SSO_ENABLED", "DUPLEX_LEGACY_TOKEN_ENABLED"):
            env.pop(key, None)
        env.update({k: str(v) for k, v in extra.items()})
        self.process = subprocess.Popen([sys.executable, str(HERE / "auth_gateway.py")], env=env,
                                        stdout=self.log_handle(), stderr=subprocess.STDOUT)
        for _ in range(200):
            try:
                _, writer = await asyncio.open_connection("127.0.0.1", self.port)
                writer.close()
                await writer.wait_closed()
                return
            except OSError:
                await asyncio.sleep(0.02)
        self.fail("Gateway did not start: " + self.log.read_text())

    def add_user(self, uid, *args):
        manage(self.dir, "user", "add", uid, *args)
        manage(self.dir, "key", "create", uid, "--token-out", str(self.dir / f"{uid}.token"))
        return (self.dir / f"{uid}.token").read_text().strip()

    async def request(self, method, path, token=None, body=None, headers=None):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        lines = [f"{method} {path} HTTP/1.1", "Host: localhost", "Connection: close"]
        if token:
            lines.append(f"Authorization: Bearer {token}")
        payload = b""
        if body is not None:
            payload = json.dumps(body).encode()
            lines += ["Content-Type: application/json", f"Content-Length: {len(payload)}"]
        lines += [f"{k}: {v}" for k, v in (headers or {}).items()]
        writer.write(("\r\n".join(lines) + "\r\n\r\n").encode() + payload)
        await writer.drain()
        response = await asyncio.wait_for(reader.read(), 5)
        writer.close()
        await writer.wait_closed()
        head, _, content = response.partition(b"\r\n\r\n")
        header_lines = head.decode().split("\r\n")
        parsed = [tuple(x.strip() for x in line.split(":", 1)) for line in header_lines[1:]]
        text = content.decode()
        with contextlib.suppress(ValueError):
            text = json.loads(text)
        return int(header_lines[0].split(" ")[1]), parsed, text

    async def http(self, path, token=None):
        status, _, body = await self.request("GET", path, token)
        return status, body if isinstance(body, str) else json.dumps(body)

    async def status(self, path, token=None):
        return (await self.http(path, token))[0]

    def ws(self, token=None, query=False, ticket=None, origin=None):
        headers = {"Origin": origin} if origin else {}
        if ticket:
            return connect(f"ws://127.0.0.1:{self.port}/?ticket={ticket}", additional_headers=headers)
        if query:
            return connect(f"ws://127.0.0.1:{self.port}/?access_token={token}", additional_headers=headers)
        return connect(f"ws://127.0.0.1:{self.port}/",
                       additional_headers={"Authorization": f"Bearer {token}", **headers})

    async def expect_error(self, ws, code):
        frame = json.loads(await asyncio.wait_for(ws.recv(), 5))
        self.assertEqual((frame["type"], frame["code"]), ("error", code))
        self.assertTrue(frame["message"])
        with self.assertRaises(ConnectionClosed):
            await asyncio.wait_for(ws.recv(), 5)
        return ws.close_code

    async def expect_status(self, connector, status):
        with self.assertRaises(InvalidStatus) as caught:
            async with connector:
                pass
        self.assertEqual(caught.exception.response.status_code, status)

    async def echo_ok(self, ws, message="ping"):
        await ws.send(message)
        self.assertEqual(await asyncio.wait_for(ws.recv(), 5), message)


class GatewayTests(GatewayHarness):
    def test_sso_returns_to_the_host_the_user_came_from(self):
        import sso as sso_mod
        live, old = ("https://%s.amphiondev.com/auth/feishu/callback" % h for h in ("live", "livecode"))
        sso = sso_mod.Sso(f"{live},{old}", "tenant")
        self.assertTrue(sso.enabled)
        def returned(host):
            return parse_qs(urlsplit(sso.authorize_url("s" * 64, host)).query)["redirect_uri"][0].split("?")[0]
        self.assertEqual(returned("live.amphiondev.com"), live)
        self.assertEqual(returned("LIVECODE.amphiondev.com"), old)
        for other in (None, "", "evil.example", "livecode.amphiondev.com.evil.example", "live.amphiondev.com@evil"):
            self.assertEqual(returned(other), live)
        self.assertFalse(sso_mod.Sso(f"{live},http://evil.example/auth/feishu/callback", "tenant").enabled)

    async def test_account_prompt_profile_is_opt_in_and_requires_model_acknowledgment(self):
        starts = []
        acknowledge = True

        async def model(ws):
            with contextlib.suppress(ConnectionClosed):
                frame = json.loads(await ws.recv())
                starts.append(frame)
                ready = {"type": "session.ready"}
                if acknowledge and "account_qa_system" in frame:
                    ready["account_prompt_sha256"] = hashlib.sha256(
                        ("qa_system\0" + frame["account_qa_system"]).encode()).hexdigest()
                elif acknowledge and "account_instructions" in frame:
                    ready["account_prompt_sha256"] = hashlib.sha256(frame["account_instructions"].encode()).hexdigest()
                await ws.send(json.dumps(ready))
                await ws.wait_closed()

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        async with serve(model, "127.0.0.1", 0, process_request=health) as worker:
            port = worker.sockets[0].getsockname()[1]
            await self.start(f"ws://127.0.0.1:{port}=2", DUPLEX_ACCOUNT_PROMPT_TEST=1)
            key = self.add_user("alice")
            self.add_user("bob")
            store = new_store(self.dir)
            alice, bob = store.sign_access("alice"), store.sign_access("bob")
            self.assertEqual(await self.status("/auth/prompt-test", key), 403)
            instructions = "Answer in one sentence."
            body = {"instructions": instructions, "user_id": "bob"}
            path = "/auth/prompt-test"
            status, _, saved = await self.request("POST", path, alice, body, {"Origin": ORIGIN})
            self.assertEqual(status, 200)
            prompt_hash = saved["profile"]["sha256"]
            self.assertIsNone((await self.request("GET", path, bob))[2]["profile"])
            self.assertEqual((await self.request("GET", path, alice))[2]["profile"], saved["profile"])

            for user, requested in ((alice, True), (alice, False), (bob, False)):
                async with self.ws(user) as ws:
                    frame = {"type": "session.start", "mode": "qa", "account_instructions": "forged"}
                    if requested:
                        frame["prompt_test_sha256"] = prompt_hash
                    await ws.send(json.dumps(frame))
                    self.assertEqual(json.loads(await ws.recv()).get("account_prompt_sha256"),
                                     prompt_hash if requested else None)
                    self.assertEqual(starts[-1].get("account_instructions"), instructions if requested else None)

            replacement = {"instructions": instructions, "prompt_mode": "replace_qa"}
            headers = {"Origin": ORIGIN}
            self.assertEqual((await self.request("POST", path, alice, {**replacement, "prompt_mode": "other"}, headers))[0], 400)
            status, _, saved = await self.request("POST", path, alice, replacement, headers)
            self.assertEqual(status, 200)
            self.assertEqual(saved["profile"]["prompt_mode"], "replace_qa")
            self.assertEqual((await self.request("GET", path, alice))[2]["profile"], saved["profile"])
            replacement_hash = saved["profile"]["sha256"]
            self.assertNotEqual(replacement_hash, prompt_hash)

            for user, requested in ((alice, True), (alice, False), (bob, False)):
                async with self.ws(user) as ws:
                    frame = {"type": "session.start", "mode": "qa", "account_qa_system": "forged"}
                    if requested:
                        frame["prompt_test_sha256"] = replacement_hash
                    await ws.send(json.dumps(frame))
                    self.assertEqual(json.loads(await ws.recv()).get("account_prompt_sha256"),
                                     replacement_hash if requested else None)
                    self.assertEqual(starts[-1].get("account_qa_system"), instructions if requested else None)
                    self.assertNotIn("account_instructions", starts[-1])

            async with self.ws(alice) as ws:
                await ws.send(json.dumps({"type": "session.start", "mode": "delegation",
                                          "prompt_test_sha256": replacement_hash}))
                await self.expect_error(ws, "prompt_test_unavailable")

            async with self.ws(bob) as ws:
                await ws.send(json.dumps({"type": "session.start", "prompt_test_sha256": replacement_hash}))
                await self.expect_error(ws, "prompt_test_unavailable")
            async with self.ws(alice) as ws:
                await ws.send(json.dumps({"type": "session.start", "prompt_test_sha256": prompt_hash}))
                await self.expect_error(ws, "prompt_test_unavailable")
            acknowledge = False
            async with self.ws(alice) as ws:
                await ws.send(json.dumps({"type": "session.start", "prompt_test_sha256": replacement_hash}))
                await self.expect_error(ws, "prompt_test_unavailable")
            self.assertIsNone((await self.request("DELETE", path, alice, headers={"Origin": ORIGIN}))[2]["profile"])

    async def test_account_system_prompt_applies_to_normal_calls(self):
        starts = []
        acknowledge = True

        async def model(ws):
            with contextlib.suppress(ConnectionClosed):
                frame = json.loads(await ws.recv())
                starts.append(frame)
                ready = {"type": "session.ready"}
                if acknowledge and "account_qa_system" in frame:
                    ready["account_prompt_sha256"] = hashlib.sha256(
                        ("qa_system\0" + frame["account_qa_system"]).encode()).hexdigest()
                elif acknowledge and "account_instructions" in frame:
                    ready["account_prompt_sha256"] = hashlib.sha256(frame["account_instructions"].encode()).hexdigest()
                await ws.send(json.dumps(ready))
                await ws.wait_closed()

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        async def call(user, mode="qa", **extra):
            async with self.ws(user) as ws:
                await ws.send(json.dumps({"type": "session.start", "mode": mode, **extra}))
                ready = json.loads(await asyncio.wait_for(ws.recv(), 5))
                self.assertEqual(ready["type"], "session.ready")
                return starts[-1], ready

        async with serve(model, "127.0.0.1", 0, process_request=health) as worker:
            port = worker.sockets[0].getsockname()[1]
            await self.start(f"ws://127.0.0.1:{port}=4", DUPLEX_ACCOUNT_PROMPT_TEST=1)
            alice_key = self.add_user("alice")
            self.add_user("bob")
            manage(self.dir, "user", "add", "root", "--name", "Root")
            manage(self.dir, "user", "set-role", "root", "admin")
            store = new_store(self.dir)
            alice, bob, root = (store.sign_access(u) for u in ("alice", "bob", "root"))
            store.db.close()
            self.secrets += [alice, bob, root]
            H = {"Origin": ORIGIN}
            path = "/auth/prompt-test"
            text = "回答尽量简短。"

            # Read: limit and block state come with the (empty) profile.
            status, _, body = await self.request("GET", path, alice)
            self.assertEqual((status, body["profile"], body["max_chars"], body["admin_blocked"]),
                             (200, None, 4000, False))
            self.assertEqual((await self.request("POST", path, alice, {"instructions": text,
                                                                       "apply_to_calls": "yes"}, H))[0], 400)
            # Saved but switched off: a normal call carries nothing, client-supplied fields are still stripped.
            status, _, saved = await self.request("POST", path, alice, {"instructions": text}, H)
            self.assertEqual((status, saved["profile"]["apply_to_calls"]), (200, False))
            start, ready = await call(alice, account_instructions="forged", account_qa_system="forged")
            self.assertNotIn("account_instructions", start)
            self.assertNotIn("account_qa_system", start)
            self.assertNotIn("account_prompt_sha256", ready)

            # Switched on: injected into Q&A and delegation calls, for access tokens and personal keys alike.
            status, _, saved = await self.request("POST", path, alice, {"instructions": text, "apply_to_calls": True}, H)
            self.assertEqual((status, saved["profile"]["apply_to_calls"]), (200, True))
            self.assertEqual((await self.request("GET", path, alice))[2]["profile"], saved["profile"])
            # The prompt lab saves without the switch: it stays on.
            status, _, kept = await self.request("POST", path, alice, {"instructions": text}, H)
            self.assertTrue(kept["profile"]["apply_to_calls"])
            append_hash = saved["profile"]["sha256"]
            for user, mode in ((alice, "qa"), (alice, "delegation"), (alice_key, "qa")):
                start, ready = await call(user, mode, account_instructions="forged")
                self.assertEqual(start.get("account_instructions"), text)
                self.assertNotIn("account_qa_system", start)
                self.assertEqual(ready.get("account_prompt_sha256"), append_hash)
            start, ready = await call(bob, account_instructions="forged")
            self.assertNotIn("account_instructions", start)

            # Whole replacement: voice Q&A only; delegation keeps its default prompt.
            status, _, saved = await self.request("POST", path, alice, {"instructions": text, "prompt_mode": "replace_qa",
                                                                        "apply_to_calls": True}, H)
            start, ready = await call(alice, "qa", account_instructions="forged")
            self.assertEqual((start.get("account_qa_system"), start.get("mode")), (text, "qa"))
            self.assertNotIn("account_instructions", start)
            self.assertEqual(ready.get("account_prompt_sha256"), saved["profile"]["sha256"])
            start, ready = await call(alice, "delegation", account_qa_system="forged")
            self.assertNotIn("account_qa_system", start)
            self.assertNotIn("account_instructions", start)

            # The model did not load it: the call ends with a plain-language error.
            acknowledge = False
            async with self.ws(alice) as ws:
                await ws.send(json.dumps({"type": "session.start", "mode": "qa"}))
                await self.expect_error(ws, "account_prompt_unavailable")
            acknowledge = True

            # Admin: summary in the user list, text on request, block / restore — all audited.
            status, _, page = await self.request("GET", "/admin/users?q=alice", root)
            summary = page["users"][0]["system_prompt"]
            self.assertEqual((summary["saved"], summary["apply_to_calls"], summary["blocked"]), (True, True, False))
            self.assertEqual((await self.request("GET", "/admin/users/alice/system-prompt", bob))[0], 403)
            self.assertEqual((await self.request("GET", "/admin/users/nobody/system-prompt", root))[0], 404)
            status, _, detail = await self.request("GET", "/admin/users/alice/system-prompt", root)
            self.assertEqual((status, detail["profile"]["instructions"], detail["blocked"]), (200, text, False))
            status, _, body = await self.request("POST", "/admin/users/alice/system-prompt-block", root, {}, H)
            self.assertEqual((status, body["system_prompt"]["blocked"], body["user"]["system_prompt"]["blocked"]),
                             (200, True, True))
            self.assertTrue((await self.request("GET", path, alice))[2]["admin_blocked"])
            start, ready = await call(alice, "qa")
            self.assertNotIn("account_qa_system", start)
            self.assertNotIn("account_prompt_sha256", ready)
            # A prompt-lab trial is the user's explicit choice and still works while blocked.
            start, ready = await call(alice, "qa", prompt_test_sha256=saved["profile"]["sha256"])
            self.assertEqual(start.get("account_qa_system"), text)
            status, _, body = await self.request("POST", "/admin/users/alice/system-prompt-restore", root, {}, H)
            self.assertEqual((status, body["system_prompt"]["blocked"]), (200, False))
            start, _ = await call(alice, "qa")
            self.assertEqual(start.get("account_qa_system"), text)
            status, _, audit = await self.request("GET", "/admin/audit?user=alice&limit=200", root)
            actions = [e["action"] for e in audit["entries"]]
            for action in ("admin.system_prompt.view", "system_prompt.block", "system_prompt.restore", "prompt_test.save"):
                self.assertIn(action, actions)
            # Switching off stops it again.
            await self.request("POST", path, alice, {"instructions": text, "prompt_mode": "replace_qa",
                                                     "apply_to_calls": False}, H)
            start, _ = await call(alice, "qa")
            self.assertNotIn("account_qa_system", start)

    async def test_account_system_prompt_hidden_without_flag(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=2")
            self.add_user("alice")
            manage(self.dir, "user", "add", "root", "--name", "Root")
            manage(self.dir, "user", "set-role", "root", "admin")
            store = new_store(self.dir)
            store.save_prompt_test("alice", "Be brief.", apply_to_calls=True)
            alice, root = store.sign_access("alice"), store.sign_access("root")
            store.db.close()
            self.secrets += [alice, root]
            self.assertEqual(await self.status("/auth/prompt-test", alice), 404)
            self.assertEqual(await self.status("/admin/users/alice/system-prompt", root), 404)
            status, _, body = await self.request("POST", "/admin/users/alice/system-prompt-block", root, {},
                                                 {"Origin": ORIGIN})
            self.assertEqual(status, 404)
            status, _, page = await self.request("GET", "/admin/users?q=alice", root)
            self.assertNotIn("system_prompt", page["users"][0])

    async def test_personal_sk_model_api_and_isolation(self):
        alice_key = self.add_user("alice")
        self.add_user("bob")
        store = new_store(self.dir)
        # Feishu subjects are owner identifiers, never display names.
        store.db.execute("UPDATE users SET source='feishu', external_id='feishu:amphion:test-alice' WHERE id='alice'")
        alice_access, bob_access = store.sign_access("alice"), store.sign_access("bob")
        store.db.close()
        async with FakeWorker() as worker:
            await self.start(worker.url + "=4")
            status, _, result = await self.request("POST", "/auth/keys", alice_access,
                                                  {"name": "开发环境", "expires_days": 7})
            self.assertEqual(status, 200)
            key, key_id = result["key"], result["id"]
            self.secrets.append(key)
            for token in (None, "invalid"):
                self.assertEqual(await self.status("/v1/models", token), 401)
            for token in (alice_key, key, alice_access):
                status, headers, catalog = await self.request("GET", "/v1/models", token)
                self.assertEqual(status, 200)
                self.assertIn(("Cache-Control", "no-store"), headers)
                self.assertEqual(catalog["data"][0]["id"], "flexislm")
                self.assertEqual(catalog["data"][0]["input_audio"]["sample_rate"], 16000)
                self.assertNotIn(key, json.dumps(catalog))
            self.assertEqual(await self.status("/v1/models?access_token=" + key), 401)
            status, _, listing = await self.request("GET", "/auth/keys", alice_access)
            self.assertEqual(status, 200)
            self.assertEqual(listing["keys"][-1]["name"], "开发环境")
            self.assertNotIn(key, json.dumps(listing))
            status, _, other = await self.request("GET", "/auth/keys", bob_access)
            self.assertEqual(status, 200)
            self.assertNotIn(key_id, json.dumps(other))
            self.assertEqual((await self.request("DELETE", "/auth/keys/" + key_id, bob_access))[0], 404)
            for method, path in [("GET", "/auth/keys"), ("POST", "/auth/keys"),
                                 ("DELETE", "/auth/keys/" + key_id)]:
                self.assertEqual((await self.request(method, path, key, {}))[0], 403)
            for body in ({"name": " "}, {"name": "x" * 65}, {"name": []},
                         {"expires_days": True}, {"expires_days": 0}, {"expires_days": 366}):
                self.assertEqual((await self.request("POST", "/auth/keys", alice_access, body))[0], 400)
            base = f"ws://127.0.0.1:{self.port}/v1/realtime"
            for suffix in ("?model=unknown", "?model=", "?model=flexislm&model=flexislm"):
                await self.expect_status(connect(base + suffix, additional_headers={"Authorization": "Bearer " + key}), 400)
            await self.expect_status(connect(base + "?access_token=" + key), 401)
            async with connect(base + "?model=flexislm", additional_headers={"Authorization": "Bearer " + key}) as ws:
                await self.echo_ok(ws, '{"type":"session.start","mode":"qa"}')
                await self.echo_ok(ws, b"\x01\x02" * 320)
                status, _, ticket = await self.request("POST", "/auth/ws-ticket", key, {})
                self.assertEqual(status, 200)
                async with connect(base + "?model=flexislm&ticket=" + ticket["ticket"]) as browser:
                    await self.echo_ok(browser)
                self.assertEqual((await self.request("DELETE", "/auth/keys/" + key_id, alice_access))[0], 200)
                self.assertEqual(await self.expect_error(ws, "revoked"), 1008)
            self.assertEqual(await self.status("/v1/models", key), 401)
            await self.expect_status(connect(base, additional_headers={"Authorization": "Bearer " + key}), 401)
            store = new_store(self.dir)
            expired_id, expired = store.create_key("alice", "expired", 1)
            store.db.execute("UPDATE api_keys SET expires=? WHERE id=?", (time.time() - 1, expired_id))
            store.update_user("bob", status="disabled")
            store.db.close()
            self.secrets.append(expired)
            self.assertEqual(await self.status("/v1/models", expired), 401)
            self.assertEqual(await self.status("/v1/models", bob_access), 401)

    async def test_hosted_credential_only_from_the_workspace_network(self):
        self.add_user("hosted-src")
        store = new_store(self.dir)
        token = store.sign_hosted("hosted-src", "srv-src")
        self.secrets.append(token)
        store.db.close()
        async with FakeWorker() as worker:
            # Elsewhere (127.0.0.1 is not in the list): no ticket, no bearer agent connection.
            await self.start(worker.url, DUPLEX_HOSTED_AGENT_SOURCES="10.9.9.9/32")
            status, _, result = await self.request("POST", "/auth/ws-ticket", token, {"purpose": "agent"})
            self.assertEqual((status, result.get("error")), (403, "hosted_wrong_source"))
            with self.assertRaises(Exception):
                async with connect(f"ws://127.0.0.1:{self.port}/agent", additional_headers={"Authorization": "Bearer " + token},
                                   subprotocols=[AGENT_PROTOCOL]) as ws:
                    await ws.recv()
            # From the workspace network both work.
            await self.start(worker.url, DUPLEX_HOSTED_AGENT_SOURCES="10.9.9.9/32, 127.0.0.0/8")
            status, _, result = await self.request("POST", "/auth/ws-ticket", token, {"purpose": "agent"})
            self.assertEqual(status, 200)
            async with connect(f"ws://127.0.0.1:{self.port}/agent", additional_headers={"Authorization": "Bearer " + token},
                               subprotocols=[AGENT_PROTOCOL]) as ws:
                await ws.send(json.dumps({"type": "agent.hello", "agent_id": "srv-src", "name": "c", "workspace": "w"}))
                self.assertEqual(json.loads(await ws.recv())["type"], "agent.ready")

    async def test_hosted_credential_is_agent_only_even_for_admin(self):
        self.add_user("hosted-admin", "--role", "admin")
        store = new_store(self.dir)
        token = store.sign_hosted("hosted-admin", "srv-test")
        owner = store.sign_access("hosted-admin")
        self.secrets.extend([token, owner])
        store.db.close()
        async with FakeWorker() as worker:
            await self.start(worker.url)
            for path in ("/metrics", "/status", "/healthz", "/auth/me", "/auth/keys",
                         "/auth/agents", "/auth/hosted", "/admin/users"):
                self.assertIn(await self.status(path, token), (401, 403), path)
            await self.expect_status(self.ws(token), 401)
            status, _, _ = await self.request("POST", "/auth/ws-ticket", token, {"purpose": "voice"})
            self.assertEqual(status, 403)
            status, _, result = await self.request("POST", "/auth/ws-ticket", token, {"purpose": "agent"})
            self.assertEqual(status, 200)
            async with connect(f"ws://127.0.0.1:{self.port}/agent?ticket={result['ticket']}",
                               subprotocols=[AGENT_PROTOCOL]) as ws:
                await ws.send(json.dumps({"type": "agent.hello", "agent_id": "srv-other", "name": "test", "workspace": "test"}))
                self.assertEqual(json.loads(await ws.recv())["type"], "error")
            async with connect(f"ws://127.0.0.1:{self.port}/agent", additional_headers={"Authorization": "Bearer " + token},
                               subprotocols=[AGENT_PROTOCOL]) as ws:
                await ws.send(json.dumps({"type": "agent.hello", "agent_id": "srv-test", "name": "container-id", "workspace": "workspace"}))
                self.assertEqual(json.loads(await ws.recv())["type"], "agent.ready")
                status, _, result = await self.request("GET", "/auth/agents", owner)
                self.assertEqual(status, 200)
                self.assertEqual(result["agents"][0]["kind"], "server")
                self.assertEqual(result["agents"][0]["name"], "服务端 Agent")
                self.assertEqual(result["agents"][0]["workspace"], "我的工作区")
                async with self.ws(owner) as voice:
                    await voice.send(json.dumps({"type": "session.start", "mode": "delegation", "agent_id": "srv-test",
                                                 "memories": [f"note {i}" for i in range(50)]}))
                    attached = json.loads(await asyncio.wait_for(ws.recv(), 5))
                    await ws.send(json.dumps({"type": "session.memories", "session_id": attached["session_id"], "memories": []}))
                    started = json.loads(await asyncio.wait_for(voice.recv(), 5))
                    from agent_bridge import HOSTED_REALTIME_POLICY
                    self.assertEqual(started["memories"][0], HOSTED_REALTIME_POLICY)
                    self.assertEqual(len(started["memories"]), 50)

    async def test_auth_and_unavailable_model(self):
        await self.start(f"ws://127.0.0.1:{unused_port()}")
        self.assertEqual(await self.status("/healthz"), 401)
        self.assertEqual(await self.status("/healthz", "wrong"), 401)
        self.assertEqual(await self.status("/healthz", TOKEN), 503)
        await self.expect_status(connect(f"ws://127.0.0.1:{self.port}/"), 401)
        await self.expect_status(self.ws(TOKEN), 503)

    async def test_legacy_and_api_key_forwarding(self):
        alice = self.add_user("alice")
        async with FakeWorker() as worker:
            await self.start(worker.url + "=4")
            self.assertEqual(await self.status("/healthz", TOKEN), 200)
            self.assertEqual(await self.status("/healthz", alice), 200)
            self.assertEqual(await self.status("/unknown", TOKEN), 404)
            for token, query in [(TOKEN, False), (TOKEN, True), (alice, False)]:
                async with self.ws(token, query) as ws:
                    for message in ('{"type":"session.start","mode":"qa"}', b"\x00\x01" * 1280):
                        await self.echo_ok(ws, message)
            await self.expect_status(self.ws(alice, query=True), 401)  # long-lived keys never in URLs
        log = self.log.read_text()
        self.assertIn('"user":"alice"', log)
        self.assertIn('"user":"legacy"', log)
        self.assertIn('"event":"session_end"', log)

    async def test_busy_least_loaded_and_queue(self):
        async with FakeWorker() as a, FakeWorker() as b:
            await self.start(f"{a.url}=1,{b.url}=1", DUPLEX_QUEUE_TIMEOUT=0)
            async with self.ws(TOKEN) as one, self.ws(TOKEN) as two:
                ports = set()
                for ws in (one, two):
                    await ws.send("whoami")
                    ports.add(int(await asyncio.wait_for(ws.recv(), 5)))
                self.assertEqual(ports, {a.port, b.port})
                async with self.ws(TOKEN) as three:
                    self.assertEqual(await self.expect_error(three, "busy"), 1013)
            code, metrics = await self.http("/metrics", ADMIN)
            self.assertEqual(code, 200)
            self.assertIn('livecode_gateway_refusals_total{reason="busy"} 1', metrics)

    async def test_wait_queue_admits_when_slot_frees(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1", DUPLEX_QUEUE_TIMEOUT=3)
            first = await self.ws(TOKEN)
            async with self.ws(TOKEN) as second:
                self.assertEqual(json.loads(await asyncio.wait_for(second.recv(), 5)), {"type": "queue", "position": 1})
                await second.send("hello")  # held while queued, forwarded on admission
                await asyncio.sleep(0.3)
                await first.close()
                self.assertEqual(await asyncio.wait_for(second.recv(), 5), "hello")
            async with self.ws(TOKEN) as holder:
                await self.echo_ok(holder)
                async with self.ws(TOKEN) as waiter:
                    self.assertEqual(json.loads(await asyncio.wait_for(waiter.recv(), 5))["type"], "queue")
                    self.assertEqual(await self.expect_error(waiter, "queue_timeout"), 1013)

    async def test_queue_positions_held_text_and_dropped_audio(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1", DUPLEX_QUEUE_TIMEOUT=10)
            holder = await self.ws(TOKEN)
            await self.echo_ok(holder)
            async with self.ws(TOKEN) as one, self.ws(TOKEN) as two:
                self.assertEqual(json.loads(await asyncio.wait_for(one.recv(), 5)), {"type": "queue", "position": 1})
                self.assertEqual(json.loads(await asyncio.wait_for(two.recv(), 5)), {"type": "queue", "position": 2})
                _, body = await self.http("/status", ADMIN)
                self.assertEqual([q["position"] for q in json.loads(body)["queue"]], [1, 2])
                await one.send('{"type":"session.start","mode":"qa"}')
                await one.send(b"\x00" * 2560)  # stale audio while queued is dropped
                await asyncio.sleep(0.2)
                await holder.close()
                self.assertEqual(await asyncio.wait_for(one.recv(), 5), '{"type":"session.start","mode":"qa"}')
                self.assertEqual(json.loads(await asyncio.wait_for(two.recv(), 5)), {"type": "queue", "position": 1})
                await self.echo_ok(one, b"\x01")  # the next binary message is the echo of live audio
                await one.close()
                await self.echo_ok(two, "admitted")

    async def test_per_user_and_daily_limits(self):
        alice = self.add_user("alice", "--max-sessions", "1")
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=4")
            async with self.ws(alice) as one:
                await self.echo_ok(one)
                async with self.ws(alice) as two:
                    self.assertEqual(await self.expect_error(two, "user_limit"), 1008)
                async with self.ws(TOKEN) as other:  # other users are unaffected
                    await self.echo_ok(other)
            store = new_store(self.dir)
            store.update_user("alice", daily_seconds=1)
            store.db.close()
            async with self.ws(alice) as ws:
                await self.echo_ok(ws)
                self.assertEqual(await self.expect_error(ws, "daily_limit"), 1008)
            async with self.ws(alice) as ws:
                await self.expect_error(ws, "daily_limit")

    async def test_idle_timeout_and_keepalive(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=2", DUPLEX_IDLE_TIMEOUT=0.6)
            async with self.ws(TOKEN) as busy, self.ws(TOKEN) as idle:
                for _ in range(10):  # 1.2 s of packets keeps a session alive
                    await busy.send(b"\x00" * 2560)
                    await busy.recv()
                    await asyncio.sleep(0.12)
                self.assertEqual(await self.expect_error(idle, "idle_timeout"), 1000)
                await self.echo_ok(busy, b"\x00")

    async def test_max_duration(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1", DUPLEX_MAX_SESSION_SECONDS=0.5)
            async with self.ws(TOKEN) as ws:
                await self.echo_ok(ws)
                await self.expect_error(ws, "max_duration")

    async def test_revocation_closes_live_sessions(self):
        alice = self.add_user("alice")
        bob = self.add_user("bob")
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=4", DUPLEX_STORE_CHECK_SECONDS=60)
            async with self.ws(alice) as a, self.ws(bob) as b, self.ws(TOKEN) as c:
                for ws in (a, b, c):
                    await self.echo_ok(ws)
                key_id = [line.split()[0] for line in manage(self.dir, "key", "list", "alice").stdout.splitlines()[1:]]
                manage(self.dir, "key", "revoke", key_id[0])
                manage(self.dir, "user", "disable", "bob")
                manage(self.dir, "legacy", "disable")
                self.process.send_signal(signal.SIGHUP)  # check interval is 60 s: only SIGHUP re-checks
                for ws in (a, b, c):
                    self.assertEqual(await self.expect_error(ws, "revoked"), 1008)
            for token in (alice, bob, TOKEN):
                self.assertEqual(await self.status("/healthz", token), 401)

    async def test_legacy_config_switch(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1", DUPLEX_LEGACY_TOKEN_ENABLED=0)
            self.assertEqual(await self.status("/healthz", TOKEN), 401)
            await self.expect_status(self.ws(TOKEN, query=True), 401)

    async def test_invite_refresh_ticket_and_origin(self):
        manage(self.dir, "invite", "create", "--label", "trial", "--max-uses", "2",
               "--code-out", str(self.dir / "invite.token"))
        code = (self.dir / "invite.token").read_text().strip()
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=4")
            status, _, body = await self.request("GET", "/auth/methods")
            self.assertEqual((status, body), (200, {"ok": True, "feishu": False, "invite": True, "qwen_captions": False, "tts_lines": ["standard"],
                                       "ui_theme": "wave"}))
            status, _, body = await self.request("POST", "/auth/invite/redeem", body={"code": code},
                                                 headers={"Origin": ORIGIN})
            self.assertEqual((status, body["error"]), (400, "display_name_required"))
            status, _, body = await self.request("POST", "/auth/invite/redeem",
                                                 body={"code": code, "display_name": "Guest"},
                                                 headers={"Origin": "https://evil.example"})
            self.assertEqual((status, body["error"]), (403, "origin_not_allowed"))
            # App client: tokens in the body.
            status, _, app = await self.request("POST", "/auth/invite/redeem",
                                                body={"code": code, "display_name": "Guest", "client": "app"})
            self.assertEqual(status, 200)
            self.secrets += [app["access_token"], app["refresh_token"]]
            self.assertEqual(app["user"]["source"], "invite")
            # Web client: refresh token only as an HttpOnly cookie.
            status, headers, web = await self.request("POST", "/auth/invite/redeem",
                                                      body={"code": code, "display_name": "Web"},
                                                      headers={"Origin": ORIGIN})
            self.assertEqual(status, 200)
            self.assertNotIn("refresh_token", web)
            cookie = [v for k, v in headers if k.lower() == "set-cookie"][0]
            self.assertIn("HttpOnly; Secure; SameSite=Strict; Path=/auth", cookie)
            self.assertIn(("Access-Control-Allow-Origin", ORIGIN), headers)
            pair = cookie.split(";")[0]
            status, _, body = await self.request("POST", "/auth/refresh", headers={"Cookie": pair})
            self.assertEqual((status, body["error"]), (403, "origin_required"))  # cookie needs a same-site Origin
            status, headers, body = await self.request("POST", "/auth/refresh",
                                                       headers={"Cookie": pair, "Origin": ORIGIN})
            self.assertEqual(status, 200)
            # Refresh rotation and reuse detection (app flow).
            status, _, rotated = await self.request("POST", "/auth/refresh",
                                                    body={"refresh_token": app["refresh_token"]})
            self.assertEqual(status, 200)
            self.secrets.append(rotated["refresh_token"])
            status, _, body = await self.request("POST", "/auth/refresh",
                                                 body={"refresh_token": app["refresh_token"]})
            self.assertEqual((status, body["error"]), (401, "token_reused"))
            status, _, body = await self.request("POST", "/auth/refresh",
                                                 body={"refresh_token": rotated["refresh_token"]})
            self.assertEqual(status, 401)
            # Tickets: single use, WebSocket only; access tokens and keys can mint them.
            access = rotated["access_token"]
            status, _, me = await self.request("GET", "/auth/me", access)
            self.assertEqual((status, me["user"]["display_name"]), (200, "Guest"))
            status, _, minted = await self.request("POST", "/auth/ws-ticket", access)
            self.assertEqual((status, minted["expires_in"]), (200, 60))
            self.assertEqual(await self.status(f"/healthz?ticket={minted['ticket']}"), 401)
            async with self.ws(ticket=minted["ticket"], origin=ORIGIN) as ws:
                await self.echo_ok(ws)
            await self.expect_status(self.ws(ticket=minted["ticket"]), 401)
            status, _, minted = await self.request("POST", "/auth/ws-ticket", access)
            await self.expect_status(self.ws(ticket=minted["ticket"], origin="https://evil.example"), 403)
            async with self.ws(access) as ws:  # header-capable clients may use the access token directly
                await self.echo_ok(ws)
            # Personal keys via the API: shown once, then listed without the secret, revocable.
            status, _, created = await self.request("POST", "/auth/keys", access, {"name": "script", "expires_days": 30})
            self.assertTrue(created["key"].startswith("lck_"))
            self.secrets.append(created["key"])
            status, _, listed = await self.request("GET", "/auth/keys", access)
            self.assertNotIn(created["key"], json.dumps(listed))
            status, _, body = await self.request("POST", "/auth/keys", created["key"], {"name": "x"})
            self.assertEqual((status, body["error"]), (403, "access_token_required"))
            status, _, minted = await self.request("POST", "/auth/ws-ticket", created["key"])
            self.assertEqual(status, 200)
            status, _, _ = await self.request("DELETE", f"/auth/keys/{created['id']}", access)
            self.assertEqual(status, 200)
            self.assertEqual(await self.status("/healthz", created["key"]), 401)
            status, _, _ = await self.request("POST", "/auth/ws-ticket")
            self.assertEqual(status, 401)

    async def test_rate_limits_and_device_flow(self):
        alice = self.add_user("alice")
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=2", DUPLEX_RATE_REDEEM=3)
            codes = []
            for _ in range(4):
                status, _, body = await self.request("POST", "/auth/invite/redeem",
                                                     body={"code": "AAAA-BBBB-CCCC", "display_name": "x"})
                codes.append(status)
            self.assertEqual(codes, [400, 400, 400, 429])
            status, _, grant = await self.request("POST", "/auth/device/code", body={"client_name": "pi laptop"})
            self.assertEqual(status, 200)
            self.assertTrue(grant["verification_uri"].endswith("/app/device"))
            status, _, body = await self.request("POST", "/auth/device/token", body={"device_code": grant["device_code"]})
            self.assertEqual(body["error"], "authorization_pending")
            store = new_store(self.dir)
            access = store.sign_access("alice")
            store.db.close()
            status, _, looked = await self.request("GET", f"/auth/device?user_code={grant['user_code']}", access)
            self.assertEqual(looked["client_name"], "pi laptop")
            status, _, _ = await self.request("POST", "/auth/device/approve", access, {"user_code": grant["user_code"]})
            self.assertEqual(status, 200)
            await asyncio.sleep(5.1)  # respect the polling interval
            status, _, tokens = await self.request("POST", "/auth/device/token",
                                                   body={"device_code": grant["device_code"]})
            self.assertEqual((status, tokens["user"]["id"]), (200, "alice"))
            self.secrets += [tokens["refresh_token"], tokens["access_token"], grant["device_code"], alice]
            status, _, devices = await self.request("GET", "/auth/sessions", tokens["access_token"])
            self.assertEqual(devices["devices"][0]["client"], "pi")
            status, _, _ = await self.request("POST", "/auth/logout", body={"refresh_token": tokens["refresh_token"]})
            status, _, body = await self.request("POST", "/auth/refresh", body={"refresh_token": tokens["refresh_token"]})
            self.assertEqual(status, 401)

    async def test_metrics_and_status_admin_only(self):
        async with FakeWorker(stats_lag=120) as worker:
            await self.start(f"{worker.url}=2")
            for token, expected in [(None, 401), ("wrong", 401), (TOKEN, 403), (ADMIN, 200)]:
                self.assertEqual(await self.status("/metrics", token), expected)
                self.assertEqual(await self.status("/status", token), expected)
            await self.expect_status(self.ws(ADMIN), 403)  # the admin token is not a session token
            async with self.ws(TOKEN) as ws:
                json.loads(await asyncio.wait_for(ws.recv(), 5))  # stats frame
                await ws.send(b"\x01" * 100)
                await ws.recv()
                _, body = await self.http("/status", ADMIN)
                state = json.loads(body)
                self.assertEqual(state["workers"][0]["active"], 1)
                self.assertEqual(state["sessions"][0]["user"], "legacy")
                self.assertEqual(state["sessions"][0]["input_lag_ms"], 120)
                self.assertTrue(state["legacy_enabled"])
            await asyncio.sleep(0.2)
            _, metrics = await self.http("/metrics", ADMIN)
            for needle in ['livecode_gateway_sessions_total{user="legacy",worker="127.0.0.1:',
                           'livecode_gateway_bytes_total{direction="in",user="legacy"} 100',
                           'livecode_gateway_refusals_total{reason="unauthorized"}',
                           'livecode_gateway_session_duration_seconds_count 1',
                           'livecode_gateway_input_lag_ms_bucket{le="200"} 1',
                           'livecode_gateway_worker_capacity{worker="127.0.0.1:']:
                self.assertIn(needle, metrics)
            self.assertNotIn(TOKEN, metrics + body)

    async def test_admin_api(self):
        carol = self.add_user("carol")
        for uid in ("alice", "bob"):
            manage(self.dir, "user", "add", uid, "--name", uid.title())
        manage(self.dir, "user", "set-role", "alice", "admin")
        store = new_store(self.dir)
        alice, bob, carol_access = (store.sign_access(u) for u in ("alice", "bob", "carol"))
        store.db.close()
        self.secrets += [alice, bob, carol_access]
        H = {"Origin": ORIGIN}
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=4")
            # Only access tokens of active admins.
            for token, expected in [(None, (401, "missing_token")), (bob, (403, "not_admin")),
                                    (carol, (403, "access_token_required")), (ADMIN, (403, "access_token_required")),
                                    (TOKEN, (403, "access_token_required"))]:
                status, _, body = await self.request("GET", "/admin/users", token)
                self.assertEqual((status, body["error"]), expected)
            status, _, body = await self.request("POST", "/admin/users/bob/disable", alice, {},
                                                 {"Origin": "https://evil.example"})
            self.assertEqual((status, body["error"]), (403, "origin_not_allowed"))
            # Users: search, paging, limits, role, approve.
            status, _, page = await self.request("GET", "/admin/users?q=ali&limit=10", alice)
            self.assertEqual((status, page["total"], page["users"][0]["id"]), (200, 1, "alice"))
            status, _, page = await self.request("GET", "/admin/users?limit=2&offset=1", alice)
            self.assertEqual((page["total"], len(page["users"]), page["offset"]), (4, 2, 1))  # carol, alice, bob, legacy
            status, _, body = await self.request("POST", "/admin/users/carol/limits", alice,
                                                 {"max_sessions": 3, "daily_minutes": 30}, H)
            self.assertEqual((body["user"]["max_sessions"], body["user"]["daily_minutes"]), (3, 30))
            status, _, body = await self.request("POST", "/admin/users/carol/limits", alice, {"max_sessions": -1}, H)
            self.assertEqual((status, body["error"]), (400, "invalid_max_sessions"))
            status, _, body = await self.request("POST", "/admin/users/bob/approve", alice, {}, H)
            self.assertEqual((status, body["error"]), (409, "not_pending"))
            status, _, body = await self.request("POST", "/admin/users/nobody/disable", alice, {}, H)
            self.assertEqual(status, 404)
            # Guardrails.
            for action, payload in [("role", {"role": "user"}), ("disable", {})]:
                status, _, body = await self.request("POST", f"/admin/users/alice/{action}", alice, payload, H)
                self.assertEqual((status, body["error"]), (403, "cannot_modify_self"))
            status, _, body = await self.request("POST", "/admin/users/bob/role", alice, {"role": "admin"}, H)
            self.assertEqual(body["user"]["role"], "admin")
            status, _, body = await self.request("GET", "/admin/users?role=admin", bob)  # bob is admin now
            self.assertEqual(body["total"], 2)
            status, _, body = await self.request("POST", "/admin/users/alice/role", bob, {"role": "user"}, H)
            self.assertEqual(body["user"]["role"], "user")
            status, _, body = await self.request("GET", "/admin/users", alice)
            self.assertEqual((status, body["error"]), (403, "not_admin"))
            status, _, body = await self.request("POST", "/admin/users/alice/role", bob, {"role": "admin"}, H)
            # Invites: the code appears once, in the create response only.
            status, _, created = await self.request("POST", "/admin/invites", alice,
                                                    {"label": "trial", "expires_hours": 24, "max_uses": 2,
                                                     "max_sessions": 1, "daily_minutes": 60}, H)
            self.assertEqual(status, 200)
            self.secrets.append(created["code"])
            self.assertEqual((created["invite"]["state"], created["invite"]["daily_minutes"]), ("active", 60))
            status, _, annual = await self.request("POST", "/admin/invites", alice,
                                                    {"label": "annual", "expires_hours": 8760,
                                                     "max_uses": 1, "max_sessions": 1, "daily_minutes": 0}, H)
            self.assertEqual(status, 200)
            self.secrets.append(annual["code"])
            self.assertGreater(annual["invite"]["expires"], created["invite"]["expires"])
            status, _, body = await self.request("POST", "/admin/invites", alice,
                                                 {"label": "too-long", "expires_hours": 8760.1}, H)
            self.assertEqual((status, body["error"]), (400, "invalid_expires_hours"))
            status, _, listed = await self.request("GET", "/admin/invites", alice)
            self.assertNotIn(created["code"], json.dumps(listed))
            self.assertNotIn(created["code"].replace("-", ""), json.dumps(listed))
            status, _, body = await self.request("POST", f"/admin/invites/{created['invite']['id']}/revoke", alice, {}, H)
            self.assertEqual(body["invite"]["state"], "revoked")
            status, _, body = await self.request("POST", f"/admin/invites/{created['invite']['id']}/delete", alice, {}, H)
            self.assertEqual((status, body["deleted"]), (200, True))
            status, _, page = await self.request("GET", "/admin/invites?state=revoked&limit=1", alice)
            self.assertEqual((page["state"], page["limit"]), ("revoked", 1))
            status, _, body = await self.request("POST", f"/admin/invites/{annual['invite']['id']}/delete", alice, {}, H)
            self.assertEqual((status, body["error"]), (409, "invite_active"))
            status, _, body = await self.request("POST", "/admin/invites", alice, {"label": ""}, H)
            self.assertEqual((status, body["error"]), (400, "label_required"))
            # Live sessions: list and force-disconnect; logout everywhere kills access tokens and their sessions.
            async with self.ws(carol) as by_key, self.ws(carol_access) as by_access:
                await self.echo_ok(by_key)
                await self.echo_ok(by_access)
                status, _, live = await self.request("GET", "/admin/sessions", alice)
                self.assertEqual(len(live["by_user"]["carol"]), 2)
                self.assertEqual(live["workers"][0]["active"], 2)
                sid = live["by_user"]["carol"][0]
                status, _, body = await self.request("POST", f"/admin/sessions/{sid}/disconnect", alice, {}, H)
                self.assertEqual((status, body["user"]), (200, "carol"))
                status, _, _ = await self.request("POST", "/admin/sessions/99999/disconnect", alice, {}, H)
                self.assertEqual(status, 404)
                closed = [ws for ws in (by_key, by_access)]
                frames = []
                for ws in closed:
                    with contextlib.suppress(asyncio.TimeoutError):
                        frames.append(await asyncio.wait_for(ws.recv(), 0.5))
                self.assertIn("admin_disconnect", " ".join(str(f) for f in frames))
                status, _, body = await self.request("POST", "/admin/users/carol/logout", alice, {}, H)
                self.assertEqual(status, 200)
                await asyncio.sleep(0.4)
                self.assertEqual(by_access.state.name, "CLOSED")
            self.assertEqual(await self.status("/healthz", carol_access), 401)
            self.assertEqual(await self.status("/healthz", carol), 200)  # keys are separate credentials
            status, _, summary = await self.request("GET", "/admin/status", alice)
            self.assertIn("workers", summary["status"])
            status, _, audit = await self.request("GET", "/admin/audit?limit=200", alice)
            actions = {(e["actor"], e["action"]) for e in audit["entries"]}
            for expected in [("alice", "admin.users.list"), ("alice", "user.update"), ("alice", "invite.create"),
                             ("alice", "invite.revoke"), ("alice", "invite.delete"), ("alice", "admin.session.disconnect"),
                             ("alice", "user.logout_everywhere"), ("bob", "admin.denied")]:
                self.assertIn(expected, actions)
            self.assertNotIn(created["code"], json.dumps(audit))
            status, _, page = await self.request("GET", "/admin/audit?limit=1&action=invite.", alice)
            self.assertEqual((len(page["entries"]), page["entries"][0]["action"][:7]), (1, "invite."))

    async def test_tts_line_from_settings_routes_and_tags(self):
        def connect_line(line=None):
            query = f"?tts={line}" if line else ""
            return connect(f"ws://127.0.0.1:{self.port}/{query}", additional_headers={"Authorization": f"Bearer {TOKEN}"})

        async def forwarded_start(ws):
            await ws.send(json.dumps({"type": "session.start", "mode": "qa", "talker_tags": True}))
            return json.loads(await asyncio.wait_for(ws.recv(), 5))

        async with FakeWorker(status={"active_sessions": 0, "capacity": 4}) as standard, \
                FakeWorker(status={"active_sessions": 0, "capacity": 4, "talker_line": "paraling"}) as paraling:
            await self.start(f"{standard.url}=4,{paraling.url}=4", DUPLEX_WORKER_STATUS=1, DUPLEX_STATUS_INTERVAL=0.1)
            await asyncio.sleep(0.4)
            _, body = await self.http("/auth/methods")
            self.assertEqual(json.loads(body)["tts_lines"], ["paraling", "standard"])
            async with connect_line("paraling") as ws:
                self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 5)),
                                 {"type": "tts.line", "requested": "paraling", "line": "paraling"})
                start = await forwarded_start(ws)
                self.assertIs(start["talker_tags"], True)
                await ws.send("whoami")
                self.assertEqual(int(await asyncio.wait_for(ws.recv(), 5)), paraling.port)
            async with connect_line() as ws:          # no choice: standard, and a client cannot ask for tags
                start = await forwarded_start(ws)
                self.assertNotIn("talker_tags", start)
                await ws.send("whoami")
                self.assertEqual(int(await asyncio.wait_for(ws.recv(), 5)), standard.port)
            paraling.status = {"active_sessions": 4, "capacity": 4, "talker_line": "paraling"}
            await asyncio.sleep(0.4)
            async with connect_line("paraling") as ws:   # its chain is full: another one, said so, no tags
                self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 5)),
                                 {"type": "tts.line", "requested": "paraling", "line": "standard"})
                self.assertNotIn("talker_tags", await forwarded_start(ws))
            async with connect_line("bogus") as ws:      # unknown values are no preference
                start = await forwarded_start(ws)
                self.assertNotIn("talker_tags", start)

    async def test_worker_reported_status_limits_admission(self):
        async with FakeWorker(status={"active_sessions": 2, "capacity": 2}) as full, FakeWorker() as free:
            await self.start(f"{full.url}=8,{free.url}=1", DUPLEX_WORKER_STATUS=1, DUPLEX_STATUS_INTERVAL=0.1)
            await asyncio.sleep(0.4)
            async with self.ws(TOKEN) as one:
                await one.send("whoami")
                self.assertEqual(int(await asyncio.wait_for(one.recv(), 5)), free.port)
                async with self.ws(TOKEN) as two:
                    await self.expect_error(two, "busy")


def tone(freq, rate, seconds, amplitude=8000):
    return array.array("h", (int(amplitude * math.sin(2 * math.pi * freq * i / rate))
                             for i in range(int(rate * seconds)))).tobytes()


def tone_ratio(pcm, freq, rate):
    """Fraction of signal power at `freq` (Goertzel), and RMS."""
    samples = array.array("h", pcm)
    coeff = 2 * math.cos(2 * math.pi * freq / rate)
    s1 = s2 = 0.0
    for x in samples:
        s1, s2 = x + coeff * s1 - s2, s1
    power = (s1 * s1 + s2 * s2 - coeff * s1 * s2) / len(samples) * 2 / len(samples)
    total = sum(x * x for x in samples) / len(samples)
    return power / total if total else 0.0, math.sqrt(total)


class ClientOpus:
    """What a browser client does: encode 16 kHz uplink, decode 48 kHz downlink."""

    def __init__(self):
        import av
        from av.audio.frame import AudioFrame
        self.av, self.AudioFrame = av, AudioFrame
        self.encoder = av.CodecContext.create("libopus", "w")
        self.encoder.sample_rate, self.encoder.layout, self.encoder.format = 16000, "mono", "s16"
        self.encoder.bit_rate = 24000
        self.encoder.options = {"application": "voip", "frame_duration": "20"}
        self.encoder.open()
        self.decoder = av.CodecContext.create("libopus", "r")
        self.decoder.layout, self.decoder.format = "mono", "s16"
        self.pts = 0

    def encode(self, pcm16k):
        packets = []
        for i in range(0, len(pcm16k) - 639, 640):
            frame = self.AudioFrame(format="s16", layout="mono", samples=320)
            frame.sample_rate, frame.pts = 16000, self.pts
            self.pts += 320
            frame.planes[0].update(pcm16k[i:i + 640])
            packets += [bytes(p) for p in self.encoder.encode(frame)]
        return packets

    def decode(self, packet):
        return b"".join(bytes(f.planes[0])[:f.samples * 2] for f in self.decoder.decode(self.av.Packet(packet)))


@unittest.skipUnless(model_opus_available(), "PyAV with libopus not installed")
class OpusCodecTests(unittest.TestCase):
    def test_round_trip_quality_and_codec_latency(self):
        client, gateway = ClientOpus(), OpusCodec()
        uplink = client.encode(tone(440, 16000, 1.0))
        self.assertEqual(len(uplink), 50)
        self.assertLess(sum(map(len, uplink)) * 8, 40000)  # ~24 kbps
        timings, pcm = [], b""
        for packet in uplink:
            began = time.perf_counter()
            pcm += gateway.decode(packet)
            timings.append((time.perf_counter() - began) * 1000)
        self.assertGreater(len(pcm), 2 * 16000 * 0.95)
        ratio, rms = tone_ratio(pcm[3200:], 440, 16000)  # skip codec/resampler warm-up
        self.assertGreater(ratio, 0.9)
        self.assertAlmostEqual(rms / (8000 / math.sqrt(2)), 1, delta=0.25)
        down_timings, packets = [], []
        source = tone(1000, 48000, 1.6)
        for i in range(0, len(source), 15360):  # one 160 ms patch per worker message
            began = time.perf_counter()
            out = gateway.encode(source[i:i + 15360])
            down_timings.append((time.perf_counter() - began) * 1000)
            self.assertEqual(len(out), 8)  # eight 20 ms packets, nothing held back
            packets += out
        self.assertLess(sum(map(len, packets)) * 8 / 1.6, 45000)  # ~32 kbps
        decoded = b"".join(client.decode(p) for p in packets)
        ratio, rms = tone_ratio(decoded[9600:], 1000, 48000)
        self.assertGreater(ratio, 0.9)
        self.assertAlmostEqual(rms / (8000 / math.sqrt(2)), 1, delta=0.25)
        up = sorted(timings)
        down = sorted(down_timings)
        print(f"\nOpus codec cost: uplink decode per 20 ms packet p50 {up[len(up)//2]:.3f} ms max {up[-1]:.3f} ms; "
              f"downlink encode per 160 ms patch p50 {down[len(down)//2]:.3f} ms max {down[-1]:.3f} ms")
        self.assertLess(up[len(up) // 2], 2)
        self.assertLess(down[len(down) // 2], 5)

    def test_partial_frame_drop_and_flush(self):
        codec = OpusCodec()
        self.assertEqual(codec.encode(bytes(1000)), [])
        codec.drop_partial()
        self.assertEqual(codec.encode(bytes(920)), [])  # the dropped 1000 bytes are not prepended
        self.assertEqual(len(codec.flush_partial()), 1)
        self.assertEqual(codec.flush_partial(), [])


class OpusWorker(FakeWorker):
    """Records uplink PCM; on text commands sends 48 kHz PCM like the model."""

    def __init__(self):
        super().__init__()
        self.received = bytearray()

    async def __aenter__(self):
        async def handle(ws):
            ws = model_transport(ws)
            with contextlib.suppress(Exception):
                async for message in ws:
                    if isinstance(message, bytes):
                        self.received += message
                        continue
                    command = json.loads(message)
                    if command.get("cmd") == "speak":
                        source = tone(1000, 48000, 0.48)
                        for i in range(0, len(source), 15360):
                            await ws.send(source[i:i + 15360])
                        await ws.send('{"type":"reply.done"}')
                    elif command.get("cmd") == "barge":
                        await ws.send(bytes(1000))
                        await ws.send('{"type":"yield"}')
                        await ws.send('{"type":"reply.done"}')
                    elif command.get("cmd") == "count":
                        await ws.send(json.dumps({"type": "count", "bytes": len(self.received)}))
                    else:
                        await ws.send(message)

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        self.server = await serve(handle, "127.0.0.1", self.port, process_request=health,
                                  select_subprotocol=select_subprotocol).__aenter__()
        return self


class OpusGatewayTests(GatewayHarness):
    async def test_compressed_packets_are_byte_identical_without_a_gateway_codec(self):
        worker = FakeWorker()
        async def echo(ws):
            self.assertEqual(ws.subprotocol, OPUS_PROTOCOL)
            async for packet in ws:
                await ws.send(packet)
        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")
        async with serve(echo, "127.0.0.1", worker.port, process_request=health,
                         subprotocols=[OPUS_PROTOCOL]):
            await self.start(f"{worker.url}=2")
            async with self.ws_proto([OPUS_PROTOCOL]) as ws:
                # Intentionally not decodable: a transparent gateway must not touch it.
                packet = bytes(range(256))
                await ws.send(packet)
                self.assertEqual(await asyncio.wait_for(ws.recv(), 5), packet)
                await ws.send('{"type":"session.start","mode":"qa","caption_asr":"anything"}')
                unavailable = json.loads(await asyncio.wait_for(ws.recv(), 5))
                self.assertEqual(unavailable['code'], 'feature_unavailable')
                state = json.loads(await asyncio.wait_for(ws.recv(), 5))
                self.assertEqual(state['state'], 'off')
                forwarded = json.loads(await asyncio.wait_for(ws.recv(), 5))
                self.assertNotIn('caption_asr', forwarded)

    def ws_proto(self, protocols):
        return connect(f"ws://127.0.0.1:{self.port}/", subprotocols=protocols,
                       additional_headers={"Authorization": f"Bearer {TOKEN}"})

    async def test_negotiation(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=4")
            cases = [(None, None), ([PCM_PROTOCOL], PCM_PROTOCOL), (["other"], None),
                     ([OPUS_PROTOCOL, PCM_PROTOCOL], OPUS_PROTOCOL if opus_available() else PCM_PROTOCOL)]
            for offered, expected in cases:
                async with self.ws_proto(offered) as ws:
                    self.assertEqual(ws.subprotocol, expected)
                    if expected != OPUS_PROTOCOL:  # PCM path stays byte-identical
                        payload = bytes(range(256)) * 10
                        await ws.send(payload)
                        self.assertEqual(await asyncio.wait_for(ws.recv(), 5), payload)
        await self.restart_without_opus()

    async def restart_without_opus(self):
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=4", DUPLEX_OPUS=0)
            async with self.ws_proto([OPUS_PROTOCOL, PCM_PROTOCOL]) as ws:
                self.assertEqual(ws.subprotocol, PCM_PROTOCOL)
            async with self.ws_proto([OPUS_PROTOCOL]) as ws:
                self.assertIsNone(ws.subprotocol)

    @unittest.skipUnless(model_opus_available(), "PyAV with libopus not installed")
    async def test_opus_end_to_end(self):
        async with OpusWorker() as worker:
            await self.start(f"{worker.url}=2")
            client = ClientOpus()
            async with self.ws_proto([OPUS_PROTOCOL]) as ws:
                self.assertEqual(ws.subprotocol, OPUS_PROTOCOL)
                start = '{"type":"session.start","mode":"qa"}'
                await ws.send(start)
                self.assertEqual(await asyncio.wait_for(ws.recv(), 5), start)  # text untouched
                for packet in client.encode(tone(440, 16000, 1.0)):
                    await ws.send(packet)
                await ws.send('{"cmd":"count"}')
                count = json.loads(await asyncio.wait_for(ws.recv(), 5))
                self.assertGreater(count["bytes"], 2 * 16000 * 0.95)
                ratio, _ = tone_ratio(bytes(worker.received[3200:]), 440, 16000)
                self.assertGreater(ratio, 0.9)
                await ws.send('{"cmd":"speak"}')
                packets = []
                while True:
                    message = await asyncio.wait_for(ws.recv(), 5)
                    if isinstance(message, str):
                        self.assertEqual(message, '{"type":"reply.done"}')
                        break
                    packets.append(message)
                self.assertEqual(len(packets), 24)  # 3 patches x 8 packets
                ratio, _ = tone_ratio(b"".join(client.decode(p) for p in packets)[9600:], 1000, 48000)
                self.assertGreater(ratio, 0.9)
                await ws.send('{"cmd":"barge"}')
                self.assertEqual(await asyncio.wait_for(ws.recv(), 5), '{"type":"yield"}')
                self.assertEqual(await asyncio.wait_for(ws.recv(), 5), '{"type":"reply.done"}')  # partial dropped
            _, metrics = await self.http("/metrics", ADMIN)
            self.assertIn('livecode_gateway_sessions_codec_total{codec="opus"} 1', metrics)
            self.assertNotIn('livecode_gateway_codec_seconds_total{op="decode"}', metrics)


if __name__ == "__main__":
    unittest.main()


class FakeModel(FakeWorker):
    """Model stand-in for delegation: reports what it receives, emits tool_call on 'DELEGATE …'."""

    def __init__(self):
        super().__init__()
        self.received, self.audio = [], []

    async def __aenter__(self):
        async def handle(ws):
            with contextlib.suppress(Exception):
                async for message in ws:
                    if isinstance(message, bytes):
                        self.audio.append(len(message))
                        continue
                    frame = json.loads(message)
                    self.received.append(frame)
                    if frame.get("type") == "session.start":
                        await ws.send(json.dumps({"type": "session.ready", "start": frame}))
                    elif frame.get("type") == "input.text":
                        await ws.send(json.dumps({"type": "debug.input", "role": frame.get("role"),
                                                  "text": frame.get("text")}))
                        if frame.get("role") == "user" and frame["text"].startswith("MEMORY "):
                            _, op, text = frame["text"].split(" ", 2)
                            await ws.send(json.dumps({"type": "tool_call", "frame": 9, "name": "memory",
                                                      "arguments": {"op": op, "text": text},
                                                      "text": f"<tool_call>{op} {text}</tool_call>"}))
                        if frame.get("role") == "user" and frame["text"].startswith("SAY "):
                            heard, reply = frame["text"][4:].split("|", 1)
                            await ws.send(json.dumps({"type": "user.text", "delta": "", "final": True, "text": heard}))
                            await ws.send(json.dumps({"type": "reply.started", "frame": 3}))
                            await ws.send(json.dumps({"type": "reply.done", "frame": 4, "reason": "eos", "text": reply}))
                        if frame.get("role") == "user" and frame["text"].startswith("DELEGATE "):
                            await ws.send(json.dumps({"type": "tool_call", "frame": 7, "name": "delegate",
                                                      "arguments": ({"kind": "cancel"} if frame["text"] == "DELEGATE __cancel__"
                                                                    else {"task": frame["text"][9:]}),
                                                      "text": frame["text"][9:]}))
                        if frame.get("role") == "tool" and frame["text"].startswith("result stopped"):
                            await ws.send(json.dumps({"type": "tool_call", "name": "delegate",
                                                      "arguments": {"task": "automatic retry"}}))

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        self.server = await serve(handle, "127.0.0.1", self.port, process_request=health).__aenter__()
        return self


class DelegationHarness(GatewayHarness):
    SECRET_TASK = "read README first line"

    async def asyncSetUp(self):
        await super().asyncSetUp()
        for uid in ("alice", "bob"):
            manage(self.dir, "user", "add", uid, "--max-sessions", "3")
        store = new_store(self.dir)
        self.access = {uid: store.sign_access(uid) for uid in ("alice", "bob")}
        store.db.close()
        self.secrets += list(self.access.values())

    async def ticket(self, uid, purpose):
        status, _, body = await self.request("POST", "/auth/ws-ticket", self.access[uid],
                                             {} if purpose is None else {"purpose": purpose})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["purpose"], purpose or "voice")
        return body["ticket"]

    async def agent(self, uid="alice", agent_id="pc-1", ticket=None):
        ticket = ticket or await self.ticket(uid, "agent")
        ws = await connect(f"ws://127.0.0.1:{self.port}/agent?ticket={ticket}", subprotocols=[AGENT_PROTOCOL])
        self.assertEqual(ws.subprotocol, AGENT_PROTOCOL)
        await ws.send(json.dumps({"type": "agent.hello", "agent_id": agent_id, "name": "devbox",
                                  "workspace": "/home/me/projects/liveCode", "version": "1.0"}))
        self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 5)), {"type": "agent.ready"})
        return ws

    async def phone(self, uid="alice", agent_id="pc-1", memories=None):
        ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket(uid, None)}")
        start = {"type": "session.start", "mode": "delegation", "agent_id": agent_id}
        if memories is not None:
            start["memories"] = memories
        await ws.send(json.dumps(start))
        return ws

    async def recv(self, ws, timeout=5):
        message = await asyncio.wait_for(ws.recv(), timeout)
        return json.loads(message) if isinstance(message, str) else message

    async def recv_type(self, ws, kind, timeout=5):
        while True:
            frame = await self.recv(ws, timeout)
            if isinstance(frame, dict) and frame.get("type") == kind:
                return frame


class TaskExtrasTests(unittest.TestCase):
    """task.update steps/files/output/summary: what the phone may see of the computer's work."""

    def test_scrub_hides_secrets_and_outside_paths(self):
        cases = {
            "cat /Users/alice/proj/a.txt": "cat …/a.txt",
            "https://example.com/a/b src/a/b.ts": "https://example.com/a/b src/a/b.ts",
            "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuv": "OPENAI_API_KEY=***",
            "key sk-abcdefghijklmnopqrstuvwx": "key sk-***",
            "Authorization: Bearer abc.def.ghijkl": "Authorization: Bearer ***",
            "git push https://u:pw@github.com/x": "git push https://***@github.com/x",
            "lck_ABCDEFGH123 ghp_abcdefghijklmnopqrstuvwxyz": "lck_*** ghp_***",
            "C:\\Users\\alice\\x.txt ~/Documents/y.md": "…/x.txt …/y.md",
            "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----": "[私钥已隐藏]",
        }
        for raw, shown in cases.items():
            self.assertEqual(scrub(raw), shown, raw)

    def test_fields_are_checked_and_bounded(self):
        extras = task_extras({
            "steps": [{"kind": "run", "text": f"step {i}"} for i in range(12)] + [{"kind": "read", "text": " "}, "x"],
            "files": [{"path": "a.ts", "added": 1, "removed": True}, {"path": "../up"}, {"path": "~/x"},
                      {"path": "C:/x"}, {"path": "b/../../c"}, {"path": "ok/b.ts", "added": -3, "removed": 4}],
            "output": "\n".join(f"line {i}" for i in range(50)),
            "summary": 7,
        })
        self.assertEqual([s["text"] for s in extras["steps"]], [f"step {i}" for i in range(6, 12)])
        self.assertEqual(extras["files"], [{"path": "a.ts", "added": 1, "removed": 0},
                                           {"path": "ok/b.ts", "added": 0, "removed": 4}])
        self.assertEqual(extras["output"].splitlines(), [f"line {i}" for i in range(30, 50)])
        self.assertNotIn("summary", extras)
        self.assertEqual(task_extras({"steps": "x", "files": {}, "output": "", "summary": ""}), {})

    def test_whole_card_fits_in_8_kb(self):
        extras = task_extras({"steps": [{"kind": "run", "text": "步" * 300}] * 8,
                              "files": [{"path": "f" * 290, "added": 1, "removed": 1}] * 50,
                              "output": "\n".join("y" * 300 for _ in range(20)), "summary": "z" * 2000})
        self.assertLessEqual(len(json.dumps(extras, ensure_ascii=False).encode()), TASK_EXTRAS_MAX_BYTES)
        self.assertTrue(extras["summary"] and extras["files"] and extras["steps"])


class WaitingVoiceTests(unittest.IsolatedAsyncioTestCase):
    def make_link(self):
        sent = []
        async def send(raw):
            sent.append(json.loads(raw))
        bridge = AgentBridge(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)), lambda *args, **kw: None)
        conn = SimpleNamespace(credential=("hosted",), agent_id="srv-test", user="test", link=None)
        async def agent_send(payload):
            sent.append(payload)
        conn.send = agent_send
        link = SessionLink(bridge, SimpleNamespace(id=1), conn)
        conn.link = link
        link.client = link.upstream = SimpleNamespace(send=send)
        return bridge, conn, link, sent

    async def test_spoken_results_require_hosted_native_mode_and_model_capability(self):
        for credential, supported, mode, body, status, expected in (
            (("hosted",), True, "model_native", "已完成测试。", "done", True),
            (("hosted",), True, "model_native", "暂时无法核实。", "failed", True),
            (("hosted",), True, "model_native", "已经停止。", "stopped", True),
            (("hosted",), False, "model_native", "已完成测试。", "done", False),
            (("hosted",), True, "legacy", "已完成测试。", "done", False),
            (None, True, "model_native", "已完成测试。", "done", False),
            (("hosted",), True, "model_native", "https://example.com/", "done", False),
        ):
            with self.subTest(credential=credential, supported=supported, mode=mode):
                bridge, conn, link, sent = self.make_link()
                conn.credential = credential
                link.policy_mode = "model_native"
                bridge.observe_voice(link, {"type": "session.ready", "result_speech": supported})
                await bridge.from_model(link, {"type": "tool_call", "name": "delegate", "frame": 1,
                                              "arguments": {"kind": "task", "text": "read README.md"}})
                context = sent[-1]["conversation"]
                link.policy_mode = mode
                await bridge.from_agent(conn, json.dumps({"type": "input.text", "role": "tool",
                    "session_id": link.session_id, "text": "result " + status + "\n" + body, "conversation": context}))
                self.assertEqual("spoken" in sent[-1], expected)
                if expected:
                    self.assertEqual(sent[-1]["spoken"], body)
                bridge.runtime.close(link)

    async def test_native_gateway_correlates_approvals_and_results(self):
        from livecode_conversation.config import RoutingConfig
        bridge, conn, link, sent = self.make_link()
        bridge.runtime.config = RoutingConfig("legacy", users={"test": "model_native"})
        bridge.runtime.configure(link)
        await bridge.from_model(link, {"type": "tool_call", "name": "delegate", "frame": 1,
                                      "arguments": {"kind": "task", "text": "read README.md"}})
        context = sent[-1]["conversation"]
        approve = {"type": "confirm.request", "session_id": link.session_id, "task_id": "t-native",
                   "confirm_id": "c-native", "summary": "确认执行", "conversation": context}
        await bridge.from_agent(conn, json.dumps(dict(approve, conversation={"call_id": "forged"})))
        self.assertFalse(link.confirms)
        # The production audit path is independently covered by socket tests.
        bridge.audit = lambda *args, **kw: None
        await bridge.from_agent(conn, json.dumps(approve))
        self.assertIn("c-native", link.confirms)
        for handle, _ in link.confirms.values():
            handle.cancel()
        link.confirms.clear()
        terminal = {"type": "input.text", "role": "tool", "session_id": link.session_id,
                    "text": "result done\n文件内容已读取", "conversation": context}
        await bridge.from_agent(conn, json.dumps(dict(terminal, conversation={})))
        self.assertEqual(link.outstanding, 1)
        await bridge.from_agent(conn, json.dumps(terminal))
        self.assertEqual(link.outstanding, 0)
        count = len(sent)
        await bridge.from_agent(conn, json.dumps(terminal))
        self.assertEqual(len(sent), count)
        bridge.runtime.close(link)

    async def test_native_delegate_repeat_uses_utterance_onset(self):
        from livecode_conversation.config import RoutingConfig
        bridge, conn, link, sent = self.make_link()
        bridge.runtime.config = RoutingConfig("legacy", users={"test": "model_native"}, native_guards=True)
        bridge.runtime.configure(link)
        request = "查询广州今天的天气"

        async def delegate(frame, text):
            return await bridge.from_model(link, {"type": "tool_call", "name": "delegate", "frame": frame,
                                                  "arguments": {"kind": "task", "text": text}})

        async def finish_latest():
            await bridge.from_agent(conn, json.dumps({"type": "input.text", "role": "tool", "session_id": link.session_id,
                "text": "result done\n广州多云", "conversation": sent[-1]["conversation"]}))

        link.user_speech({"delta": "查一下广州", "final": False})
        self.assertTrue(await delegate(1, request))
        await finish_latest()
        link.user_speech({"delta": "今天的天气", "final": False})
        self.assertIs(await delegate(2, request), False)
        self.assertTrue(await delegate(3, "换算 100 美元为人民币"))
        await finish_latest()
        link.user_speech({"text": "查一下广州今天的天气", "final": True})
        self.assertIs(await delegate(4, request), False)
        link.user_speech({"delta": "广州天气再查一下", "final": False})
        self.assertTrue(await delegate(5, request))
        await finish_latest()
        bridge.runtime.typed(link, "请重新查询广州天气")
        self.assertTrue(await delegate(6, request))
        bridge.runtime.close(link)

    async def test_unanswered_direct_turn_retries_original_text_once_without_agent_task(self):
        bridge, _, link, sent = self.make_link()
        final = {"text": "你是谁", "final": True}
        link.user_speech(final)
        with patch.object(link, "reply_timeout", 0):
            bridge.observe_user(link, final)
            await link.direct_reply_task
            bridge.observe_user(link, final)
            await asyncio.sleep(0)
        self.assertEqual(sent, [{"type": "input.text", "role": "user", "text": "你是谁"}])
        self.assertIsNone(link.direct_reply_task)
        self.assertEqual(link.outstanding, 0)
        self.assertFalse(link.waiting_active)

    async def test_fourth_turn_recovers_even_when_previous_turns_answered_before_final_asr(self):
        bridge, _, link, sent = self.make_link()
        for text in ("你好", "你能做什么", "介绍一下"):
            link.user_speech({"delta": text, "final": False})
            bridge.observe_voice(link, {"type": "reply.started"})
            final = {"text": text, "final": True}
            link.user_speech(final)
            bridge.observe_user(link, final)
            self.assertIsNone(link.direct_reply_task)
            bridge.observe_voice(link, {"type": "reply.done"})
        final = {"text": "你是谁", "final": True}
        link.user_speech(final)
        with patch.object(link, "reply_timeout", 0):
            bridge.observe_user(link, final)
            await link.direct_reply_task
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["text"], "你是谁")

    async def test_direct_reply_timer_stops_on_late_answer_or_new_speech(self):
        for response in ("answer", "speech"):
            bridge, _, link, sent = self.make_link()
            final = {"text": "你是谁", "final": True}
            link.user_speech(final)
            bridge.observe_user(link, final)
            task = link.direct_reply_task
            if response == "answer":
                bridge.observe_voice(link, {"type": "reply.started"})
            else:
                link.user_speech({"delta": "换个问题", "final": False})
            await asyncio.gather(task, return_exceptions=True)
            self.assertTrue(task.cancelled())
            self.assertEqual(sent, [])

    async def test_direct_reply_never_retries_during_work_approval_speech_or_shutdown(self):
        guards = (("running", {"task": "work"}), ("outstanding", 1), ("confirms", {"c": None}),
                  ("suspended", object()), ("asr_open", True), ("voice_busy", True),
                  ("cancelled", True), ("detached", True), ("waiting_active", True))
        for field, value in guards:
            bridge, _, link, sent = self.make_link()
            final = {"text": "你是谁", "final": True}
            link.user_speech(final)
            with patch.object(link, "reply_timeout", 0):
                bridge.observe_user(link, final)
                task = link.direct_reply_task
                setattr(link, field, value)
                await task
            self.assertEqual(sent, [], field)
            self.assertEqual(link.retried_turn, -1, field)

    async def test_short_acknowledgements_do_not_start_recovery(self):
        for text in ("嗯", "好的", "知道了", "谢谢你", "OK"):
            bridge, _, link, sent = self.make_link()
            final = {"text": text, "final": True}
            link.user_speech(final)
            bridge.observe_user(link, final)
            self.assertIsNone(link.direct_reply_task, text)
            self.assertEqual(sent, [])

    async def test_accepted_memory_tool_stops_direct_reply_recovery(self):
        bridge, _, link, sent = self.make_link()
        final = {"text": "记住我喜欢简短回答", "final": True}
        link.user_speech(final)
        bridge.observe_user(link, final)
        task = link.direct_reply_task
        await bridge.from_model(link, {"type": "tool_call", "name": "memory",
                                      "arguments": {"op": "add", "text": "喜欢简短回答"}})
        await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(task.cancelled())
        self.assertFalse(any(f.get("type") == "input.text" for f in sent))

    async def test_query_discards_inflight_reply_until_controlled_notice_is_read(self):
        bridge, _, link, _ = self.make_link()
        link.user_speech({"text": "深圳到广州怎么走", "final": True})
        bridge.observe_voice(link, {"type": "reply.started"})
        bridge.schedule_hosted(link)
        await link.recovery_task
        self.assertTrue(link.voice_gate)
        bridge.observe_voice(link, {"type": "input.read", "role": "tool"})
        bridge.observe_voice(link, {"type": "reply.done", "text": "未经核验的时长"})
        self.assertTrue(link.voice_gate)
        bridge.observe_voice(link, {"type": "reply.started"})
        self.assertFalse(link.voice_gate)
        link.voice_gate = True
        link.user_speech({"delta": "换个问题", "final": False})
        self.assertFalse(link.voice_gate)
        link.stop_waiting()

    async def test_relay_drops_unprompted_audio_and_caption_but_keeps_controlled_reply(self):
        bridge, _, link, sent = self.make_link()
        link.voice_gate = True
        events = [b"unverified audio", {"type": "input.read", "role": "tool"},
                  {"type": "reply.text", "delta": "未经核验的时长"},
                  {"type": "reply.done", "text": "未经核验的时长"},
                  {"type": "reply.started"}, {"type": "reply.text", "delta": "我查一下。"},
                  b"controlled audio", {"type": "reply.done", "text": "我查一下。"}]
        async def upstream():
            for event in events:
                yield event if isinstance(event, bytes) else json.dumps(event)
        def inspect(raw, _):
            frame = json.loads(raw)
            bridge.observe_voice(link, frame)
            return frame["type"]
        gateway = SimpleNamespace(inspect=inspect)
        session = SimpleNamespace(upstream=upstream(), link=link, ready_ms=1, codec='pcm', bytes_out=0, worker=SimpleNamespace(harness=False))
        async def send(raw):
            sent.append(raw)
        await Gateway.relay_upstream(gateway, SimpleNamespace(send=send), session)
        self.assertNotIn(b"unverified audio", sent)
        self.assertIn(b"controlled audio", sent)
        self.assertFalse(any("未经核验" in json.dumps(json.loads(raw), ensure_ascii=False)
                             for raw in sent if isinstance(raw, str)))
        self.assertTrue(any("我查一下" in json.loads(raw).get("text", "") for raw in sent if isinstance(raw, str)))

    async def test_hosted_progress_is_blocked_without_losing_final_results(self):
        bridge, conn, link, sent = self.make_link()
        bridge.start_waiting(link)
        await bridge.waiting_notice(link, initial=True)
        for _ in range(5):
            await bridge.from_agent(conn, json.dumps({"type": "input.text", "session_id": link.session_id,
                "role": "tool", "text": "progress\n正在查询实时天气。"}))
        self.assertFalse(sent)
        self.assertIsNone(link.waiting_task)
        await bridge.waiting_notice(link)
        self.assertFalse(sent)
        await bridge.from_agent(conn, json.dumps({"type": "input.text", "session_id": link.session_id,
            "role": "tool", "text": "result done\n深圳约29度。"}))
        self.assertEqual(len(sent), 1)
        self.assertIn("深圳约29度", sent[0]["text"])
        link.stop_waiting()

    async def test_waiting_pauses_for_user_approval_and_reconnect(self):
        bridge, _, link, _ = self.make_link()
        bridge.start_waiting(link)
        now = time.monotonic() + 10
        for field, value in (("asr_open", True), ("confirms", {"c1": None}), ("suspended", object()),
                             ("cancelled", True), ("detached", True)):
            old = getattr(link, field)
            setattr(link, field, value)
            self.assertFalse(link.waiting_due(now), field)
            setattr(link, field, old)
        link.user_speech({"delta": "你还在查吗", "final": False})
        self.assertFalse(link.waiting_due(now))
        link.user_speech({"text": "你还在查吗", "final": True})
        self.assertFalse(link.waiting_due(time.monotonic()))
        link.stop_waiting()

    async def test_terminal_and_cancel_stop_periodic_notices(self):
        bridge, conn, link, sent = self.make_link()
        for terminal in ("result done\n实际结果", "result failed\n查询失败", "result stopped"):
            bridge.start_waiting(link)
            task = link.waiting_task
            await bridge.from_agent(conn, json.dumps({"type": "input.text", "session_id": link.session_id,
                                                     "role": "tool", "text": terminal}))
            await asyncio.sleep(0)
            self.assertIsNone(task)
            count = len(sent)
            await bridge.waiting_notice(link)
            self.assertEqual(len(sent), count)
        bridge.start_waiting(link)
        await bridge.from_phone(link, {"type": "task.cancel", "task_id": "t-1"})
        self.assertFalse(link.waiting_active)
        await bridge.waiting_notice(link)
        self.assertNotIn("progress", sent[-1].get("text", ""))

    async def test_hosted_does_not_schedule_automatic_progress(self):
        bridge, _, link, sent = self.make_link()
        with patch("livecode_conversation.runtime.WAITING_NOTICE_SECONDS", 0), patch("livecode_conversation.runtime.WAITING_QUIET_SECONDS", 0):
            bridge.start_waiting(link)
            first_task = link.waiting_task
            await asyncio.sleep(.55)
            self.assertFalse(sent)
            self.assertIsNone(first_task)
            bridge.start_waiting(link)
            await asyncio.sleep(0)
            self.assertIsNone(link.waiting_task)
            link.stop_waiting()
            count = len(sent)
            await asyncio.sleep(.3)
            self.assertEqual(len(sent), count)

    async def test_identity_never_creates_a_task_and_titles_use_user_words(self):
        bridge, conn, link, sent = self.make_link()
        link.user_speech({"text": "你是谁能做什么", "final": True})
        bridge.observe_user(link, {"final": True})
        self.assertIsNone(link.recovery_task)
        self.assertFalse(await bridge.from_model(link, {"type": "tool_call", "name": "delegate",
                                                       "arguments": {"kind": "task", "text": link.user_text}}))
        self.assertFalse(link.waiting_active)
        self.assertFalse(any(f.get("type") == "tool_call" for f in sent))
        link.delegated_text = "深圳今天天气怎么样"
        await bridge.from_agent(conn, json.dumps({"type": "task.update", "session_id": link.session_id,
            "task_id": "t-1", "status": "running", "title": "Original user request (preserve its language): secret instructions"}))
        self.assertEqual(sent[-1]["title"], "深圳今天天气怎么样")
        link.dialogue_task = True
        for status in ("running", "needs_confirm", "done"):
            await bridge.from_agent(conn, json.dumps({"type": "task.update", "session_id": link.session_id,
                "task_id": "t-2", "status": status, "title": "翻译早上好"}))
            self.assertEqual(sent[-1].get("presentation"), "dialogue" if status == "running" else None)
        link.delegated_text = "另一个问题"
        await bridge.from_agent(conn, json.dumps({"type": "task.update", "session_id": link.session_id,
            "task_id": "t-1", "status": "done", "title": "Internal instructions"}))
        self.assertEqual(sent[-1]["title"], "深圳今天天气怎么样")


class DelegationTests(DelegationHarness):
    async def test_last_call_with_the_hosted_workspace_asks_the_supervisor_to_free_it_sooner(self):
        hints = []

        class Supervisor(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                hints.append((self.path, body.get("user_id"), body.get("seconds")))
                data = b'{"ok": true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Supervisor)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        token_file = self.dir / "hosted-token"
        write_secret(token_file, "hosted-management-secret-0123456789abcdef")
        self.secrets.append("hosted-management-secret-0123456789abcdef")
        agent_id = "srv-" + hashlib.sha256(b"alice").hexdigest()[:24]
        store = new_store(self.dir)
        hosted = store.sign_hosted("alice", agent_id)
        store.db.close()
        self.secrets.append(hosted)
        try:
            async with FakeModel() as model:
                await self.start(f"{model.url}=4", DUPLEX_HOSTED_URL=f"http://127.0.0.1:{server.server_port}",
                                 DUPLEX_HOSTED_TOKEN_FILE=str(token_file), DUPLEX_HOSTED_IDLE_AFTER_CALL="180")
                status, _, body = await self.request("POST", "/auth/ws-ticket", hosted, {"purpose": "agent"})
                self.assertEqual(status, 200, body)
                agent = await self.agent("alice", agent_id, ticket=body["ticket"])
                call = await self.phone("alice", agent_id)
                await self.recv_type(call, "session.ready")
                await call.close()
                for _ in range(100):
                    if ("/internal/idle", "alice", 180) in hints:
                        break
                    await asyncio.sleep(0.05)
                idle = [h for h in hints if h[0] == "/internal/idle"]
                self.assertEqual(idle, [("/internal/idle", "alice", 0), ("/internal/idle", "alice", 180)],
                                 [l for l in self.log.read_text().splitlines() if "hosted" in l or "agent" in l][-12:])
                await agent.close()
        finally:
            server.shutdown()

    async def test_admin_sees_live_agents_disconnects_them_and_disables_users_for_a_while(self):
        manage(self.dir, "user", "set-role", "alice", "admin")
        H, alice = {"Origin": ORIGIN}, self.access["alice"]
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            ws = await self.agent("bob", "pc-9")
            status, _, body = await self.request("GET", "/admin/sessions", alice)
            self.assertEqual(status, 200)
            [agent] = body["agents"]
            self.assertEqual((agent["user"], agent["agent_id"], agent["kind"], agent["busy"]), ("bob", "pc-9", "computer", False))
            self.assertEqual(agent["agent_name"], "devbox")
            # Disconnect closes that agent's connection; an unknown one is 404.
            status, _, body = await self.request("POST", "/admin/agents/pc-9/disconnect", alice, {"user": "bob"}, H)
            self.assertEqual((status, body["workspace_stopped"]), (200, False))
            with self.assertRaises(ConnectionClosed) as closed:
                while True:
                    await asyncio.wait_for(ws.recv(), 5)
            self.assertEqual(closed.exception.rcvd.code, 1008)
            status, _, _ = await self.request("POST", "/admin/agents/pc-9/disconnect", alice, {"user": "bob"}, H)
            self.assertEqual(status, 404)
            # A temporary disable shuts bob out, then lets him back in by itself.
            status, _, body = await self.request("POST", "/admin/users/bob/disable", alice, {"minutes": 0}, H)
            self.assertEqual((status, body["error"]), (400, "invalid_minutes"))
            status, _, body = await self.request("POST", "/admin/users/bob/disable", alice, {"minutes": 60}, H)
            self.assertEqual(body["user"]["status"], "disabled")
            self.assertAlmostEqual(body["user"]["disabled_until"], time.time() + 3600, delta=30)
            status, _, body = await self.request("POST", "/auth/ws-ticket", self.access["bob"], {})
            self.assertEqual((status, body["error"]), (401, "account_disabled"))
            store = new_store(self.dir)
            store.db.execute("UPDATE users SET disabled_until=? WHERE id='bob'", (time.time() - 1,))
            store.db.commit()
            store.db.close()
            for _ in range(50):
                status, _, page = await self.request("GET", "/admin/users?q=bob", alice)
                if page["users"][0]["status"] == "active":
                    break
                await asyncio.sleep(0.1)
            self.assertEqual((page["users"][0]["status"], page["users"][0]["disabled_until"]), ("active", 0))
            # A plain disable stays until an admin enables the account.
            status, _, body = await self.request("POST", "/admin/users/bob/disable", alice, {}, H)
            self.assertEqual((body["user"]["status"], body["user"]["disabled_until"]), ("disabled", 0))
            status, _, body = await self.request("POST", "/admin/users/bob/enable", alice, {}, H)
            self.assertEqual(body["user"]["status"], "active")

    def test_weather_summary_is_self_contained_and_does_not_read_diagnostic_details(self):
        source = "\n来源：Open-Meteo（模型估算，非台站实测） https://api.open-meteo.com/v1/forecast?latitude=22.5"
        today = "深圳（广东）2026-11-05：当前模型估算 30.5℃，小毛毛雨；当日最高 30.7℃、最低 22.9℃，最高降水概率 84%。" + source
        self.assertEqual(weather_voice_summary(today), "深圳今天有毛毛雨，现在大约31度。今天最低约23度，最高约31度。降雨可能性较大，出门记得带伞。")
        forecast = "北京（北京）2026-11-06：当日最高 4.4℃、最低 -2.5℃，最高降水概率 0%。" + source
        self.assertEqual(weather_voice_summary(forecast), "北京11月6日的天气预报：当天最低约-3度，最高约4度。降雨概率较低。")
        for invalid in (today.replace("84%", "101%"), today.replace("30.7℃", "-30.7℃"),
                        today.replace("2026-11-05", "2026-13-05"), today.replace("Open-Meteo", "unknown")):
            self.assertIsNone(weather_voice_summary(invalid))
        result = hosted_voice_result("result done\n" + today)
        self.assertNotIn("https://", result)
        self.assertNotIn("30.5", result)
        self.assertIn("最低约23度", result)

    def test_unavailable_result_is_not_a_success_notice_to_voice(self):
        for body in ("本次无法取得可核验的实时天气数据，请补充城市名称或重新查询。",
                     "请告诉我需要查询哪个城市的天气。", "请先补充出发地和目的地。"):
            self.assertTrue(hosted_voice_result("result done\n" + body).startswith("result failed\n" + body))
        for result in ("result done\n深圳今天模型估算 29.8℃。", "result done\n23 + 45 = 68", "progress\n正在查询。", "result stopped"):
            self.assertEqual(hosted_voice_result(result), result)

    def test_hosted_routing_matrix(self):
        for text in ("深圳今天天气怎么样", "你能查下今天身体的天气吗?", "深圳到广州怎么走", "今天股票价格",
                     "23加45", "读取README.md", "delete a file", "查询今天深圳天气", "翻译成英文：早上好"):
            self.assertEqual(hosted_turn_kind(text), "delegate", text)
        for text in ("你好", "你好，很高兴认识你。", "谢谢你", "好的", "你是谁你能做什么", "你是谁能做什么",
                     "解释什么是高铁", "帮我写个函数", "你会查天气吗", "你能联网吗", "你能帮我查天气吗", "你会执行命令吗",
                     "你不是有后端 Agent 吗", "今天心情不好", "今天天气真好", "为什么会下雨", "讲个笑话",
                     "再说一遍刚才的结论", "记住我喜欢简短回复"):
            self.assertEqual(hosted_turn_kind(text), "direct", text)
        for text in ("你还在查吗", "有结果了吗", "你查的怎么样了", "怎么还没查出来", "现在有结果了吗", "any updates?"):
            self.assertEqual(hosted_turn_kind(text), "progress", text)
        for text in ("取消", "停止当前任务", "不用查了", "不要查了", "先停一下", "cancel"):
            self.assertEqual(hosted_turn_kind(text), "cancel", text)

    async def test_hosted_final_speech_routes_without_any_model_tool_call(self):
        captured, sent = [], []
        async def capture(_link, payload):
            captured.append(payload)
        async def send(payload):
            sent.append(json.loads(payload))
        bridge = AgentBridge(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)), lambda *args, **kw: None)
        bridge.to_agent = capture
        link = SessionLink(bridge, SimpleNamespace(id=1), SimpleNamespace(credential=("hosted",), agent_id="srv-test"))
        link.client = link.upstream = SimpleNamespace(send=send)
        partial = {"delta": "你能查下今天身体的天气吗", "final": False}
        link.user_speech(partial)
        bridge.observe_user(link, partial)
        self.assertIsNone(link.recovery_task)
        premature = {"type": "tool_call", "name": "delegate",
                     "arguments": {"kind": "task", "text": "深圳今天天气"}}
        self.assertFalse(await bridge.from_model(link, premature))
        self.assertEqual(captured, [])
        final = {"text": "你能查下今天身体的天气吗?", "final": True}
        link.user_speech(final)
        bridge.observe_user(link, final)
        # A model tool call can be buffered in the same websocket read as the final ASR.
        self.assertFalse(await bridge.from_model(link, {"type": "tool_call", "name": "delegate", "arguments": {"kind": "task"}}))
        await link.recovery_task
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["original_user_text"], final["text"])
        self.assertNotIn("深圳", captured[0]["arguments"]["text"])
        self.assertFalse(any(f.get("text", "").startswith("progress\n") for f in sent))
        self.assertIsNone(link.waiting_task)
        bridge.observe_user(link, final)
        bridge.observe_reply(link, {"text": "这个得联网查，我没有天气数据。"})
        self.assertEqual(len(captured), 1)
        progress = {"text": "你还在查吗", "final": True}
        link.user_speech(progress)
        bridge.observe_user(link, progress)
        self.assertEqual(len(captured), 1)
        cancel = {"text": "停止当前任务", "final": True}
        link.user_speech(cancel)
        bridge.observe_user(link, cancel)
        await link.recovery_task
        self.assertEqual(captured[-1]["arguments"]["kind"], "cancel")
        self.assertTrue(link.cancelled)
        self.assertFalse(await bridge.from_model(link, {"type": "tool_call", "name": "delegate", "arguments": {"kind": "task"}}))

    async def test_gateway_routing_does_not_affect_qa_computers_or_smalltalk(self):
        bridge = AgentBridge(SimpleNamespace(), lambda *args, **kw: None)
        for credential, mode, text in ((None, "delegation", "深圳天气"), (("hosted",), "qa", "深圳天气"),
                                       (("hosted",), "delegation", "你好")):
            link = SessionLink(bridge, SimpleNamespace(id=1), SimpleNamespace(credential=credential))
            link.mode = mode
            frame = {"text": text, "final": True}
            link.user_speech(frame)
            bridge.observe_user(link, frame)
            bridge.observe_reply(link, {"text": text})
            self.assertIsNone(link.recovery_task)

    async def test_progress_question_does_not_replace_a_running_hosted_task(self):
        captured, sent = [], []
        async def capture(_link, payload):
            captured.append(payload)
        async def send(payload):
            sent.append(json.loads(payload))
        bridge = AgentBridge(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)), lambda *args, **kw: None)
        bridge.to_agent = capture
        link = SessionLink(bridge, SimpleNamespace(id=1), SimpleNamespace(credential=("hosted",), agent_id="srv-test"))
        link.upstream = SimpleNamespace(send=send)
        link.outstanding = 1
        link.user_speech({"delta": "你还在查吗", "final": True})
        frame = {"type": "tool_call", "name": "delegate", "arguments": {"kind": "task", "text": "查询进度"}}
        self.assertFalse(await bridge.from_model(link, frame))
        self.assertFalse(await bridge.from_model(link, {**frame, "arguments": None}))
        self.assertEqual(captured, [])
        self.assertEqual(link.outstanding, 1)
        self.assertTrue(sent[-1]["text"].startswith("progress\n"))
        link.user_text = "你还在"
        self.assertFalse(await bridge.from_model(link, {**frame, "arguments": {"text": "你还在查吗", "kind": "task"}}))
        self.assertEqual(captured, [])
        link.user_speech({"delta": "另外查一下北京天气", "final": True})
        await bridge.from_model(link, frame)
        self.assertEqual(len(captured), 1)

    async def test_hosted_question_echo_recovers_once_without_restarting_cancelled_tasks(self):
        captured, sent = [], []
        async def capture(_link, payload):
            captured.append(payload)
        async def send(payload):
            sent.append(json.loads(payload))
        bridge = AgentBridge(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)), lambda *args, **kw: None)
        bridge.to_agent = capture
        link = SessionLink(bridge, SimpleNamespace(id=1), SimpleNamespace(credential=("hosted",), agent_id="srv-test"))
        link.client = link.upstream = SimpleNamespace(send=send)
        link.user_speech({"delta": "深圳今天天气怎么样", "text": "深圳今天天气怎么样？", "final": True})
        bridge.observe_reply(link, {"text": "深圳今天天气怎么样？"})
        await link.recovery_task
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["arguments"]["kind"], "task")
        bridge.observe_reply(link, {"text": "深圳今天天气怎么样？"})
        self.assertEqual(len(captured), 1)
        self.assertFalse(await bridge.from_model(link, {"type": "tool_call", "name": "delegate", "arguments": {"kind": "task"}}))
        link.outstanding = 0
        link.user_speech({"delta": "新的路线问题", "final": True})
        link.cancelled = True
        bridge.observe_reply(link, {"text": "新的路线问题"})
        self.assertEqual(len(captured), 1)

    async def test_hosted_delegation_preserves_actual_transcript_without_changing_computer_calls(self):
        captured = []
        async def capture(_link, payload):
            captured.append(payload)
        bridge = AgentBridge(SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)), lambda *args, **kw: None)
        bridge.to_agent = capture
        agent = SimpleNamespace(credential=("hosted",), agent_id="srv-test")
        link = SessionLink(bridge, SimpleNamespace(id=1), agent)
        link.user_speech({"delta": "比亚迪海鸥", "final": False})
        link.user_speech({"delta": "在中国的售价", "final": True})
        frame = {"type": "tool_call", "name": "delegate", "arguments": {"kind": "task", "text": "比亚迪海外售价"}}
        await bridge.from_model(link, frame)
        self.assertEqual(captured[-1]["original_user_text"], "比亚迪海鸥在中国的售价")
        self.assertIn("Original user request", captured[-1]["arguments"]["text"])
        self.assertEqual(frame["arguments"]["text"], "比亚迪海外售价")
        agent.credential = None
        await bridge.from_model(link, frame)
        self.assertNotIn("original_user_text", captured[-1])
        self.assertEqual(captured[-1]["arguments"], frame["arguments"])

    def test_cancel_barrier_ignores_old_utterance_tail_and_accepts_next_speech(self):
        link = SessionLink(None, SimpleNamespace(id=1), None)
        link.user_speech({"delta": "查路线", "final": False})
        link.cancelled = True
        link.cancelled_utterance = link.asr_open
        link.user_speech({"delta": "比较一下", "final": False})
        self.assertTrue(link.cancelled)
        link.user_speech({"delta": "", "final": True})
        self.assertTrue(link.cancelled)
        link.user_speech({"delta": "换个问题", "final": False})
        self.assertFalse(link.cancelled)
        self.assertEqual(link.user_text, "换个问题")

    async def test_cancel_blocks_automatic_retry_until_new_user_input(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            pc, phone = await self.agent(), await self.phone()
            attach = await self.recv(pc)
            sid = attach["session_id"]
            await pc.send(json.dumps({"type": "session.memories", "session_id": sid, "memories": []}))
            await self.recv_type(phone, "session.ready")
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE first"}))
            await self.recv_type(pc, "tool_call")
            await self.recv_type(phone, "tool_call")
            await phone.send(json.dumps({"type": "task.cancel", "task_id": "t_1"}))
            await self.recv_type(pc, "task.cancel")
            await pc.send(json.dumps({"type": "input.text", "session_id": sid, "role": "tool",
                                      "text": "result stopped"}))
            stopped = await self.recv_type(phone, "debug.input")
            self.assertIn("已停止，没有继续查", stopped["text"])
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(pc.recv(), .2)
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(phone.recv(), .2)
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE new request"}))
            call = await self.recv_type(pc, "tool_call")
            self.assertEqual(call["arguments"]["task"], "new request")
            await self.recv_type(phone, "tool_call")
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE __cancel__"}))
            self.assertEqual((await self.recv_type(pc, "tool_call"))["arguments"], {"kind": "cancel"})
            await self.recv_type(phone, "tool_call")
            await pc.send(json.dumps({"type": "input.text", "session_id": sid, "role": "tool", "text": "result stopped"}))
            await self.recv_type(phone, "debug.input")
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(pc.recv(), .2)
            await phone.close()
            await pc.close()

    async def test_tickets_and_agent_endpoint(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            voice, agent_ticket = await self.ticket("alice", "voice"), await self.ticket("alice", "agent")
            await self.expect_status(connect(f"ws://127.0.0.1:{self.port}/agent?ticket={voice}",
                                             subprotocols=[AGENT_PROTOCOL]), 403)
            await self.expect_status(connect(f"ws://127.0.0.1:{self.port}/?ticket={agent_ticket}"), 403)
            await self.expect_status(connect(f"ws://127.0.0.1:{self.port}/agent?ticket={await self.ticket('alice', 'agent')}"), 400)
            await self.expect_status(connect(f"ws://127.0.0.1:{self.port}/agent", subprotocols=[AGENT_PROTOCOL],
                                             additional_headers={"Authorization": f"Bearer {TOKEN}"}), 403)
            status, _, body = await self.request("POST", "/auth/ws-ticket", self.access["alice"], {"purpose": "x"})
            self.assertEqual((status, body["error"]), (400, "invalid_purpose"))
            status, _, body = await self.request("POST", "/auth/ws-ticket", TOKEN, {"purpose": "agent"})
            self.assertEqual((status, body["error"]), (403, "agent_requires_account"))
            # Acceptance 1: the logged-in computer shows up in the owner's list only.
            pc = await self.agent()
            status, _, listed = await self.request("GET", "/auth/agents", self.access["alice"])
            self.assertEqual(status, 200)
            entry = listed["agents"][0]
            self.assertEqual((entry["agent_id"], entry["name"], entry["workspace"], entry["online"], entry["busy"]),
                             ("pc-1", "devbox", "liveCode", True, False))
            _, _, other = await self.request("GET", "/auth/agents", self.access["bob"])
            self.assertEqual(other["agents"], [])
            # Same agent id again: the old connection is replaced.
            pc2 = await self.agent()
            self.assertEqual(await self.recv(pc), {"type": "agent.replaced"})
            with self.assertRaises(ConnectionClosed):
                await asyncio.wait_for(pc.recv(), 5)
            # Bob cannot claim alice's online agent id.
            ws = await connect(f"ws://127.0.0.1:{self.port}/agent?ticket={await self.ticket('bob', 'agent')}",
                               subprotocols=[AGENT_PROTOCOL])
            await ws.send(json.dumps({"type": "agent.hello", "agent_id": "pc-1"}))
            self.assertEqual((await self.recv(ws))["code"], "agent_forbidden")
            await pc2.close()
            await asyncio.sleep(0.2)
            _, _, listed = await self.request("GET", "/auth/agents", self.access["alice"])
            self.assertFalse(listed["agents"][0]["online"])

    async def test_delegation_round_trip_and_confirm(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_CONFIRM_TIMEOUT=0.5)
            pc = await self.agent()
            phone = await self.phone(memories=["phone memory"])
            attach = await self.recv(pc)
            self.assertEqual((attach["type"], attach["mode"]), ("session.attach", "delegation"))
            sid = attach["session_id"]
            await pc.send(json.dumps({"type": "session.memories", "session_id": sid, "memories": ["likes tabs"]}))
            ready = await self.recv_type(phone, "session.ready")
            self.assertNotIn("agent_id", ready["start"])  # stripped before the model
            self.assertEqual(ready["start"]["memories"], ["phone memory", "likes tabs"])
            _, _, listed = await self.request("GET", "/auth/agents", self.access["alice"])
            self.assertTrue(listed["agents"][0]["busy"])
            # Acceptance 2: speak -> tool_call mirrored -> agent works -> result injected into the model.
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": f"DELEGATE {self.SECRET_TASK}"}))
            mirrored = await self.recv(pc)
            self.assertEqual((mirrored["type"], mirrored["session_id"]), ("user.text", sid))
            call = await self.recv(pc)
            self.assertEqual((call["type"], call["name"], call["session_id"], call["frame"]), ("tool_call", "delegate", sid, 7))
            self.assertEqual(call["arguments"], {"task": self.SECRET_TASK})
            self.assertEqual((await self.recv_type(phone, "tool_call"))["name"], "delegate")  # phone sees it too
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Read README", "detail": "x" * 5000}))
            update = await self.recv_type(phone, "task.update")
            self.assertEqual((update["task_id"], update["status"], len(update["detail"])), ("t_1", "running", 2000))
            # Structured card fields pass through, checked: no outside path, no secret, kinds known.
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Read README", "detail": "",
                                      "steps": [{"kind": "read", "text": "读 README.md"}, {"kind": "x", "text": "?"}],
                                      "files": [{"path": "src/a.ts", "added": 2, "removed": 1},
                                                {"path": "/etc/passwd", "added": 1, "removed": 0}],
                                      "output": "ok\nAPI_KEY=abcdef123456", "summary": "见 /Users/alice/proj/x.md"}))
            update = await self.recv_type(phone, "task.update")
            self.assertEqual(update["steps"], [{"kind": "read", "text": "读 README.md"}, {"kind": "other", "text": "?"}])
            self.assertEqual(update["files"], [{"path": "src/a.ts", "added": 2, "removed": 1}])
            self.assertEqual((update["output"], update["summary"]), ("ok\nAPI_KEY=***", "见 …/x.md"))
            await pc.send(json.dumps({"type": "input.text", "session_id": sid, "role": "tool",
                                      "text": "result done\n# LiveCode"}))
            injected = await self.recv_type(phone, "debug.input")
            self.assertEqual((injected["role"], injected["text"]), ("tool", "result done\n# LiveCode"))
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "done",
                                      "title": "Read README", "detail": ""}))
            self.assertEqual((await self.recv_type(phone, "task.update"))["status"], "done")
            # Acceptance 3: confirmation, rejected then approved; cancel; timeout auto-denies.
            for approve in (False, True):
                confirm_id = f"c_{int(approve)}"
                await pc.send(json.dumps({"type": "confirm.request", "session_id": sid, "task_id": "t_2",
                                          "confirm_id": confirm_id, "summary": "将要执行：rm -rf tmp"}))
                request = await self.recv_type(phone, "confirm.request")
                self.assertEqual((request["confirm_id"], request["task_id"]), (confirm_id, "t_2"))
                await phone.send(json.dumps({"type": "confirm.response", "confirm_id": confirm_id, "approve": approve}))
                self.assertEqual(await self.recv(pc), {"type": "confirm.response", "confirm_id": confirm_id,
                                                       "approve": approve})
            await phone.send(json.dumps({"type": "task.cancel", "task_id": "t_2"}))
            self.assertEqual(await self.recv(pc), {"type": "task.cancel", "session_id": sid, "task_id": "t_2"})
            await pc.send(json.dumps({"type": "confirm.request", "session_id": sid, "task_id": "t_3",
                                      "confirm_id": "c_late", "summary": "git push"}))
            await self.recv_type(phone, "confirm.request")
            self.assertEqual(await self.recv(pc, 3), {"type": "confirm.response", "confirm_id": "c_late", "approve": False})
            self.assertFalse([f for f in model.received if f.get("type") in ("confirm.response", "task.cancel")])
            # Messages for another session id are ignored.
            await pc.send(json.dumps({"type": "input.text", "session_id": "s_999", "role": "tool", "text": "result done"}))
            # Session end detaches the computer.
            await phone.close()
            self.assertEqual(await self.recv(pc), {"type": "session.detach", "session_id": sid})
            self.assertEqual(sum(1 for f in model.received if f.get("role") == "tool"), 1)
            await asyncio.sleep(0.2)
            _, _, listed = await self.request("GET", "/auth/agents", self.access["alice"])
            self.assertFalse(listed["agents"][0]["busy"])
            await pc.close()
        store = new_store(self.dir)
        actions = [r["action"] for r in store.db.execute("SELECT action FROM audit WHERE action LIKE 'agent.%'")]
        audit_text = json.dumps([dict(r) for r in store.db.execute("SELECT * FROM audit")], ensure_ascii=False)
        store.db.close()
        for action in ("agent.attach", "agent.confirm_request", "agent.confirm", "agent.cancel",
                       "agent.confirm_timeout", "agent.detach"):
            self.assertIn(action, actions)
        log = self.log.read_text()
        for private in (self.SECRET_TASK, "LiveCode\\n", "rm -rf tmp", "likes tabs", "phone memory"):
            self.assertNotIn(private, log + audit_text)

    async def test_agent_drop_fails_running_task_but_keeps_session(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_AGENT_RESUME_GRACE=0)
            pc = await self.agent()
            phone = await self.phone()
            sid = (await self.recv(pc))["session_id"]  # no memories reply: 2 s timeout, empty list
            ready = await self.recv_type(phone, "session.ready")
            self.assertEqual(ready["start"]["memories"], [])
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE build it"}))
            await self.recv_type(pc, "tool_call")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Build", "detail": ""}))
            await self.recv_type(phone, "task.update")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_2", "status": "done",
                                      "title": "Done already", "detail": ""}))
            await pc.send(json.dumps({"type": "confirm.request", "session_id": sid, "task_id": "t_3",
                                      "confirm_id": "c_1", "summary": "git push"}))
            await self.recv_type(phone, "confirm.request")
            await pc.close()  # Acceptance 4
            self.assertEqual(await self.recv_type(phone, "agent.offline"), {"type": "agent.offline"})
            cards = {}
            for _ in range(2):  # every task last seen running / awaiting confirmation is failed on the phone
                card = await self.recv_type(phone, "task.update")
                cards[card["task_id"]] = (card["status"], card["title"], card["detail"])
            self.assertEqual(cards, {"t_1": ("failed", "Build", "电脑已离线"), "t_3": ("failed", "", "电脑已离线")})
            failed = await self.recv_type(phone, "debug.input")
            self.assertEqual((failed["role"], failed["text"]), ("tool", "result failed"))
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "still there?"}))
            self.assertEqual((await self.recv_type(phone, "debug.input"))["text"], "still there?")
            await phone.close()
        store = new_store(self.dir)
        self.assertTrue(store.db.execute("SELECT 1 FROM audit WHERE action='agent.confirm_auto_denied'").fetchone())
        store.db.close()

    async def test_agent_reconnect_resumes_the_same_phone_session(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_AGENT_RESUME_GRACE=5)
            pc = await self.agent()
            phone = await self.phone()
            attach = await self.recv(pc)
            sid = attach["session_id"]
            await self.recv_type(phone, "session.ready")
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE build it"}))
            await self.recv_type(pc, "tool_call")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Build", "detail": ""}))
            await self.recv_type(phone, "task.update")
            await pc.send(json.dumps({"type": "confirm.request", "session_id": sid, "task_id": "t_1",
                                      "confirm_id": "c_1", "summary": "git push"}))
            await self.recv_type(phone, "confirm.request")
            await pc.close()
            self.assertEqual(await self.recv_type(phone, "agent.reconnecting"), {"type": "agent.reconnecting"})
            # While it reconnects, the model's next delegation and the phone's words wait for the computer; an answer
            # to the approval asked before the drop is dropped (that approval failed closed).
            await phone.send(json.dumps({"type": "confirm.response", "confirm_id": "c_1", "approve": True}))
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE then test it"}))
            back = await self.agent()
            resumed = await self.recv(back)
            self.assertEqual(resumed, {"type": "session.attach", "session_id": sid, "mode": "delegation",
                                       "resume": True})
            waited = [await self.recv(back), await self.recv(back)]
            self.assertEqual([f["type"] for f in waited], ["user.text", "tool_call"])
            self.assertEqual(await self.recv_type(phone, "agent.online"), {"type": "agent.online"})
            # Same session: the computer's card reaches the phone, and the session is not failed.
            await back.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "done",
                                        "title": "Build", "detail": ""}))
            card = await self.recv_type(phone, "task.update")
            self.assertEqual((card["task_id"], card["status"]), ("t_1", "done"))
            await phone.close()
            await back.close()
        store = new_store(self.dir)
        actions = {r[0] for r in store.db.execute("SELECT action FROM audit")}
        self.assertTrue({"agent.suspend", "agent.resume", "agent.confirm_auto_denied"} <= actions)
        self.assertNotIn("agent.offline", actions)
        store.db.close()

    async def test_agent_that_does_not_come_back_fails_its_tasks(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_AGENT_RESUME_GRACE=0.5)
            pc = await self.agent()
            phone = await self.phone()
            sid = (await self.recv(pc))["session_id"]
            await self.recv_type(phone, "session.ready")
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "DELEGATE build it"}))
            await self.recv_type(pc, "tool_call")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Build", "detail": ""}))
            await self.recv_type(phone, "task.update")
            await pc.close()
            await self.recv_type(phone, "agent.reconnecting")
            self.assertEqual(await self.recv_type(phone, "agent.offline"), {"type": "agent.offline"})
            card = await self.recv_type(phone, "task.update")
            self.assertEqual((card["task_id"], card["status"], card["detail"]), ("t_1", "failed", "电脑已离线"))
            failed = await self.recv_type(phone, "debug.input")
            self.assertEqual((failed["role"], failed["text"]), ("tool", "result failed"))
            # Coming back later is a fresh start: the old session is not attached again.
            back = await self.agent()
            with self.assertRaises(asyncio.TimeoutError):
                await self.recv(back, timeout=0.5)
            await phone.close()
            await back.close()

    async def test_attach_errors_cross_user_busy_offline(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            pc = await self.agent()
            # Acceptance 5: another account selecting this computer.
            intruder = await self.phone(uid="bob")
            self.assertEqual(await self.expect_error(intruder, "agent_forbidden"), 1008)
            owner = await self.phone()
            await self.recv(pc)
            await self.recv_type(owner, "session.ready", timeout=5)
            second = await self.phone()
            self.assertEqual(await self.expect_error(second, "agent_busy"), 1013)
            ghost = await self.phone(agent_id="pc-unknown")
            self.assertEqual(await self.expect_error(ghost, "agent_offline"), 1013)
            self.assertFalse([f for f in model.received if "agent_id" in f])
            await owner.close()
            await pc.close()
        store = new_store(self.dir)
        self.assertTrue(store.db.execute("SELECT 1 FROM audit WHERE action='agent.forbidden' AND actor='bob'").fetchone())
        store.db.close()


class MemoryTests(DelegationHarness):
    async def voice(self, uid, mode="delegation", memories=None, legacy=False):
        if legacy:
            ws = await connect(f"ws://127.0.0.1:{self.port}/", additional_headers={"Authorization": f"Bearer {TOKEN}"})
        else:
            ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket(uid, None)}")
        start = {"type": "session.start", "mode": mode}
        if memories is not None:
            start["memories"] = memories
        await ws.send(json.dumps(start))
        return ws, await self.recv_type(ws, "session.ready")

    async def test_fresh_browser_call_omits_both_stores_and_keeps_scene_rules(self):
        store = new_store(self.dir)
        for uid in ("alice", "bob"):
            store.add_memory(uid, "saved account note")
        store.db.close()
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_FRESH_WEB_ACCOUNTS="alice")
            agent = await self.agent("alice")
            async with connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('alice', None)}",
                               user_agent_header="Mozilla/5.0 test browser") as phone:
                await phone.send(json.dumps({"type": "session.start", "mode": "delegation", "agent_id": "pc-1",
                                             "memories": ["current scene"]}))
                attach = await self.recv_type(agent, "session.attach")
                self.assertTrue(attach["fresh_conversation"])
                await agent.send(json.dumps({"type": "session.memories", "session_id": attach["session_id"],
                                             "memories": ["previous agent note"]}))
                ready = await self.recv_type(phone, "session.ready")
                self.assertEqual(ready["start"]["memories"], ["current scene"])
                await phone.send(json.dumps({"type": "input.text", "role": "user", "text": "MEMORY add new note"}))
            await agent.close()
            async with connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('bob', None)}",
                               user_agent_header="Mozilla/5.0 test browser") as phone:
                await phone.send(json.dumps({"type": "session.start", "mode": "delegation"}))
                ready = await self.recv_type(phone, "session.ready")
                self.assertEqual(ready["start"]["memories"], ["saved account note"])
            store = new_store(self.dir)
            self.assertEqual(store.memories_for_prompt("alice"), ["saved account note"])
            store.db.close()

    async def test_memory_tool_persists_across_sessions(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            alice = self.access["alice"]
            ws, ready = await self.voice("alice")
            self.assertEqual(ready["start"]["memories"], [])
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "MEMORY add 我喜欢用 TypeScript"}))
            call = await self.recv_type(ws, "tool_call")  # still forwarded to the phone, unchanged
            self.assertEqual(call["arguments"], {"op": "add", "text": "我喜欢用 TypeScript"})
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "MEMORY add 我喜欢用 TypeScript"}))
            await self.recv_type(ws, "tool_call")
            await ws.close()
            status, _, listed = await self.request("GET", "/auth/memories", alice)
            self.assertEqual([(m["text"], m["source"]) for m in listed["memories"]], [("我喜欢用 TypeScript", "model")])
            # New delegation session: stored memories merged with what the client sent, deduplicated.
            ws, ready = await self.voice("alice", memories=["Uses vim", "我喜欢用   TypeScript"])
            self.assertEqual(ready["start"]["memories"], ["我喜欢用 TypeScript", "Uses vim"])
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "MEMORY remove 我喜欢用 typescript"}))
            await self.recv_type(ws, "tool_call")
            await ws.close()
            await asyncio.sleep(0.1)
            status, _, listed = await self.request("GET", "/auth/memories", alice)
            self.assertEqual(listed["memories"], [])
            # QA sessions, the legacy user and other accounts get nothing injected; QA starts pass through untouched.
            status, _, _ = await self.request("POST", "/auth/memories", alice, {"text": "secret preference"})
            ws, ready = await self.voice("alice", mode="qa")
            self.assertNotIn("memories", ready["start"])
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "MEMORY add qa note"}))
            await self.recv_type(ws, "tool_call")
            await ws.close()
            ws, ready = await self.voice(None, legacy=True)
            self.assertNotIn("memories", ready["start"])
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "MEMORY add legacy note"}))
            await self.recv_type(ws, "tool_call")
            await ws.close()
            ws, ready = await self.voice("bob")
            self.assertEqual(ready["start"]["memories"], [])
            await ws.close()
            await asyncio.sleep(0.1)
            _, _, listed = await self.request("GET", "/auth/memories", alice)
            self.assertEqual([m["text"] for m in listed["memories"]], ["secret preference"])

    async def test_memory_api(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            alice, bob = self.access["alice"], self.access["bob"]
            status, _, body = await self.request("POST", "/auth/memories", alice, {"text": "a" * 501})
            self.assertEqual((status, body["error"]), (400, "text_too_long"))
            status, _, body = await self.request("POST", "/auth/memories", alice, {"text": " "})
            self.assertEqual((status, body["error"]), (400, "text_required"))
            status, _, body = await self.request("POST", "/auth/memories", alice, {"text": "prefers dark mode"},
                                                 {"Origin": "https://evil.example"})
            self.assertEqual((status, body["error"]), (403, "origin_not_allowed"))
            _, _, first = await self.request("POST", "/auth/memories", alice, {"text": "prefers dark mode"},
                                             {"Origin": ORIGIN})
            self.assertTrue(first["created"])
            _, _, again = await self.request("POST", "/auth/memories", alice, {"text": "prefers dark mode"})
            self.assertEqual((again["created"], again["memory"]["id"]), (False, first["memory"]["id"]))
            await self.request("POST", "/auth/memories", alice, {"text": "second"})
            _, _, listed = await self.request("GET", "/auth/memories", alice)
            self.assertEqual([m["text"] for m in listed["memories"]], ["second", "prefers dark mode"])
            self.assertEqual((listed["limit"], listed["max_chars"]), (200, 500))
            status, _, _ = await self.request("DELETE", f"/auth/memories/{first['memory']['id']}", bob)
            self.assertEqual(status, 404)  # another account cannot touch it
            _, _, other = await self.request("GET", "/auth/memories", bob)
            self.assertEqual(other["memories"], [])
            status, _, _ = await self.request("DELETE", f"/auth/memories/{first['memory']['id']}", alice)
            self.assertEqual(status, 200)
            _, _, cleared = await self.request("DELETE", "/auth/memories", alice)
            self.assertEqual(cleared["deleted"], 1)
            status, _, body = await self.request("GET", "/auth/memories", TOKEN)
            self.assertEqual((status, body["error"]), (403, "memories_require_account"))
            status, _, body = await self.request("GET", "/admin/users", alice)
            self.assertEqual(status, 403)
        self.assertNotIn("prefers dark mode", self.log.read_text())

    async def test_conversation_history_api(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            alice, bob = self.access["alice"], self.access["bob"]
            ws, _ = await self.voice("alice")
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "SAY 帮我读 README|好的，我去读"}))
            await self.recv_type(ws, "reply.done")
            await ws.close()
            for _ in range(50):
                _, _, listed = await self.request("GET", "/auth/conversations", alice)
                if listed["conversations"]:
                    break
                await asyncio.sleep(0.05)
            self.assertEqual((listed["total"], listed["retention_days"]), (1, 90))
            item = listed["conversations"][0]
            self.assertEqual((item["mode"], item["title"], item["messages"]), ("delegation", "SAY 帮我读 README|好的，我去读", 3))
            _, _, got = await self.request("GET", f"/auth/conversations/{item['id']}", alice)
            self.assertEqual([(e["role"], e["kind"], e["text"]) for e in got["conversation"]["entries"]],
                             [("user", "typed", "SAY 帮我读 README|好的，我去读"), ("user", "speech", "帮我读 README"),
                              ("assistant", "reply", "好的，我去读")])
            status, _, _ = await self.request("GET", f"/auth/conversations/{item['id']}", bob)
            self.assertEqual(status, 404)  # another account cannot read it
            status, _, _ = await self.request("DELETE", f"/auth/conversations/{item['id']}", bob)
            self.assertEqual(status, 404)
            status, _, body = await self.request("GET", "/auth/conversations/../../etc", alice)
            self.assertEqual(status, 404)
            status, _, body = await self.request("GET", "/auth/conversations?offset=x", alice)
            self.assertEqual((status, body["error"]), (400, "invalid_page"))
            status, _, body = await self.request("DELETE", f"/auth/conversations/{item['id']}", alice,
                                                 headers={"Origin": "https://evil.example"})
            self.assertEqual((status, body["error"]), (403, "origin_not_allowed"))
            status, _, _ = await self.request("DELETE", f"/auth/conversations/{item['id']}", alice)
            self.assertEqual(status, 200)
            _, _, listed = await self.request("GET", "/auth/conversations", alice)
            self.assertEqual(listed["total"], 0)
            status, _, body = await self.request("GET", "/auth/conversations", TOKEN)
            self.assertEqual((status, body["error"]), (403, "memories_require_account"))
        self.assertNotIn("帮我读 README", self.log.read_text())


class FakeTsAsr:
    """TS-ASR stand-in: enrollment HTTP API on one port, the realtime WebSocket on another."""
    KEY = "tsasr-key-that-is-longer-than-thirty-two-characters"

    def __init__(self, directory):
        self.key_file = directory / "tsasr.json"
        write_secret(self.key_file, json.dumps({"api_key": self.KEY}))
        self.enrolled, self.deleted, self.streams = [], [], []
        self.http_port, self.ws_port = unused_port(), unused_port()

    def env(self):
        return {"DUPLEX_TSASR_URL": f"http://127.0.0.1:{self.http_port}", "DUPLEX_TSASR_KEY_FILE": str(self.key_file),
                "DUPLEX_TSASR_WS_URL": f"ws://127.0.0.1:{self.ws_port}"}

    async def __aenter__(self):
        fake = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body=None):
                data = json.dumps(body).encode() if body is not None else b""
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                if self.headers.get("X-API-Key") != FakeTsAsr.KEY:
                    return self.reply(401, {"error_code": "unauthorized"})
                if self.path == "/auth/v1/ephemeral-tokens":
                    return self.reply(200, {"access_token": "eph-token"})
                clips = body.count(b'name="audio"')
                if b"OTHER" in body:
                    return self.reply(422, {"audio_index": 1, "error_code": "speaker_samples_inconsistent"})
                if b"SHORT" in body:
                    return self.reply(200, {"enrollment_id": "enr_short", "status": "unknown",
                                            "speaker_identity_available": False})
                fake.enrolled.append((clips, b'name="scope"\r\n\r\napi_key' in body))
                self.reply(200, {"enrollment_id": f"enr_{len(fake.enrolled)}", "status": "ready",
                                 "speaker_identity_available": True})

            def do_DELETE(self):
                fake.deleted.append(self.path.rsplit("/", 1)[1])
                self.reply(204)

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", self.http_port), Handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

        async def realtime(ws):
            query = parse_qs(urlsplit(ws.request.path).query)
            self.streams.append(query)
            await ws.send(json.dumps({"type": "Begin", "id": "s1"}))
            received, said = 0, False
            async for message in ws:
                if isinstance(message, bytes):
                    received += len(message)
                    if received >= 9600 and not said:
                        said = True
                        for turn in ({"turn_order": 0, "transcript": "你好", "end_of_turn": False},
                                     {"turn_order": 0, "transcript": "你好。", "end_of_turn": True,
                                      "speaker_label": "A"},
                                     {"turn_order": 1, "transcript": "珠穆朗玛峰有多高", "end_of_turn": True,
                                      "speaker_label": "UNKNOWN"}):
                            await ws.send(json.dumps({"type": "Turn", **turn}))
                elif json.loads(message).get("type") == "Terminate":
                    await ws.send(json.dumps({"type": "Termination", "audio_duration_seconds": received / 32000}))
                    return

        self.ws_server = await serve(realtime, "127.0.0.1", self.ws_port).__aenter__()
        return self

    async def __aexit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.ws_server.close()
        await self.ws_server.wait_closed()


class VoiceprintTests(DelegationHarness):
    async def frames(self, ws, *kinds):
        """The first frame of each kind, in whatever order they come."""
        seen = {}
        while len(seen) < len(kinds):
            frame = await self.recv(ws)
            if isinstance(frame, dict) and frame.get("type") in kinds:
                seen.setdefault(frame["type"], frame)
        return [seen[k] for k in kinds]

    def clips(self, marker=b""):
        return [base64.b64encode(b"RIFF" + marker + bytes(64)).decode() for _ in range(3)]

    async def test_unavailable_without_service(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            status, _, body = await self.request("GET", "/auth/voiceprints", self.access["alice"])
            self.assertEqual((status, body["available"], body["voiceprints"]), (200, False, []))
            status, _, body = await self.request("POST", "/auth/voiceprints", self.access["alice"],
                                                 {"name": "我的电脑", "clips": self.clips()})
            self.assertEqual((status, body["error"]), (503, "voiceprint_unavailable"))
            # A call that asks for a voiceprint still works, with the usual captions.
            ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('alice', None)}")
            await ws.send(json.dumps({"type": "session.start", "mode": "qa", "voiceprint": "vp_x"}))
            state, ready = await self.frames(ws, "focus.state", "session.ready")
            self.assertEqual(state["reason"], "voiceprint_unavailable")
            self.assertNotIn("voiceprint", ready["start"])
            await ws.close()

    async def test_enroll_select_and_delete(self):
        async with FakeModel() as model, FakeTsAsr(self.dir) as tsasr:
            self.secrets.append(FakeTsAsr.KEY)
            await self.start(f"{model.url}=4", **tsasr.env())
            alice, bob = self.access["alice"], self.access["bob"]
            status, _, body = await self.request("POST", "/auth/voiceprints", alice,
                                                 {"name": "我的电脑", "clips": self.clips()[:2]})
            self.assertEqual((status, body["error"]), (400, "clips_required"))
            status, _, body = await self.request("POST", "/auth/voiceprints", alice,
                                                 {"name": "我的电脑", "clips": self.clips(b"OTHER")})
            self.assertEqual((status, body["error"], body["audio_index"]), (422, "speaker_samples_inconsistent", 1))
            status, _, body = await self.request("POST", "/auth/voiceprints", alice,
                                                 {"name": "我的电脑", "clips": self.clips(b"SHORT")})
            self.assertEqual((status, body["error"]), (422, "insufficient_speech"))
            self.assertEqual(tsasr.deleted, ["enr_short"])   # the unusable enrollment is not left behind
            status, _, body = await self.request("POST", "/auth/voiceprints", alice,
                                                 {"name": "我的电脑", "clips": self.clips()}, {"Origin": ORIGIN})
            self.assertEqual(status, 200, body)
            voiceprint = body["voiceprint"]
            self.assertEqual(set(voiceprint), {"id", "name", "created"})   # the enrollment id stays server-side
            self.assertEqual(tsasr.enrolled, [(3, True)])
            _, _, listed = await self.request("GET", "/auth/voiceprints", alice)
            self.assertEqual((listed["available"], [v["name"] for v in listed["voiceprints"]]), (True, ["我的电脑"]))
            _, _, other = await self.request("GET", "/auth/voiceprints", bob)
            self.assertEqual(other["voiceprints"], [])
            status, _, _ = await self.request("DELETE", f"/auth/voiceprints/{voiceprint['id']}", bob)
            self.assertEqual(status, 404)

            # A call with the voiceprint: captions of that voice only; the model never sees the field.
            ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('alice', None)}")
            await ws.send(json.dumps({"type": "session.start", "mode": "qa", "voiceprint": voiceprint["id"]}))
            ready, state = await self.frames(ws, "session.ready", "focus.state")
            self.assertNotIn("voiceprint", ready["start"])
            self.assertEqual(state["state"], "on")
            for _ in range(4):
                await ws.send(bytes(3200))
            focus = [await self.recv_type(ws, "user.focus") for _ in range(3)]
            self.assertEqual([(f["text"], f["final"]) for f in focus], [("你好", False), ("你好。", True), ("", True)])
            self.assertEqual(tsasr.streams[0]["fourhz_enrollment_id"], ["enr_1"])
            self.assertEqual(tsasr.streams[0]["token"], ["eph-token"])
            await ws.close()

            # Someone else's or an unknown voiceprint: the call goes on with the usual captions.
            ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('bob', None)}")
            await ws.send(json.dumps({"type": "session.start", "mode": "qa", "voiceprint": voiceprint["id"]}))
            state, _ = await self.frames(ws, "focus.state", "session.ready")
            self.assertEqual(state["reason"], "voiceprint_not_found")
            await ws.close()

            status, _, _ = await self.request("DELETE", f"/auth/voiceprints/{voiceprint['id']}", alice)
            self.assertEqual(status, 200)
            self.assertEqual(tsasr.deleted[-1], "enr_1")
            _, _, listed = await self.request("GET", "/auth/voiceprints", alice)
            self.assertEqual(listed["voiceprints"], [])
            self.assertEqual(len(tsasr.streams), 1)
        self.assertNotIn("enr_1", self.log.read_text())


class LockingModel(FakeWorker):
    """Like the real server: refuses while a session runs, and frees the slot a little after it ends."""

    def __init__(self, release_delay=0.3):
        super().__init__()
        self.release_delay, self.busy, self.refusals, self.starts = release_delay, False, 0, []

    async def __aenter__(self):
        async def handle(ws):
            if self.busy:
                self.refusals += 1
                await ws.send(json.dumps({"type": "error", "message": "another session is running"}))
                await ws.close()
                return
            self.busy = True
            try:
                with contextlib.suppress(Exception):
                    first = await ws.recv()
                    self.starts.append(first)
                    await ws.send(json.dumps({"type": "session.ready"}))
                    async for message in ws:
                        if isinstance(message, str):
                            await ws.send(message)
            finally:
                await asyncio.sleep(self.release_delay)
                self.busy = False

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        self.server = await serve(handle, "127.0.0.1", self.port, process_request=health).__aenter__()
        return self


class HandoffTests(GatewayHarness):
    START = '{"type":"session.start","mode":"qa"}'

    async def ready(self, ws):
        frame = json.loads(await asyncio.wait_for(ws.recv(), 8))
        while frame.get("type") == "queue":
            frame = json.loads(await asyncio.wait_for(ws.recv(), 8))
        self.assertEqual(frame, {"type": "session.ready"})

    async def test_queued_client_waits_for_model_release(self):
        async with LockingModel(release_delay=0.4) as model:
            await self.start(f"{model.url}=1", DUPLEX_QUEUE_TIMEOUT=10)
            first = await self.ws(TOKEN)
            await first.send(self.START)
            await self.ready(first)
            second = await self.ws(TOKEN)
            self.assertEqual(json.loads(await asyncio.wait_for(second.recv(), 5))["type"], "queue")
            await second.send(self.START)  # held while queued
            await first.close()  # the gateway admits at once; the model is still releasing
            await self.ready(second)  # never the raw "another session is running"
            await self.echo_ok(second, "after handoff")
            self.assertGreater(model.refusals, 0)
            self.assertEqual(model.starts.count(self.START), 2)
            await second.close()
            # Immediate (unqueued) reconnect right after a session ends.
            third = await self.ws(TOKEN)
            await third.send(self.START)
            await self.ready(third)
            await third.close()
            _, metrics = await self.http("/metrics", ADMIN)
            self.assertIn('livecode_gateway_refusals_total{reason="upstream_busy"}', metrics)
            self.assertIn('livecode_gateway_upstream_retries_total{reason="busy"}', metrics)

    async def test_busy_after_retry_window(self):
        async with LockingModel(release_delay=0) as model:
            await self.start(f"{model.url}=2", DUPLEX_UPSTREAM_RETRY_SECONDS=0.6)
            squatter = await connect(model.url)  # holds the model outside the gateway
            await squatter.send(self.START)
            await asyncio.wait_for(squatter.recv(), 5)
            async with self.ws(TOKEN) as ws:
                await ws.send(self.START)
                frame = json.loads(await asyncio.wait_for(ws.recv(), 5))
                self.assertEqual((frame["type"], frame["code"]), ("error", "busy"))
                self.assertNotIn("another session", json.dumps(frame))
            await squatter.close()



class FakeSession:
    def __init__(self, sid, user="alice", mode="qa"):
        self.id, self.user, self.mode, self.codec = sid, user, mode, "pcm"


class MonitorUnitTests(unittest.TestCase):
    def test_turns_interruptions_typing_and_tools(self):
        monitor = Monitor(enabled=True, keep_seconds=60, max_sessions=5, max_entries=50, max_bytes=100000)
        t = monitor.open(FakeSession(1), "web")
        for delta in ("你好", "，", "助手"):
            t.model_frame("user.text", {"delta": delta, "final": False})
        self.assertEqual(t.speaking(), "user")
        t.model_frame("user.text", {"delta": "", "final": True})
        t.model_frame("reply.started", {})
        self.assertEqual(t.speaking(), "assistant")
        for delta in ("今天", "天气不错"):
            t.model_frame("reply.text", {"delta": delta})
        t.model_frame("reply.done", {"reason": "eos", "text": "今天天气不错。"})
        t.model_frame("reply.started", {})
        t.model_frame("reply.text", {"delta": "我还想"})
        t.model_frame("yield", {"prob": 0.9})
        t.model_frame("reply.done", {"reason": "yield", "text": "我还想"})  # already closed by the yield
        t.model_frame("reply.text", {"delta": "没有 started 的回复"})
        t.model_frame("reply.done", {"reason": "eos"})
        t.typed({"type": "input.text", "role": "user", "text": " 打字内容 "})
        t.typed({"type": "input.text", "role": "tool", "text": "result done"})  # not the user's
        t.tool_call({"name": "delegate", "arguments": {"task": "读 README 第一行"}, "text": "<tool_call>…"})
        t.tool_call({"name": "memory", "arguments": {"op": "add", "text": "喜欢 TypeScript"}})
        t.task({"task_id": "t_1", "status": "running", "title": "读 README"})
        t.task({"task_id": "t_1", "status": "running", "title": "读 README"})  # same status: once
        t.task({"task_id": "t_1", "status": "done", "title": "读 README"})
        rows = [(e["role"], e["kind"], e["text"], e.get("interrupted"), e.get("name"), e.get("status")) for e in t.since(0)]
        self.assertEqual(rows, [
            ("user", "speech", "你好，助手", None, None, None),
            ("assistant", "reply", "今天天气不错。", False, None, None),
            ("assistant", "reply", "我还想", True, None, None),
            ("assistant", "reply", "没有 started 的回复", False, None, None),
            ("user", "typed", "打字内容", None, None, None),
            ("tool", "tool_call", "读 README 第一行", None, "delegate", None),
            ("tool", "tool_call", "add 喜欢 TypeScript", None, "memory", None),
            ("task", "task", "读 README", None, None, "running"),
            ("task", "task", "读 README", None, None, "done")])
        self.assertEqual([e["seq"] for e in t.since(7)], [8, 9])
        self.assertIsNone(t.speaking())

    def test_limits_drop_oldest_and_expire(self):
        monitor = Monitor(enabled=True, keep_seconds=60, max_sessions=2, max_entries=3, max_bytes=100000)
        t = monitor.open(FakeSession(1), "app")
        for i in range(5):
            t.typed({"text": f"line {i}"})
        self.assertEqual(([e["text"] for e in t.since(0)], t.dropped, t.seq), (["line 2", "line 3", "line 4"], 2, 5))
        small = Monitor(enabled=True, keep_seconds=60, max_sessions=2, max_entries=500, max_bytes=1000)
        u = small.open(FakeSession(9), "web")
        for i in range(10):
            u.typed({"text": "字" * 100})  # ~364 bytes each with overhead
        self.assertLessEqual(u.bytes, 1000)
        self.assertEqual(len(u.entries), 2)
        # ended sessions: at most max_sessions, and only for keep_seconds
        monitor.close(t, "client_closed")
        for sid in (2, 3):
            monitor.close(monitor.open(FakeSession(sid), "web"), "idle_timeout")
        self.assertEqual([x.sid for x in monitor.ended()], [3, 2])
        self.assertIsNone(monitor.get(1))
        summary = monitor.get(3).summary()
        self.assertEqual((summary["live"], summary["end_reason"], summary["client"], summary["speaking"]),
                         (False, "idle_timeout", "web", None))
        monitor.prune(now=time.time() + 61)
        self.assertEqual(monitor.ended(), [])
        self.assertIsNone(Monitor(enabled=False).open(FakeSession(1), "web"))

    def test_client_kind(self):
        self.assertEqual(client_kind("Mozilla/5.0 (Linux; Android 14; wv) Chrome/130 Mobile LiveCodeAndroid/1.0.1"), "app")
        self.assertEqual(client_kind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1"), "web")
        self.assertEqual(client_kind("undici"), "pi")
        self.assertEqual(client_kind(None), "pi")


class ScriptedModel(FakeWorker):
    """Model stand-in for the monitor: TALK -> the user's words + a reply; CUT -> a reply the user interrupts;
    LONG -> a reply.done larger than 4 KB. Binary frames are echoed byte for byte."""

    async def __aenter__(self):
        async def handle(ws):
            with contextlib.suppress(Exception):
                async for message in ws:
                    if isinstance(message, bytes):
                        await ws.send(message)
                        continue
                    frame = json.loads(message)
                    script = []
                    if frame.get("type") == "session.start":
                        script = [{"type": "session.ready", "frame_ms": 80}]
                    elif frame.get("type") == "input.text" and frame.get("text") == "TALK":
                        script = [{"type": "user.text", "delta": "今天天气", "final": False},
                                  {"type": "user.text", "delta": "怎么样", "final": False},
                                  {"type": "user.text", "delta": "", "final": True},
                                  {"type": "reply.started", "frame": 3}, {"type": "reply.text", "frame": 3, "delta": "晴，"},
                                  {"type": "reply.text", "frame": 4, "delta": "二十度。"},
                                  {"type": "reply.done", "frame": 5, "reason": "eos", "text": "晴，二十度。"}]
                    elif frame.get("type") == "input.text" and frame.get("text") == "CUT":
                        script = [{"type": "reply.started", "frame": 6}, {"type": "reply.text", "frame": 6, "delta": "我再详细"},
                                  {"type": "yield", "frame": 7, "prob": 0.9},
                                  {"type": "reply.done", "frame": 7, "reason": "yield", "text": "我再详细"}]
                    elif frame.get("type") == "input.text" and frame.get("text") == "LONG":
                        script = [{"type": "reply.started", "frame": 8},
                                  {"type": "reply.done", "frame": 9, "reason": "eos", "text": "长" * 1500}]
                    for out in script:
                        await ws.send(json.dumps(out))

        async def health(connection, request):
            if request.path == "/healthz":
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        self.server = await serve(handle, "127.0.0.1", self.port, process_request=health).__aenter__()
        return self


class MonitorGatewayTests(GatewayHarness):
    ANDROID = "Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 LiveCodeAndroid/1.0.1"

    async def asyncSetUp(self):
        await super().asyncSetUp()
        for uid, name in (("boss", "老板"), ("alice", "Alice")):
            manage(self.dir, "user", "add", uid, "--name", name, "--max-sessions", "3")
        manage(self.dir, "user", "set-role", "boss", "admin")
        store = new_store(self.dir)
        self.access = {uid: store.sign_access(uid) for uid in ("boss", "alice")}
        store.db.close()
        self.secrets += list(self.access.values())

    async def phone(self, uid="alice", agent=ANDROID):
        status, _, body = await self.request("POST", "/auth/ws-ticket", self.access[uid], {})
        self.assertEqual(status, 200, body)
        ws = await connect(f"ws://127.0.0.1:{self.port}/?ticket={body['ticket']}", user_agent_header=agent)
        await ws.send(json.dumps({"type": "session.start", "mode": "qa", "voice": "serena"}))
        self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 5))["type"], "session.ready")
        return ws

    async def until_frame(self, ws, kind, **match):
        while True:
            message = await asyncio.wait_for(ws.recv(), 5)
            if isinstance(message, str):
                frame = json.loads(message)
                if frame.get("type") == kind and all(frame.get(k) == v for k, v in match.items()):
                    return frame

    async def views(self):
        _, _, page = await self.request("GET", "/admin/audit?action=admin.transcript", self.access["boss"])
        return [e for e in page["entries"] if e["action"] == "admin.transcript.view"]

    async def test_live_and_recent_transcripts_for_admins_only(self):
        async with ScriptedModel() as model:
            await self.start(f"{model.url}=4")
            ws = await self.phone()
            audio = bytes(range(256)) * 10
            await ws.send(audio)
            self.assertEqual(await asyncio.wait_for(ws.recv(), 5), audio)  # audio relayed untouched
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "TALK"}))
            await self.until_frame(ws, "reply.done", frame=5)
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "CUT"}))
            await self.until_frame(ws, "reply.done", frame=7)
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "LONG"}))
            long_done = await self.until_frame(ws, "reply.done", frame=9)
            self.assertEqual(long_done["text"], "长" * 1500)  # a > 4 KB frame still passes through whole

            # Live list: who, where from, which client and mode; no conversation text in the list.
            status, _, listed = await self.request("GET", "/admin/sessions", self.access["boss"])
            self.assertEqual(status, 200)
            live = listed["sessions"][0]
            self.assertEqual((live["name"], live["source"], live["client"], live["mode"], live["live"]),
                             ("Alice", "admin", "app", "qa", True))
            self.assertNotIn("天气", json.dumps(listed, ensure_ascii=False))
            self.assertEqual(listed["monitor"]["max_sessions"], 200)
            sid = live["sid"]

            # Non-admins cannot read it.
            status, _, body = await self.request("GET", f"/admin/sessions/{sid}/transcript", self.access["alice"])
            self.assertEqual((status, body["error"]), (403, "not_admin"))
            self.assertEqual(await self.views(), [])

            status, _, page = await self.request("GET", f"/admin/sessions/{sid}/transcript?after=0", self.access["boss"])
            self.assertEqual(status, 200)
            rows = [(e["role"], e["kind"], e["text"], e.get("interrupted")) for e in page["entries"]]
            self.assertEqual(rows, [("user", "typed", "TALK", None), ("user", "speech", "今天天气怎么样", None),
                                    ("assistant", "reply", "晴，二十度。", False), ("user", "typed", "CUT", None),
                                    ("assistant", "reply", "我再详细", True), ("user", "typed", "LONG", None),
                                    ("assistant", "reply", "长" * 1500, False)])
            self.assertEqual((page["session"]["name"], page["last_seq"], page["keep_seconds"]), ("Alice", 7, 86400))
            views = await self.views()
            self.assertEqual(len(views), 1)
            self.assertEqual((views[0]["actor"], views[0]["user_id"], views[0]["detail"]["sid"]), ("boss", "alice", sid))

            # Incremental polling: only newer entries, and no extra audit row.
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "再来一句"}))
            await asyncio.sleep(0.2)
            _, _, more = await self.request("GET", f"/admin/sessions/{sid}/transcript?after=7", self.access["boss"])
            self.assertEqual([(e["seq"], e["text"]) for e in more["entries"]], [(8, "再来一句")])
            self.assertEqual(len(await self.views()), 1)

            # Ended: listed under recent with its reason; the text stays readable (memory only).
            await ws.close()
            await asyncio.sleep(0.3)
            _, _, listed = await self.request("GET", "/admin/sessions", self.access["boss"])
            self.assertEqual(listed["sessions"], [])
            ended = listed["recent"][0]
            self.assertEqual((ended["sid"], ended["live"], ended["end_reason"], ended["name"]),
                             (sid, False, "client_closed", "Alice"))
            _, _, page = await self.request("GET", f"/admin/sessions/{sid}/transcript", self.access["boss"])
            self.assertEqual(len(page["entries"]), 8)
            self.assertEqual(len(await self.views()), 2)
            status, _, body = await self.request("GET", "/admin/sessions/999/transcript", self.access["boss"])
            self.assertEqual((status, body["error"]), (404, "not_found"))
        # Nothing of the conversation reaches the log.
        for text in ("天气", "二十度", "再来一句", "TALK"):
            self.assertNotIn(text, self.log.read_text())

    async def test_browser_client_and_monitor_off(self):
        async with ScriptedModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_MONITOR=0)
            ws = await self.phone(agent="Mozilla/5.0 (Macintosh) Safari/605.1")
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "TALK"}))
            await self.until_frame(ws, "reply.done", frame=5)
            _, _, listed = await self.request("GET", "/admin/sessions", self.access["boss"])
            live = listed["sessions"][0]
            self.assertEqual((live["client"], live["mode"], listed["monitor"]["enabled"], listed["recent"]),
                             ("web", "qa", False, []))
            status, _, body = await self.request("GET", f"/admin/sessions/{live['sid']}/transcript", self.access["boss"])
            self.assertEqual((status, body["error"]), (404, "monitor_disabled"))
            await ws.close()


class MonitorDelegationTests(DelegationHarness):
    async def test_tool_calls_and_task_cards(self):
        manage(self.dir, "user", "set-role", "bob", "admin")
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            pc = await self.agent()
            phone = await self.phone()
            sid = (await self.recv(pc))["session_id"]
            await pc.send(json.dumps({"type": "session.memories", "session_id": sid, "memories": []}))
            await self.recv_type(phone, "session.ready")
            await phone.send(json.dumps({"type": "input.text", "role": "user", "text": f"DELEGATE {self.SECRET_TASK}"}))
            await self.recv_type(phone, "tool_call")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "running",
                                      "title": "Read README"}))
            await self.recv_type(phone, "task.update")
            await pc.send(json.dumps({"type": "task.update", "session_id": sid, "task_id": "t_1", "status": "done",
                                      "title": "Read README", "detail": "第一行是 # LiveCode"}))
            await self.recv_type(phone, "task.update")
            await pc.send(json.dumps({"type": "input.text", "session_id": sid, "role": "tool",
                                      "text": "result done\n来源 https://www.nmc.cn/ 2026-11-04 API_KEY=abcdef123456"}))
            await self.recv_type(phone, "debug.input")
            _, _, listed = await self.request("GET", "/admin/sessions", self.access["bob"])
            self.assertEqual((listed["sessions"][0]["mode"], listed["sessions"][0]["client"]), ("delegation", "pi"))
            gateway_sid = listed["sessions"][0]["sid"]
            _, _, page = await self.request("GET", f"/admin/sessions/{gateway_sid}/transcript", self.access["bob"])
            rows = [(e["role"], e["kind"], e["text"], e.get("name"), e.get("status")) for e in page["entries"]]
            self.assertEqual(rows, [("user", "typed", f"DELEGATE {self.SECRET_TASK}", None, None),
                                    ("tool", "tool_call", self.SECRET_TASK, "delegate", None),
                                    ("task", "task", "Read README", None, "running"),
                                    ("task", "task", "Read README", None, "done"),
                                    ("tool", "agent_result", "result done\n来源 https://www.nmc.cn/ 2026-11-04 API_KEY=***", None, None)])
            done = next(e for e in page["entries"] if e.get("status") == "done")
            self.assertEqual(done["detail"], "第一行是 # LiveCode")
            await phone.close()
            await pc.close()


class RecordingTests(DelegationHarness):
    """call_log.py: the gateway names each call's recording folder and writes gateway.json into it."""
    voice = MemoryTests.voice

    async def test_record_id_and_gateway_json(self):
        rec = self.dir / "recordings"
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_RECORD_DIR=rec)
            ws, ready = await self.voice("alice", mode="qa")
            record_id = ready["start"]["record_id"]
            self.assertRegex(record_id, r"^\d{8}-\d{6}_qa-[0-9a-f]{8}$")
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "你好"}))
            await self.recv_type(ws, "debug.input")
            await ws.close()
            # A client cannot choose the folder: its record_id is replaced, every call gets its own.
            ws2 = await connect(f"ws://127.0.0.1:{self.port}/?ticket={await self.ticket('bob', None)}")
            await ws2.send(json.dumps({"type": "session.start", "mode": "delegation", "record_id": "../../etc"}))
            other = (await self.recv_type(ws2, "session.ready"))["start"]["record_id"]
            self.assertRegex(other, r"^\d{8}-\d{6}_delegation-[0-9a-f]{8}$")
            await ws2.close()
            for _ in range(50):
                if (rec / record_id / "gateway.json").is_file() and (rec / other / "gateway.json").is_file():
                    break
                await asyncio.sleep(0.1)
            doc = json.loads((rec / record_id / "gateway.json").read_text())
            self.assertEqual((doc["record_id"], doc["user_id"], doc["mode"], doc["client"]),
                             (record_id, "alice", "qa", "pi"))
            self.assertLessEqual(doc["started_at"], doc["ended_at"])
            self.assertIn(("user", "typed", "你好"), [(e["role"], e["kind"], e["text"]) for e in doc["transcript"]])
            self.assertEqual(json.loads((rec / other / "gateway.json").read_text())["user_id"], "bob")
            self.assertEqual(sorted(p.name for p in rec.iterdir()), sorted([record_id, other]))

    async def test_off_by_default_start_untouched(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            ws, ready = await self.voice("alice", mode="qa")
            self.assertEqual(ready["start"], {"type": "session.start", "mode": "qa"})
            await ws.close()

    async def test_lead_in_silence_reaches_the_model_before_the_callers_audio(self):
        async with FakeModel() as model:
            await self.start(f"{model.url}=4", DUPLEX_LEAD_IN_SECONDS="3")
            ws, _ = await self.voice("alice", mode="qa")
            await ws.send(b"\x01\x02" * 320)
            for _ in range(100):
                if len(model.audio) >= 2:
                    break
                await asyncio.sleep(0.02)
            self.assertEqual(model.audio[:2], [3 * 32000, 640])  # one burst first, then the caller as sent
            await ws.close()
        async with FakeModel() as model:
            await self.start(f"{model.url}=4")
            ws, _ = await self.voice("alice", mode="qa")
            await ws.send(b"\x01\x02" * 320)
            for _ in range(100):
                if model.audio:
                    break
                await asyncio.sleep(0.02)
            self.assertEqual(model.audio, [640])  # off by default
            await ws.close()
