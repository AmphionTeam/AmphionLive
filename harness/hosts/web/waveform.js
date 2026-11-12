/*
 * Live level bars on a <canvas>: the newest reading on the right, older ones scrolling left
 * (the mockup's 4 px round-capped strokes every 9 px). Levels arrive ~20 times a second from the worklets.
 */
export class Waveform {
  constructor(canvas, {color, loudColor = color, gain = 2.6, spacing = 9, stroke = 4} = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.color = color;
    this.loudColor = loudColor;
    this.gain = gain;
    this.spacing = spacing;
    this.stroke = stroke;
    this.levels = [];
    this.dirty = true;
    this.resize();
  }

  resize() {
    const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
    const {width, height} = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.bars = Math.max(8, Math.floor((width - this.stroke) / this.spacing) + 1);
    this.dirty = true;
  }

  /** RMS 0..1; perceptual-ish scaling so speech fills the bar without clipping on every syllable. */
  push(rms) {
    const v = Math.min(1, Math.sqrt(Math.max(0, rms)) * this.gain);
    this.levels.push(v);
    if (this.levels.length > 256) this.levels.splice(0, this.levels.length - 256);
    this.dirty = true;
  }

  clear() {
    this.levels = [];
    this.dirty = true;
  }

  draw() {
    if (!this.dirty || !this.width) return;
    this.dirty = false;
    const {ctx, width, height, stroke, spacing} = this;
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineWidth = stroke;
    const mid = height / 2;
    const room = height - stroke;
    const shown = this.levels.slice(-this.bars);
    const offset = this.bars - shown.length;
    for (let i = 0; i < this.bars; i += 1) {
      const level = i >= offset ? shown[i - offset] : 0;
      const half = (level * room) / 2;
      const x = stroke / 2 + i * spacing;
      ctx.strokeStyle = level > 0.35 ? this.loudColor : this.color;
      ctx.beginPath();
      ctx.moveTo(x, mid - half);
      ctx.lineTo(x, mid + half + 0.01); // a zero-length round-capped line still draws as a dot
      ctx.stroke();
    }
  }
}
