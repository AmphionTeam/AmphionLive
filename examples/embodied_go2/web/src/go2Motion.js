// Public Go2 EDU V2 command envelope. Local simulation only, no DDS transport.
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const zero = () => ({linearX: 0, linearY: 0, angularZ: 0});
function validate(v, max, min = max?.map(n => -n)) {
  if (v.length !== 3 || !v.every(Number.isFinite)) throw new TypeError('请输入三个有限数值');
  if (max && v.some((n, i) => n < min[i] || n > max[i]))
    throw new RangeError('超出范围 ' + max.map((n, i) => min[i] + '~' + n).join(' / '));
}
export class Motion {
  constructor(c) {
    this.c = c;
    this.enabled = this.api = false;
    this.level = 0;
    this.clear('idle');
  }
  clear(status) {
    this.version = (this.version || 0) + 1;
    this.positionRate = 1;
    this.yawTolerance = 0.05;
    this.goal = this.expires = null;
    this.status = status;
    this.nextScan = 0;
    this.c.twist = zero();
    this.active = false;
  }
  pose() {
    const {data, baseBody} = this.c;
    return [data.qpos[0], data.qpos[1], Math.atan2(data.xmat[baseBody * 9 + 3], data.xmat[baseBody * 9])];
  }
  stop() {
    this.c.emergencyStop();
    return 0;
  }
  set(key, value) {
    if (typeof value !== 'boolean') throw new TypeError('开关需要布尔值');
    if (this[key] !== value) {
      this.stop();
      this[key] = value;
    }
    return 0;
  }
  submit(method, v, avoid) {
    if (avoid && !(this.enabled && this.api)) throw Error('请先开启避障和 API 控制');
    if (!avoid && this.enabled) throw Error('请先关闭避障');
    let goal = null;
    if (method === 'Move') {
      if (avoid) validate(v, [1.5, 1, 1.57]);
      else validate(v, [3.8, 1, 4], [-2.5, -1, -4]);
    } else if (avoid && method === 'MoveToIncrementPosition') {
      validate(v, [2, 2, 1.57]);
      const [x, y, a] = this.pose();
      goal = [
        x + Math.cos(a) * v[0] - Math.sin(a) * v[1],
        y + Math.sin(a) * v[0] + Math.cos(a) * v[1],
        wrap(a + v[2]),
      ];
    } else if (avoid && method === 'MoveToAbsolutePosition') {
      validate(v);
      goal = v.slice();
    } else throw Error('未知指令');
    const now = this.c.clock();
    this.clear(goal ? 'position' : 'moving');
    this.active = this.c.externalControlEnabled = true;
    this.goal = goal;
    this.progress = now;
    this.best = Infinity;
    if (!goal) {
      this.c.twist = {linearX: v[0], linearY: v[1], angularZ: v[2]};
      this.expires = now + 1;
    }
    return 0;
  }
  update() {
    if (!this.active) return;
    const now = this.c.clock();
    if (this.expires !== null && now >= this.expires) return this.clear('expired');
    if (this.goal) {
      const [x, y, a] = this.pose();
      const dx = this.goal[0] - x,
        dy = this.goal[1] - y,
        da = wrap(this.goal[2] - a);
      const d = Math.hypot(dx, dy);
      if (d <= 0.04 && Math.abs(da) <= this.yawTolerance) return this.clear('reached');
      const score = d + 0.3 * Math.abs(da);
      if (score < this.best - 0.005) {
        this.best = score;
        this.progress = now;
      }
      if (now - this.progress > 4) return this.clear('stalled');
      const k = d > 0.04 ? Math.min(1.6, (0.32 * this.positionRate) / d) : 0;
      this.c.twist = {
        linearX: k * (Math.cos(a) * dx + Math.sin(a) * dy),
        linearY: k * (-Math.sin(a) * dx + Math.cos(a) * dy),
        angularZ:
          Math.abs(da) > this.yawTolerance
            ? Math.max(-0.55 * this.positionRate, Math.min(0.55 * this.positionRate, 1.8 * da))
            : 0,
      };
    }
    const {linearX: x, linearY: y} = this.c.twist;
    if (this.enabled && (x || y) && now >= this.nextScan) {
      this.nextScan = now + 0.02;
      const scan = this.scan?.();
      if (!scan) return this.clear('no_scan');
      const dir = Math.atan2(y, x),
        limit = 0.43 + 0.35 * Math.hypot(x, y);
      if (
        scan.ranges.some(
          (r, i) => r <= limit && Math.abs(wrap(scan.angleMin + i * scan.angleIncrement - dir)) <= 0.46
        )
      )
        this.clear('obstacle');
    }
  }
  info() {
    return {
      status: this.status,
      goal: this.goal?.slice() ?? null,
      target: {...this.c.twist},
      avoid: this.enabled,
      api: this.api,
      level: this.level,
      remaining_s: this.expires === null ? null : Math.max(0, this.expires - this.c.clock()),
    };
  }
}

export class Realtime {
  constructor(sim, wall) {
    this.sim0 = sim;
    this.wall0 = wall;
    this.peak = 0;
    this.pending = null;
    this.valid = true;
    this.observe(sim, wall);
  }
  observe(sim, wall) {
    const sim_s = sim - this.sim0,
      wall_s = wall - this.wall0;
    const lag_s = wall_s - sim_s;
    this.peak = Math.max(this.peak, lag_s);
    if (lag_s <= 0.25) this.pending = null;
    else this.pending ??= wall;
    if (lag_s > 0.5 || (this.pending !== null && wall - this.pending >= 0.25)) this.valid = false;
    this.metrics = {
      sim_s,
      wall_s,
      lag_s,
      peak_lag_s: this.peak,
      rtf: wall_s > 0 ? sim_s / wall_s : null,
      valid: this.valid,
      status: !this.valid ? 'infrastructure_invalid' : this.pending === null ? 'running' : 'warning',
    };
    return lag_s;
  }
}
