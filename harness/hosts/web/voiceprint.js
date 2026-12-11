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
import {language, messages} from './i18n.js';
import TEXT from './locales/voiceprint.js';

const t = messages(TEXT);

export const CLIP_SECONDS = 8;
/** The service builds no identity from a clip with under ~5 s of speech; ask for a little more. */
export const MIN_SPEECH_SECONDS = 5.5;
const SPEECH_RMS = 0.02;
const LEVEL_SECONDS = 0.05; // the capture worklet reports a level every 50 ms

export const READING = [t('reading.0'), t('reading.1'), t('reading.2')];

const errorText = code => (code && Object.hasOwn(TEXT.en, `error.${code}`) ? t(`error.${code}`) : undefined);

/** The browser's guess at the device, for the default name: voiceprints are per device. */
export function deviceName(ua = globalThis.navigator?.userAgent ?? '') {
  if (/iPad|Tablet/i.test(ua)) return t('device.tablet');
  if (/iPhone|Android.*Mobile|Mobile/i.test(ua)) return t('device.phone');
  return t('device.computer');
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
    this.node = new AudioWorkletNode(this.ctx, 'amphionlive-capture', {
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
        h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.open()}, t('retry')));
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
            this.ui.toast(id ? t('selected', {title}) : t('off'));
            this.render();
          }},
        h('span.radio', {'aria-hidden': 'true'}),
        h('span.item-text', h('span.item-title', title), h('span.item-sub', sub))),
        extra);
    };
    const list = h('div.list', {role: 'radiogroup', 'aria-label': t('listLabel')});
    if (loading) list.append(h('div.item', h('div.item-sub', t('loading'))));
    else {
      list.append(option('', t('none'), t('noneSub')));
      for (const v of this.voiceprints) {
        list.append(option(v.id, v.name, t('enrolledSub', {date: date(v.created)}),
          h('button.pill-btn.danger-text', {type: 'button', 'aria-label': t('deleteLabel', {name: v.name}), onclick: async () => {
            if (!await this.ui.confirm({title: t('deleteTitle', {name: v.name}),
              body: t('deleteBody'), action: t('delete'), danger: true})) return;
            try {
              await this.auth.api('DELETE', `/auth/voiceprints/${encodeURIComponent(v.id)}`);
              this.ui.toast(t('deleted'));
            } catch (error) {
              this.ui.toast(error.status === 404 ? t('gone') : message(error));
            }
            await this.load().catch(() => undefined);
            this.ui.changed();
            this.render();
          }}, t('delete'))));
      }
    }
    const full = this.voiceprints.length >= this.max;
    this.show(
      h('div.card.stack-8.memory-note',
        h('div.item-title', t('introTitle')),
        h('p.body-14', t('introBody')),
        h('p.body-14', t('introDevice'))),
      h('div.label', t('useInCalls')),
      list,
      loading ? null : h('button.btn.btn-quiet.btn-52', {type: 'button', disabled: full, onclick: () => {
        this.enrolling = {name: deviceName(), clips: [undefined, undefined, undefined], recording: -1, error: '',
          bad: -1, saving: false};
        this.render();
      }}, full ? t('full', {max: this.max}) : t('enrollNew')));
  }

  renderEnroll() {
    const e = this.enrolling;
    const name = h('input.input', {value: e.name, maxlength: 20, placeholder: t('namePlaceholder'),
      oninput: event => (e.name = event.target.value)});
    const steps = READING.map((text, i) => {
      const clip = e.clips[i];
      const recording = e.recording === i;
      const meter = h('div.level', h('div.level-bar'));
      const status = recording ? h('span.item-sub.mono.rec-status', t('recording', {seconds: CLIP_SECONDS}))
        : clip ? h('span.item-sub', t('recorded', {seconds: clip.speech.toFixed(1)}))
          : h('span.item-sub', t('readAloud', {seconds: CLIP_SECONDS}));
      const button = h('button.pill-btn', {type: 'button', disabled: e.recording >= 0 || e.saving,
        onclick: () => this.record(i)}, clip ? t('rerecord') : t('record'));
      const card = h(`div.card.stack-8.enroll-step${e.bad === i ? '.bad' : ''}${clip ? '.done' : ''}`,
        h('div.row-10.space', h('div.item-text', h('span.item-title', t('clip', {n: i + 1})), status), button),
        h('p.reading', text),
        recording ? meter : null);
      if (recording) this.meter = {bar: meter.firstChild, status};
      return card;
    });
    const ready = e.clips.every(Boolean) && e.recording < 0 && !e.saving;
    this.show(
      h('div.card.stack-8.memory-note',
        h('div.item-title', t('enrollTitle')),
        h('p.body-14', t('enrollBody'))),
      h('label.stack-8', h('span.label', t('name')), name),
      ...steps,
      e.error ? h('div.notice', {'data-level': 'error', role: 'alert'}, e.error) : null,
      h('button.btn.btn-primary.btn-52', {type: 'button', disabled: !ready, onclick: () => this.save()},
        e.saving ? t('saving') : t('save')),
      h('button.btn.btn-outline', {type: 'button', disabled: e.saving, onclick: () => {
        this.abortRecording();
        this.enrolling = undefined;
        this.render();
      }}, t('cancel')));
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
      e.error = t('cannotStart');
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
      e.error = error?.name === 'NotAllowedError' ? t('noPermission')
        : t('cannotOpen');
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
        if (this.meter) this.meter.status.textContent = t('recording', {seconds: left});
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
      e.error = recorder.speech < 1 ? t('clipSilent', {n: index + 1})
        : t('clipShort', {n: index + 1, seconds: recorder.speech.toFixed(1), min: MIN_SPEECH_SECONDS});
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
      e.error = t('error.name_required');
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
      this.ui.toast(t('savedSelected', {name}), 5000);
    } catch (error) {
      e.saving = false;
      const index = Number.isInteger(error.body?.audio_index) ? error.body.audio_index : -1;
      e.error = message(error) + (index >= 0 && error.code !== 'speaker_samples_inconsistent' ? t('clipSuffix', {n: index + 1}) : '');
      if (index >= 0) {
        e.bad = index;
        e.clips[index] = undefined;
      }
    }
    this.render();
  }
}

function message(error) {
  return errorText(error?.code) ?? error?.message ?? t('error.saveFailed');
}

function date(seconds) {
  const d = new Date((Number(seconds) || 0) * 1000);
  if (!Number.isFinite(d.getTime()) || !seconds) return '';
  return d.toLocaleDateString(language, {month: 'short', day: 'numeric'});
}
