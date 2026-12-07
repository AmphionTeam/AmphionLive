"""Real subprocess lifecycle: readiness ordering, signal drain, owned children cleanup."""
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


def free_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        return listener.getsockname()[1]


class LauncherTests(unittest.TestCase):
    def test_invalid_worker_contract_refuses_before_launching_children(self):
        for extra, error in [({'harness_tls_cert': '/missing/certificate'}, 'must be configured together'),
                             ({'model_mode': 'single'}, 'Registered workers require batched mode')]:
            with self.subTest(extra=extra), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                token = root / 'token'
                token.write_text('x' * 40)
                token.chmod(0o600)
                config = root / 'worker.json'
                config.write_text(json.dumps(dict(runtime_dir=str(root / 'run'),
                    registry_token_file=str(token), harness_host='127.0.0.1',
                    model_port=0, harness_port=0, **extra)))
                config.chmod(0o600)
                result = subprocess.run([sys.executable, str(ROOT / 'model_serving/scripts/worker_launcher.py'), str(config)],
                    capture_output=True, text=True)
                self.assertEqual(result.returncode, 1)
                self.assertIn(error, result.stderr)
                self.assertFalse((root / 'run/model.log').exists())
                self.assertFalse((root / 'run/launcher.json').exists())

    def test_one_command_ready_registration_and_graceful_stop(self):
        self.run_lifecycle(False)

    def test_model_crash_exits_nonzero_after_draining_for_supervisor_restart(self):
        self.run_lifecycle(True)

    def test_heartbeat_crash_restarts_without_reloading_model(self):
        self.run_lifecycle(False, True)

    def run_lifecycle(self, crash, heartbeat_crash=False):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            fake = root / 'fake-python'
            fake.write_text('''#!''' + sys.executable + '''
import http.server,signal,sys,os
from pathlib import Path
args=sys.argv[1:]
if 'gateway/register_worker.py' in args:
    if os.environ.get('CRASH_HEARTBEAT') == '1':
        seen=Path(os.environ['EVENTS']+'.crashed')
        if not seen.exists():
            seen.write_text('once');raise SystemExit(7)
    Path(os.environ['EVENTS']).write_text('registered')
    def stop(*_):
        Path(os.environ['EVENTS']).write_text('drained')
        raise SystemExit(0)
    signal.signal(signal.SIGTERM,stop)
    signal.pause()
else:
    if '-m' in args:
        with open(os.environ['EVENTS']+'.models','a') as f:f.write('model\\n')
    if os.environ.get('CRASH_MODEL') == '1' and '-m' in args:
        import threading
        threading.Timer(2,lambda:os._exit(7)).start()
    port=int(args[args.index('--port')+1])
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200);self.end_headers();self.wfile.write(b'ready')
        def log_message(self,*_):pass
    http.server.HTTPServer(('127.0.0.1',port),Handler).serve_forever()
''')
            fake.chmod(0o700)
            token = root / 'token'
            token.write_text('x' * 40)
            token.chmod(0o600)
            ports = [free_port(), free_port()]
            config = root / 'worker.json'
            config.write_text(json.dumps(dict(runtime_dir=str(root / 'run'), python=str(fake), control_python=str(fake),
                checkpoint=str(root), registry_token_file=str(token), harness_host='127.0.0.1',
                model_port=ports[0], harness_port=ports[1], gateway='https://gateway.example.com',
                worker_url=f'ws://127.0.0.1:{ports[1]}/internal/mux', name='test',
                environment={'EVENTS': str(root / 'events'), 'CRASH_MODEL': '1' if crash else '0', 'CRASH_HEARTBEAT': '1' if heartbeat_crash else '0'}, startup_timeout=5)))
            config.chmod(0o600)
            process = subprocess.Popen([sys.executable, str(ROOT / 'model_serving/scripts/worker_launcher.py'), str(config)],
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                deadline = time.monotonic() + 10
                while not (root / 'events').exists() and time.monotonic() < deadline:
                    if process.poll() is not None:
                        self.fail(process.communicate()[1])
                    time.sleep(.02)
                self.assertEqual((root / 'events').read_text(), 'registered')
                if not crash:
                    stop = subprocess.run([sys.executable, str(ROOT / 'model_serving/scripts/worker_launcher.py'), str(config), '--stop'], capture_output=True, text=True)
                    self.assertEqual(stop.returncode, 0, stop.stderr)
                process.communicate(timeout=10)
                self.assertEqual(process.returncode, 1 if crash else 0)
                self.assertEqual((root / 'events').read_text(), 'drained')
                self.assertEqual((root/'events.models').read_text().splitlines(), ['model'])
                self.assertFalse((root / 'run/launcher.json').exists())
                for port in ports:
                    with socket.socket() as client:
                        self.assertNotEqual(client.connect_ex(('127.0.0.1', port)), 0)
            finally:
                if process.poll() is None:
                    process.send_signal(signal.SIGTERM)
                    process.communicate(timeout=10)

if __name__ == '__main__':unittest.main()
