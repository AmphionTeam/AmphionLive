import {openMicrophone} from './go2Microphone.js';
import {VoiceDrive, prepareVoiceClock, SoundPause, VoicePackets, staleMotionReply} from './go2VoiceDrive.js';
import {keyboardController as keys} from './utils/KeyboardControl.js';

const now = () => performance.now() / 1000;
export function mountVoice(demo, api) {
  const el = document.createElement('section');
  el.id = 'go2-voice';
  el.className = 'lil-gui allow-touch-styles';
  el.innerHTML = `
  <style>
  #go2-voice{--font-size:13px;--widget-border-radius:0;position:fixed;z-index:90;left:15px;top:0;
    width:min(316px,calc(100vw - 24px));max-height:100dvh;overflow:auto;scrollbar-width:thin}
  #go2-voice .title{display:block;text-align:left;border:0;background:var(--title-background-color);color:var(--title-text-color)}
  #go2-voice .title[aria-expanded=false]::before{content:"▸"}
  #go2-voice button:focus-visible,#go2-voice summary:focus-visible{outline:1px solid var(--number-color);outline-offset:-1px}
  #go2-voice button:disabled{opacity:.6;cursor:default}
  #go2-voice button[aria-pressed=true]{color:var(--number-color);background:var(--focus-color)}
  #go2-voice .voice-controls,#go2-voice [data-k=body]{padding:var(--padding)}
  #go2-voice [data-k=body]{border-top:1px solid var(--widget-color)}
  #go2-voice .row{display:flex;gap:var(--spacing)}
  #go2-voice .row button{flex:1 1 auto;width:auto;white-space:nowrap}
  #go2-voice .voice-controls>*+*,#go2-voice [data-k=body]>*+*,#go2-voice details>*+*{margin-top:var(--spacing)}
  #go2-voice small{display:block;color:#b7c9d4;line-height:1.5;font-size:12px;padding:2px 4px;overflow-wrap:anywhere}
  #go2-voice dl{display:grid;grid-template-columns:var(--name-width) minmax(0,1fr);row-gap:var(--spacing)}
  #go2-voice dt{line-height:var(--widget-height);color:#aaa}
  #go2-voice dd,#go2-voice [data-k=status]{color:var(--string-color);background:#303030;min-height:var(--widget-height);
    padding:1px 4px;font-size:var(--input-font-size);line-height:calc(var(--widget-height) - 2px);overflow-wrap:anywhere}
  #go2-voice dd{max-height:calc(4 * var(--widget-height));overflow:auto}
  #go2-voice [data-k=measured],#go2-voice [data-k=delay]{color:var(--number-color)}
  #go2-voice details{border-block:1px solid var(--widget-color);margin-inline:calc(-1 * var(--padding))}
  #go2-voice details[open]{padding-bottom:var(--padding)}
  #go2-voice details .row{margin-inline:var(--padding)}
  #go2-voice summary{list-style:none;cursor:pointer;font-weight:600;padding:0 var(--padding);
    line-height:calc(var(--widget-height) + var(--spacing))}
  #go2-voice summary::-webkit-details-marker{display:none}
  #go2-voice summary::before{content:"▸";font-family:lil-gui;padding-right:2px}
  #go2-voice details[open] summary::before{content:"▾"}
  #go2-voice meter{appearance:none;-webkit-appearance:none;width:100%;height:4px;display:block;
    background:var(--widget-color);border:0;border-radius:0}
  #go2-voice meter::-webkit-meter-bar{background:var(--widget-color);border:0;border-radius:0;height:4px}
  #go2-voice meter::-webkit-meter-optimum-value{background:var(--number-color);border-radius:0}
  #go2-voice meter::-moz-meter-bar{background:var(--number-color)}
  @media(max-width:780px){#go2-voice{top:auto;bottom:8px;left:8px;width:min(316px,calc(100vw - 16px));max-height:58dvh}}
  </style>
  <button type="button" class="title" data-k="fold" aria-controls="go2-voice-body" aria-expanded="true">Amphion Live · 语音控制</button>
  <div class="voice-controls">
    <div data-k="status" role="status">未连接 · 仅控制当前仿真</div>
    <div class="row"><button data-k="mic">开启麦克风</button><button data-k="mute">声音开</button><button data-k="stop">停止并断开</button></div>
  </div>
  <div id="go2-voice-body" data-k="body">
    <label>输入设备 <select data-k="source"><option value="default">系统默认麦克风</option><option value="xvf">XVF3800 · USB Bridge</option></select></label>
    <small data-k="input">麦克风未开启</small>
    <meter data-k="level" min="0" max="1" value="0"></meter>
    <dl><dt>听到</dt><dd data-k="heard">—</dd><dt>回复</dt><dd data-k="reply">—</dd><dt>委托</dt><dd data-k="tool">—</dd><dt>运动</dt><dd data-k="action" aria-live="polite">待命</dd><dt>实测</dt><dd data-k="measured">—</dd><dt>积压</dt><dd data-k="delay">—</dd></dl>
    <small>试说「往前走」「慢一点」「改成右转」「停下」。右转默认 90°，再一点追加 30°。前进 1 米，后退或横移半米。说“一直往前走”最多 10 秒。空格停止。</small>
    <div class="row"><button type="button" data-k="soundPause" aria-pressed="false">出声先暂停 · 关</button></div>
    <small>持续声音会暂停运动，噪声也可能触发。戴耳机使用，说“继续”恢复。</small>
    <details><summary>语音文件测试 · 不使用麦克风</summary>
      <input data-k="wav" type="file" accept=".wav,audio/wav" aria-label="WAV">
      <div class="row"><button data-k="send">发送 WAV</button></div>
      <small>请选择不超过 60 秒的 WAV。发送后可继续追加口令，结束时点「停止并断开」。</small>
    </details>
    <small>音频会发送至配置的 Amphion Live 服务。建议戴耳机。切后台或手动接管会结束语音。</small>
  </div>`;
  document.body.appendChild(el);
  const $ = k => el.querySelector('[data-k="' + k + '"]');
  const text = (k, v) => {
    $(k).textContent = v || '—';
  };
  let live = null,
    muted = false,
    soundPause = false;
  $('soundPause').onclick = e => {
    e.stopPropagation();
    soundPause = !soundPause;
    live?.onset.reset();
    e.currentTarget.setAttribute('aria-pressed', String(soundPause));
    e.currentTarget.textContent = '出声先暂停 · ' + (soundPause ? '开' : '关');
    e.currentTarget.blur();
  };
  const sources = new Set();
  function flush(s) {
    for (const n of sources) {
      try {
        n.stop();
      } catch {}
    }
    sources.clear();
    s.end = 0;
  }
  function play(s, bytes) {
    const ctx = s.out;
    if (muted || s.silence || ctx.state !== 'running' || !bytes.byteLength) return;
    const data = new Int16Array(bytes),
      b = ctx.createBuffer(1, data.length, 48000),
      samples = b.getChannelData(0);
    for (let i = 0; i < data.length; i++) samples[i] = data[i] / 32768;
    if (s.end - ctx.currentTime > 0.75) flush(s);
    const n = ctx.createBufferSource();
    n.buffer = b;
    n.connect(ctx.destination);
    const start = Math.max(s.end, ctx.currentTime + 0.035);
    sources.add(n);
    n.onended = () => sources.delete(n);
    n.start(start);
    s.end = start + b.duration;
  }
  function close(reason) {
    const s = live;
    live = null;
    if (s) {
      clearInterval(s.watch);
      clearInterval(s.pump);
      clearTimeout(s.timeout);
      s.ws?.close();
      if (s.node) {
        s.node.port.onmessage = null;
        s.node.disconnect();
      }
      s.stream?.getTracks().forEach(t => t.stop());
      s.input?.close().catch(() => {});
      flush(s);
      s.out?.close().catch(() => {});
      try {
        s.drive?.close();
      } catch {}
      text('action', s.ready ? '语音任务已撤销' : '未开始运动');
    }
    $('source').disabled = false;
    text('input', '麦克风未开启');
    $('level').value = 0;
    text('measured', '—');
    text('delay', '—');
    text('mic', '开启麦克风');
    text('status', reason);
  }
  function fail(s, err) {
    if (live !== s) return;
    const message = err.message || String(err);
    close(
      err.name === 'NotAllowedError' || /Permission denied/i.test(message)
        ? '麦克风未授权，请检查浏览器站点权限及系统麦克风设置'
        : message
    );
  }
  function audio(s, buf) {
    if (!s.ready || live !== s || s.ws.readyState !== 1) return;
    if (s.ws.bufferedAmount > 65536) return close('上行拥堵，已断开');
    const samples = new Int16Array(buf);
    s.lastAudio = now();
    if (soundPause) {
      try {
        guard(s);
        if (s.onset.feed(samples, s.drive)) {
          flush(s);
          s.silence = true;
          s.answer = '';
          text('reply', '—');
        }
      } catch (err) {
        return fail(s, err);
      }
    }
    try {
      const packet = s.packets.push(samples);
      if (!packet) return;
      let max = 0;
      for (const v of packet) max = Math.max(max, Math.abs(v));
      $('level').value = Math.sqrt(max / 32768);
      s.ws.send(packet);
    } catch (err) {
      fail(s, err);
    }
  }
  function receive(s, packet) {
    if (live !== s) return;
    if (typeof packet !== 'string') return play(s, packet);
    const x = JSON.parse(packet);
    if (x.type === 'error') return close(x.message);
    if (x.type === 'ready') {
      if (x.knowledge !== 1) return close('语音库版本不匹配，请刷新页面');
      clearTimeout(s.timeout);
      s.ready = true;
      s.pong = s.lastAudio = now();
      text('action', '知识库已就绪 · 等待口令');
      text('status', s.mic ? '已连接 · 持续监听' : '已连接 · 文件输入');
      if (!s.mic) {
        let warm = 9;
        s.pump = setInterval(() => {
          const block = new Uint8Array(2560);
          if (warm > 0) warm--;
          else if (s.clip?.length) {
            block.set(s.clip.subarray(0, 2560));
            s.clip = s.clip.subarray(2560);
          }
          audio(s, block.buffer);
        }, 80);
      }
    } else if (x.type === 'pong') s.pong = x.stamp;
    else if (x.type === 'idle' || x.type === 'stats') {
      text(
        'delay',
        x.paused
          ? '静音待命 · 仍在监听'
          : x.type === 'idle'
            ? '已唤醒'
            : (x.lag_ms / 1000).toFixed(2) + ' 秒 · 语音帧估计'
      );
    } else if (x.type === 'user.text') text('heard', x.text);
    else if (x.type === 'reply.started') {
      s.silence = false;
      s.answer = '';
      text('reply', '…');
    } else if ((x.type === 'reply.text' || x.type === 'reply.done') && !s.silence) {
      s.answer = x.type === 'reply.text' ? s.answer + x.delta : x.text || s.answer;
      if (staleMotionReply(s.answer, s.drive)) {
        flush(s);
        s.silence = true;
        s.answer = '';
        text('reply', '已忽略与当前运动不符的播报');
      } else text('reply', s.answer);
    } else if (x.type === 'yield') flush(s);
    else if (x.type === 'forget') {
      s.drive.forget();
      text('tool', x.reason);
    } else if (x.type === 'delegate') {
      text('tool', x.kind + ' · ' + x.text);
      if (x.blocked) text('action', x.blocked);
    } else if (x.type === 'tool_call.rejected') text('tool', '模型未通过工具校验');
    else if (x.type === 'action') {
      guard(s);
      if (x.source !== 'amphion_delegate' && x.source !== 'tool_validation')
        text('tool', x.kind + ' · 字幕抢占');
      if (['stop', 'hold', 'reject'].includes(x.action.op)) {
        flush(s);
        s.silence = true;
        s.answer = '';
        text('reply', '—');
      }
      s.drive.apply(x);
    }
  }
  function guard(s) {
    if (
      document.hidden ||
      demo.params.paused ||
      !demo.rt?.valid ||
      s.data !== demo.data ||
      s.drive.motion !== keys.customController?.motion ||
      !keys.getPolicyStatus().loaded
    )
      throw Error('仿真已切换、暂停或策略不可用，语音已断开');
    if (now() - s.pong > 1.6 || now() - s.lastAudio > 1.6) throw Error('语音链路超时，已断开');
  }
  async function start(mic) {
    close('正在准备语音…');
    const s = (live = {
      mic,
      end: 0,
      answer: '',
      data: demo.data,
      ready: false,
      ping: 0,
      onset: new SoundPause(),
      packets: new VoicePackets(),
    });
    try {
      if (!demo.ready || demo.params.paused || !keys.customController?.motion)
        throw Error('请先启动 Go2 实时仿真');
      if (!demo.rt?.valid) throw Error('请先点击「停止并重新计时」再开启语音');
      if (demo.bridge && !demo.bridge.disabled) throw Error('请在 bridge=off 的独立仿真中使用语音');
      s.out = new AudioContext();
      s.out.resume().catch(() => {});
      text('mic', mic ? '关闭麦克风' : '切换到麦克风');
      for (const k of ['heard', 'reply', 'tool', 'action', 'delay', 'measured']) text(k, '—');
      if (mic) {
        if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
          throw Error('当前浏览器不支持开麦，请用本机 Safari');
        // Safari needs the audio context activated on the original button click.
        s.input = new AudioContext({sampleRate: 16000});
        if (s.input.sampleRate !== 16000) throw Error('无法使用 16 kHz 麦克风');
        s.input.resume().catch(err => fail(s, err));
        text('status', '请在浏览器中允许麦克风');
        $('source').disabled = true;
        const stream = await openMicrophone(navigator.mediaDevices, $('source').value, () => live === s);
        if (!stream) return;
        if (live !== s) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        s.stream = stream;
        text('input', '正在采集 · ' + (stream.getAudioTracks()[0].label || '默认设备'));
        stream.getAudioTracks()[0].onended = () => fail(s, Error('麦克风已断开'));
        await s.input.audioWorklet.addModule('/src/go2Frames.js');
        if (live !== s) return;
        await s.input.resume();
        if (live !== s) return;
        s.node = new AudioWorkletNode(s.input, 'frames', {processorOptions: {shortBlocks: true}});
        s.node.port.onmessage = e => audio(s, e.data);
        s.input.createMediaStreamSource(stream).connect(s.node);
        s.node.connect(s.input.destination);
      }
      if (!mic) text('input', '文件输入 · 麦克风未开启');
      if (!keys.getPolicyStatus().loaded) {
        text('status', '正在加载 MoE 运动策略…');
        await keys.policyCommand({type: 'policy', action: 'load', id: 'moe_rough'});
        if (live !== s) return;
        if (!keys.getPolicyStatus().loaded) throw Error('MoE 策略加载失败');
      }
      const current = () => {
        if (live !== s) return false;
        if (document.hidden || demo.params.paused || s.data !== demo.data) throw Error('仿真已切换或暂停');
        return true;
      };
      text('status', '策略就绪 · 检查仿真计时…');
      if (!(await prepareVoiceClock(demo, api, current, () => new Promise(requestAnimationFrame)))) return;
      text('status', '正在连接 Amphion Live…');
      s.drive = new VoiceDrive(api, keys.customController.motion, now, (ack, label) => {
        text('action', label);
        if (s.ws.readyState === 1) s.ws.send(JSON.stringify(ack));
      });
      const ws = (s.ws = new WebSocket(
        (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/go2-voice'
      ));
      ws.binaryType = 'arraybuffer';
      ws.onmessage = e => {
        try {
          receive(s, e.data);
        } catch (err) {
          fail(s, err);
        }
      };
      ws.onerror = () => fail(s, Error('语音服务未连接，请检查网关'));
      ws.onclose = () => fail(s, Error('语音服务已断开'));
      s.timeout = setTimeout(() => fail(s, Error('模型连接超时')), 35000);
      s.watch = setInterval(() => {
        if (!s.ready || live !== s) return;
        try {
          guard(s);
          if (now() - s.ping > 0.35) {
            s.ping = now();
            ws.send(JSON.stringify({type: 'ping', stamp: s.ping}));
          }
          s.drive.tick();
          if (!s.telemetry || now() - s.telemetry > 0.2) {
            const b = keys.getRobotState()?.base;
            if (b)
              text(
                'measured',
                Math.hypot(...b.linearVelocity.slice(0, 2)).toFixed(2) +
                  ' m/s · ' +
                  b.angularVelocity[2].toFixed(2) +
                  ' rad/s'
              );
            s.telemetry = now();
          }
        } catch (err) {
          fail(s, err);
        }
      }, 40);
    } catch (err) {
      fail(s, err);
    }
    return s;
  }
  $('mic').onclick = () => (live?.mic ? close('麦克风已关闭') : start(true));
  $('stop').onclick = () => {
    close('已断开');
    api.StopMove();
    text('action', '已下发停止');
  };
  $('mute').onclick = () => {
    muted = !muted;
    if (live && muted) flush(live);
    text('mute', muted ? '声音关' : '声音开');
  };
  $('fold').onclick = () => {
    const b = $('body');
    b.hidden = !b.hidden;
    $('fold').setAttribute('aria-expanded', String(!b.hidden));
  };
  $('send').onclick = async () => {
    const file = $('wav').files[0];
    if (!file || !/\.wav$/i.test(file.name) || file.size > 12 * 1024 * 1024) {
      text('input', '请选择 12 MB 以内的 WAV 文件');
      return;
    }
    $('send').disabled = true;
    try {
      const s = live && !live.mic ? live : await start(false);
      if (!s || live !== s) return;
      try {
        const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await file.arrayBuffer());
        if (live !== s) return;
        if (!audio.length || audio.duration > 60) throw Error('请使用 60 秒以内的口令');
        const pcm = Int16Array.from(audio.getChannelData(0), x =>
          Math.max(-32768, Math.min(32767, Math.round(x * 32768)))
        );
        s.clip = new Uint8Array(pcm.buffer);
        text('input', '发送文件 · ' + file.name);
      } catch (err) {
        fail(s, err);
      }
    } finally {
      $('send').disabled = false;
    }
  };
  const takeover = () => {
    if (live) close('手动接管 · 语音已断开');
  };
  window.addEventListener(
    'keydown',
    e => {
      if (
        ['Space', 'KeyX', 'KeyA', 'KeyD', 'KeyW', 'KeyS', 'KeyQ', 'KeyE', 'Backspace'].includes(e.code) &&
        !e.target.matches?.('input,textarea,select')
      )
        takeover();
    },
    true
  );
  window.addEventListener(
    'click',
    e => {
      if (!live || el.contains(e.target)) return;
      if (e.target.closest('button,.controller') && !e.target.closest('button.title')) takeover();
    },
    true
  );
  window.addEventListener('pagehide', takeover);
  window.addEventListener('blur', () => {
    if (live?.ready) takeover();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) takeover();
  });
}
