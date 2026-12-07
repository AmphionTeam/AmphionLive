"""Private per-model-machine harness: real conversation/AgentBridge runtime, temporary account projection."""
import argparse
import asyncio
import contextlib
import hmac
import hashlib
import json
import os
import ssl
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'model_serving'))
from amphionlive1.session_transport import serve_multiplex, MUX_PROTOCOL
from auth_gateway import Gateway, Worker, http_get, read_secret_file
from auth_http import Response, SniffingConnection
from auth_store import AuthStore, AuthError
from websockets.asyncio.server import serve


class LocalGateway(Gateway):
    @property
    def max_duration(self):
        return 120


class WorkerHarness:
    def __init__(self, store, model_url, capacity, secret, kind='workspace'):
        if type(capacity) is not int or capacity < 1 or len(secret) < 32:
            raise ValueError('Worker requires capacity >=1 and a strong secret')
        self.secret, self.capacity, self.expires = secret, capacity, {}
        self.locks = {}
        self.hosted_locks = {}
        model = Worker('local-model', model_url, capacity, kind=kind)
        model.transport = 'mux'
        model.status_url = model.health_url.rsplit('/', 1)[0] + '/status'
        self.gateway = LocalGateway(store, [model])
        self.gateway.prompt_tests_enabled = True
        self.workspace_url = os.environ.get('DUPLEX_WORKSPACE_URL', '').rstrip('/')
        self.api = self.gateway.api

    async def handle_http(self, request):
        if request.path in ('/demo/session', '/demo/workspaces') or request.path.startswith(('/demo/workspaces/', '/demo-preview/')):
            return await self.workspace(request)
        if request.path != '/internal/grant':
            # Public account/login/admin state belongs at the edge, never here.
            if request.path not in ('/auth/agents', '/auth/hosted', '/auth/me'):
                return Response(404, {'error': 'not_found'})
            return await self.api.handle(request)
        if request.method != 'POST' or request.header('origin') or not hmac.compare_digest(
                request.header('authorization') or '', 'Bearer ' + self.secret):
            return Response(403, {'error': 'grant_forbidden'})
        try:
            uid = request.json()['user']['id']
            if not isinstance(uid, str):
                raise ValueError('invalid subject')
        except (KeyError, ValueError, TypeError, AuthError):
            return Response(400, {'error': 'invalid_grant'})
        async with self.locks.setdefault(uid, asyncio.Lock()):
            return self.project(request)

    def project(self, request):
        try:
            data = request.json()
            user = data['user']
            uid = user['id']
            maximum = user.get('max_sessions', 1)
            ttl = data.get('expires_in', 120)
            if type(maximum) is int and maximum >= 0:
                maximum = min(self.capacity, maximum or self.capacity)
            if not isinstance(uid, str) or type(maximum) is not int or maximum < 0:
                raise ValueError('invalid user capacity')
            if type(ttl) is not int or not 1 <= ttl <= 120 or user.get('enabled', True) is not True:
                raise ValueError('invalid grant')
            prompts = data.get('prompts', {})
            if not isinstance(prompts, dict):
                raise ValueError('invalid prompts')
            for prompt in prompts.values():
                if prompt is not None and (not isinstance(prompt, dict) or prompt.get('kind') not in ('append', 'replace') or not isinstance(prompt.get('instructions'), str)):
                    raise ValueError('invalid prompt')
            if data.get('agent_style') is not None and not isinstance(data['agent_style'], str):
                raise ValueError('invalid agent style')
            store = self.gateway.store
            if store.get_user(uid) is None:
                store.create_user(uid, user.get('display_name', uid), source='edge',
                                  max_sessions=maximum, daily_seconds=0)
                store.db.execute('UPDATE users SET revoked_before=? WHERE id=?', (time.time() - 1, uid))
            else:
                store.update_user(uid, status='active', role='user', max_sessions=maximum,
                                  daily_seconds=0, display_name=str(user.get('display_name', uid))[:64])
            for mode in ('qa', 'delegation'):
                prompt = data.get('prompts', {}).get(mode)
                if prompt is not None:
                    if not isinstance(prompt, dict) or prompt.get('kind') not in ('append', 'replace') or not isinstance(prompt.get('instructions'), str):
                        raise ValueError('invalid prompt')
                    store.save_call_prompt(uid, mode, prompt['kind'], prompt['instructions'])
                else:
                    store.save_call_prompt(uid, mode)
            style = data.get('agent_style')
            if style is not None and not isinstance(style, str):
                raise ValueError('invalid agent style')
            store.save_agent_style(uid, style)
            self.expires[uid] = time.monotonic() + ttl
            return Response(200, {'access_token': store.sign_access(uid, ttl=ttl), 'expires_in': ttl})
        except (KeyError, ValueError, TypeError, AuthError):
            return Response(400, {'error': 'invalid_grant'})

    async def workspace(self, request):
        """Keep original workspace ticket/auth contracts on the same model machine."""
        from urllib.request import Request, build_opener, HTTPRedirectHandler
        from urllib.error import HTTPError
        base = self.workspace_url
        if not base:
            return Response(503, {'error': 'workspace_unavailable'})
        class NoRedirect(HTTPRedirectHandler):
            def redirect_request(self, *args):
                return None
        def fetch():
            headers = {}
            for field in ('authorization', 'content-type', 'origin'):
                value = request.header(field)
                if value:
                    headers[field] = value
            from urllib.parse import urlencode
            query = urlencode(request.query, doseq=True)
            path = request.path + ('?' + query if query else '')
            remote = Request(base + path, data=request.body if request.method not in ('GET', 'HEAD') else None,
                             method=request.method, headers=headers)
            try:
                result = build_opener(NoRedirect).open(remote, timeout=30)
            except HTTPError as error:
                result = error
            with result:
                body = result.read(32 * 1024 * 1024 + 1)
                if len(body) > 32 * 1024 * 1024:
                    return Response(413, {'error': 'workspace_response_large'})
                allowed = ('content-type', 'content-security-policy', 'x-content-type-options',
                           'location', 'access-control-allow-origin', 'content-disposition')
                outgoing = {key: result.headers[key] for key in allowed if key in result.headers}
                return Response(result.status, body, headers=outgoing)
        try:
            return await asyncio.to_thread(fetch)
        except OSError:
            return Response(503, {'error': 'workspace_unavailable'})

    async def handle(self, client):
        if client.request.path.split('?', 1)[0] == '/internal/mux':
            return await serve_multiplex(client, self.handle_logical, self.capacity * 2, 180,
                (None, 'livecode.pcm.v1', 'livecode.opus.v1', 'livecode.agent.v1'))
        # Only authenticated, node-issued agent credentials can enter this path.
        return await self.gateway.handle(client)

    async def handle_logical(self, client):
        try:
            user, credential = self.gateway.store.authenticate_bearer(client.token or '')
            if self.expires.get(user['id'], 0) <= time.monotonic():
                raise AuthError('grant_expired')
        except AuthError:
            await client.send(json.dumps({'type': 'error', 'code': 'worker_grant_required'}))
            return
        if client.subprotocol == 'livecode.agent.v1':
            client.gateway_kind = 'agent'
        elif self.gateway.hosted.enabled:
            try:
                await self.prepare_hosted(client, user['id'])
            except (AuthError, asyncio.TimeoutError):
                await client.send(json.dumps({'type': 'error', 'code': 'hosted_unavailable'}))
                return
        client.gateway_user, client.gateway_credential = user, credential
        client.gateway_remote, client.gateway_client = 'edge', 'web'
        await self.gateway.any_ready()
        await self.gateway.handle(client)

    async def prepare_hosted(self, client, uid):
        if self.gateway.workers[0].kind == 'service':
            return
        first = await asyncio.wait_for(client.peek(), 10)
        if not isinstance(first, str) or len(first) > 262144:
            return
        try:
            frame = json.loads(first)
        except ValueError:
            return
        agent_id = 'srv-' + hashlib.sha256(uid.encode()).hexdigest()[:24]
        if not isinstance(frame, dict) or frame.get('type') != 'session.start' or frame.get('mode') != 'delegation' or frame.get('agent_id') != agent_id:
            return
        async with self.hosted_locks.setdefault(uid, asyncio.Lock()):
            if any(s.user == uid and s.link is not None for s in self.gateway.sessions.values()):
                return
            previous = self.gateway.agents.online.get((uid, agent_id))
            status = await self.gateway.hosted.start(uid)
            if status.get('recreated') and previous:
                await previous.ws.close(1000, 'hosted worker renewed')
            deadline = time.monotonic() + 40
            while time.monotonic() < deadline:
                current = self.gateway.agents.online.get((uid, agent_id))
                if current is not None and (not status.get('recreated') or current is not previous):
                    return
                await asyncio.sleep(.1)
            raise AuthError('hosted_unavailable', 503)

    async def process_request(self, connection, request):
        path = request.path.split('?', 1)[0]
        if path == '/internal/mux':
            return None
        if path in ('/healthz', '/status'):
            worker = self.gateway.workers[0]
            if path == '/status':
                status, body = await http_get(worker.status_url)
                return connection.respond(status or 503, body.decode() if status else 'unavailable')
            ready = await self.gateway.any_ready()
            return connection.respond(200 if ready else 503, 'ready' if ready else 'unavailable')
        if path != '/agent':
            return connection.respond(404, 'not found')
        return await self.gateway.process_request(connection, request)

    def select_subprotocol(self, connection, offered):
        if connection.request.path.split('?', 1)[0] == '/internal/mux':
            return MUX_PROTOCOL if MUX_PROTOCOL in offered else None
        return self.gateway.select_subprotocol(connection, offered)

    async def reap(self):
        while True:
            for uid, expiry in list(self.expires.items()):
                async with self.locks.setdefault(uid, asyncio.Lock()):
                    preparing = self.hosted_locks.get(uid)
                    if self.expires.get(uid, 0) > time.monotonic() or (preparing and preparing.locked()) or any(s.user == uid for s in self.gateway.sessions.values()):
                        continue
                    if self.gateway.hosted.enabled:
                        with contextlib.suppress(Exception):
                            await self.gateway.hosted.stop(uid)
                    self.gateway.store.update_user(uid, status='disabled')
                    await self.gateway.agents.revoke(self.gateway.store)
                    # This is the worker's disposable projection, never the edge account store.
                    with self.gateway.store.tx():
                        for table in ('refresh_tokens', 'api_keys', 'memories', 'prompt_tests', 'call_prompts',
                                      'agent_styles', 'prompt_blocks', 'voiceprints', 'conversations', 'usage', 'audit'):
                            self.gateway.store.db.execute(f'DELETE FROM {table} WHERE user_id=?', (uid,))
                        self.gateway.store.db.execute('DELETE FROM users WHERE id=?', (uid,))
                    self.expires.pop(uid, None)
                self.hosted_locks.pop(uid, None)
            await asyncio.sleep(1)


async def main(args):
    # Runtime account projection, signing key and histories are disposable on restart.
    with tempfile.TemporaryDirectory(prefix='amphionlive-harness-') as directory:
        root = Path(directory)
        store = AuthStore(root / 'auth.db', root / 'signing-key', legacy_enabled=False)
        harness = WorkerHarness(store, args.model, args.capacity,
                                read_secret_file(args.secret_file, 'Worker secret'), kind=args.kind)
        class InternalApi:
            async def handle(self, request):
                return await harness.handle_http(request)
        SniffingConnection.api = InternalApi()
        tasks = [asyncio.create_task(harness.reap()), asyncio.create_task(harness.gateway.poll_status())]
        tls = None
        if args.tls_cert or args.tls_key:
            if not args.tls_cert or not args.tls_key:
                raise ValueError('Both worker TLS certificate and key are required')
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(args.tls_cert, args.tls_key)
        try:
            async with serve(harness.handle, args.host, args.port, process_request=harness.process_request,
                             select_subprotocol=harness.select_subprotocol, create_connection=SniffingConnection,
                             max_size=2**22, compression=None, ssl=tls):
                await asyncio.Future()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await harness.gateway.transport.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=8876)
    parser.add_argument('--model', required=True)
    parser.add_argument('--capacity', type=int, default=1)
    parser.add_argument('--secret-file', required=True)
    parser.add_argument('--tls-cert')
    parser.add_argument('--tls-key')
    parser.add_argument('--kind', choices=('workspace', 'service'), default='workspace')
    asyncio.run(main(parser.parse_args()))
