"""Tests for workspace_service.py (the H20 demo workspaces, 127.0.0.1:18869).

Runs as an ordinary user on Linux or macOS: `python3 -m unittest test_workspace_service` from this folder.

workspace_service.py is kept byte-identical to the H20 copy, so it is loaded from a temporary folder with a small
fake starter catalog (it reads demos/workspaces/ beside itself at import time). What is covered:

- the HMAC tickets (sign/verify): scope, expiry, tampering, identity format;
- safe(): dot segments, "..", symlinked components, leading slashes;
- filebytes()/listing(): symlinks, hard links, oversize files, node_modules and dotfiles;
- enter(): the warm-pool symlink check that runs before chroot, with chroot/setuid replaced by recorders;
- the request router: every authentication and origin check that has to fail before enter() is reached.

Not covered here: the real chroot + setuid(1000) and the fork-per-request server. They need root and a Linux host;
they are checked on the host after install (README.md, "安装后验证").
"""
import importlib.util
import io
import json
import os
import shutil
import tempfile
import time
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def load_service(tmp):
    """Copy workspace_service.py next to a fake demos/workspaces catalog and import it from there."""
    seeds = tmp / 'demos' / 'workspaces'
    for name in ('todo-list', 'fourhz'):
        (seeds / name).mkdir(parents=True)
        (seeds / name / 'index.html').write_text('<html><head></head><body>hi</body></html>')
    (seeds / 'todo-list' / 'todos.json').write_text('[]')
    (seeds / 'todo-list' / '.hidden').write_text('never copied')
    (seeds / 'workspaces.json').write_text(json.dumps([{'name': 'todo-list'}, {'name': 'fourhz'}]))
    shutil.copy(HERE / 'workspace_service.py', tmp / 'workspace_service.py')
    spec = importlib.util.spec_from_file_location(f'workspace_service_{id(tmp)}', tmp / 'workspace_service.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ServiceCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.ws = load_service(self.tmp)
        self.cwd = os.getcwd()
        self.addCleanup(os.chdir, self.cwd)
        self.work = self.tmp / 'work'
        self.work.mkdir()
        os.chdir(self.work)


class TicketTests(ServiceCase):
    identity = 'a' * 24

    def test_round_trip_and_scope(self):
        exp = int(time.time()) + 60
        token = self.ws.sign(self.identity, 'manage', exp)
        self.assertEqual(self.ws.verify(token, 'manage'), (self.identity, 'manage'))
        self.assertEqual(self.ws.verify(token), (self.identity, 'manage'))
        with self.assertRaises(PermissionError):
            self.ws.verify(token, 'todo-list')

    def test_preview_ticket_cannot_manage(self):
        token = self.ws.sign(self.identity, 'todo-list', int(time.time()) + 60)
        with self.assertRaises(PermissionError):
            self.ws.verify(token, 'manage')

    def test_expired(self):
        token = self.ws.sign(self.identity, 'manage', int(time.time()) - 1)
        with self.assertRaises(PermissionError):
            self.ws.verify(token, 'manage')

    def test_tampered_fields_and_digest(self):
        exp = int(time.time()) + 60
        token = self.ws.sign(self.identity, 'manage', exp)
        identity, scope, _, digest = token.split('.')
        forged = [
            f'{"b" * 24}.{scope}.{exp}.{digest}',          # someone else's account
            f'{identity}.{scope}.{exp + 3600}.{digest}',   # longer expiry
            token[:-1] + ('0' if token[-1] != '0' else '1'),
            token + '.x',
            '',
        ]
        for value in forged:
            with self.subTest(value=value), self.assertRaises(PermissionError):
                self.ws.verify(value, 'manage')

    def test_identity_must_be_24_hex(self):
        # The identity becomes a directory name under users/; nothing else may get through, even when signed.
        for identity in ('../../etc', 'A' * 24, 'a' * 23, 'a' * 25, '.' * 24):
            token = self.ws.sign(identity, 'manage', int(time.time()) + 60)
            with self.subTest(identity=identity), self.assertRaises(PermissionError):
                self.ws.verify(token, 'manage')

    def test_secret_is_per_process(self):
        # Tickets do not survive a restart: a second process (fresh import) rejects the first one's tickets.
        token = self.ws.sign(self.identity, 'manage', int(time.time()) + 60)
        other = load_service(Path(tempfile.mkdtemp()))
        with self.assertRaises(PermissionError):
            other.verify(token, 'manage')


class PathTests(ServiceCase):
    def test_safe_accepts_plain_paths(self):
        self.assertEqual(str(self.ws.safe('/index.html')), 'index.html')
        self.assertEqual(str(self.ws.safe('docs/a.md')), 'docs/a.md')
        self.assertEqual(str(self.ws.safe('///docs/a.md')), 'docs/a.md')

    def test_safe_rejects_dot_segments(self):
        for path in ('../etc/passwd', 'a/../../b', '.env', 'a/.git/config', '.navigate.json', '.demo-initialized', '..'):
            with self.subTest(path=path), self.assertRaises(FileNotFoundError):
                self.ws.safe(path)

    def test_safe_rejects_symlinked_components(self):
        os.mkdir('real')
        Path('real/a.txt').write_text('x')
        os.symlink('real', 'link')
        os.symlink('/etc/hosts', 'hosts')
        for path in ('link/a.txt', 'hosts', 'link'):
            with self.subTest(path=path), self.assertRaises(FileNotFoundError):
                self.ws.safe(path)
        self.assertEqual(str(self.ws.safe('real/a.txt')), 'real/a.txt')

    def test_filebytes_refuses_links_and_big_files(self):
        Path('ok.txt').write_bytes(b'hello')
        self.assertEqual(self.ws.filebytes('ok.txt', 10), b'hello')
        with self.assertRaises(FileNotFoundError):
            self.ws.filebytes('ok.txt', 4)
        os.link('ok.txt', 'hard.txt')  # a hard link could point at a file outside the project
        with self.assertRaises(FileNotFoundError):
            self.ws.filebytes('hard.txt', 10)
        os.symlink('/etc/hosts', 'sym.txt')
        with self.assertRaises(OSError):  # O_NOFOLLOW: ELOOP, answered 503 by the handler
            self.ws.filebytes('sym.txt', 10)
        os.mkdir('dir')
        with self.assertRaises(OSError):
            self.ws.filebytes('dir', 10)

    def test_listing_skips_hidden_links_and_node_modules(self):
        Path('index.html').write_text('x')
        Path('.secret').write_text('x')
        os.makedirs('node_modules/p')
        Path('node_modules/p/i.js').write_text('x')
        os.makedirs('.git')
        Path('.git/config').write_text('x')
        os.mkdir('src')
        Path('src/a.js').write_text('x')
        os.symlink('/etc', 'etc')
        os.symlink('/etc/hosts', 'src/hosts.txt')
        Path('one.png').write_bytes(b'x')
        os.link('one.png', 'two.png')
        self.assertEqual(sorted(r[0] for r in self.ws.listing()), ['index.html', 'src/a.js'])


class EnterTests(ServiceCase):
    """enter() up to the chroot: which directory it would confine the request to."""

    def setUp(self):
        super().setUp()
        self.users = self.tmp / 'users'
        (self.users / '.pool').mkdir(parents=True)
        self.ws.USERS = self.users
        self.calls = []
        for name in ('chroot', 'chdir', 'setgroups', 'setgid', 'setuid', 'fchown'):
            p = patch.object(self.ws.os, name, lambda *a, _n=name: self.calls.append((_n, a)))
            p.start()
            self.addCleanup(p.stop)

    def confined_to(self):
        fd = self.ws.enter('c' * 24, 'todo-list')
        self.addCleanup(os.close, fd)
        return Path(os.getcwd()).resolve()

    def test_creates_project_and_drops_to_1000(self):
        where = self.confined_to()
        self.assertEqual(where, self.users / ('c' * 24) / 'workspace' / 'amphion-demo-workspaces' / 'todo-list')
        names = [c[0] for c in self.calls]
        self.assertEqual(names[-5:], ['chroot', 'chdir', 'setgroups', 'setgid', 'setuid'])
        self.assertEqual(self.calls[-1], ('setuid', (1000,)))
        self.assertIn(('chroot', ('.',)), self.calls)

    def test_follows_a_warm_pool_link(self):
        pooled = self.users / '.pool' / ('d' * 32) / 'workspace'
        pooled.mkdir(parents=True)
        (self.users / ('c' * 24)).mkdir()
        os.symlink(pooled, self.users / ('c' * 24) / 'workspace')
        self.assertEqual(self.confined_to(), pooled / 'amphion-demo-workspaces' / 'todo-list')

    def test_refuses_a_link_out_of_the_pool(self):
        outside = self.tmp / 'elsewhere' / 'workspace'
        outside.mkdir(parents=True)
        bad_pool_name = self.users / '.pool' / 'not-hex' / 'workspace'
        bad_pool_name.mkdir(parents=True)
        wrong_leaf = self.users / '.pool' / ('d' * 32) / 'other'
        wrong_leaf.mkdir(parents=True)
        for target in (outside, bad_pool_name, wrong_leaf, Path('/')):
            account = self.users / ('c' * 24)
            shutil.rmtree(account, ignore_errors=True)
            account.mkdir()
            os.symlink(target, account / 'workspace')
            with self.subTest(target=str(target)), self.assertRaises(PermissionError):
                self.ws.enter('c' * 24, 'todo-list')
            self.assertNotIn('chroot', [c[0] for c in self.calls])

    def test_project_symlink_is_not_followed(self):
        base = self.users / ('c' * 24) / 'workspace' / 'amphion-demo-workspaces'
        base.mkdir(parents=True)
        os.symlink('/', base / 'todo-list')
        with self.assertRaises(OSError):  # O_NOFOLLOW on every level
            self.ws.enter('c' * 24, 'todo-list')
        self.assertNotIn('chroot', [c[0] for c in self.calls])


class RouteTests(ServiceCase):
    """Requests that must be refused before enter() (the chroot) is reached."""

    origin = 'https://livecode.amphiondev.com'

    def setUp(self):
        super().setUp()
        self.entered = []
        p = patch.object(self.ws, 'enter', lambda identity, name: self.entered.append((identity, name)) or 0)
        p.start()
        self.addCleanup(p.stop)
        self.manage = self.ws.sign('e' * 24, 'manage', int(time.time()) + 60)
        self.preview = self.ws.sign('e' * 24, 'todo-list', int(time.time()) + 60)

    def request(self, method, path, headers=None, body=b''):
        ws = self.ws
        sent = []

        class Probe(ws.Handler):
            def __init__(self):  # no socket
                self.command, self.path = method, path
                self.headers = Message()
                for k, v in (headers or {}).items():
                    self.headers[k] = v
                if body:
                    self.headers['Content-Length'] = str(len(body))
                self.rfile, self.wfile = io.BytesIO(body), io.BytesIO()

            def send(self, status, data=b'', typ='application/json', headers=None):
                sent.append(status)

        Probe().handle_request()
        return sent[0]

    def test_public_catalog(self):
        self.assertEqual(self.request('GET', '/demo/workspaces'), 200)
        self.assertEqual(self.entered, [])

    def test_manage_requires_manage_ticket(self):
        cases = [
            {},
            {'Authorization': 'Bearer nonsense'},
            {'Authorization': 'Bearer ' + self.preview},        # preview ticket is not a manage ticket
            {'Authorization': 'Bearer ' + self.ws.sign('e' * 24, 'manage', int(time.time()) - 5)},
        ]
        for headers in cases:
            with self.subTest(headers=headers):
                self.assertEqual(self.request('GET', '/demo/workspaces/todo-list/files', headers), 403)
        self.assertEqual(self.entered, [])

    def test_manage_ticket_without_bearer_prefix_is_accepted(self):
        # removeprefix() leaves a bare ticket as is; it is still the signed manage ticket, so this is not a bypass.
        Path('.demo-initialized').touch()
        with patch.object(self.ws, 'listing', lambda: []):
            self.assertEqual(self.request('GET', '/demo/workspaces/todo-list/version', {'Authorization': self.manage}), 200)

    def test_manage_unknown_workspace_or_shape(self):
        auth = {'Authorization': 'Bearer ' + self.manage}
        for path in ('/demo/workspaces/nope/files', '/demo/workspaces/../files', '/demo/workspaces/todo-list/files/x',
                     '/demo/other/todo-list/files', '/demo/x'):
            with self.subTest(path=path):
                self.assertEqual(self.request('GET', path, auth), 404)
        self.assertEqual(self.entered, [])

    def test_manage_post_requires_origin(self):
        auth = {'Authorization': 'Bearer ' + self.manage}
        self.assertEqual(self.request('POST', '/demo/workspaces/todo-list/reset', auth), 403)
        self.assertEqual(self.request('POST', '/demo/workspaces/todo-list/reset', {**auth, 'Origin': 'https://evil.example'}), 403)
        self.assertEqual(self.entered, [])

    def test_manage_valid_ticket_reaches_enter(self):
        Path('.demo-initialized').touch()
        Path('index.html').write_text('x')
        with patch.object(self.ws, 'listing', lambda: []):
            status = self.request('GET', '/demo/workspaces/todo-list/version', {'Authorization': 'Bearer ' + self.manage})
        self.assertEqual(status, 200)
        self.assertEqual(self.entered, [('e' * 24, 'todo-list')])

    def test_preview_ticket_checks(self):
        other = self.ws.sign('e' * 24, 'not-a-starter', int(time.time()) + 60)
        expired = self.ws.sign('e' * 24, 'todo-list', int(time.time()) - 5)
        self.assertEqual(self.request('GET', f'/demo-preview/{other}/index.html'), 403)
        self.assertEqual(self.request('GET', f'/demo-preview/{expired}/index.html'), 403)
        self.assertEqual(self.request('GET', '/demo-preview/garbage/index.html'), 403)
        # A manage ticket names no starter, so it cannot open a preview either.
        self.assertEqual(self.request('GET', f'/demo-preview/{self.manage}/index.html'), 403)
        self.assertEqual(self.entered, [])

    def test_preview_path_checks_after_enter(self):
        # Inside the (here: unconfined) project: hidden files and parent segments are 404, writes need Origin null.
        Path('.demo-initialized').touch()
        Path('index.html').write_text('<html><head></head></html>')
        Path('.navigate.json').write_text('{}')
        base = f'/demo-preview/{self.preview}/'
        self.assertEqual(self.request('GET', base + 'index.html'), 200)
        self.assertEqual(self.request('GET', base + '.navigate.json'), 404)
        self.assertEqual(self.request('GET', base + '..%2F..%2Fetc%2Fpasswd'), 404)
        self.assertEqual(self.request('PUT', base + 'todos.json', {'Origin': self.origin}, b'[]'), 403)
        self.assertEqual(self.request('PUT', base + 'index.html', {'Origin': 'null'}, b'[]'), 403)
        self.assertEqual(self.request('PUT', base + 'todos.json', {'Origin': 'null'}, b'not json'), 400)
        self.assertEqual(self.request('PUT', base + 'todos.json', {'Origin': 'null'}, b'[1]'), 200)
        self.assertEqual(Path('todos.json').read_bytes(), b'[1]')

    def test_session_requires_origin_and_bearer(self):
        with patch.object(self.ws, 'urlopen', side_effect=AssertionError('must not call /auth/me')):
            self.assertEqual(self.request('POST', '/demo/session', {'Authorization': 'Bearer x'}), 403)
            self.assertEqual(self.request('POST', '/demo/session', {'Origin': self.origin}), 403)
            self.assertEqual(self.request('POST', '/demo/session', {'Origin': 'https://evil.example', 'Authorization': 'Bearer x'}), 403)

    def test_session_inactive_user(self):
        def fake(status):
            class R(io.BytesIO):
                def __enter__(self): return self
                def __exit__(self, *a): return False
            return lambda req, timeout: R(json.dumps({'user': {'id': 'u1', 'status': status}}).encode())

        headers = {'Origin': self.origin, 'Authorization': 'Bearer x'}
        with patch.object(self.ws, 'urlopen', fake('disabled')):
            self.assertEqual(self.request('POST', '/demo/session', headers), 403)
        with patch.object(self.ws, 'urlopen', fake('active')):
            self.assertEqual(self.request('POST', '/demo/session', headers), 200)


if __name__ == '__main__':
    unittest.main()
