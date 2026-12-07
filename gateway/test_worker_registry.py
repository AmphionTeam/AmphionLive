import json
import unittest
from types import SimpleNamespace
from auth_gateway import Worker, Gateway
from auth_http import Request, Response
from worker_registry import WorkerRegistry


class RegistryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.now = 10
        async def notify(): pass
        self.gateway = SimpleNamespace(workers=[], notify=notify)
        self.registry = WorkerRegistry(self.gateway, Worker, 'x' * 40, '127.0.0.0/8', clock=lambda: self.now)

    async def call(self, path, data=None, token='x' * 40, origin=None, method='POST'):
        headers = {'authorization': 'Bearer ' + token}
        if origin: headers['origin'] = origin
        result = await self.registry.handle(Request(method, '/admin/workers' + path, headers,
            json.dumps(data or {}).encode(), '127.0.0.1'), Response)
        return result.status, json.loads(result.body)

    async def register(self, name='gpu-1', **kwargs):
        data = dict(name=name, url='ws://127.0.0.1:9000/internal/mux', capacity=2)
        data.update(kwargs)
        return await self.call('/register', data)

    async def test_registration_auth_validation_and_no_user_credentials(self):
        self.assertEqual((await self.call('/register', token='user-key'))[0], 403)
        self.assertEqual((await self.call('/register', origin='https://site'))[0], 403)
        for url in ['ws://169.254.169.254:80/', 'ws://model.internal:80/', 'ws://user:secret@127.0.0.1:9000/', 'ws://127.0.0.1:9000/?key=x']:
            status, _ = await self.call('/register', dict(name='x', url=url, capacity=1))
            self.assertEqual(status, 400)
        self.assertEqual((await self.register())[0], 201)
        self.assertEqual((await self.register())[0], 409)
        self.assertEqual(len(self.gateway.workers), 1)

    async def test_expiry_never_reattaches_old_calls_or_accepts_old_heartbeat(self):
        _, reply = await self.register()
        old = self.gateway.workers[0]
        old.active, old.ready = 1, True
        self.now += 31
        self.assertFalse(self.registry.eligible(old))
        self.assertEqual((await self.call('/heartbeat', dict(name=old.name, lease=reply['lease'])))[0], 409)
        self.assertEqual((await self.register())[0], 409)
        self.assertIs(self.gateway.workers[0], old)
        old.active = 0
        _, new = await self.register()
        self.assertIsNot(self.gateway.workers[0], old)
        self.assertNotEqual(reply['lease'], new['lease'])
        self.assertEqual((await self.call('/heartbeat', dict(name=old.name, lease=reply['lease'])))[0], 409)

    async def test_drain_preserves_active_calls_and_excludes_new_admission(self):
        _, reply = await self.register()
        worker = self.gateway.workers[0]
        worker.active, worker.ready = 1, True
        status, data = await self.call('/drain', dict(name=worker.name, lease=reply['lease']))
        self.assertEqual((status, data['active']), (200, 1))
        self.assertFalse(self.registry.eligible(worker))
        self.assertEqual(worker.active, 1)
        self.assertEqual((await self.call('/heartbeat', dict(name=worker.name, lease=reply['lease'])))[0], 200)

    async def test_scheduler_uses_capacity_and_checks_lease_at_reservation(self):
        await self.register('gpu-1')
        await self.register('gpu-2', url='ws://127.0.0.1:9001/internal/mux')
        gw = self.gateway
        gw.registry, gw.status_max_age, gw.lag_limit = self.registry, 6, 500
        gw.worker_lag = lambda _: 0
        for w in gw.workers: w.ready = True
        selected = [Gateway.pick(gw) for _ in range(4)]
        self.assertEqual([w.name for w in selected], ['gpu-1', 'gpu-2', 'gpu-1', 'gpu-2'])
        self.assertIsNone(Gateway.pick(gw))
        gw.workers[0].active = 0
        self.now += 31
        self.assertIsNone(Gateway.pick(gw))

if __name__ == '__main__': unittest.main()
