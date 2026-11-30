const FRAME_BYTES = 2560;
const SILENCE = new Uint8Array(FRAME_BYTES);

export async function readWav(file) {
  if (!file || file.size > 3_000_000) throw new Error('请选择一段不超过 60 秒的 WAV。');
  const data = new DataView(await file.arrayBuffer());
  if (data.byteLength < 44 || data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57415645) {
    throw new Error('文件不是有效的 WAV。');
  }
  let format;
  let pcm;
  for (let offset = 12; offset + 8 <= data.byteLength;) {
    const tag = data.getUint32(offset);
    const size = data.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > data.byteLength) throw new Error('WAV 数据不完整。');
    if (tag === 0x666d7420 && size >= 16) {
      format = [data.getUint16(start, true), data.getUint16(start + 2, true),
        data.getUint32(start + 4, true), data.getUint16(start + 14, true)];
    }
    if (tag === 0x64617461) pcm = new Uint8Array(data.buffer, start, size);
    offset = start + size + (size % 2);
  }
  if (format?.join() !== '1,1,16000,16' || !pcm?.length || pcm.length % 2 || pcm.length > 1_920_000) {
    throw new Error('需要 16 kHz、单声道、PCM16 WAV，最长 60 秒。');
  }
  return pcm;
}

export function wavBlob(chunks, sampleRate) {
  const bytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646);
  header.setUint32(4, 36 + bytes, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, bytes, true);
  return new Blob([header.buffer, ...chunks], {type: 'audio/wav'});
}

export async function hash(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function localModel(address) {
  let url;
  try { url = new URL(address); } catch {}
  if (!url || url.protocol !== 'ws:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || !url.port || ['8767', '8791'].includes(url.port) || url.username || url.password
      || url.search || url.hash || url.pathname !== '/') {
    throw new Error('需要独立的本机 WebSocket 或 SSH 转发端口，例如 ws://127.0.0.1:18793。');
  }
  return url.href;
}

export function connect(options, publish, player) {
  const {url, start, expectedHash, expectedAccountHash, input, initial, interrupt, interruptDelay, text} = options;
  const at = () => Math.round(performance.now() - started);
  const result = {status: '正在连接', events: [], chunks: [], replies: [], firstAudio: null, yieldAt: null};
  const started = performance.now();
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  let clock;
  let offset = 0;
  let reply = '';
  let interruptedAt;
  let followupAudioAt;
  let closed = false;
  let settle;
  const done = new Promise(resolve => { settle = resolve; });
  const send = frame => socket.send(JSON.stringify(frame));
  const report = () => publish(result, reply);
  const timeout = setTimeout(() => finish('已超时'), input === 'mic' ? 180_000 : 100_000);

  function finish(status) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearInterval(clock);
    if (player) player.flush();
    if (socket.readyState === WebSocket.OPEN && result.ready) send({type: 'session.end'});
    result.status = status;
    report();
    if (socket.readyState === WebSocket.CLOSED) {
      settle(result);
    } else {
      socket.close();
      const deadline = setTimeout(() => settle(result), 1800);
      socket.onclose = () => {
        clearTimeout(deadline);
        settle(result);
      };
    }
  }

  function tick() {
    if (socket.bufferedAmount > FRAME_BYTES * 30) return finish('音频发送积压，测试已结束');
    const useInterrupt = interrupt && result.firstAudio !== null && at() >= result.firstAudio + interruptDelay;
    if (useInterrupt && interruptedAt === undefined) {
      interruptedAt = at();
      result.interruptedAt = interruptedAt;
      result.events.push({at: interruptedAt, type: 'lab.interrupt'});
      offset = 0;
    }
    const pcm = useInterrupt ? interrupt : initial;
    const frame = new Uint8Array(FRAME_BYTES);
    if (pcm && offset < pcm.length) frame.set(pcm.subarray(offset, offset + FRAME_BYTES));
    socket.send(frame);
    offset += FRAME_BYTES;
  }

  socket.onopen = () => send(start);
  socket.onerror = () => finish('连接失败，请检查登录和服务状态');
  socket.onclose = () => finish('连接已关闭');
  socket.onmessage = ({data}) => {
    if (closed) return;
    if (data instanceof ArrayBuffer) {
      if (!result.ready) return;
      result.chunks.push(data);
      if (result.firstAudio === null) result.firstAudio = at();
      if (interruptedAt !== undefined && result.yieldAt !== null && followupAudioAt === undefined) {
        followupAudioAt = at();
        result.followupAudioAt = followupAudioAt;
      }
      player?.push(data);
      report();
      return;
    }
    let event;
    try { event = JSON.parse(data); } catch { return finish('服务回传了无效事件'); }
    result.events.push({...event, at: at()});
    if (event.type === 'error') return finish(event.message || event.code || '模型返回错误');
    if (event.type === 'queue') result.status = '排队等待接通';
    if (event.type === 'session.ready') {
      if (expectedAccountHash !== undefined && (event.account_prompt_sha256 ?? null) !== expectedAccountHash) {
        return finish('加载的账号规则不匹配，请重新读取账号规则');
      }
      if (expectedHash && event.assistant_instructions_sha256 !== expectedHash) {
        return finish('指令哈希不匹配，请核对隔离实例加载的文件');
      }
      if (expectedHash && event.qa_assistant_prompt) return finish('QA 契约不一致，需关闭 qa-assistant-prompt');
      if (expectedHash && event.mode !== start.mode) return finish('隔离服务返回的会话模式不一致');
      if (event.input_sample_rate !== 16000 || event.output_sample_rate !== 48000) {
        return finish('服务返回了不支持的采样率');
      }
      result.ready = event;
      result.status = '会话进行中';
      if (text) send({type: 'input.text', role: 'user', text});
      if (input !== 'mic') clock = setInterval(tick, 80);
    }
    if (event.type === 'yield') {
      result.yieldAt = at();
      player?.flush();
    }
    if (event.type === 'reply.started') reply = '';
    if (event.type === 'reply.text') reply += event.delta ?? '';
    if (event.type === 'reply.done') {
      result.replies.push({text: event.text ?? reply, reason: event.reason});
      reply = '';
      const complete = event.reason === 'eos' && (!interrupt || interruptedAt !== undefined);
      if (complete && start.mode === 'qa' && input !== 'mic') return finish('已收到完整回复');
      if (complete) result.status = '已收到回复';
    }
    if (event.type === 'tool_call') result.status = '已收到工具调用';
    report();
  };
  return {
    done,
    stop: () => finish('会话已结束'),
    text: (value, role = 'user') => {
      if (!result.ready || closed || !value.trim()) return false;
      send({type: 'input.text', role, text: value});
      result.events.push({type: 'lab.input.text', role, text: value, at: at()});
      report();
      return true;
    },
    audio: pcm => {
      if (result.ready && !closed && socket.bufferedAmount < FRAME_BYTES * 30) socket.send(pcm);
    },
  };
}
