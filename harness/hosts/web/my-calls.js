// Personal records are read through the account gateway using the signed-in account's normal API client.
import {endReason, h} from './admin.js';
import {language, messages} from './i18n.js';
import TEXT from './locales/my-calls.js';

const t = messages(TEXT);
export const CALLS_PATH = '/auth/calls';
const DEFAULT_FILTERS = {range: '24h', mode: '', flag: ''};
const RANGES = [['1h', 'hour'], ['24h', 'day'], ['today', 'today'], ['7d', 'week'], ['all', 'allTime']];
const MODES = [['', 'anyMode'], ['qa', 'qa'], ['delegation', 'delegation']];
const RANGE_SECONDS = {'1h': 3600, '24h': 86400, '7d': 604800};

export function callsListPath(filters, cursor, now = Date.now()) {
  const params = new URLSearchParams({limit: '50'});
  if (RANGE_SECONDS[filters.range]) params.set('since', String(Math.floor(now / 1000 - RANGE_SECONDS[filters.range])));
  if (filters.range === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    params.set('since', String(midnight.getTime() / 1000));
  }
  if (filters.mode) params.set('mode', filters.mode);
  if (filters.flag) params.set('flag', filters.flag);
  if (cursor) params.set('cursor', cursor);
  return `${CALLS_PATH}?${params}`;
}

/** null means another view, an empty string the call list, and an ID one account-scoped record. */
export function callRoute(hash) {
  const match = /^#\/calls(?:\/([^/]+))?$/.exec(hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return null;
  }
}

function dateTime(value) {
  if (value == null || value === '') return '—';
  const numeric = Number(value);
  const date = new Date(Number.isFinite(numeric) ? numeric < 1e12 ? numeric * 1000 : numeric : value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString(language, {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'});
}

function clock(seconds, decimals = false) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—';
  const sign = seconds < 0 ? '−' : '';
  const scaled = Math.round(Math.abs(seconds) * (decimals ? 10 : 1));
  const scale = decimals ? 10 : 1;
  const whole = Math.floor(scaled / scale);
  const minutes = Math.floor(whole / 60);
  const tail = String(whole % 60).padStart(2, '0');
  return `${sign}${minutes}:${tail}${decimals ? '.' + (scaled % 10) : ''}`;
}

function modeLabel(call) {
  if (call.mode !== 'delegation') return call.mode === 'qa' ? t('qa') : call.mode ?? '—';
  return t(call.agent_kind === 'server' ? 'server' : call.agent_kind === 'computer' ? 'computer' : 'delegation');
}

function callState(call) {
  if (call.status === 'live') return t('live');
  if (call.archived_only || call.status === 'archived') return t('archived');
  if (call.status === 'incomplete') return t('incomplete');
  return call.end_reason ? endReason(call.end_reason) : t('ended');
}

function count(value) {
  return Array.isArray(value) ? value.filter(item => !item.opening).length : value ?? 0;
}

function turnCount(call) {
  return call.archived_only ? '—' : `${count(call.turns)} / ${count(call.delegations)}`;
}

function flags(item, labels) {
  return Object.entries(item.flags ?? {}).filter(([, n]) => n > 0).map(([key, n]) =>
    h('span.call-flag', `${labels[key] ?? key}${n > 1 ? ` ×${n}` : ''}`));
}

function notice(text, retry) {
  return h('div.notice.call-notice', {role: 'status'}, text, retry
    ? h('button.text-action', {type: 'button', onclick: retry}, t('retry')) : null);
}

/** The useful portions of the personal API response, grouped by turn and shared by the transcript and timeline. */
function callTurns(call) {
  const seenDelegations = new Set();
  const result = (Array.isArray(call.turns) ? call.turns : []).map((turn, index) => {
    const steps = [];
    if (turn.user) {
      const {caption, text, t_first, t_final, kind} = turn.user;
      steps.push({lane: 'speaker', start: t_first ?? t_final, end: t_final,
        label: t(kind === 'typed' ? 'typed' : 'speaker'), body: caption || text});
    }
    for (const reply of turn.replies ?? []) {
      steps.push({lane: 'model', start: reply.t, end: reply.done, label: t('model'), body: reply.text});
    }
    for (const delegationIndex of turn.delegations ?? []) {
      const delegation = call.delegations?.[delegationIndex];
      if (!delegation) continue;
      seenDelegations.add(delegationIndex);
      steps.push(...delegationSteps(delegation));
    }
    steps.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
    return {title: turn.opening ? t('opening') : t('turn', {index: turn.index ?? index + 1}),
      latency: turn.latency_s, steps};
  });
  const unmatched = (Array.isArray(call.delegations) ? call.delegations : [])
    .flatMap((delegation, index) => seenDelegations.has(index) ? [] : delegationSteps(delegation));
  if (unmatched.length) result.push({title: t('agent'), steps: unmatched});
  return result;
}

function delegationSteps(delegation) {
  const {dsh, result} = delegation;
  const task = String(dsh?.task_text ?? delegation.text ?? '').split(/\n+\s*Current call history \(/)[0];
  return [{lane: 'agent', start: dsh?.received_t ?? delegation.t, end: delegation.result_t,
    label: t('dispatched'), body: task, detail: typeof result === 'string' ? result : undefined},
  ...(dsh?.tools ?? []).map(tool => ({lane: 'tool', start: tool.t,
    end: tool.t == null || tool.duration_s == null ? undefined : Number(tool.t) + Number(tool.duration_s),
    label: t('tool'), body: tool.tool}))];
}

function fact(label, value) {
  return h('div', h('dt', label), h('dd', value ?? '—'));
}

function timeline(turns, duration, focusStep) {
  const steps = turns.flatMap((turn, index) => turn.steps.map((step, stepIndex) => ({...step, index, stepIndex})))
    .filter(step => step.start != null && Number.isFinite(Number(step.start)));
  if (!steps.length) return null;
  const total = steps.reduce((end, step) => Math.max(end, Number(step.start) || 0, Number(step.end) || 0), Math.max(1, Number(duration) || 0));
  const rows = ['speaker', 'model', 'agent', 'tool'].map(lane => {
    const blocks = steps.filter(step => step.lane === lane);
    if (!blocks.length) return null;
    return h('div.call-lane', h('span.call-lane-label', t(lane)), h('div.call-lane-track', blocks.map(step => {
      const left = Math.min(100, Math.max(0, Number(step.start) / total * 100));
      const width = Math.min(100 - left, Math.max(0, (Number(step.end) - Number(step.start)) / total * 100) || 0);
      const label = `${step.label} · ${clock(step.start, true)}`;
      return h('button.call-segment', {type: 'button', 'data-lane': lane, title: label, 'aria-label': label,
        style: `left:min(${left}%, calc(100% - 12px));width:max(12px,${width}%)`,
        onclick: () => focusStep(step.index, step.stepIndex)}, step.label);
    })));
  });
  return h('section.call-card.stack-12', h('div.stack-4', h('h2.calls-heading', t('timeline')), h('p.note', t('timeAxis'))),
    h('div.call-lanes', rows, h('div.call-lane.call-axis', h('span'), h('div', h('span', '0:00'), h('span', clock(total))))));
}

export class MyCallsView {
  constructor(root, auth, route) {
    this.root = root;
    this.auth = auth;
    this.route = route;
    this.filters = {...DEFAULT_FILTERS};
    this.generation = 0;
    this.labels = {};
  }

  close() {
    this.generation++;
    this.recordId = undefined;
    this.root.replaceChildren();
  }

  async openList() {
    const generation = ++this.generation;
    this.recordId = undefined;
    this.route(undefined);
    const filter = (key, label, options) => {
      const select = h('select.input', {onchange: () => {
        this.filters[key] = select.value;
        this.openList();
      }}, options.map(([value, text]) => h('option', {value}, text)));
      select.value = this.filters[key];
      return h('label.call-filter', h('span.label', label), select);
    };
    const flagsSelect = h('div');
    const updateFlagsSelect = () => flagsSelect.replaceChildren(filter('flag', t('flag'), [
      ['', t('anyFlag')], ['any', t('flagged')], ...Object.entries(this.labels),
    ]));
    updateFlagsSelect();
    const rows = h('tbody');
    const table = h('div.call-table-wrap', {hidden: true}, h('table.call-table', h('thead', h('tr',
      ['started', 'mode', 'duration', 'turns', 'state', 'flag', 'details'].map(key => h('th', {scope: 'col'}, t(key))))), rows));
    const output = h('div', {role: 'status'});
    const countLabel = h('span.note', {role: 'status'});
    const archiveStatus = h('p.note', {hidden: true}, t('archiveWarning'));
    const more = h('button.btn.btn-quiet.btn-48', {type: 'button', hidden: true, onclick: () => load()}, t('more'));
    this.root.replaceChildren(h('section.call-card.stack-16',
      h('div.calls-filters', filter('range', t('range'), RANGES.map(([value, label]) => [value, t(label)])),
        filter('mode', t('mode'), MODES.map(([value, label]) => [value, t(label)])), flagsSelect,
        h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.openList()}, t('refresh'))),
      output, table, h('div.row-10.space', countLabel, more), archiveStatus));
    const seen = new Set();
    let cursor;
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      more.disabled = true;
      output.textContent = t('loading');
      try {
        const result = await this.auth.api('GET', callsListPath(this.filters, cursor));
        if (generation !== this.generation) return;
        output.replaceChildren();
        if (result.flag_labels) {
          this.labels = {...this.labels, ...result.flag_labels};
          updateFlagsSelect();
        }
        for (const item of result.items ?? []) {
          if (!item.record_id || seen.has(item.record_id)) continue;
          seen.add(item.record_id);
          const date = dateTime(item.started_at);
          rows.append(h('tr',
            h('td', date), h('td', modeLabel(item)), h('td.mono', clock(item.duration_s)), h('td.mono', turnCount(item)),
            h('td', callState(item)), h('td', h('div.call-flags', flags(item, this.labels)), h('span.call-no-flags', '—')),
            h('td', h('button.text-action', {type: 'button', 'aria-label': t('open', {date}),
              onclick: () => this.openDetail(item.record_id)}, t('details')))));
        }
        cursor = result.next_cursor;
        more.hidden = !cursor;
        table.hidden = !seen.size;
        countLabel.textContent = seen.size ? t('count', {count: seen.size}) : '';
        archiveStatus.hidden = !result.archive_error;
        if (!seen.size) output.textContent = t('empty');
      } catch (error) {
        if (generation !== this.generation) return;
        output.replaceChildren(notice(t('failed'), load));
      } finally {
        more.disabled = false;
        loading = false;
      }
    };
    await load();
  }

  async openDetail(recordId) {
    const generation = ++this.generation;
    this.recordId = recordId;
    this.route(recordId);
    this.root.replaceChildren(h('p.note', {role: 'status'}, t('loading')));
    try {
      const data = await this.auth.api('GET', `${CALLS_PATH}/${encodeURIComponent(recordId)}`);
      if (generation !== this.generation) return;
      const call = data.call ?? data;
      this.renderDetail(call);
    } catch (error) {
      if (generation !== this.generation) return;
      const inaccessible = error.status === 403 || error.status === 404;
      this.root.replaceChildren(notice(t(inaccessible ? 'notFound' : 'failed'),
        inaccessible ? undefined : () => this.openDetail(recordId)));
    }
  }

  renderDetail(call) {
    const linkStatus = h('span.note', {role: 'status'});
    const copy = h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        linkStatus.textContent = t('copied');
      } catch {
        linkStatus.textContent = t('copyFailed');
      }
    }}, t('copy'));
    const heading = h('h2.calls-heading', dateTime(call.started_at));
    const refresh = call.status === 'live' ? h('button.btn.btn-quiet.btn-48',
      {type: 'button', onclick: () => this.openDetail(this.recordId)}, t('refresh')) : null;
    const head = h('section.call-card.stack-12', {'aria-label': t('startFacts')},
      h('div.call-title-row', heading, h('div.row-10', linkStatus, refresh, copy)),
      h('dl.call-facts', fact(t('mode'), modeLabel(call)), fact(t('duration'), clock(call.duration_s)),
        fact(t('turns'), turnCount(call)), fact(t('state'), callState(call)),
        call.audio === 'archived' ? fact(t('audio'), t('archived')) : null),
      h('div.call-flags', flags(call, call.flag_labels ?? this.labels)));
    const coverage = call.archived_only ? 'archivedOnly' : call.audio === 'archived' ? 'audioArchived'
      : call.status === 'live' ? 'liveNotice' : '';
    this.root.replaceChildren(head);
    if (coverage) this.root.append(notice(t(coverage)));
    if (call.archived_only) return;
    const turns = callTurns(call);
    const details = h('section.stack-12', h('h2.calls-heading', t('turnDetails')));
    const turnNodes = turns.map(turn => h('article.call-card.stack-12', h('div.call-title-row',
      h('h3.calls-heading', turn.title), turn.latency == null ? null :
        h('span.note', t('latency', {seconds: Number(turn.latency).toFixed(2)}))),
    h('ol.call-steps', turn.steps.map(step => h('li.call-step', {'data-lane': step.lane, tabindex: '-1'},
      h('div.call-title-row', h('strong', step.label),
        step.start == null ? null : h('span.note.mono', step.end == null ? clock(step.start, true) :
          t('timestamp', {start: clock(step.start, true), end: clock(step.end, true)}))),
      step.body ? h('p', step.body) : null,
      step.detail ? h('details.advanced', {open: true}, h('summary', t('taskResult')), h('p', step.detail)) : null)))));
    const overview = timeline(turns, call.duration_s, (turn, step) => {
      const node = turnNodes[turn]?.querySelectorAll('.call-step')[step];
      node?.scrollIntoView({block: 'center'});
      node?.focus({preventScroll: true});
    });
    if (overview) this.root.append(overview);
    if (turnNodes.length) details.append(...turnNodes);
    else details.append(h('p.note', t('noTurns')));
    this.root.append(details);
  }
}
