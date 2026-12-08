/*
 * Call sounds: a short chime when a call connects and another when it ends, made with Web Audio (no audio files) and
 * played on the call's own output, so they need no extra unlock on iOS. Each set is a pair in one voice: struck notes
 * (sine partials under a soft attack and a long fade), rounded off by a low-pass filter, in a small generated room.
 * CALL_SOUND is the set the app plays.
 */

const NOTE = {G3: 196, A3: 220, C4: 261.63, D4: 293.66, E4: 329.63, G4: 392, C5: 523.25};

// Partials as [ratio, level, decay]: decay scales how long that partial rings against the note's length. Kept low and
// few, so nothing rings sharp.
const SINE = [[1, 1, 1], [2, 0.08, 0.5]];
const MALLET = [[1, 1, 1], [3.93, 0.06, 0.2]];

/**
 * The sets: a timbre for every note, the start and end notes ({freq, at: seconds after the first, glide: the pitch it
 * bends to}), how much room they ring in (wet) and where a low-pass filter rounds them off (tone, Hz).
 */
export const CALL_SOUNDS = {
  soft: {wet: 0.25, tone: 2200, timbre: {partials: SINE, length: 0.8, level: 0.13, attack: 0.018},
    start: [{freq: NOTE.G4}, {freq: NOTE.C5, at: 0.13}],
    end: [{freq: NOTE.C5}, {freq: NOTE.G4, at: 0.15, length: 1}]},
  warm: {wet: 0.15, tone: 2600, timbre: {partials: MALLET, length: 0.6, level: 0.15, attack: 0.006},
    start: [{freq: NOTE.C4}, {freq: NOTE.E4, at: 0.09}, {freq: NOTE.G4, at: 0.18}],
    end: [{freq: NOTE.G4}, {freq: NOTE.C4, at: 0.12}]},
  felt: {wet: 0.18, tone: 1400, timbre: {type: 'triangle', length: 0.55, level: 0.16, attack: 0.01},
    start: [{freq: NOTE.A3, length: 0.3}, {freq: NOTE.E4, at: 0.12}],
    end: [{freq: NOTE.E4, length: 0.3}, {freq: NOTE.A3, at: 0.12}]},
  pad: {wet: 0.3, tone: 1800, timbre: {partials: SINE, length: 0.9, level: 0.09, attack: 0.09},
    start: [{freq: NOTE.C4}, {freq: NOTE.G4, at: 0.02}],
    end: [{freq: NOTE.D4}, {freq: NOTE.G3, at: 0.02}]},
  drop: {wet: 0.2, tone: 2000, timbre: {partials: SINE, length: 0.35, level: 0.15, attack: 0.012, bend: 0.09},
    start: [{freq: 280, glide: 420}],
    end: [{freq: 420, glide: 260}]},
  bubble: {wet: 0.12, tone: 1800, timbre: {partials: SINE, length: 0.22, level: 0.14, attack: 0.008, bend: 0.08},
    start: [{freq: 300, glide: 450}, {freq: 400, glide: 600, at: 0.11}],
    end: [{freq: 450, glide: 300}, {freq: 360, glide: 240, at: 0.12}]},
};

export const CALL_SOUND = 'pad';

const ROOMS = new WeakMap();

/** A small room the notes ring in: a generated impulse response (decaying noise), mixed in at `wet`. */
function room(ctx, out, wet) {
  let impulse = ROOMS.get(ctx);
  if (!impulse) {
    const length = Math.round(ctx.sampleRate * 1.2);
    impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3.2;
    }
    ROOMS.set(ctx, impulse);
  }
  const input = ctx.createGain();
  const reverb = ctx.createConvolver();
  reverb.buffer = impulse;
  const send = ctx.createGain();
  send.gain.value = wet;
  input.connect(out);
  input.connect(send).connect(reverb).connect(out);
  return input;
}

/** One struck note into `out`; returns when it has died away (context time). */
function strike(ctx, out, {at, freq, glide, bend = 0.06, partials = [[1, 1, 1]], type = 'sine', length = 0.6, level = 0.2,
  attack = 0.005, cutoff}) {
  let into = out;
  if (cutoff) {
    // A plucked string: bright at first, duller as it fades.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff[0], at);
    filter.frequency.exponentialRampToValueAtTime(cutoff[1], at + length * 0.6);
    filter.connect(out);
    into = filter;
  }
  let ends = at;
  for (const [ratio, amount, decay] of partials) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq * ratio, at);
    if (glide) osc.frequency.exponentialRampToValueAtTime(glide * ratio, at + bend);
    const gain = ctx.createGain();
    const end = at + length * decay;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level * amount, at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain).connect(into);
    osc.start(at);
    osc.stop(end + 0.05);
    ends = Math.max(ends, end);
  }
  return ends;
}

/**
 * Plays a set's start or end sound on `ctx` (into `out`, its speakers unless given). Returns how long it rings, room
 * included, in seconds: 0 when there is no such set or the context is closed.
 */
export function playCallSound(ctx, kind, set = CALL_SOUND, {out = ctx?.destination, volume = 1} = {}) {
  const sound = CALL_SOUNDS[set];
  if (!sound?.[kind] || !ctx || ctx.state === 'closed') return 0;
  const master = ctx.createGain();
  master.gain.value = volume;
  master.connect(out);
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = sound.tone ?? 3000;
  tone.Q.value = 0.5;
  tone.connect(master);
  const input = room(ctx, tone, sound.wet);
  const t0 = ctx.currentTime + 0.02;
  let ends = t0;
  for (const note of sound[kind]) ends = Math.max(ends, strike(ctx, input, {...sound.timbre, ...note, at: t0 + (note.at ?? 0)}));
  return ends - ctx.currentTime + 0.6;
}
