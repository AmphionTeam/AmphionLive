"""Actual Supervisor restarts the actual launcher after its synthetic GPU child fails."""
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from test_worker_launcher import free_port, ROOT


@unittest.skipUnless(importlib.util.find_spec('supervisor'), 'Install Supervisor for process restart acceptance')
class SupervisorTests(unittest.TestCase):
    def test_model_failure_restarts_worker_and_stop_drains(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            fake = root / 'fake-python'
            fake.write_text('#!' + sys.executable + '''
import http.server,signal,sys,os,threading
from pathlib import Path
args=sys.argv[1:]
if 'gateway/register_worker.py' in args:
    def stop(*_):
        with open(os.environ['DRAINED'],'a') as f:f.write('drained\\n')
        raise SystemExit(0)
    signal.signal(signal.SIGTERM,stop)
    signal.pause()
else:
    if '-m' in args:
        starts=Path(os.environ['STARTS'])
        old=starts.read_text() if starts.exists() else ''
        starts.write_text(old+str(os.getpid())+'\\n')
        if not old:threading.Timer(3,lambda:os._exit(7)).start()
    port=int(args[args.index('--port')+1])
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):self.send_response(200);self.end_headers();self.wfile.write(b'ready')
        def log_message(self,*_):pass
    http.server.HTTPServer.allow_reuse_address=True
    http.server.HTTPServer(('127.0.0.1',port),H).serve_forever()
''')
            fake.chmod(0o700)
            token=root/'token';token.write_text('x'*40);token.chmod(0o600)
            config=root/'worker.json'
            config.write_text(json.dumps(dict(runtime_dir=str(root/'run'), python=str(fake),control_python=str(fake),
                checkpoint=str(root),registry_token_file=str(token),harness_host='127.0.0.1',model_port=free_port(),
                harness_port=free_port(),gateway='https://gateway.example.com',worker_url='ws://127.0.0.1:9999/internal/mux',name='test',
                startup_timeout=5,environment={'STARTS':str(root/'starts'),'DRAINED':str(root/'drained')})))
            config.chmod(0o600)
            supervisor=root/'supervisord.conf'
            supervisor.write_text(f'''[supervisord]
nodaemon=true
logfile={root/'supervisor.log'}
pidfile={root/'supervisor.pid'}
[program:worker]
command={sys.executable} {ROOT/'model_serving/scripts/worker_launcher.py'} {config}
autorestart=unexpected
startsecs=0
stopwaitsecs=10
stdout_logfile={root/'out.log'}
stderr_logfile={root/'err.log'}
''')
            process=subprocess.Popen([sys.executable,'-m','supervisor.supervisord','-c',str(supervisor)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                deadline=time.monotonic()+20
                while time.monotonic()<deadline:
                    if (root/'starts').exists() and len((root/'starts').read_text().splitlines())>=2:break
                    time.sleep(.05)
                starts=(root/'starts').read_text().splitlines()
                self.assertEqual(len(starts),2, (root/'err.log').read_text() + (root/'supervisor.log').read_text())
                self.assertNotEqual(starts[0],starts[1])
                while time.monotonic() < deadline:
                    if (root/'out.log').exists() and (root/'out.log').read_text().count('registration and heartbeats started') >= 2:
                        break
                    time.sleep(.05)
                self.assertGreaterEqual((root/'out.log').read_text().count('registration and heartbeats started'), 2)
                process.send_signal(signal.SIGTERM)
                process.wait(timeout=15)
                self.assertEqual((root/'drained').read_text().splitlines(),['drained','drained'])
                self.assertFalse((root/'run/launcher.json').exists())
            finally:
                if process.poll() is None:
                    process.send_signal(signal.SIGTERM);process.wait(timeout=15)

if __name__=='__main__':unittest.main()
