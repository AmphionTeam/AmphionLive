/*
 * The crystal orb: the conversation's one visual. A glass sphere with slow clouds inside, drawn in WebGL; its clouds
 * move faster and it swells a little with the sound in the call (the microphone while the user talks, the reply while
 * the assistant speaks), and its colour is sky blue for the user and violet for the assistant. Without WebGL the element
 * falls back to the stylesheet's gradient orb (.orb-fallback), which follows the same level through --orb-level.
 *
 *   const orb = new Orb(canvas);
 *   orb.level(rms, 'user' | 'bot');   // 50 ms readings, any rate
 *   orb.state('idle' | 'connecting' | 'live' | 'muted' | 'off');
 * The states read apart at a glance: idle (no call) is frosted grey glass turning slowly; connecting shimmers; live is
 * full colour; muted keeps the glass grey and still.
 */

const VERTEX = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

// Value noise and fbm for the clouds; the sphere is shaded as glass: refraction-bent clouds, a rim, a highlight.
const FRAGMENT = `
precision highp float;
uniform vec2 res;
uniform float t;
uniform float level;
uniform float warm;
uniform float dim;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 11.7; a *= 0.5; } return v; }
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * res) / (0.5 * min(res.x, res.y));
  float swell = 0.9 + 0.06 * level;
  vec2 p = uv / swell;
  float r = length(p);
  float edge = fwidth(r) * 1.5 + 0.004;
  float inside = 1.0 - smoothstep(1.0 - edge, 1.0, r);
  if (inside <= 0.0) { gl_FragColor = vec4(0.0); return; }
  float z = sqrt(max(0.0, 1.0 - r * r));
  vec3 n = vec3(p, z);
  // clouds seen through the glass: sample a volume along the bent ray, drifting with time
  vec3 q = vec3(p * (1.15 - 0.35 * z), z * 0.6);
  vec3 flow = vec3(t * 0.07, -t * 0.05, t * 0.09);
  float c1 = fbm(q * 2.1 + flow + fbm(q * 1.3 - flow.zxy) * 1.4);
  float c2 = fbm(q * 3.4 - flow * 1.6 + 4.0);
  // Two clean palettes (no muddy middle): sky glass for listening, violet glass while the assistant speaks.
  float w = smoothstep(0.15, 0.85, warm);
  vec3 deep = mix(vec3(0.13, 0.38, 0.93), vec3(0.33, 0.20, 0.82), w);
  vec3 a = mix(vec3(0.36, 0.66, 1.0), vec3(0.60, 0.50, 1.0), w);
  vec3 b = mix(vec3(0.82, 0.93, 1.0), vec3(0.90, 0.86, 1.0), w);
  vec3 col = mix(deep, a, smoothstep(0.2, 0.7, c1));
  col = mix(col, b, smoothstep(0.42, 0.85, c2) * (0.6 + 0.4 * level));
  col = mix(col, vec3(1.0), smoothstep(0.58, 0.92, c1 * c2 * 1.8) * 0.7);
  col = col * 1.04 + 0.03;
  // glass: a thin bright rim (fresnel), a soft top-left highlight and a faint lower caustic
  float fres = pow(1.0 - z, 3.0);
  col = mix(col, vec3(0.97, 0.99, 1.0), fres * 0.65);
  vec2 hl = p - vec2(-0.34, 0.44);
  col += vec3(1.0) * exp(-dot(hl, hl) * 10.0) * 0.5;
  vec2 cs = p - vec2(0.22, -0.58);
  col += mix(vec3(0.6, 0.85, 1.0), vec3(0.85, 0.75, 1.0), w) * exp(-dot(cs, cs) * 16.0) * 0.3;
  col = mix(col, vec3(dot(col, vec3(0.3, 0.55, 0.15))), dim);
  gl_FragColor = vec4(col * inside, inside);
}`;

function shader(gl, type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
  return s;
}

export class Orb {
  constructor(canvas) {
    this.canvas = canvas;
    this.host = canvas.parentElement;
    this.smoothed = 0;
    this.target = 0;
    this.warm = 0;
    this.warmTarget = 0;
    this.time = Math.random() * 100;
    this.mode = 'idle';
    this.last = 0;
    this.running = false;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      this.gl = canvas.getContext('webgl', {premultipliedAlpha: true, antialias: true, alpha: true});
      if (this.gl) this.setup();
    } catch {
      this.gl = undefined;
    }
    this.host.classList.toggle('orb-fallback', !this.gl);
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.start();
  }

  setup() {
    const gl = this.gl;
    gl.getExtension('OES_standard_derivatives');
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl, gl.FRAGMENT_SHADER, `#extension GL_OES_standard_derivatives : enable\n${FRAGMENT}`));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link');
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    this.uniforms = Object.fromEntries(['res', 't', 'level', 'warm', 'dim'].map(name => [name, gl.getUniformLocation(program, name)]));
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

  /** idle: no call; connecting: a call starting; live: a call; muted: a call with the microphone off; off: hidden. */
  state(mode) {
    this.mode = mode;
    if (mode !== 'live') {
      this.userLevel = this.botLevel = this.target = 0;
      this.warmTarget = 0;
    }
    this.host.dataset.state = mode;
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
    const base = {idle: 0.12, connecting: 1.1, muted: 0.06}[this.mode] ?? 0.45;
    const speed = this.reduced ? 0.15 : base + 3.2 * this.smoothed;
    this.time += dt * speed;
    this.host.style.setProperty('--orb-level', this.smoothed.toFixed(3));
    this.host.style.setProperty('--orb-warm', this.warm.toFixed(3));
    if (!this.gl || document.hidden) return;
    const gl = this.gl;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.uniforms.res, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uniforms.t, this.time);
    gl.uniform1f(this.uniforms.level, this.reduced ? 0 : this.smoothed);
    gl.uniform1f(this.uniforms.warm, this.warm);
    gl.uniform1f(this.uniforms.dim, {idle: 0.85, muted: 0.7, connecting: 0.35}[this.mode] ?? 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
