"""Unprivileged gateway client for the separately sandboxed hosted-executor supervisor."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from auth_store import AuthError, read_secret


class HostedExecutors:
    def __init__(self, gateway):
        self.gateway = gateway
        self.url = os.environ.get("DUPLEX_HOSTED_URL", "").rstrip("/")
        self.token_file = os.environ.get("DUPLEX_HOSTED_TOKEN_FILE", "")
        if self.url and not self.url.startswith("http://127.0.0.1:"):
            raise ValueError("Hosted supervisor must listen on loopback")

    @property
    def enabled(self):
        return bool(self.url and self.token_file)

    async def request(self, action, user_id=None, data=None, archive=False, include_user=True, limit=None):
        if not self.enabled:
            raise AuthError("hosted_disabled", 503)

        def fetch():
            token = read_secret(Path(self.token_file), "Hosted supervisor token")
            body = dict(data or {})
            if include_user:
                body["user_id"] = user_id
            body = json.dumps(body).encode()
            req = Request(self.url + "/internal/" + action, data=body, method="POST",
                          headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
            try:
                with urlopen(req, timeout=40) as response:
                    cap = limit or (32 * 1024 * 1024 if archive else 65536)
                    result = response.read(cap + 1)
                    if len(result) > cap:
                        raise AuthError("hosted_archive_large" if archive else "hosted_unavailable", 413)
                    return result if archive else json.loads(result)
            except HTTPError as failure:
                try:
                    code = json.loads(failure.read(4096)).get("error", "hosted_unavailable")
                except ValueError:
                    code = "hosted_unavailable"
                if code not in {"hosted_capacity", "hosted_archive_large", "hosted_unavailable",
                                "invalid_model_action", "invalid_model_profile", "model_profile_unconfigured",
                                "model_update_failed", "search_unavailable"}:
                    code = "hosted_unavailable"
                status = failure.code if failure.code in (400, 409, 413, 429, 503) else 503
                raise AuthError(code, status)
            except (OSError, URLError, ValueError):
                raise AuthError("hosted_unavailable", 503)

        return await asyncio.to_thread(fetch)

    async def status(self, user_id):
        if not self.enabled or user_id == "legacy":
            return {"enabled": False, "state": "disabled"}
        return {"enabled": True, **await self.request("status", user_id)}

    async def start(self, user_id):
        agent_id = "srv-" + hashlib.sha256(user_id.encode()).hexdigest()[:24]
        token = self.gateway.store.sign_hosted(user_id, agent_id)
        result = await self.request("start", user_id, {"agent_id": agent_id, "gateway_token": token})
        self.gateway.store.audit(user_id, "hosted.start", user_id)
        return {"enabled": True, **result}

    async def stop(self, user_id):
        result = await self.request("stop", user_id)
        self.gateway.store.audit(user_id, "hosted.stop", user_id)
        return {"enabled": True, **result}

    async def trace(self, user_id, record_id, agent_id=None):
        """The hosted DSH's own trace lines of one call (admin 「通话」): {state: ok, lines, truncated} or
        {state: missing, reason}. An older supervisor without /internal/trace raises AuthError like any failure."""
        data = {"record_id": record_id, **({"agent_id": agent_id} if agent_id else {})}
        return await self.request("trace", user_id, data, limit=4 * 1024 * 1024)

    async def archive(self, user_id):
        for agent in self.gateway.agents.list_for(user_id):
            if agent.get("kind") == "server" and agent["busy"]:
                raise AuthError("hosted_busy", 409)
        return await self.request("archive", user_id, archive=True)

    async def model(self, profile=None):
        data = {"action": "status" if profile is None else "update"}
        if profile is not None:
            data["profile"] = profile
        return await self.request("model", data=data, include_user=False)
