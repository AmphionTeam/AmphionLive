"""Docker workspace supervisor and streaming model proxy. Runs separately from the voice gateway."""
import argparse
import contextlib
import hashlib
import hmac
import io
import json
import os
import re
from pathlib import Path
import secrets
import shutil
import stat
import subprocess
import threading
import time
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, HTTPRedirectHandler, build_opener
import zipfile
from warm_pool import PoolError, WarmPool

MAX_ARCHIVE = 30 * 1024 * 1024
# /internal/trace: the DSH's own per-call trace (trace.mjs) for the admin 「通话」 page, read for the gateway
# (which cannot see the root-owned workspaces). Lines of one record_id only; bounded; never follows a symlink.
TRACE_RECORD_ID = re.compile(r"^\d{8}-\d{6}_[a-z]{1,16}-[0-9a-f]{8}$")
TRACE_FILES = ("trace.jsonl.1", "trace.jsonl")  # rotated first: oldest lines first
TRACE_FILE_MAX = 8 * 1024 * 1024
TRACE_REPLY_MAX = 3 * 1024 * 1024
TRACE_REPLY_LINES = 3000


def read_workspace_file(workspace, parts, limit):
    """Bytes (at most limit + 1) of workspace/<parts>, or None when absent or not a regular file. No path
    component below the workspace may be a symlink: the workspace belongs to the sandboxed agent."""
    try:
        fd = os.open(workspace, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        return None
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        file_fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, "rb") as handle:
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                return None
            return handle.read(limit + 1)
    except OSError:
        return None
    finally:
        os.close(fd)
# Workspace files plus the private DSH session store count toward one quota. Above the warning level the
# supervisor only logs (hosted_storage_warning, then hourly); above the limit the container stops, so one user
# cannot fill the shared 60 GiB workspace image (users.img) for everyone. config.json may override both.
RUNTIMES = ("runc", "runsc")
STORAGE_QUOTA = 5 * 1024 ** 3
STORAGE_LIMIT = 15 * 1024 ** 3
STORAGE_WARN_EVERY = 3600
IDLE_TIMEOUT = 1800
REAP_SECONDS = 5
# The bridge rotates a session log larger than this (compressed bytes) into a
# fresh one seeded with a short summary; DSH compaction bounds the model context.
SESSION_MAX_BYTES = 8 * 1024 * 1024


class NoProviderRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        # urllib otherwise forwards Authorization/x-api-key to the redirected host.
        return None


provider_open = build_opener(NoProviderRedirect()).open


# This is deliberately a server-side allow-list.  The browser may select one of
# these ids, but it can never submit a URL, header or provider credential.
MODEL_PROFILES = {
    "deepseek-xingluo": {
        "label": "DeepSeek（星逻）",
        "provider_url": "https://api.xingluozhineng.com/v1",
        "model": "deepseek-v4-1-flash-261017",
        "key_field": "provider_key",
        "request_overrides": {"thinking": {"type": "disabled"}},
    },
    "kimi-moonshot": {
        "label": "Kimi（Moonshot）",
        "provider_url": "https://api.moonshot.cn/v1",
        "model": "kimi-k2.5",
        "key_field": "kimi_provider_key",
        "request_overrides": {},
    },
}


def model_profile_id(config):
    """Infer the profile for old configs that predate the model selector."""
    selected = config.get("model_profile")
    if selected in MODEL_PROFILES:
        return selected
    provider = str(config.get("provider_url", "")).rstrip("/")
    if provider == MODEL_PROFILES["kimi-moonshot"]["provider_url"]:
        return "kimi-moonshot"
    return "deepseek-xingluo"


def model_profile_view(config):
    current = model_profile_id(config)
    result = []
    for profile_id, profile in MODEL_PROFILES.items():
        key = config.get(profile["key_field"])
        configured = isinstance(key, str) and bool(key.strip())
        model = config.get("model") if profile_id == current else config.get(
            "kimi_model", profile["model"]) if profile_id == "kimi-moonshot" else profile["model"]
        # The public response intentionally contains no URL, key or headers.
        result.append({"id": profile_id, "label": profile["label"], "model": model,
                       "configured": configured, "current": profile_id == current,
                       "search_available": not (profile_id == current and config.get("search_disabled"))})
    return {"current": current, "profiles": result,
            "effective": "subsequent_requests", "restart_required_for_existing": False}


def apply_model_profile(config, profile_id):
    """Return a validated config copy for one allow-listed provider profile."""
    profile = MODEL_PROFILES.get(profile_id)
    if profile is None:
        raise ValueError("invalid_model_profile")
    key = config.get(profile["key_field"])
    if not isinstance(key, str) or not key.strip():
        raise ValueError("model_profile_unconfigured")
    updated = dict(config)
    updated["model_profile"] = profile_id
    updated["provider_url"] = config.get("kimi_provider_url", profile["provider_url"]) \
        if profile_id == "kimi-moonshot" else profile["provider_url"]
    updated["model"] = config.get("kimi_model", profile["model"]) if profile_id == "kimi-moonshot" else profile["model"]
    updated["provider_key"] = key
    updated["request_overrides"] = dict(profile["request_overrides"])
    if profile_id == "kimi-moonshot":
        # Moonshot does not implement the current Anthropic-style search proxy.
        # Keep it explicitly disabled until a separately configured compatible
        # search endpoint/key is supplied by an operator.
        for name in ("search_provider_url", "search_model", "search_provider_key"):
            updated.pop(name, None)
        updated["search_disabled"] = True
    else:
        updated.pop("search_disabled", None)
        updated.setdefault("search_provider_url", "https://api.xingluozhineng.com/v1/messages")
        updated.setdefault("search_model", profile["model"])
    return updated


def search_settings(config):
    """Only an administrator may select the search endpoint and its credential."""
    if config.get("search_disabled"):
        return None
    provider = urlsplit(config["provider_url"])
    endpoint = config.get("search_provider_url")
    model = config.get("search_model")
    if not endpoint:
        if provider.scheme != "https" or provider.netloc != "api.deepseek.com":
            raise ValueError("search_provider_url and search_model are required for this provider")
        endpoint = "https://api.deepseek.com/anthropic/v1/messages"
        model = model or "deepseek-v4-flash"
    target = urlsplit(endpoint)
    if (target.scheme != "https" or not target.hostname or target.username is not None
            or target.password is not None or target.query or target.fragment
            or not isinstance(model, str) or not model.strip()):
        raise ValueError("invalid search provider settings")
    key = config.get("search_provider_key")
    if not key:
        if (provider.scheme, provider.hostname, provider.port or 443) != (target.scheme, target.hostname, target.port or 443):
            raise ValueError("a separate credential is required for a different search provider")
        key = config["provider_key"]
    return endpoint, model, key


class Failure(PoolError):
    def __init__(self, code, status=503):
        self.code, self.status = code, status


class BoundedServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, *args, **kwargs):
        self.slots = threading.BoundedSemaphore(32)
        super().__init__(*args, **kwargs)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, *args):
        try:
            super().process_request_thread(*args)
        finally:
            self.slots.release()


class Supervisor:
    def __init__(self, config, config_path=None):
        self.config = config
        self.config_path = Path(config_path) if config_path else None
        self.search_settings = search_settings(config)
        if int(config.get("pool_size", 0)) > 0 and not config.get("pool_image"):
            raise ValueError("pool_image is required when pool_size is enabled")
        self.root = Path(config["root"])
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.states = {}
        for path in self.root.glob("*/state.json"):
            state = json.loads(path.read_text())
            self.states[state["user_id"]] = state
        self.pool = WarmPool(self)

    def model_config(self, data):
        action = data.get("action", "status") if isinstance(data, dict) else "status"
        if action == "status":
            return model_profile_view(self.config)
        if action != "update":
            raise Failure("invalid_model_action", 400)
        profile_id = data.get("profile")
        try:
            updated = apply_model_profile(self.config, profile_id)
            # Validate all provider/search invariants before touching the live config.
            search_settings(updated)
        except ValueError as error:
            code = str(error)
            if code == "model_profile_unconfigured":
                raise Failure(code, 409)
            raise Failure(code if code == "invalid_model_profile" else "invalid_model_profile", 400)
        with self.lock:
            if self.config_path:
                self.config_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                backup = self.config_path.with_name(self.config_path.name + ".bak")
                if self.config_path.exists():
                    shutil.copy2(self.config_path, backup)
                    backup.chmod(0o600)
                temporary = self.config_path.with_name(self.config_path.name + ".tmp-" + secrets.token_hex(6))
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    with os.fdopen(fd, "w") as output:
                        json.dump(updated, output, ensure_ascii=False, separators=(",", ":"))
                        output.write("\n")
                    temporary.chmod(0o600)
                    temporary.replace(self.config_path)
                except Exception:
                    with contextlib.suppress(OSError):
                        temporary.unlink()
                    raise Failure("model_update_failed", 503)
            self.config = updated
            self.search_settings = search_settings(updated)
        return model_profile_view(self.config)

    @property
    def session_settings(self):
        """Non-secret DSH session-store settings shared by bootstrap and binding."""
        return {"sessions": True,
                "session_max_bytes": int(self.config.get("session_max_bytes", SESSION_MAX_BYTES))}

    @property
    def model_url(self):
        return f'http://{self.config["bridge_host"]}:{self.config.get("port", 8795)}/v1'

    def launch(self, container, mounts, image=None):
        args = ["run", "-d", "--name", container, "--label", "livecode.hosted=true",
                "--user", "1000:1000", "--init", "--read-only", "--cap-drop=ALL",
                "--security-opt=no-new-privileges", "--pids-limit=128", "--memory=1g", "--cpus=1",
                "--ulimit", "fsize=268435456:268435456", "--network", self.config["network"],
                "--env", "NARB_DISABLE_NATIVE_CACHE=1",
                # Web projects install packages: their caches go to the workspace, not the 256 MiB /tmp tmpfs.
                "--env", "NPM_CONFIG_CACHE=/workspace/.cache/npm", "--env", "PIP_CACHE_DIR=/workspace/.cache/pip",
                "--env", "XDG_CACHE_HOME=/workspace/.cache", "--tmpfs",
                "/tmp:rw,nosuid,nodev,exec,size=256m,uid=1000,gid=1000,mode=1777"]
        for mount in mounts:
            args.extend(["--mount", mount])
        # The execution host's container runtime: "runsc" (gVisor) gives each workspace its own user-space kernel.
        runtime = self.config.get("runtime")
        if runtime:
            if runtime not in RUNTIMES:
                raise Failure("hosted_unavailable")
            args.extend(["--runtime", runtime])
            if runtime == "runsc":
                # gVisor's own network stack cannot reach Docker's embedded resolver (127.0.0.11 on a user network):
                # the workspace gets the host's upstream resolvers instead (install.sh writes this file).
                resolv = self.config.get("resolv_conf", "/data2/livecode-hosted/resolv.conf")
                args.extend(["--mount", f"type=bind,src={resolv},dst=/etc/resolv.conf,readonly"])
        self.docker(*args, "--log-opt", "max-size=5m", "--log-opt", "max-file=2", image or self.config["image"])

    def docker(self, *args, check=True):
        result = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=30)
        if check and result.returncode:
            raise Failure("hosted_unavailable")
        return result

    def alive(self, state):
        result = self.docker("inspect", "--format", "{{.State.Running}}", state["container"], check=False)
        return result.returncode == 0 and result.stdout.strip() == "true"

    def status(self, user_id):
        with self.lock:
            state = self.states.get(user_id)
            if not state:
                return {"state": "stopped", "workspace": "我的工作区"}
            running = self.alive(state)
            return {"state": "running" if running else "stopped", "agent_id": state["agent_id"],
                    "workspace": "我的工作区", "expires": state["expires"] if running else None,
                    "startup": state.get("startup", "cold")}

    def save(self, state):
        path = Path(state["directory"]) / "state.json"
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state))
        temporary.chmod(0o600)
        temporary.replace(path)

    def start(self, data):
        user_id = data["user_id"]
        with self.lock:
            existing = self.states.get(user_id)
            if existing and existing.get("phase", "running") == "running" and self.alive(existing):
                if existing.pop("idle_after", None) is not None:  # in use again: the default idle timeout
                    self.save(existing)
                return self.status(user_id)
            if existing and existing.get("pool_directory"):
                self.stop(user_id)
            if sum(self.alive(s) for s in self.states.values()) >= self.config.get("max_instances", 4):
                raise Failure("hosted_capacity", 429)
            identity = hashlib.sha256(user_id.encode()).hexdigest()[:24]
            agent_id = "srv-" + identity
            if data.get("agent_id") != agent_id or not str(data.get("gateway_token", "")).startswith("lch1."):
                raise Failure("hosted_unavailable")
            directory = self.root / identity
            directory.mkdir(mode=0o700, exist_ok=True)
            workspace = directory / "workspace"
            workspace.mkdir(mode=0o700, exist_ok=True)
            os.chown(workspace, 1000, 1000)
            # Conversation memory lives beside, never inside, the exportable workspace.
            sessions = directory / "sessions"
            sessions.mkdir(mode=0o700, exist_ok=True)
            os.chown(sessions, 1000, 1000)
            now = time.time()
            state = {"user_id": user_id, "agent_id": agent_id, "directory": str(directory),
                     "container": "livecode-hosted-" + identity, "model_token": secrets.token_urlsafe(32),
                     "expires": now + 7 * 3600, "last_used": now, "calls": 0, "window": now}
            worker = {"agent_id": agent_id, "gateway_url": self.config["gateway_url"],
                      "gateway_token": data["gateway_token"], "model": self.config["model"],
                      "model_url": self.model_url,
                      "model_token": state["model_token"], **self.session_settings}
            self.docker("rm", "-f", state["container"], check=False)
            slot = self.pool.take()
            if slot:
                self.pool.claim(state, worker, slot)
                return self.status(user_id)
            config_path = directory / "worker.json"
            config_path.write_text(json.dumps(worker))
            os.chown(config_path, 1000, 1000)
            config_path.chmod(0o400)
            self.launch(state["container"], [f"type=bind,src={workspace},dst=/workspace",
                        f"type=bind,src={sessions},dst=/run/livecode/sessions",
                        f"type=bind,src={config_path},dst=/run/livecode.json,readonly"])
            self.states[user_id] = state
            self.save(state)
            return self.status(user_id)

    def stop(self, user_id):
        with self.lock:
            state = self.states.get(user_id)
            if state:
                if state.get("pool_directory"):
                    state["phase"] = "stopping"
                    self.save(state)
                self.pool.remove(state["container"])
                state["expires"] = 0
                self.pool.release(state)
                self.save(state)
            return self.status(user_id)

    def archive(self, user_id):
        with self.lock:
            state = self.states.get(user_id)
            if not state:
                raise Failure("hosted_unavailable")
            workspace = self.pool.workspace(state)
            content, size, count = io.BytesIO(), 0, 0
            with zipfile.ZipFile(content, "w", zipfile.ZIP_DEFLATED) as archive:
                for parent, directories, names, parent_fd in os.fwalk(workspace, follow_symlinks=False):
                    directories[:] = [n for n in directories if n not in ("node_modules", ".git", ".cache")
                                      and not (Path(parent) / n).is_symlink()]
                    for name in names:
                        path = Path(parent) / name
                        if path.is_symlink() or not path.is_file():
                            continue
                        # Open without following a symlink substituted during archive creation.
                        try:
                            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent_fd)
                            with os.fdopen(fd, "rb") as source:
                                if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                                    continue
                                raw = source.read(MAX_ARCHIVE + 1)
                        except OSError:
                            continue
                        size, count = size + len(raw), count + 1
                        if size > MAX_ARCHIVE or count > 5000:
                            raise Failure("hosted_archive_large", 413)
                        archive.writestr(str(path.relative_to(workspace)), raw)
            return content.getvalue()

    def trace(self, user_id, data):
        """{state: ok, lines, truncated} with the DSH trace lines of one call, or {state: missing, reason}."""
        record_id = data.get("record_id")
        if not isinstance(record_id, str) or not TRACE_RECORD_ID.match(record_id):
            raise Failure("invalid_request", 400)
        with self.lock:
            state = self.states.get(user_id)
            if not state:
                return {"state": "missing", "reason": "no_workspace"}
            agent_id = data.get("agent_id")
            if agent_id is not None and agent_id != state["agent_id"]:
                return {"state": "missing", "reason": "agent_mismatch"}
            workspace = self.pool.workspace(state)
            sessions = self.pool.sessions(state)
        lines, size, truncated, found = [], 0, False, False
        # The bridge writes the trace to the private store (sessions/livecode/); containers started before that
        # change wrote it to the workspace, which the agent could edit, so it is only the fallback.
        for root, parts in ((sessions, ("livecode",)), (workspace, (".livecode",))):
            if any(read_workspace_file(root, (*parts, name), 0) is not None for name in TRACE_FILES):
                break
        for name in TRACE_FILES:
            raw = read_workspace_file(root, (*parts, name), TRACE_FILE_MAX)
            if raw is None:
                continue
            found = True
            for number, text in enumerate(raw[:TRACE_FILE_MAX].decode("utf-8", "replace").splitlines(), 1):
                if record_id not in text:
                    continue
                try:
                    line = json.loads(text)
                except ValueError:
                    continue
                if not isinstance(line, dict) or record_id not in (line.get("record_id"), line.get("call_uid")):
                    continue
                size += len(text)
                if len(lines) >= TRACE_REPLY_LINES or size > TRACE_REPLY_MAX:
                    truncated = True
                    break
                line["_file"], line["_line"] = name, number
                lines.append(line)
        if not found:
            return {"state": "missing", "reason": "no_trace_file"}
        if not lines:
            return {"state": "missing", "reason": "no_lines"}
        return {"state": "ok", "lines": lines, "truncated": truncated}

    def authorize_model(self, token):
        with self.lock:
            for state in self.states.values():
                if hmac.compare_digest(state["model_token"], token) and state["expires"] > time.time() \
                        and state.get("phase", "running") == "running":
                    if time.time() - state["window"] > 3600:
                        state["window"], state["calls"] = time.time(), 0
                    if state["calls"] >= self.config.get("calls_per_hour", 120):
                        raise Failure("model_rate_limited", 429)
                    state["calls"] += 1
                    state["last_used"] = time.time()
                    self.save(state)
                    return state["agent_id"]
        raise Failure("unauthorized", 401)

    @staticmethod
    def disk_usage(path):
        used = 0
        for parent, dirs, names in os.walk(path, followlinks=False):
            dirs[:] = [n for n in dirs if not (Path(parent) / n).is_symlink()]
            for name in names:
                try:
                    info = (Path(parent) / name).lstat()
                    if stat.S_ISREG(info.st_mode):
                        used += info.st_size
                except OSError:
                    pass
        return used

    def idle(self, user_id, seconds):
        """The gateway's hint after the user's last call ended: reclaim this workspace after ``seconds`` without a model
        request instead of the default idle timeout, so a closed page frees its place soon. 0 restores the default."""
        with self.lock:
            state = self.states.get(user_id)
            if state is None:
                return {"state": "missing"}
            if seconds:
                state["idle_after"] = max(60, min(int(seconds), int(self.config.get("idle_timeout_seconds", IDLE_TIMEOUT))))
            else:
                state.pop("idle_after", None)
            self.save(state)
            return {"state": "running" if self.alive(state) else "stopped", "idle_after": state.get("idle_after")}

    def reap_once(self):
        idle = float(self.config.get("idle_timeout_seconds", IDLE_TIMEOUT))
        warn = float(self.config.get("storage_warn_bytes", STORAGE_QUOTA))
        limit = float(self.config.get("storage_limit_bytes", STORAGE_LIMIT))
        with self.lock:
            running = [(user_id, state) for user_id, state in self.states.items() if self.alive(state)]
        for user_id, state in running:
            try:
                # Walked outside the lock: a web project's node_modules can hold many thousands of files.
                used = self.disk_usage(self.pool.workspace(state)) + self.disk_usage(self.pool.sessions(state))
            except (OSError, PoolError):
                continue
            with self.lock:
                if self.states.get(user_id) is not state:
                    continue
                try:
                    if used > warn and time.time() - state.get("storage_warned", 0) > STORAGE_WARN_EVERY:
                        state["storage_warned"] = time.time()
                        self.save(state)
                        print(json.dumps({"event": "hosted_storage_warning", "agent_id": state["agent_id"],
                                          "used_bytes": used, "warn_bytes": int(warn), "limit_bytes": int(limit)}),
                              flush=True)
                    timeout = min(idle, float(state.get("idle_after") or idle))
                    if state["expires"] <= time.time() or time.time() - state["last_used"] > timeout or used > limit:
                        if used > limit:
                            print(json.dumps({"event": "hosted_storage_limit", "agent_id": state["agent_id"],
                                              "used_bytes": used, "limit_bytes": int(limit)}), flush=True)
                        if self.alive(state):
                            self.stop(user_id)
                except (OSError, PoolError, subprocess.TimeoutExpired):
                    continue

    def reap(self):
        # A workspace can write gigabytes a minute: check often so the quota is overshot by little, not by many GB.
        while True:
            time.sleep(REAP_SECONDS)
            self.reap_once()


def handler(supervisor):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(20)

        def log_message(self, *_):
            pass

        def reply(self, status, body, content_type="application/json"):
            raw = json.dumps(body).encode() if isinstance(body, dict) else body
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_POST(self):
            self.response_started = False
            try:
                token = self.headers.get("Authorization", "").removeprefix("Bearer ")
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 2 * 1024 * 1024:
                    raise Failure("invalid_request", 413)
                data = json.loads(self.rfile.read(size))
                if self.path == "/v1/chat/completions":
                    supervisor.authorize_model(token)
                    self.proxy(data)
                    return
                if self.path == "/v1/search/messages":
                    agent_id = supervisor.authorize_model(token)
                    self.search(data, agent_id)
                    return
                if not hmac.compare_digest(token, supervisor.config["management_token"]):
                    raise Failure("unauthorized", 401)
                if self.path == "/internal/model":
                    self.reply(200, supervisor.model_config(data))
                    return
                if self.path == "/internal/pool":
                    self.reply(200, supervisor.pool.status())
                    return
                user_id = data.get("user_id")
                if not isinstance(user_id, str) or not 1 <= len(user_id) <= 64 or user_id == "legacy":
                    raise Failure("invalid_request", 400)
                if self.path == "/internal/start":
                    result = supervisor.start(data)
                elif self.path == "/internal/status":
                    result = supervisor.status(user_id)
                elif self.path == "/internal/trace":
                    result = supervisor.trace(user_id, data)
                elif self.path == "/internal/stop":
                    result = supervisor.stop(user_id)
                elif self.path == "/internal/idle":
                    seconds = data.get("seconds", 0)
                    if not isinstance(seconds, int) or isinstance(seconds, bool) or seconds < 0:
                        raise Failure("invalid_request", 400)
                    result = supervisor.idle(user_id, seconds)
                elif self.path == "/internal/archive":
                    self.reply(200, supervisor.archive(user_id), "application/zip")
                    return
                else:
                    raise Failure("not_found", 404)
                self.reply(200, result)
            except PoolError as failure:
                self.reply(failure.status, {"error": failure.code})
            except (ValueError, KeyError, TypeError):
                self.reply(400, {"error": "invalid_request"})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                if not self.response_started:
                    self.reply(503, {"error": "hosted_unavailable"})

        def end_headers(self):
            self.response_started = True
            super().end_headers()

        def proxy(self, data):
            config = supervisor.config
            data.update(config.get("request_overrides", {}))
            data["model"] = config["model"]
            data["max_tokens"] = max(1, min(int(data.pop("max_completion_tokens", data.get("max_tokens", 8192))), 8192))
            request = Request(config["provider_url"].rstrip("/") + "/chat/completions",
                              data=json.dumps(data).encode(), headers={"Content-Type": "application/json",
                              "Authorization": "Bearer " + config["provider_key"]})
            try:
                response = provider_open(request, timeout=180)
            except HTTPError as failure:
                # Provider diagnostics may contain secrets or internal URLs.
                self.reply(failure.code, {"error": {"message": "编程模型请求失败，请稍后重试。"}})
                return
            with response:
                self.send_response(200)
                self.send_header("Content-Type", response.headers.get("Content-Type", "text/event-stream"))
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                total = 0
                while chunk := response.read1(8192):
                    total += len(chunk)
                    if total > 8 * 1024 * 1024:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()

        def search(self, data, agent_id):
            # Reconstruct the DSH auxiliary request: a scoped worker cannot choose
            # the upstream, model, headers, tool type or an unbounded search budget.
            if supervisor.search_settings is None:
                raise Failure("search_unavailable", 503)
            messages = data.get("messages")
            if not isinstance(messages, list) or len(messages) != 1 or not isinstance(messages[0], dict) \
                    or messages[0].get("role") != "user":
                raise Failure("invalid_search", 400)
            content = messages[0].get("content")
            if not isinstance(content, list) or len(content) != 1 or not isinstance(content[0], dict) \
                    or content[0].get("type") != "text":
                raise Failure("invalid_search", 400)
            query = content[0].get("text")
            if not isinstance(query, str) or not 1 <= len(query) <= 4000:
                raise Failure("invalid_search", 400)
            endpoint, model, key = supervisor.search_settings
            body = {"model": model, "max_tokens": 4096,
                    "messages": [{"role": "user", "content": [{"type": "text", "text": query}]}],
                    "tools": [{"type": "web_search_20250305", "name": "web_search", "max_uses": 2}],
                    "thinking": {"type": "disabled"}}
            request = Request(endpoint, data=json.dumps(body).encode(),
                              headers={"Content-Type": "application/json", "anthropic-version": "2023-06-01",
                                       "x-api-key": key})
            started = time.monotonic()
            try:
                with provider_open(request, timeout=65) as response:
                    raw = response.read(2 * 1024 * 1024 + 1)
                    if len(raw) > 2 * 1024 * 1024:
                        raise Failure("search_response_large", 502)
                    result = json.loads(raw)
                sources = [item for block in result.get("content", []) if block.get("type") == "web_search_tool_result"
                           for item in block.get("content", []) if item.get("type") == "web_search_result"]
                print(json.dumps({"event": "hosted_search", "agent_id": agent_id, "status": "ok",
                                  "elapsed_ms": round((time.monotonic() - started) * 1000),
                                  "sources": len(sources), "hosts": sorted({urlsplit(s["url"]).hostname or "" for s in sources})}), flush=True)
                self.reply(200, raw)
            except (HTTPError, OSError) as error:
                print(json.dumps({"event": "hosted_search", "agent_id": agent_id, "status": "failed",
                                  "http_status": getattr(error, "code", None),
                                  "elapsed_ms": round((time.monotonic() - started) * 1000)}), flush=True)
                self.reply(502, {"error": {"message": "实时搜索暂不可用，请明确告知用户，不要猜测。"}})

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    path = Path(args.config)
    if path.stat().st_mode & 0o077:
        raise RuntimeError("Supervisor config must have mode 0600")
    supervisor = Supervisor(json.loads(path.read_text()), config_path=path)
    supervisor.pool.recover()
    threading.Thread(target=supervisor.pool.maintain, daemon=True).start()
    threading.Thread(target=supervisor.reap, daemon=True).start()
    # The management API (gateway -> supervisor) and the workers' model proxy share one port. On the voice host this
    # is loopback plus the workspace bridge; a separate execution host adds its private-network address, which is the
    # only one the voice host's gateway uses (DUPLEX_HOSTED_URL).
    for host in supervisor.config.get("listen") or ("127.0.0.1", supervisor.config["bridge_host"]):
        server = BoundedServer((host, supervisor.config.get("port", 8795)), handler(supervisor))
        threading.Thread(target=server.serve_forever, daemon=True).start()
    print("Hosted supervisor ready", flush=True)
    threading.Event().wait()


if __name__ == "__main__":
    main()
