"""HTTP side of the gateway: /auth/* API, WebSocket credentials, tickets, rate limits, Origin/CORS.

All of it shares port 8765 with the WebSocket server: ``SniffingConnection`` hands GET requests outside
/auth/ to websockets unchanged and serves everything else itself (websockets only parses GET).
"""
import asyncio
import base64
import collections
import contextlib
import hmac
import json
import os
import re
import secrets
import time
import ipaddress
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.server import ServerConnection

from auth_store import (ACCESS_TTL, HISTORY_RETENTION_DAYS, INVITE_DEFAULT_HOURS, INVITE_MAX_HOURS, MEMORY_MAX_CHARS,
                        MEMORY_MAX_PER_USER,
                        MEMORY_PROMPT_CHARS, MEMORY_PROMPT_ITEMS, PROMPT_MODES, PROMPT_TEST_MAX_CHARS, REFRESH_TTL, VOICEPRINT_MAX_NAME,
                        VOICEPRINT_MAX_PER_USER, AuthError, digest)
import public_usage
import calls_api
import global_settings
import metrics_history
import services
import prompt_workbench
import sso as sso_mod


def worker_line(worker):
    return getattr(worker, "reported_line", None) or "standard"
from voiceprint import ENROLL_CLIPS, VoiceprintError

TICKET_TTL = 60
CONVERSATION_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MODEL_ID = "flexislm"
REALTIME_PATH = "/v1/realtime"
REFRESH_COOKIE = "__Secure-livecode_refresh"
MAX_HEAD = 16384
MAX_BODY = 8192
VOICEPRINT_BODY = 2 * 1024 * 1024   # POST /auth/voiceprints: three ~6 s 16 kHz WAV clips, base64
PROMPT_BODY = 128 * 1024            # prompt texts: 16000 characters of Chinese is ~48 KB of UTF-8 JSON
PROMPT_BODY_PATHS = ("/auth/agent-style", "/auth/call-prompts/", "/auth/prompt-test")
STATUS_TEXT = {200: "OK", 204: "No Content", 302: "Found", 400: "Bad Request", 401: "Unauthorized",
               403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 413: "Payload Too Large",
               422: "Unprocessable Entity",
               429: "Too Many Requests", 500: "Internal Server Error", 503: "Service Unavailable"}


def ws_credentials(headers, path):
    """Exactly one credential: ?ticket=, a Bearer header, or (legacy only) ?access_token=.

    Returns (kind, value) with kind in ticket/bearer/query, or None when absent or ambiguous.
    """
    query = parse_qs(urlsplit(path).query, keep_blank_values=True)
    tickets, access = query.get("ticket", []), query.get("access_token", [])
    bearer = headers.get_all("Authorization")
    supplied = [("ticket", v) for v in tickets] + [("query", v) for v in access]
    if bearer:
        if len(bearer) != 1 or not bearer[0].startswith("Bearer "):
            return None
        supplied.append(("bearer", bearer[0][7:]))
    if len(supplied) != 1 or not supplied[0][1]:
        return None
    return supplied[0]


class TicketStore:
    """Single-use, 60 s WebSocket tickets, held in memory and keyed by digest."""

    def __init__(self, ttl=TICKET_TTL, limit=10000):
        self.ttl, self.limit, self.tickets = ttl, limit, {}

    def issue(self, user_id, credential, purpose="voice"):
        now = time.monotonic()
        if len(self.tickets) >= self.limit:
            self.tickets = {k: v for k, v in self.tickets.items() if v[2] > now}
            if len(self.tickets) >= self.limit:
                raise AuthError("rate_limited", 429)
        ticket = "lct_" + secrets.token_urlsafe(32)
        self.tickets[digest(ticket)] = (user_id, credential, now + self.ttl, purpose)
        return ticket

    def consume(self, ticket):
        entry = self.tickets.pop(digest(ticket), None)
        if entry is None or entry[2] < time.monotonic():
            raise AuthError("invalid_ticket")
        return entry[0], entry[1], entry[3]


class RateLimiter:
    """Sliding window per key."""

    def __init__(self):
        self.hits = collections.defaultdict(collections.deque)

    def allow(self, key, limit, window=60.0):
        now = time.monotonic()
        hits = self.hits[key]
        while hits and hits[0] <= now - window:
            hits.popleft()
        if len(hits) >= limit:
            return False
        hits.append(now)
        if len(self.hits) > 50000:
            for stale in [k for k, v in self.hits.items() if not v or v[-1] <= now - window]:
                del self.hits[stale]
        return True


class Response:
    def __init__(self, status, body=None, headers=None, cookies=()):
        self.status, self.headers, self.cookies = status, dict(headers or {}), list(cookies)
        if body is None:
            self.body = b""
        elif isinstance(body, (dict, list)):
            self.body = json.dumps(body, ensure_ascii=False).encode()
            self.headers.setdefault("Content-Type", "application/json")
        else:
            self.body = body if isinstance(body, bytes) else str(body).encode()
            self.headers.setdefault("Content-Type", "text/plain; charset=utf-8")

    def encode(self):
        lines = [f"HTTP/1.1 {self.status} {STATUS_TEXT.get(self.status, 'OK')}",
                 f"Content-Length: {len(self.body)}", "Connection: close", "Cache-Control: no-store",
                 "X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer"]
        lines += [f"{k}: {v}" for k, v in self.headers.items()]
        lines += [f"Set-Cookie: {c}" for c in self.cookies]
        return ("\r\n".join(lines) + "\r\n\r\n").encode() + self.body


def error(status, code, **extra):
    return Response(status, {"ok": False, "error": code, **extra})


def refresh_cookie(token):
    return f"{REFRESH_COOKIE}={token}; HttpOnly; Secure; SameSite=Strict; Path=/auth; Max-Age={REFRESH_TTL}"


def clear_refresh_cookie():
    return f"{REFRESH_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/auth; Max-Age=0"


class Request:
    def __init__(self, method, target, headers, body, ip):
        self.method, self.headers, self.body, self.ip = method, headers, body, ip
        split = urlsplit(target)
        self.path, self.query = split.path, parse_qs(split.query, keep_blank_values=True)
        self._json = None

    def header(self, name):
        return self.headers.get(name.lower())

    def json(self):
        if self._json is None:
            if not self.body:
                self._json = {}
            elif (self.header("content-type") or "").startswith("application/x-www-form-urlencoded"):
                self._json = {k: v[0] for k, v in parse_qs(self.body.decode(errors="replace")).items()}
            else:
                try:
                    self._json = json.loads(self.body)
                except ValueError:
                    raise AuthError("invalid_json", 400)
                if not isinstance(self._json, dict):
                    raise AuthError("invalid_json", 400)
        return self._json

    def bearer(self):
        value = self.header("authorization") or ""
        return value[7:] if value.startswith("Bearer ") and len(value) > 7 else None

    def cookie(self, name):
        return sso_mod.Sso.cookie_value(self.header("cookie"), name)

    def query_one(self, name):
        values = self.query.get(name, [])
        return values[0] if len(values) == 1 else ""


def hosted_sources(raw):
    """Networks a hosted-agent credential (lch1.) may come from: DUPLEX_HOSTED_AGENT_SOURCES, comma-separated IPs or
    CIDRs. Empty means unrestricted (the behaviour before 2026-11-24). On H20 the workspace containers reach the
    gateway through this host's public IP, which nginx passes on as X-Forwarded-For (overwritten, not appended)."""
    return [ipaddress.ip_network(part.strip(), strict=False) for part in (raw or "").split(",") if part.strip()]


def hosted_source_allowed(networks, remote):
    """A stolen hosted credential is useless away from the workspace network."""
    if not networks:
        return True
    try:
        address = ipaddress.ip_address(str(remote).split(",")[0].strip())
    except ValueError:
        return False
    return any(address in network for network in networks)


class AuthApi:
    def __init__(self, gateway, store, sso, log_event):
        self.gateway, self.store, self.sso, self.log = gateway, store, sso, log_event
        self.limiter = RateLimiter()
        self.tickets = TicketStore()
        self.transcript_views = {}  # (admin id, sid) -> monotonic time of the last admin.transcript.view audit row
        self.origins = {o.strip().rstrip("/") for o in os.environ.get(
            "DUPLEX_ALLOWED_ORIGINS", "https://livecode.amphiondev.com").split(",") if o.strip()}
        self.public_url = os.environ.get("DUPLEX_PUBLIC_URL", "https://livecode.amphiondev.com").rstrip("/")
        self.hosted_sources = hosted_sources(os.environ.get("DUPLEX_HOSTED_AGENT_SOURCES"))
        self.limits = {"redeem": int(os.environ.get("DUPLEX_RATE_REDEEM", "10")),
                       "refresh": int(os.environ.get("DUPLEX_RATE_REFRESH", "30")),
                       "ticket": int(os.environ.get("DUPLEX_RATE_TICKET", "60")),
                       "device": int(os.environ.get("DUPLEX_RATE_DEVICE", "10")),
                       "poll": int(os.environ.get("DUPLEX_RATE_POLL", "30")),
                       "sso": int(os.environ.get("DUPLEX_RATE_SSO", "20")),
                       "admin": int(os.environ.get("DUPLEX_RATE_ADMIN", "120")),
                       "calls": int(os.environ.get("DUPLEX_RATE_CALLS", "120")),
                       "voiceprint": int(os.environ.get("DUPLEX_RATE_VOICEPRINT", "10"))}

    # --- helpers ---------------------------------------------------------------------------
    def origin_allowed(self, origin):
        return origin is not None and origin.rstrip("/") in self.origins

    def check_origin(self, request, required=False):
        origin = request.header("origin")
        if origin is None:
            if required:
                raise AuthError("origin_required", 403)
            return
        if not self.origin_allowed(origin):
            raise AuthError("origin_not_allowed", 403)

    def setting(self, key, fallback):
        """A 全局设置 value (global_settings.py) when the gateway has them; ``fallback`` otherwise (tests' stand-ins)."""
        settings = getattr(self.gateway, "settings", None)
        return settings.get(key) if settings is not None else fallback

    def feishu_open(self):
        """飞书登录 shows and works: configured on the server and not switched off under 全局设置."""
        return self.sso.enabled and self.setting("feishu_login_enabled", True)

    def invite_open(self):
        """邀请码注册 works unless switched off under 全局设置 while 飞书登录 is open (never both doors closed)."""
        return bool(self.setting("invite_redeem_enabled", True)) or not self.feishu_open()

    def limit(self, bucket, key):
        if not self.limiter.allow((bucket, key), self.setting(f"rate_{bucket}", self.limits[bucket])):
            self.gateway.metrics.inc("auth_events", (("event", f"rate_limited_{bucket}"),))
            raise AuthError("rate_limited", 429)

    def principal(self, request, allow_keys=True):
        token = request.bearer()
        if not token:
            raise AuthError("missing_token")
        user, credential = self.store.authenticate_bearer(token)
        if not allow_keys and credential[0] != "access":
            raise AuthError("access_token_required", 403)
        if credential[0] == "hosted":
            raise AuthError("agent_only_credential", 403)
        return user, credential

    def tokens(self, user, refresh, client, cookie_refresh):
        body = {"ok": True, "access_token": self.store.sign_access(user["id"]), "token_type": "Bearer",
                "expires_in": ACCESS_TTL, "user": self.public_user(user)}
        cookies = []
        if cookie_refresh:
            cookies.append(refresh_cookie(refresh))
        else:
            body["refresh_token"] = refresh
            body["refresh_expires_in"] = REFRESH_TTL
        return Response(200, body, cookies=cookies)

    @staticmethod
    def public_user(user):
        return {k: user[k] for k in ("id", "display_name", "source", "role", "status", "max_sessions",
                                     "daily_seconds")}

    def event(self, name, **fields):
        self.gateway.metrics.inc("auth_events", (("event", name),))
        self.log("auth", action=name, **fields)

    # --- dispatch --------------------------------------------------------------------------
    async def handle(self, request):
        if request.path == '/admin/workers' or request.path.startswith('/admin/workers/'):
            registry = getattr(self.gateway, 'registry', None)
            if registry is None:
                return Response(404, {'ok': False, 'error': 'registry_disabled'})
            return await registry.handle(request, Response)
        origin = request.header("origin")
        try:
            if request.method == "OPTIONS":
                response = self.preflight(request)
            else:
                response = await self.route(request)
        except AuthError as failure:
            response = error(failure.status, failure.code, **({"key": failure.key, "reason": failure.reason}
                                                               if isinstance(failure, global_settings.SettingError) else {}))
            if failure.code in ("token_reused",):
                self.event("refresh_reuse_detected", ip=request.ip)
        except Exception as failure:  # never leak internals
            self.log("auth_error", path=request.path, error=type(failure).__name__)
            response = error(500, "internal_error")
        if origin and self.origin_allowed(origin):
            response.headers.update({"Access-Control-Allow-Origin": origin.rstrip("/"),
                                     "Access-Control-Allow-Credentials": "true", "Vary": "Origin"})
        self.log("http", method=request.method, path=self.safe_path(request.path), status=response.status,
                 remote=request.ip)
        return response

    @staticmethod
    def safe_path(path):
        if path.startswith('/demo-preview/'):
            return '/demo-preview/:ticket/'
        parts = path.split("/")
        if len(parts) > 3 and parts[1] == "auth" and parts[2] in ("keys", "sessions", "memories", "voiceprints", "calls"):
            return "/".join(parts[:3]) + "/:id"
        if len(parts) > 3 and parts[1] == "admin":
            return "/".join(parts[:3]) + "/:id" + ("/" + parts[4] if len(parts) > 4 else "")
        return path if len(path) <= 64 else path[:64]

    def preflight(self, request):
        if not self.origin_allowed(request.header("origin")):
            return error(403, "origin_not_allowed")
        return Response(204, headers={"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, PATCH",
                                      "Access-Control-Allow-Headers": "Authorization, Content-Type",
                                      "Access-Control-Max-Age": "600"})

    async def route(self, request):
        method, path = request.method, request.path
        if path == '/admin/fleet':
            if method != 'GET':
                return Response(405, {'ok': False, 'error': 'method'})
            self.limit('admin', request.ip)
            if not self.gateway.admin.matches(request.bearer() or ''):
                self.admin_principal(request)
            await self.gateway.any_ready()
            from fleet import snapshot
            return Response(200, snapshot(self.gateway))
        affinity = getattr(self.gateway, 'affinity', None)
        if affinity and (path == '/demo/session' or path == '/demo/workspaces'
                         or path.startswith(('/demo/workspaces/', '/demo-preview/'))) and any(
                getattr(w, 'harness', False) for w in self.gateway.workers):
            return await affinity.workspace_proxy(request, Response)
        if affinity and path in ('/auth/hosted', '/auth/agents') and any(
                getattr(w, 'harness', False) for w in self.gateway.workers):
            if (path == '/auth/agents' and method != 'GET') or method not in ('GET', 'POST', 'DELETE'):
                return Response(405, {'ok': False, 'error': 'method'})
            return await affinity.proxy(request, Response)
        if path.startswith("/admin/"):
            return await self.admin_route(request)
        if method == "GET" and path == "/auth/methods":
            lines = sorted({worker_line(w) for w in getattr(self.gateway, "workers", ()) if w.ready is not False})
            captions = getattr(self.gateway, "caption_asr", None)
            body = {"ok": True, "feishu": self.feishu_open(), "invite": self.invite_open(),
                    "qwen_captions": bool(captions and await captions.available()), "tts_lines": lines}
            settings = getattr(self.gateway, "settings", None)
            if settings is not None:   # 界面模板: every page, signed in or not, opens in the default theme
                body["ui_theme"] = settings.ui_theme()
            return Response(200, body)
        if method == "GET" and path == "/auth/feishu/start":
            return self.feishu_start(request)
        if method == "GET" and path == "/auth/feishu/callback":
            return await self.feishu_callback(request)
        if method in ("POST", "DELETE"):
            self.check_origin(request)
        if path == "/auth/public/visitor" and method == "POST":
            return self.public_visitor(request)
        if path == "/auth/prompt-test":
            return self.prompt_test(request)
        if path in prompt_workbench.PATHS:  # default prompts and 「服务端 Agent 提示词」 (prompt_workbench.py)
            return prompt_workbench.route(self, request, Response, lambda: error(404, "not_found"))
        if path == "/auth/hosted" or path == "/auth/hosted/archive":
            return await self.hosted_route(request)
        if path == calls_api.PATH or path.startswith(calls_api.PATH + "/"):  # 我的通话 (calls_api.py)
            return await calls_api.route(self, request, Response)
        routes = {("POST", "/auth/invite/redeem"): self.redeem, ("POST", "/auth/refresh"): self.refresh,
                  ("GET", "/v1/models"): self.models,
                  ("POST", "/auth/logout"): self.logout, ("POST", "/auth/ws-ticket"): self.ws_ticket,
                  ("GET", "/auth/me"): self.me, ("GET", "/auth/agents"): self.agents,
                  ("GET", "/auth/memories"): self.memories, ("GET", "/auth/conversations"): self.conversations, ("POST", "/auth/memories"): self.add_memory,
                  ("DELETE", "/auth/memories"): self.clear_memories, ("GET", "/auth/keys"): self.keys,
                  ("POST", "/auth/keys"): self.create_key, ("GET", "/auth/sessions"): self.sessions,
                  ("POST", "/auth/device/code"): self.device_code, ("POST", "/auth/device/token"): self.device_token,
                  ("GET", "/auth/device"): self.device_lookup, ("POST", "/auth/device/approve"): self.device_approve}
        if path == "/auth/voiceprints" or path.startswith("/auth/voiceprints/"):
            return await self.voiceprint_route(request, method, path)
        handler = routes.get((method, path))
        if handler:
            return handler(request)
        if path.startswith("/auth/conversations/") and method in ("GET", "DELETE"):
            conversation_id = path.rsplit("/", 1)[1]
            return (self.conversation if method == "GET" else self.hide_conversation)(request, conversation_id)
        if method == "DELETE" and path.startswith("/auth/memories/"):
            return self.delete_memory(request, path.rsplit("/", 1)[1])
        if method == "DELETE" and path.startswith("/auth/keys/"):
            return self.delete_key(request, path.rsplit("/", 1)[1])
        if method == "DELETE" and path.startswith("/auth/sessions/"):
            return self.delete_session(request, path.rsplit("/", 1)[1])
        if any(path == p for _, p in routes):
            return error(405, "method_not_allowed")
        return error(404, "not_found")

    # --- invite / refresh / logout -----------------------------------------------------------
    def redeem(self, request):
        self.limit("redeem", request.ip)
        if not self.invite_open():   # 全局设置 → 允许用邀请码注册
            raise AuthError("invite_disabled", 403)
        data = request.json()
        name = str(data.get("display_name") or "").strip()
        if not name or len(name) > 64:
            raise AuthError("display_name_required", 400)
        client = data.get("client", "web")
        if client not in ("web", "app", "pi"):
            raise AuthError("invalid_client", 400)
        user = self.store.redeem_invite(str(data.get("code") or ""), name, ip=request.ip)
        refresh = self.store.issue_refresh(user["id"], client, str(data.get("device_name") or client)[:64])
        self.event("invite_redeemed", user=user["id"], remote=request.ip)
        return self.tokens(user, refresh, client, cookie_refresh=client == "web")

    def refresh_token_from(self, request):
        """Body token (app / Pi) or cookie (web; then Origin must be present and allowed)."""
        data = request.json()
        if data.get("refresh_token"):
            return str(data["refresh_token"]), False
        cookie = request.cookie(REFRESH_COOKIE)
        if cookie:
            self.check_origin(request, required=True)
            return cookie, True
        raise AuthError("missing_token")

    def refresh(self, request):
        self.limit("refresh", request.ip)
        token, from_cookie = self.refresh_token_from(request)
        user, new = self.store.rotate_refresh(token, ip=request.ip)
        return self.tokens(user, new, None, cookie_refresh=from_cookie)

    def logout(self, request):
        token, from_cookie = self.refresh_token_from(request)
        family, user_id = self.store.refresh_family(token)
        if family:
            self.store.revoke_family(family, actor=user_id or "user", ip=request.ip)
        response = Response(200, {"ok": True})
        if from_cookie:
            response.cookies.append(clear_refresh_cookie())
        return response

    # --- tickets / me / keys / sessions ------------------------------------------------------
    def ws_ticket(self, request):
        token = request.bearer() or ""
        user, credential = self.store.verify_hosted(token) if token.startswith("lch1.") else self.principal(request)
        if credential[0] == "hosted" and not hosted_source_allowed(self.hosted_sources, request.ip):
            self.event("hosted_credential_wrong_source", user=user["id"], remote=request.ip)
            raise AuthError("hosted_wrong_source", 403)
        purpose = request.json().get("purpose", "voice")
        if credential[0] == "hosted" and purpose != "agent":
            raise AuthError("agent_only_credential", 403)
        if purpose not in ("voice", "agent"):
            raise AuthError("invalid_purpose", 400)
        if purpose == "agent" and credential[0] == "legacy":
            raise AuthError("agent_requires_account", 403)
        self.limit("ticket", user["id"])
        ticket = self.tickets.issue(user["id"], credential, purpose)
        self.gateway.metrics.inc("auth_events", (("event", f"ticket_{purpose}"),))
        return Response(200, {"ok": True, "ticket": ticket, "expires_in": self.tickets.ttl, "purpose": purpose})

    def memory_owner(self, request):
        user, _ = self.principal(request)
        if user["id"] == "legacy":
            raise AuthError("memories_require_account", 403)
        return user

    def prompt_test_body(self, user_id, profile):
        """GET/POST /auth/prompt-test: the rule, its limit, and whether an admin has stopped it for calls."""
        defaults = getattr(self.gateway, "prompt_defaults", None)
        delegation = bool(defaults and defaults.delegation_replace_supported(self.gateway.workers))
        return {"ok": True, "profile": profile, "max_chars": PROMPT_TEST_MAX_CHARS,
                "modes": ["append", "replace_qa"] + (["replace_delegation"] if delegation else []),
                "admin_blocked": self.store.prompt_block(user_id) is not None}

    def prompt_test(self, request):
        if not getattr(self.gateway, "prompt_tests_enabled", False):
            return error(404, "not_found")
        user, _ = self.principal(request, allow_keys=False)
        if request.method == "GET":
            return Response(200, self.prompt_test_body(user["id"], self.store.prompt_test(user["id"])))
        if request.method not in ("POST", "DELETE"):
            return error(405, "method_not_allowed")
        self.check_origin(request, required=True)
        text = None
        mode = "append"
        apply = None
        if request.method == "POST":
            body = request.json()
            mode = body.get("prompt_mode", "append")
            if mode not in PROMPT_MODES:
                raise AuthError("invalid_prompt_mode", 400)
            if mode not in self.prompt_test_body(user["id"], None)["modes"]:  # the model does not take it yet
                raise AuthError("prompt_mode_unavailable", 409)
            apply = body.get("apply_to_calls")  # absent (the prompt lab): keep the account's current switch
            if apply is not None and not isinstance(apply, bool):
                raise AuthError("invalid_apply_to_calls", 400)
            text = body.get("instructions")
            if not isinstance(text, str) or not text.strip():
                raise AuthError("text_required", 400)
            text = text.strip()
            if len(text) > PROMPT_TEST_MAX_CHARS:
                raise AuthError("text_too_long", 400)
            if any(0xD800 <= ord(char) <= 0xDFFF for char in text) or "\0" in text:
                raise AuthError("invalid_prompt_text", 400)
        profile = self.store.save_prompt_test(user["id"], text, request.ip, prompt_mode=mode, apply_to_calls=apply)
        return Response(200, self.prompt_test_body(user["id"], profile))

    def memories(self, request):
        user = self.memory_owner(request)
        return Response(200, {"ok": True, "memories": self.store.list_memories(user["id"]),
                              "limit": MEMORY_MAX_PER_USER, "max_chars": MEMORY_MAX_CHARS,
                              "prompt_budget_chars": MEMORY_PROMPT_CHARS, "prompt_max_items": MEMORY_PROMPT_ITEMS})

    def add_memory(self, request):
        user = self.memory_owner(request)
        text = request.json().get("text")
        if not isinstance(text, str) or not text.strip():
            raise AuthError("text_required", 400)
        if len(text.strip()) > MEMORY_MAX_CHARS:
            raise AuthError("text_too_long", 400)
        memory, created = self.store.add_memory(user["id"], text, source="user", ip=request.ip)
        return Response(200, {"ok": True, "memory": memory, "created": created})

    def delete_memory(self, request, memory_id):
        user = self.memory_owner(request)
        if not memory_id.isdigit() or not self.store.delete_memory(user["id"], int(memory_id), ip=request.ip):
            raise AuthError("not_found", 404)
        return Response(200, {"ok": True})

    def clear_memories(self, request):
        user = self.memory_owner(request)
        return Response(200, {"ok": True, "deleted": self.store.clear_memories(user["id"], ip=request.ip)})

    # --- conversation history (HISTORY-20261117.md): only the caller's own calls ------------------------------
    def conversations(self, request):
        user = self.memory_owner(request)
        try:
            offset = max(0, int(request.query_one("offset") or 0))
            limit = min(50, max(1, int(request.query_one("limit") or 20)))
        except ValueError:
            raise AuthError("invalid_page", 400)
        items, total = self.store.list_conversations(user["id"], offset, limit)
        return Response(200, {"ok": True, "conversations": items, "total": total, "offset": offset,
                              "retention_days": HISTORY_RETENTION_DAYS})

    def conversation(self, request, conversation_id):
        user = self.memory_owner(request)
        found = CONVERSATION_ID.match(conversation_id) and self.store.get_conversation(user["id"], conversation_id)
        if not found:
            raise AuthError("not_found", 404)
        return Response(200, {"ok": True, "conversation": found})

    def hide_conversation(self, request, conversation_id):
        user = self.memory_owner(request)
        if not CONVERSATION_ID.match(conversation_id) or \
                not self.store.hide_conversation(user["id"], conversation_id, ip=request.ip):
            raise AuthError("not_found", 404)
        return Response(200, {"ok": True})

    # --- voiceprints (labs: target-speaker captions, voiceprint.py) -------------------------------------------
    async def voiceprint_route(self, request, method, path):
        user = self.memory_owner(request)
        tsasr = self.gateway.tsasr
        if method == "GET" and path == "/auth/voiceprints":
            return Response(200, {"ok": True, "available": tsasr.enabled, "max": VOICEPRINT_MAX_PER_USER,
                                  "voiceprints": self.store.list_voiceprints(user["id"])})
        if not tsasr.enabled:
            raise AuthError("voiceprint_unavailable", 503)
        if method == "POST" and path == "/auth/voiceprints":
            return await self.add_voiceprint(request, user, tsasr)
        if method == "DELETE" and path.count("/") == 3:
            enrollment = self.store.voiceprint_enrollment(user["id"], path.rsplit("/", 1)[1])
            if enrollment is None:
                raise AuthError("not_found", 404)
            try:
                await tsasr.delete(enrollment)
            except VoiceprintError as failure:
                raise AuthError(failure.code, failure.status)
            self.store.delete_voiceprint(user["id"], path.rsplit("/", 1)[1], ip=request.ip)
            return Response(200, {"ok": True})
        return error(405 if path == "/auth/voiceprints" else 404,
                     "method_not_allowed" if path == "/auth/voiceprints" else "not_found")

    async def add_voiceprint(self, request, user, tsasr):
        self.limit("voiceprint", user["id"])
        data = request.json()
        name = str(data.get("name") or "").strip()
        if not name or len(name) > VOICEPRINT_MAX_NAME:
            raise AuthError("name_required", 400)
        clips = data.get("clips")
        if not isinstance(clips, list) or len(clips) != ENROLL_CLIPS:
            raise AuthError("clips_required", 400)
        try:
            clips = [base64.b64decode(c, validate=True) for c in clips if isinstance(c, str)]
        except ValueError:
            raise AuthError("clips_required", 400)
        if len(clips) != ENROLL_CLIPS or not all(c.startswith(b"RIFF") for c in clips):
            raise AuthError("clips_required", 400)
        if self.store.voiceprint_count(user["id"]) >= VOICEPRINT_MAX_PER_USER:
            raise AuthError("voiceprint_limit", 409)
        try:
            enrollment = await tsasr.enroll(f"livecode-{user['id']}"[:64], clips)
        except VoiceprintError as failure:
            self.event("voiceprint_rejected", user=user["id"], reason=failure.code)
            return error(failure.status, failure.code, audio_index=failure.audio_index)
        voiceprint = self.store.add_voiceprint(user["id"], name, enrollment, ip=request.ip)
        self.event("voiceprint_added", user=user["id"])
        return Response(200, {"ok": True, "voiceprint": voiceprint})

    def public_visitor(self, request):
        """Service-key-only provisioning. Visitor access tokens never go to the public browser."""
        parent, credential = self.principal(request)
        allowed = os.environ.get("DUPLEX_PUBLIC_SERVICE_USER", "")
        if not allowed or parent["id"] != allowed or credential[0] != "key":
            raise AuthError("public_service_required", 403)
        visitor = request.json().get("visitor_id", "")
        if not isinstance(visitor, str) or not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", visitor):
            raise AuthError("invalid_visitor", 400)
        user_id = "public-" + digest(parent["id"] + ":" + visitor)[:40]
        user = self.store.get_user(user_id)
        if user is None:
            self.limit("calls", parent["id"])
            user = self.store.create_user(user_id, "Public visitor", source="public", max_sessions=1,
                                          actor=parent["id"], ip=request.ip)
        if user["status"] != "active":
            raise AuthError("account_disabled", 403)
        return Response(200, {"ok": True, "access_token": self.store.sign_access(user_id),
                              "expires_in": ACCESS_TTL, "user_id": user_id})

    def agents(self, request):
        user, _ = self.principal(request)
        return Response(200, {"ok": True, "agents": self.gateway.agents.list_for(user["id"])})

    async def hosted_route(self, request):
        user, _ = self.principal(request)
        if user["id"] == "legacy":
            raise AuthError("hosted_requires_account", 403)
        hosted = self.gateway.hosted
        if request.path.endswith("/archive"):
            if request.method != "GET":
                return error(405, "method_not_allowed")
            content = await hosted.archive(user["id"])
            return Response(200, content, headers={"Content-Type": "application/zip",
                            "Content-Disposition": 'attachment; filename="livecode-workspace.zip"'})
        if request.method == "GET":
            result = await hosted.status(user["id"])
        elif request.method == "POST":
            self.limit("device", user["id"])
            result = await hosted.start(user["id"])
        elif request.method == "DELETE":
            result = await hosted.stop(user["id"])
        else:
            return error(405, "method_not_allowed")
        return Response(200, {"ok": True, **result})

    def me(self, request):
        user, _ = self.principal(request)
        return Response(200, {"ok": True, "user": self.public_user(user),
                              "active_sessions": self.gateway.user_active.get(user["id"], 0),
                              "used_seconds_today": round(self.store.used_seconds(user["id"]))})

    def keys(self, request):
        user, _ = self.principal(request, allow_keys=False)
        return Response(200, {"ok": True, "keys": self.store.list_keys(user["id"])})

    def models(self, request):
        self.check_origin(request)
        self.principal(request)
        ws_url = self.public_url.replace("https://", "wss://").replace("http://", "ws://") + REALTIME_PATH
        return Response(200, {"object": "list", "base_url": self.public_url + "/v1", "data": [{
            "id": MODEL_ID, "object": "model", "owned_by": "amphion", "protocol": "flexislm.realtime.v1",
            "capabilities": ["realtime_audio"], "endpoint": ws_url + "?model=" + MODEL_ID,
            "input_audio": {"encoding": "pcm_s16le", "sample_rate": 16000, "channels": 1},
            "output_audio": {"encoding": "pcm_s16le", "sample_rate": 48000, "channels": 1},
        }]})

    def create_key(self, request):
        user, _ = self.principal(request, allow_keys=False)
        data = request.json()
        days = data.get("expires_days", 90)
        if type(days) is not int or not 1 <= days <= 365:
            raise AuthError("invalid_expires_days", 400)
        name = data.get("name", "key")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 64:
            raise AuthError("invalid_key_name", 400)
        key_id, key = self.store.create_key(user["id"], name.strip(), days,
                                            actor=user["id"], ip=request.ip)
        self.event("key_created", user=user["id"])
        return Response(200, {"ok": True, "id": key_id, "key": key, "expires_days": days})

    def delete_key(self, request, key_id):
        user, _ = self.principal(request, allow_keys=False)
        if not self.store.revoke_key(key_id, user["id"], actor=user["id"], ip=request.ip):
            raise AuthError("not_found", 404)
        return Response(200, {"ok": True})

    def sessions(self, request):
        user, _ = self.principal(request, allow_keys=False)
        return Response(200, {"ok": True, "devices": self.store.list_families(user["id"])})

    def delete_session(self, request, family):
        user, _ = self.principal(request, allow_keys=False)
        if not self.store.revoke_family(family, user["id"], actor=user["id"], ip=request.ip):
            raise AuthError("not_found", 404)
        return Response(200, {"ok": True})

    # --- device authorization (RFC 8628) -------------------------------------------------------
    def device_code(self, request):
        self.limit("device", request.ip)
        result = self.store.create_device_code(str(request.json().get("client_name") or "pi"), ip=request.ip)
        result["verification_uri"] = f"{self.public_url}/app/device"
        result["verification_uri_complete"] = f"{self.public_url}/app/device?code={result['user_code']}"
        return Response(200, {"ok": True, **result})

    def device_token(self, request):
        self.limit("poll", request.ip)
        user, refresh = self.store.poll_device(request.json().get("device_code"), ip=request.ip)
        self.event("device_authorized", user=user["id"])
        return self.tokens(user, refresh, "pi", cookie_refresh=False)

    def device_lookup(self, request):
        user, _ = self.principal(request, allow_keys=False)
        row = self.store.lookup_user_code(request.query_one("user_code"))
        return Response(200, {"ok": True, "user_code": row["user_code"], "client_name": row["client_name"],
                              "expires_in": max(0, int(row["expires"] - time.time()))})

    def device_approve(self, request):
        user, _ = self.principal(request, allow_keys=False)
        data = request.json()
        self.store.decide_device(str(data.get("user_code") or ""), user["id"], data.get("approve", True) is True,
                                 ip=request.ip)
        return Response(200, {"ok": True})

    # --- shared Feishu SSO -------------------------------------------------------------------
    def redirect(self, target, cookies=()):
        return Response(302, headers={"Location": target}, cookies=[sso_mod.clear_state_cookie(), *cookies])

    def feishu_start(self, request):
        if not self.feishu_open():
            return self.redirect(sso_mod.login_error("unavailable"))
        self.limit("sso", request.ip)
        state = self.sso.issue()
        if state is None:
            return self.redirect(sso_mod.login_error("busy"))
        return Response(302, headers={"Location": self.sso.authorize_url(state, request.header("host"))},
                        cookies=[sso_mod.state_cookie(state)])

    async def feishu_callback(self, request):
        if not self.feishu_open():
            return self.redirect(sso_mod.login_error("unavailable"))
        if not self.sso.consume(request.query_one("state"), request.header("cookie")):
            self.event("sso_failed", reason="expired", remote=request.ip)
            return self.redirect(sso_mod.login_error("expired"))
        try:
            subject, tenant, name = await asyncio.to_thread(self.sso.verify, request.query_one("token"))
        except ValueError:
            self.event("sso_failed", reason="identity", remote=request.ip)
            return self.redirect(sso_mod.login_error("identity"))
        try:
            user = self.feishu_account(subject, tenant, name, request.ip)
            refresh = self.store.issue_refresh(user["id"], "web", "feishu")
        except Exception as failure:  # storage errors are not exposed
            self.log("auth_error", path=request.path, error=type(failure).__name__)
            return self.redirect(sso_mod.login_error("account"))
        if user is None:
            return self.redirect(sso_mod.login_error("account"))
        self.event("sso_login", user=user["id"], remote=request.ip)
        return self.redirect(sso_mod.APP_PATH, [refresh_cookie(refresh)])

    def feishu_account(self, subject, tenant, name, ip):
        """Bind on (tenant, user_id) only; auto-provision unless LIVECODE_SSO_AUTO_APPROVE=false."""
        external = f"feishu:{tenant}:{subject}"
        user_id = self.sso.local_user_id(tenant, subject)
        user = self.store.get_user(user_id)
        if user is None:
            auto = self.setting("feishu_auto_approve", os.environ.get("LIVECODE_SSO_AUTO_APPROVE", "true").lower()
                                not in ("0", "false", "no"))
            user = self.store.create_user(user_id, name or "飞书用户", source="feishu",
                                          status="active" if auto else "pending", external_id=external,
                                          actor=user_id, ip=ip)
        if user["source"] != "feishu" or not hmac.compare_digest(user.get("external_id") or "", external):
            return None
        return user if user["status"] == "active" else None


class SniffingConnection(ServerConnection):
    """Routes non-WebSocket HTTP (any /auth/ path, or any non-GET) to AuthApi on the same port."""

    api = None  # set by the gateway

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._mode, self._buffer = None, bytearray()

    def data_received(self, data):
        if self._mode == "ws":
            return super().data_received(data)
        if self._mode == "done":
            return None
        self._buffer += data
        end = self._buffer.find(b"\r\n\r\n")
        if end < 0:
            if len(self._buffer) > MAX_HEAD:
                self._finish(error(413, "request_too_large"))
            return None
        if self._mode is None:
            line = bytes(self._buffer[:self._buffer.find(b"\r\n")]).split(b" ")
            target = line[1] if len(line) > 1 else b""
            if (line[0] == b"GET" and target.split(b"?", 1)[0] != b"/v1/models"
                    and not target.startswith((b"/auth/", b"/auth?", b"/admin/", b"/demo/", b"/demo-preview/"))):
                self._mode = "ws"
                buffered, self._buffer = bytes(self._buffer), None
                return super().data_received(buffered)
            self._mode = "http"
        head = bytes(self._buffer[:end]).decode("latin-1")
        lines = head.split("\r\n")
        try:
            method, target, _ = lines[0].split(" ", 2)
            headers = {}
            for line in lines[1:]:
                name, _, value = line.partition(":")
                headers[name.strip().lower()] = value.strip()
            length = int(headers.get("content-length", "0"))
        except ValueError:
            return self._finish(error(400, "bad_request"))
        path = target.split("?", 1)[0]
        limit = VOICEPRINT_BODY if method == "POST" and path == "/auth/voiceprints" \
            else PROMPT_BODY if method == "POST" and path.startswith(PROMPT_BODY_PATHS) else MAX_BODY
        if length > limit or "chunked" in headers.get("transfer-encoding", "").lower():
            return self._finish(error(413, "request_too_large"))
        body = bytes(self._buffer[end + 4:])
        if len(body) < length:
            return None
        self._mode = "done"
        ip = headers.get("x-forwarded-for") or (self.transport.get_extra_info("peername") or ("?",))[0]
        request = Request(method, target, headers, body[:length], ip)
        asyncio.get_running_loop().create_task(self._serve(request))
        return None

    async def _serve(self, request):
        self._finish(await self.api.handle(request))

    def _finish(self, response):
        self._mode = "done"
        if not self.transport.is_closing():
            self.transport.write(response.encode())
            self.transport.close()


ADMIN_USER_FIELDS = ("id", "display_name", "source", "status", "role", "max_sessions", "daily_seconds", "created",
                     "disabled_until")
DISABLE_MAX_MINUTES = 30 * 24 * 60


def page_args(request, default=50, maximum=200):
    try:
        offset = max(0, int(request.query_one("offset") or 0))
        limit = min(maximum, max(1, int(request.query_one("limit") or default)))
    except ValueError:
        raise AuthError("invalid_paging", 400)
    return offset, limit


def int_field(data, name, low, high, required=False):
    if name not in data or data[name] is None:
        if required:
            raise AuthError(f"{name}_required", 400)
        return None
    value = data[name]
    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
        raise AuthError(f"invalid_{name}", 400)
    return value


def _admin_methods():
    """Admin API, mixed into AuthApi below (kept separate for readability)."""

    def admin_principal(self, request):
        token = request.bearer()
        if not token:
            raise AuthError("missing_token")
        if not token.startswith("lcv1."):
            raise AuthError("access_token_required", 403)
        user, _ = self.store.authenticate_bearer(token)
        if user["role"] != "admin":
            self.store.audit(user["id"], "admin.denied", None, request.ip, path=self.safe_path(request.path))
            raise AuthError("not_admin", 403)
        return user

    async def admin_route(self, request):
        self.limit("admin", request.ip)
        if request.method in ("POST", "PUT", "DELETE", "PATCH"):
            self.check_origin(request)
        admin = self.admin_principal(request)
        parts = [p for p in request.path.split("/") if p][1:]  # after "admin"
        method = request.method
        if parts in (["public-usage"], ["public-history"]) and method == "GET":
            return await self.admin_public_usage(request, admin, history=parts == ["public-history"])
        if parts == ["users"] and method == "GET":
            return self.admin_users(request, admin)
        if len(parts) == 3 and parts[0] == "users" and parts[2] == "system-prompt" and method == "GET":
            return self.admin_system_prompt(request, admin, parts[1])
        if len(parts) == 3 and parts[0] == "users" and method == "POST":
            return self.admin_user_action(request, admin, parts[1], parts[2])
        if parts == ["invites"] and method == "GET":
            return self.admin_invites(request, admin)
        if parts == ["invites"] and method == "POST":
            return self.admin_create_invite(request, admin)
        if len(parts) == 3 and parts[0] == "invites" and parts[2] == "revoke" and method == "POST":
            return self.admin_revoke_invite(request, admin, parts[1])
        if len(parts) == 3 and parts[0] == "invites" and parts[2] == "delete" and method == "POST":
            return self.admin_delete_invite(request, admin, parts[1])
        if parts == ["sessions"] and method == "GET":
            return self.admin_sessions(request, admin)
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "disconnect" and method == "POST":
            return self.admin_disconnect(request, admin, parts[1])
        if len(parts) == 3 and parts[0] == "agents" and parts[2] == "disconnect" and method == "POST":
            return await self.admin_agent_disconnect(request, admin, parts[1])
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "transcript" and method == "GET":
            return self.admin_transcript(request, admin, parts[1])
        if parts == ["audit"] and method == "GET":
            return self.admin_audit(request, admin)
        if parts == ["status"] and method == "GET":
            self.admin_audit_call(admin, request, "admin.status")
            return Response(200, {"ok": True, "status": self.gateway.status(),
                                  "features": {"calls": self.calls_index().enabled, "public_usage": bool(os.environ.get("DUPLEX_PUBLIC_USAGE_FILE"))}})
        if parts == ["services"] and method == "GET":   # 模型与服务 (services.py)
            self.admin_audit_call(admin, request, "admin.services")
            return Response(200, await services.view(self))
        if parts == ["metrics"] and method == "GET":   # 趋势图历史 (metrics_history.py)
            return await metrics_history.route(self, request, admin, Response, AuthError)
        if parts == ["calls"] and method == "GET":
            return await self.admin_calls(request, admin)
        if len(parts) == 2 and parts[0] == "calls" and method == "GET":
            return await self.admin_call(request, admin, parts[1])
        if parts[:1] == ["settings"]:   # 全局设置 (global_settings.py)
            return global_settings.route(self, request, admin, parts, Response, page_args)
        if parts == ["model"] and method == "GET":
            result = await self.admin_model(request, admin)
            return Response(200, {"ok": True, **result})
        if parts == ["model"] and method == "POST":
            result = await self.admin_model(request, admin)
            return Response(200, {"ok": True, **result})
        raise AuthError("not_found", 404)

    async def admin_public_usage(self, request, admin, history=False):
        path = os.environ.get("DUPLEX_PUBLIC_USAGE_FILE", "")
        if not path:
            raise AuthError("not_found", 404)
        offset, limit = page_args(request, 50, 200)
        query = request.query
        get = lambda name: str(query.get(name, [""])[0])[:200]
        self.admin_audit_call(admin, request, "admin.public_history.view" if history else "admin.public_usage.view")
        try:
            data = await asyncio.to_thread(public_usage.report, path, history, get("visitor"), get("session"), get("scene"), offset, limit)
        except (OSError, ValueError, TypeError):
            raise AuthError("public_usage_unavailable", 503)
        return Response(200, data)

    def admin_audit_call(self, admin, request, action, target=None, **detail):
        self.store.audit(admin["id"], action, target, request.ip, **detail)

    async def admin_model(self, request, admin):
        hosted = self.gateway.hosted
        if request.method == "GET":
            result = await hosted.model()
            self.admin_audit_call(admin, request, "admin.model.view", profile=result.get("current"))
            return result
        data = request.json()
        profile = data.get("profile")
        if not isinstance(profile, str) or not profile:
            raise AuthError("invalid_model_profile", 400)
        result = await hosted.model(profile)
        self.admin_audit_call(admin, request, "admin.model.update", profile=profile)
        return result

    def admin_user_view(self, user, counts):
        view = {k: user[k] for k in ADMIN_USER_FIELDS}
        view["daily_minutes"] = user["daily_seconds"] // 60
        view["active_sessions"] = self.gateway.user_active.get(user["id"], 0)
        view["used_seconds_today"] = round(self.store.used_seconds(user["id"]))
        view["active_keys"] = counts.get(user["id"], {}).get("keys", 0)
        view["active_devices"] = counts.get(user["id"], {}).get("devices", 0)
        if getattr(self.gateway, "prompt_tests_enabled", False):
            view["system_prompt"] = counts.get(user["id"], {}).get("system_prompt") or \
                self.store.prompt_summaries([user["id"]])[user["id"]]
        return view

    def admin_system_prompt_view(self, user_id):
        profile = self.store.prompt_test(user_id)
        block = self.store.prompt_block(user_id)
        return {"ok": True, "user_id": user_id, "max_chars": PROMPT_TEST_MAX_CHARS,
                "profile": profile and {k: profile[k] for k in ("instructions", "prompt_mode", "apply_to_calls")},
                "blocked": block is not None, "blocked_at": block and block["blocked"],
                "blocked_by": block and block["actor"],
                "call_prompts": self.store.call_prompts(user_id),   # 设置 → 通话提示词, what calls carry
                "agent_style": (self.store.agent_style(user_id) or {}).get("text")}  # 「服务端 Agent 提示词」, same 停用

    def admin_system_prompt(self, request, admin, user_id):
        """GET /admin/users/{id}/system-prompt: the account's rule text, for review; every read is audited."""
        if not getattr(self.gateway, "prompt_tests_enabled", False):
            raise AuthError("not_found", 404)
        if self.store.get_user(user_id) is None:
            raise AuthError("not_found", 404)
        body = self.admin_system_prompt_view(user_id)
        self.admin_audit_call(admin, request, "admin.system_prompt.view", user_id)
        return Response(200, body)

    def admin_users(self, request, admin):
        offset, limit = page_args(request)
        status, role = request.query_one("status") or None, request.query_one("role") or None
        if status not in (None, "pending", "active", "disabled") or role not in (None, "user", "admin"):
            raise AuthError("invalid_filter", 400)
        query = request.query_one("q")[:64]
        total, users = self.store.search_users(query, status, role, offset, limit)
        counts = self.store.credential_counts([u["id"] for u in users])
        if getattr(self.gateway, "prompt_tests_enabled", False):
            for uid, summary in self.store.prompt_summaries([u["id"] for u in users]).items():
                counts.setdefault(uid, {})["system_prompt"] = summary
        self.admin_audit_call(admin, request, "admin.users.list", q=query or None, offset=offset)
        return Response(200, {"ok": True, "total": total, "offset": offset, "limit": limit,
                              "users": [self.admin_user_view(u, counts) for u in users]})

    def admin_guard(self, admin, target, demote_or_disable):
        """No self-demotion/disable, and at least one active admin must remain."""
        if not demote_or_disable:
            return
        if target["id"] == admin["id"]:
            raise AuthError("cannot_modify_self", 403)
        if target["role"] == "admin" and target["status"] == "active":
            if [a for a in self.store.active_admins() if a != target["id"]] == []:
                raise AuthError("last_admin", 403)

    def admin_user_action(self, request, admin, user_id, action):
        target = self.store.get_user(user_id)
        if target is None:
            raise AuthError("not_found", 404)
        data = request.json()
        if action == "approve":
            if target["status"] != "pending":
                raise AuthError("not_pending", 409)
            self.store.update_user(user_id, actor=admin["id"], ip=request.ip, status="active")
        elif action in ("disable", "enable"):
            self.admin_guard(admin, target, action == "disable")
            # disable {"minutes": N} is temporary: the account comes back by itself (release_expired_disables).
            minutes = int_field(data, "minutes", 1, DISABLE_MAX_MINUTES) if action == "disable" else None
            self.store.update_user(user_id, actor=admin["id"], ip=request.ip,
                                   status="disabled" if action == "disable" else "active",
                                   disabled_until=time.time() + minutes * 60 if minutes else 0)
            if action == "disable":
                self.gateway.revoke_stale()
        elif action == "logout":
            revoked = self.store.logout_everywhere(user_id, actor=admin["id"], ip=request.ip)
            self.gateway.revoke_stale()
            return Response(200, {"ok": True, "refresh_tokens_revoked": revoked,
                                  "user": self.admin_user_view(self.store.get_user(user_id), {})})
        elif action == "limits":
            fields = {}
            sessions = int_field(data, "max_sessions", 0, 1000)
            minutes = int_field(data, "daily_minutes", 0, 24 * 60)
            if sessions is not None:
                fields["max_sessions"] = sessions
            if minutes is not None:
                fields["daily_seconds"] = minutes * 60
            if not fields:
                raise AuthError("nothing_to_update", 400)
            self.store.update_user(user_id, actor=admin["id"], ip=request.ip, **fields)
        elif action in ("system-prompt-block", "system-prompt-restore"):
            if not getattr(self.gateway, "prompt_tests_enabled", False):
                raise AuthError("not_found", 404)
            self.store.set_prompt_block(user_id, action == "system-prompt-block", actor=admin["id"], ip=request.ip)
            user = self.store.get_user(user_id)
            return Response(200, {"ok": True, "user": self.admin_user_view(user, self.store.credential_counts([user_id])),
                                  "system_prompt": self.admin_system_prompt_view(user_id)})
        elif action == "role":
            role = data.get("role")
            if role not in ("user", "admin"):
                raise AuthError("invalid_role", 400)
            self.admin_guard(admin, target, role == "user")
            if role == "user" and self.store.is_super_admin(target) and not self.store.is_super_admin(admin):
                raise AuthError("super_admin_required", 403)   # only a super admin (or the CLI) demotes one
            self.store.update_user(user_id, actor=admin["id"], ip=request.ip, role=role)
        else:
            raise AuthError("not_found", 404)
        user = self.store.get_user(user_id)
        return Response(200, {"ok": True, "user": self.admin_user_view(user, self.store.credential_counts([user_id]))})

    def admin_invite_view(self, invite):
        view = dict(invite)
        view["daily_minutes"] = invite["daily_seconds"] // 60
        now = time.time()
        view["state"] = ("revoked" if invite["revoked"] else "expired" if invite["expires"] < now
                         else "used_up" if invite["uses"] >= invite["max_uses"] else "active")
        return view

    def admin_invites(self, request, admin):
        offset, limit = page_args(request)
        state = request.query_one("state") or "all"
        if state not in ("all", "active", "revoked", "expired", "used_up"):
            raise AuthError("invalid_filter", 400)
        total, invites = self.store.invite_page(None if state == "all" else state, offset, limit)
        self.admin_audit_call(admin, request, "admin.invites.list", offset=offset, state=state)
        return Response(200, {"ok": True, "total": total, "offset": offset, "limit": limit,
                              "state": state, "invites": [self.admin_invite_view(i) for i in invites]})

    def admin_create_invite(self, request, admin):
        data = request.json()
        label = str(data.get("label") or "").strip()[:64]
        if not label:
            raise AuthError("label_required", 400)
        hours = data.get("expires_hours", INVITE_DEFAULT_HOURS)
        if not isinstance(hours, (int, float)) or isinstance(hours, bool) or not 0 < hours <= INVITE_MAX_HOURS:
            raise AuthError("invalid_expires_hours", 400)
        uses = int_field(data, "max_uses", 1, 1000) or 1
        sessions = int_field(data, "max_sessions", 0, 1000)
        minutes = int_field(data, "daily_minutes", 0, 24 * 60) or 0
        invite_id, code = self.store.create_invite(label, hours, uses, 1 if sessions is None else sessions,
                                                   minutes * 60, actor=admin["id"])
        invite = next(i for i in self.store.list_invites() if i["id"] == invite_id)
        self.event("admin_invite_created", user=admin["id"])
        return Response(200, {"ok": True, "invite": self.admin_invite_view(invite), "code": code})

    def admin_revoke_invite(self, request, admin, invite_id):
        if not self.store.revoke_invite(invite_id, actor=admin["id"]):
            raise AuthError("not_found", 404)
        invite = next(i for i in self.store.list_invites() if i["id"] == invite_id)
        return Response(200, {"ok": True, "invite": self.admin_invite_view(invite)})

    def admin_delete_invite(self, request, admin, invite_id):
        invite = self.store.get_invite(invite_id)
        if invite is None or invite.get("deleted") is not None:
            raise AuthError("not_found", 404)
        now = time.time()
        state = ("revoked" if invite["revoked"] else "expired" if invite["expires"] < now
                 else "used_up" if invite["uses"] >= invite["max_uses"] else "active")
        if state == "active":
            raise AuthError("invite_active", 409)
        if not self.store.delete_invite(invite_id, actor=admin["id"]):
            raise AuthError("not_found", 404)
        return Response(200, {"ok": True, "deleted": True, "invite_id": invite_id})

    def admin_sessions(self, request, admin):
        """Live sessions (with who / client / mode / speaking from the monitor), the queue, and recently ended
        sessions whose text the monitor still holds. Reading this list is audited; it carries no conversation text."""
        status = self.gateway.status()
        self.admin_audit_call(admin, request, "admin.sessions.list")
        monitor, users = self.gateway.monitor, {}

        def who(user_id):
            if user_id not in users:
                user = self.store.get_user(user_id) or {}
                users[user_id] = {"name": user.get("display_name") or user_id, "source": user.get("source")}
            return users[user_id]

        by_user, sessions = {}, []
        for session in status["sessions"]:
            by_user.setdefault(session["user"], []).append(session["sid"])
            live = monitor.live.get(session["sid"])
            gateway_session = self.gateway.sessions.get(session["sid"])
            extra = live.summary() if live is not None else {
                "client": getattr(gateway_session, "client", None), "mode": getattr(gateway_session, "mode", None) or "qa"}
            sessions.append({**session, **extra, **who(session["user"])})
        recent = [{**t.summary(), **who(t.user)} for t in monitor.ended()]
        queue = [{**q, **who(q["user"])} for q in status["queue"]]
        # Coding agents connected right now: each account's 服务端 DSH workspace and its own computers.
        now, agents = time.time(), []
        for (user_id, agent_id), conn in sorted(self.gateway.agents.online.items(), key=lambda kv: kv[1].connected):
            info = self.gateway.agents.seen.get((user_id, agent_id), {})
            agents.append({"user": user_id, "agent_id": agent_id, "agent_name": conn.name,
                           "kind": info.get("kind", "computer"), "busy": conn.link is not None,
                           "connected_s": round(now - conn.connected), "remote": conn.remote, **who(user_id)})
        return Response(200, {"ok": True, "workers": status["workers"], "sessions": sessions, "queue": queue,
                              "agents": agents, "by_user": by_user, "recent": recent, "monitor": monitor.config()})

    async def admin_agent_disconnect(self, request, admin, agent_id):
        """POST /admin/agents/{agent_id}/disconnect {"user": id}: close that coding agent's connection. A 服务端 DSH
        workspace is stopped too (its files stay), or it would reconnect at once; to keep anyone out, disable the user."""
        user_id = request.json().get("user")
        conn = self.gateway.agents.online.get((user_id, agent_id))
        if conn is None:
            raise AuthError("not_found", 404)
        server = self.gateway.agents.seen.get((user_id, agent_id), {}).get("kind") == "server"
        if server and getattr(self.gateway, "hosted", None) is not None and self.gateway.hosted.enabled:
            with contextlib.suppress(Exception):
                await self.gateway.hosted.stop(user_id)
        conn.closed = True
        with contextlib.suppress(Exception):
            await conn.ws.close(1008, "admin_disconnect")
        self.admin_audit_call(admin, request, "admin.agent.disconnect", user_id, agent_id=agent_id, server=server)
        return Response(200, {"ok": True, "user": user_id, "agent_id": agent_id, "workspace_stopped": server})

    def admin_transcript(self, request, admin, sid):
        """GET /admin/sessions/{sid}/transcript?after=<seq>: entries newer than ``after`` (0 = from the start).
        Opening a transcript (after=0), and every 10 minutes of polling one, writes an admin.transcript.view audit row."""
        monitor = self.gateway.monitor
        if not monitor.enabled:
            raise AuthError("monitor_disabled", 404)
        try:
            transcript = monitor.get(int(sid))
            after = max(0, int(request.query_one("after") or 0))
        except ValueError:
            raise AuthError("not_found", 404)
        if transcript is None:
            raise AuthError("not_found", 404)
        now, key = time.monotonic(), (admin["id"], transcript.sid)
        if after == 0 or now - self.transcript_views.get(key, -1e9) > 600:
            self.transcript_views[key] = now
            if len(self.transcript_views) > 4096:
                self.transcript_views.clear()
                self.transcript_views[key] = now
            self.admin_audit_call(admin, request, "admin.transcript.view", transcript.user, sid=transcript.sid,
                                  live=transcript.ended is None)
        user = self.store.get_user(transcript.user) or {}
        summary = {**transcript.summary(), "name": user.get("display_name") or transcript.user,
                   "source": user.get("source")}
        entries = transcript.since(after)
        return Response(200, {"ok": True, "session": summary, "entries": entries,
                              "last_seq": transcript.seq, "first_seq": transcript.entries[0][0]["seq"] if transcript.entries else None,
                              "dropped": transcript.dropped, "keep_seconds": monitor.keep_seconds})

    def admin_disconnect(self, request, admin, sid):
        try:
            session = self.gateway.disconnect(int(sid))
        except ValueError:
            session = None
        if session is None:
            raise AuthError("not_found", 404)
        self.admin_audit_call(admin, request, "admin.session.disconnect", session.user, sid=session.id)
        return Response(200, {"ok": True, "sid": session.id, "user": session.user})

    # ------------------------------------------------------------------ 通话 (call_analysis.py)
    def calls_index(self):
        """The recorded-calls index over DUPLEX_RECORD_DIR (the CallLog root); disabled while recording is off."""
        from call_analysis import CallIndex
        index = getattr(self, "_call_index", None)
        if index is None:
            index = self._call_index = CallIndex(getattr(getattr(self.gateway, "calls", None), "root", None))
        return index

    def call_user_name(self, user_id, names):
        if not user_id:
            return None
        if user_id not in names:
            names[user_id] = (self.store.get_user(user_id) or {}).get("display_name") or user_id
        return names[user_id]

    async def admin_calls(self, request, admin):
        """GET /admin/calls?since&until&user&mode&worker&reason&flag&limit&cursor: recorded calls, newest first.
        ``user`` matches an id or part of a display name; ``cursor`` is the previous page's next_cursor."""
        from call_analysis import FLAGS
        index = self.calls_index()
        if not index.enabled:
            raise AuthError("calls_unavailable", 404)

        def number(name):
            raw = request.query_one(name)
            if not raw:
                return None
            try:
                return float(raw)
            except ValueError:
                raise AuthError("invalid_filter", 400)

        since, until = number("since"), number("until")
        try:
            limit = min(200, max(1, int(request.query_one("limit") or 50)))
        except ValueError:
            raise AuthError("invalid_paging", 400)
        mode, flag = request.query_one("mode") or None, request.query_one("flag") or None
        if mode not in (None, "qa", "delegation") or (flag is not None and flag != "any" and flag not in FLAGS):
            raise AuthError("invalid_filter", 400)
        worker = request.query_one("worker")[:128] or None
        reason = request.query_one("reason")[:64] or None
        cursor = request.query_one("cursor")[:64] or None
        query = request.query_one("user").strip()[:64]
        users = None
        if query:
            _, found = self.store.search_users(query, None, None, 0, 200)
            users = {query} | {u["id"] for u in found}
        result = await asyncio.to_thread(index.list, since, until, users, mode, worker, flag, reason, limit, cursor)
        names = {}
        for item in result["items"]:
            item["name"] = self.call_user_name(item["user_id"], names)
        self.admin_audit_call(admin, request, "admin.calls.list", q=query or None, cursor=cursor)
        return Response(200, {"ok": True, **result, "flag_labels": FLAGS})

    async def call_dsh(self, peek, record_id):
        """The hosted DSH's lines for this call via the supervisor, or why there are none."""
        if peek["mode"] != "delegation":
            return None, {"state": "n/a"}
        if not peek["traced"]:
            return None, {"state": "missing", "reason": "no_gateway_trace"}
        servers = [a for a in peek["agents"] if a.startswith("srv-")]
        if not servers:
            return None, {"state": "missing", "reason": "own_computer" if peek["agents"] else "no_agent"}
        hosted = getattr(self.gateway, "hosted", None)
        if hosted is None or not hosted.enabled:
            return None, {"state": "missing", "reason": "hosted_disabled"}
        if not peek["user_id"]:
            return None, {"state": "missing", "reason": "no_user"}
        try:
            result = await hosted.trace(peek["user_id"], record_id, servers[0])
        except AuthError:
            return None, {"state": "missing", "reason": "supervisor_unavailable"}
        if not isinstance(result, dict) or result.get("state") != "ok":
            return None, {"state": "missing", "reason": (result or {}).get("reason") or "no_lines"}
        lines = [line for line in result.get("lines") or [] if isinstance(line, dict)]
        return lines, {"state": "ok", "lines": len(lines), "truncated": bool(result.get("truncated"))}

    async def admin_call(self, request, admin, record_id):
        """GET /admin/calls/{record_id}: the call hop by hop (call_analysis.Call.detail). Each open is audited
        (call.view). A call whose folder was purged answers from the archive index (archived_only)."""
        from call_analysis import FLAGS, RECORD_ID_RE
        index = self.calls_index()
        if not index.enabled or not RECORD_ID_RE.match(record_id or ""):
            raise AuthError("not_found", 404)
        peek = await asyncio.to_thread(index.peek, record_id)
        if peek is None:
            call = await asyncio.to_thread(index.archived_one, record_id)
            if call is None:
                raise AuthError("not_found", 404)
            call.update(events=[], turns=[], delegations=[], notes=[], flag_labels=FLAGS,
                        coverage={k: {"state": "purged"} for k in ("gateway", "model", "trace", "dsh")})
        else:
            dsh, dsh_state = await self.call_dsh(peek, record_id)
            call = await asyncio.to_thread(index.detail, record_id, dsh, dsh_state)
            if call is None:
                raise AuthError("not_found", 404)
        call["name"] = self.call_user_name(call.get("user_id"), {})
        self.admin_audit_call(admin, request, "call.view", call.get("user_id"), record_id=record_id,
                              **({"archived_only": True} if call.get("archived_only") else {}))
        return Response(200, {"ok": True, "call": call})

    def admin_audit(self, request, admin):
        offset, limit = page_args(request)
        user_id = request.query_one("user")[:64] or None
        action = request.query_one("action")[:64] or None
        total, entries = self.store.audit_page(offset, limit, user_id, action)
        self.admin_audit_call(admin, request, "admin.audit.list", offset=offset)
        return Response(200, {"ok": True, "total": total, "offset": offset, "limit": limit, "entries": entries})

    return {name: value for name, value in locals().items() if callable(value)}


for _name, _method in _admin_methods().items():
    setattr(AuthApi, _name, _method)
