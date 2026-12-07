"""Supervise only this worker's model, CPU Harness and health-gated registration agent."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import threading
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]


def start_ticks(pid):
    path = Path(f'/proc/{pid}/stat')
    if path.exists():
        return path.read_text().split(') ', 1)[1].split()[19]
    value = subprocess.check_output(['ps', '-p', str(pid), '-o', 'lstart='], text=True).strip()
    if not value:
        raise ProcessLookupError(pid)
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path)
    parser.add_argument('--stop', action='store_true')
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    runtime = Path(config['runtime_dir'])
    state = runtime / 'launcher.json'
    if args.stop:
        if not state.exists():
            return 0
        saved = json.loads(state.read_text())
        try:
            if start_ticks(saved['pid']) != saved['start_ticks']:
                raise ValueError('Recorded launcher PID was reused; refusing to signal it')
            os.kill(saved['pid'], signal.SIGTERM)
        except ProcessLookupError:
            return 0
        except FileNotFoundError:
            return 0
        print('Drain requested; model remains running until existing calls finish.')
        return 0
    if args.config.stat().st_mode & 0o077:
        raise ValueError('Worker configuration must have mode 0600')
    runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = (runtime / 'launcher.lock').open('w')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    capacity = config.get('capacity', 1)
    if type(capacity) is not int or not 1 <= capacity <= 1024:
        raise ValueError('Invalid capacity')
    model_port, harness_port = config.get('model_port', 8766), config.get('harness_port', 8876)
    harness_host = config['harness_host']
    for host, port in [('127.0.0.1', model_port), (harness_host, harness_port)]:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind((host, port))
    token = Path(config['registry_token_file'])
    if token.stat().st_mode & 0o077 or len(token.read_text().strip()) < 32:
        raise ValueError('Registry token must be private (0600) and at least 32 characters')
    tls_cert, tls_key = config.get('harness_tls_cert'), config.get('harness_tls_key')
    if bool(tls_cert) != bool(tls_key):
        raise ValueError('harness_tls_cert and harness_tls_key must be configured together')
    python = config.get('python', sys.executable)
    control_python = config.get('control_python', sys.executable)
    extra = config.get('model_args', [])
    if not isinstance(extra, list) or not all(isinstance(a, str) for a in extra):
        raise ValueError('model_args must be an array of arguments')
    reserved = ('--host', '--port', '--checkpoint', '--max-sessions', '--service-checkpoint', '--service-port')
    if any(a.split('=', 1)[0] in reserved for a in extra):
        raise ValueError('Model endpoint/capacity arguments are managed by the launcher')
    mode = config.get('model_mode', 'batched')
    if mode != 'batched':
        raise ValueError('Registered workers require batched mode for readiness and trusted account prompts; use capacity 1 for a single session')
    env = dict(os.environ, CUDA_VISIBLE_DEVICES=str(config.get('gpu', 0)),
               PYTHONPATH=str(ROOT / 'model_serving') + os.pathsep + os.environ.get('PYTHONPATH', ''),
               DUPLEX_REGISTRY_TOKEN_FILE=str(token))
    # Operator-owned private configuration, not command-line credentials.
    env.update({str(k): str(v) for k, v in config.get('environment', {}).items()})
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    children, logs = [], []
    state.write_text(json.dumps({'pid': os.getpid(), 'start_ticks': start_ticks(os.getpid())}))
    state.chmod(0o600)

    def spawn(name, command):
        log = (runtime / f'{name}.log').open('ab', buffering=0)
        os.chmod(log.name, 0o600)
        logs.append(log)
        child = subprocess.Popen(command, cwd=ROOT / 'model_serving' if name == 'model' else ROOT,
                                 env=env, stdin=subprocess.DEVNULL,
                                 stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        children.append(child)
        return child

    def ready(url):
        deadline = time.monotonic() + config.get('startup_timeout', 1800)
        while not stop.is_set():
            if any(child.poll() is not None for child in children):
                raise RuntimeError('Worker component exited; inspect private component logs')
            try:
                with urlopen(url, timeout=2) as response:
                    if response.status == 200:
                        return
            except OSError:
                pass
            if time.monotonic() >= deadline:
                raise TimeoutError('Worker readiness timed out')
            stop.wait(.5)
        raise InterruptedError('Worker startup cancelled')

    registrar = None
    try:
        module = 'amphionlive1.batched_server' if mode == 'batched' else 'amphionlive1.server'
        command = [python, '-m', module, '--checkpoint', config['checkpoint'], '--host', '127.0.0.1', '--port', str(model_port)]
        if mode == 'batched':
            command += ['--max-sessions', str(capacity), '--account-prompt-test']
        spawn('model', command + extra)
        ready(f'http://127.0.0.1:{model_port}/healthz')
        harness_command = [control_python, 'gateway/worker_harness.py', '--host', harness_host,
              '--port', str(harness_port), '--model', f'ws://127.0.0.1:{model_port}/internal/mux',
              '--capacity', str(capacity), '--secret-file', str(token)]
        if tls_cert:
            harness_command += ['--tls-cert', tls_cert, '--tls-key', tls_key]
        spawn('harness', harness_command)
        if tls_cert:
            from urllib.parse import urlsplit, urlunsplit
            target = urlsplit(config['worker_url'])
            if target.scheme != 'wss':
                raise ValueError('TLS Harness requires a wss worker_url')
            health = config.get('harness_health_url') or urlunsplit(('https', target.netloc, '/healthz', '', ''))
        else:
            health = config.get('harness_health_url') or f'http://{harness_host}:{harness_port}/healthz'
        ready(health)
        registration_command = [control_python, 'gateway/register_worker.py', '--gateway', config['gateway'],
            '--name', config['name'], '--url', config['worker_url'], '--capacity', str(capacity),
            '--health-url', health, '--drain-timeout', '120']
        registrar = spawn('registration', registration_command)
        print('Model and Harness ready; registration and heartbeats started.', flush=True)
        while not stop.wait(.5):
            if registrar.poll() is not None and all(child.poll() is None for child in children[:2]):
                children.remove(registrar)
                print('Registration agent exited; restarting heartbeat agent without reloading model.', flush=True)
                if stop.wait(5):
                    break
                registrar = spawn('registration', registration_command)
            if any(child.poll() is not None for child in children):
                raise RuntimeError('Worker component exited; inspect private component logs')
    finally:
        if registrar and registrar.poll() is None:
            os.killpg(registrar.pid, signal.SIGTERM)
            try:
                registrar.wait(timeout=130)
            except subprocess.TimeoutExpired:
                # No confirmed drain: leave model/Harness alive instead of destroying active calls.
                print('Drain did not finish; model/Harness retained. Inspect registration.log.', file=sys.stderr)
                return 1
        if registrar and registrar.returncode != 0:
            print('Drain failed; model/Harness retained for manual recovery.', file=sys.stderr)
            return 1
        for child in reversed(children):
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
        state.unlink(missing_ok=True)
        for log in logs:
            log.close()
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (ValueError, OSError, RuntimeError, TimeoutError, InterruptedError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
