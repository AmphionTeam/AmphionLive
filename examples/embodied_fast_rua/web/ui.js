'use strict';
const $ = id => document.getElementById(id),
  text = (id, s) => {
    if ($(id).textContent !== s) $(id).textContent = s;
  };
const c = $('picture'),
  g = c.getContext('2d'),
  W = c.height;
let state = {},
  ws,
  online = false,
  scene = 'switch',
  trail = [],
  photo = null,
  row = null,
  loading = false,
  token = 0,
  pending = null,
  received = 0;
let ctx,
  mute = false,
  stream,
  mctx,
  node,
  source,
  tracks = {R: new Set(), U: new Set()},
  ends = {R: 0, U: 0},
  requestMic = false;
const palettes = ['#68ecfa', '#ffc37b', '#66ef9d', '#83dffb'];
function warn(s) {
  $('message').hidden = !s;
  text('message', s);
}
function send(x) {
  if (!online || ws.readyState !== 1) {
    warn('尚未连接到服务器');
    return false;
  }
  ws.send(x);
  return true;
}
function enableAudio() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') ctx.resume().catch(() => warn('无法播放声音，请检查浏览器设置'));
}
function flush(k) {
  for (const src of tracks[k]) {
    try {
      src.stop();
    } catch {}
  }
  tracks[k].clear();
  ends[k] = 0;
}
function play(key, pcm) {
  const data = new Int16Array(pcm);
  wave(key === 'U' ? 'iw' : 'ow', data);
  if (!ctx || mute || ctx.state !== 'running') return;
  const b = ctx.createBuffer(1, data.length, key === 'U' ? 16000 : 48000),
    d = b.getChannelData(0);
  for (let i = 0; i < data.length; i++) d[i] = data[i] / 32768;
  const n = ctx.createBufferSource();
  n.buffer = b;
  n.connect(ctx.destination);
  if (ends[key] - ctx.currentTime > 0.75) flush(key);
  const t = Math.max(ends[key], ctx.currentTime + 0.035);
  tracks[key].add(n);
  n.onended = () => tracks[key].delete(n);
  n.start(t);
  ends[key] = t + b.duration;
}
const timers = {};
function wave(id, d) {
  const b = $(id).getContext('2d');
  b.clearRect(0, 0, 160, 28);
  b.fillStyle = d ? (id === 'iw' ? palettes[0] : palettes[2]) : '#445569';
  for (let i = 0; i < 32; i++) {
    let max = 0;
    if (d)
      for (let j = Math.floor((i * d.length) / 32); j < ((i + 1) * d.length) / 32; j += 3)
        max = Math.max(max, Math.abs(d[j] || 0));
    const h = 2 + Math.min(25, Math.round(Math.sqrt(max / 16384) * 26));
    b.fillRect(i * 5, 14 - h / 2, 3, h);
  }
  clearTimeout(timers[id]);
  if (d) timers[id] = setTimeout(() => wave(id), 180);
}
function closeMic(notify = true) {
  if (stream && notify && online) send('off');
  if (node) {
    node.port.onmessage = null;
    node.disconnect();
    source.disconnect();
  }
  if (stream) stream.getTracks().forEach(t => t.stop());
  if (mctx) mctx.close().catch(() => {});
  node = source = stream = mctx = null;
  $('mic').classList.remove('on');
  $('mic').querySelector('span').textContent = '开启麦克风';
}
async function mic() {
  if (stream) {
    closeMic();
    return;
  }
  if (requestMic) return;
  requestMic = true;
  enableAudio();
  warn('');
  try {
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error('该浏览器不支持麦克风，请用 Chrome 打开本机地址');
    const session = ws,
      run = state.id;
    const local = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: true, noiseSuppression: true, channelCount: 1},
      video: false,
    });
    stream = local;
    if (
      ws !== session ||
      run !== state.id ||
      !online ||
      ['boot', 'ending', 'error', 'done'].includes(state.phase)
    )
      throw Error('请先重置场景');
    mctx = new AudioContext({sampleRate: 16000});
    if (mctx.sampleRate !== 16000) throw Error('麦克风未能切换至 16 kHz');
    await mctx.audioWorklet.addModule('/meter.js');
    await mctx.resume();
    if (ws !== session || run !== state.id || !online) throw Error('连接已变化');
    source = mctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(mctx, 'frames');
    node.port.onmessage = e => {
      if (online && state.linked && ws.bufferedAmount < 65536) {
        send(e.data);
        wave('iw', new Int16Array(e.data));
      }
    };
    source.connect(node);
    node.connect(mctx.destination);
    send('mic');
    $('mic').classList.add('on');
    $('mic').querySelector('span').textContent = '关闭麦克风';
  } catch (e) {
    closeMic(false);
    warn('麦克风未开启 · ' + e.message + '。仍可使用语音按钮。');
  } finally {
    requestMic = false;
  }
}
function pill(x, y, label, color) {
  g.font = '600 21px -apple-system, "PingFang SC",sans-serif';
  const w = g.measureText(label).width + 26;
  x = Math.max(8, Math.min(W - w - 8, x - w / 2));
  y = Math.max(8, Math.min(W - 48, y));
  g.fillStyle = '#090f18e8';
  g.strokeStyle = color;
  g.lineWidth = 1.8;
  g.beginPath();
  g.roundRect(x, y, w, 38, 8);
  g.fill();
  g.stroke();
  g.fillStyle = color;
  g.fillText(label, x + 13, y + 26);
}
function marker(p, k, caption, above = false) {
  const x = p[0] * W,
    y = p[1] * W,
    col = palettes[k];
  if (x <= 0 || x >= W || y <= 0 || y >= W) return;
  g.lineWidth = 5;
  g.strokeStyle = col;
  g.beginPath();
  g.arc(x, y, 15, 0, 2 * Math.PI);
  g.stroke();
  g.fillStyle = col;
  g.beginPath();
  g.arc(x, y, 5, 0, 2 * Math.PI);
  g.fill();
  if (caption) pill(x, y + (above ? -68 : 24), caption, col);
}
function draw() {
  if (!photo || !row) return;
  g.drawImage(photo, 0, 0, W * 2, W);
  const xy = row.xy;
  g.save();
  g.beginPath();
  g.rect(0, 0, W, W);
  g.clip();
  const t = trail.filter(v => v.step <= row.step);
  for (let i = 1; i < t.length; i++) {
    const a = t[i - 1],
      b = t[i];
    g.beginPath();
    g.moveTo(a.x * W, a.y * W);
    g.lineTo(b.x * W, b.y * W);
    g.strokeStyle = '#11151ac9';
    g.lineWidth = 8;
    g.stroke();
    g.lineWidth = 4;
    g.strokeStyle = b.changed ? palettes[2] : palettes[1];
    g.stroke();
    if (i % 7 === 0 && Math.hypot(b.x - a.x, b.y - a.y) > 0.0025) {
      g.save();
      g.translate(b.x * W, b.y * W);
      g.rotate(Math.atan2(b.y - a.y, b.x - a.x));
      g.fillStyle = g.strokeStyle;
      g.beginPath();
      g.moveTo(9, 0);
      g.lineTo(-8, -9);
      g.lineTo(-5, 0);
      g.lineTo(-8, 9);
      g.closePath();
      g.fill();
      g.restore();
    }
  }
  marker(xy[1], 1, 'A · 左侧木柜');
  const close = Math.hypot(xy[2][0] - xy[3][0], xy[2][1] - xy[3][1]) < 0.16;
  marker(xy[2], 2, 'B · 黑碗', close);
  marker(xy[3], 3, '目标 · 餐盘');
  let label =
    state.phase === 'hold'
      ? state.interrupt === 'HARD_ABORT'
        ? 'STOP'
        : 'VOICE HOLD'
      : state.phase === 'done' && state.interrupt === 'HARD_ABORT'
        ? 'STOP'
        : null;
  marker(xy[0], 0, label, true);
  g.restore();
  text('tip', '帧对应第 ' + row.step + ' 步  ·  Z ' + (row.xyz[2] * 100).toFixed(1) + ' cm');
}
async function decode() {
  if (loading) return;
  loading = true;
  try {
    while (pending) {
      const {meta, blob, n} = pending;
      pending = null;
      const img = await createImageBitmap(blob);
      if (n !== token || (row && meta.step < row.step)) {
        img.close();
        continue;
      }
      if (photo) photo.close();
      photo = img;
      row = meta;
      received++;
      $('empty').hidden = true;
      draw();
    }
  } catch (e) {
    warn('画面解码失败 · ' + e.message);
  } finally {
    loading = false;
  }
}
function readMedia(bytes) {
  const b = new Uint8Array(bytes);
  if (b[0] === 74) {
    const k = b.indexOf(10),
      meta = JSON.parse(new TextDecoder().decode(b.subarray(1, k)));
    pending = {meta, blob: new Blob([b.subarray(k + 1)], {type: 'image/jpeg'}), n: token};
    decode();
  } else play(String.fromCharCode(b[0]), bytes.slice(1));
}
function clear() {
  if (photo) photo.close();
  token++;
  pending = photo = row = null;
  trail = [];
  received = 0;
  g.clearRect(0, 0, c.width, c.height);
  $('empty').hidden = false;
  state = {};
  flush('U');
  flush('R');
  wave('iw');
  wave('ow');
  warn('');
}
function tick(r) {
  if (!r) return;
  text('grip', (state.held ? '持物 · ' : '') + r.width.toFixed(1) + ' mm');
  text('sim', r.sim.toFixed(2) + ' s');
  text('step', r.step + '/' + r.limit);
  text(
    'xyz',
    'TCP  ' + r.xyz.map(x => x.toFixed(3)).join('   ') + ' m  ·  ' + r.velocity.toFixed(1) + ' mm/s'
  );
  if (!trail.length || trail[trail.length - 1].step < r.step)
    trail.push({step: r.step, x: r.xy[0][0], y: r.xy[0][1], changed: !!state.changed});
}
function stages() {
  const carry = scene === 'carry',
    enc = scene === 'auto';
  const labels = carry
    ? ['抓取黑碗', '抬起与搬运', '识别 Stop', '停止并保持夹爪']
    : ['移向左柜', enc ? '鼓励与继续' : '运动中改口', '空中悬停', '转向黑碗并放置'];
  const stim = state.cue,
    phase = state.phase;
  const patch = state.events?.findLast(v => v.event === 'dispatch' && v.kind === 'HOT_PATCH');
  const newGoal = patch && state.events.some(v => v.event === 'goal' && v.elapsed >= patch.elapsed);
  if (!carry && newGoal && !state.changed) labels[3] = '执行新委托';
  if (!carry && state.brakeCount === 0) labels[2] = '已在控制步间停留';
  if (!carry && state.interrupt === 'HARD_ABORT') {
    labels[2] = '中止当前动作';
    labels[3] = '保持夹爪目标';
  }
  const idle = phase === 'ready' || phase === 'boot' || !phase;
  let step = idle ? -1 : 0;
  if (!idle && carry)
    step =
      state.interrupt === 'HARD_ABORT' && state.brake != null
        ? 3
        : stim === 'stop' || state.interrupt === 'HARD_ABORT'
          ? 2
          : state.held
            ? 1
            : 0;
  if (!idle && !carry)
    step =
      state.interrupt === 'HARD_ABORT'
        ? 3
        : state.changed || (newGoal && state.phase !== 'hold')
          ? 3
          : state.interrupt === 'SPEECH_HOLD'
            ? 2
            : stim === 'encourage' || stim === 'change'
              ? 1
              : 0;
  const nodes = labels.map((label, i) => {
    const item = document.createElement('div');
    const past = i < step || (i === 3 && step === 3 && state.ok);
    item.className = 'stage ' + (past ? 'past' : i === step ? 'now' : '');
    const j = document.createElement('i');
    j.textContent = String(i + 1).padStart(2, '0');
    item.append(j, document.createTextNode(label));
    return item;
  });
  $('stages').replaceChildren(...nodes);
}
function render(n = {}) {
  const p = state.phase,
    ready = online && p === 'ready',
    ended = ['error', 'done'].includes(p),
    busy = online && ['listening', 'moving', 'hold', 'planning', 'tool'].includes(p);
  const free = online && (ready || ended),
    carry = scene === 'carry';
  $('net').className = 'network ' + (online ? 'online' : 'off');
  text(
    'net',
    online
      ? ended
        ? '已连接 · 本轮结束'
        : p === 'boot'
          ? '服务器已连接'
          : '已连接 · 仿真'
      : failures
        ? '连接中断'
        : '正在连接'
  );
  const title = state.title || '正在初始化';
  text('state', online ? title : failures ? '连接中断 · 等待重连' : '正在连接服务器');
  $('state').dataset.kind = online ? p : 'error';
  text('emptyText', online ? title : '正在连接服务器');
  $('run').disabled = !free || !state.prompts;
  $('run').querySelector('span').textContent = ended ? '再运行一次' : busy ? '运行中' : '运行演示';
  $('tabA').disabled = $('tabB').disabled = $('enc').disabled = !free || !state.prompts;
  $('tabA').classList.toggle('active', !carry);
  $('tabB').classList.toggle('active', carry);
  $('withEnc').hidden = carry;
  $('abort').disabled = !busy;
  $('reset').disabled = !online || p === 'boot' || p === 'ending';
  $('autoOff').disabled = !busy || !state.automatic;
  $('mic').disabled = !!state.halted || (!ready && !busy && !stream);
  for (const b of document.querySelectorAll('[data-clip]')) {
    b.disabled = !state.prompts || !(busy || (free && ['start', 'bowl'].includes(b.dataset.clip)));
    b.classList.toggle('on', state.clip === b.dataset.clip && busy);
  }
  text('wall', (state.wall || 0).toFixed(1) + ' s');
  text('llm', state.llm ? state.llm + ' ms' : '—');
  text(
    'brake',
    state.brake != null ? (state.brakeCount === 0 ? '0 步' : state.brake + ' ms') : '—'
  );
  if (!state.tick) for (const key of ['grip', 'step', 'sim', 'xyz']) text(key, '—');
  if (state.tick) tick(state.tick);
  const first = carry
    ? 'Pick the black bowl between the plate and the ramekin and place it on the plate.'
    : 'Move the gripper over the wooden cabinet on the left side of the table.';
  const demo = carry
    ? '先抓碗，检测到持碗横移后发送 “Stop! Freeze right there!”'
    : scene === 'auto'
      ? '先发左柜指令，在规划时插入鼓励语，机械臂运动后再发改口语音。'
      : '先移向左柜，机械臂开始运动后发送 “Wait, actually pick the black bowl…”';
  const heard = state.asr || state.script || '可开启麦克风，或使用下方语音按钮。';
  text('heard', heard);
  text('reply', state.reply || '等待 AmphionLive 实时回复');
  $('heard').classList.toggle('muted', !state.asr && !state.script);
  $('reply').classList.toggle('muted', !state.reply);
  $('input').classList.toggle('hearing', !!state.clip || (!!state.partial && busy));
  $('output').classList.toggle('talking', !!state.speaking);
  text(
    'inState',
    state.partial && busy
      ? '识别中'
      : state.asr
        ? '识别文本'
        : state.clip
          ? '预设语音'
          : state.mic
            ? '开麦监听'
            : '语音输入'
  );
  text('outState', state.speaking ? '说话中' : state.linked ? '已连接' : '语音回复');
  text('goal', state.goal || (ready ? '预设指令 · ' + first : '等待语音委托'));
  text(
    'hint',
    !state.prompts
      ? '演示语音未安装。请使用麦克风，或在部署环境中运行 voice_inputs.py 后重启。'
      : ended
        ? '本轮已结束。点“再运行一次”重新加载仿真，点“重置”可回到麦克风控制。'
        : state.mic
          ? '正在监听你的麦克风。建议戴耳机，用英文说出指令或在运动中说 “Stop!”'
          : busy && !state.automatic
            ? '手动控制中。可直接改口，或在运动时点“喊 Stop”测试语音打断。'
            : '演示流程　' + demo
  );
  const last = (state.events || []).findLast(
    v => v.event === 'dispatch' || v.event === 'brake' || v.event === 'route'
  );
  text('event', last ? last.info : '');
  if (state.slip) warn('控制器报告夹爪滑移，请观察腕部画面。');
  else if (state.goal && state.goal.toLowerCase().includes('black bolt'))
    warn('模型委托中出现了 “black bolt”。请核对当前目标，可再次点击“等等，改抓黑碗”。');
  else if ($('message').textContent.includes('black bolt')) warn('');
  text('turn', 'Fast-RUA · ' + (state.turn ? '第 ' + state.turn + ' 轮' : '等待模型'));
  text('code', state.code || '模型生成的 Python 动作会显示在这里');
  if (n.events || n.reset || !state.events) {
    const rows = (state.events || []).slice().reverse();
    text('latest', rows.length ? rows[0].info : '');
    $('events').replaceChildren(
      ...rows.map(v => {
        const div = document.createElement('div'),
          b = document.createElement('b');
        b.textContent = v.elapsed.toFixed(1) + ' s · ' + v.step;
        div.append(b, document.createTextNode(v.info));
        return div;
      })
    );
  }
  stages();
  if (n.phase || n.interrupt) draw();
}
let failures = 0,
  retry = 0;
function reconnectIn(ms) {
  clearTimeout(retry);
  retry = setTimeout(connect, ms);
}
function disconnected(reason) {
  $('empty').hidden = false;
  $('recover').hidden = false;
  text(
    'emptyText',
    reason === 'One operator at a time'
      ? '当前已有操作员，请先关闭其他页面。'
      : '连接中断，正在尝试重连。'
  );
}
$('recover').onclick = () => reconnectIn(0);
function connect() {
  if (ws && ws.readyState <= 1) return;
  ws = new WebSocket('ws://' + location.host + '/live');
  ws.binaryType = 'arraybuffer';
  ws.onmessage = e => {
    if (typeof e.data !== 'string') {
      readMedia(e.data);
      return;
    }
    const n = JSON.parse(e.data);
    if (!online || n.reset) {
      clear();
      online = true;
      failures = 0;
      $('recover').hidden = true;
    }
    if (n.flush) flush('R');
    Object.assign(state, n);
    if (
      n.scenario &&
      ['auto', 'switch', 'carry', 'bowl'].includes(n.scenario) &&
      n.phase !== 'ready' &&
      n.phase !== 'boot'
    ) {
      scene = n.scenario === 'bowl' ? 'carry' : n.scenario;
      $('enc').checked = scene === 'auto';
    }
    if (n.halted || ['ending', 'done', 'error', 'boot'].includes(n.phase)) closeMic(false);
    if (n.tick && Object.keys(n).length === 1) tick(n.tick);
    else if (n.wall && Object.keys(n).length === 1) text('wall', n.wall.toFixed(1) + ' s');
    else render(n);
  };
  ws.onclose = e => {
    online = false;
    failures++;
    closeMic(false);
    flush('R');
    flush('U');
    render();
    disconnected(e.reason);
    reconnectIn(Math.min(60000, 2000 * 2 ** Math.min(5, failures - 1)));
  };
}
$('tabA').onclick = () => {
  scene = $('enc').checked ? 'auto' : 'switch';
  render();
};
$('tabB').onclick = () => {
  scene = 'carry';
  render();
};
$('enc').onchange = () => {
  scene = $('enc').checked ? 'auto' : 'switch';
  render();
};
$('sound').onclick = () => {
  mute = !mute;
  if (mute) {
    flush('U');
    flush('R');
  } else enableAudio();
  $('sound').querySelector('span').textContent = mute ? '声音关' : '声音开';
};
$('abort').onclick = () => {
  send('abort');
  closeMic();
  flush('U');
};
$('reset').onclick = () => {
  send('reset');
  closeMic();
  flush('U');
  flush('R');
};
$('run').onclick = () => {
  enableAudio();
  warn('');
  if (send(scene)) $('run').disabled = true;
};
$('mic').onclick = mic;
$('autoOff').onclick = () => send('manual');
for (const b of document.querySelectorAll('[data-clip]'))
  b.onclick = () => {
    enableAudio();
    warn('');
    send(b.dataset.clip);
  };
window.addEventListener('pagehide', () => closeMic());
render();
wave('iw');
wave('ow');
connect();
