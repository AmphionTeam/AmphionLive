/*
 * 管理控制台趋势图的数据处理（无 DOM，node --test 直接测）。画图在 admin-charts.js。
 *
 *   GET /admin/metrics?range=1h|24h|7d[&instance=<worker>]   (metrics_history.py; each read is audited as admin.metrics)
 *     -> {ok, enabled:true, range, bucket_s, interval_s, from, to, now, times:[bucket start], data_since, retention_s,
 *         series:[{scope:"all"|"instance", instance?, samples, active_avg, active_max, capacity, load_avg, load_max,
 *                  input_lag_ms_p99_avg/max, frame_ms_p99_avg/max, queued_max (all), ready_min (instance)}],
 *         health:{targets, initial:{target: state|null}, events:[{ts, target, state, prev, detail}], truncated}}
 *     -> {ok, enabled:false, state:"disabled"}      DUPLEX_METRICS_HISTORY=0
 *     404 (an older gateway without the route) · 503 metrics_unavailable
 *
 * A bucket with samples 0 has null everywhere else: the chart leaves it out (a break in the line, never 0) and says
 * why — 重启前无数据 (before the first sample), 网关未运行 (between the last sample before a gateway start and that
 * start), 采样中 (the bucket now filling), 无采样 (anything else). Times are unix seconds, shown in local time.
 */

export const METRIC_RANGES = {
  '1h': {label: '1 小时', span: 3600, bucket: 60},
  '24h': {label: '24 小时', span: 86400, bucket: 300},
  '7d': {label: '7 天', span: 7 * 86400, bucket: 900},
};

/** The alert lines on the latency charts: the same grades the call page uses (app.js connection stats). */
export const LATENCY_ALERTS = {input_lag: 200, frame: 80};

export const GAP_WORDS = {before: '重启前无数据', stopped: '网关未运行', filling: '采样中', missing: '无采样'};
export const HEALTH_WORDS = {ok: '正常', down: '异常', off: '未配置', unknown: '无记录', stopped: '网关未运行'};

const pad = n => String(n).padStart(2, '0');
const finite = v => typeof v === 'number' && Number.isFinite(v);

/** 14:05 in local time. */
export function clockText(ts) {
  const d = new Date(ts * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 11-26 14:05 in local time. */
export function dateTimeText(ts) {
  const d = new Date(ts * 1000);
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${clockText(ts)}`;
}

/** A bucket as words: 「11-26 14:05–14:10」. */
export function spanText(start, end) {
  const a = new Date(start * 1000);
  const b = new Date(end * 1000);
  const sameDay = a.toDateString() === new Date((end - 1) * 1000).toDateString();
  return sameDay ? `${dateTimeText(start)}–${b.getHours() === 0 && b.getMinutes() === 0 ? '24:00' : clockText(end)}`
    : `${dateTimeText(start)} – ${dateTimeText(end)}`;
}

/** A number with its unit, '—' when there is none. digits: decimals kept (trailing zeros dropped). */
export function valueText(v, unit = '', digits = 1) {
  if (!finite(v)) return '—';
  const n = Number(v.toFixed(digits));
  return unit ? `${n} ${unit}` : String(n);
}

/** What an /admin/metrics read means for the page: 'disabled' | 'empty' | 'ok'. */
export function metricsState(data) {
  if (!data || data.enabled === false) return 'disabled';
  const series = Array.isArray(data.series) ? data.series : [];
  const any = series.some(s => (s.samples ?? []).some(n => n > 0));
  return any || data.data_since != null ? 'ok' : 'empty';
}

/** A failed read in words: 'missing' (gateway without the route) | 'denied' | 'expired' | 'error'. */
export function metricsFailure(error) {
  if (error?.status === 404 && error?.code !== 'unknown_instance') return 'missing';
  if (error?.status === 403) return 'denied';
  if (error?.status === 401) return 'expired';
  return 'error';
}

/** The series for the whole gateway (instance omitted) or one instance; undefined when the read has none. */
export function seriesOf(data, instance) {
  return (data?.series ?? []).find(s => (instance ? s.scope === 'instance' && s.instance === instance : s.scope === 'all'));
}

/** Runs of consecutive numbers: [[first index, last index], ...]. null / undefined / NaN split the runs. */
export function runs(values) {
  const out = [];
  let start = -1;
  (values ?? []).forEach((v, i) => {
    if (finite(v)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  });
  if (start >= 0) out.push([start, values.length - 1]);
  return out;
}

/** The last number in values (with its index), or null. */
export function latest(values) {
  for (let i = (values?.length ?? 0) - 1; i >= 0; i--) if (finite(values[i])) return {value: values[i], index: i};
  return null;
}

/** The largest number in any of the arrays (and single numbers), or null. */
export function maxOf(...lists) {
  let m = null;
  for (const list of lists) for (const v of Array.isArray(list) ? list : [list]) if (finite(v) && (m === null || v > m)) m = v;
  return m;
}

/** Gateway starts in the read: [{ts, lastSample}] — lastSample null when nothing was sampled before that start. */
export function restarts(data) {
  return (data?.health?.events ?? []).filter(e => e.target === 'gateway' && e.detail?.event === 'start')
    .map(e => ({ts: e.ts, lastSample: finite(e.detail.last_sample) ? e.detail.last_sample : null}));
}

/** When the gateway was not running: [{start, end}] from each start's last sample to the start itself. */
export function downtimes(data) {
  return restarts(data).filter(r => r.lastSample != null && r.ts > r.lastSample).map(r => ({start: r.lastSample, end: r.ts}));
}

/** Why bucket i has no sample: 'before' | 'stopped' | 'filling' | 'missing'. */
export function gapReason(data, i) {
  const bucket = data.bucket_s;
  const t0 = data.times[i];
  const t1 = t0 + bucket;
  if (data.data_since == null || t1 <= data.data_since) return 'before';
  if (downtimes(data).some(d => t0 < d.end && t1 > d.start)) return 'stopped';
  if (finite(data.now) && t0 <= data.now && data.now < t1) return 'filling';
  return 'missing';
}

/**
 * The empty stretches of a series as bands: [{start, end (indices, inclusive), reason}], consecutive buckets with the
 * same reason merged. A bucket counts as empty when samples is 0 (the gateway wrote nothing for it).
 */
export function gapBands(data, series) {
  const samples = series?.samples ?? [];
  const out = [];
  data.times.forEach((_, i) => {
    if (samples[i] > 0) return;
    const reason = gapReason(data, i);
    const last = out.at(-1);
    if (last && last.end === i - 1 && last.reason === reason) last.end = i;
    else out.push({start: i, end: i, reason});
  });
  return out;
}

/** A tidy axis: {max, ticks} with about `count` steps of 1 / 2 / 2.5 / 5 × 10^k (whole numbers when integer). */
export function niceScale(value, {count = 4, integer = false, min = 1} = {}) {
  const top = Math.max(finite(value) ? value : 0, min);
  const raw = top / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map(f => f * power).find(s => s >= raw - 1e-9) ?? 10 * power;
  if (integer) step = Math.max(1, Math.ceil(step));
  const max = Math.ceil(top / step - 1e-9) * step;
  const ticks = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(Number(v.toFixed(6)));
  return {max, ticks};
}

/**
 * Time-axis ticks on local clock boundaries: 1h every 10 min, 24h every 3 hours, 7d at each local midnight.
 * -> [{ts, label}] inside [from, to].
 */
export function timeTicks(from, to, rangeKey) {
  const d = new Date(from * 1000);
  const out = [];
  let label;
  let next;
  if (rangeKey === '7d') {
    d.setHours(0, 0, 0, 0);
    next = () => d.setDate(d.getDate() + 1);
    label = () => `${d.getMonth() + 1}-${pad(d.getDate())}`;
  } else if (rangeKey === '1h') {
    d.setSeconds(0, 0);
    d.setMinutes(Math.floor(d.getMinutes() / 10) * 10);
    next = () => d.setMinutes(d.getMinutes() + 10);
    label = () => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } else {
    d.setMinutes(0, 0, 0);
    d.setHours(Math.floor(d.getHours() / 3) * 3);
    next = () => d.setHours(d.getHours() + 3);
    label = () => `${pad(d.getHours())}:00`;
  }
  for (let guard = 0; guard < 400 && d.getTime() / 1000 <= to; guard++) {
    const ts = d.getTime() / 1000;
    if (ts >= from) out.push({ts, label: label()});
    next();
  }
  return out;
}

/** The start of the local hour holding ts. */
export function hourStart(ts) {
  const d = new Date(ts * 1000);
  d.setMinutes(0, 0, 0);
  return d.getTime() / 1000;
}

/** The 24 local hours the 每小时通话 chart covers, ending with the hour holding `now`: {since, until}. */
export function hourWindow(now) {
  const until = hourStart(now) + 3600;
  return {since: until - 24 * 3600, until};
}

/**
 * /admin/calls items -> 24 local-hour buckets [{start, end, calls, problems, covered, current}].
 * oldest: when the list was cut short (more calls than were loaded), the oldest started_at loaded; hours that start
 * before it are not covered (counted from part of the list only), so the chart can say 未统计 instead of a low bar.
 */
export function hourlyCalls(items, now, {oldest = null} = {}) {
  const {since} = hourWindow(now);
  const hours = Array.from({length: 24}, (_, k) => {
    const start = since + k * 3600;
    return {start, end: start + 3600, calls: 0, problems: 0, covered: oldest == null || start >= oldest,
      current: start <= now && now < start + 3600};
  });
  for (const item of items ?? []) {
    const t = item?.started_at;
    if (!finite(t) || t < since || t >= since + 24 * 3600) continue;
    const hour = hours[Math.floor((t - since) / 3600)];
    hour.calls += 1;
    if (Object.values(item.flags ?? {}).some(n => n > 0)) hour.problems += 1;
  }
  return hours;
}

/**
 * 健康时间线: one row per target with its state segments between `from` and `now`, the gateway's down time laid over
 * every row (nothing was checked then), adjacent equal segments merged. nameOf(target) -> the row's label.
 * -> [{target, label, segments:[{start, end, state}]}], state 'ok' | 'down' | 'off' | 'unknown' | 'stopped'.
 */
export function healthRows(data, nameOf = targetName) {
  const health = data?.health ?? {};
  const from = data.from;
  const end = Math.min(data.to, finite(data.now) ? data.now : data.to);
  const stops = downtimes(data).map(d => ({start: Math.max(from, d.start), end: Math.min(end, d.end)})).filter(d => d.end > d.start);
  return (health.targets ?? []).map(target => {
    let state = health.initial?.[target] ?? 'unknown';
    let cursor = from;
    const raw = [];
    for (const e of health.events ?? []) {
      if (e.target !== target || e.ts < from || e.ts > end) continue;
      raw.push({start: cursor, end: e.ts, state});
      state = e.state ?? 'unknown';
      cursor = e.ts;
    }
    raw.push({start: cursor, end, state});
    // lay the down time over the row
    let segments = raw;
    for (const stop of stops) {
      const next = [];
      for (const s of segments) {
        if (s.end <= stop.start || s.start >= stop.end) next.push(s);
        else {
          if (s.start < stop.start) next.push({...s, end: stop.start});
          if (s.end > stop.end) next.push({...s, start: stop.end});
        }
      }
      next.push({start: stop.start, end: stop.end, state: 'stopped'});
      segments = next.sort((a, b) => a.start - b.start);
    }
    const merged = [];
    for (const s of segments) {
      if (s.end <= s.start) continue;
      const last = merged.at(-1);
      if (last && last.state === s.state && last.end >= s.start) last.end = Math.max(last.end, s.end);
      else merged.push({...s});
    }
    return {target, label: nameOf(target), segments: merged};
  });
}

/** A row's state at time t ('unknown' outside its segments). */
export function stateAt(row, t) {
  return row.segments.find(s => s.start <= t && t < s.end)?.state ?? (row.segments.at(-1)?.end === t ? row.segments.at(-1).state : 'unknown');
}

/** gateway / voice:<name> / agent / captions in words. */
export function targetName(target, voiceLabel) {
  if (target === 'gateway') return '网关';
  if (target === 'agent') return '服务端 Agent';
  if (target === 'captions') return '独立语音识别';
  if (String(target).startsWith('voice:')) {
    const name = target.slice(6);
    return voiceLabel?.(name) ?? `语音实例 · ${name.replace(/^.*:(\d+)$/, '$1')}`;
  }
  return String(target);
}
