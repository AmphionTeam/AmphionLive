"""Private gateway transport. A physical socket carries isolated, bounded logical calls."""
import asyncio
import contextlib
import json
import uuid
from types import SimpleNamespace

from websockets.exceptions import ConnectionClosedError
from websockets.frames import Close

MUX_PROTOCOL = 'amphionlive.mux.v1'


class ModelSession:
    def __init__(self, ws, sid, protocol):
        self.ws, self.id, self.subprotocol = ws, sid, protocol
        self.request = SimpleNamespace(path='/', headers=ws.request.headers)
        self.remote_address = ws.remote_address
        self.queue = asyncio.Queue(32)
        self.ended = False
        self.peeked = None
        self.token = None

    async def peek(self):
        if self.peeked is None:
            self.peeked = await self.recv()
        return self.peeked

    @property
    def state(self):
        return SimpleNamespace(name='CLOSED' if self.ended else 'OPEN')

    async def recv(self):
        if self.ended:
            raise ConnectionClosedError(Close(1000, 'session ended'), None)
        if self.peeked is not None:
            value, self.peeked = self.peeked, None
            return value
        value = await self.queue.get()
        if value is None:
            raise ConnectionClosedError(Close(1000, 'session ended'), None)
        return value

    async def send(self, value):
        if self.ended:
            raise ConnectionClosedError(Close(1000, 'session ended'), None)
        if isinstance(value, bytes):
            await self.ws.send(uuid.UUID(self.id).bytes + value)
        else:
            await self.ws.send(json.dumps({'type': 'data', 'id': self.id, 'text': value}))

    async def close(self, code=1000, reason=''):
        self.ended = True
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(None)

    async def wait_closed(self):
        while not self.ended:
            await asyncio.sleep(.05)

    def __aiter__(self):
        return self

    async def __anext__(self):
        try:
            return await self.recv()
        except ConnectionClosedError:
            raise StopAsyncIteration


async def serve_multiplex(ws, handle, capacity=1, max_seconds=120, allowed_protocols=(None, 'livecode.pcm.v1', 'livecode.opus.v1')):
    sessions, tasks = {}, {}

    async def run(session):
        try:
            await asyncio.wait_for(handle(session), max_seconds)
        except (asyncio.TimeoutError, ConnectionClosedError):
            pass
        except Exception:
            with contextlib.suppress(Exception):
                await session.send(json.dumps({'type': 'error', 'code': 'worker_session_failed'}))
        finally:
            await session.close()
            sessions.pop(session.id, None)
            tasks.pop(session.id, None)
            with contextlib.suppress(Exception):
                await ws.send(json.dumps({'type': 'close', 'id': session.id}))

    try:
        async for message in ws:
            if isinstance(message, bytes):
                if len(message) < 16:
                    await ws.close(1008, 'invalid session frame')
                    break
                sid, kind, value = str(uuid.UUID(bytes=message[:16])), 'data', message[16:]
            else:
                try:
                    frame = json.loads(message)
                    sid = str(uuid.UUID(frame['id']))
                    if sid != frame['id']:
                        raise ValueError('noncanonical id')
                    kind, value = frame.get('type'), frame.get('text')
                except (ValueError, KeyError, TypeError):
                    await ws.close(1008, 'invalid session frame')
                    break
            if kind == 'open':
                if sid in sessions or frame.get('protocol') not in allowed_protocols or frame.get('path', '/') not in ('/', '/?call=service', '/agent'):
                    await ws.close(1008, 'invalid session open')
                    break
                if len(sessions) >= capacity:
                    await ws.send(json.dumps({'type': 'close', 'id': sid, 'code': 'worker_capacity'}))
                    continue
                session = sessions[sid] = ModelSession(ws, sid, frame.get('protocol'))
                session.token = frame.get('token')
                session.request.path = frame.get('path', '/')
                await ws.send(json.dumps({'type': 'opened', 'id': sid}))
                tasks[sid] = asyncio.create_task(run(session))
                # Cancellation can arrive before the task has entered its try/finally.
                def cancelled_before_start(task, session=session):
                    if task.cancelled() and sessions.get(session.id) is session:
                        sessions.pop(session.id, None)
                        tasks.pop(session.id, None)
                        async def acknowledge():
                            await session.close()
                            with contextlib.suppress(Exception):
                                await ws.send(json.dumps({'type': 'close', 'id': session.id}))
                        asyncio.create_task(acknowledge())
                tasks[sid].add_done_callback(cancelled_before_start)
            elif sid not in sessions:
                # Late frames after an acknowledged close are harmless.
                continue
            elif kind == 'close' or sessions[sid].queue.full():
                tasks[sid].cancel()
            elif kind == 'data' and isinstance(value, (str, bytes)):
                sessions[sid].queue.put_nowait(value)
            else:
                await ws.close(1008, 'invalid session frame')
                break
    finally:
        pending = list(tasks.values())
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
