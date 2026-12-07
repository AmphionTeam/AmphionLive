"""Use baked environments and run Supervisor as PID 1; never install at container startup."""
import argparse
import json
import os
from pathlib import Path
import shlex
import sys
import ipaddress
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]


def prepare(source, model_python='/opt/model-env/bin/python', control_python='/opt/control-env/bin/python'):
    if source.stat().st_mode & 0o077:
        raise ValueError('Worker configuration must have mode 0600')
    config = json.loads(source.read_text())
    address = os.environ.get('AMPHIONLIVE_WORKER_URL')
    name = os.environ.get('AMPHIONLIVE_WORKER_NAME')
    if address:
        target = urlsplit(address)
        if (target.scheme not in ('ws', 'wss') or target.username or target.password
                or target.query or target.fragment or target.path != '/internal/mux'
                or target.port is None):
            raise ValueError('Invalid worker URL from Pod environment')
        ipaddress.ip_address(target.hostname)
        config['worker_url'] = address
    if name:
        if not re.fullmatch(r'[A-Za-z0-9._-]{1,80}', name):
            raise ValueError('Invalid worker name from Pod environment')
        config['name'] = name
    checkpoint = Path(config['checkpoint'])
    if not checkpoint.is_dir():
        raise ValueError('Mount the checkpoint directory before starting the worker')
    token = Path(config['registry_token_file'])
    if token.stat().st_mode & 0o077 or len(token.read_text().strip()) < 32:
        raise ValueError('Registry token must have mode 0600 and at least 32 characters')
    runtime = Path(config['runtime_dir'])
    runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    effective = runtime / 'container-worker.json'
    effective.write_text(json.dumps(dict(config, python=model_python, control_python=control_python)))
    effective.chmod(0o600)
    command = ' '.join(shlex.quote(str(value)) for value in
        (control_python, ROOT / 'model_serving/scripts/worker_launcher.py', effective)).replace('%', '%%')
    supervisor = runtime / 'container-supervisord.conf'
    supervisor.write_text(f'''[unix_http_server]
file={runtime / 'supervisor.sock'}
chmod=0600
[supervisord]
nodaemon=true
pidfile={runtime / 'supervisord.pid'}
logfile={runtime / 'supervisord.log'}
childlogdir={runtime}
[rpcinterface:supervisor]
supervisor.rpcinterface_factory=supervisor.rpcinterface:make_main_rpcinterface
[supervisorctl]
serverurl=unix://{runtime / 'supervisor.sock'}
[program:worker]
command={command}
autostart=true
autorestart=unexpected
exitcodes=0
startsecs=2
startretries=5
stopsignal=TERM
stopwaitsecs=150
stopasgroup=false
killasgroup=false
stdout_logfile={runtime / 'launcher.log'}
stderr_logfile={runtime / 'launcher-error.log'}
''')
    supervisor.chmod(0o600)
    return supervisor


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path)
    args = parser.parse_args()
    if sys.platform != 'linux':
        raise SystemExit('The GPU worker container requires Linux and NVIDIA Container Toolkit')
    control = '/opt/control-env/bin/python'
    supervisor = prepare(args.config)
    os.execv(control, [control, '-m', 'supervisor.supervisord', '-c', str(supervisor)])


if __name__ == '__main__':
    main()
