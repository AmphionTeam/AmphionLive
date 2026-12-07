"""Shared Feishu SSO login (AUTH-DESIGN.md §7.1), ported from the Flow admin's admin_sso.rs.

Flow: /auth/feishu/start issues a single-use 32-byte state bound to a __Host- cookie and redirects to the
shared SSO; the SSO returns to our fixed callback with ``state`` and ``token``; we consume the state
(constant-time against the cookie), ask the SSO's /auth/me who the token belongs to, require our tenant,
and bind the account on (tenant, user_id) only. Failures redirect with a fixed error code only.

Never log ``token``, ``state`` or cookies. Standard library only.
"""
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlencode, urlsplit

# The Android (android/capacitor.config.json allowNavigation) and macOS (macos/Sources/Shell.swift Shell.isAllowed)
# shells keep the login in-app only for listed hosts and hand any other host to the system browser, where the
# login can never reach the app. Changing this host needs those lists updated and new shell builds shipped first.
SSO_BASE = "https://test-sso.amphion.top"
STATE_COOKIE = "__Host-livecode_sso"
STATE_TTL = 300
MAX_PENDING = 1024
CALLBACK_PATH = "/auth/feishu/callback"
APP_PATH = "/app/"
MAX_IDENTITY_BYTES = 32768


def env_true(name):
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


def has_control(text):
    return any(ord(c) < 32 or ord(c) == 127 for c in text)


def validate_callback(raw):
    """Fixed HTTPS URL, exact path, no credentials, query or fragment."""
    try:
        url = urlsplit(raw)
        port_ok = url.port is None or url.port > 0
    except ValueError:
        return False
    return (url.scheme == "https" and bool(url.hostname) and url.username is None and url.password is None
            and not url.query and not url.fragment and url.path == CALLBACK_PATH and port_ok
            and "?" not in raw and "#" not in raw)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # a 3xx surfaces as HTTPError and fails verification


class Sso:
    def __init__(self, callback=None, tenant=None, base=SSO_BASE, timeout=10.0, enabled=True):
        self.base, self.timeout = base.rstrip("/"), timeout
        # Comma-separated callbacks, one per public host; the first is the default. The state cookie is host-only,
        # so a sign-in has to return to the host it started on.
        callbacks = [c.strip() for c in (callback or "").split(",") if c.strip()]
        self.callback, self.tenant = (callbacks[0] if callbacks else None), tenant
        self.callbacks = {urlsplit(c).netloc.lower(): c for c in callbacks if validate_callback(c)}
        self.enabled = bool(enabled and callbacks and all(map(validate_callback, callbacks)) and tenant
                            and tenant.strip() and len(tenant) <= 160 and not has_control(tenant))
        self.pending = {}
        self.lock = threading.Lock()
        self.opener = urllib.request.build_opener(_NoRedirect)

    @classmethod
    def from_env(cls, log=None):
        if not env_true("LIVECODE_SSO_ENABLED"):
            return cls(enabled=False)
        sso = cls(os.environ.get("LIVECODE_SSO_CALLBACK_URL"), os.environ.get("LIVECODE_SSO_TENANT_KEY"))
        if not sso.enabled and log:
            log("sso_config", result="invalid", detail="Feishu login disabled: check HTTPS callback and tenant key")
        return sso

    # --- state ---------------------------------------------------------------------------
    def issue(self, now=None):
        now = time.time() if now is None else now
        with self.lock:
            self.pending = {k: v for k, v in self.pending.items() if v > now}
            if len(self.pending) >= MAX_PENDING:
                return None
            state = secrets.token_hex(32)
            self.pending[state] = now + STATE_TTL
        return state

    @staticmethod
    def cookie_value(cookie_header, name):
        for part in (cookie_header or "").split(";"):
            key, _, value = part.strip().partition("=")
            if key == name:
                return value
        return ""

    def consume(self, state, cookie_header, now=None):
        now = time.time() if now is None else now
        bound = self.cookie_value(cookie_header, STATE_COOKIE)
        if not isinstance(state, str) or len(state) != 64 or not hmac.compare_digest(bound.encode(), state.encode()):
            return False
        with self.lock:
            deadline = self.pending.pop(state, None)
        return deadline is not None and deadline > now

    # --- identity --------------------------------------------------------------------------
    def authorize_url(self, state, host=None):
        callback = self.callbacks.get((host or "").strip().lower(), self.callback)  # never an unlisted host
        callback = f"{callback}?{urlencode({'state': state})}"
        return f"{self.base}/auth/authorize?{urlencode({'redirect_uri': callback})}"

    def verify(self, token):
        """Blocking: run in a thread. Returns (user_id, tenant_key, name) or raises ValueError."""
        if not isinstance(token, str) or not token or len(token) > 16384 or has_control(token):
            raise ValueError("invalid token")
        request = urllib.request.Request(f"{self.base}/auth/me", headers={"Authorization": f"Bearer {token}",
                                                                          "Accept": "application/json"})
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                if response.status != 200:
                    raise ValueError("identity check failed")
                body = response.read(MAX_IDENTITY_BYTES + 1)
        except (urllib.error.URLError, OSError) as error:
            raise ValueError("identity check failed") from error
        if len(body) > MAX_IDENTITY_BYTES:
            raise ValueError("identity response too large")
        try:
            identity = json.loads(body)
        except ValueError as error:
            raise ValueError("identity not JSON") from error
        user_id, tenant = identity.get("user_id"), identity.get("tenant_key")
        name = identity.get("name") or ""
        if (not isinstance(user_id, str) or not isinstance(tenant, str) or not isinstance(name, str)
                or not tenant or not hmac.compare_digest(tenant.encode(), self.tenant.encode())
                or not user_id.strip() or len(user_id) > 160 or has_control(user_id)):
            raise ValueError("not this tenant")
        return user_id, tenant, name[:64]

    @staticmethod
    def local_user_id(tenant, user_id):
        return "f_" + hashlib.sha256(f"{tenant}\0{user_id}".encode()).hexdigest()[:12]


def clear_state_cookie():
    return f"{STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"


def state_cookie(state):
    return f"{STATE_COOKIE}={state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age={STATE_TTL}"


def login_error(code):
    assert code in ("expired", "identity", "unavailable", "account", "busy")
    return f"{APP_PATH}?loginError={code}"
