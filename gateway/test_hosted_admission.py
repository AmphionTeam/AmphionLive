"""Preparing a sibling executor preserves queued protocol frames and other active calls."""
import asyncio
import hashlib
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock
from worker_harness import WorkerHarness
from amphionlive1.session_transport import ModelSession


class HostedAdmissionTests(unittest.IsolatedAsyncioTestCase):
    def context(self, kind='workspace'):
        uid = 'alice'
        agent_id = 'srv-' + hashlib.sha256(uid.encode()).hexdigest()[:24]
        harness = object.__new__(WorkerHarness)
        harness.hosted_locks = {}
        harness.gateway = SimpleNamespace(workers=[SimpleNamespace(kind=kind)], sessions={},
            hosted=SimpleNamespace(start=AsyncMock(return_value={'recreated': False})),
            agents=SimpleNamespace(online={}))
        socket = SimpleNamespace(request=SimpleNamespace(headers={}), remote_address=('edge', 1))
        client = ModelSession(socket, '00000000-0000-0000-0000-000000000001', 'livecode.pcm.v1')
        return harness, client, uid, agent_id

    async def test_renewed_executor_replaces_old_agent_before_model_admission_without_consuming_start(self):
        harness, client, uid, agent_id = self.context()
        old, new = SimpleNamespace(ws=SimpleNamespace(close=AsyncMock())), object()
        harness.gateway.agents.online[(uid, agent_id)] = old
        async def replace(*_):
            harness.gateway.agents.online[(uid, agent_id)] = new
        old.ws.close.side_effect = replace
        harness.gateway.hosted.start.return_value = {'recreated': True}
        first = json.dumps({'type': 'session.start', 'mode': 'delegation', 'agent_id': agent_id})
        second = json.dumps({'type': 'input.text', 'text': 'Build a game'})
        client.queue.put_nowait(first)
        client.queue.put_nowait(second)
        await harness.prepare_hosted(client, uid)
        old.ws.close.assert_awaited_once()
        self.assertIs(harness.gateway.agents.online[(uid, agent_id)], new)
        self.assertEqual(await client.recv(), first)
        self.assertEqual(await client.recv(), second)

    async def test_another_attached_call_is_never_rotated_and_qa_never_creates_executor(self):
        harness, client, uid, agent_id = self.context()
        harness.gateway.sessions[1] = SimpleNamespace(user=uid, link=object())
        client.queue.put_nowait(json.dumps({'type': 'session.start', 'mode': 'delegation', 'agent_id': agent_id}))
        await harness.prepare_hosted(client, uid)
        harness.gateway.hosted.start.assert_not_awaited()
        harness.gateway.sessions.clear()
        await client.recv()
        client.queue.put_nowait(json.dumps({'type': 'session.start', 'mode': 'qa'}))
        await harness.prepare_hosted(client, uid)
        harness.gateway.hosted.start.assert_not_awaited()

    async def test_service_call_cannot_create_hosted_executor_from_forged_agent_fields(self):
        harness, client, uid, agent_id = self.context('service')
        client.queue.put_nowait(json.dumps({'type': 'session.start', 'mode': 'delegation', 'agent_id': agent_id}))
        await harness.prepare_hosted(client, uid)
        harness.gateway.hosted.start.assert_not_awaited()
        self.assertEqual(client.queue.qsize(), 1)
