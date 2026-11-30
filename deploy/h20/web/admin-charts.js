/*
 * 管理控制台趋势图：手写 SVG，不依赖第三方库（数据处理在 admin-trends.js）。
 *
 *   timeChart({data, lines, capacity?, thresholds?, area?, ...})  在线通话 / 负载 / 延迟：折线，空桶断开并标出原因
 *   hourBars({hours, ...})                                         每小时通话（含问题通话），堆叠柱
 *   healthTimeline({data, rows})                                   健康时间线：每个 target 一行，网关重启标记
 *   sparkline(values, {label})                                     指标卡里的迷你趋势线
 *   chartStatus(kind, {onRetry, interval})                         加载中 / 未开启 / 旧网关 / 失败可重试 / 还没有数据
 *   rangeSwitch({value, onChange})                                 1 小时 / 24 小时 / 7 天
 *
 * CSP (style-src 'self'): no style attributes — geometry is SVG attributes, colours and fonts are classes styled in
 * admin.css through the --adm-chart-* / --adm-health-* variables (themes/README.md 「图表变量」), the tooltip is placed with CSSOM.
 * Every chart takes hover and keyboard focus (←/→ step, Home/End, Esc), and shows one tooltip with every series at
 * that time; the tooltip is aria-live so the values are read out. Sizes follow the container (ResizeObserver).
 */
import {h, button, emptyState, errorState, errorText} from './admin-ui.js';
import {METRIC_RANGES, GAP_WORDS, HEALTH_WORDS, runs, gapBands, gapReason, niceScale, timeTicks, restarts, spanText,
  clockText, dateTimeText, valueText, stateAt, latest, maxOf} from './admin-trends.js';

const NS = 'http://www.w3.org/2000/svg';
let uid = 0;

/** s('path', {d, class}) — an SVG element; attribute values are strings, never styles. */
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v));
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const r1 = v => Math.round(v * 10) / 10;
const cssNumber = (el, name, fallback) => {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(v) ? v : fallback;
};

/** A hatch pattern for 「没有数据」 areas; colours come from .chart-hatch in CSS. */
function hatch(id) {
  return s('pattern', {id, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'},
    s('rect', {class: 'chart-hatch-bg', width: 6, height: 6}), s('line', {class: 'chart-hatch', x1: 3, y1: 0, x2: 3, y2: 6}));
}

/** Legend row: [{key: 's1'|'s2'|'capacity'|'threshold'|'bar'|'bad'|..., label, mark: 'line'|'dash'|'box'}]. */
export function legend(items) {
  return h('ul.chart-legend', {'aria-label': '图例'}, items.filter(Boolean).map(item =>
    h('li.chart-key', {'data-key': item.key}, h(`span.chart-swatch.chart-swatch-${item.mark ?? 'line'}`, {'data-key': item.key, 'aria-hidden': 'true'}),
      h('span', item.label))));
}

/**
 * The frame every chart shares: a sized plot area that re-renders on resize, one tooltip, and pointer + keyboard
 * scrubbing over `count` positions. draw({width, height, svg}) returns {xOf(i), indexAt(x), show(i) -> {title, rows,
 * note?}, focus?(i) -> extra svg nodes}. rows: [{key, value, label, muted?}].
 */
function frame({label, className, draw, start = 'last'}) {
  const plot = h(`div.chart-plot${className ? `.${className}` : ''}`, {tabindex: 0, role: 'group', 'aria-label': `${label}。用左右方向键查看各时刻的数值`});
  const tip = h('div.chart-tip', {role: 'status', 'aria-live': 'polite', hidden: true});
  const wrap = h('div.chart', plot, tip);
  let api;
  let svg;
  let cross;
  let index = null;
  const render = () => {
    const width = Math.floor(plot.clientWidth);
    const height = Math.floor(plot.clientHeight) || 200;
    if (!width) return;
    svg = s('svg', {class: 'chart-svg', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', focusable: 'false'});
    api = draw({width, height, svg});
    cross = s('g', {class: 'chart-focus'});
    svg.append(cross);
    plot.replaceChildren(svg);
    // focused before the first draw (the chart arrived while the keyboard was on it): show the latest values now
    if (index != null || document.activeElement === plot) show(index ?? api.lastIndex);
  };
  const hide = () => {
    index = null;
    tip.hidden = true;
    cross?.replaceChildren();
  };
  function show(i) {
    if (!api || i == null) return hide();
    index = Math.max(0, Math.min(api.count - 1, i));
    const info = api.show(index);
    cross.replaceChildren(...(api.focus?.(index) ?? []));
    tip.replaceChildren(h('p.chart-tip-title', info.title),
      ...(info.rows ?? []).map(row => h('p.chart-tip-row', {'data-key': row.key, 'data-muted': row.muted ? 'true' : undefined},
        row.key ? h('span.chart-tip-key', {'data-key': row.key, 'aria-hidden': 'true'}) : null,
        h('strong.chart-tip-value', row.value), row.label ? h('span.chart-tip-label', row.label) : null)),
      ...(info.note ? [h('p.chart-tip-note', info.note)] : []));
    tip.hidden = false;
    // place it beside the focus line, flipped near the right edge (CSSOM: allowed by the CSP)
    const x = api.xOf(index);
    const w = plot.clientWidth;
    const tw = tip.offsetWidth;
    const left = x + 12 + tw > w ? Math.max(0, x - 12 - tw) : x + 12;
    tip.style.left = `${Math.round(left)}px`;
  }
  plot.addEventListener('pointermove', event => {
    if (!api) return;
    const box = plot.getBoundingClientRect();
    show(api.indexAt(event.clientX - box.left));
  });
  plot.addEventListener('pointerleave', () => document.activeElement !== plot && hide());
  plot.addEventListener('focus', () => show(index ?? (start === 'last' ? api?.lastIndex ?? (api?.count ?? 1) - 1 : 0)));
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', event => {
    if (!api) return;
    const step = {ArrowLeft: -1, ArrowRight: 1, PageUp: -10, PageDown: 10}[event.key];
    if (step) show((index ?? api.count - 1) + step);
    else if (event.key === 'Home') show(0);
    else if (event.key === 'End') show(api.count - 1);
    else if (event.key === 'Escape') hide();
    else return;
    event.preventDefault();
  });
  if (typeof ResizeObserver === 'function') {
    let last = 0;
    new ResizeObserver(() => {
      const w = Math.floor(plot.clientWidth);
      if (w && w !== last) {
        last = w;
        render();
      }
    }).observe(plot);
  }
  requestAnimationFrame(render);
  wrap.redraw = render;
  return wrap;
}

/** The left and bottom margins of a time chart; the y labels need room for 3–4 digits. */
const MARGIN = {left: 40, right: 12, top: 14, bottom: 24};

/** x-axis labels that do not collide: every k-th tick so labels stay ≥ 52 px apart. */
function xAxis(g, ticks, xAt, top, bottom) {
  const k = Math.max(1, Math.ceil(52 / Math.max(1, ticks.length > 1 ? xAt(ticks[1].ts) - xAt(ticks[0].ts) : 999)));
  ticks.forEach((t, n) => {
    const x = r1(xAt(t.ts));
    g.append(s('line', {class: 'chart-grid chart-grid-x', x1: x, x2: x, y1: top, y2: bottom}));
    if (n % k === 0) g.append(s('text', {class: 'chart-tick chart-tick-x', x, y: bottom + 16, 'text-anchor': 'middle'}, t.label));
  });
}

/** y grid and labels for a scale. */
function yAxis(g, scale, yAt, left, right, format) {
  for (const v of scale.ticks) {
    const y = r1(yAt(v));
    g.append(s('line', {class: v === 0 ? 'chart-axis' : 'chart-grid', x1: left, x2: right, y1: y, y2: y}));
    g.append(s('text', {class: 'chart-tick chart-tick-y', x: left - 6, y: y + 4, 'text-anchor': 'end'}, format(v)));
  }
}

/** A line through the numbers in values (null breaks it); a number with no neighbours becomes a dot. */
function linePaths(values, xOf, yOf, cls) {
  const nodes = [];
  for (const [a, b] of runs(values)) {
    if (a === b) {
      nodes.push(s('circle', {class: `${cls} chart-lone`, cx: r1(xOf(a)), cy: r1(yOf(values[a])), r: 2}));
      continue;
    }
    let d = '';
    for (let i = a; i <= b; i++) d += `${i === a ? 'M' : 'L'}${r1(xOf(i))} ${r1(yOf(values[i]))}`;
    nodes.push(s('path', {class: cls, d}));
  }
  return nodes;
}

/** The area under a line, one shape per run. */
function areaPaths(values, xOf, yOf, base, cls) {
  return runs(values).filter(([a, b]) => b > a).map(([a, b]) => {
    let d = `M${r1(xOf(a))} ${base}`;
    for (let i = a; i <= b; i++) d += `L${r1(xOf(i))} ${r1(yOf(values[i]))}`;
    return s('path', {class: cls, d: `${d}L${r1(xOf(b))} ${base}Z`});
  });
}

/** A step line across bucket edges (capacity changes only between buckets). */
function stepPaths(values, edge, yOf, cls) {
  return runs(values).map(([a, b]) => {
    let d = '';
    for (let i = a; i <= b; i++) d += `${i === a ? 'M' : 'L'}${r1(edge(i))} ${r1(yOf(values[i]))}L${r1(edge(i + 1))} ${r1(yOf(values[i]))}`;
    return s('path', {class: cls, d});
  });
}

/**
 * A time chart from one /admin/metrics read.
 *   data       the read (times, bucket_s, from, to, now, data_since, health)
 *   series     the series object (samples tell which buckets are empty)
 *   lines      [{key: 's1'|'s2', label, values, tip?: i -> extra text}]
 *   capacity   {values, label} — a dashed step line
 *   thresholds [{value, label}] — dashed alert lines
 *   unit, digits, integer — the y axis and the tooltip numbers; area: shade under the first line
 */
export function timeChart({data, series, lines, capacity, thresholds = [], unit = '', digits = 1, integer = false, area = false,
  label, rangeKey = data.range}) {
  const count = data.times.length;
  const bucket = data.bucket_s;
  const bands = gapBands(data, series);
  const starts = restarts(data);
  const scale = niceScale(maxOf(...lines.map(l => l.values), capacity?.values, thresholds.map(t => t.value)) ?? 0,
    {integer, min: integer ? 2 : 1});
  const fmt = v => (integer ? String(v) : valueText(v, '', v >= 10 ? 0 : 1));
  const patternId = `chartGap${++uid}`;
  const last = Math.max(...lines.map(l => latest(l.values)?.index ?? -1));
  return frame({label, draw: ({width, height, svg}) => {
    const left = MARGIN.left;
    const right = width - MARGIN.right;
    const top = MARGIN.top;
    const bottom = height - MARGIN.bottom;
    const bw = (right - left) / count;
    const edge = i => left + i * bw;
    const xOf = i => left + (i + 0.5) * bw;
    const xAt = ts => left + (ts - data.from) / (data.to - data.from) * (right - left);
    const yOf = v => bottom - v / scale.max * (bottom - top);
    svg.append(s('defs', {}, hatch(patternId)));
    const grid = s('g', {class: 'chart-grid-layer'});
    yAxis(grid, scale, yOf, left, right, fmt);
    xAxis(grid, timeTicks(data.from, data.to, rangeKey), xAt, top, bottom);
    // empty stretches: hatched, labelled when there is room
    const gaps = s('g', {class: 'chart-gaps'});
    for (const band of bands) {
      if (band.reason === 'filling') continue;
      const x = r1(edge(band.start));
      const w = r1(edge(band.end + 1) - edge(band.start));
      gaps.append(s('rect', {class: 'chart-gap', 'data-reason': band.reason, x, y: top, width: w, height: bottom - top, fill: `url(#${patternId})`}));
      if (w >= 64) gaps.append(s('text', {class: 'chart-gap-label', x: r1(x + w / 2), y: top + 14, 'text-anchor': 'middle'}, GAP_WORDS[band.reason]));
    }
    const marks = s('g', {class: 'chart-marks'});
    for (const t of thresholds) {
      const y = r1(yOf(t.value));
      marks.append(s('line', {class: 'chart-threshold', x1: left, x2: right, y1: y, y2: y}),
        s('text', {class: 'chart-ref-label chart-threshold-label', x: left + 4, y: y - 4}, t.label));
    }
    if (capacity) {
      marks.append(...stepPaths(capacity.values, edge, yOf, 'chart-capacity'));
      const end = latest(capacity.values);
      if (end) marks.append(s('text', {class: 'chart-ref-label chart-capacity-label', x: right - 4, y: r1(yOf(end.value)) - 4,
        'text-anchor': 'end'}, capacity.label(end.value)));
    }
    if (area && lines[0]) marks.append(...areaPaths(lines[0].values, xOf, yOf, bottom, `chart-area chart-area-${lines[0].key}`));
    for (const line of lines) marks.append(...linePaths(line.values, xOf, yOf, `chart-line chart-line-${line.key}`));
    for (const r of starts) {
      if (r.ts < data.from || r.ts > data.to) continue;
      const x = r1(xAt(r.ts));
      marks.append(s('line', {class: 'chart-restart', x1: x, x2: x, y1: top - 4, y2: bottom}),
        s('path', {class: 'chart-restart-mark', d: `M${x - 4} ${top - 8}h8l-4 5z`}));
    }
    svg.append(grid, gaps, marks);
    return {
      count, lastIndex: last >= 0 ? last : count - 1, xOf,
      indexAt: x => Math.max(0, Math.min(count - 1, Math.floor((x - left) / bw))),
      focus: i => [s('line', {class: 'chart-cross', x1: r1(xOf(i)), x2: r1(xOf(i)), y1: top, y2: bottom}),
        ...lines.filter(l => l.values[i] != null).map(l => s('circle', {class: `chart-dot chart-dot-${l.key}`, cx: r1(xOf(i)),
          cy: r1(yOf(l.values[i])), r: 4}))],
      show: i => {
        const t0 = data.times[i];
        const empty = !(series?.samples?.[i] > 0);
        const restart = starts.find(r => r.ts >= t0 && r.ts < t0 + bucket);
        const rows = empty ? [{value: '无数据', label: GAP_WORDS[gapReason(data, i)], muted: true}]
          : [...lines.map(l => ({key: l.key, value: valueText(l.values[i], unit, digits), label: [l.label, l.tip?.(i)].filter(Boolean).join(' · ')})),
            capacity && capacity.values[i] != null ? {key: 'capacity', value: valueText(capacity.values[i], unit, 0), label: '容量'} : null]
            .filter(Boolean);
        return {title: spanText(t0, t0 + bucket), rows,
          note: restart ? `网关在 ${clockText(restart.ts)} 启动${restart.lastSample ? `（此前最后一次采样 ${dateTimeText(restart.lastSample)}）` : ''}` : null};
      },
    };
  }});
}

/**
 * 每小时通话: stacked bars per local hour — problem calls at the base, the rest above, a 2 px gap between.
 * hours: hourlyCalls(); an hour not covered by the loaded list is hatched 「未统计」, not drawn low.
 */
export function hourBars({hours, label}) {
  const count = hours.length;
  const scale = niceScale(maxOf(hours.filter(x => x.covered).map(x => x.calls)) ?? 0, {integer: true, min: 2});
  const patternId = `chartGap${++uid}`;
  return frame({label, draw: ({width, height, svg}) => {
    const left = MARGIN.left;
    const right = width - MARGIN.right;
    const top = MARGIN.top;
    const bottom = height - MARGIN.bottom;
    const bw = (right - left) / count;
    const yOf = v => bottom - v / scale.max * (bottom - top);
    const gap = bw > 8 ? 2 : 1;
    svg.append(s('defs', {}, hatch(patternId)));
    const grid = s('g', {class: 'chart-grid-layer'});
    yAxis(grid, scale, yOf, left, right, String);
    const every = Math.max(1, Math.ceil(44 / bw / 3)) * 3;   // label hours 3 apart (or more on narrow screens)
    hours.forEach((hr, i) => {
      const d = new Date(hr.start * 1000);
      if (d.getHours() % every === 0) grid.append(s('text', {class: 'chart-tick chart-tick-x', x: r1(left + i * bw), y: bottom + 16,
        'text-anchor': 'middle'}, `${String(d.getHours()).padStart(2, '0')}:00`));
    });
    const bars = s('g', {class: 'chart-bars'});
    hours.forEach((hr, i) => {
      const x = r1(left + i * bw + gap / 2);
      const w = Math.max(1, r1(bw - gap));
      if (!hr.covered) {
        bars.append(s('rect', {class: 'chart-gap', 'data-reason': 'uncounted', x, y: top, width: w, height: bottom - top, fill: `url(#${patternId})`}));
        return;
      }
      const yBad = yOf(hr.problems);
      if (hr.problems) bars.append(s('rect', {class: 'chart-bar chart-bar-bad', x, y: r1(yBad), width: w, height: r1(bottom - yBad), rx: 1}));
      const rest = hr.calls - hr.problems;
      if (rest > 0) {
        const base = hr.problems ? yBad - 2 : bottom;
        const y = Math.min(base - 1, yOf(hr.calls) - (hr.problems ? 2 : 0));
        bars.append(s('rect', {class: 'chart-bar', x, y: r1(y), width: w, height: r1(Math.max(1, base - y)), rx: 1}));
      }
    });
    svg.append(grid, bars);
    const xOf = i => left + (i + 0.5) * bw;
    return {
      count, lastIndex: count - 1, xOf,
      indexAt: x => Math.max(0, Math.min(count - 1, Math.floor((x - left) / bw))),
      focus: i => [s('rect', {class: 'chart-hover-band', x: r1(left + i * bw), y: top, width: r1(bw), height: bottom - top})],
      show: i => {
        const hr = hours[i];
        return {title: `${spanText(hr.start, hr.end)}${hr.current ? '（进行中）' : ''}`,
          rows: hr.covered ? [{key: 'bar', value: `${hr.calls} 通`, label: '通话'}, {key: 'bad', value: `${hr.problems} 通`, label: '有问题'}]
            : [{value: '未统计', label: '这一小时的通话超出了本次读取的条数', muted: true}]};
      },
    };
  }});
}

/**
 * 健康时间线: one strip per target (rows from healthRows), the gateway's down time hatched across every row, a
 * marker at each gateway start. Hover / ←→ (30 minutes a step on 24 h) shows every row's state at that time.
 */
export function healthTimeline({data, rows, label = '健康时间线'}) {
  const end = Math.min(data.to, data.now ?? data.to);
  const span = data.to - data.from;
  const step = span / 48;
  const count = Math.max(1, Math.ceil((end - data.from) / step));
  const starts = restarts(data).filter(r => r.ts >= data.from && r.ts <= data.to);
  const patternId = `chartGap${++uid}`;
  const names = h('ul.chart-tl-names', {'aria-hidden': 'true'}, rows.map(row => h('li.chart-tl-name', {title: row.label}, row.label)));
  const chart = frame({label, className: 'chart-tl-plot', draw: ({width, svg}) => {
    const rowH = cssNumber(svg.ownerDocument.documentElement, '--adm-chart-tl-row', 28);
    const bar = Math.max(8, rowH - 10);
    const left = 0;
    const right = width - 2;
    const top = 10;
    const bottom = top + rows.length * rowH;
    const height = bottom + 22;
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const xAt = ts => left + (ts - data.from) / span * (right - left);
    svg.append(s('defs', {}, hatch(patternId)));
    const grid = s('g', {class: 'chart-grid-layer'});
    xAxis(grid, timeTicks(data.from, data.to, data.range), xAt, top, bottom);
    const strips = s('g', {class: 'chart-tl'});
    rows.forEach((row, n) => {
      const y = top + n * rowH + (rowH - bar) / 2;
      strips.append(s('rect', {class: 'chart-seg-track', x: left, y, width: right - left, height: bar, rx: 2}));
      for (const seg of row.segments) {
        const x = xAt(seg.start);
        const w = Math.max(1, xAt(seg.end) - x);
        strips.append(s('rect', {class: 'chart-seg', 'data-state': seg.state, x: r1(x), y, width: r1(w), height: bar, rx: 2,
          fill: seg.state === 'stopped' ? `url(#${patternId})` : undefined}));
        if (seg.state === 'off' && w >= 56) strips.append(s('text', {class: 'chart-seg-label', x: r1(x + w / 2), y: y + bar / 2 + 4,
          'text-anchor': 'middle'}, HEALTH_WORDS.off));
      }
    });
    for (const r of starts) {
      const x = r1(xAt(r.ts));
      strips.append(s('line', {class: 'chart-restart', x1: x, x2: x, y1: top - 6, y2: bottom}),
        s('path', {class: 'chart-restart-mark', d: `M${x - 4} ${top - 10}h8l-4 5z`}));
    }
    svg.append(grid, strips);
    const timeOf = i => Math.min(end, data.from + (i + 0.5) * step);
    const xOf = i => xAt(timeOf(i));
    names.style.setProperty('--adm-chart-tl-top', `${top}px`);
    return {
      count, lastIndex: count - 1, xOf,
      indexAt: x => Math.max(0, Math.min(count - 1, Math.floor((x - left) / (right - left) * span / step))),
      focus: i => [s('line', {class: 'chart-cross', x1: r1(xOf(i)), x2: r1(xOf(i)), y1: top, y2: bottom})],
      show: i => {
        const t = timeOf(i);
        const near = starts.find(r => Math.abs(r.ts - t) <= step / 2);
        return {title: dateTimeText(t),
          rows: rows.map(row => {
            const st = stateAt(row, t);
            return {key: `state-${st}`, value: HEALTH_WORDS[st] ?? st, label: row.label, muted: st === 'unknown'};
          }),
          note: near ? `网关在 ${clockText(near.ts)} 启动${near.lastSample ? `，此前从 ${dateTimeText(near.lastSample)} 起未运行` : ''}` : null};
      },
    };
  }});
  return h('div.chart-tl-wrap', names, chart);
}

/** The KPI tile's little trend: a line (breaks where null), no axes; summary in the label. */
export function sparkline(values, {label} = {}) {
  const W = 72;
  const H = 24;
  const top = maxOf(values);
  if (top == null) return null;
  const n = values.length;
  const max = top > 0 ? top : 1;
  const xOf = i => (n > 1 ? i / (n - 1) * (W - 2) + 1 : W / 2);
  const yOf = v => H - 2 - v / max * (H - 4);
  const end = latest(values);
  return s('svg', {class: 'chart-spark', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label ?? '趋势'},
    ...linePaths(values, xOf, yOf, 'chart-spark-line'),
    end ? s('circle', {class: 'chart-spark-end', cx: r1(xOf(end.index)), cy: r1(yOf(end.value)), r: 2}) : null);
}

/**
 * A chart's place while it has nothing to draw: kind 'loading' | 'disabled' | 'missing' | 'empty' | 'error' |
 * 'denied' | 'expired' | 'calls-off'. Same height as a chart so the page does not jump.
 */
export function chartStatus(kind, {onRetry, interval, error} = {}) {
  if (kind === 'loading') return h('div.chart-state', {'data-kind': 'loading', 'aria-busy': 'true'},
    h('span.adm-skel'), h('p.chart-state-text', '正在读取趋势…'));
  const retry = onRetry ? button('重试', {onClick: onRetry, icon: 'refresh-cw'}) : null;
  const block = {
    disabled: () => emptyState({icon: 'circle-minus', title: '指标历史未开启',
      body: '网关没有记录历史指标（DUPLEX_METRICS_HISTORY=0）。开启并重启网关后从那时开始记录，保留 7 天。'}),
    missing: () => emptyState({icon: 'circle-help', title: '当前网关不提供趋势数据',
      body: '网关升级到带指标历史的版本后，这里会显示在线通话、负载和延迟的曲线。'}),
    empty: () => emptyState({icon: 'inbox', title: '还没有采样数据',
      body: `网关每 ${interval ?? 30} 秒记录一次，刚开启或刚重启时需要等几分钟。`, action: retry}),
    'calls-off': () => emptyState({icon: 'circle-minus', title: '这台服务没有开启通话记录', body: '开启录音目录后，这里会按小时统计通话。'}),
    denied: () => errorState({...errorText({status: 403}, '趋势'), action: retry}),
    expired: () => errorState({...errorText({status: 401}, '趋势'), action: retry}),
    error: () => errorState({title: error ?? '趋势读取失败', body: '网络或服务暂时不可用，可以重试。', action: retry}),
  }[kind] ?? (() => errorState({title: '趋势读取失败', action: retry}));
  return h('div.chart-state', {'data-kind': kind}, block());
}

/** 1 小时 / 24 小时 / 7 天 as a radio group; arrows move. */
export function rangeSwitch({value, onChange, label = '时间范围'}) {
  const group = h('div.chart-range', {role: 'radiogroup', 'aria-label': label});
  const set = key => {
    for (const b of group.children) {
      const on = b.dataset.range === key;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  for (const [key, r] of Object.entries(METRIC_RANGES)) {
    group.append(h('button.chart-range-btn', {type: 'button', role: 'radio', 'data-range': key, onclick: () => {
      if (group.querySelector('[aria-checked="true"]')?.dataset.range === key) return;
      set(key);
      onChange?.(key);
    }}, r.label));
  }
  group.addEventListener('keydown', event => {
    const all = [...group.children];
    const i = all.indexOf(document.activeElement);
    const d = {ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1}[event.key];
    if (!d || i < 0) return;
    event.preventDefault();
    const next = all[(i + d + all.length) % all.length];
    next.focus();
    next.click();
  });
  set(value);
  group.setValue = set;
  return group;
}
