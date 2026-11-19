"""Exercise a built Linux worker against loopback fixtures and inspect the native model HTTP requests."""

import argparse
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from conversation.config import RoutingConfig
from conversation.runtime import ConversationRuntime, ConversationState


async def exercise(image, root):
    connections = asyncio.Queue()
    requests = []
    task_frames = []

    async def ticket(request):
        return web.json_response({'ticket': 'fixture'})

    async def gateway(request):
        socket = web.WebSocketResponse(protocols=['livecode.agent.v1'])
        await socket.prepare(request)
        assert (await socket.receive_json())['type'] == 'agent.hello'
        await socket.send_json({'type': 'agent.ready'})
        inbox = asyncio.Queue()
        await connections.put((socket, inbox))
        async for item in socket:
            if item.type == web.WSMsgType.TEXT:
                await inbox.put(json.loads(item.data))
        return socket

    async def provider(request):
        payload = await request.json()
        messages = payload['messages']
        requests.append(messages)
        if len(requests) == 1:
            read = next(tool['function'] for tool in payload['tools'] if tool['function']['name'] == 'read')
            path_key = next(key for key in read['parameters']['properties'] if key in ('file_path', 'path'))
            call = {'index': 0, 'id': 'fixture-read', 'type': 'function', 'function': {
                'name': 'read', 'arguments': json.dumps({path_key: '/workspace/fact.txt'})}}
            delta, finish = {'role': 'assistant', 'tool_calls': [call]}, 'tool_calls'
        else:
            answer = 'Backend-only reply cobalt-431.' if len(requests) == 2 else 'Follow-up noted.'
            delta, finish = {'role': 'assistant', 'content': answer}, 'stop'
        def chunk(change, reason):
            return 'data: ' + json.dumps({'id': 'fixture', 'object': 'chat.completion.chunk', 'created': 1,
                'model': 'fixture', 'choices': [{'index': 0, 'delta': change, 'finish_reason': reason}]}) + '\n\n'
        return web.Response(text=chunk(delta, None) + chunk({}, finish) + 'data: [DONE]\n\n',
                            content_type='text/event-stream')

    app = web.Application()
    app.router.add_post('/auth/ws-ticket', ticket)
    app.router.add_get('/agent', gateway)
    app.router.add_post('/v1/chat/completions', provider)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, '127.0.0.1', 0).start()
    url = 'http://127.0.0.1:' + str(runner.addresses[0][1])
    container = 'livecode-context-check-' + str(os.getpid())

    def docker(*args):
        return subprocess.run(['docker', *args], check=True, capture_output=True, text=True)

    async def start(workspace):
        store = root / workspace
        store.mkdir(exist_ok=True)
        for name in ('workspace', 'sessions'):
            (store / name).mkdir(exist_ok=True)
        (store / 'workspace/fact.txt').write_text('Tool-only value amber-529.')
        identity = ('1' if workspace == 'first' else '2') * 24
        config = root / (workspace + '.json')
        config.write_text(json.dumps(dict(agent_id='srv-' + identity, gateway_url=url, gateway_token='lch1.fixture',
            model_url=url + '/v1', model='fixture', model_token='fixture', sessions=True, session_max_bytes=1)))
        docker('run', '-d', '--name', container, '--network', 'host', '--user', f'{os.getuid()}:{os.getgid()}',
               '-v', str(store) + ':/run/livecode', '-v', str(config) + ':/run/livecode.json:ro', image)
        return await asyncio.wait_for(connections.get(), 45)

    async def collect(link, frame):
        task_frames.append(frame)

    runtime = ConversationRuntime(SimpleNamespace(to_agent=collect,
        gateway=SimpleNamespace(metrics=SimpleNamespace(inc=lambda *args: None)), log=lambda *args, **kw: None),
        RoutingConfig('model_native'))

    async def receive(inbox, predicate):
        async def match():
            while True:
                frame = await inbox.get()
                if predicate(frame):
                    return frame
        return await asyncio.wait_for(match(), 45)

    async def attach(client, sid):
        socket, inbox = client
        state = ConversationState()
        state.session_id, state.session = sid, SimpleNamespace(id=1)
        state.agent = SimpleNamespace(credential=('hosted',), agent_id='fixture')
        runtime.configure(state)
        await socket.send_json({'type': 'session.attach', 'session_id': sid, 'mode': 'delegation'})
        await receive(inbox, lambda f: f['type'] == 'session.memories')
        return state

    async def send(client, state, number, task):
        socket, inbox = client
        await runtime.from_model(state, {'type': 'tool_call', 'name': 'delegate', 'frame': number,
                                        'arguments': {'kind': 'task', 'text': task}})
        frame = task_frames[-1]
        # An older gateway monitor can also attach a smaller snapshot to the same outbound frame.
        frame['conversation_context'] = {'session_id': state.session_id, 'turns': [
            {'role': 'assistant', 'text': 'Last turn from the monitor.'}]}
        await socket.send_json(frame)
        await receive(inbox, lambda f: f['type'] == 'input.text' and f.get('text', '').startswith('result '))

    def by_role(index, role):
        return json.dumps([m['content'] for m in requests[index] if m['role'] == role], ensure_ascii=False)

    try:
        client = await start('first')
        state = await attach(client, 's_101')
        for i in range(9):
            state.user_speech({'final': True, 'text': f'Voice user {i}: ' + 'x' * 850})
            runtime.observe_voice(state, {'type': 'reply.started'})
            runtime.observe_voice(state, {'type': 'reply.done', 'text': f'Voice assistant {i}: ' + 'y' * 850})
        await send(client, state, 10, 'Initial task alpha-893.')
        first_task = next(m['content'] for m in requests[0] if m['role'] == 'user' and 'Initial task alpha-893.' in m['content'])
        assert first_task.count('Recent voice conversation') == 1
        transcript = json.loads(first_task.split('statements may be incomplete)\n')[1].splitlines()[0])
        expected = [(role, f'Voice {role} {i}:') for i in range(9) for role in ('user', 'assistant')]
        assert [(t['role'], t['content'].split(':')[0] + ':') for t in transcript] == expected
        assert 'amber-529' in by_role(1, 'tool')
        state.user_speech({'final': True, 'text': 'Use those details again.'})
        await send(client, state, 11, 'Same-call task beta-684.')
        assert 'cobalt-431' in by_role(2, 'assistant')
        await client[0].send_json({'type': 'session.detach', 'session_id': state.session_id})
        await send(client, await attach(client, 's_102'), 12, 'New-call task gamma-759.')
        assert 'cobalt-431' in by_role(3, 'assistant') and 'amber-529' in by_role(3, 'tool')
        docker('rm', '-f', container)
        client = await start('first')
        await send(client, await attach(client, 's_103'), 13, 'Restored workspace delta-103.')
        assert all(word in by_role(4, 'user') for word in ('alpha-893', 'beta-684', 'gamma-759'))
        assert 'cobalt-431' in by_role(4, 'assistant') and 'amber-529' in by_role(4, 'tool')
        docker('rm', '-f', container)
        client = await start('second')
        await send(client, await attach(client, 's_104'), 14, 'A different account.')
        assert len(requests) == 6
        assert all(word not in json.dumps(requests[5]) for word in ('alpha-893', 'cobalt-431', 'amber-529'))
    except BaseException:
        subprocess.run(['docker', 'logs', '--tail', '25', container], check=False)
        raise
    finally:
        subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
        await runner.cleanup()
    print('Verified 18 voice turns, native assistant and tool history, restart and workspace isolation.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image')
    with TemporaryDirectory() as tmp:
        asyncio.run(exercise(parser.parse_args().image, Path(tmp)))
