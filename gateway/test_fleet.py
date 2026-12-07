"""Admin fleet HTTP view follows real registration, health, drain and expiry boundaries."""
import unittest
import test_registry_http as support
from websockets.asyncio.server import serve


class FleetTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.http = support.RegistryHttpTests('test_real_http_registration_heartbeat_and_drain')
        await self.http.asyncSetUp()
        store = self.http.store
        store.create_user('admin', 'Admin', role='admin')
        store.create_user('user', 'User')
        self.admin = store.sign_access('admin')
        self.user = store.sign_access('user')
        self.health = await serve(lambda _: None, '127.0.0.1', 0,
            process_request=lambda conn, req: conn.respond(200, 'ready'))
        port = self.health.sockets[0].getsockname()[1]
        self.registration = dict(name='gpu-1', url=f'ws://127.0.0.1:{port}/internal/mux', capacity=2, harness=True)

    async def asyncTearDown(self):
        self.health.close()
        await self.health.wait_closed()
        await self.http.asyncTearDown()

    async def test_view_requires_admin_and_contains_no_registration_credentials(self):
        self.assertEqual((await self.http.request('/admin/fleet', token=None))[0], 401)
        self.assertEqual((await self.http.request('/admin/fleet', token=self.user))[0], 403)
        self.assertEqual((await self.http.request('/admin/fleet', token=support.TOKEN))[0], 403)
        status, registered = await self.http.request('/admin/workers/register', self.registration)
        self.assertEqual(status, 201)
        status, view = await self.http.request('/admin/fleet', token=self.admin)
        self.assertEqual(status, 200)
        self.assertEqual((view['counts']['registered'], view['counts']['ready'], view['capacity']), (1, 1, 2))
        self.assertTrue(view['workers'][0]['harness']['reachable'])
        self.assertTrue(view['workers'][0]['model']['ready'])
        encoded = str(view)
        self.assertNotIn(registered['lease'], encoded)
        self.assertNotIn(support.TOKEN, encoded)
        self.assertNotIn(self.admin, encoded)
        self.assertEqual((await self.http.request('/admin/fleet', data={}, token=self.admin))[0], 405)

    async def test_drain_and_swept_expiry_remain_visible_without_available_capacity(self):
        _, registered = await self.http.request('/admin/workers/register', self.registration)
        await self.http.request('/admin/fleet', token=self.admin)
        _, _ = await self.http.request('/admin/workers/drain', dict(name='gpu-1', lease=registered['lease']))
        _, view = await self.http.request('/admin/fleet', token=self.admin)
        self.assertEqual((view['counts']['draining'], view['available_sessions']), (1, 0))
        self.http.now += 7
        await self.http.gateway.registry.sweep()
        _, view = await self.http.request('/admin/fleet', token=self.admin)
        self.assertEqual((view['counts']['expired'], view['counts']['registered'], view['counts']['known']), (1, 0, 1))
        self.assertIsNone(view['workers'][0]['model']['ready'])
        await self.http.request('/admin/workers/register', self.registration)
        _, view = await self.http.request('/admin/fleet', token=self.admin)
        self.assertEqual((view['counts']['expired'], view['counts']['known']), (0, 1))
