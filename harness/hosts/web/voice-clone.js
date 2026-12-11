/**
 * 声音克隆: a voice sample, uploaded or recorded here, that the model server's Talker speaks the replies in
 * (session.start ``voice_sample``, see model_serving/amphionlive1/voice_clone.py).
 *
 * The sample is sent as base64 16 kHz mono PCM16 of at most MAX_SECONDS: the account gateway drops client messages
 * over 256 KB, and 6 s of 16 kHz PCM16 is 256,000 characters of base64. Leading and trailing silence is trimmed first,
 * so those seconds are speech. It is kept in this browser (localStorage) until removed.
 */

import {messages} from './i18n.js';
import TEXT from './locales/voice-clone.js';

const t = messages(TEXT);

export const MAX_SECONDS = 6;
export const MIN_SECONDS = 2;
const SR = 16000;
const KEY = 'amphionlive.app.voiceClone';
const LEGACY_KEY = 'livecode.app.voiceClone';
const QUIET = 0.01;     // trim level (RMS of 20 ms windows)
const LOW_LEVEL = 0.02; // a sample quieter than this overall is hard to clone from

export function loadClone() {
  try {
    const saved = JSON.parse((localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY)) || 'null');
    return saved && typeof saved.pcm === 'string' ? saved : null;
  } catch {
    return null;
  }
}

export function saveClone(clone) {
  try {
    localStorage.setItem(KEY, JSON.stringify(clone));
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    // private mode or full storage: the sample still works for this page
  }
}

export function forgetClone() {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    // nothing stored
  }
}

function toBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromBase64(text) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** A playable WAV (for the preview) of a saved sample. */
export function cloneWavUrl(clone) {
  const pcm = fromBase64(clone.pcm);
  const header = new DataView(new ArrayBuffer(44));
  const text = (offset, s) => [...s].forEach((c, i) => header.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF'); header.setUint32(4, 36 + pcm.length, true); text(8, 'WAVE'); text(12, 'fmt ');
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, SR, true); header.setUint32(28, SR * 2, true); header.setUint16(32, 2, true);
  header.setUint16(34, 16, true); text(36, 'data'); header.setUint32(40, pcm.length, true);
  return URL.createObjectURL(new Blob([header.buffer, pcm], {type: 'audio/wav'}));
}

/** Any audio the browser can decode -> {pcm (base64 PCM16 16 kHz), seconds, level, trimmed, warning}. */
export async function prepareSample(blob, source) {
  const ctx = new AudioContext();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error(t('error.unreadable'));
  } finally {
    ctx.close();
  }
  const frames = Math.ceil(decoded.duration * SR);
  if (!frames) throw new Error(t('error.empty'));
  const offline = new OfflineAudioContext(1, frames, SR);
  const node = offline.createBufferSource();
  node.buffer = decoded;          // a mono destination mixes the channels down
  node.connect(offline.destination);
  node.start();
  const mono = (await offline.startRendering()).getChannelData(0);
  // Trim silence at both ends (20 ms windows), then keep at most MAX_SECONDS.
  const win = SR / 50;
  const loud = i => {
    let sum = 0;
    for (let j = i; j < Math.min(i + win, mono.length); j++) sum += mono[j] * mono[j];
    return Math.sqrt(sum / win) >= QUIET;
  };
  let start = 0;
  while (start < mono.length && !loud(start)) start += win;
  let end = mono.length;
  while (end > start && !loud(Math.max(start, end - win))) end -= win;
  const kept = mono.subarray(start, Math.min(end, start + MAX_SECONDS * SR));
  const seconds = kept.length / SR;
  if (seconds < MIN_SECONDS) throw new Error(t('error.short', {seconds: seconds.toFixed(1), min: MIN_SECONDS}));
  const pcm = new Int16Array(kept.length);
  let sum = 0;
  for (let i = 0; i < kept.length; i++) {
    const v = Math.max(-1, Math.min(1, kept[i]));
    pcm[i] = v < 0 ? v * 32768 : v * 32767;
    sum += v * v;
  }
  const level = Math.sqrt(sum / kept.length);
  return {
    pcm: toBase64(new Uint8Array(pcm.buffer)), seconds: Math.round(seconds * 10) / 10, source,
    trimmed: end - start > MAX_SECONDS * SR, at: Date.now(),
    warning: level < LOW_LEVEL ? t('warning.quiet') : '',
  };
}

/**
 * Record from the microphone for up to MAX_SECONDS (``onTick(seconds)`` while it runs). Returns
 * {stop, done}: ``stop()`` ends early; ``done`` resolves to the recorded Blob.
 */
export async function recordSample(onTick) {
  const stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}});
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = event => event.data.size && chunks.push(event.data);
  const began = performance.now();
  const timer = setInterval(() => {
    const s = (performance.now() - began) / 1000;
    onTick?.(s);
    if (s >= MAX_SECONDS + 0.3 && recorder.state === 'recording') recorder.stop();   // a little extra for the trim
  }, 100);
  const done = new Promise((resolve, reject) => {
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      resolve(new Blob(chunks, {type: recorder.mimeType || 'audio/webm'}));
    };
    recorder.onerror = event => {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      reject(event.error || new Error(t('error.record')));
    };
  });
  recorder.start(250);
  return {stop: () => recorder.state === 'recording' && recorder.stop(), done};
}
