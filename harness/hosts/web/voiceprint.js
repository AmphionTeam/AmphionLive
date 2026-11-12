/*
 * 声纹 (labs): voiceprints for target-speaker captions (gateway voiceprint.py). Depends only on:
 *
 *   GET    /auth/voiceprints  -> {ok, available:bool, max, voiceprints:[{id, name, created}]}   oldest first
 *   POST   /auth/voiceprints {name, clips:[3 × base64 WAV, 16 kHz mono PCM16]} -> {ok, voiceprint}
 *            400 name_required | clips_required; 409 voiceprint_limit; 503 voiceprint_unavailable;
 *            422 {error, audio_index?}: speaker_samples_inconsistent | insufficient_speech | audio_too_quiet |
 *                low_quality | audio_clipped | too_short | empty
 *   DELETE /auth/voiceprints/<id> -> {ok}   404 not_found
 *
 * What the page says has to be true: only captions change (the model still hears everyone), and a voiceprint only
 * matches the device it was recorded on (10-30, cn-test: a phone voiceprint never matched the same person on a
 * computer and the reverse), so the choice is kept per device and each device records its own.
 */
import {h} from './admin.js';
import {MIC_CONSTRAINTS} from './audio.js';

export const CLIP_SECONDS = 8;
/** The service builds no identity from a clip with under ~5 s of speech; ask for a little more. */
export const MIN_SPEECH_SECONDS = 5.5;
const SPEECH_RMS = 0.02;
const LEVEL_SECONDS = 0.05; // the capture worklet reports a level every 50 ms

export const READING = [
  '今天天气不错，我打算下午出去走走，顺便去超市买点水果和牛奶，晚上回来再做饭。',
  '我平时喜欢用语音和助手聊天，问问天气、查查资料，有时候也让它帮我安排明天的日程。',
  '这是我的声音，请记住它。以后通话的时候，只把我说的话写成字幕，旁边其他人的声音不用显示。',
];

const ERRORS = {
  speaker_samples_inconsistent: '三段听起来不像同一个人，请在安静的地方由同一个人重录。',
  insufficient_speech: '有效说话时间不够，请每段都把句子完整读完。',
  too_short: '录音太短，请把句子完整读完。',
  empty: '没有录到声音，请检查麦克风后重录。',
  audio_too_quiet: '声音太小，请离麦克风近一点、大声一点重录。',
  audio_clipped: '声音太大有爆音，请离麦克风远一点重录。',
  low_quality: '录音质量不够好，请换个安静的地方重录。',
  voiceprint_limit: '声纹数量已达上限，请先删除不用的声纹。',
  voiceprint_unavailable: '声纹服务暂时不可用，请稍后再试。',
  name_required: '请给这个声纹起个名字（20 字以内）。',
};

/** The browser's guess at the device, for the default name: voiceprints are per device. */
export function deviceName(ua = globalThis.navigator?.userAgent ?? '') {
  if (/iPad|Tablet/i.test(ua)) return '我的平板';
  if (/iPhone|Android.*Mobile|Mobile/i.test(ua)) return '我的手机';
  return '我的电脑';
}

/** PCM16 LE mono 16 kHz samples -> a WAV file's bytes. */
export function wav(samples, rate = 16000) {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(bytes);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  new Int16Array(bytes, 44).set(samples);
  return new Uint8Array(bytes);
}

export function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** One clip from the microphone, through the call's own capture path (same echo cancellation and 16 kHz). */
class ClipRecorder {
  /** Call from the tap (iOS): the AudioContext is created and resumed before any await. */
  constructor() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    this.ctx = new AC({latencyHint: 'interactive'});
    this.resumed = this.ctx.resume();
    this.chunks = [];
    this.speech = 0;
    this.onLevel = () => {};
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    await this.ctx.audioWorklet.addModule(new URL('capture-worklet.js', import.meta.url).toString());
    await this.resumed.catch(() => undefined);
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'livecode-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit'});
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    this.source.connect(this.node);
    this.node.connect(sink);
    sink.connect(this.ctx.destination);
    this.node.port.onmessage = ({data}) => {
      if (data.type === 'pcm') this.chunks.push(new Int16Array(data.pcm));
      else if (data.type === 'level') {
        if (data.rms > SPEECH_RMS) this.speech += LEVEL_SECONDS;
        this.onLevel(data.rms);
      }
    };
  }

  async stop() {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    try {
      this.source?.disconnect();
      this.node?.disconnect();
    } catch {
      // already disconnected
    }
    await this.ctx.close().catch(() => undefined);
    const samples = new Int16Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of this.chunks) {
      samples.set(c, at);
      at += c.length;
    }
    return samples;
  }
}

export class VoiceprintView {
  /**
   * ui: {toast(text), confirm({title, body, action, danger}) -> Promise<bool>, selected() -> id | '',
   *      select(id | ''), changed()}   the choice lives with the device (app.js)
   */
  constructor(root, auth, ui) {
    this.root = root;
    this.auth = auth;
    this.ui = ui;
    this.voiceprints = [];
    this.max = 5;
    this.enrolling = undefined;
    this.recorder = undefined;
  }

  /** The entry shows when the gateway has the service and this credential is an account (not the legacy token). */
  async available() {
    if (this.auth.mode === 'none') return false;
    try {
      return (await this.load()).available === true;
    } catch {
      return false;
    }
  }

  async load() {
    const data = await this.auth.api('GET', '/auth/voiceprints');
    this.voiceprints = Array.isArray(data.voiceprints) ? data.voiceprints : [];
    if (Number.isFinite(data.max)) this.max = data.max;
    // a voiceprint deleted on another device is no longer selectable here
    if (this.ui.selected() && !this.voiceprints.some(v => v.id === this.ui.selected())) this.ui.select('');
    return data;
  }

  selectedName() {
    return this.voiceprints.find(v => v.id === this.ui.selected())?.name ?? '';
  }

  async open() {
    this.enrolling = undefined;
    this.render(true);
    try {
      await this.load();
      this.render();
    } catch (error) {
      this.root.replaceChildren(h('div.notice', {'data-level': 'error'}, error.message),
        h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.open()}, '重试'));
    }
  }

  close() {
    this.abortRecording();
    this.enrolling = undefined;
  }

  render(loading = false) {
    if (this.enrolling) return this.renderEnroll();
    const selected = this.ui.selected();
    const option = (id, title, sub, extra) => {
      const checked = id === selected;
      return h('div.item.voiceprint-item',
        h('button.item-button.voiceprint-pick', {type: 'button', role: 'radio', 'aria-checked': String(checked),
          onclick: () => {
            this.ui.select(id);
            this.ui.toast(id ? `已选择「${title}」：下次通话起，字幕只显示这个声音。` : '已关闭声纹：字幕显示所有人的话。');
            this.render();
          }},
        h('span.radio', {'aria-hidden': 'true'}),
        h('span.item-text', h('span.item-title', title), h('span.item-sub', sub))),
        extra);
    };
    const list = h('div.list', {role: 'radiogroup', 'aria-label': '通话时使用的声纹'});
    if (loading) list.append(h('div.item', h('div.item-sub', '加载中…')));
    else {
      list.append(option('', '不使用声纹', '字幕显示麦克风听到的所有人的话'));
      for (const v of this.voiceprints) {
        list.append(option(v.id, v.name, `注册于 ${date(v.created)} · 只在注册它的设备上能认出你`,
          h('button.pill-btn.danger-text', {type: 'button', 'aria-label': `删除声纹 ${v.name}`, onclick: async () => {
            if (!await this.ui.confirm({title: `删除声纹「${v.name}」？`,
              body: '删除后不能恢复；在这台设备上要用的话需要重新注册。', action: '删除', danger: true})) return;
            try {
              await this.auth.api('DELETE', `/auth/voiceprints/${encodeURIComponent(v.id)}`);
              this.ui.toast('已删除。');
            } catch (error) {
              this.ui.toast(error.status === 404 ? '这个声纹已经不存在了。' : message(error));
            }
            await this.load().catch(() => undefined);
            this.ui.changed();
            this.render();
          }}, '删除')));
      }
    }
    const full = this.voiceprints.length >= this.max;
    this.show(
      h('div.card.stack-8.memory-note',
        h('div.item-title', '只把你的话写成字幕'),
        h('p.body-14', '选中一个声纹后，通话字幕只显示这个声音说的话，旁边其他人说话不会出现在字幕里。' +
          '只影响字幕：模型仍然能听到所有声音。'),
        h('p.body-14', '声纹和设备绑定：手机上注册的只能在手机上认出你，电脑也一样。换一台设备，请在那台设备上另注册一个。')),
      h('div.label', '通话时使用'),
      list,
      loading ? null : h('button.btn.btn-quiet.btn-52', {type: 'button', disabled: full, onclick: () => {
        this.enrolling = {name: deviceName(), clips: [undefined, undefined, undefined], recording: -1, error: '',
          bad: -1, saving: false};
        this.render();
      }}, full ? `已有 ${this.max} 个声纹（上限），删除后才能再注册` : '在这台设备上注册新声纹'));
  }

  renderEnroll() {
    const e = this.enrolling;
    const name = h('input.input', {value: e.name, maxlength: 20, placeholder: '例如 我的手机',
      oninput: event => (e.name = event.target.value)});
    const steps = READING.map((text, i) => {
      const clip = e.clips[i];
      const recording = e.recording === i;
      const meter = h('div.level', h('div.level-bar'));
      const status = recording ? h('span.item-sub.mono.rec-status', `录音中… 还剩 ${CLIP_SECONDS} 秒`)
        : clip ? h('span.item-sub', `已录好 · 说话约 ${clip.speech.toFixed(1)} 秒`)
          : h('span.item-sub', `大声朗读下面这句，约 ${CLIP_SECONDS} 秒`);
      const button = h('button.pill-btn', {type: 'button', disabled: e.recording >= 0 || e.saving,
        onclick: () => this.record(i)}, clip ? '重录' : '录音');
      const card = h(`div.card.stack-8.enroll-step${e.bad === i ? '.bad' : ''}${clip ? '.done' : ''}`,
        h('div.row-10.space', h('div.item-text', h('span.item-title', `第 ${i + 1} 段`), status), button),
        h('p.reading', text),
        recording ? meter : null);
      if (recording) this.meter = {bar: meter.firstChild, status};
      return card;
    });
    const ready = e.clips.every(Boolean) && e.recording < 0 && !e.saving;
    this.show(
      h('div.card.stack-8.memory-note',
        h('div.item-title', '注册声纹'),
        h('p.body-14', '在安静的地方，用平时通话的方式（同一个麦克风、同样的距离）把三句话各读一遍。每段录 8 秒，读完前请不要停。')),
      h('label.stack-8', h('span.label', '名字'), name),
      ...steps,
      e.error ? h('div.notice', {'data-level': 'error', role: 'alert'}, e.error) : null,
      h('button.btn.btn-primary.btn-52', {type: 'button', disabled: !ready, onclick: () => this.save()},
        e.saving ? '正在保存…' : '保存声纹'),
      h('button.btn.btn-outline', {type: 'button', disabled: e.saving, onclick: () => {
        this.abortRecording();
        this.enrolling = undefined;
        this.render();
      }}, '取消'));
  }

  show(...parts) {
    this.root.replaceChildren(...parts.filter(Boolean)); // replaceChildren would print a null as "null"
  }

  async record(index) {
    const e = this.enrolling;
    let recorder;
    try {
      recorder = new ClipRecorder(); // inside the tap
    } catch {
      e.error = '无法启动录音，请刷新页面后重试。';
      return this.render();
    }
    this.recorder = recorder;
    e.recording = index;
    e.error = '';
    if (e.bad === index) e.bad = -1;
    this.render();
    try {
      await recorder.start();
    } catch (error) {
      await recorder.stop();
      this.recorder = undefined;
      e.recording = -1;
      e.error = error?.name === 'NotAllowedError' ? '没有麦克风权限：请在浏览器设置里允许本网站使用麦克风。'
        : '无法打开麦克风，请检查设备后重试。';
      return this.render();
    }
    recorder.onLevel = rms => {
      if (this.meter) this.meter.bar.style.width = `${Math.min(100, Math.round(rms * 600))}%`;
    };
    const started = Date.now();
    await new Promise(resolve => {
      const tick = () => {
        if (this.recorder !== recorder) return resolve();
        const left = CLIP_SECONDS - Math.floor((Date.now() - started) / 1000);
        if (left <= 0) return resolve();
        if (this.meter) this.meter.status.textContent = `录音中… 还剩 ${left} 秒`;
        setTimeout(tick, 200);
      };
      tick();
    });
    const aborted = this.recorder !== recorder;
    const samples = await recorder.stop();
    if (aborted || this.enrolling !== e) return;
    this.recorder = undefined;
    this.meter = undefined;
    e.recording = -1;
    if (recorder.speech < MIN_SPEECH_SECONDS) {
      e.clips[index] = undefined;
      e.bad = index;
      e.error = recorder.speech < 1 ? `第 ${index + 1} 段几乎没录到声音，请检查麦克风后重录。`
        : `第 ${index + 1} 段说话时间只有约 ${recorder.speech.toFixed(1)} 秒，需要 ${MIN_SPEECH_SECONDS} 秒以上，请把句子读完、中间少停顿。`;
    } else e.clips[index] = {samples, speech: recorder.speech};
    this.render();
  }

  abortRecording() {
    const recorder = this.recorder;
    this.recorder = undefined;
    this.meter = undefined;
    recorder?.stop();
  }

  async save() {
    const e = this.enrolling;
    const name = e.name.trim();
    if (!name) {
      e.error = ERRORS.name_required;
      return this.render();
    }
    e.saving = true;
    e.error = '';
    this.render();
    try {
      const data = await this.auth.api('POST', '/auth/voiceprints',
        {name, clips: e.clips.map(c => base64(wav(c.samples)))});
      this.enrolling = undefined;
      await this.load().catch(() => undefined);
      if (data.voiceprint?.id) this.ui.select(data.voiceprint.id);
      this.ui.changed();
      this.ui.toast(`已保存并选中「${name}」：下次通话起，字幕只显示你的话。`, 5000);
    } catch (error) {
      e.saving = false;
      const index = Number.isInteger(error.body?.audio_index) ? error.body.audio_index : -1;
      e.error = message(error) + (index >= 0 && error.code !== 'speaker_samples_inconsistent' ? `（第 ${index + 1} 段）` : '');
      if (index >= 0) {
        e.bad = index;
        e.clips[index] = undefined;
      }
    }
    this.render();
  }
}

function message(error) {
  return ERRORS[error?.code] ?? error?.message ?? '保存失败，请稍后再试。';
}

function date(seconds) {
  const d = new Date((Number(seconds) || 0) * 1000);
  if (!Number.isFinite(d.getTime()) || !seconds) return '';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
