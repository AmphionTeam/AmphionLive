import {createHash} from 'node:crypto';
import {connect} from 'node:net';
import {connect as tlsConnect} from 'node:tls';

export function webSocketJson(value, opcode = 1) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  const header = data.length < 126 ? Buffer.from([128 | opcode, data.length]) : Buffer.from([128 | opcode, 126, data.length >> 8, data.length & 255]);
  return Buffer.concat([header, data]);
}

/** FIFO permits. Release and cancellation are idempotent, including while admission is pending. */
export function createCallQueue(limit = 8) {
  const active = new Set(), waiting = [];
  function drain() {
    while (active.size < limit && waiting.length) {
      const entry = waiting.shift(); active.add(entry);
      queueMicrotask(() => {if (active.has(entry)) entry.start();});
    }
    waiting.forEach((entry, i) => entry.position(i + 1));
  }
  return {
    enter(start, position) {
      const entry = {start, position}; waiting.push(entry); drain();
      return () => {active.delete(entry); const index = waiting.indexOf(entry); if (index >= 0) waiting.splice(index, 1); drain();};
    },
    get active() {return active.size;}, get waiting() {return waiting.length;},
  };
}

/** Public socket handshake terminates locally so waiting users get live queue positions. */
export function publicQueuedProxy({request, socket, head, model, key, queue, protocol, observeInput, observeReply}) {
  const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  const offered = String(request.headers['sec-websocket-protocol'] ?? '').split(',').map(value => value.trim());
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${offered.includes(protocol) ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : ''}\r\n`);
  let upstream, ended = false, release = () => {}, pending = Buffer.alloc(0), buffered = [], size = 0, fragmentType = 0;
  const close = () => {if (ended) return; ended = true; release(); upstream?.destroy(); socket.destroy();};
  const fail = () => {if (!ended) socket.write(webSocketJson({type: 'error', code: 'upstream_unavailable', message: 'Voice service unavailable. Please try again.'})); close();};
  socket.once('close', close); socket.once('error', close); socket.once('end', close);
  // Retain only text startup/control frames while waiting; microphone audio has no use before session.ready.
  const collect = chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      let length = pending[1] & 127, offset = 2;
      if (length === 126) {if (pending.length < 4) return; length = pending.readUInt16BE(2); offset = 4;}
      if (length === 127) {if (pending.length < 10) return; const n = pending.readBigUInt64BE(2); if (n > 1048576n) return close(); length = Number(n); offset = 10;}
      const masked = Boolean(pending[1] & 128); if (masked) offset += 4;
      if (!masked || length > 1048576) return close();
      if (pending.length < offset + length) return;
      const frame = pending.subarray(0, offset + length), opcode = pending[0] & 15;
      pending = pending.subarray(offset + length);
      if (opcode === 8) return close();
      if (opcode === 9) {
        const payload = Buffer.from(frame.subarray(offset)), mask = frame.subarray(offset - 4, offset);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        socket.write(webSocketJson(payload, 10));
      }
      if (opcode === 1 || opcode === 2) fragmentType = opcode;
      if (opcode === 1 || (opcode === 0 && fragmentType === 1)) {size += frame.length; if (size > 65536) return close(); buffered.push(Buffer.from(frame));}
    }
  };
  socket.on('data', collect);
  if (head.length) collect(head);
  if (ended) return;
  release = queue.enter(() => {
    if (ended) return;
    const secure = model.protocol === 'wss:';
    const opened = () => {
      const lines = [`GET ${model.pathname || '/'}${model.search} HTTP/1.1`, `Host: ${model.host}`, 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Key: ${request.headers['sec-websocket-key']}`, 'Sec-WebSocket-Version: 13'];
      if (key) lines.push(`Authorization: Bearer ${key}`);
      if (!key && request.headers.origin) lines.push(`Origin: ${request.headers.origin}`);
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    };
    upstream = secure ? tlsConnect({host: model.hostname, port: Number(model.port || 443), servername: model.hostname}, opened) : connect(Number(model.port || 80), model.hostname, opened);
    const timeout = setTimeout(fail, 15000); timeout.unref();
    let headers = Buffer.alloc(0);
    const answer = chunk => {
      headers = Buffer.concat([headers, chunk]);
      const end = headers.indexOf('\r\n\r\n');
      if (end < 0) {if (headers.length > 65536) fail(); return;}
      clearTimeout(timeout); upstream.off('data', answer);
      if (!headers.subarray(0, end).toString('latin1').startsWith('HTTP/1.1 101')) return fail();
      socket.off('data', collect);
      for (const frame of buffered) upstream.write(frame);
      buffered = []; if (pending.length) upstream.write(pending); pending = Buffer.alloc(0);
      const rest = headers.subarray(end + 4); if (rest.length) {observeReply?.(rest); socket.write(rest);}
      if (observeReply) upstream.on('data', observeReply);
      upstream.pipe(socket); socket.pipe(upstream);
    };
    upstream.on('data', answer); upstream.once('error', fail); upstream.once('close', () => {clearTimeout(timeout); close();}); upstream.once('end', close);
  }, position => {if (!ended) socket.write(webSocketJson({type: 'queue', position, message: '当前使用人数较多，正在排队，请稍候。'}));});
}
