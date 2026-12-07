import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from urllib.parse import urlsplit, parse_qs
from urllib.request import urlopen, Request
from unittest.mock import patch
from kubernetes_executor import KubernetesAPI, KubernetesSupervisor
from supervisor import BoundedServer, handler, Failure


class KubernetesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.token = self.root / 'token'
        self.token.write_text('bound-controller-token')
        self.resources = {'pods': {'gpu-worker': {'metadata': {'name': 'gpu-worker', 'uid': 'worker-uid'},
                                                'spec': {'nodeName': 'node-1'}}}, 'secrets': {}}
        self.requests = []
        test = self
        class API(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def handle_request(self):
                test.requests.append((self.command, self.path, self.headers['Authorization']))
                parts = urlsplit(self.path).path.split('/')
                if parts[:5] != ['', 'api', 'v1', 'namespaces', 'workers']:
                    return self.reply(403, {})
                kind, name = parts[5], parts[6] if len(parts) > 6 else None
                if self.command == 'GET':
                    if name:
                        obj = test.resources[kind].get(name)
                        return self.reply(200 if obj else 404, obj or {})
                    selector = parse_qs(urlsplit(self.path).query).get('labelSelector', [''])[0]
                    labels = dict(item.split('=', 1) for item in selector.split(',') if item)
                    return self.reply(200, {'items': [r for r in test.resources[kind].values()
                        if all(r['metadata'].get('labels', {}).get(k) == v for k, v in labels.items())]})
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
                if self.command == 'POST':
                    name = body['metadata']['name']
                    if name in test.resources[kind]:return self.reply(409, {})
                    body['metadata']['uid'] = kind + '-' + name
                    test.resources[kind][name] = body
                    return self.reply(201, body)
                if self.command == 'DELETE':
                    existing = test.resources[kind].get(name)
                    if existing and body['preconditions']['uid'] != existing['metadata']['uid']:
                        return self.reply(409, {})
                    test.resources[kind].pop(name, None)
                    return self.reply(200, {})
            do_GET = do_POST = do_DELETE = handle_request
            def reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
        self.api_server = ThreadingHTTPServer(('127.0.0.1',0),API)
        threading.Thread(target=self.api_server.serve_forever,daemon=True).start()
        self.api = KubernetesAPI('workers', f'http://127.0.0.1:{self.api_server.server_port}',str(self.token),opener=urlopen)
        self.config = dict(root=str(self.root/'users'),namespace='workers',worker_pod='gpu-worker',worker_uid='worker-uid',
            node_name='node-1',workspace_pvc='worker-data',image='dsh-image@sha256:'+'1'*64,
            gateway_url='ws://172.16.1.2:8876/agent',bridge_host='172.16.1.2', model='test-model',
            provider_url='https://api.deepseek.com/v1',provider_key='real-provider-key-never-in-pod',management_token='management-secret')
        self.controller = KubernetesSupervisor(self.config,self.api)
        self.agent = 'srv-'+hashlib.sha256(b'alice').hexdigest()[:24]
        self.start = dict(user_id='alice',agent_id=self.agent,gateway_token='lch1.scoped-hosted-token')
        self.http = BoundedServer(('127.0.0.1',0),handler(self.controller))
        threading.Thread(target=self.http.serve_forever,daemon=True).start()

    def tearDown(self):
        self.http.shutdown();self.http.server_close();self.api_server.shutdown();self.api_server.server_close();self.temp.cleanup()

    def call(self,path,body):
        request=Request(f'http://127.0.0.1:{self.http.server_port}/internal/{path}',data=json.dumps(body).encode(),
            headers={'Authorization':'Bearer management-secret','Content-Type':'application/json'})
        with urlopen(request,timeout=3) as response:return response.read()

    def test_actual_http_start_isolated_sibling_and_stop_revoke(self):
        result=json.loads(self.call('start',self.start))
        self.assertEqual(result['state'],'running')
        state=self.controller.states['alice'];name=state['pod']
        pod=self.resources['pods'][name];spec=pod['spec'];container=spec['containers'][0]
        self.assertEqual({item['name']: item['value'] for item in container['env']},
            {'NARB_DISABLE_NATIVE_CACHE': '1', 'NPM_CONFIG_CACHE': '/workspace/.cache/npm',
             'PIP_CACHE_DIR': '/workspace/.cache/pip', 'XDG_CACHE_HOME': '/workspace/.cache'})
        self.assertFalse(spec['automountServiceAccountToken'])
        self.assertEqual(spec['affinity']['nodeAffinity']['requiredDuringSchedulingIgnoredDuringExecution']['nodeSelectorTerms'][0]['matchFields'][0]['values'],['node-1'])
        self.assertEqual(container['securityContext']['capabilities']['drop'],['ALL'])
        self.assertNotIn('nvidia.com/gpu',json.dumps(spec))
        self.assertNotIn('hostPath',json.dumps(spec))
        self.assertNotIn('docker',json.dumps(spec))
        config=json.loads(base64.b64decode(self.resources['secrets'][name]['data']['livecode.json']))
        self.assertEqual(config['gateway_token'],self.start['gateway_token'])
        self.assertNotIn(self.config['provider_key'],json.dumps(self.resources))
        self.assertEqual(self.controller.authorize_model(config['model_token']),self.agent)
        workspace=Path(state['directory'])/'workspace';(workspace/'answer.txt').write_text('saved task result')
        self.assertTrue(self.call('archive',{'user_id':'alice'}).startswith(b'PK'))
        self.call('stop',{'user_id':'alice'})
        self.assertNotIn(name,self.resources['pods']);self.assertNotIn(name,self.resources['secrets'])
        with self.assertRaises(Failure):self.controller.authorize_model(config['model_token'])

    def test_restart_gc_expiry_and_foreign_resource_protection(self):
        self.call('start',self.start)
        state=self.controller.states['alice'];name=state['pod']
        other={'metadata':{'name':'foreign','uid':'foreign','labels':{'amphionlive.ai/worker-uid':'other','app.kubernetes.io/component':'dsh'}}}
        self.resources['pods']['foreign']=other
        restarted=KubernetesSupervisor(self.config,self.api)
        self.assertEqual(restarted.status('alice')['state'],'running')
        restarted.states['alice']['expires']=time.time()-1
        restarted.reap_once()
        self.assertNotIn(name,self.resources['pods']);self.assertIn('foreign',self.resources['pods'])
        self.token.write_text('rotated-bound-token')
        self.api.request('GET','pods','gpu-worker')
        self.assertEqual(self.requests[-1][2],'Bearer rotated-bound-token')
        with self.assertRaises(Failure):restarted.delete_owned('pods','foreign')

    def test_disk_full_cannot_prevent_kubernetes_cleanup(self):
        self.controller.start(self.start)
        state = self.controller.states['alice']; name = state['pod']
        with patch.object(self.controller, 'save', side_effect=OSError(28, 'disk full')):
            self.assertEqual(self.controller.stop('alice')['state'], 'stopped')
        self.assertNotIn(name, self.resources['pods'])
        self.assertNotIn(name, self.resources['secrets'])
        with self.assertRaises(Failure):self.controller.authorize_model(state['model_token'])

    def test_storage_reaper_cleans_resources_even_when_warning_cannot_be_saved(self):
        self.controller.start(self.start)
        state = self.controller.states['alice']; name = state['pod']
        self.controller.config.update(storage_warn_bytes=8, storage_limit_bytes=16)
        (Path(state['directory'])/'workspace'/'large.txt').write_bytes(b'x'*32)
        with patch.object(self.controller, 'save', side_effect=OSError(28, 'disk full')):
            self.controller.reap_once()
        self.assertNotIn(name, self.resources['pods'])
        self.assertNotIn(name, self.resources['secrets'])
        self.assertFalse((Path(state['directory'])/'workspace').exists())

    def test_storage_idle_and_provider_budget_survive_pod_recreation(self):
        self.controller.config.update(storage_warn_bytes=8, storage_limit_bytes=16, calls_per_hour=2)
        self.controller.start(self.start)
        old = self.controller.states['alice']; old_name = old['pod']
        self.controller.authorize_model(old['model_token'])
        self.controller.authorize_model(old['model_token'])
        (Path(old['directory'])/'workspace'/'large.txt').write_bytes(b'x'*32)
        self.controller.reap_once()
        self.assertNotIn(old_name, self.resources['pods'])
        self.assertFalse((Path(old['directory'])/'workspace').exists())
        self.controller.start(self.start)
        new = self.controller.states['alice']
        self.assertNotEqual(old_name, new['pod'])
        self.assertEqual(new['window'], old['window'])
        with self.assertRaises(Failure) as failure:self.controller.authorize_model(new['model_token'])
        self.assertEqual(failure.exception.status, 429)
        restarted = KubernetesSupervisor(self.controller.config, self.api)
        self.assertEqual(restarted.states['alice']['calls'], 2)
        restarted.states['alice']['last_used'] = time.time()-181
        restarted.reap_once()
        self.assertEqual(restarted.status('alice')['state'], 'stopped')

    def test_new_call_resets_idle_countdown_before_agent_attachment(self):
        self.controller.start(self.start)
        state = self.controller.states['alice']; name = state['pod']
        self.controller.idle('alice', 60)
        state['last_used'] = time.time()-65
        self.assertFalse(self.controller.start(self.start)['recreated'])
        self.controller.reap_once()
        self.assertEqual(self.controller.status('alice')['state'], 'running')
        self.assertIn(name, self.resources['pods'])
        self.assertNotIn('idle_after', state)
        restarted = KubernetesSupervisor(self.controller.config, self.api)
        self.assertGreater(restarted.states['alice']['last_used'], time.time()-5)

    def test_start_rotates_old_pod_before_another_full_voice_call(self):
        self.assertTrue(self.controller.start(self.start)['recreated'])
        old = self.controller.states['alice'];old_name = old['pod']
        self.assertFalse(self.controller.start(self.start)['recreated'])
        old['created_at'] = time.time()-451
        old['expires'] = time.time()+149
        self.controller.authorize_model(old['model_token'])
        self.controller.save(old)
        self.assertTrue(self.controller.start(self.start)['recreated'])
        new = self.controller.states['alice']
        self.assertNotEqual(old_name, new['pod'])
        self.assertNotIn(old_name, self.resources['pods'])
        self.assertEqual(new['calls'], 1)
        self.assertGreater(new['expires']-time.time(), 590)
        self.assertEqual(self.resources['pods'][new['pod']]['spec']['activeDeadlineSeconds'], 600)

    def test_reaper_recovers_after_transient_api_failure(self):
        self.controller.start(self.start)
        self.controller.states['alice']['expires'] = time.time()-1
        original = self.api.request
        calls = []
        def flaky(*args, **kwargs):
            if not calls:
                calls.append('failure')
                raise Failure('hosted_unavailable')
            return original(*args, **kwargs)
        class Stop:
            passes = 0
            def wait(self, seconds):
                self.passes += 1
                return self.passes > 2
        with patch.object(self.api, 'request', side_effect=flaky):
            self.controller.reap(Stop())
        self.assertEqual(self.controller.status('alice')['state'], 'stopped')
        self.assertEqual(set(self.resources['pods']), {'gpu-worker'})

    def test_reject_wrong_worker_and_warm_pool_before_creating_resources(self):
        with self.assertRaises(ValueError):KubernetesSupervisor(dict(self.config,node_name='other-node'),self.api)
        with self.assertRaises(ValueError):KubernetesSupervisor(dict(self.config,pool_size=1),self.api)
        self.assertEqual(set(self.resources['pods']),{'gpu-worker'})
        self.assertEqual(self.resources['secrets'],{})

if __name__=='__main__':unittest.main()
