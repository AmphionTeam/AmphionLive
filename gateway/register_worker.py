"""Register a model worker, maintain its lease and drain without terminating model calls."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import random
import signal
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class RegistryError(Exception):
    def __init__(self, status=0):
        self.status = status
        super().__init__('registry request failed' + (f' (HTTP {status})' if status else ''))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def registry_origin(value):
    url = urlsplit(value)
    try:
        loopback = url.hostname == 'localhost' or ipaddress.ip_address(url.hostname).is_loopback
    except ValueError:
        loopback = False
    if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password
            or url.path not in ('', '/') or url.query or url.fragment
            or (url.scheme == 'http' and not loopback)):
        raise ValueError('Gateway must be an HTTPS origin or loopback HTTP origin')
    return value.rstrip('/')


def read_token():
    filename = os.environ.get('DUPLEX_REGISTRY_TOKEN_FILE')
    if not filename:
        raise ValueError('DUPLEX_REGISTRY_TOKEN_FILE is required')
    path = Path(filename)
    if not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError('Registry token file must have mode 0600')
    token = path.read_text().strip()
    if len(token) < 32 or '\n' in token or '\r' in token:
        raise ValueError('Registry token must contain at least 32 characters')
    return token


class Registration:
    def __init__(self, gateway, name, url, capacity, kind, token, health_url=None,
                 opener=None, clock=time.monotonic, log=print):
        self.gateway = registry_origin(gateway)
        target = urlsplit(url)
        try:
            ipaddress.ip_address(target.hostname)
            port = target.port
        except (TypeError, ValueError) as error:
            raise ValueError('Worker requires an IP address and explicit port') from error
        if (target.scheme not in ('ws', 'wss') or not port or target.username or target.password
                or target.query or target.fragment or target.path != '/internal/mux'):
            raise ValueError('Worker URL must be ws(s)://IP:port/internal/mux')
        if not 1 <= capacity <= 1024 or kind not in ('workspace', 'service'):
            raise ValueError('Invalid capacity or worker kind')
        self.worker = dict(name=name, url=url, capacity=capacity, kind=kind, harness=True)
        self.token, self.lease, self.ttl = token, None, 6
        self.health_url = health_url or f'http://127.0.0.1:{port}/healthz'
        health = urlsplit(self.health_url)
        if health.scheme not in ('http', 'https') or not health.hostname or health.username or health.password:
            raise ValueError('Invalid health URL')
        self.opener = opener or build_opener(NoRedirect())
        self.clock, self.log, self.stop = clock, log, threading.Event()

    def healthy(self):
        try:
            with self.opener.open(Request(self.health_url), timeout=3) as response:
                return response.status == 200
        except (HTTPError, URLError, OSError):
            return False

    def post(self, action, data):
        request = Request(self.gateway + '/admin/workers/' + action,
                          data=json.dumps(data).encode(), method='POST',
                          headers={'Authorization': 'Bearer ' + self.token,
                                   'Content-Type': 'application/json'})
        try:
            with self.opener.open(request, timeout=5) as response:
                payload = response.read(65537)
                if len(payload) > 65536:
                    raise RegistryError()
                result = json.loads(payload)
                if not isinstance(result, dict) or result.get('ok') is not True:
                    raise RegistryError()
                return result
        except HTTPError as error:
            raise RegistryError(error.code) from None
        except (URLError, OSError, ValueError):
            raise RegistryError() from None

    def tick(self):
        if not self.healthy():
            self.log('Model unhealthy; withholding registration/heartbeat.')
            return
        if self.lease is None:
            result = self.post('register', self.worker)
            lease, ttl = result.get('lease'), result.get('ttl')
            if not isinstance(lease, str) or not lease or type(ttl) not in (int, float) or ttl < 6:
                raise RegistryError()
            self.lease, self.ttl = lease, ttl
            self.log('Worker registered.')
        else:
            try:
                result = self.post('heartbeat', dict(name=self.worker['name'], lease=self.lease))
                self.ttl = result.get('ttl', self.ttl)
            except RegistryError as error:
                if error.status == 409:
                    self.lease = None
                raise

    def drain(self, timeout):
        if self.lease is None:
            return True
        deadline = self.clock() + timeout
        while True:
            try:
                identity = dict(name=self.worker['name'], lease=self.lease)
                result = self.post('drain', identity)
                if result.get('active') == 0:
                    self.log('Worker drained; model process was not stopped.')
                    return True
                # Draining instances keep their lease, even when model health becomes unhealthy.
                self.post('heartbeat', identity)
            except RegistryError as error:
                self.log(str(error))
                if error.status == 409:
                    self.log('Lease lost while draining; no new worker registration attempted.')
                    return False
            if self.clock() >= deadline:
                self.log('Drain timeout; existing calls and model process were not terminated.')
                return False
            time.sleep(min(self.ttl / 3, 2, max(0, deadline - self.clock())))

    def run(self, drain_timeout=120):
        while not self.stop.is_set():
            try:
                self.tick()
            except RegistryError as error:
                self.log(str(error))
            self.stop.wait(min(10, self.ttl / 3) * random.uniform(0.8, 1.0))
        return 0 if self.drain(drain_timeout) else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--gateway', required=True)
    parser.add_argument('--name', required=True)
    parser.add_argument('--url', required=True)
    parser.add_argument('--capacity', type=int, required=True)
    parser.add_argument('--kind', choices=['workspace', 'service'], default='workspace')
    parser.add_argument('--health-url', help='Local model readiness endpoint; default loopback worker port /healthz')
    parser.add_argument('--drain-timeout', type=float, default=120)
    args = parser.parse_args(argv)
    try:
        if args.drain_timeout < 0:
            raise ValueError('Drain timeout must be nonnegative')
        agent = Registration(args.gateway, args.name, args.url, args.capacity, args.kind,
                             read_token(), args.health_url)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: agent.stop.set())
    return agent.run(args.drain_timeout)


if __name__ == '__main__':
    raise SystemExit(main())
