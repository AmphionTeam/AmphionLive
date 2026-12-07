"""Install isolated environments when missing, then supervise the worker with Supervisor."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]


def run(command, **kwargs):
    subprocess.run(list(map(str, command)), check=True, **kwargs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path)
    parser.add_argument('--stop', action='store_true')
    args = parser.parse_args()
    if sys.version_info < (3, 10):
        raise SystemExit('Bootstrap needs Python 3.10 or newer; it installs isolated Python 3.12 for the model.')
    source = args.config.resolve()
    if source.stat().st_mode & 0o077:
        raise SystemExit('Worker configuration must have mode 0600')
    config = json.loads(source.read_text())
    runtime = Path(config['runtime_dir']).resolve()
    runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    control = runtime / 'control-env/bin/python'
    supervisor_config = runtime / 'supervisord.conf'
    if args.stop:
        run([control, '-m', 'supervisor.supervisorctl', '-c', supervisor_config, 'shutdown'])
        return
    # Refuse a second bootstrap while another instance owns this runtime.
    import fcntl
    lock = (runtime / 'bootstrap.lock').open('w')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if not control.exists():
        run([sys.executable, '-m', 'venv', runtime / 'control-env'])
    ready = subprocess.run([control, '-c', 'import supervisor, websockets, uv'], capture_output=True)
    if ready.returncode:
        run([control, '-m', 'pip', 'install', 'supervisor==4.3.0', 'uv==0.9.16', '-r', ROOT / 'gateway/requirements.txt'])
    socket_path = runtime / 'supervisor.sock'
    if socket_path.exists():
        status = subprocess.run([control, '-m', 'supervisor.supervisorctl', '-c', supervisor_config, 'status'], capture_output=True, text=True)
        if status.returncode in (0, 3) and status.stdout.startswith('worker'):
            if any(state in status.stdout for state in ('STOPPED', 'EXITED', 'FATAL')):
                run([control, '-m', 'supervisor.supervisorctl', '-c', supervisor_config, 'start', 'worker'])
            else:
                print(status.stdout, end='')
            return
    if not shutil.which('nvidia-smi'):
        raise SystemExit('NVIDIA driver not found. Install the host GPU driver first; bootstrap never upgrades drivers or reboots this machine.')
    run(['nvidia-smi', '--query-gpu=name', '--format=csv,noheader'])
    model = Path(config.get('python', str(runtime / 'model-env/bin/python')))
    if not model.exists():
        run([control, '-m', 'uv', 'python', 'install', '3.12'])
        base = subprocess.check_output([control, '-m', 'uv', 'python', 'find', '3.12'], text=True).strip()
        run([base, '-m', 'venv', model.parent.parent])
    fingerprint = hashlib.sha256(b''.join((ROOT / 'model_serving' / name).read_bytes()
        for name in ('requirements.txt', 'requirements-nemo.txt', 'constraints.txt'))).hexdigest()
    stamp = model.parent.parent / '.amphionlive-environment'
    if not stamp.exists() or stamp.read_text().strip() != fingerprint:
        env = dict(os.environ, AMPHIONLIVE_USE_VENV='1', AMPHIONLIVE_BOOTSTRAP_PYTHON=str(model),
                   PYTHONPATH=str(ROOT / 'model_serving'))
        healthy = subprocess.run([model, ROOT / 'model_serving/scripts/check_env.py'], env=env,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if healthy.returncode:
            # Reuse the project's pinned CUDA/Torch/NeMo/dots environment setup.
            run(['bash', ROOT / 'model_serving/scripts/setup_env.sh', model.parent.parent], env=env)
        stamp.write_text(fingerprint)
    checkpoint = Path(config['checkpoint'])
    if not checkpoint.exists():
        if not config.get('model_repository'):
            raise SystemExit('Checkpoint missing: configure model_repository to download it, or provide an existing checkpoint.')
        run([model, '-c', 'from huggingface_hub import snapshot_download; import sys; snapshot_download(sys.argv[1],local_dir=sys.argv[2])', config['model_repository'], checkpoint])
    effective = runtime / 'worker-effective.json'
    effective.write_text(json.dumps(dict(config, python=str(model), control_python=str(control))))
    effective.chmod(0o600)
    # Supervisor command strings use shell-like quoting; escape interpolation separately.
    import shlex
    command = ' '.join(shlex.quote(str(x)) for x in [control, ROOT / 'model_serving/scripts/worker_launcher.py', effective]).replace('%', '%%')
    text = f'''[unix_http_server]
file={socket_path}
chmod=0600
[supervisord]
pidfile={runtime / 'supervisord.pid'}
logfile={runtime / 'supervisord.log'}
childlogdir={runtime}
[rpcinterface:supervisor]
supervisor.rpcinterface_factory=supervisor.rpcinterface:make_main_rpcinterface
[supervisorctl]
serverurl=unix://{socket_path}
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
'''
    supervisor_config.write_text(text)
    supervisor_config.chmod(0o600)
    run([control, '-m', 'supervisor.supervisord', '-c', supervisor_config])
    print(f'Worker started under Supervisor. Logs: {runtime}')


if __name__ == '__main__':
    main()
