"""Short-lived account affinity and server-only grants to worker-local harnesses."""
import asyncio
import hashlib
import json
import time
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request as HttpRequest, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError
from auth_store import AuthError


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class NodeAffinity:
    def __init__(self, gateway):
        self.gateway, self.bindings, self.locks = gateway, {}, {}
        self.workspace_tickets = {}

    def worker(self, user_id, kind='workspace'):
        entry = self.bindings.get((user_id, kind))
        if entry and (entry['expires'] > time.monotonic() or any(
                s.user == user_id for s in self.gateway.sessions.values())):
            worker = entry['worker']
            # Never remap an active account to a different worker after lease loss.
            return worker
        return None

    async def ensure(self, user_id, kind='workspace', fresh=False):
        active = {s.user for s in self.gateway.sessions.values()}
        for uid, entry in list(self.bindings.items()):
            if entry['expires'] <= time.monotonic() and uid[0] not in active and uid[0] != user_id:
                self.bindings.pop(uid, None)
                lock = self.locks.get(uid)
                if lock and not lock.locked():
                    self.locks.pop(uid, None)
        async with self.locks.setdefault((user_id, kind), asyncio.Lock()):
            worker = self.worker(user_id, kind)
            if worker is None:
                await self.gateway.any_ready()
                eligible = [w for w in self.gateway.workers if getattr(w, 'harness', False)
                    and w.kind == kind and w.ready and self.gateway.registry.eligible(w)]
                if not eligible:
                    raise AuthError('harness_unavailable', 503)
                worker = min(eligible, key=lambda w: (w.load(self.gateway.status_max_age) / w.capacity,
                    sum(e['worker'] is w for e in self.bindings.values())))
            if not self.gateway.registry.eligible(worker):
                raise AuthError('harness_unavailable', 503)
            entry = self.bindings.get((user_id, kind))
            user = self.gateway.store.active_user(user_id)
            payload = {'user': {k: user[k] for k in ('id', 'display_name', 'max_sessions', 'source')},
                'prompts': self.gateway.store.call_prompts(user_id) if not self.gateway.store.prompt_block(user_id) else {},
                'agent_style': (self.gateway.store.call_agent_style(user_id) or {}).get('text', ''), 'expires_in': 120}
            profile = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
            if not fresh and entry and entry['worker'] is worker and entry.get('profile') == profile and entry['expires'] > time.monotonic() + 10:
                return entry
            # Worker state is disposable. Permissions and quota are enforced at the edge for every call.
            status, data = await self.request(worker, '/internal/grant', 'POST', payload,
                self.gateway.registry.token)
            if status != 200 or not isinstance(data.get('access_token'), str):
                raise AuthError('harness_unavailable', 503)
            entry = dict(worker=worker, token=data['access_token'], expires=time.monotonic() + 110, profile=profile)
            self.bindings[(user_id, kind)] = entry
            return entry

    async def request(self, worker, path, method, data, token):
        target = urlsplit(worker.url)
        url = urlunsplit(('https' if target.scheme == 'wss' else 'http', target.netloc, path, '', ''))
        def perform():
            body = None if data is None else json.dumps(data).encode()
            request = HttpRequest(url, data=body, method=method,
                headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
            try:
                with build_opener(NoRedirect()).open(request, timeout=15) as response:
                    raw = response.read(1048577)
                    if len(raw) > 1048576:
                        raise ValueError('Worker response too large')
                    return response.status, json.loads(raw)
            except HTTPError as error:
                return error.code, {'ok': False, 'error': 'harness_unavailable'}
        try:
            return await asyncio.to_thread(perform)
        except (OSError, ValueError):
            raise AuthError('harness_unavailable', 503)

    async def proxy(self, request, response_type):
        user, _ = self.gateway.api.principal(request)
        self.gateway.api.check_origin(request)
        entry = await self.ensure(user['id'])
        payload = request.json() if request.method != 'GET' else None
        status, result = await self.request(entry['worker'], request.path, request.method, payload, entry['token'])
        return response_type(status, result)

    async def workspace_proxy(self, request, response_type):
        """Route only capabilities minted by the selected node; never guess a ticket's owner."""
        import contextlib
        import urllib.parse
        import urllib.request
        from urllib.error import HTTPError
        now = time.time()
        tickets = self.workspace_tickets
        for key, value in list(tickets.items()):
            if value['expires'] <= now:
                tickets.pop(key, None)
        issuing = request.path == '/demo/session'
        account_request = issuing or request.path == '/demo/workspaces'
        if account_request:
            if issuing and request.method != 'POST':
                raise AuthError('method_not_allowed', 405)
            user, _ = self.gateway.api.principal(request)
            self.gateway.api.check_origin(request)
            entry = await self.ensure(user['id'])
            worker, token = entry['worker'], entry['token']
        else:
            parts = request.path.split('/')
            preview = request.path.startswith('/demo-preview/')
            bearer = request.header('authorization') or ''
            token = parts[2] if preview and len(parts) > 2 else bearer.removeprefix('Bearer ')
            selected = tickets.get(token)
            if not selected:
                raise AuthError('workspace_ticket_invalid', 403)
            if preview != (selected['scope'] == 'preview'):
                raise AuthError('workspace_ticket_scope', 403)
            worker = selected['worker']
        target = urlsplit(worker.url)
        query = urllib.parse.urlencode(request.query, doseq=True)
        path = request.path + ('?' + query if query else '')
        url = urlunsplit(('https' if target.scheme == 'wss' else 'http', target.netloc, path, '', ''))
        headers = {}
        for key in ('content-type', 'origin'):
            if request.header(key):
                headers[key] = request.header(key)
        if account_request or not preview:
            headers['authorization'] = 'Bearer ' + token
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args):
                return None
        def fetch():
            outgoing = urllib.request.Request(url, method=request.method, headers=headers,
                data=request.body if request.method not in ('GET', 'HEAD') else None)
            try:
                remote = urllib.request.build_opener(NoRedirect).open(outgoing, timeout=30)
            except HTTPError as error:
                remote = error
            with remote:
                body = remote.read(32 * 1024 * 1024 + 1)
                if len(body) > 32 * 1024 * 1024:
                    raise AuthError('workspace_response_large', 413)
                allowed = ('content-type', 'content-security-policy', 'x-content-type-options',
                           'location', 'access-control-allow-origin', 'content-disposition')
                return remote.status, body, {key: remote.headers[key] for key in allowed if key in remote.headers}
        try:
            status, body, outgoing = await asyncio.to_thread(fetch)
        except OSError:
            raise AuthError('workspace_unavailable', 503)
        if issuing and status == 200:
            try:
                result = json.loads(body)
                expires = min(float(result['expires']), time.time() + 120)
                manage, previews = result['manage'], result['previews']
                if not isinstance(manage, str) or not isinstance(previews, dict):
                    raise ValueError('invalid capabilities')
                tickets[manage] = dict(worker=worker, expires=expires, scope='manage')
                for capability in previews.values():
                    if not isinstance(capability, str):
                        raise ValueError('invalid capability')
                    tickets[capability] = dict(worker=worker, expires=expires, scope='preview')
            except (ValueError, KeyError, TypeError):
                raise AuthError('workspace_unavailable', 503)
        return response_type(status, body, headers=outgoing)
