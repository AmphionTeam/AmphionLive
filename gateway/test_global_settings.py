"""管理 → 全局设置 (global_settings.py): store, validation, API, permissions, runtime effect, and the service-call path.

Run like test_auth_gateway: ``python -B -m unittest test_global_settings`` (DUPLEX_CONVERSATION_ROOT as there).
"""
import asyncio
import contextlib
import json
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

import global_settings as gs
from auth_store import AuthError, AuthStore
from test_auth_gateway import ORIGIN, FakeWorker, GatewayHarness, manage, new_store, unused_port

H = {"Origin": ORIGIN}


class StoreAndValidationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)
        self.store = new_store(self.dir)

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def test_migration_keeps_existing_admins_and_adds_the_tables(self):
        self.store.db.close()
        path = self.dir / "old.db"
        db = sqlite3.connect(path)   # a database from before 全局设置: no super_admin column, no settings tables
        db.executescript("""CREATE TABLE users (id TEXT PRIMARY KEY, source TEXT NOT NULL, display_name TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending','active','disabled')),
            role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
            max_sessions INTEGER NOT NULL DEFAULT 2, daily_seconds INTEGER NOT NULL DEFAULT 0,
            external_id TEXT, created REAL NOT NULL);
            INSERT INTO users VALUES ('boss','admin','Boss','active','admin',2,0,NULL,1);""")
        db.commit()
        db.close()
        path.chmod(0o600)
        self.store = AuthStore(path, self.dir / "auth-signing-key")
        boss = self.store.get_user("boss")
        self.assertEqual((boss["role"], boss["super_admin"]), ("admin", 0))
        self.assertEqual(self.store.active_admins(), ["boss"])
        self.assertFalse(self.store.is_super_admin(boss))
        self.assertEqual((self.store.settings_version(), self.store.settings_rows()), (0, {}))

    def test_super_admin_flag_is_for_admins_only(self):
        self.store.create_user("alice", "Alice", role="admin")
        self.store.create_user("bob", "Bob")
        with self.assertRaises(ValueError):
            self.store.set_super_admin("bob", True)
        self.assertTrue(self.store.is_super_admin(self.store.set_super_admin("alice", True)))
        self.assertEqual(self.store.super_admins(), ["alice"])
        self.store.update_user("alice", status="disabled")
        self.assertFalse(self.store.is_super_admin(self.store.get_user("alice")))
        self.store.update_user("alice", status="active", role="user")   # demotion drops the flag
        self.store.update_user("alice", role="admin")
        self.assertFalse(self.store.is_super_admin(self.store.get_user("alice")))
        actions = [e["action"] for e in self.store.audit_page(action="user.super_admin")[1]]
        self.assertEqual(actions, ["user.super_admin"])

    def test_effective_value_is_override_else_env_else_default(self):
        env = {"DUPLEX_IDLE_TIMEOUT": "45", "DUPLEX_RATE_TICKET": "70", "LIVECODE_SSO_AUTO_APPROVE": "no"}
        settings = gs.Settings(self.store, env=env)
        self.assertEqual((settings.get("idle_timeout"), settings.source("idle_timeout")), (45.0, "config"))
        self.assertEqual((settings.get("queue_max"), settings.source("queue_max")), (16, "default"))
        self.assertEqual((settings.get("rate_ticket"), settings.get("feishu_auto_approve")), (70, False))
        # every parameter's baseline is what the gateway read before this module (same env, same conversion)
        self.assertEqual(gs.Settings(self.store, env={}).get("hosted_idle_after_call"), 180)
        self.assertEqual(gs.Settings(self.store, env={"DUPLEX_HOSTED_IDLE_AFTER_CALL": "90.7"})
                         .get("hosted_idle_after_call"), 90)
        with self.assertRaises(ValueError):   # a malformed env value still stops startup, as before
            gs.Settings(self.store, env={"DUPLEX_QUEUE_MAX": "lots"})
        self.assertEqual(settings.update({"idle_timeout": 60, "queue_max": 4}, 0, "alice", "1.2.3.4"), 2)
        self.assertEqual((settings.get("idle_timeout"), settings.source("idle_timeout"), settings.version), (60.0, "page", 1))
        item = next(i for i in settings.items() if i["key"] == "idle_timeout")
        self.assertEqual({k: item[k] for k in ("value", "default", "source", "updated_by", "effect", "unit")},
                         {"value": 60.0, "default": 45.0, "source": "page", "updated_by": "alice", "effect": "runtime",
                          "unit": "秒"})
        # saving the default value is a reset: the parameter follows service.env again
        self.assertEqual(settings.update({"idle_timeout": 45}, 1, "alice"), 1)
        self.assertEqual(settings.source("idle_timeout"), "config")
        self.assertEqual(settings.update({"queue_max": None}, 2, "alice"), 1)
        self.assertEqual((self.store.settings_rows(), settings.version), ({}, 3))
        self.assertEqual(settings.update({"queue_max": None, "idle_timeout": 45}, 3, "alice"), 0)  # nothing to do
        entries = self.store.audit_page(action="settings.")[1]
        self.assertEqual([(e["action"], e["detail"]["key"], e["detail"]["old"], e["detail"]["new"], e["detail"]["version"])
                          for e in reversed(entries)],
                         [("settings.update", "idle_timeout", 45.0, 60.0, 1), ("settings.update", "queue_max", 16, 4, 1),
                          ("settings.reset", "idle_timeout", 60.0, 45.0, 2), ("settings.reset", "queue_max", 4, 16, 3)])
        self.assertEqual(entries[0]["actor"], "alice")

    def test_validation(self):
        settings = gs.Settings(self.store, env={})
        bad = [({"idle_timeout": 3}, "out_of_range"), ({"idle_timeout": "30"}, "expected_number"),
               ({"idle_timeout": True}, "expected_number"), ({"idle_timeout": float("nan")}, "expected_number"),
               ({"queue_max": 2.5}, "expected_integer"), ({"queue_max": 201}, "out_of_range"),
               ({"max_session_seconds": 0}, "out_of_range"), ({"max_session_seconds": 1261}, "out_of_range"),
               ({"rate_admin": 29}, "out_of_range"), ({"invite_redeem_enabled": 0}, "expected_boolean")]
        for changes, reason in bad:
            with self.assertRaises(gs.SettingError) as caught:
                settings.update(changes, 0, "alice")
            self.assertEqual((caught.exception.code, caught.exception.key, caught.exception.reason),
                             ("invalid_setting", next(iter(changes)), reason), changes)
        with self.assertRaises(gs.SettingError) as caught:
            settings.update({"nope": 1}, 0, "alice")
        self.assertEqual(caught.exception.code, "unknown_setting")
        for changes, version, code in [({}, 0, "no_changes"), ([], 0, "no_changes"), ({"queue_max": 3}, "0", "invalid_version"),
                                       ({"queue_max": 3}, 7, "version_conflict")]:
            with self.assertRaises(AuthError) as caught:
                settings.update(changes, version, "alice")
            self.assertEqual(caught.exception.code, code)
        # zero means "off" where the parameter says so
        self.assertEqual(settings.update({"idle_timeout": 0, "queue_timeout": 0.0, "queue_max": 0.0}, 0, "alice"), 2)
        self.assertEqual((settings.get("idle_timeout"), settings.get("queue_max")), (0.0, 0))
        # one batch is all or nothing
        with self.assertRaises(gs.SettingError):
            settings.update({"queue_max": 5, "rate_admin": 1}, 1, "alice")
        self.assertEqual(settings.get("queue_max"), 0)
        # at least one way to sign up stays open
        with self.assertRaises(gs.SettingError) as caught:
            settings.update({"invite_redeem_enabled": False}, 1, "alice")
        self.assertEqual(caught.exception.code, "login_method_required")
        self.assertEqual(settings.update({"invite_redeem_enabled": False}, 1, "alice", feishu_configured=True), 1)
        with self.assertRaises(gs.SettingError):
            settings.update({"feishu_login_enabled": False}, 2, "alice", feishu_configured=True)

    def test_conflict_between_two_writers(self):
        first, second = gs.Settings(self.store, env={}), gs.Settings(self.store, env={})
        first.update({"queue_max": 8}, 0, "alice")
        with self.assertRaises(AuthError) as caught:
            second.update({"queue_max": 9}, 0, "bob")
        self.assertEqual((caught.exception.code, caught.exception.status), ("version_conflict", 409))
        self.assertEqual((second.get("queue_max"), second.version), (8, 1))   # the conflict brought it up to date

    def test_bad_rows_and_a_missing_table_fall_back(self):
        logs = []
        settings = gs.Settings(self.store, env={"DUPLEX_QUEUE_MAX": "12"}, log=lambda *a, **k: logs.append(k))
        now = time.time()
        self.store.db.executemany("INSERT INTO settings VALUES (?,?,?,?)",
                                  [("queue_max", "500", now, "x"), ("gone_key", "1", now, "x"), ("rate_poll", "40", now, "x")])
        self.store.db.execute("INSERT INTO settings_version VALUES (1, 5)")
        self.assertTrue(settings.refresh())
        self.assertEqual((settings.get("queue_max"), settings.get("rate_poll"), settings.version), (12, 40, 5))
        self.assertEqual({(k.get("key"), k.get("reason")) for k in logs if k.get("result") == "ignored"},
                         {("queue_max", "out_of_range"), ("gone_key", "unknown")})
        self.store.db.execute("DROP TABLE settings")
        self.store.db.execute("DROP TABLE settings_version")
        self.assertFalse(settings.refresh())
        self.assertFalse(settings.available)
        self.assertEqual(settings.get("rate_poll"), 40)   # the last good values keep serving
        with self.assertRaises(AuthError) as caught:
            settings.update({"queue_max": 3}, 5, "alice")
        self.assertEqual((caught.exception.code, caught.exception.status), ("settings_unavailable", 503))
        fresh = gs.Settings(self.store, env={"DUPLEX_QUEUE_MAX": "12"})   # table missing at start: env and defaults
        self.assertEqual((fresh.available, fresh.get("queue_max"), fresh.get("rate_poll")), (False, 12, 30))

    def write_manifest(self, themes):
        path = self.dir / "manifest.json"
        path.write_text(json.dumps({"themes": themes}), encoding="utf-8")
        return path

    @staticmethod
    def theme(tid, name, **extra):
        return {"id": tid, "name": name, "files": [f"themes/{tid}/theme.css"], **extra}

    def test_theme_manifest_rules(self):
        themes, problems = gs.parse_theme_manifest({"themes": [
            self.theme("wave", "声波", thumbnail="themes/wave/thumb.png", dark=False),
            self.theme("stage", "沉浸", dark=True),
            self.theme("wave", "重复"),                                            # duplicate id
            self.theme("Bad", "大写"),                                             # bad id
            {"id": "noname", "files": ["themes/noname/theme.css"]},               # no name
            {"id": "nocss", "name": "缺样式", "files": ["themes/nocss/theme.js"]},  # no theme.css
            {"id": "escape", "name": "越界", "files": ["themes/escape/theme.css", "themes/wave/theme.css"]},
            self.theme("dots", "点点", thumbnail="themes/dots/../wave/x.png"),
            "not an object"]})
        self.assertEqual([(t["id"], t["dark"]) for t in themes], [("wave", False), ("stage", True)])
        self.assertEqual(themes[0]["thumbnail"], "themes/wave/thumb.png")
        self.assertEqual([p.split(": ")[1] for p in problems],
                         ["duplicate_id", "bad_id", "bad_name", "bad_files", "bad_files", "bad_thumbnail", "bad_id"])
        self.assertEqual(gs.parse_theme_manifest([]), ([], ["themes_missing"]))
        # the manifest shipped with the page passes as it is
        shipped = json.loads((Path(gs.__file__).parent / "web" / "themes" / "manifest.json").read_text(encoding="utf-8"))
        themes, problems = gs.parse_theme_manifest(shipped)
        self.assertEqual(([t["id"] for t in themes], problems), (["wave", "studio", "stage"], []))

    def test_ui_theme_is_a_choice_from_the_manifest(self):
        logs = []
        saved = gs.THEMES
        gs.THEMES = gs.ThemeCatalog(self.write_manifest([self.theme("wave", "声波"), self.theme("studio", "工作台")]))
        self.addCleanup(setattr, gs, "THEMES", saved)
        settings = gs.Settings(self.store, env={}, log=lambda *a, **k: logs.append(k))
        self.assertEqual((settings.get("ui_theme"), settings.ui_theme(), settings.source("ui_theme")), ("wave", "wave", "default"))
        item = next(i for i in settings.items() if i["key"] == "ui_theme")
        self.assertEqual((item["type"], item["category"], item["choices"]),
                         ("choice", "ui", [{"value": "wave", "label": "声波"}, {"value": "studio", "label": "工作台"}]))
        for value, reason in [("stage", "unknown_choice"), (3, "expected_string")]:
            with self.assertRaises(gs.SettingError) as caught:
                settings.update({"ui_theme": value}, 0, "alice")
            self.assertEqual((caught.exception.key, caught.exception.reason), ("ui_theme", reason))
        self.assertEqual(settings.update({"ui_theme": "studio"}, 0, "alice"), 1)
        self.assertEqual((settings.ui_theme(), settings.source("ui_theme"), settings.version), ("studio", "page", 1))
        detail = self.store.audit_page(action="settings.")[1][0]["detail"]
        self.assertEqual((detail["key"], detail["old"], detail["new"]), ("ui_theme", "wave", "studio"))
        # the theme leaves the manifest: everybody gets 声波 again, said once in the log, the saved row stays
        time.sleep(0.01)
        gs.THEMES.path.write_text(json.dumps({"themes": [self.theme("wave", "声波")]}), encoding="utf-8")
        self.assertEqual((settings.ui_theme(), settings.ui_theme()), ("wave", "wave"))
        self.assertEqual([k for k in logs if k.get("result") == "fallback"],
                         [{"result": "fallback", "key": "ui_theme", "value": "studio", "reason": "unknown_choice", "using": "wave"}])
        self.assertEqual(next(i for i in settings.items() if i["key"] == "ui_theme")["value"], "wave")
        # a new process: the stale row is ignored like any value that no longer validates
        fresh = gs.Settings(self.store, env={}, log=lambda *a, **k: logs.append(k))
        self.assertEqual(fresh.ui_theme(), "wave")
        self.assertIn(("ui_theme", "unknown_choice"), {(k.get("key"), k.get("reason")) for k in logs if k.get("result") == "ignored"})
        # an unreadable manifest leaves only the default, which is always selectable
        gs.THEMES.path.write_text("{", encoding="utf-8")
        self.assertEqual(gs.THEMES.choices(), [("wave", "声波")])
        gs.THEMES.path = self.dir / "missing.json"
        self.assertEqual(gs.THEMES.choices(), [("wave", "声波")])

    def test_default_max_sessions_reaches_new_accounts(self):
        settings = gs.Settings(self.store, env={"DUPLEX_DEFAULT_MAX_SESSIONS": "2"})
        settings.update({"default_max_sessions": 5}, 0, "alice")
        self.assertEqual(self.store.create_user("newbie", "New")["max_sessions"], 5)
        settings.update({"default_max_sessions": None}, 1, "alice")
        self.assertEqual(self.store.create_user("later", "Later")["max_sessions"], 2)

    def test_cli_super_admin_and_reset(self):
        self.store.create_user("alice", "Alice", role="admin")
        settings = gs.Settings(self.store, env={})
        settings.update({"queue_max": 8, "rate_poll": 50}, 0, "alice")
        manage(self.dir, "user", "super-admin", "alice", "on")
        self.assertTrue(self.store.is_super_admin(self.store.get_user("alice")))
        self.assertIn("super", manage(self.dir, "user", "list").stdout)
        self.assertIn("queue_max", manage(self.dir, "settings", "list").stdout)
        manage(self.dir, "settings", "reset", "queue_max")
        self.assertTrue(settings.refresh())
        self.assertEqual((settings.get("queue_max"), settings.get("rate_poll")), (16, 50))
        manage(self.dir, "settings", "reset", "--all")
        settings.refresh()
        self.assertEqual((settings.overrides, settings.version), ({}, 3))
        manage(self.dir, "user", "super-admin", "alice", "off")
        self.assertFalse(self.store.is_super_admin(self.store.get_user("alice")))


class ServiceWorker:
    """A model worker that records every frame it gets: answers session.start with session.ready and echoes audio."""

    def __init__(self):
        self.port, self.frames, self.server = unused_port(), [], None

    async def __aenter__(self):
        async def handle(ws):
            with contextlib.suppress(ConnectionClosed):
                async for message in ws:
                    if isinstance(message, str):
                        self.frames.append(json.loads(message))
                        if self.frames[-1].get("type") == "session.start":
                            await ws.send(json.dumps({"type": "session.ready", "model": "service-ckpt"}))
                        else:
                            await ws.send(message)
                    else:
                        self.frames.append(len(message))
                        await ws.send(message)

        async def health(connection, request):
            if request.path == "/healthz":
                import http
                return connection.respond(http.HTTPStatus.OK, "ready\n")

        self.server = await serve(handle, "127.0.0.1", self.port, process_request=health).__aenter__()
        return self

    async def __aexit__(self, *exc):
        self.server.close()
        await self.server.wait_closed()

    @property
    def url(self):
        return f"ws://127.0.0.1:{self.port}"


class SettingsApiTests(GatewayHarness):
    def accounts(self):
        """alice: super admin, bob: admin, carol: user; access tokens."""
        for uid, role in (("alice", "admin"), ("bob", "admin"), ("carol", "user")):
            manage(self.dir, "user", "add", uid, "--name", uid.title(), "--role", role)
        manage(self.dir, "user", "super-admin", "alice", "on")
        store = new_store(self.dir)
        tokens = [store.sign_access(u) for u in ("alice", "bob", "carol")]
        store.db.close()
        self.secrets += tokens
        return tokens

    async def put(self, token, version, changes, headers=H):
        return await self.request("PUT", "/admin/settings", token, {"version": version, "changes": changes}, headers)

    async def test_permissions_conflict_validation_and_history(self):
        alice, bob, carol = self.accounts()
        key = self.add_user("dave")
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=2", DUPLEX_IDLE_TIMEOUT=40)
            for token, expected in [(None, (401, "missing_token")), (carol, (403, "not_admin")),
                                    (key, (403, "access_token_required"))]:
                status, _, body = await self.request("GET", "/admin/settings", token)
                self.assertEqual((status, body["error"]), expected)
            status, _, view = await self.request("GET", "/admin/settings", bob)
            self.assertEqual((status, view["can_edit"], view["version"], view["available"]), (200, False, 0, True))
            items = {i["key"]: i for i in view["items"]}
            self.assertEqual({k: items["idle_timeout"][k] for k in ("value", "default", "source", "min", "max", "zero_label")},
                             {"value": 40.0, "default": 40.0, "source": "config", "min": 5, "max": 600, "zero_label": "不断开"})
            self.assertEqual(items["queue_max"]["source"], "default")
            self.assertEqual((items["workers"]["effect"], items["workers"]["editable"]), ("gateway_restart", False))
            self.assertEqual(items[f"model:127.0.0.1:{worker.port}"]["effect"], "model_restart")
            self.assertEqual({i["effect"] for i in view["items"]}, {"runtime", "gateway_restart", "model_restart"})
            self.assertNotIn(self.dir.name, json.dumps(view))   # no file paths or secrets
            # an admin may look, only a super admin may change
            status, _, body = await self.put(bob, 0, {"queue_max": 4})
            self.assertEqual((status, body["error"]), (403, "super_admin_required"))
            status, _, body = await self.put(alice, 0, {"queue_max": 4}, {"Origin": "https://evil.example"})
            self.assertEqual((status, body["error"]), (403, "origin_not_allowed"))
            status, _, body = await self.put(alice, 0, {"queue_max": 500})
            self.assertEqual((status, body["error"], body["key"], body["reason"]), (400, "invalid_setting", "queue_max", "out_of_range"))
            status, _, body = await self.put(alice, 0, {"workers": "x"})
            self.assertEqual((status, body["error"], body["key"]), (400, "unknown_setting", "workers"))
            status, _, body = await self.put(alice, 0, {"queue_max": 4, "idle_timeout": 90})
            self.assertEqual((status, body["changed"], body["version"], body["can_edit"]), (200, 2, 1, True))
            items = {i["key"]: i for i in body["items"]}
            self.assertEqual((items["queue_max"]["value"], items["queue_max"]["source"], items["queue_max"]["updated_by_name"]),
                             (4, "page", "Alice"))
            status, _, body = await self.put(alice, 0, {"queue_max": 5})   # someone saved in between
            self.assertEqual((status, body["error"]), (409, "version_conflict"))
            status, _, body = await self.put(alice, 1, {"idle_timeout": None})
            self.assertEqual((status, body["version"]), (200, 2))
            self.assertEqual(next(i for i in body["items"] if i["key"] == "idle_timeout")["source"], "config")
            status, _, history = await self.request("GET", "/admin/settings/history?limit=10", bob)
            self.assertEqual((status, history["total"]), (200, 3))
            self.assertEqual([(e["action"], e["detail"]["key"], e["actor_name"]) for e in history["entries"]],
                             [("settings.reset", "idle_timeout", "Alice"), ("settings.update", "idle_timeout", "Alice"),
                              ("settings.update", "queue_max", "Alice")])
            self.assertNotIn("ip", history["entries"][0])
            # only a super admin demotes a super admin; every call is audited
            status, _, body = await self.request("POST", "/admin/users/alice/role", bob, {"role": "user"}, H)
            self.assertEqual((status, body["error"]), (403, "super_admin_required"))
            status, _, audit = await self.request("GET", "/admin/audit?limit=50", alice)
            actions = [e["action"] for e in audit["entries"]]
            for action in ("admin.settings.view", "admin.settings.history", "admin.denied", "settings.update"):
                self.assertIn(action, actions)
            status, headers, _ = await self.request("OPTIONS", "/admin/settings", None, None,
                                                   {"Origin": ORIGIN, "Access-Control-Request-Method": "PUT"})
            self.assertIn("PUT", dict(headers)["Access-Control-Allow-Methods"])

    async def test_ui_theme_reaches_every_page(self):
        alice, bob, _ = self.accounts()
        manifest = self.dir / "themes.json"
        manifest.write_text(json.dumps({"themes": [{"id": i, "name": n, "files": [f"themes/{i}/theme.css"]}
                                                   for i, n in (("wave", "声波"), ("studio", "工作台"), ("stage", "沉浸"))]}),
                            encoding="utf-8")
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1", DUPLEX_UI_THEMES_MANIFEST=manifest)
            status, _, methods = await self.request("GET", "/auth/methods")   # no sign-in needed: the start page uses it
            self.assertEqual((status, methods["ui_theme"]), (200, "wave"))
            status, _, view = await self.request("GET", "/admin/settings", bob)
            item = next(i for i in view["items"] if i["key"] == "ui_theme")
            self.assertEqual([c["value"] for c in item["choices"]], ["wave", "studio", "stage"])
            self.assertNotIn(str(manifest), json.dumps(view))
            status, _, body = await self.put(bob, 0, {"ui_theme": "stage"})
            self.assertEqual((status, body["error"]), (403, "super_admin_required"))
            status, _, body = await self.put(alice, 0, {"ui_theme": "neon"})
            self.assertEqual((status, body["error"], body["key"], body["reason"]), (400, "invalid_setting", "ui_theme", "unknown_choice"))
            status, _, body = await self.put(alice, 0, {"ui_theme": "stage"})
            self.assertEqual((status, body["changed"], body["version"]), (200, 1, 1))
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual(methods["ui_theme"], "stage")
            status, _, body = await self.put(alice, 0, {"ui_theme": "studio"})   # someone saved in between
            self.assertEqual((status, body["error"]), (409, "version_conflict"))
            status, _, history = await self.request("GET", "/admin/settings/history", bob)
            self.assertEqual([(e["detail"]["key"], e["detail"]["old"], e["detail"]["new"]) for e in history["entries"]],
                             [("ui_theme", "wave", "stage")])
            # the theme is taken out of the manifest: pages get 声波 again without a restart
            manifest.write_text(json.dumps({"themes": [{"id": "wave", "name": "声波", "files": ["themes/wave/theme.css"]}]}),
                                encoding="utf-8")
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual(methods["ui_theme"], "wave")
            status, _, body = await self.put(alice, 1, {"ui_theme": None})   # back to the default
            self.assertEqual((status, body["version"]), (200, 2))

    async def test_runtime_changes_apply_without_restart(self):
        alice, _, _ = self.accounts()
        key = self.add_user("dave")
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1", DUPLEX_MAX_SESSION_SECONDS=1.5, DUPLEX_QUEUE_TIMEOUT=0)
            # rate limit: 60 tickets a minute by default; 10 right after the save
            for _ in range(10):
                self.assertEqual((await self.request("POST", "/auth/ws-ticket", key, {}))[0], 200)
            self.assertEqual((await self.put(alice, 0, {"rate_ticket": 10}))[0], 200)
            status, _, body = await self.request("POST", "/auth/ws-ticket", key, {})
            self.assertEqual((status, body["error"]), (429, "rate_limited"))
            self.assertEqual((await self.put(alice, 1, {"rate_ticket": None}))[0], 200)
            self.assertEqual((await self.request("POST", "/auth/ws-ticket", key, {}))[0], 200)
            # a call in progress keeps the limits it started with; the next call gets the new ones
            async with self.ws(key) as first:
                await self.echo_ok(first)
                status, _, body = await self.put(alice, 2, {"max_session_seconds": 600, "queue_timeout": 5})
                self.assertEqual(status, 200)
                # queueing is on now: a second caller waits instead of hearing "busy"
                async with self.ws(key) as second:
                    frame = json.loads(await asyncio.wait_for(second.recv(), 5))
                    self.assertEqual(frame, {"type": "queue", "position": 1})
                    self.assertEqual(await self.expect_error(first, "max_duration"), 1000)   # still 1.5 s
                    await asyncio.sleep(2)
                    await self.echo_ok(second)   # admitted when the first ended, and not cut at 1.5 s

    async def test_cli_reset_reaches_the_running_gateway(self):
        alice, _, _ = self.accounts()
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1")
            self.assertEqual((await self.put(alice, 0, {"rate_redeem": 1}))[0], 200)
            for expected in (400, 429):   # one redeem a minute
                self.assertEqual((await self.request("POST", "/auth/invite/redeem", None, {"code": "x", "display_name": "x"}))[0],
                                 expected)
            manage(self.dir, "settings", "reset", "rate_redeem")
            await asyncio.sleep(0.5)   # DUPLEX_STORE_CHECK_SECONDS=0.1 in the harness
            self.assertEqual((await self.request("POST", "/auth/invite/redeem", None, {"code": "x", "display_name": "x"}))[0], 400)
            status, _, view = await self.request("GET", "/admin/settings", alice)
            self.assertEqual((view["version"], next(i for i in view["items"] if i["key"] == "rate_redeem")["source"]),
                             (2, "default"))

    async def test_login_switches(self):
        alice, _, _ = self.accounts()
        async with FakeWorker() as worker:
            await self.start(f"{worker.url}=1")
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual((methods["feishu"], methods["invite"]), (False, True))
            # no 飞书 on this server: closing the invite entry would leave nobody a way in
            status, _, body = await self.put(alice, 0, {"invite_redeem_enabled": False})
            self.assertEqual((status, body["error"], body["key"]), (400, "login_method_required", "invite_redeem_enabled"))
            sso = {"LIVECODE_SSO_ENABLED": "true", "LIVECODE_SSO_TENANT_KEY": "tenant-test",
                   "LIVECODE_SSO_CALLBACK_URL": "https://livecode.amphiondev.com/auth/feishu/callback"}
            await self.start(f"{worker.url}=1", **sso)
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual((methods["feishu"], methods["invite"]), (True, True))
            self.assertEqual((await self.put(alice, 0, {"invite_redeem_enabled": False}))[0], 200)
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual((methods["feishu"], methods["invite"]), (True, False))
            status, _, body = await self.request("POST", "/auth/invite/redeem", None, {"code": "x", "display_name": "x"})
            self.assertEqual((status, body["error"]), (403, "invite_disabled"))
            status, _, body = await self.put(alice, 1, {"feishu_login_enabled": False})
            self.assertEqual((status, body["error"]), (400, "login_method_required"))
            self.assertEqual((await self.put(alice, 1, {"feishu_login_enabled": False, "invite_redeem_enabled": True}))[0], 200)
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual((methods["feishu"], methods["invite"]), (False, True))
            status, headers, _ = await self.request("GET", "/auth/feishu/start")
            self.assertEqual((status, dict(headers)["Location"]), (302, "/app/?loginError=unavailable"))
            self.assertEqual((await self.put(alice, 2, {"feishu_login_enabled": None, "invite_redeem_enabled": False}))[0], 200)
            # 飞书 goes away from the server config later: the invite entry opens again by itself
            await self.start(f"{worker.url}=1")
            status, _, methods = await self.request("GET", "/auth/methods")
            self.assertEqual((methods["feishu"], methods["invite"]), (False, True))
            self.assertEqual((await self.request("POST", "/auth/invite/redeem", None, {"code": "x", "display_name": "x"}))[0], 400)


class ServiceCallRegressionTests(GatewayHarness):
    """高交会 demo path: SK -> POST /auth/ws-ticket -> /v1/realtime?model=flexislm&call=service&ticket=… on the
    service worker. It must behave the same with no saved settings, after saves that were reset, and with the settings
    tables gone."""

    async def demo_call(self, key, service, workspace):
        service.frames.clear()
        status, _, ticket = await self.request("POST", "/auth/ws-ticket", key, {})
        self.assertEqual(status, 200)
        shape = sorted(ticket), ticket["expires_in"]
        url = f"ws://127.0.0.1:{self.port}/v1/realtime?model=flexislm&call=service&ticket={ticket['ticket']}"
        received = []
        async with connect(url) as ws:
            await ws.send(json.dumps({"type": "session.start", "mode": "qa", "voice": "default"}))
            received.append(json.loads(await asyncio.wait_for(ws.recv(), 5)))
            await ws.send(b"\x01\x02" * 320)
            received.append(len(await asyncio.wait_for(ws.recv(), 5)))
            await ws.send(json.dumps({"type": "input.text", "role": "user", "text": "你好"}))
            received.append(json.loads(await asyncio.wait_for(ws.recv(), 5)))
        await asyncio.sleep(0.2)
        self.assertEqual(workspace.frames, [], "a service call never reaches the workspace worker")
        frames = [{k: v for k, v in f.items() if k != "record_id"} if isinstance(f, dict) else f for f in service.frames]
        return shape, received, frames

    async def test_service_call_path_is_unchanged(self):
        manage(self.dir, "user", "add", "demo", "--name", "GJH-DeepfakeDemo", "--max-sessions", "2")
        manage(self.dir, "user", "add", "root", "--role", "admin")
        manage(self.dir, "user", "super-admin", "root", "on")
        key = self.add_user("gjh")
        store = new_store(self.dir)
        root = store.sign_access("root")
        store.db.close()
        self.secrets.append(root)
        async with ServiceWorker() as service, ServiceWorker() as workspace:
            workers = self.dir / "workers.json"
            workers.write_text(json.dumps([{"name": "8767", "url": workspace.url, "capacity": 8},
                                           {"name": "8773", "url": service.url, "capacity": 1, "kind": "service"}]))
            await self.start(workspace.url, DUPLEX_WORKERS_FILE=str(workers), DUPLEX_QUEUE_TIMEOUT=60)
            baseline = await self.demo_call(key, service, workspace)
            self.assertEqual(baseline[1][0], {"type": "session.ready", "model": "service-ckpt"})
            self.assertEqual(baseline[2][0]["type"], "session.start")
            status, _, view = await self.request("GET", "/admin/settings", root)
            self.assertEqual((status, view["version"]), (200, 0))
            self.assertTrue(all(i["source"] != "page" for i in view["items"] if i["editable"]))
            # every runtime parameter saved to a non-default value, then every one reset: the same call again
            changes = {"queue_max": 15, "rate_ticket": 59, "lag_deprioritize_ms": 301, "upstream_retry_seconds": 6,
                       "idle_timeout": 31, "max_session_seconds": 1199, "rate_redeem": 9}
            self.assertEqual((await self.request("PUT", "/admin/settings", root, {"version": 0, "changes": changes}, H))[0], 200)
            self.assertEqual(await self.demo_call(key, service, workspace), baseline)   # unrelated overrides
            reset = {k: None for k in changes}
            status, _, body = await self.request("PUT", "/admin/settings", root, {"version": 1, "changes": reset}, H)
            self.assertEqual((status, body["version"]), (200, 2))
            self.assertEqual(await self.demo_call(key, service, workspace), baseline)
            # the settings tables disappear under the running gateway
            db = sqlite3.connect(self.dir / "auth.db")
            db.execute("DROP TABLE settings")
            db.execute("DROP TABLE settings_version")
            db.commit()
            db.close()
            await asyncio.sleep(0.3)
            self.assertEqual(await self.demo_call(key, service, workspace), baseline)
            status, _, view = await self.request("GET", "/admin/settings", root)
            self.assertEqual((status, view["available"], view["can_edit"]), (200, False, False))
            status, _, body = await self.request("PUT", "/admin/settings", root, {"version": 2, "changes": {"queue_max": 3}}, H)
            self.assertEqual((status, body["error"]), (503, "settings_unavailable"))
            # and a gateway started on that database (it recreates empty tables)
            await self.start(workspace.url, DUPLEX_WORKERS_FILE=str(workers), DUPLEX_QUEUE_TIMEOUT=60)
            self.assertEqual(await self.demo_call(key, service, workspace), baseline)


if __name__ == "__main__":
    unittest.main()
