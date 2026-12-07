/*
 * The orb: the conversation's one visual. It swells with the sound in the call (the microphone while the user talks,
 * the reply while the assistant speaks) and shows the call's state when nobody talks. Four looks (Settings › Audio
 * front end › Orb):
 *   - bars: a dark disc with four white bars that dance with speech and rest as dots;
 *   - disc (the default): a flat disc that breathes, blue for the user and violet for the assistant, with the four
 *     dots of the bars resting on it while no call is on;
 *   - sky, dusk: a sky in the circle with clouds drifting, faster and fuller with speech (WebGL; without it the
 *     stylesheet's gradient, .orb-fallback).
 *
 *   const orb = new Orb(canvas, look);
 *   orb.level(rms, 'user' | 'bot');   // 50 ms readings, any rate
 *   orb.state('ready' | 'idle' | 'connecting' | 'live' | 'muted' | 'off');
 *   orb.look('bars' | 'disc' | 'sky' | 'dusk');
 * The states read apart at a glance: ready (the start screen, a call can start) is in full colour and calm; idle (no
 * call) is grey; connecting moves without sound; live follows the voices; muted is grey and still. The host element
 * (the canvas's parent) carries data-mode and data-look, and --orb-level and --orb-warm for the stylesheet.
 */

export const ORB_LOOKS = ['disc', 'bars', 'sky', 'dusk'];

const USER = [47, 107, 234];
const BOT = [123, 97, 245];
const INK = [22, 26, 33];
const OFF = [190, 198, 209];
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgb = (c, alpha = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})`;

const VERTEX = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

// A sky lighter at the top with a few large, soft clouds drifting through it, as in ChatGPT's voice orb. `t` runs
// faster while someone talks, so the clouds stream; dusk swaps in an evening sky.
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 res;
uniform float t;
uniform float level;
uniform float warm;
uniform float dim;
uniform float dusk;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int k = 0; k < 5; k++) { v += a * noise(p); p = p * 2.0 + 7.3; a *= 0.5; }
  return v;
}
void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - res) / min(res.x, res.y);
  float r = length(uv);
  float mask = 1.0 - smoothstep(1.0 - 3.0 / min(res.x, res.y), 1.0, r);
  vec3 top = mix(vec3(0.55, 0.76, 1.0), vec3(0.17, 0.25, 0.56), dusk);
  vec3 low = mix(vec3(0.18, 0.47, 0.96), vec3(0.03, 0.06, 0.22), dusk);
  vec3 col = mix(low, top, smoothstep(-1.0, 1.0, uv.y));
  vec2 p = uv * 1.8 + vec2(t * 0.05, t * 0.012);
  // a few clouds at any moment (about a sixth of the sky, between a tenth and a third), a little more with speech
  float cloud = smoothstep(0.5 - 0.04 * level, 0.68, fbm(p + 0.6 * fbm(p * 0.7 - t * 0.02)));
  vec3 white = mix(vec3(1.0), vec3(0.85, 0.89, 1.0), dusk * 0.6);
  col = mix(col, mix(white, vec3(0.92, 0.88, 1.0), warm * 0.5), cloud * 0.95);
  col += vec3(0.08) * smoothstep(0.9, 0.0, length(uv - vec2(-0.35, 0.45)));
  col *= 0.88 + 0.12 * (1.0 - smoothstep(0.6, 1.0, r));
  col = mix(col, vec3(dot(col, vec3(0.3, 0.55, 0.15))), dim);
  gl_FragColor = vec4(col * mask, mask);
}`;

function shader(gl, type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
  return s;
}

export class Orb {
  constructor(canvas, look = 'disc') {
    this.canvas = canvas;
    this.host = canvas.parentElement;
    this.smoothed = 0;
    this.target = 0;
    this.warm = 0;
    this.warmTarget = 0;
    this.time = Math.random() * 100; // the clouds' drift: faster with speech
    this.clock = 0; // real seconds, for the flat looks
    this.mode = 'idle';
    this.last = 0;
    this.running = false;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // The flat looks are one element over the canvas: a disc, with four bars in it for "bars".
    this.face = document.createElement('span');
    this.face.className = 'orb-face';
    this.face.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 4; i++) this.face.append(document.createElement('span'));
    canvas.after(this.face);
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.look(look);
    this.start();
  }

  /** disc, bars, sky or dusk; the clouds' WebGL is set up the first time one is shown. */
  look(name) {
    this.name = ORB_LOOKS.includes(name) ? name : 'disc';
    this.host.dataset.look = this.name;
    const clouds = this.name === 'sky' || this.name === 'dusk';
    if (clouds && this.gl === undefined) {
      try {
        this.gl = this.canvas.getContext('webgl', {premultipliedAlpha: true, antialias: true, alpha: true});
        if (this.gl) this.setup();
      } catch {
        this.gl = null;
      }
    }
    this.host.classList.toggle('orb-fallback', clouds && !this.gl);
  }

  setup() {
    const gl = this.gl;
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link');
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    this.uniforms = Object.fromEntries(['res', 't', 'level', 'warm', 'dim', 'dusk'].map(name => [name, gl.getUniformLocation(program, name)]));
    gl.clearColor(0, 0, 0, 0);
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** One loudness reading (RMS, 0..~0.3) from the user's microphone or the assistant's playback. */
  level(rms, who) {
    const value = Math.min(1, Math.sqrt(Math.max(0, rms)) * 3.2);
    if (who === 'bot') {
      this.botLevel = value;
      if (value > 0.12) this.warmTarget = 1;
    } else {
      this.userLevel = value;
      if (value > 0.18 && !(this.botLevel > 0.12)) this.warmTarget = 0;
    }
    this.target = Math.max(this.userLevel ?? 0, this.botLevel ?? 0);
  }

  /** ready: the start screen; idle: no call; connecting: a call starting; live: a call; muted: the microphone off;
   * off: hidden (nothing drawn). */
  state(mode) {
    this.mode = mode;
    if (mode !== 'live') {
      this.userLevel = this.botLevel = this.target = 0;
      this.warmTarget = 0;
    }
    this.host.dataset.mode = mode;
    if (mode === 'off') this.stop();
    else this.start();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const frame = now => {
      if (!this.running) return;
      this.draw(now);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  stop() {
    this.running = false;
  }

  draw(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    // fast attack, slow release, so speech reads as a pulse and silence settles gently
    const k = this.target > this.smoothed ? 0.35 : 0.06;
    this.smoothed += (this.target - this.smoothed) * k;
    this.warm += (this.warmTarget - this.warm) * 0.04;
    // the clouds' clock: calm when nobody talks, streaming while either side does
    const base = {ready: 0.25, idle: 0.08, connecting: 1.4, muted: 0.04}[this.mode] ?? 0.4;
    this.time += dt * (this.reduced ? 0.15 : base + 7 * this.smoothed);
    this.clock += dt;
    this.host.style.setProperty('--orb-level', this.smoothed.toFixed(3));
    this.host.style.setProperty('--orb-warm', this.warm.toFixed(3));
    if (document.hidden) return;
    if (this.host.dataset.experience === 'voice') return this.drawVoice();
    if (this.name === 'bars' || this.name === 'disc') return this.drawFlat();
    if (!this.gl) return;
    const gl = this.gl;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.uniforms.res, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uniforms.t, this.time);
    gl.uniform1f(this.uniforms.level, this.reduced ? 0 : this.smoothed);
    gl.uniform1f(this.uniforms.warm, this.warm);
    gl.uniform1f(this.uniforms.dim, {idle: 0.85, muted: 0.7, connecting: 0.35}[this.mode] ?? 0);
    gl.uniform1f(this.uniforms.dusk, this.name === 'dusk' ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** The disc and the bars: a size and a colour each frame, and the four bars' heights. */
  drawVoice() {
    // React to actual speaker output with a fast attack and soft release.
    const target = this.botLevel || (this.userLevel || 0) * 0.3;
    this.voiceLevel = (this.voiceLevel || 0) + (target - (this.voiceLevel || 0)) * (target > (this.voiceLevel || 0) ? 0.22 : 0.045);
    const level = this.reduced ? 0 : this.voiceLevel;
    const scale = .85 + Math.min(1, level) * .21;
    const growth = scale - (this.voicePreviousScale ?? .85);
    this.voicePreviousScale = scale;
    this.face.style.transform = `scale(${scale})`;
    this.host.style.setProperty('--voice-energy', level.toFixed(3));
    this.face.style.backgroundPosition = `${50 + Math.sin(this.clock * .35) * 16}% ${50 + Math.cos(this.clock * .28) * 16}%`;
    if (!this.voiceField) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '-200 -200 400 400');
      svg.setAttribute('aria-hidden', 'true');
      svg.classList.add('voice-field');
      const defs = document.createElementNS(ns, 'defs');
      const gradient = document.createElementNS(ns, 'linearGradient');
      gradient.id = 'voice-contour-gradient';
      gradient.setAttribute('x1', '0%');
      gradient.setAttribute('y1', '15%');
      gradient.setAttribute('x2', '100%');
      gradient.setAttribute('y2', '85%');
      for (const [offset, color] of [['0%', '#54b9e9'], ['32%', '#5079ed'], ['68%', '#a18be8'], ['100%', '#82cce8']]) {
        const stop = document.createElementNS(ns, 'stop');
        stop.setAttribute('offset', offset);
        stop.setAttribute('stop-color', color);
        gradient.append(stop);
      }
      defs.append(gradient);
      svg.append(defs);
      this.voiceField = {svg, waves: []};
      this.host.prepend(svg);
    }
    const field = this.voiceField;
    const t = this.reduced ? 0 : this.clock;
    const contour = (radius, amplitude, phase) => {
      const points = [];
      for (let i = 0; i < 128; i++) {
        const angle = i / 128 * Math.PI * 2;
        const wobble = Math.sin(angle * 3 + t * .7 + phase) * .54
          + Math.sin(angle * 5 - t * .45 + phase * 1.3) * .3
          + Math.cos(angle * 2 + t * .4 - phase) * .16;
        const r = radius + amplitude * wobble;
        points.push(`${i ? 'L' : 'M'}${(Math.cos(angle) * r).toFixed(2)},${(Math.sin(angle) * r).toFixed(2)}`);
      }
      return points.join(' ') + ' Z';
    };
    // A wave is released only during visible outward motion of the core.
    // Track growth from the latest trough; a steady or shrinking core emits nothing.
    this.voiceGrowth = growth > .00005 ? (this.voiceGrowth || 0) + growth : 0;
    // Keep the wave field sparse; never cut off an existing wave.
    field.waves = field.waves.filter(wave => {
      if (t - wave.born < 3.8) return true;
      wave.path.remove();
      return false;
    });
    if (!this.reduced && growth > .00005 && this.voiceGrowth >= .018
      && field.waves.length < 3 && t - (this.lastVoiceRipple ?? -2) >= 1.3) {
      this.voiceGrowth = 0;
      this.lastVoiceRipple = t;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'voice-contour voice-contour-ripple');
      field.svg.append(path);
      const energy = Math.min(1, Math.max(0, level));
      // Sample once at birth so each wave has its own stable destination.
      const reach = (180 + energy * 160) * (.92 + Math.random() * .16);
      field.waves.push({path, born: t, energy, radius: scale * 100 + 4, reach});
    }
    field.waves = field.waves.filter(wave => {
      const progress = (t - wave.born) / 3.8;
      if (progress >= 1) {wave.path.remove(); return false;}
      const eased = 1 - (1 - progress) ** 2;
      const radius = wave.radius + eased * wave.reach;
      const distortion = radius * (.085 + wave.energy * .07);
      wave.path.setAttribute('d', contour(radius, distortion, wave.born));
      const fadeIn = Math.min(1, progress / .12);
      wave.path.style.opacity = (fadeIn * (1 - progress) ** 2 * (.22 + wave.energy * .088)).toFixed(3);
      return true;
    });
  }

  drawFlat() {
    const level = this.reduced ? 0 : this.smoothed;
    const on = this.mode === 'ready' || this.mode === 'connecting' || this.mode === 'live';
    const face = this.face;
    const t = this.clock;
    if (this.name === 'disc') {
      // blue for the user, violet for the assistant, grey when off; it swells with speech and breathes between words
      const color = on ? mix(USER, BOT, this.warm) : OFF;
      const breathe = this.reduced ? 0 : this.mode === 'live' ? 0.018 * Math.sin(t * 2.4) : this.mode === 'ready' ? 0.02 * Math.sin(t * 1.6) : 0;
      face.style.backgroundColor = rgb(color);
      face.style.transform = `scale(${0.86 + 0.14 * level + breathe})`;
      face.style.setProperty('--orb-face-glow', `0 0 ${(10 + 34 * level).toFixed(1)}px ${rgb(color, on ? 0.35 : 0)}`);
      // the four dots, while no call is on (the stylesheet shows them then): breathing gently on the start screen
      for (let i = 0; i < 4; i++) {
        const rest = this.mode === 'ready' && !this.reduced ? 3 * (1 + Math.sin(t * 1.6 + i * 0.8)) : 0;
        face.children[i].style.height = `${(10 + rest).toFixed(1)}%`;
      }
      return;
    }
    // a dark disc (leaning violet while the assistant speaks) with four bars: dots at rest, dancing with speech, a
    // wave running through them while connecting
    face.style.backgroundColor = rgb(on ? mix(INK, BOT, this.warm * 0.7) : OFF);
    face.style.transform = `scale(${0.88 + 0.12 * level})`;
    face.style.setProperty('--orb-face-glow', '0 0 0 transparent');
    for (let i = 0; i < 4; i++) {
      let height = 10;
      if (this.reduced) height = 10 + 30 * level;
      else if (this.mode === 'live') height = 10 + 46 * level * (0.55 + 0.45 * Math.sin(t * 9 + i * 1.7)) + 3 * (1 + Math.sin(t * 3 + i));
      else if (this.mode === 'connecting') height = 10 + 16 * Math.max(0, Math.sin(t * 5 - i * 0.9));
      else if (this.mode === 'ready') height = 10 + 3 * (1 + Math.sin(t * 1.6 + i * 0.8));
      face.children[i].style.height = `${height.toFixed(1)}%`;
    }
  }
}
