import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from register_worker import Registration, RegistryError, read_token, registry_origin

class Response(io.BytesIO):
    status = 200

class WorkerRegistrationTests(unittest.TestCase):
    def agent(self, **kwargs):
        return Registration('http://127.0.0.1:8123', 'gpu-1', 'ws://10.0.0.2:8765/internal/mux',
                            4, 'workspace', 'synthetic-registry-token-with-32-characters', log=lambda _: None, **kwargs)

    def test_health_gates_registration_and_every_heartbeat(self):
        agent = self.agent()
        with patch.object(agent, 'healthy', side_effect=[False, True, False, True]), patch.object(agent, 'post',
                side_effect=[dict(ok=True, lease='private', ttl=30), dict(ok=True, ttl=30)]) as post:
            agent.tick(); post.assert_not_called()
            agent.tick(); self.assertEqual(agent.lease, 'private')
            agent.tick(); self.assertEqual(post.call_count, 1)
            agent.tick()
            self.assertEqual([c.args[0] for c in post.call_args_list], ['register', 'heartbeat'])

    def test_expired_lease_reregisters_without_stealing_active_name(self):
        agent = self.agent(); agent.lease = 'old'
        with patch.object(agent, 'healthy', return_value=True), patch.object(agent, 'post',
                side_effect=[RegistryError(409), RegistryError(409), dict(ok=True, lease='new', ttl=30)]) as post:
            for _ in range(2):
                with self.assertRaises(RegistryError): agent.tick()
            self.assertIsNone(agent.lease)
            agent.tick(); self.assertEqual(agent.lease, 'new')
            self.assertEqual([c.args[0] for c in post.call_args_list], ['heartbeat', 'register', 'register'])

    def test_drain_keeps_heartbeat_without_health_gate(self):
        agent = self.agent(); agent.lease = 'live'
        with patch.object(agent, 'healthy', side_effect=AssertionError('health gate')), patch.object(agent, 'post',
                side_effect=[dict(ok=True, active=1), dict(ok=True, ttl=30), dict(ok=True, active=0)]) as post, patch('register_worker.time.sleep'):
            self.assertTrue(agent.drain(120))
            self.assertEqual([c.args[0] for c in post.call_args_list], ['drain', 'heartbeat', 'drain'])

    def test_drain_deadline_does_not_unregister_or_kill_calls(self):
        agent = self.agent(clock=lambda: 100); agent.lease = 'live'
        with patch.object(agent, 'post', side_effect=[dict(ok=True, active=1), dict(ok=True)]) as post:
            self.assertFalse(agent.drain(0))
            self.assertEqual([c.args[0] for c in post.call_args_list], ['drain', 'heartbeat'])

    def test_health_has_no_token_and_errors_do_not_expose_body(self):
        agent = self.agent(); seen = []
        class Opener:
            def open(self, request, timeout):
                seen.append(request)
                if request.get_method() == 'GET': return Response(b'ready')
                raise HTTPError(request.full_url, 403, 'private', {}, io.BytesIO(b'secret'))
        agent.opener = Opener()
        self.assertTrue(agent.healthy()); self.assertIsNone(seen[0].get_header('Authorization'))
        with self.assertRaises(RegistryError) as failure: agent.post('register', agent.worker)
        self.assertEqual(str(failure.exception), 'registry request failed (HTTP 403)')
        self.assertEqual(seen[1].get_header('Authorization'), 'Bearer ' + agent.token)

    def test_secret_permissions_and_gateway_transport(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'token'; path.write_text('synthetic-registry-token-with-32-characters'); path.chmod(0o644)
            with patch.dict(os.environ, {'DUPLEX_REGISTRY_TOKEN_FILE': str(path)}):
                with self.assertRaises(ValueError): read_token()
                path.chmod(0o600); self.assertEqual(read_token(), path.read_text())
        for value in ['http://gateway.example', 'https://user:secret@gateway.example', 'https://gateway.example/path', 'https://gateway.example/?secret=key']:
            with self.assertRaises(ValueError): registry_origin(value)
        self.assertEqual(registry_origin('https://gateway.example/'), 'https://gateway.example')
