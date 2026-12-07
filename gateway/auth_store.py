"""SQLite account store for the LiveCode duplex gateway (AUTH-DESIGN.md, phase A + device codes).

Standard library only. Every credential is stored as a SHA-256 digest and compared in constant time;
plaintext appears exactly once, in the return value of the call that creates it.

Credentials
  lck_...        personal API key (Bearer header only; never accepted in a URL)
  lcv1.<p>.<s>   access token, HMAC-SHA256 signed, 15 min, no DB row
  lcr_...        refresh token, 30 days, rotated on every use; reuse of a rotated token revokes the family
  lct_...        WebSocket ticket, 60 s, single use (kept in gateway memory, not here)
  legacy         the old shared token file, mapped to user ``legacy``; one switch disables it
"""
import base64
import contextlib
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time

USER_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
LEGACY_ID = "legacy"
ACCESS_TTL = 15 * 60
REFRESH_TTL = 30 * 86400
KEY_MAX_DAYS = 365
DEVICE_TTL = 600
HISTORY_RETENTION_DAYS = 90
HISTORY_RETENTION_SECONDS = HISTORY_RETENTION_DAYS * 86400
HISTORY_MAX_ENTRIES = 600
HISTORY_TITLE_CHARS = 60
MEMORY_MAX_CHARS = 500
MEMORY_MAX_PER_USER = 200
# Prompt budget for saved memories (delegation system prompt is ~505 chars + tool schemas; the session KV cache
# is 16384 slots, ~21 min). 1200 chars is at most ~1200 tokens, ~7% of the cache.
VOICEPRINT_MAX_PER_USER = 5
VOICEPRINT_MAX_NAME = 20
MEMORY_PROMPT_CHARS = 1200
MEMORY_PROMPT_ITEMS = 30
PROMPT_TEST_MAX_CHARS = 4000
# The account's prompt rule: append to the default prompt (both modes), or replace the whole voice-model prompt of one
# mode. replace_delegation reaches calls only while every model worker reports it (prompt_defaults.py).
PROMPT_MODES = ("append", "replace_qa", "replace_delegation")
PROMPT_REPLACE_FIELDS = {"replace_qa": "qa_system", "replace_delegation": "delegation_system"}  # the model's hash tags
# 设置 → 通话提示词: one prompt per call mode, so both modes can be tuned at once. "replace" swaps that mode's whole
# voice-model prompt (delegation only while every model worker reports replace_delegation); "append" adds to it.
CALL_PROMPT_MODES = ("qa", "delegation")
CALL_PROMPT_KINDS = ("replace", "append")
# 「服务端 Agent 提示词」: the account's whole prompt for the hosted DSH agent, replacing the deployment persona
# (hosted/policy.mjs AGENT_PROMPT_MAX). Kept in the agent_styles table (it held the earlier 1000-char 工作方式).
AGENT_PROMPT_MAX_CHARS = 16000
DEVICE_INTERVAL = 5
USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"  # no vowels or look-alikes (RFC 8628 §6.1)
INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
INVITE_DEFAULT_HOURS = 72
INVITE_MAX_HOURS = 365 * 24

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','active','disabled')),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  max_sessions INTEGER NOT NULL DEFAULT 2, daily_seconds INTEGER NOT NULL DEFAULT 0,
  external_id TEXT, created REAL NOT NULL, revoked_before REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
  family TEXT NOT NULL, client TEXT NOT NULL DEFAULT 'web', label TEXT,
  created REAL NOT NULL, expires REAL NOT NULL, rotated REAL, revoked REAL, last_used REAL);
CREATE INDEX IF NOT EXISTS refresh_family ON refresh_tokens(family);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL, revoked REAL, last_used REAL);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created REAL NOT NULL,
  expires REAL NOT NULL, max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0,
  max_sessions INTEGER NOT NULL, daily_seconds INTEGER NOT NULL, revoked REAL, deleted REAL, created_by TEXT);
CREATE TABLE IF NOT EXISTS device_codes (
  device_hash TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, client_name TEXT NOT NULL,
  created REAL NOT NULL, expires REAL NOT NULL, interval INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','consumed')),
  user_id TEXT, last_poll REAL);
CREATE TABLE IF NOT EXISTS usage (
  user_id TEXT NOT NULL, day TEXT NOT NULL, seconds REAL NOT NULL DEFAULT 0, sessions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day));
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), text TEXT NOT NULL,
  norm TEXT NOT NULL, created REAL NOT NULL, source TEXT NOT NULL CHECK (source IN ('model','user')),
  last_used REAL, UNIQUE (user_id, text));
CREATE INDEX IF NOT EXISTS memories_user ON memories(user_id, created);
CREATE TABLE IF NOT EXISTS prompt_tests (
  user_id TEXT PRIMARY KEY REFERENCES users(id), instructions TEXT NOT NULL,
  prompt_mode TEXT NOT NULL DEFAULT 'append', apply_to_calls INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS call_prompts (
  user_id TEXT NOT NULL REFERENCES users(id), call_mode TEXT NOT NULL CHECK (call_mode IN ('qa','delegation')),
  kind TEXT NOT NULL CHECK (kind IN ('replace','append')), instructions TEXT NOT NULL, updated REAL NOT NULL,
  PRIMARY KEY (user_id, call_mode));
CREATE TABLE IF NOT EXISTS agent_styles (
  user_id TEXT PRIMARY KEY REFERENCES users(id), text TEXT NOT NULL, updated REAL NOT NULL);
CREATE TABLE IF NOT EXISTS prompt_blocks (
  user_id TEXT PRIMARY KEY REFERENCES users(id), blocked REAL NOT NULL, actor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS voiceprints (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL,
  enrollment_id TEXT NOT NULL, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS voiceprints_user ON voiceprints(user_id, created);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), mode TEXT NOT NULL, client TEXT NOT NULL,
  started REAL NOT NULL, duration REAL NOT NULL, title TEXT NOT NULL, messages INTEGER NOT NULL,
  tasks INTEGER NOT NULL, entries TEXT NOT NULL, hidden REAL);
CREATE INDEX IF NOT EXISTS conversations_user ON conversations(user_id, started);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, ts REAL NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  user_id TEXT, ip TEXT, detail TEXT);
"""
# 管理 → 全局设置 (global_settings.py): one row per parameter a super admin changed on the page (JSON value); a
# parameter without a row uses the gateway's environment or built-in default. settings_version counts saves, for the
# page's optimistic check and for other processes to notice a change. Who/when/old/new is in the audit table.
SETTINGS_SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated REAL NOT NULL, updated_by TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings_version (
  id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
"""


class AuthError(Exception):
    """Credential rejected; ``code`` is safe to return to the client."""

    def __init__(self, code, status=401):
        super().__init__(code)
        self.code, self.status = code, status


def digest(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def today():
    return time.strftime("%Y-%m-%d", time.localtime())


def ensure_private_file(path, create_secret=False):
    """Create (0600) or check a private file; refuses group/other permissions."""
    path = Path(path)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as handle:
            if create_secret:
                handle.write(secrets.token_hex(32) + "\n")
    if path.stat().st_mode & 0o077:
        raise RuntimeError(f"{path} must have mode 0600")
    return path


def read_secret(path, label):
    path = Path(path)
    if path.stat().st_mode & 0o077:
        raise RuntimeError(f"{label} must have mode 0600")
    value = path.read_text().strip()
    if len(value) < 32:
        raise RuntimeError(f"{label} must contain at least 32 characters")
    return value


def memory_norm(text):
    return " ".join(str(text).split()).casefold()


def normalize_code(code):
    return re.sub(r"[^A-Z0-9]", "", str(code).upper())


def legacy_to_call_prompts(prompt_mode):
    """The (call_mode, kind) pairs an old single rule stands for: a replacement its own mode, append both modes."""
    if prompt_mode == "replace_qa":
        return [("qa", "replace")]
    if prompt_mode == "replace_delegation":
        return [("delegation", "replace")]
    return [("qa", "append"), ("delegation", "append")]


def call_prompt_profile(call_mode, kind, text):
    """A per-mode prompt in the shape the gateway injects (prompt_mode, sha256 as the model echoes it)."""
    mode = f"replace_{call_mode}" if kind == "replace" else "append"
    tag = PROMPT_REPLACE_FIELDS.get(mode)
    hash_input = f"{tag}\0{text}" if tag else text
    return {"instructions": text, "prompt_mode": mode, "apply_to_calls": True,
            "sha256": hashlib.sha256(hash_input.encode()).hexdigest()}


class AuthStore:
    def __init__(self, db_path, signing_key_path, legacy_token_path=None, legacy_enabled=True,
                 default_max_sessions=2, legacy_max_sessions=0):
        self.db_path = ensure_private_file(db_path)
        for suffix in ("-wal", "-shm"):
            sidecar = Path(f"{db_path}{suffix}")
            if sidecar.exists():
                sidecar.chmod(0o600)
        self.db = sqlite3.connect(str(self.db_path), timeout=5, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        had_call_prompts = self.db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='call_prompts'").fetchone() is not None
        self.db.executescript(SCHEMA)
        self.db.executescript(SETTINGS_SCHEMA)
        columns = {r["name"] for r in self.db.execute("PRAGMA table_info(users)")}
        if "revoked_before" not in columns:  # migrate databases created before "logout everywhere"
            self.db.execute("ALTER TABLE users ADD COLUMN revoked_before REAL NOT NULL DEFAULT 0")
        if "disabled_until" not in columns:  # temporary disable (2026-11-24): 0 = until enabled by hand
            self.db.execute("ALTER TABLE users ADD COLUMN disabled_until REAL NOT NULL DEFAULT 0")
        if "super_admin" not in columns:  # 全局设置 (2026-11-26): a flag on role=admin; every existing admin stays admin
            self.db.execute("ALTER TABLE users ADD COLUMN super_admin INTEGER NOT NULL DEFAULT 0")
        invite_columns = {r["name"] for r in self.db.execute("PRAGMA table_info(invites)")}
        if "deleted" not in invite_columns:  # hideable invite history, without removing audit evidence
            self.db.execute("ALTER TABLE invites ADD COLUMN deleted REAL")
        prompt_columns = {r["name"] for r in self.db.execute("PRAGMA table_info(prompt_tests)")}
        if "prompt_mode" not in prompt_columns:
            self.db.execute("ALTER TABLE prompt_tests ADD COLUMN prompt_mode TEXT NOT NULL DEFAULT 'append'")
        if "apply_to_calls" not in prompt_columns:  # 「用于我的所有通话」: off for every rule saved before it existed
            self.db.execute("ALTER TABLE prompt_tests ADD COLUMN apply_to_calls INTEGER NOT NULL DEFAULT 0")
        if not had_call_prompts:  # one-time: a rule that was on for calls becomes the matching per-mode prompt(s)
            now = time.time()
            for row in self.db.execute("SELECT user_id, instructions, prompt_mode FROM prompt_tests"
                                       " WHERE apply_to_calls=1").fetchall():
                for call_mode, kind in legacy_to_call_prompts(row["prompt_mode"]):
                    self.db.execute("INSERT OR IGNORE INTO call_prompts (user_id, call_mode, kind, instructions, updated)"
                                    " VALUES (?, ?, ?, ?, ?)", (row["user_id"], call_mode, kind, row["instructions"], now))
        self.signing_key = bytes.fromhex(read_secret(ensure_private_file(signing_key_path, True), "Signing key"))
        self.default_max_sessions = default_max_sessions
        self.legacy_path = Path(legacy_token_path) if legacy_token_path else None
        self.legacy_enabled = legacy_enabled
        self.legacy_digest, self.legacy_signature = None, None
        if self.legacy_path and self.legacy_path.exists():
            self.reload_legacy()
            if self.get_user(LEGACY_ID) is None:
                self.create_user(LEGACY_ID, "Legacy shared token", source="legacy",
                                 max_sessions=legacy_max_sessions, actor="system")

    # --- plumbing --------------------------------------------------------------------------
    @contextlib.contextmanager
    def tx(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield self.db
            self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def audit(self, actor, action, user_id=None, ip=None, **detail):
        self.db.execute("INSERT INTO audit (ts, actor, action, user_id, ip, detail) VALUES (?,?,?,?,?,?)",
                        (time.time(), actor, action, user_id, ip,
                         json.dumps(detail, ensure_ascii=False) if detail else None))

    def reload_legacy(self):
        """Re-read the legacy token file when it changes; returns True if it changed."""
        if not self.legacy_path:
            return False
        try:
            st = self.legacy_path.stat()
        except FileNotFoundError:
            changed = self.legacy_digest is not None
            self.legacy_digest = self.legacy_signature = None
            return changed
        signature = (st.st_ino, st.st_mtime_ns, st.st_size)
        if signature == self.legacy_signature:
            return False
        self.legacy_digest = digest(read_secret(self.legacy_path, "Legacy token file"))
        self.legacy_signature = signature
        return True

    # --- users -----------------------------------------------------------------------------
    def create_user(self, user_id, display_name, source="admin", role="user", max_sessions=None,
                    daily_seconds=0, status="active", external_id=None, actor="admin", ip=None):
        if not USER_ID.match(user_id):
            raise ValueError("user id: 1-64 chars of letters, digits, '.', '_' or '-'")
        display_name = str(display_name or user_id).strip()[:64] or user_id
        with self.tx():
            self.db.execute(
                "INSERT INTO users (id, source, display_name, status, role, max_sessions, daily_seconds, external_id,"
                " created) VALUES (?,?,?,?,?,?,?,?,?)",
                (user_id, source, display_name, status, role,
                 self.default_max_sessions if max_sessions is None else max_sessions, daily_seconds, external_id,
                 time.time()))
            self.audit(actor, "user.create", user_id, ip, source=source, role=role)
        return self.get_user(user_id)

    def get_user(self, user_id):
        row = self.db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        return dict(row) if row else None

    def list_users(self):
        return [dict(r) for r in self.db.execute("SELECT * FROM users ORDER BY created")]

    def search_users(self, query="", status=None, role=None, offset=0, limit=50):
        where, args = [], []
        if query:
            where.append("(id LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')")
            pattern = "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            args += [pattern, pattern]
        if status:
            where.append("status=?")
            args.append(status)
        if role:
            where.append("role=?")
            args.append(role)
        clause = (" WHERE " + " AND ".join(where)) if where else ""
        total = self.db.execute(f"SELECT COUNT(*) FROM users{clause}", args).fetchone()[0]
        rows = self.db.execute(f"SELECT * FROM users{clause} ORDER BY created DESC, id LIMIT ? OFFSET ?",
                               (*args, limit, offset))
        return total, [dict(r) for r in rows]

    def credential_counts(self, user_ids):
        """Active (unrevoked, unexpired) keys and refresh-token families per user."""
        if not user_ids:
            return {}
        now, marks = time.time(), ",".join("?" * len(user_ids))
        counts = {uid: {"keys": 0, "devices": 0} for uid in user_ids}
        for row in self.db.execute(f"SELECT user_id, COUNT(*) AS n FROM api_keys WHERE user_id IN ({marks})"
                                   " AND revoked IS NULL AND expires >= ? GROUP BY user_id", (*user_ids, now)):
            counts[row["user_id"]]["keys"] = row["n"]
        for row in self.db.execute(f"SELECT user_id, COUNT(DISTINCT family) AS n FROM refresh_tokens WHERE user_id"
                                   f" IN ({marks}) AND revoked IS NULL AND rotated IS NULL AND expires >= ?"
                                   " GROUP BY user_id", (*user_ids, now)):
            counts[row["user_id"]]["devices"] = row["n"]
        return counts

    def active_admins(self):
        return [r["id"] for r in self.db.execute("SELECT id FROM users WHERE role='admin' AND status='active'")]

    @staticmethod
    def is_super_admin(user):
        return bool(user and user.get("role") == "admin" and user.get("status") == "active" and user.get("super_admin"))

    def super_admins(self):
        return [r["id"] for r in self.db.execute(
            "SELECT id FROM users WHERE role='admin' AND status='active' AND super_admin=1 ORDER BY id")]

    def set_super_admin(self, user_id, enabled, actor="admin", ip=None):
        """Grant (admins only) or revoke the 全局设置 permission. Only manage_users.py calls this."""
        with self.tx():
            user = self.get_user(user_id)
            if user is None:
                raise KeyError(user_id)
            if enabled and user["role"] != "admin":
                raise ValueError("only an admin can be a super admin")
            self.db.execute("UPDATE users SET super_admin=? WHERE id=?", (1 if enabled else 0, user_id))
            self.audit(actor, "user.super_admin", user_id, ip, super_admin=bool(enabled))
        return self.get_user(user_id)

    # --- global settings (global_settings.py validates; this only stores) --------------------
    def settings_version(self):
        row = self.db.execute("SELECT version FROM settings_version WHERE id=1").fetchone()
        return row["version"] if row else 0

    def settings_rows(self):
        """{key: {value, updated, updated_by}}; values are decoded JSON."""
        return {r["key"]: {"value": json.loads(r["value"]), "updated": r["updated"], "updated_by": r["updated_by"]}
                for r in self.db.execute("SELECT key, value, updated, updated_by FROM settings")}

    def save_settings(self, changes, expected_version, actor, ip=None):
        """changes: [(key, new value or None to reset, audit detail)]. Atomic; returns the new version.

        Raises AuthError version_conflict (409) when someone saved since ``expected_version``."""
        now = time.time()
        with self.tx():
            version = self.settings_version()
            if expected_version != version:
                raise AuthError("version_conflict", 409)
            version += 1
            for key, value, detail in changes:
                if value is None:
                    self.db.execute("DELETE FROM settings WHERE key=?", (key,))
                else:
                    self.db.execute("INSERT INTO settings (key, value, updated, updated_by) VALUES (?,?,?,?)"
                                    " ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated,"
                                    " updated_by=excluded.updated_by", (key, json.dumps(value), now, actor))
                self.audit(actor, "settings.reset" if value is None else "settings.update", None, ip,
                           **detail, version=version)
            self.db.execute("INSERT INTO settings_version (id, version) VALUES (1, ?)"
                            " ON CONFLICT(id) DO UPDATE SET version=excluded.version", (version,))
        return version

    def logout_everywhere(self, user_id, actor="admin", ip=None):
        """Revoke every refresh token and invalidate access tokens issued until now."""
        with self.tx():
            if self.db.execute("UPDATE users SET revoked_before=? WHERE id=?", (time.time(), user_id)).rowcount != 1:
                raise KeyError(user_id)
            count = self.db.execute("UPDATE refresh_tokens SET revoked=? WHERE user_id=? AND revoked IS NULL",
                                    (time.time(), user_id)).rowcount
            self.audit(actor, "user.logout_everywhere", user_id, ip, refresh_revoked=count)
        return count

    def audit_page(self, offset=0, limit=50, user_id=None, action=None):
        where, args = [], []
        if user_id:
            where.append("(user_id=? OR actor=?)")
            args += [user_id, user_id]
        if action:
            where.append("action LIKE ?")
            args.append(action.replace("%", "") + "%")
        clause = (" WHERE " + " AND ".join(where)) if where else ""
        total = self.db.execute(f"SELECT COUNT(*) FROM audit{clause}", args).fetchone()[0]
        rows = self.db.execute(f"SELECT * FROM audit{clause} ORDER BY id DESC LIMIT ? OFFSET ?", (*args, limit, offset))
        entries = [dict(r, detail=json.loads(r["detail"]) if r["detail"] else None) for r in rows]
        return total, entries

    def update_user(self, user_id, actor="admin", ip=None, **fields):
        allowed = {"status", "role", "max_sessions", "daily_seconds", "display_name", "disabled_until"}
        if not fields or set(fields) - allowed:
            raise ValueError("invalid fields")
        if fields.get("role") == "user":  # super admin is a flag on admins only
            fields = {**fields, "super_admin": 0}
        with self.tx():
            cursor = self.db.execute(
                f"UPDATE users SET {', '.join(f'{k}=?' for k in fields)} WHERE id=?", (*fields.values(), user_id))
            if cursor.rowcount != 1:
                raise KeyError(user_id)
            self.audit(actor, "user.update", user_id, ip, **fields)

    def release_expired_disables(self, now=None):
        """Re-enable accounts whose temporary disable has run out; returns their ids."""
        now = time.time() if now is None else now
        ids = [r["id"] for r in self.db.execute(
            "SELECT id FROM users WHERE status='disabled' AND disabled_until>0 AND disabled_until<=?", (now,))]
        for user_id in ids:
            with self.tx():
                self.db.execute("UPDATE users SET status='active', disabled_until=0 WHERE id=? AND status='disabled'",
                                (user_id,))
                self.audit("system", "user.update", user_id, None, status="active", reason="temporary_disable_ended")
        return ids

    def active_user(self, user_id):
        user = self.get_user(user_id)
        if user is None or user["status"] != "active":
            raise AuthError("account_disabled" if user else "invalid_token")
        if user_id == LEGACY_ID and not self.legacy_enabled:
            raise AuthError("account_disabled")
        return user

    # --- access tokens ---------------------------------------------------------------------
    def sign_access(self, user_id, ttl=ACCESS_TTL):
        now = time.time()
        payload = b64(json.dumps({"sub": user_id, "iat": round(now, 3), "exp": int(now + ttl)},
                                 separators=(",", ":")).encode())
        signature = b64(hmac.new(self.signing_key, f"lcv1.{payload}".encode(), hashlib.sha256).digest())
        return f"lcv1.{payload}.{signature}"

    def verify_access(self, token):
        try:
            prefix, payload, signature = token.split(".")
            expected = b64(hmac.new(self.signing_key, f"{prefix}.{payload}".encode(), hashlib.sha256).digest())
            if prefix != "lcv1" or not hmac.compare_digest(expected.encode(), signature.encode()):
                raise ValueError
            claims = json.loads(unb64(payload))
        except (ValueError, TypeError):
            raise AuthError("invalid_token")
        if claims.get("exp", 0) < time.time():
            raise AuthError("token_expired")
        user = self.active_user(claims["sub"])
        if claims.get("iat", 0) < user["revoked_before"]:
            raise AuthError("token_revoked")
        return user, claims.get("iat", 0)

    # --- refresh tokens --------------------------------------------------------------------
    def sign_hosted(self, user_id, agent_id, ttl=8 * 3600):
        """A hosted worker may only obtain agent tickets, never use its owner's account APIs."""
        now = time.time()
        claims = {"sub": user_id, "agent": agent_id, "iat": now, "exp": now + ttl}
        payload = b64(json.dumps(claims, separators=(",", ":")).encode())
        signature = b64(hmac.new(self.signing_key, f"lch1.{payload}".encode(), hashlib.sha256).digest())
        return f"lch1.{payload}.{signature}"

    def verify_hosted(self, token):
        try:
            prefix, payload, signature = token.split(".")
            expected = b64(hmac.new(self.signing_key, f"{prefix}.{payload}".encode(), hashlib.sha256).digest())
            if prefix != "lch1" or not hmac.compare_digest(expected.encode(), signature.encode()):
                raise ValueError
            claims = json.loads(unb64(payload))
            agent, issued, expires = claims["agent"], float(claims["iat"]), float(claims["exp"])
            if not isinstance(agent, str) or not agent.startswith("srv-") or expires <= time.time():
                raise ValueError
            user = self.active_user(claims["sub"])
            if issued < user["revoked_before"]:
                raise ValueError
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise AuthError("invalid_token")
        return user, ("hosted", (agent, issued, expires))

    def issue_refresh(self, user_id, client="web", label=None, family=None):
        token = "lcr_" + secrets.token_urlsafe(32)
        now = time.time()
        self.db.execute(
            "INSERT INTO refresh_tokens (token_hash, user_id, family, client, label, created, expires)"
            " VALUES (?,?,?,?,?,?,?)",
            (digest(token), user_id, family or secrets.token_hex(8), client, label, now, now + REFRESH_TTL))
        return token

    def rotate_refresh(self, token, ip=None):
        """Returns (user, new_refresh_token). Reuse of a rotated token revokes the whole family."""
        if not isinstance(token, str) or not token.startswith("lcr_"):
            raise AuthError("invalid_token")
        with self.tx():
            row = self.db.execute("SELECT * FROM refresh_tokens WHERE token_hash=?", (digest(token),)).fetchone()
            if row is None:
                raise AuthError("invalid_token")
            now = time.time()
            if row["rotated"] is not None and row["revoked"] is None:
                self.db.execute("UPDATE refresh_tokens SET revoked=? WHERE family=? AND revoked IS NULL",
                                (now, row["family"]))
                self.audit("system", "refresh.reuse_detected", row["user_id"], ip, family=row["family"])
                reuse = True
            else:
                reuse = False
        if reuse:
            raise AuthError("token_reused")
        if row["revoked"] is not None or row["expires"] < now:
            raise AuthError("invalid_token")
        user = self.active_user(row["user_id"])
        with self.tx():
            cursor = self.db.execute("UPDATE refresh_tokens SET rotated=?, last_used=? WHERE id=? AND rotated IS NULL",
                                     (now, now, row["id"]))
            if cursor.rowcount != 1:  # lost a race with a concurrent refresh
                raise AuthError("token_reused")
            new = self.issue_refresh(row["user_id"], row["client"], row["label"], row["family"])
        return user, new

    def refresh_family(self, token):
        row = self.db.execute("SELECT family, user_id FROM refresh_tokens WHERE token_hash=?",
                              (digest(token),)).fetchone() if isinstance(token, str) else None
        return (row["family"], row["user_id"]) if row else (None, None)

    def revoke_family(self, family, user_id=None, actor="user", ip=None):
        with self.tx():
            query = "UPDATE refresh_tokens SET revoked=? WHERE family=? AND revoked IS NULL"
            args = [time.time(), family]
            if user_id:
                query += " AND user_id=?"
                args.append(user_id)
            count = self.db.execute(query, args).rowcount
            if count:
                self.audit(actor, "refresh.revoke", user_id, ip, family=family)
        return count

    def revoke_user_refresh(self, user_id, actor="admin"):
        with self.tx():
            count = self.db.execute("UPDATE refresh_tokens SET revoked=? WHERE user_id=? AND revoked IS NULL",
                                    (time.time(), user_id)).rowcount
            self.audit(actor, "refresh.revoke_all", user_id, count=count)
        return count

    def list_families(self, user_id):
        rows = self.db.execute(
            "SELECT family, client, label, MIN(created) AS created, MAX(COALESCE(last_used, created)) AS last_used,"
            " MAX(expires) AS expires FROM refresh_tokens WHERE user_id=? GROUP BY family"
            " HAVING SUM(revoked IS NULL AND rotated IS NULL) > 0 ORDER BY last_used DESC", (user_id,))
        return [dict(r) for r in rows]

    # --- API keys --------------------------------------------------------------------------
    def create_key(self, user_id, name, expires_days=KEY_MAX_DAYS, actor="admin", ip=None):
        if not 1 <= int(expires_days) <= KEY_MAX_DAYS:
            raise ValueError(f"expires_days must be 1-{KEY_MAX_DAYS}")
        if self.get_user(user_id) is None:
            raise KeyError(user_id)
        key = "lck_" + secrets.token_urlsafe(32)
        key_id = "k_" + secrets.token_hex(6)
        now = time.time()
        with self.tx():
            self.db.execute("INSERT INTO api_keys (id, key_hash, user_id, name, created, expires) VALUES (?,?,?,?,?,?)",
                            (key_id, digest(key), user_id, str(name)[:64], now, now + int(expires_days) * 86400))
            self.audit(actor, "key.create", user_id, ip, key_id=key_id)
        return key_id, key

    def list_keys(self, user_id=None):
        query = "SELECT id, user_id, name, created, expires, revoked, last_used FROM api_keys"
        rows = self.db.execute(query + (" WHERE user_id=?" if user_id else "") + " ORDER BY created",
                               (user_id,) if user_id else ())
        return [dict(r) for r in rows]

    def revoke_key(self, key_id, user_id=None, actor="admin", ip=None):
        with self.tx():
            query, args = "UPDATE api_keys SET revoked=? WHERE id=? AND revoked IS NULL", [time.time(), key_id]
            if user_id:
                query += " AND user_id=?"
                args.append(user_id)
            count = self.db.execute(query, args).rowcount
            if count:
                self.audit(actor, "key.revoke", user_id, ip, key_id=key_id)
        return count

    def verify_key(self, key):
        row = self.db.execute("SELECT * FROM api_keys WHERE key_hash=?", (digest(key),)).fetchone()
        if row is None or not hmac.compare_digest(row["key_hash"], digest(key)):
            raise AuthError("invalid_token")
        if row["revoked"] is not None or row["expires"] < time.time():
            raise AuthError("key_revoked" if row["revoked"] else "token_expired")
        self.db.execute("UPDATE api_keys SET last_used=? WHERE id=?", (time.time(), row["id"]))
        return self.active_user(row["user_id"]), row["id"]

    def key_valid(self, key_id):
        row = self.db.execute("SELECT revoked, expires FROM api_keys WHERE id=?", (key_id,)).fetchone()
        return row is not None and row["revoked"] is None and row["expires"] >= time.time()

    # --- invites ---------------------------------------------------------------------------
    def create_invite(self, label, expires_hours=72, max_uses=1, max_sessions=None, daily_seconds=0, actor="admin"):
        raw = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(12))
        code = "-".join(raw[i:i + 4] for i in range(0, 12, 4))
        invite_id = "i_" + secrets.token_hex(6)
        now = time.time()
        with self.tx():
            self.db.execute(
                "INSERT INTO invites (id, code_hash, label, created, expires, max_uses, max_sessions, daily_seconds,"
                " created_by) VALUES (?,?,?,?,?,?,?,?,?)",
                (invite_id, digest(normalize_code(code)), str(label)[:64], now, now + float(expires_hours) * 3600,
                 int(max_uses), self.default_max_sessions if max_sessions is None else int(max_sessions),
                 int(daily_seconds), actor))
            self.audit(actor, "invite.create", None, invite_id=invite_id, max_uses=max_uses)
        return invite_id, code

    def list_invites(self):
        return [dict(r) for r in self.db.execute(
            "SELECT id, label, created, expires, max_uses, uses, max_sessions, daily_seconds, revoked FROM invites"
            " WHERE deleted IS NULL ORDER BY created")]

    def get_invite(self, invite_id):
        row = self.db.execute(
            "SELECT id, label, created, expires, max_uses, uses, max_sessions, daily_seconds, revoked, deleted, created_by"
            " FROM invites WHERE id=?", (invite_id,)).fetchone()
        return dict(row) if row else None

    def invite_page(self, state=None, offset=0, limit=50):
        """Return non-deleted invites in newest-first order, with an optional lifecycle filter."""
        now = time.time()
        clauses = ["deleted IS NULL"]
        params = []
        if state == "active":
            clauses.append("revoked IS NULL AND expires >= ? AND uses < max_uses")
            params.append(now)
        elif state == "revoked":
            clauses.append("revoked IS NOT NULL")
        elif state == "expired":
            clauses.append("revoked IS NULL AND expires < ?")
            params.append(now)
        elif state == "used_up":
            clauses.append("revoked IS NULL AND expires >= ? AND uses >= max_uses")
            params.append(now)
        where = " WHERE " + " AND ".join(clauses)
        total = self.db.execute("SELECT COUNT(*) FROM invites" + where, params).fetchone()[0]
        rows = self.db.execute(
            "SELECT id, label, created, expires, max_uses, uses, max_sessions, daily_seconds, revoked, deleted, created_by"
            " FROM invites" + where + " ORDER BY created DESC LIMIT ? OFFSET ?", (*params, int(limit), int(offset)))
        return int(total), [dict(row) for row in rows]

    def revoke_invite(self, invite_id, actor="admin"):
        with self.tx():
            count = self.db.execute("UPDATE invites SET revoked=? WHERE id=? AND revoked IS NULL AND deleted IS NULL",
                                    (time.time(), invite_id)).rowcount
            if count:
                self.audit(actor, "invite.revoke", None, invite_id=invite_id)
        return count

    def delete_invite(self, invite_id, actor="admin"):
        """Hide a historical invite while retaining its row and audit trail."""
        now = time.time()
        with self.tx():
            count = self.db.execute(
                "UPDATE invites SET deleted=? WHERE id=? AND deleted IS NULL"
                " AND (revoked IS NOT NULL OR expires < ? OR uses >= max_uses)",
                (now, invite_id, now)).rowcount
            if count:
                self.audit(actor, "invite.delete", None, invite_id=invite_id)
        return count

    def redeem_invite(self, code, display_name, ip=None):
        """Creates an active user from a valid invite; returns the user."""
        code_hash = digest(normalize_code(code))
        with self.tx():
            row = self.db.execute("SELECT * FROM invites WHERE code_hash=? AND deleted IS NULL", (code_hash,)).fetchone()
            if (row is None or row["revoked"] is not None or row["expires"] < time.time()
                    or row["uses"] >= row["max_uses"]):
                self.audit("anonymous", "invite.redeem_failed", None, ip)
                failed = True
            else:
                failed = False
                user_id = "u_" + secrets.token_hex(5)
                name = str(display_name or "").strip()[:64]
                self.db.execute(
                    "INSERT INTO users (id, source, display_name, status, role, max_sessions, daily_seconds,"
                    " external_id, created) VALUES (?,?,?,?,?,?,?,?,?)",
                    (user_id, "invite", name, "active", "user", row["max_sessions"], row["daily_seconds"],
                     row["id"], time.time()))
                self.db.execute("UPDATE invites SET uses=uses+1 WHERE id=?", (row["id"],))
                self.audit(user_id, "invite.redeem", user_id, ip, invite_id=row["id"])
        if failed:
            raise AuthError("invalid_invite", 400)
        return self.get_user(user_id)

    # --- device authorization (RFC 8628) -----------------------------------------------------
    def create_device_code(self, client_name="pi", ip=None):
        device_code = "lcd_" + secrets.token_urlsafe(32)
        raw = "".join(secrets.choice(USER_CODE_ALPHABET) for _ in range(8))
        user_code = f"{raw[:4]}-{raw[4:]}"
        now = time.time()
        with self.tx():
            self.db.execute("DELETE FROM device_codes WHERE expires < ?", (now - 3600,))
            self.db.execute(
                "INSERT INTO device_codes (device_hash, user_code, client_name, created, expires, interval, status)"
                " VALUES (?,?,?,?,?,?, 'pending')",
                (digest(device_code), user_code, str(client_name)[:64], now, now + DEVICE_TTL, DEVICE_INTERVAL))
        return {"device_code": device_code, "user_code": user_code, "expires_in": DEVICE_TTL,
                "interval": DEVICE_INTERVAL}

    def lookup_user_code(self, user_code):
        code = normalize_code(user_code)
        code = f"{code[:4]}-{code[4:]}"
        row = self.db.execute("SELECT user_code, client_name, created, expires, status FROM device_codes"
                              " WHERE user_code=?", (code,)).fetchone()
        if row is None or row["expires"] < time.time() or row["status"] != "pending":
            raise AuthError("invalid_user_code", 400)
        return dict(row)

    def decide_device(self, user_code, user_id, approve=True, ip=None):
        row = self.lookup_user_code(user_code)
        with self.tx():
            self.db.execute("UPDATE device_codes SET status=?, user_id=? WHERE user_code=? AND status='pending'",
                            ("approved" if approve else "denied", user_id, row["user_code"]))
            self.audit(user_id, "device.approve" if approve else "device.deny", user_id, ip,
                       client=row["client_name"])

    def poll_device(self, device_code, ip=None):
        """RFC 8628 token polling: returns (user, refresh_token) or raises AuthError with the RFC error code."""
        if not isinstance(device_code, str):
            raise AuthError("invalid_grant", 400)
        now = time.time()
        outcome, user, token = None, None, None
        with self.tx():  # decide inside the transaction, raise after commit so last_poll sticks
            row = self.db.execute("SELECT * FROM device_codes WHERE device_hash=?", (digest(device_code),)).fetchone()
            if row is None or row["status"] == "consumed":
                outcome = "invalid_grant"
            elif row["expires"] < now:
                outcome = "expired_token"
            elif row["last_poll"] and now - row["last_poll"] < row["interval"]:
                self.db.execute("UPDATE device_codes SET last_poll=?, interval=interval+5 WHERE device_hash=?",
                                (now, row["device_hash"]))
                outcome = "slow_down"
            else:
                self.db.execute("UPDATE device_codes SET last_poll=? WHERE device_hash=?", (now, row["device_hash"]))
                if row["status"] == "pending":
                    outcome = "authorization_pending"
                elif row["status"] == "denied":
                    outcome = "access_denied"
                else:
                    self.db.execute("UPDATE device_codes SET status='consumed' WHERE device_hash=?",
                                    (row["device_hash"],))
                    user = self.get_user(row["user_id"])
                    if user is None or user["status"] != "active":
                        outcome = "access_denied"
                    else:
                        token = self.issue_refresh(user["id"], "pi", row["client_name"])
                        self.audit(user["id"], "device.token", user["id"], ip, client=row["client_name"])
        if outcome:
            raise AuthError(outcome, 400)
        return user, token

    # --- memories --------------------------------------------------------------------------
    @staticmethod
    def memory_view(row):
        return {"id": row["id"], "text": row["text"], "created": row["created"], "source": row["source"],
                "last_used": row["last_used"]}

    def list_memories(self, user_id):
        rows = self.db.execute("SELECT * FROM memories WHERE user_id=? ORDER BY created DESC, id DESC", (user_id,))
        return [self.memory_view(r) for r in rows]

    def prompt_test(self, user_id):
        """The account's one system prompt (prompt lab B group and 设置「我的系统提示词」), or None."""
        row = self.db.execute("SELECT instructions, prompt_mode, apply_to_calls FROM prompt_tests WHERE user_id=?",
                              (user_id,)).fetchone()
        if row is None:
            return None
        text = row["instructions"]
        mode = row["prompt_mode"]
        tag = PROMPT_REPLACE_FIELDS.get(mode)
        hash_input = f"{tag}\0{text}" if tag else text  # what the model echoes in account_prompt_sha256
        return {"instructions": text, "prompt_mode": mode, "apply_to_calls": bool(row["apply_to_calls"]),
                "sha256": hashlib.sha256(hash_input.encode()).hexdigest()}

    def save_prompt_test(self, user_id, instructions, ip=None, *, prompt_mode="append", apply_to_calls=None):
        """Save (or with ``instructions=None`` delete) the rule; ``apply_to_calls=None`` keeps the current switch."""
        with self.tx():
            if instructions is None:
                self.db.execute("DELETE FROM prompt_tests WHERE user_id=?", (user_id,))
                self.audit(user_id, "prompt_test.delete", user_id, ip)
            else:
                apply = 0 if apply_to_calls is None else int(bool(apply_to_calls))
                self.db.execute("INSERT INTO prompt_tests (user_id, instructions, prompt_mode, apply_to_calls)"
                                " VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET"
                                " instructions=excluded.instructions, prompt_mode=excluded.prompt_mode"
                                + ("" if apply_to_calls is None else ", apply_to_calls=excluded.apply_to_calls"),
                                (user_id, instructions, prompt_mode, apply))
                applied = self.db.execute("SELECT apply_to_calls FROM prompt_tests WHERE user_id=?",
                                          (user_id,)).fetchone()[0]
                if apply_to_calls is not None:
                    # an older page's 「用于我的所有通话」 switch: calls now read call_prompts, so mirror it there
                    self.db.execute("DELETE FROM call_prompts WHERE user_id=?", (user_id,))
                    if apply_to_calls:
                        for call_mode, kind in legacy_to_call_prompts(prompt_mode):
                            self.db.execute("INSERT INTO call_prompts (user_id, call_mode, kind, instructions, updated)"
                                            " VALUES (?, ?, ?, ?, ?)", (user_id, call_mode, kind, instructions,
                                                                        time.time()))
                self.audit(user_id, "prompt_test.save", user_id, ip, length=len(instructions), prompt_mode=prompt_mode,
                           apply_to_calls=bool(applied))
            return self.prompt_test(user_id)

    def prompt_block(self, user_id):
        """{blocked, actor} when an admin turned the account's system prompt off for calls, else None."""
        row = self.db.execute("SELECT blocked, actor FROM prompt_blocks WHERE user_id=?", (user_id,)).fetchone()
        return {"blocked": row["blocked"], "actor": row["actor"]} if row else None

    def set_prompt_block(self, user_id, blocked, actor, ip=None):
        """Admin 停用 / 恢复. Kept apart from the rule, so deleting and re-saving the rule never lifts a block."""
        with self.tx():
            if blocked:
                self.db.execute("INSERT INTO prompt_blocks (user_id, blocked, actor) VALUES (?, ?, ?)"
                                " ON CONFLICT(user_id) DO NOTHING", (user_id, time.time(), actor))
            else:
                self.db.execute("DELETE FROM prompt_blocks WHERE user_id=?", (user_id,))
            self.audit(actor, "system_prompt.block" if blocked else "system_prompt.restore", user_id, ip)
        return self.prompt_block(user_id)

    def call_prompts(self, user_id):
        """{qa, delegation}: each {kind, instructions, updated, length} or None (设置 → 通话提示词)."""
        result = dict.fromkeys(CALL_PROMPT_MODES)
        for row in self.db.execute("SELECT call_mode, kind, instructions, updated FROM call_prompts WHERE user_id=?",
                                   (user_id,)):
            result[row["call_mode"]] = {"kind": row["kind"], "instructions": row["instructions"],
                                        "updated": row["updated"], "length": len(row["instructions"])}
        return result

    def save_call_prompt(self, user_id, call_mode, kind=None, instructions=None, ip=None):
        """Save one mode's prompt, or with ``instructions=None`` delete it (back to the default prompt)."""
        if call_mode not in CALL_PROMPT_MODES or (instructions is not None and kind not in CALL_PROMPT_KINDS):
            raise ValueError("invalid_call_prompt")
        with self.tx():
            if instructions is None:
                self.db.execute("DELETE FROM call_prompts WHERE user_id=? AND call_mode=?", (user_id, call_mode))
                self.audit(user_id, "call_prompt.delete", user_id, ip, call_mode=call_mode)
            else:
                self.db.execute("INSERT INTO call_prompts (user_id, call_mode, kind, instructions, updated)"
                                " VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, call_mode) DO UPDATE SET"
                                " kind=excluded.kind, instructions=excluded.instructions, updated=excluded.updated",
                                (user_id, call_mode, kind, instructions, time.time()))
                self.audit(user_id, "call_prompt.save", user_id, ip, call_mode=call_mode, kind=kind,
                           length=len(instructions))
        return self.call_prompts(user_id)

    def call_prompt(self, user_id, call_mode="qa"):
        """The prompt a normal call of ``call_mode`` carries (gateway shape), unless an admin blocked it; else None."""
        if self.prompt_block(user_id) is not None:
            return None
        entry = self.call_prompts(user_id).get(call_mode)
        return call_prompt_profile(call_mode, entry["kind"], entry["instructions"]) if entry else None

    def agent_style(self, user_id):
        """The account's 「服务端 Agent 提示词」 for the hosted DSH agent: {text, updated, sha256}, or None."""
        row = self.db.execute("SELECT text, updated FROM agent_styles WHERE user_id=?", (user_id,)).fetchone()
        if row is None:
            return None
        return {"text": row["text"], "updated": row["updated"],
                "sha256": hashlib.sha256(row["text"].encode()).hexdigest()}

    def save_agent_style(self, user_id, text, ip=None, actor=None):
        """Save (or with ``text=None`` delete) the agent prompt; audited with its length, never its text."""
        with self.tx():
            if text is None:
                self.db.execute("DELETE FROM agent_styles WHERE user_id=?", (user_id,))
                self.audit(actor or user_id, "agent_style.delete", user_id, ip)
            else:
                self.db.execute("INSERT INTO agent_styles (user_id, text, updated) VALUES (?, ?, ?)"
                                " ON CONFLICT(user_id) DO UPDATE SET text=excluded.text, updated=excluded.updated",
                                (user_id, text, time.time()))
                self.audit(actor or user_id, "agent_style.save", user_id, ip, length=len(text))
        return self.agent_style(user_id)

    def call_agent_style(self, user_id):
        """The agent prompt a hosted-agent call carries: saved and not stopped by an admin (the same 停用 as the prompt)."""
        style = self.agent_style(user_id)
        if style is None or self.prompt_block(user_id) is not None:
            return None
        return style

    def prompt_summaries(self, user_ids):
        """user id -> {saved, apply_to_calls, prompt_mode, length, blocked, agent_style_length} for the admin list."""
        ids = list(user_ids)
        if not ids:
            return {}
        marks = ",".join("?" * len(ids))
        rules = {r["user_id"]: r for r in self.db.execute(
            f"SELECT user_id, prompt_mode, apply_to_calls, length(instructions) AS chars FROM prompt_tests"
            f" WHERE user_id IN ({marks})", ids)}
        blocks = {r["user_id"] for r in self.db.execute(
            f"SELECT user_id FROM prompt_blocks WHERE user_id IN ({marks})", ids)}
        styles = {r["user_id"]: r["chars"] for r in self.db.execute(
            f"SELECT user_id, length(text) AS chars FROM agent_styles WHERE user_id IN ({marks})", ids)}
        per_mode = {}
        for r in self.db.execute(f"SELECT user_id, call_mode, kind, length(instructions) AS chars FROM call_prompts"
                                 f" WHERE user_id IN ({marks})", ids):
            per_mode.setdefault(r["user_id"], {})[r["call_mode"]] = {"kind": r["kind"], "length": r["chars"]}
        result = {}
        for uid in ids:
            rule = rules.get(uid)
            modes = per_mode.get(uid, {})
            result[uid] = {"saved": rule is not None or bool(modes), "apply_to_calls": bool(modes),
                           "prompt_mode": rule["prompt_mode"] if rule else None,
                           "length": rule["chars"] if rule else 0, "blocked": uid in blocks,
                           "agent_style_length": styles.get(uid, 0),
                           "call_prompts": {m: modes.get(m) for m in CALL_PROMPT_MODES}}
        return result

    def add_memory(self, user_id, text, source="user", actor=None, ip=None):
        """Returns (memory, created). Exact duplicates are not stored twice; the oldest note goes at the cap."""
        text = str(text).strip()
        if not text:
            raise ValueError("text_required")
        text = text[:MEMORY_MAX_CHARS]
        now = time.time()
        with self.tx():
            row = self.db.execute("SELECT * FROM memories WHERE user_id=? AND text=?", (user_id, text)).fetchone()
            if row is not None:
                self.db.execute("UPDATE memories SET last_used=? WHERE id=?", (now, row["id"]))
                return self.memory_view(row), False
            count = self.db.execute("SELECT COUNT(*) FROM memories WHERE user_id=?", (user_id,)).fetchone()[0]
            if count >= MEMORY_MAX_PER_USER:
                oldest = self.db.execute("SELECT id, text FROM memories WHERE user_id=? ORDER BY"
                                         " COALESCE(last_used, created), id LIMIT ?",
                                         (user_id, count - MEMORY_MAX_PER_USER + 1)).fetchall()
                self.db.executemany("DELETE FROM memories WHERE id=?", [(r["id"],) for r in oldest])
                self.audit(actor or user_id, "memory.evict", user_id, ip, count=len(oldest))
            cursor = self.db.execute("INSERT INTO memories (user_id, text, norm, created, source) VALUES (?,?,?,?,?)",
                                     (user_id, text, memory_norm(text), now, source))
            self.audit(actor or user_id, "memory.add", user_id, ip, source=source, length=len(text))
            row = self.db.execute("SELECT * FROM memories WHERE id=?", (cursor.lastrowid,)).fetchone()
        return self.memory_view(row), True

    def remove_memory_text(self, user_id, text, source="model", ip=None):
        """Exact text first, then case/whitespace-normalised; removes one note. Returns True if one went."""
        text = str(text).strip()
        with self.tx():
            row = self.db.execute("SELECT id FROM memories WHERE user_id=? AND text=?", (user_id, text)).fetchone()
            if row is None:
                row = self.db.execute("SELECT id FROM memories WHERE user_id=? AND norm=? ORDER BY created DESC"
                                      " LIMIT 1", (user_id, memory_norm(text))).fetchone()
            if row is None:
                self.audit(user_id, "memory.remove_unmatched", user_id, ip, source=source, length=len(text))
                return False
            self.db.execute("DELETE FROM memories WHERE id=?", (row["id"],))
            self.audit(user_id, "memory.remove", user_id, ip, source=source, length=len(text))
        return True

    def delete_memory(self, user_id, memory_id, ip=None):
        with self.tx():
            count = self.db.execute("DELETE FROM memories WHERE user_id=? AND id=?", (user_id, memory_id)).rowcount
            if count:
                self.audit(user_id, "memory.delete", user_id, ip, memory_id=memory_id)
        return bool(count)

    def clear_memories(self, user_id, ip=None):
        with self.tx():
            count = self.db.execute("DELETE FROM memories WHERE user_id=?", (user_id,)).rowcount
            self.audit(user_id, "memory.clear", user_id, ip, count=count)
        return count

    # --- conversation history (HISTORY-20261117.md): the text of a call, for its own user ---------------------
    @staticmethod
    def history_entries(raw):
        """monitor.Transcript entries -> what the history keeps: user words, attachments, replies, final task cards."""
        entries, tasks = [], {}
        for e in raw or []:
            role, kind, text = e.get("role"), e.get("kind"), str(e.get("text") or "").strip()
            ts = e.get("ts")
            if role == "user" and kind in ("speech", "typed") and text:
                entries.append({"role": "user", "kind": kind, "text": text, "ts": ts})
            elif role == "assistant" and kind == "reply" and text:
                entries.append({"role": "assistant", "kind": "reply", "text": text, "ts": ts,
                                "interrupted": bool(e.get("interrupted"))})
            elif role == "task" and kind == "task" and e.get("task_id"):
                card = tasks.get(e["task_id"])
                if card is None:
                    card = tasks[e["task_id"]] = {"role": "task", "kind": "task", "task_id": e["task_id"],
                                                  "text": "", "status": "", "detail": "", "ts": ts}
                    entries.append(card)
                card["status"] = str(e.get("status") or card["status"])
                if text:
                    card["text"] = text
                if str(e.get("detail") or "").strip():
                    card["detail"] = str(e["detail"]).strip()
        return entries[:HISTORY_MAX_ENTRIES]

    @staticmethod
    def history_title(entries):
        for role in ("user", "task", "assistant"):
            line = next((e["text"] for e in entries if e["role"] == role and e["text"]), "")
            if line:
                line = " ".join(line.split())
                return line if len(line) <= HISTORY_TITLE_CHARS else line[:HISTORY_TITLE_CHARS] + "…"
        return "语音对话"

    def add_conversation(self, conversation_id, user_id, mode, client, started, duration, raw_entries):
        """Stores a finished call's text (idempotent by id); a call with nothing said is not kept. Prunes expired."""
        if not user_id or user_id == LEGACY_ID:
            return False
        entries = self.history_entries(raw_entries)
        if not entries:
            return False
        messages = sum(e["role"] in ("user", "assistant") for e in entries)
        tasks = sum(e["role"] == "task" for e in entries)
        with self.tx():
            cursor = self.db.execute(
                "INSERT OR IGNORE INTO conversations (id, user_id, mode, client, started, duration, title, messages,"
                " tasks, entries) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (conversation_id, user_id, mode or "qa", client or "web", float(started), float(duration),
                 self.history_title(entries), messages, tasks, json.dumps(entries, ensure_ascii=False)))
            self.db.execute("DELETE FROM conversations WHERE started < ?", (time.time() - HISTORY_RETENTION_SECONDS,))
        return cursor.rowcount > 0

    @staticmethod
    def conversation_view(row, entries=False):
        view = {"id": row["id"], "mode": row["mode"], "client": row["client"], "started": row["started"],
                "duration": round(row["duration"], 1), "title": row["title"], "messages": row["messages"],
                "tasks": row["tasks"]}
        if entries:
            view["entries"] = json.loads(row["entries"])
        return view

    def list_conversations(self, user_id, offset=0, limit=20):
        since = time.time() - HISTORY_RETENTION_SECONDS
        where = "user_id=? AND hidden IS NULL AND started >= ?"
        total = self.db.execute(f"SELECT COUNT(*) FROM conversations WHERE {where}", (user_id, since)).fetchone()[0]
        rows = self.db.execute(f"SELECT id, mode, client, started, duration, title, messages, tasks FROM conversations"
                               f" WHERE {where} ORDER BY started DESC, id DESC LIMIT ? OFFSET ?",
                               (user_id, since, limit, offset))
        return [self.conversation_view(r) for r in rows], total

    def get_conversation(self, user_id, conversation_id):
        row = self.db.execute("SELECT * FROM conversations WHERE id=? AND user_id=? AND hidden IS NULL AND started >= ?",
                              (conversation_id, user_id, time.time() - HISTORY_RETENTION_SECONDS)).fetchone()
        return self.conversation_view(row, entries=True) if row is not None else None

    def hide_conversation(self, user_id, conversation_id, ip=None):
        with self.tx():
            count = self.db.execute("UPDATE conversations SET hidden=? WHERE id=? AND user_id=? AND hidden IS NULL",
                                    (time.time(), conversation_id, user_id)).rowcount
            if count:
                self.audit(user_id, "conversation.hide", user_id, ip, conversation_id=conversation_id)
        return bool(count)

    # --- voiceprints (voiceprint.py: the enrollment lives with the TS-ASR service) ------------------------------
    @staticmethod
    def voiceprint_view(row):
        return {"id": row["id"], "name": row["name"], "created": row["created"]}

    def list_voiceprints(self, user_id):
        rows = self.db.execute("SELECT * FROM voiceprints WHERE user_id=? ORDER BY created", (user_id,))
        return [self.voiceprint_view(r) for r in rows]

    def voiceprint_count(self, user_id):
        return self.db.execute("SELECT COUNT(*) FROM voiceprints WHERE user_id=?", (user_id,)).fetchone()[0]

    def voiceprint_enrollment(self, user_id, voiceprint_id):
        row = self.db.execute("SELECT enrollment_id FROM voiceprints WHERE user_id=? AND id=?",
                              (user_id, str(voiceprint_id))).fetchone()
        return row["enrollment_id"] if row else None

    def add_voiceprint(self, user_id, name, enrollment_id, ip=None):
        with self.tx():
            voiceprint_id = "vp_" + secrets.token_hex(6)
            self.db.execute("INSERT INTO voiceprints (id, user_id, name, enrollment_id, created) VALUES (?,?,?,?,?)",
                            (voiceprint_id, user_id, name, enrollment_id, time.time()))
            self.audit(user_id, "voiceprint.add", user_id, ip)
            row = self.db.execute("SELECT * FROM voiceprints WHERE id=?", (voiceprint_id,)).fetchone()
        return self.voiceprint_view(row)

    def delete_voiceprint(self, user_id, voiceprint_id, ip=None):
        """Returns the enrollment id to delete with the service, or None when there was no such voiceprint."""
        with self.tx():
            row = self.db.execute("SELECT enrollment_id FROM voiceprints WHERE user_id=? AND id=?",
                                  (user_id, str(voiceprint_id))).fetchone()
            if row is None:
                return None
            self.db.execute("DELETE FROM voiceprints WHERE id=?", (str(voiceprint_id),))
            self.audit(user_id, "voiceprint.delete", user_id, ip)
        return row["enrollment_id"]

    def memories_for_prompt(self, user_id, budget=MEMORY_PROMPT_CHARS, items=MEMORY_PROMPT_ITEMS):
        """Newest first, until the character budget or item cap; marks them used."""
        chosen, used = [], 0
        for row in self.db.execute("SELECT id, text FROM memories WHERE user_id=? ORDER BY created DESC, id DESC",
                                   (user_id,)):
            cost = len(" ".join(row["text"].split())) + 3  # "- " prefix and newline in the prompt
            if used + cost > budget or len(chosen) >= items:
                break
            chosen.append(row)
            used += cost
        if chosen:
            self.db.executemany("UPDATE memories SET last_used=? WHERE id=?", [(time.time(), r["id"]) for r in chosen])
        return [r["text"] for r in chosen]

    # --- usage -----------------------------------------------------------------------------
    def used_seconds(self, user_id):
        row = self.db.execute("SELECT seconds FROM usage WHERE user_id=? AND day=?", (user_id, today())).fetchone()
        return row["seconds"] if row else 0.0

    def add_usage(self, user_id, seconds):
        self.db.execute("INSERT INTO usage (user_id, day, seconds, sessions) VALUES (?,?,?,1) ON CONFLICT"
                        "(user_id, day) DO UPDATE SET seconds=seconds+excluded.seconds, sessions=sessions+1",
                        (user_id, today(), seconds))

    # --- bearer dispatch -------------------------------------------------------------------
    def authenticate_bearer(self, token):
        """Returns (user, credential) for an API key, access token or the legacy token."""
        if token.startswith("lck_"):
            user, key_id = self.verify_key(token)
            return user, ("key", key_id)
        if token.startswith("lcv1."):
            user, issued = self.verify_access(token)
            return user, ("access", issued)
        if token.startswith("lch1."):
            return self.verify_hosted(token)
        if self.legacy_digest and hmac.compare_digest(self.legacy_digest, digest(token)):
            return self.active_user(LEGACY_ID), ("legacy", None)
        raise AuthError("invalid_token")

    def credential_valid(self, user_id, credential):
        """Used to cut live sessions after revocation."""
        try:
            user = self.active_user(user_id)
        except AuthError:
            return False
        kind, ref = credential
        if kind == "access":
            return (ref or 0) >= user["revoked_before"]
        if kind == "key":
            return self.key_valid(ref)
        if kind == "legacy":
            return self.legacy_enabled and self.legacy_digest is not None
        if kind == "hosted":
            return ref[1] >= user["revoked_before"] and ref[2] > time.time()
        return True
