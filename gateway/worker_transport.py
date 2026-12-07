"""One persistent multiplexed WebSocket per model endpoint; contexts remain per call."""
import asyncio
import contextlib
import json
import uuid

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosedError
from websockets.frames import Close

MUX_PROTOCOL = 'amphionlive.mux.v1'


def closed(code=1011, reason='worker connection closed'):
    return ConnectionClosedError(Close(code, reason), None)


class Session:
    def __init__(self, link, sid, protocol):
        self.link, self.id, self.subprotocol = link, sid, protocol
        self.queue = asyncio.Queue(32)
        self.failure = None
        self.opened = asyncio.get_running_loop().create_future()

    async def send(self, value):
        if self.failure:
            raise self.failure
        if isinstance(value, bytes):
            await self.link.ws.send(uuid.UUID(self.id).bytes + value)
        else:
            await self.link.ws.send(json.dumps({'type': 'data', 'id': self.id, 'text': value}))

    async def recv(self):
        if self.failure and self.queue.empty():
            raise self.failure
        value = await self.queue.get()
        if isinstance(value, Exception):
            raise value
        return value

    def fail(self, failure):
        if self.failure:
            return
        self.failure = failure
        if not self.opened.done():
            self.opened.set_exception(failure)
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(failure)

    async def close(self, code=1000, reason=''):
        if not self.failure:
            self.fail(closed(code, reason))
            with contextlib.suppress(Exception):
                await self.link.ws.send(json.dumps({'type': 'close', 'id': self.id}))
        # Keep the slot until model-side cleanup is acknowledged by close.

    def __aiter__(self):
        return self

    async def __anext__(self):
        try:
            return await self.recv()
        except ConnectionClosedError:
            raise StopAsyncIteration


class Link:
    def __init__(self, ws):
        self.ws, self.sessions = ws, {}
        self.task = asyncio.create_task(self.read())

    async def read(self):
        try:
            async for message in self.ws:
                if isinstance(message, bytes):
                    if len(message) < 16:
                        raise ValueError('invalid mux binary')
                    sid, value = str(uuid.UUID(bytes=message[:16])), message[16:]
                    kind = 'data'
                else:
                    frame = json.loads(message)
                    sid, kind, value = frame.get('id'), frame.get('type'), frame.get('text')
                session = self.sessions.get(sid)
                if not session:
                    continue
                if kind == 'opened':
                    if not session.opened.done():
                        session.opened.set_result(None)
                elif kind == 'close':
                    failure = closed(1000, 'model session ended')
                    session.failure = failure
                    if not session.opened.done():
                        session.opened.set_exception(failure)
                    if not session.queue.full():
                        session.queue.put_nowait(failure)
                    self.sessions.pop(sid, None)
                elif kind == 'data':
                    if session.queue.full():
                        await session.close(1013, 'slow consumer')
                    elif not session.failure:
                        session.queue.put_nowait(value)
        finally:
            for session in self.sessions.values():
                session.fail(closed())
            self.sessions.clear()


class WorkerPool:
    def __init__(self):
        self.links, self.locks = {}, {}

    def pending(self, worker):
        link = self.links.get(worker.url)
        return len(link.sessions) if link else 0

    async def connect(self, worker, protocol=None, token=None):
        url = worker.url
        lock = self.locks.setdefault(url, asyncio.Lock())
        async with lock:
            link = self.links.get(url)
            if link is None or link.task.done():
                if link is not None:
                    with contextlib.suppress(Exception):
                        await link.task
                from urllib.parse import urlsplit, urlunsplit
                target = urlsplit(url)
                endpoint = urlunsplit((target.scheme, target.netloc, '/internal/mux', '', ''))
                ws = await connect(endpoint, subprotocols=[MUX_PROTOCOL], compression=None,
                                   max_size=2**22, open_timeout=10, max_queue=16)
                if ws.subprotocol != MUX_PROTOCOL:
                    await ws.close()
                    raise ValueError('worker does not support multiplex transport')
                link = self.links[url] = Link(ws)
            agent = protocol == 'livecode.agent.v1'
            if sum((s.subprotocol == 'livecode.agent.v1') == agent for s in link.sessions.values()) >= worker.capacity:
                raise RuntimeError('worker logical capacity exhausted')
            sid = str(uuid.uuid4())
            session = Session(link, sid, protocol)
            link.sessions[sid] = session
            try:
                await link.ws.send(json.dumps({'type': 'open', 'id': sid, 'protocol': protocol, 'path': '/?call=service' if getattr(worker, 'kind', 'workspace') == 'service' else '/', **({'token': token} if token else {})}))
                await asyncio.wait_for(asyncio.shield(session.opened), 10)
                return session
            except BaseException:
                await session.close()
                if session.opened.done() and not session.opened.cancelled():
                    session.opened.exception()
                raise

    async def close_worker(self, worker):
        """Evict a retired endpoint only after all logical cleanup acknowledgements."""
        async with self.locks.setdefault(worker.url, asyncio.Lock()):
            link = self.links.get(worker.url)
            if link is None:
                return True
            if link.sessions:
                return False
            await link.ws.close()
            with contextlib.suppress(Exception):
                await link.task
            self.links.pop(worker.url, None)
            return True

    async def close(self):
        for link in self.links.values():
            await link.ws.close()
            with contextlib.suppress(Exception):
                await link.task
        self.links.clear()
