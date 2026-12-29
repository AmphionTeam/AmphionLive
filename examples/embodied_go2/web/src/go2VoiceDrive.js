import {resolveVoice} from './go2VoiceContext.js';
// A previous tool result can be spoken after a new job starts. Only
// suppress status claims, never commands or the controller's own reports.
export function staleMotionReply(text, drive) {
  if (!drive.job) return false;
  const words = text.replace(/[\s，,。！!]/g, '');
  return /^(?:好的?|收到)?(?:已(?:经)?停(?:下|止)|已(?:经)?到位|到位了)/.test(words);
}

// One simulation-side voice controller. Stale or superseded commands never refresh.
const names = {
  forward: '前进',
  back: '后退',
  left: '左转',
  right: '右转',
  strafe_left: '左移',
  strafe_right: '右移',
};
const axisVector = (a, x) => [0, 1, 2].map(i => (i === a.axis ? a.sign * x : 0));
const speeds = [
  [0.12, 0.22, 0.34],
  [0.08, 0.14, 0.22],
  [0.23, 0.42, 0.58],
];

// The worklet can deliver 20 ms locally. Keep exactly 80 ms per WebSocket
// message. A new session always starts with an empty buffer.
export class VoicePackets {
  constructor() {
    this.buffer = new Int16Array(1280);
    this.n = 0;
  }
  push(block) {
    if (block.length === 1280 && this.n === 0) return block;
    if (block.length !== 320) throw Error('语音分包长度错误');
    this.buffer.set(block, this.n);
    this.n += block.length;
    if (this.n < 1280) return null;
    const full = this.buffer;
    this.buffer = new Int16Array(1280);
    this.n = 0;
    return full;
  }
}

// Optional, level-only pre-brake. PCM16 mono 16 kHz in 20 or 80 ms blocks.
// A fresh onset needs 240 ms of quiet followed by 100 ms above threshold.
// It can only hold an existing voice job. Never consume a server sequence.
export class SoundPause {
  constructor() {
    this.reset();
  }
  reset() {
    this.quiet = 0;
    this.loud = 0;
    this.armed = false;
    this.background = [];
    this.threshold = 600;
    this.job = null;
  }
  observeBackground(level) {
    // Learn only while stationary. Require a steady 480 ms span, so the
    // command itself and isolated peaks don't raise the brake threshold.
    const b = this.background;
    b.push(level);
    if (b.length > 24) b.shift();
    if (b.length < 24) return;
    const low = Math.min(...b),
      high = Math.max(...b);
    if (high <= 300) this.threshold = 600;
    else if (low <= 1000 && high <= 1.4 * low) this.threshold = Math.max(600, Math.min(1200, low * 2));
  }
  feed(samples, drive) {
    // Carry quiet across the motion boundary, never carry a loud onset.
    if (this.job !== drive.job) {
      this.loud = 0;
      this.armed = this.quiet >= 12;
      this.background.length = 0;
      this.job = drive.job;
    }
    for (let i = 0; i + 320 <= samples.length; i += 320) {
      let sum = 0,
        power = 0;
      for (let j = i; j < i + 320; j++) {
        const x = samples[j];
        sum += x;
        power += x * x;
      }
      const level = Math.sqrt(Math.max(0, power / 320 - (sum / 320) ** 2));
      if (!drive.job) this.observeBackground(level);
      if (level < this.threshold) {
        this.loud = 0;
        if (++this.quiet >= 12) this.armed = true;
      } else {
        this.quiet = 0;
        if (!drive.job) this.armed = false;
        else if (this.armed && ++this.loud >= 5) {
          this.reset();
          return drive.pauseOnSound();
        }
      }
    }
    return false;
  }
}
export class VoiceDrive {
  constructor(api, motion, clock, report) {
    this.api = api;
    this.motion = motion;
    this.clock = clock;
    this.report = report;
    this.seq = 0;
    this.clearContext();
    this.job = this.held = null;
    this.version = motion.version;
  }
  clearContext() {
    this.last = this.confirm = this.pending = null;
  }
  forget() {
    this.last = this.confirm = null;
    if (!this.job) this.held = this.pending = null;
  }
  send(phase, label) {
    this.report({type: 'ack', phase, seq: this.seq, pose: this.api.state().pose, label}, label);
  }
  halt() {
    this.job = null;
    this.api.StopMove();
    this.api.avoid.SwitchSet(false);
    this.version = this.motion.version;
  }
  stop(phase = 'stopped', label = '停止指令已下发') {
    const completed = phase === 'reached' && this.job;
    this.clearContext();
    if (completed) this.last = {...completed, completed: true};
    this.held = null;
    this.halt();
    this.send(phase, label);
  }
  close() {
    if (this.job && this.motion.version === this.version) this.halt();
    this.held = this.job = null;
    this.clearContext();
  }
  pauseOnSound() {
    if (!this.job || this.version !== this.motion.version || !this.api.state().clock.valid) return false;
    const status = this.api.state().motion.status;
    if (!['moving', 'position'].includes(status) || this.clock() >= this.job.until) return false;
    this.held = {...this.job, remaining: this.job.until - this.clock()};
    this.halt();
    this.send('holding', '听到声音，已先暂停 · 等待口令');
    return true;
  }
  apply({seq, action: a}) {
    if (!Number.isSafeInteger(seq) || seq <= this.seq) return;
    this.seq = seq;
    const now = this.clock();
    this.pending = null;
    if (a.op === 'stop') return this.stop();
    if (a.op === 'reject') return this.stop('failed', a.reason);
    if (a.op === 'hold') {
      if (this.job) this.held = {...this.job, remaining: this.job.until - now};
      this.halt();
      return this.send('holding', '已暂停，等待改口');
    }
    if (a.op === 'confirm') {
      if (!this.confirm || now > this.confirm.until) return this.stop('failed', '没有待确认的回转');
      a = this.confirm.cmd;
    }
    this.confirm = null;
    if (a.op === 'resume' || a.op === 'speed') {
      const prev = this.job || this.held;
      if (!prev) return this.stop('failed', '没有可恢复或调速的动作');
      if (this.job && a.op === 'resume') return this.send('moving', '仍在执行当前动作');
      const remaining = this.job ? prev.until - now : prev.remaining;
      if (remaining <= 0) return this.stop('timeout', '动作已到期');
      const level = Math.max(0, Math.min(2, prev.level + (a.pace || 0)));
      const same = level === prev.level;
      if (a.op === 'speed' && !this.job) {
        this.held.level = level;
        return this.send('holding', (same ? '已到速度边界' : '速度已调整') + '，仍暂停');
      }
      if (a.op === 'speed' && same) return this.send('moving', '已到速度边界');
      this.halt();
      this.job = {...prev, level, until: now + remaining};
      return this.start();
    }
    const prior = this.job || this.held || this.last;
    this.halt();
    this.held = this.last = null;
    if (this.isMoving() && (a.amount || a.op !== 'move')) {
      this.pending = {a, prior, until: now + 2, quiet: null};
      return this.send('holding', '正在制动，停稳后更新目标');
    }
    return this.resolve(a, prior);
  }
  isMoving() {
    const v = this.motion.c?.data?.qvel;
    return !!v && (Math.hypot(v[0], v[1]) > 0.035 || Math.abs(v[5]) > 0.06);
  }
  resolve(a, prior) {
    const pose = this.api.state().pose;
    let cmd;
    try {
      cmd = resolveVoice(a, prior, pose);
    } catch (e) {
      return this.stop('failed', e.message);
    }
    if (cmd.op === 'reached') return this.stop('reached', '已在目标容差内');
    if (cmd.op === 'confirming') {
      this.confirm = {cmd: cmd.cmd, until: this.clock() + 20};
      return this.send('confirming', cmd.label);
    }
    if (cmd.op !== 'move' || !Object.hasOwn(names, cmd.direction))
      return this.stop('failed', '无法执行该指令');
    this.job = {
      ...cmd,
      start: cmd.start ?? pose.slice(),
      level: 1 + cmd.pace,
      until: this.clock() + (cmd.seconds ?? (cmd.amount ? 20 : 10)),
    };
    return this.start();
  }
  start() {
    this.held = null;
    this.api.avoid.SwitchSet(true);
    this.api.avoid.UseRemoteCommandFromApi(true);
    const job = this.job;
    if (job.amount) {
      if (job.goal) this.api.avoid.MoveToAbsolutePosition(...job.goal);
      else this.api.avoid.MoveToIncrementPosition(...axisVector(job, job.amount));
      job.goal = this.api.state().motion.goal;
      if (job.axis === 2) this.motion.yawTolerance = 0.012;
      this.motion.positionRate = [0.45, 0.75, 1][job.level];
    } else this.refresh();
    this.version = this.motion.version;
    const info = job.amount
      ? job.axis === 2
        ? Math.round((job.amount * 180) / Math.PI) + '°'
        : job.amount + ' 米'
      : speeds[job.axis][job.level] + (job.axis === 2 ? ' rad/s' : ' m/s');
    return this.send('moving', names[job.direction] + ' · ' + info);
  }
  refresh() {
    const job = this.job;
    this.api.avoid.Move(...axisVector(job, speeds[job.axis][job.level]));
    this.version = this.motion.version;
    job.refresh = this.clock() + 0.1;
  }
  tick() {
    if (this.pending) {
      const p = this.pending,
        now = this.clock();
      if (this.motion.version !== this.version || !this.api.state().clock.valid)
        throw Error('控制权或计时已切换');
      if (now > p.until) return this.stop('failed', '制动超时，已取消');
      if (this.isMoving()) {
        p.quiet = null;
        return;
      }
      p.quiet ??= now;
      if (now - p.quiet < 0.08) return;
      this.pending = null;
      return this.resolve(p.a, p.prior);
    }
    const job = this.job;
    if (!job) return;
    const state = this.api.state();
    if (!state.clock.valid) throw Error('计时失效');
    if (!['moving', 'position'].includes(state.motion.status)) {
      const reason = state.motion.status;
      const labels = {
        reached: '进入目标容差',
        obstacle: '近障停止',
        stalled: '无进展，已停',
        no_scan: '雷达不可用',
        expired: '指令已到期',
      };
      if (!labels[reason]) throw Error('手动接管');
      return this.stop(reason, labels[reason]);
    }
    if (this.motion.version !== this.version) throw Error('控制权已切换');
    if (this.clock() >= job.until) return this.stop('timeout', '本次动作时限已到');
    if (!job.amount && this.clock() >= job.refresh) this.refresh();
  }
}

// Never reset an active voice run. Loading the ONNX runtime can stall the
// UI before the first session. Start a new timing interval only at rest.
export async function prepareVoiceClock(demo, api, stillCurrent, paint) {
  if (!stillCurrent()) return false;
  api.StopMove();
  if (!demo.rt?.valid) {
    demo.restartClock();
    for (let i = 0; i < 30 && !demo.rt; i++) {
      await paint();
      if (!stillCurrent()) return false;
    }
  }
  if (!demo.rt?.valid) throw Error('时钟未就绪，请点击「停止并重新计时」');
  return true;
}
