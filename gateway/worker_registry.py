"""Authenticated ephemeral worker leases; existing calls retain their Worker object."""
import hmac
import ipaddress
import json
import re
import secrets
import time
from urllib.parse import urlsplit


class WorkerRegistry:
    def __init__(self, gateway, worker_type, token, networks, ttl=30, clock=time.monotonic):
        if len(token) < 32 or not networks or ttl < 6:
            raise ValueError('Registry requires a strong token, allowed networks and TTL >= 6')
        self.gateway, self.worker_type, self.token = gateway, worker_type, token
        self.networks = [ipaddress.ip_network(n.strip()) for n in networks.split(',')]
        self.ttl, self.clock, self.entries = ttl, clock, {}
        self.retired = {}

    def eligible(self, worker):
        entry = self.entries.get(worker.name)
        return entry is None or (entry['worker'] is worker and not entry['draining']
                                 and entry['expires'] > self.clock())

    def target(self, value):
        url = urlsplit(value)
        if url.scheme not in ('ws', 'wss') or url.username or url.password or url.query or url.fragment:
            raise ValueError('Invalid worker URL')
        address = ipaddress.ip_address(url.hostname)
        if not any(address in network for network in self.networks):
            raise ValueError('Worker address outside allowed networks')
        if url.port is None or not 1 <= url.port <= 65535:
            raise ValueError('Worker port required')
        return value

    async def sweep(self):
        for name, entry in list(self.entries.items()):
            worker = entry['worker']
            if entry['expires'] <= self.clock() and worker.active == 0:
                pool = getattr(self.gateway, 'transport', None)
                if pool and not await pool.close_worker(worker):
                    continue
                self.retired[name] = dict(name=name, url=worker.url, kind=worker.kind,
                    capacity=worker.capacity, harness=getattr(worker, 'harness', False),
                    expired_at=entry['expires'])
                while len(self.retired) > 1024:
                    self.retired.pop(next(iter(self.retired)))
                self.gateway.workers.remove(worker)
                del self.entries[name]

    async def handle(self, request, response):
        if request.header('origin') or not hmac.compare_digest(
                request.header('authorization') or '', 'Bearer ' + self.token):
            return response(403, {'ok': False, 'error': 'registry_forbidden'})
        if request.method == 'GET' and request.path == '/admin/workers':
            return response(200, {'workers': [dict(name=name, url=e['worker'].url,
                capacity=e['worker'].capacity, active=e['worker'].active,
                ready=bool(e['worker'].ready) and self.eligible(e['worker']),
                draining=e['draining'], expires_in=max(0, e['expires'] - self.clock()))
                for name, e in self.entries.items()]})
        if request.method != 'POST':
            return response(405, {'ok': False, 'error': 'method'})
        await self.sweep()
        try:
            data = json.loads(request.body)
            if not isinstance(data, dict):
                raise ValueError('Object required')
            name = data.get('name')
            if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,80}', name):
                raise ValueError('Invalid worker name')
            if request.path == '/admin/workers/register':
                if any(w.name == name for w in self.gateway.workers):
                    return response(409, {'ok': False, 'error': 'worker_exists'})
                if len(self.entries) >= 1024:
                    return response(503, {'ok': False, 'error': 'registry_full'})
                url, capacity = self.target(data.get('url', '')), data.get('capacity')
                endpoint = urlsplit(url)
                if endpoint.path != '/internal/mux' or any(
                        (urlsplit(w.url).scheme, urlsplit(w.url).hostname, urlsplit(w.url).port)
                        == (endpoint.scheme, endpoint.hostname, endpoint.port) for w in self.gateway.workers):
                    raise ValueError('Duplicate or invalid worker endpoint')
                if type(capacity) is not int or not 1 <= capacity <= 1024:
                    raise ValueError('Invalid capacity')
                kind = data.get('kind', 'workspace')
                if kind not in ('workspace', 'service'):
                    raise ValueError('Invalid kind')
                worker = self.worker_type(name, url, capacity, kind=kind)
                worker.transport = 'mux'
                if type(data.get('harness', False)) is not bool:
                    raise ValueError('Invalid harness capability')
                worker.harness = data.get('harness', False)
                worker.status_url = worker.health_url.rsplit('/', 1)[0] + '/status'
                entry = dict(worker=worker, lease=secrets.token_urlsafe(32),
                             expires=self.clock() + self.ttl, draining=False)
                self.entries[name] = entry
                self.retired.pop(name, None)
                self.gateway.workers.append(worker)
                await self.gateway.notify()
                return response(201, dict(ok=True, lease=entry['lease'], ttl=self.ttl))
            entry = self.entries.get(name)
            if not entry or not isinstance(data.get('lease'), str) or not hmac.compare_digest(entry['lease'], data['lease']):
                return response(409, {'ok': False, 'error': 'lease_lost'})
            if request.path == '/admin/workers/heartbeat':
                if entry['expires'] <= self.clock():
                    return response(409, {'ok': False, 'error': 'lease_expired'})
                entry['expires'] = self.clock() + self.ttl
                await self.gateway.notify()
                return response(200, dict(ok=True, ttl=self.ttl))
            if request.path == '/admin/workers/drain':
                entry['draining'] = True
                await self.gateway.notify()
                worker = entry['worker']
                pool = getattr(self.gateway, 'transport', None)
                active = max(worker.active, pool.pending(worker) if pool else 0)
                return response(200, dict(ok=True, active=active))
            return response(404, {'ok': False, 'error': 'not_found'})
        except (ValueError, TypeError, AttributeError):
            return response(400, {'ok': False, 'error': 'invalid_worker'})
