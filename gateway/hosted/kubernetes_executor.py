"""Worker-local hosted supervisor using sibling Kubernetes Pods, never a Docker socket."""
import argparse
import base64
import contextlib
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import ssl
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, build_opener, HTTPSHandler

from supervisor import (Supervisor, Failure, BoundedServer, handler, search_settings,
                        NoProviderRedirect)


class KubernetesAPI:
    def __init__(self, namespace, server=None, token_file=None, ca_file=None, opener=None):
        self.namespace = namespace
        self.server = (server or 'https://' + os.environ['KUBERNETES_SERVICE_HOST'] + ':' +
                       os.environ.get('KUBERNETES_SERVICE_PORT_HTTPS', '443')).rstrip('/')
        self.token_file = Path(token_file or '/var/run/amphionlive-controller/token')
        if opener is None:
            context = ssl.create_default_context(cafile=ca_file or '/var/run/amphionlive-controller/ca.crt')
            opener = build_opener(NoProviderRedirect(), HTTPSHandler(context=context)).open
        self.opener = opener

    def request(self, method, kind, name=None, body=None, selector=None):
        if kind not in ('pods', 'secrets'):
            raise ValueError('Unsupported Kubernetes resource')
        path = '/api/v1/namespaces/' + self.namespace + '/' + kind
        if name:
            if not all(c.islower() or c.isdigit() or c in '-.' for c in name):
                raise ValueError('Invalid resource name')
            path += '/' + name
        if selector:
            path += '?' + urlencode({'labelSelector': selector})
        request = Request(self.server + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={'Authorization': 'Bearer ' + self.token_file.read_text().strip(),
                     'Content-Type': 'application/json'})
        try:
            with self.opener(request, timeout=15) as response:
                raw = response.read(8 * 1024 * 1024 + 1)
                if len(raw) > 8 * 1024 * 1024:
                    raise Failure('hosted_unavailable')
                return json.loads(raw)
        except HTTPError as error:
            if error.code == 404:
                return None
            raise Failure('hosted_unavailable') from None
        except (OSError, ValueError):
            raise Failure('hosted_unavailable') from None


class WorkspacePaths:
    """Filesystem view used by the existing archive/trace/quota implementation."""
    def workspace(self, state):
        return Path(state['directory']) / 'workspace'

    def sessions(self, state):
        return Path(state['directory']) / 'sessions'

    def status(self):
        return {'enabled': False, 'size': 0, 'backend': 'kubernetes'}


class KubernetesSupervisor(Supervisor):
    def __init__(self, config, api=None, config_path=None):
        if int(config.get('pool_size', 0)) != 0:
            raise ValueError('Kubernetes backend does not support Docker warm pools')
        if not isinstance(config.get('runtime_class', 'runsc'), str) or not config.get('runtime_class', 'runsc') or config.get('runtime_class') == 'runc':
            raise ValueError('A sandboxed RuntimeClass is required')
        config = dict(config)
        config.setdefault('storage_warn_bytes', 512 * 1024 ** 2)
        config.setdefault('storage_limit_bytes', 1024 ** 3)
        config.setdefault('idle_timeout_seconds', 180)
        if not 0 < float(config['storage_warn_bytes']) <= float(config['storage_limit_bytes']):
            raise ValueError('Invalid workspace storage limits')
        config.setdefault('volume_capacity_bytes', 20 * 1024 ** 3)
        if int(config.get('max_instances', 4)) < 1 or float(config['storage_limit_bytes']) * int(config.get('max_instances', 4)) > 0.8 * float(config['volume_capacity_bytes']):
            raise ValueError('Per-user quotas exceed the workspace volume budget')
        config.setdefault('pod_lifetime_seconds', 600)
        if not 300 <= int(config['pod_lifetime_seconds']) <= 3600:
            raise ValueError('Pod backstop must be between 300 and 3600 seconds')
        self.config, self.config_path = config, Path(config_path) if config_path else None
        self.search_settings = search_settings(config)
        self.root = Path(config['root'])
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.lock, self.states = threading.RLock(), {}
        self.api = api or KubernetesAPI(config['namespace'])
        self.owner_uid = config['worker_uid']
        self.selector = 'amphionlive.ai/worker-uid=' + self.owner_uid + ',app.kubernetes.io/component=dsh'
        worker = self.api.request('GET', 'pods', config['worker_pod'])
        if not worker or worker['metadata']['uid'] != self.owner_uid or worker['spec']['nodeName'] != config['node_name']:
            raise ValueError('Worker Pod identity or node mismatch')
        self.pool = WorkspacePaths()
        for path in self.root.glob('*/state.json'):
            state = json.loads(path.read_text())
            if state.get('worker_uid') == self.owner_uid:
                self.states[state['user_id']] = state
        self.reconcile()

    def owned(self, resource):
        return resource and resource.get('metadata', {}).get('labels', {}).get('amphionlive.ai/worker-uid') == self.owner_uid and any(
                r.get('uid') == self.owner_uid and r.get('kind') == 'Pod'
                for r in resource.get('metadata', {}).get('ownerReferences', []))

    def delete_owned(self, kind, name):
        resource = self.api.request('GET', kind, name)
        if resource is None:
            return
        if not self.owned(resource):
            raise Failure('hosted_unavailable')
        self.api.request('DELETE', kind, name, {'kind': 'DeleteOptions', 'apiVersion': 'v1',
            'preconditions': {'uid': resource['metadata']['uid']}, 'gracePeriodSeconds': 5})

    def reconcile(self):
        with self.lock:
            keep = {s['pod'] for s in self.states.values() if s.get('phase') == 'running' and s['expires'] > time.time()}
            for kind in ('pods', 'secrets'):
                for resource in (self.api.request('GET', kind, selector=self.selector) or {}).get('items', []):
                    name = resource['metadata']['name']
                    if name not in keep:
                        self.delete_owned(kind, name)
            for uid, state in list(self.states.items()):
                if state.get('phase') == 'running' and (state['expires'] <= time.time() or not self.alive(state)):
                    self.stop(uid)

    def alive(self, state):
        if state.get('phase') != 'running' or state['expires'] <= time.time():
            return False
        pod = self.api.request('GET', 'pods', state['pod'])
        return bool(self.owned(pod) and not pod['metadata'].get('deletionTimestamp') and
                    pod.get('status', {}).get('phase', 'Pending') in ('Pending', 'Running'))

    def start(self, data):
        uid = data['user_id']
        if not isinstance(uid, str) or not 1 <= len(uid) <= 64 or uid == 'legacy':
            raise Failure('invalid_request', 400)
        identity = hashlib.sha256(uid.encode()).hexdigest()[:24]
        agent_id = 'srv-' + identity
        if data.get('agent_id') != agent_id or not str(data.get('gateway_token', '')).startswith('lch1.'):
            raise Failure('hosted_unavailable')
        with self.lock:
            old = self.states.get(uid)
            if old and self.alive(old) and old['expires'] - time.time() >= 180:
                old.pop('idle_after', None)
                old['last_used'] = time.time()
                self.save(old)
                return dict(self.status(uid), recreated=False)
            if old:
                self.stop(uid)
            if sum(self.alive(s) for s in self.states.values()) >= int(self.config.get('max_instances', 4)):
                raise Failure('hosted_capacity', 429)
            directory = self.root / identity
            directory.mkdir(mode=0o700, exist_ok=True)
            for child in ('workspace', 'sessions'):
                (directory / child).mkdir(mode=0o700, exist_ok=True)
            name = 'amphion-dsh-' + self.owner_uid.replace('-', '')[:8] + '-' + identity + '-' + secrets.token_hex(4)
            state = dict(user_id=uid, agent_id=agent_id, directory=str(directory), pod=name,
                worker_uid=self.owner_uid, phase='starting', model_token=secrets.token_urlsafe(32),
                created_at=time.time(), expires=time.time() + int(self.config['pod_lifetime_seconds']), last_used=time.time(),
                calls=old.get('calls', 0) if old else 0, window=old.get('window', time.time()) if old else time.time())
            worker = dict(agent_id=agent_id, gateway_url=self.config['gateway_url'], gateway_token=data['gateway_token'],
                model=self.config['model'], model_url=self.model_url, model_token=state['model_token'], **self.session_settings)
            metadata = dict(name=name, labels={'app.kubernetes.io/component': 'dsh',
                'amphionlive.ai/worker-uid': self.owner_uid}, ownerReferences=[dict(apiVersion='v1', kind='Pod',
                name=self.config['worker_pod'], uid=self.owner_uid, controller=False, blockOwnerDeletion=False)])
            secret = dict(apiVersion='v1', kind='Secret', metadata=metadata, type='Opaque',
                          data={'livecode.json': base64.b64encode(json.dumps(worker).encode()).decode()})
            prefix = self.config.get('pvc_users_subpath', 'users').strip('/')
            if not prefix or any(p in ('.', '..') for p in prefix.split('/')):
                raise ValueError('Invalid PVC user subpath')
            pod = dict(apiVersion='v1', kind='Pod', metadata=metadata, spec=dict(
                automountServiceAccountToken=False, restartPolicy='Never', activeDeadlineSeconds=int(self.config['pod_lifetime_seconds']),
                terminationGracePeriodSeconds=5,
                securityContext=dict(runAsUser=1000, runAsGroup=1000, runAsNonRoot=True, fsGroup=1000, seccompProfile={'type': 'RuntimeDefault'}),
                affinity={'nodeAffinity': {'requiredDuringSchedulingIgnoredDuringExecution': {'nodeSelectorTerms': [
                    {'matchFields': [{'key': 'metadata.name', 'operator': 'In', 'values': [self.config['node_name']]}]}]}}},
                containers=[dict(name='dsh', image=self.config['image'],
                    env=[dict(name='NARB_DISABLE_NATIVE_CACHE', value='1'),
                         dict(name='NPM_CONFIG_CACHE', value='/workspace/.cache/npm'),
                         dict(name='PIP_CACHE_DIR', value='/workspace/.cache/pip'),
                         dict(name='XDG_CACHE_HOME', value='/workspace/.cache')],
                    securityContext=dict(allowPrivilegeEscalation=False, readOnlyRootFilesystem=True,
                                         capabilities={'drop': ['ALL']}),
                    resources=dict(requests={'cpu': '100m', 'memory': '256Mi'}, limits={'cpu': '1', 'memory': '1Gi'}),
                    volumeMounts=[dict(name='users', mountPath='/run/livecode/workspace', subPath=prefix+'/'+identity+'/workspace'),
                        dict(name='users', mountPath='/run/livecode/sessions', subPath=prefix+'/'+identity+'/sessions'),
                        dict(name='config', mountPath='/run/livecode.json', subPath='livecode.json', readOnly=True),
                        dict(name='tmp', mountPath='/tmp')])],
                volumes=[dict(name='users', persistentVolumeClaim={'claimName': self.config['workspace_pvc']}),
                    dict(name='config', secret={'secretName': name, 'defaultMode': 0o440}),
                    dict(name='tmp', emptyDir={'sizeLimit': '256Mi'})]))
            pod['spec']['runtimeClassName'] = self.config.get('runtime_class', 'runsc')
            if self.config.get('image_pull_secrets'):
                pod['spec']['imagePullSecrets'] = [{'name': n} for n in self.config['image_pull_secrets']]
            self.states[uid] = state
            self.save(state)
            try:
                self.api.request('POST', 'secrets', body=secret)
                self.api.request('POST', 'pods', body=pod)
                state['phase'] = 'running'
                self.save(state)
            except BaseException:
                self.stop(uid)
                raise
            return dict(self.status(uid), recreated=True)

    def persist_cleanup(self, state):
        # Cleanup must still run when the PVC cannot accept another state write.
        with contextlib.suppress(OSError):
            self.save(state)

    def stop(self, user_id):
        with self.lock:
            state = self.states.get(user_id)
            if state:
                state['phase'], state['expires'] = 'stopping', 0
                self.persist_cleanup(state)
                failure = None
                for kind in ('pods', 'secrets'):
                    try:
                        self.delete_owned(kind, state['pod'])
                    except Failure as error:
                        failure = error
                if failure:
                    raise failure
                state['phase'] = 'stopped'
                self.persist_cleanup(state)
            return self.status(user_id)

    def reap_once(self):
        # Preserve the original disk and idle limits in addition to K8s lifecycle GC.
        Supervisor.reap_once(self)
        with self.lock:
            for uid, state in list(self.states.items()):
                if state.get('phase') in ('starting', 'running', 'stopping'):
                    used = self.disk_usage(self.pool.workspace(state)) + self.disk_usage(self.pool.sessions(state))
                    if state['expires'] <= time.time() or not self.alive(state) or used > float(self.config['storage_limit_bytes']):
                        self.stop(uid)
        self.reconcile()
        with self.lock:
            for state in self.states.values():
                if state.get('phase') == 'stopped' and self.api.request('GET', 'pods', state['pod']) is None:
                    # Keep the small provider-budget state across Pod recreation.
                    for child in ('workspace', 'sessions'):
                        path = Path(state['directory']) / child
                        if path.is_symlink():
                            path.unlink()
                        elif path.exists():
                            shutil.rmtree(path)

    def reap(self, stop_event=None):
        stop_event = stop_event or threading.Event()
        while not stop_event.wait(5):
            try:
                self.reap_once()
            except (Failure, OSError) as error:
                print(json.dumps({'event': 'kubernetes_reap_retry', 'error': type(error).__name__}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    args = parser.parse_args()
    path = Path(args.config)
    if path.stat().st_mode & 0o077:
        raise RuntimeError('Controller config must have mode 0600')
    controller = KubernetesSupervisor(json.loads(path.read_text()), config_path=path)
    threading.Thread(target=controller.reap, daemon=True).start()
    for host in controller.config.get('listen') or ('127.0.0.1', controller.config['bridge_host']):
        server = BoundedServer((host, controller.config.get('port', 8795)), handler(controller))
        threading.Thread(target=server.serve_forever, daemon=True).start()
    print('Kubernetes hosted controller ready', flush=True)
    threading.Event().wait()


if __name__ == '__main__':
    main()
