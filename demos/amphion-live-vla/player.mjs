// Pure playback state. Historical frames can never become live observations.
export class Playback {
  constructor() { this.mode = 'replay'; this.frame = 0; this.count = 0; this.playing = false; this.comparing = false; }
  load(count) {
    if (!Number.isInteger(count) || count < 1) throw new Error('Invalid frame count');
    this.count = count; this.frame = 0; this.playing = false; this.comparing = false;
  }
  setMode(mode) {
    if (!['replay', 'live'].includes(mode)) throw new Error('Invalid mode');
    this.mode = mode; this.playing = false; this.comparing = false;
  }
  seek(value) {
    if (!Number.isFinite(value)) return;
    this.frame = Math.max(0, Math.min(this.count - 1, Math.round(value)));
    this.playing = false; this.comparing = false;
  }
  play() {
    if (this.mode !== 'replay' || !this.count) return;
    if (this.frame === this.count - 1) this.frame = 0;
    this.comparing = false; this.playing = true;
  }
  pause() { this.playing = false; }
  advance() {
    if (!this.playing || this.mode !== 'replay') return;
    this.frame = Math.min(this.frame + 1, this.count - 1);
    if (this.frame === this.count - 1) this.playing = false;
  }
  compare() { if (this.mode === 'replay') { this.playing = false; this.comparing = !this.comparing; } }
}

export function validateManifest(data) {
  if (data.kind !== 'historical_sparse_keyframes') throw new Error('不支持的回放来源');
  for (const name of ['bowl', 'drawer']) {
    const item = data.cases?.[name];
    if (!item || !Array.isArray(item.frames) || !item.frames.length || item.report?.policy !== 'joint') throw new Error('操作记录不完整');
    const audio = item.instruction_audio;
    if (!audio || audio.src !== `assets/audio/${name}-instruction.wav` || !(audio.duration_seconds > 0) || audio.reference_text !== item.report.task) throw new Error('任务录音与操作任务不匹配');
    for (const frame of item.frames) {
      if (!new RegExp(`^assets/frames/${name}/[0-9]{3}\\.png$`).test(frame.src) || !Number.isFinite(frame.display_duration_ms) || frame.display_duration_ms < 10) throw new Error('回放帧格式错误');
    }
  }
  return data;
}
