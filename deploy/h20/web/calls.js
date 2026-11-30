/*
 * 通话记录与链路: recorded calls, and one call rebuilt hop by hop — who sent what to whom, when. Two modes:
 *   - 'admin' (管理控制台 → 通话): everyone's calls, /admin/calls, with the engineering detail (raw payloads, sources);
 *   - 'mine'  (我的通话, every signed-in account): the caller's own calls, /auth/calls (calls_api.py), which leaves the
 *             engineering detail out on the server; the page shows no user, instance or model columns.
 * Reads only the gateway's calls API (auth_http.py / calls_api.py + call_analysis.py):
 *
 *   GET /admin/calls?since=&until=&user=&mode=&worker=&reason=&flag=&limit=&cursor=
 *     -> {ok, items:[{record_id, name, user_id, mode, agent_kind, worker, tts_line, model, started_at, ended_at,
 *                     duration_s, ready_ms, end_reason, turns, delegations, flags:{key: count}, status
 *                     (ended | live | incomplete | archived), archived_only, traced}],
 *         next_cursor, total, facets:{workers:[{value, count, tts_line}], end_reasons, modes}, archive_error,
 *         flag_labels:{key: label}}
 *   GET /admin/calls/{record_id}  (each open writes a call.view audit row)
 *     -> {ok, call:{...the list fields, t0, coverage:{gateway, model, trace, dsh: {state, reason?}},
 *         events:[{id, t, from, to, type, summary, payload, source:{file, line}, turn, call_id?}],
 *         turns:[{index, opening, t_start, user:{text, kind, t_first, t_final, event, caption, caption_event},
 *                 action, replies:[{t, done, text, reason, for_result, event, done_event}], delegations:[i],
 *                 latency_s, notes:[{flag, label, text, turn, event}]}],
 *         delegations:[{call_id, t, text, context, dsh:{task_text, tools:[{tool, t, duration_s, failed, event}],
 *                        drafts, duration_s, received_event}, status, result, result_t, result_event,
 *                        spoken:{t, text, event}, paired?, model_event, sent_event, updates}],
 *         notes, frames, flag_labels}}
 *
 * ``t`` is seconds since the model's recording started (meta.t0). Payloads arrive already scrubbed; they are shown
 * as text, never as HTML.
 */
import {h, endReason, TTS_LINES, asrLabel} from './admin.js';
import {listTable, stateBlock, twoLine, status as statusDot, dateTime, fullDateTime} from './admin-format.js';
import {icon} from './ui-icons.js';

export const CALLS_API = {
  list: (query = '', mine = false) => ['GET', `${mine ? '/auth/calls' : '/admin/calls'}${query ? `?${query}` : ''}`],
  detail: (id, mine = false) => ['GET', `${mine ? '/auth/calls' : '/admin/calls'}/${encodeURIComponent(id)}`],
};
const PAGE = 50;

export const FLAG_LABELS = {
  dsh_clarify: 'Agent 要求补充', repeat_reply: '重复回复', tool_failed: '工具失败', delegate_timeout: '委派超时',
  long_verbatim: '长结果原样口播', barge_no_yield: '插话未让话', no_reply: '说了话不回复', abnormal_end: '异常结束',
  echo_delegate: '复读委派', progress_delegate: '催问派活', unprompted_reply: '任务中自发回复',
};
export const TIME_RANGES = [['24h', '最近 24 小时'], ['1h', '最近 1 小时'], ['today', '今天'], ['7d', '最近 7 天'],
  ['all', '全部时间']];
export const LANES = [['user', '用户 / 浏览器'], ['gateway', '网关'], ['model', '语音模型'], ['agent', '服务端 Agent'], ['tool', '工具']];
const LANE_INDEX = {user: 0, client: 0, browser: 0, gateway: 1, model: 2, agent: 3, dsh: 3, llm: 3, tool: 4};
export const laneOf = name => LANE_INDEX[name] ?? 1;
const LANE_WORDS = {user: '用户', gateway: '网关', model: '语音模型', agent: 'Agent', dsh: '服务端 Agent', llm: 'Agent 的大模型',
  tool: '工具'};
/** Tool names as people say them; an unknown tool keeps its own name. */
export const TOOL_NAMES = {livecode_weather: '查天气', web_search: '联网搜索', web_fetch: '读取网页', bash: '运行命令',
  read: '读文件', write: '写文件', edit: '改文件', str_replace_editor: '改文件', ls: '列目录', glob: '找文件', grep: '搜索文件内容',
  todo: '待办清单', subagent: '子任务', ask_user: '向你确认', delegate: '交给 Agent'};
export const toolName = tool => TOOL_NAMES[tool] ?? tool ?? '工具';

const TYPE_LABELS = {
  'user.text': '用户说完（模型识别）', caption: '字幕（网关识别）', typed: '用户打字', 'reply.started': '开始回复',
  'reply.done': '回复结束', yield: '让话', tool_call: '工具调用', 'input.text': '注入文本', 'input.read': '模型读入结果',
  'task.update': '任务进度', 'task.received': 'Agent 收到任务', 'task.prompt': 'Agent 交给大模型', 'llm.draft': 'Agent 大模型草稿',
  'tool.call': '调用工具', 'tool.result': '工具返回', 'answer.sent': 'Agent 回传结果', 'session.start': '开始会话',
  'session.ready': '会话就绪', 'session.end': '结束会话', 'session.attach': 'Agent 接入', 'session.detach': 'Agent 离开',
  'session.memories': '记忆', 'confirm.request': '请求确认', 'agent.hello': 'Agent 上线', 'agent.ready': 'Agent 就绪',
};
/** An event's type in words, with the hop deciding a few (a caption relayed to the agent, a result injected). */
export function eventLabel(e) {
  if (e.type === 'user.text' && e.from === 'gateway') return '字幕转发给 Agent';
  if (e.type === 'input.text' && /^result\s/.test(String(e.payload?.payload?.text ?? e.payload?.text ?? e.summary ?? '')))
    return '委派结果';
  if (e.type === 'tool_call' && e.from === 'gateway') return '委派交给 Agent';
  if (e.type === 'tool_call' && e.from === 'model') return '模型发起委派';
  return TYPE_LABELS[e.type] ?? e.type;
}
/** Swimlane filter groups. */
export const EVENT_GROUPS = [['speech', '语音'], ['reply', '回复'], ['delegate', '委派'], ['dsh', 'Agent 内部'],
  ['tool', '工具'], ['relay', '字幕转发'], ['session', '会话']];
export function eventGroup(e) {
  if (e.type === 'user.text' && e.from === 'gateway') return 'relay';
  if (['user.text', 'caption', 'typed'].includes(e.type)) return 'speech';
  if (['reply.started', 'reply.done', 'yield'].includes(e.type)) return 'reply';
  if (['tool.call', 'tool.result'].includes(e.type)) return 'tool';
  if (['task.prompt', 'llm.draft'].includes(e.type)) return 'dsh';
  if (['tool_call', 'input.text', 'task.update', 'task.received', 'answer.sent', 'input.read', 'confirm.request']
    .includes(e.type)) return 'delegate';
  return 'session';
}

const MODE_WORDS = {qa: '语音问答', delegation: 'Agent 委派'};
/** The call's mode in words: a delegation call says which agent it had. */
export function modeLabel(c) {
  if (c.mode !== 'delegation') return MODE_WORDS[c.mode] ?? c.mode ?? '—';
  return c.agent_kind === 'server' ? '服务端 Agent' : c.agent_kind === 'computer' ? '电脑 Agent' : 'Agent 委派';
}
const REPLY_REASONS = {eos: '说完', yield: '让话', interrupted: '被打断', barge: '被打断'};
const RESULT_STATUS = {done: '完成', failed: '失败', error: '出错', cancelled: '已取消', canceled: '已取消'};
export const DSH_REASONS = {
  no_gateway_trace: '这通电话没有逐跳记录，找不到服务端 Agent 这一段。',
  own_computer: '交给的是你自己电脑上的 Agent，服务器上没有它的记录。',
  no_agent: '这通电话没有 Agent 接入。',
  hosted_disabled: '服务端 Agent 没有开启。',
  no_user: '通话缺少账号信息，找不到对应的 Agent 工作区。',
  supervisor_unavailable: '服务端 Agent 的记录暂时读不到，稍后重新打开即可重试。',
  no_workspace: 'Agent 工作区已回收，这一段的记录随之清理。',
  agent_mismatch: '现在的服务端 Agent 和通话时的不是同一个，旧记录读不到。',
  no_trace_file: '当时的服务端 Agent 版本还不记录过程。',
  no_lines: 'Agent 的记录里没有这通电话（可能已被更新的记录覆盖）。',
  not_requested: '没有读取服务端 Agent 的记录。',
};

/** Seconds on the call's clock as m:ss.s. */
export function fmtT(t) {
  if (t == null || !Number.isFinite(Number(t))) return '—';
  const sign = t <= -0.05 ? '-' : '';
  const s = Math.abs(Number(t)) < 0.05 ? 0 : Math.abs(Number(t));
  const m = Math.floor(s / 60);
  return `${sign}${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}
export const fmtSec = s => (s == null ? '—' : `${Math.abs(s) < 10 ? Number(s).toFixed(1) : Math.round(s)} 秒`);
function duration(seconds) {
  if (seconds == null) return '—';
  const s = Math.max(0, Math.round(seconds));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function when(epoch, seconds = true) {
  if (!epoch) return '—';
  const d = new Date(epoch * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}`;
}

/** since/until (epoch seconds) of a time-range preset. */
export function timeRange(preset, now = Date.now()) {
  const s = now / 1000;
  if (preset === '1h') return {since: s - 3600};
  if (preset === '24h') return {since: s - 86400};
  if (preset === '7d') return {since: s - 7 * 86400};
  if (preset === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return {since: d.getTime() / 1000};
  }
  return {};
}
export const DEFAULT_FILTERS = {range: '24h', user: '', mode: '', worker: '', reason: '', flag: ''};
/** The list query string for filters (+ cursor). */
export function callsQuery(filters, cursor, now = Date.now()) {
  const params = new URLSearchParams();
  const {since, until} = timeRange(filters.range, now);
  if (since != null) params.set('since', String(Math.floor(since)));
  if (until != null) params.set('until', String(Math.ceil(until)));
  for (const key of ['user', 'mode', 'worker', 'reason', 'flag']) if (filters[key]) params.set(key, filters[key].trim());
  params.set('limit', String(PAGE));
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}
export const filtersActive = filters => Object.entries(DEFAULT_FILTERS).some(([k, v]) => (filters[k] ?? '') !== v);

const FLAG_ORDER = ['abnormal_end', 'no_reply', 'barge_no_yield', 'delegate_timeout', 'tool_failed', 'unprompted_reply',
  'echo_delegate', 'progress_delegate', 'dsh_clarify', 'long_verbatim', 'repeat_reply'];
/** Problem flags as [{key, label, count}], the ones that hurt the user most first. */
export function flagList(flags, labels = FLAG_LABELS) {
  const rank = key => (FLAG_ORDER.includes(key) ? FLAG_ORDER.indexOf(key) : FLAG_ORDER.length);
  return Object.entries(flags ?? {}).filter(([, n]) => n > 0).sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, count]) => ({key, label: FLAG_LABELS[key] ?? labels[key] ?? key, count}));
}
function flagChip(f, onclick) {
  const content = [icon('triangle-alert'), h('span', f.label), f.count > 1 ? h('span.flag-count', `×${f.count}`) : null];
  return onclick ? h('button.flag-chip', {type: 'button', onclick}, content) : h('span.flag-chip', content);
}
function flagChips(item, labels) {
  if (item.archived_only) return h('span.tag.calls-archived', '只剩归档');
  const flags = flagList(item.flags, labels);
  if (!flags.length) return h('span.calls-none', {'aria-label': '无问题'}, '—');
  const shown = flags.slice(0, 2);
  const rest = flags.slice(2);
  return h('div.flag-chips', {title: flags.map(f => f.label).join('、')}, shown.map(f => flagChip(f)),
    rest.length ? h('span.flag-more', `另 ${rest.length} 项`) : null);
}

/** How a call ended, as a status: normal ends read calm, cut-offs and failures stand out. */
const END_STATES = {client_closed: 'ok', upstream_closed: 'ok', closed: 'ok', idle_timeout: 'idle', max_duration: 'idle',
  daily_limit: 'idle', admin_disconnect: 'warn', revoked: 'warn', busy: 'error', agent_offline: 'warn', agent_busy: 'warn',
  agent_forbidden: 'warn', prompt_test_unavailable: 'error', account_prompt_unavailable: 'error'};
export function callState(item) {
  if (item.status === 'live') return statusDot('ok', '进行中');
  if (item.archived_only && !item.end_reason) return statusDot('idle', '已归档');
  if (!item.end_reason) return statusDot('idle', item.status === 'incomplete' ? '记录不全' : '—');
  return statusDot(END_STATES[item.end_reason] ?? 'warn', endReason(item.end_reason));
}

/** The notices a call needs before its content: missing pieces and why, in words. */
export function coverageNotes(c) {
  const notes = [];
  const cov = c.coverage ?? {};
  if (c.archived_only) {
    notes.push(['warn', '这通电话较早，详细记录已清理，只剩基本信息（模式、开始时间、时长）。需要逐步内容请联系管理员从归档取回。']);
    return notes;
  }
  if (c.audio === 'archived') notes.push(['info', '录音已转入归档存储，这里的文字和链路完整，不含录音。']);
  if (c.status === 'live') notes.push(['warn', '通话还在进行，下面是目前已记录的部分，刷新可看到新的内容。']);
  else if (cov.gateway?.state === 'missing') notes.push(['warn', '缺少这通电话的结束记录：账号、结束原因等信息不全。']);
  if (cov.model?.state === 'missing') notes.push(['warn', '缺少语音模型的事件记录：说的话和回复只能从字幕推断。']);
  if (cov.trace?.state === 'missing') notes.push(['warn', '这通电话没有逐跳记录（11 月 19 日 17:30 之后的通话才有）：' +
    '交给 Agent 的过程按模型事件推断，结果与哪次委派对应可能不准。']);
  if (c.mode === 'delegation' && cov.dsh?.state === 'missing')
    notes.push(['warn', `服务端 Agent 这一段没有记录：${DSH_REASONS[cov.dsh.reason] ?? '原因未知。'}`]);
  if (cov.dsh?.truncated) notes.push(['warn', '服务端 Agent 的记录太长，只显示了前面一部分。']);
  for (const n of c.notes ?? []) if (!n.flag) notes.push(['warn', `${n.label}：${n.text}`]);
  return notes;
}

const short = (text, n = 80) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
function sourceText(source) {
  if (!source) return '';
  const file = String(source.file ?? '');
  const line = source.line;
  if (typeof line === 'number') return `${file.replace(/^dsh:/, 'Agent 工作区 ')} 第 ${line} 行`;
  return `${file} · ${line}`;
}

/** The four lanes of 链路总览, in the order a request travels. */
export const TIMELINE_LANES = [['user', '你'], ['model', '语音模型'], ['agent', '服务端 Agent'], ['tool', '工具']];

/** A call's steps on one time axis: [{lane, t0, t1, label, kind, event, failed}] (seconds since the call began). */
export function timelineItems(call) {
  const items = [];
  const end = Number(call.duration_s) || null;
  const add = (lane, t0, t1, label, extra = {}) => {
    if (t0 == null || !Number.isFinite(Number(t0))) return;
    const a = Number(t0);
    const b = t1 != null && Number.isFinite(Number(t1)) && Number(t1) >= a ? Number(t1) : a;
    items.push({lane, t0: a, t1: b, label: String(label ?? '').replace(/\s+/g, ' ').trim(), ...extra});
  };
  for (const turn of call.turns ?? []) {
    const u = turn.user;
    if (u) add('user', u.t_first ?? u.t_final, u.t_final, u.caption || u.text, {kind: 'user', event: u.caption_event ?? u.event});
    for (const reply of turn.replies ?? [])
      add('model', reply.t, reply.done, reply.text, {kind: reply.for_result ? 'result' : 'model', event: reply.done_event ?? reply.event});
  }
  for (const d of call.delegations ?? []) {
    const start = d.dsh?.received_t ?? d.t;
    const failed = d.result == null || ['failed', 'error'].includes(d.status);
    const stop = d.result_t ?? (failed ? end : null);
    add('agent', start, stop, taskText(d.dsh?.task_text ?? d.text), {kind: 'agent', event: d.sent_event ?? d.model_event, failed,
      note: d.result_t == null ? '没有收到结果' : null});
    for (const tool of d.dsh?.tools ?? [])
      add('tool', tool.t, tool.duration_s != null ? tool.t + tool.duration_s : null, toolName(tool.tool),
        {kind: 'tool', event: tool.event, failed: Boolean(tool.failed) || tool.duration_s == null});
  }
  return items.sort((a, b) => a.t0 - b.t0);
}

/** Tick spacing (seconds) for an axis of `span` seconds with about `count` ticks. */
export function tickStep(span, count = 8) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];
  return steps.find(step => span / step <= count) ?? 1800;
}

/** The task as handed to the Agent, without the quoted call history the gateway appends (shown separately). */
export function taskText(text) {
  return String(text ?? '').split(/\n+\s*Current call history \(/)[0].trim();
}

/** An event's text for people: tool names in words, no placeholder values. */
export function readableSummary(e) {
  const text = String(e?.summary ?? '').trim();
  if (!text || ['null', 'None', 'undefined', '{}', '[]'].includes(text)) return '';
  if (['tool.call', 'tool.result'].includes(e.type)) return text.replace(/^[A-Za-z_][\w.-]*/, name => toolName(name));
  if (e.type === 'tool_call') return text.replace(/^delegate\s+/, '');
  return text;
}

export class CallsView {
  /**
   * admin: the host ({call(entry), nameOf?(id), loadNames?(), ui.toast}); mine: the caller's own calls (/auth/calls);
   * route(recordId | null): the page's address follows the open call (shareable link), null for the list.
   */
  constructor(admin, panel, {mine = false, route} = {}) {
    this.admin = admin;
    this.panel = panel;
    this.mine = mine;
    this.route = route;
    this.filters = {...DEFAULT_FILTERS};
    this.generation = 0;
    this.view = 'turns';
    this.lane = {zoom: 0, hidden: new Set()};
    this.narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 759px)') : null;
    this.onKey = event => {
      if (event.key === 'Escape' && this.drawerOpen) this.closeDrawer();
    };
  }

  /** recordId: open that call (a shared link); otherwise the list (or the call that was open). user: list one account. */
  open(recordId, {user} = {}) {
    if (recordId) return this.openDetail(recordId);
    if (user !== undefined) {
      this.filters = {...DEFAULT_FILTERS, user, range: 'all'};
      this.detailId = undefined;
    }
    if (this.detailId) return this.openDetail(this.detailId);
    this.renderList();
  }

  close() {
    this.generation++;
    this.detailId = undefined;
    document.removeEventListener('keydown', this.onKey);
  }

  current(generation) {
    return generation === this.generation && !this.panel.hidden;
  }

  // ------------------------------------------------------------------ list
  renderList() {
    const generation = ++this.generation;
    this.detailId = undefined;
    document.removeEventListener('keydown', this.onKey);
    const f = this.filters;
    const select = (id, label, key, options) => {
      const el = h('select.adm-input', {id, 'aria-label': label, onchange: () => {
        f[key] = el.value;
        this.renderList();
      }}, options.map(([value, text]) => h('option', {value}, text)));
      el.value = f[key];
      return h('label.ap-filter', {'data-active': f[key] && f[key] !== DEFAULT_FILTERS[key] ? 'true' : undefined},
        h('span.ap-filter-label', label), el);
    };
    const facetsBox = h('span.calls-filters-dyn');
    const userInput = h('input.adm-input.ap-search', {type: 'search', id: 'callsUser', placeholder: '用户名或 ID',
      'aria-label': '用户', value: f.user, enterkeyhint: 'search', onkeydown: event => {
        if (event.key === 'Enter') {
          f.user = userInput.value.trim();
          this.renderList();
        }
      }, onchange: () => {
        if (userInput.value.trim() !== f.user) {
          f.user = userInput.value.trim();
          this.renderList();
        }
      }});
    const clear = h('button.adm-btn.adm-btn-text.calls-clear', {type: 'button', hidden: !filtersActive(f), onclick: () => this.clearFilters()},
      '清除筛选');
    const flagOptions = [['', '全部'], ['any', '有问题的'], ...Object.entries(FLAG_LABELS)];
    const filters = h('div.ap-filters.calls-filters', {role: 'group', 'aria-label': '筛选通话'},
      select('callsRange', '时间', 'range', TIME_RANGES),
      this.mine ? null : userInput,
      select('callsMode', '模式', 'mode', [['', '全部'], ['qa', '语音问答'], ['delegation', 'Agent 委派']]),
      this.mine ? null : facetsBox,
      select('callsFlag', '问题', 'flag', flagOptions),
      clear);
    const refresh = h('button.adm-btn.adm-btn-default', {type: 'button', onclick: () => this.renderList()}, '刷新');
    const count = h('span.ap-pager-info', {role: 'status'});
    const more = h('button.adm-btn.adm-btn-default', {type: 'button', hidden: true}, '加载更多');
    const status = h('div.calls-status');
    const tableBox = h('div');
    const archiveNote = h('p.ap-hint', {hidden: true});
    const head = this.mine ? h('div.stack-4', h('h2.admin-h2', '我的通话'), h('p.note.calls-hint',
      '你的每一通电话都在这里。点开一通，能看到你说了什么、语音模型怎么回应、交给 Agent 做了什么、用了哪些工具、最后怎么回答，以及每一步用了多久。')) : null;
    this.panel.replaceChildren(h('div.ap-list.calls-list', head,
      h('div.ap-toolbar', h('div.ap-toolbar-left', filters), this.mine ? h('div.ap-toolbar-right', refresh) : null),
      status, tableBox, h('nav.ap-pager', {'aria-label': '翻页'}, count, h('span.ap-pager-btns', more)), archiveNote,
      h('p.ap-hint', this.mine ? '只有你自己能看到这些记录。链接可以发给管理员帮你排查。'
        : '包含所有账号的通话，不含录音本身。打开某通电话的详情会记入审计。')));

    const items = [];
    let labels = FLAG_LABELS;
    const draw = state => tableBox.replaceChildren(this.table(items, labels, state));
    let cursor = null;
    let loading = false;
    const load = async (first) => {
      if (loading) return;
      loading = true;
      more.disabled = true;
      if (first) draw({loading: true});
      let data;
      try {
        await this.admin.loadNames?.();
        data = await this.admin.call(CALLS_API.list(callsQuery(this.mine ? {...f, user: ''} : f, cursor), this.mine));
      } catch (error) {
        loading = false;
        if (!this.current(generation)) return;
        more.disabled = false;
        if (first) tableBox.replaceChildren();
        const text = error.status === 404 ? '这台服务没有开启通话记录。'
          : error.status === 403 ? (this.mine ? '请用账号登录后查看，访问密钥不能查看通话记录。' : '没有管理员权限。')
            : error.kind === 'network' ? '网络连接失败，请检查网络后重试。' : '通话列表读取失败，请重试。';
        status.replaceChildren(h('div.notice', {'data-level': 'error', role: 'alert'}, text,
          error.status === 404 || error.status === 403 ? null
            : h('button.text-action.notice-action', {type: 'button', onclick: () => load(first)}, '重试')));
        return;
      }
      loading = false;
      if (!this.current(generation)) return;
      status.replaceChildren();
      this.admin.markUpdated?.();
      if (first && !this.mine) this.renderFacets(facetsBox, data.facets ?? {});
      labels = data.flag_labels ?? FLAG_LABELS;
      items.push(...(data.items ?? []));
      cursor = data.next_cursor ?? null;
      more.hidden = !cursor;
      more.disabled = false;
      count.textContent = data.total != null ? `共 ${data.total} 通${cursor ? `，已显示 ${items.length} 通` : ''}` : `已显示 ${items.length} 通`;
      if (!items.length) {
        tableBox.replaceChildren();
        status.replaceChildren(h('div.ap-table-card', stateBlock({
          title: filtersActive(f) ? '没有符合条件的通话' : '这段时间没有通话',
          body: filtersActive(f) ? '换个条件，或清除筛选看全部。' : this.mine ? '打一通电话后会出现在这里；更早的通话可以把时间换成「全部时间」。'
            : '有人通话后会出现在这里；更早的通话可以把时间换成「全部时间」。',
          action: filtersActive(f) ? h('button.adm-btn.adm-btn-default.calls-empty-clear', {type: 'button', onclick: () => this.clearFilters()},
            '清除筛选') : null})));
      } else draw(null);
      archiveNote.hidden = !data.archive_error;
      archiveNote.textContent = data.archive_error ? '归档索引暂时读不到，已清理的旧通话没有列出。' : '';
    };
    more.addEventListener('click', () => load(false));
    load(true);
  }

  clearFilters() {
    this.filters = {...DEFAULT_FILTERS};
    this.renderList();
  }

  renderFacets(box, facets) {
    const f = this.filters;
    const make = (id, label, key, options) => {
      if (f[key] && !options.some(([value]) => value === f[key])) options.push([f[key], f[key]]);
      const el = h('select.adm-input', {id, 'aria-label': label, onchange: () => {
        f[key] = el.value;
        this.renderList();
      }}, options.map(([value, text]) => h('option', {value}, text)));
      el.value = f[key];
      return h('label.ap-filter', {'data-active': f[key] ? 'true' : undefined}, h('span.ap-filter-label', label), el);
    };
    const workers = (facets.workers ?? []).map(w => [w.value, [String(w.value).replace(/^127\.0\.0\.1:/, '实例 '),
      TTS_LINES[w.tts_line] ?? w.tts_line].filter(Boolean).join(' · ')]);
    const reasons = (facets.end_reasons ?? []).map(r => [r.value, endReason(r.value)]);
    box.replaceChildren(make('callsWorker', '实例', 'worker', [['', '全部'], ...workers]),
      make('callsReason', '结束', 'reason', [['', '全部'], ...reasons]));
  }

  /** The list as a table; admin rows carry the user and the instance, 我的通话 rows only the call. */
  table(items, labels, state) {
    const name = item => item.name ?? (item.user_id ? this.admin.nameOf?.(item.user_id) ?? item.user_id
      : item.status === 'live' ? '（结束后可知）' : '（未知用户）');
    const open = item => this.openDetail(item.record_id);
    const columns = [
      this.mine ? null : {key: 'user', title: '用户', primary: true, render: item => twoLine(name(item),
        item.user_id && item.user_id !== name(item) ? item.user_id : null, {mono: true})},
      {key: 'start', title: '开始时间', width: '116px', primary: this.mine, render: item => h('span.ap-num',
        {title: fullDateTime(item.started_at)}, dateTime(item.started_at))},
      {key: 'mode', title: '模式', width: '112px', render: item => modeLabel(item)},
      {key: 'dur', title: '时长', width: '72px', render: item => h('span.ap-num', duration(item.duration_s))},
      {key: 'turns', title: '回合 / 委派', width: '92px', render: item => h('span.ap-num',
        item.archived_only ? '—' : `${item.turns ?? 0} / ${item.delegations ?? 0}`)},
      {key: 'end', title: '结束', width: '128px', render: item => callState(item)},
      {key: 'flags', title: '问题', render: item => flagChips(item, labels)},
      this.mine ? {key: 'line', title: '语音线路', width: '104px', render: item => TTS_LINES[item.tts_line] ?? '—'}
        : {key: 'worker', title: '实例 · 线路', width: '116px', render: item => twoLine(
          String(item.worker ?? '').replace(/^127\.0\.0\.1:/, '') || '—', TTS_LINES[item.tts_line] ?? item.tts_line)},
      {key: 'act', title: '操作', width: '72px', actions: true, render: item => h('button.adm-btn.adm-btn-text.calls-open', {type: 'button',
        'aria-label': this.mine ? `查看 ${when(item.started_at)} 的通话` : `查看 ${name(item)} ${when(item.started_at)} 的通话`,
        onclick: () => open(item)}, '详情')},
    ].filter(Boolean);
    return listTable({label: this.mine ? '我的通话' : '通话列表', className: 'calls-table', rows: items, rowKey: item => item.record_id,
      state, onRowClick: open, rowAttrs: item => ({class: 'calls-row', 'data-record': item.record_id}), columns});
  }

  // ------------------------------------------------------------------ detail
  async openDetail(recordId) {
    const generation = ++this.generation;
    this.detailId = recordId;
    this.selected = undefined;
    this.route?.(recordId);
    const back = h('button.ap-crumb-link.transcript-back', {type: 'button', 'aria-label': '返回通话列表', onclick: () => {
      this.route?.(null);
      this.renderList();
    }}, h('span', {'aria-hidden': 'true'}, '‹ '), this.mine ? '我的通话' : '通话列表');
    this.crumb = h('span.ap-crumb-current', '');
    const content = h('div.call-content', {'aria-busy': 'true'},
      h('div.call-head.call-skel', h('span.skel-bar.w40'), h('span.skel-bar.w70'), h('span.skel-bar.w55')),
      h('div.call-skel-block', Array.from({length: 4}, () => h('span.skel-bar'))));
    this.panel.replaceChildren(h('div.call-view', h('nav.ap-crumbs', {'aria-label': '位置'}, back,
      h('span.ap-crumb-sep', {'aria-hidden': 'true'}, '/'), this.crumb), content));
    back.focus();
    let data;
    try {
      data = await this.admin.call(CALLS_API.detail(recordId, this.mine));
    } catch (error) {
      if (!this.current(generation)) return;
      const text = error.status === 404 ? (this.mine ? '找不到这通电话：它不存在，或者不是你的通话。' : '找不到这通电话：本机记录和归档索引里都没有它。')
        : error.kind === 'network' ? '网络连接失败，请检查网络后重试。' : '读取失败，请重试。';
      content.removeAttribute('aria-busy');
      content.replaceChildren(h('div.notice', {'data-level': 'error', role: 'alert'}, text,
        error.status === 404 ? null : h('button.text-action.notice-action', {type: 'button',
          onclick: () => this.openDetail(recordId)}, '重试')));
      return;
    }
    if (!this.current(generation)) return;
    const call = data.call ?? data;
    this.call = call;
    content.removeAttribute('aria-busy');
    content.replaceChildren(...this.detailParts(call));
    document.addEventListener('keydown', this.onKey);
  }

  detailParts(call) {
    const labels = call.flag_labels ?? FLAG_LABELS;
    const name = call.name ?? this.admin.nameOf?.(call.user_id) ?? call.user_id ?? '—';
    const count = (value, keep = () => true) => (Array.isArray(value) ? value.filter(keep).length : value ?? 0);
    const fact = (label, value, mono = false) => h('div.call-fact', h('dt', label), h(mono ? 'dd.mono' : 'dd', value ?? '—'));
    const line = TTS_LINES[call.tts_line] ?? call.tts_line;
    const requested = call.tts_requested && call.tts_requested !== call.tts_line
      ? `（要求 ${TTS_LINES[call.tts_requested] ?? call.tts_requested}）` : '';
    const flags = flagList(call.flags, labels);
    const ended = call.status === 'live' ? '进行中' : call.end_reason ? endReason(call.end_reason) : '—';
    const turns = call.archived_only ? '—' : `${count(call.turns, t => !t.opening)} / ${count(call.delegations)}`;
    const title = this.mine ? `${when(call.started_at)} 的通话` : name;
    if (this.crumb) this.crumb.textContent = this.mine ? title : `${name} · ${when(call.started_at, false)}`;
    const recording = call.status === 'live' ? '录制中' : call.audio === 'archived' || call.archived_only ? '已归档' : this.mine ? '已保存' : '在本机';
    const copied = h('span.ap-hint', {role: 'status'});
    const copy = h('button.adm-btn.adm-btn-default', {type: 'button', onclick: async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        copied.textContent = '链接已复制';
      } catch {
        copied.textContent = '无法自动复制，请从地址栏复制';
      }
    }}, '复制链接');
    const head = h('section.call-head', {'aria-label': '通话概要'},
      h('div.call-title-row', h('div.call-title', h('h2.admin-h2', title), callState(call),
        this.mine ? null : h('span.ap-hint.ap-num', fullDateTime(call.started_at))), h('div.call-title-tools', copied, copy)),
      h('dl.call-facts', this.mine ? [
        fact('模式', modeLabel(call)), fact('时长', duration(call.duration_s), true), fact('回合 / 委派', turns, true), fact('结束', ended),
        fact('语音线路', line ? `${line}${requested}` : '—'), fact('语音识别', asrLabel(call.asr)), fact('录音', recording)] : [
        fact('模式', modeLabel(call)), fact('时长', duration(call.duration_s), true), fact('回合 / 委派', turns, true), fact('结束', ended),
        fact('就绪', call.ready_ms != null ? `${call.ready_ms} ms` : '—', true), fact('录音', recording),
        fact('实例', call.worker, true), fact('语音线路', line ? `${line}${requested}` : '—'), fact('语音识别', asrLabel(call.asr)),
        fact('模型', call.model, true), fact('通话编号', call.record_id, true)]),
      flags.length ? h('div.call-flag-row', h('span.ap-label', `问题 ${flags.length} 项`), h('div.flag-chips.call-flags', {'aria-label': '问题'},
        flags.map(f => flagChip(f, () => this.jumpToFlag(f.key))))) : h('p.note', call.archived_only ? '' : '没有发现问题标记。'));
    const notices = coverageNotes(call).map(([level, text]) => h('div.notice', {'data-level': level}, text));
    if (call.archived_only) return [head, ...notices];
    if (!call.events?.length) return [head, ...notices, h('div.admin-empty', h('div.admin-empty-title', '这通电话还没有任何内容'),
      h('p.note', '模型和网关都还没有写下事件。'))];
    this.main = h('div.call-main');
    this.panelBox = h('aside.call-panel', {'aria-label': '明细', tabindex: '-1'});
    this.switch = h('div.segmented.call-switch', {role: 'group', 'aria-label': '视图', hidden: this.mine},
      [['turns', '回合视图'], ['lanes', '逐跳消息']].map(([id, label]) => h('button', {type: 'button', 'data-view': id,
        'aria-pressed': String(this.view === id), onclick: () => this.setView(id)}, label)));
    this.renderPanel();
    this.setView(this.isNarrow() || this.mine ? 'turns' : this.view, true);
    return [head, ...notices, this.timeline(call),
      h('div.call-toolbar', this.mine ? h('h3.call-section-title', '逐回合详情') : this.switch,
        h('span.note', '时间从通话开始算起（分:秒）。')),
      h('div.call-body', this.main, this.panelBox)];
  }

  isNarrow() {
    return Boolean(this.narrow?.matches);
  }

  setView(view, initial = false) {
    if (view === 'lanes' && (this.isNarrow() || this.mine)) view = 'turns';
    if (!initial) this.view = view;
    for (const b of this.switch.children) b.setAttribute('aria-pressed', String(b.dataset.view === view));
    this.main.replaceChildren(view === 'lanes' ? this.lanes() : this.turnsView());
    this.main.parentElement?.setAttribute('data-view', view);
    this.markSelected();
  }

  jumpToFlag(key) {
    const note = (this.call.notes ?? []).find(n => n.flag === key);
    if (note?.event != null) this.select(note.event, true);
    else if (note?.turn != null) this.main.querySelector(`[data-turn="${note.turn}"]`)?.scrollIntoView?.({block: 'start'});
  }

  // ------------------------------------------------------------------ 链路总览
  timeline(call) {
    const items = timelineItems(call);
    this.timelineBox = undefined;
    if (!items.length) return null;
    const end = Math.max(Number(call.duration_s) || 0, ...items.map(item => item.t1), 1);
    const ZOOMS = [1, 2, 4, 8];
    let zoom = 0;
    const lanes = TIMELINE_LANES.filter(([id]) => id === 'user' || id === 'model' || items.some(item => item.lane === id));
    const canvas = h('div.tl-canvas');
    const scroller = h('div.tl-scroll', {tabindex: 0, role: 'group', 'aria-label': '链路时间轴，可左右滚动'}, canvas);
    const pct = t => `${(t / end) * 100}%`;
    const draw = () => {
      canvas.style.width = `${ZOOMS[zoom] * 100}%`;
      const step = tickStep(end / ZOOMS[zoom]);
      const ticks = [];
      for (let t = 0; t <= end + 0.001; t += step) ticks.push(h('span.tl-tick', {style: `left: ${pct(t)}`}, fmtT(t).replace(/\.0$/, '')));
      canvas.replaceChildren(h('div.tl-axis', {'aria-hidden': 'true'}, ticks),
        ...lanes.map(([id]) => h('div.tl-lane', {'data-lane': id},
          items.filter(item => item.lane === id).map(item => {
            const took = item.t1 - item.t0;
            const label = `${item.label || '—'}${item.note ? `（${item.note}）` : ''}`;
            return h('button.tl-block', {type: 'button', 'data-kind': item.kind, 'data-failed': item.failed ? 'true' : undefined,
              'data-event': item.event ?? undefined, disabled: item.event == null,
              style: `left: ${pct(item.t0)}; width: max(8px, ${pct(took)})`,
              title: `${label}\n${fmtT(item.t0)} → ${fmtT(item.t1)}${took >= 0.05 ? `，用时 ${fmtSec(took)}` : ''}`,
              'aria-label': `${TIMELINE_LANES.find(l => l[0] === id)[1]}：${label}，${fmtT(item.t0)} 开始${took >= 0.05 ? `，用时 ${fmtSec(took)}` : ''}`,
              onclick: () => this.select(item.event)}, h('span', label));
          }))));
      zoomOut.disabled = zoom === 0;
      zoomIn.disabled = zoom === ZOOMS.length - 1;
      zoomText.textContent = zoom === 0 ? '整通' : `放大 ${ZOOMS[zoom]} 倍`;
      this.markSelected();
    };
    const zoomOut = h('button.pill-btn', {type: 'button', 'aria-label': '缩小', onclick: () => { zoom = Math.max(0, zoom - 1); draw(); }}, '−');
    const zoomIn = h('button.pill-btn', {type: 'button', 'aria-label': '放大', onclick: () => { zoom = Math.min(ZOOMS.length - 1, zoom + 1); draw(); }}, '+');
    const zoomText = h('span.note.tl-zoom-text', {role: 'status'});
    const delegated = (call.delegations ?? []).length;
    const tools = items.filter(item => item.lane === 'tool').length;
    const summary = [`${count(call.turns)} 个回合`, delegated ? `${delegated} 次交给 Agent` : '没有交给 Agent',
      tools ? `用了 ${tools} 次工具` : null].filter(Boolean).join(' · ');
    const box = h('section.tl', {'aria-label': '链路总览'},
      h('div.tl-head', h('div.stack-4', h('h3.call-section-title', '链路总览'), h('p.note', summary)),
        h('div.lane-zoom', {role: 'group', 'aria-label': '缩放'}, zoomOut, zoomText, zoomIn)),
      h('div.tl-board', h('div.tl-names', h('span.tl-axis-name', '时间'), lanes.map(([id, name]) => h('span.tl-name', {'data-lane': id}, name))),
        scroller),
      h('p.note.tl-legend', '每一块是一步，宽度就是用时；红色表示失败或没有结果。点任一块查看完整内容。'));
    this.timelineBox = box;
    draw();
    return box;

    function count(value) {
      return Array.isArray(value) ? value.filter(turn => !turn.opening).length : 0;
    }
  }

  // ------------------------------------------------------------------ 回合视图
  turnsView() {
    const call = this.call;
    const delegations = call.delegations ?? [];
    const box = h('div.turns');
    const turns = call.turns ?? [];
    if (!turns.length) box.append(h('div.admin-empty', h('div.admin-empty-title', '没有识别到用户说的话'),
      h('p.note', '可以切到「泳道视图」看全部事件。')));
    for (const turn of turns) {
      const steps = h('ol.turn-steps');
      const step = (label, text, {sub, time, event, kind = '', more, also = []} = {}) => {
        const others = also.filter(id => id != null && id !== event);
        const main = h('button.step-main', {type: 'button', 'data-event': event ?? undefined,
          'data-also': others.length ? others.join(' ') : undefined, disabled: event == null,
          onclick: () => this.select(event)},
        h('span.step-label', label), h('span.step-text', text || '—'), sub ? h('span.step-sub', sub) : null,
        h('span.step-time.mono', time ?? ''));
        steps.append(h(`li.step${kind ? `.step-${kind}` : ''}`, main, more ?? null));
      };
      const u = turn.user;
      if (u) {
        const heard = u.caption && u.text && u.caption.replace(/[\s,，。.?？!！]/g, '') !== u.text.replace(/[\s,，。.?？!！]/g, '')
          ? `模型听到：${u.text}` : null;
        step(u.kind === 'typed' ? '用户打字' : '用户说', u.caption || u.text, {sub: heard,
          time: `${fmtT(u.t_first)} → ${fmtT(u.t_final)}`, event: u.caption_event ?? u.event, also: [u.event], kind: 'user'});
      }
      const own = (turn.replies ?? []).filter(r => !r.for_result);
      for (const r of own) {
        const latency = u && r.t != null ? r.t - u.t_final : null;
        const lead = latency == null ? null : latency < 0 ? `用户说完前 ${fmtSec(-latency)} 已开口` : `说完后 ${fmtSec(latency)} 开口`;
        step('模型动作', r.text, {sub: ['直接回复', REPLY_REASONS[r.reason] ? `以「${REPLY_REASONS[r.reason]}」结束` : null,
          lead].filter(Boolean).join(' · '), time: `${fmtT(r.t)} → ${fmtT(r.done)}`, event: r.done_event ?? r.event,
        also: [r.event], kind: 'model'});
      }
      for (const index of turn.delegations ?? []) {
        const d = delegations[index];
        if (!d) continue;
        const latency = u && d.t != null ? d.t - u.t_final : null;
        step('模型动作', d.text, {sub: ['交给服务端 Agent', this.mine ? null : d.call_id ? `编号 ${d.call_id}` : '按顺序推断',
          latency == null ? null : latency < 0 ? `用户说完前 ${fmtSec(-latency)}` : `说完后 ${fmtSec(latency)}`].filter(Boolean).join(' · '),
        time: fmtT(d.t), event: d.model_event ?? d.sent_event, also: [d.sent_event], kind: 'model'});
        const ctx = d.context?.turns ?? [];
        step('交给 Agent', taskText(d.dsh?.task_text ?? d.text), {sub: d.sent_event == null ? '没有逐跳记录，只知道语音模型发出的文字'
          : `附带上下文 ${ctx.length} 句${d.context?.dropped ? `（另有 ${d.context.dropped} 句超出上限没带）` : ''}`,
        time: fmtT(d.dsh?.received_t ?? d.t), event: d.sent_event ?? d.dsh?.received_event, kind: 'dsh',
        more: ctx.length ? h('details.step-more', h('summary', `看附带的 ${ctx.length} 句上下文`),
          h('ol.ctx-list', ctx.map(c => h('li', h('span.ctx-role', c.role === 'user' ? '用户' : '助手'), h('span', c.text ?? ''))))) : null});
        if (d.dsh) {
          const tools = d.dsh.tools.map(t => `${toolName(t.tool)} ${t.duration_s != null ? fmtSec(t.duration_s) : '没有返回'}${t.failed ? '（失败）' : ''}`);
          step('Agent 过程', tools.length ? tools.join('；') : '没有调用工具，直接回答', {sub: [`大模型思考 ${d.dsh.drafts} 次`,
            d.dsh.duration_s != null ? `共 ${fmtSec(d.dsh.duration_s)}` : null].filter(Boolean).join(' · '),
          time: fmtT(d.dsh.received_t), event: d.dsh.prompt_event ?? d.dsh.received_event, also: d.dsh.events, kind: 'dsh'});
        } else {
          const reason = call.coverage?.dsh?.state === 'missing' ? DSH_REASONS[call.coverage.dsh.reason] : null;
          step('Agent 过程', '无记录', {sub: reason ?? '这次委派没有服务端 Agent 的记录。', kind: 'dsh'});
        }
        if (d.result != null || d.status) {
          step('结果', d.result || '（空）', {sub: [RESULT_STATUS[d.status] ?? d.status, d.result_t != null && d.t != null
            ? `委派后 ${fmtSec(d.result_t - d.t)}` : null, d.paired === 'inferred' ? '对应关系按时间推断' : null].filter(Boolean).join(' · '),
          time: fmtT(d.result_t), event: d.result_event, also: [d.injected_event, ...(d.updates ?? []).map(x => x.event)],
          kind: 'result'});
        } else {
          step('结果', '没有收到结果', {sub: '通话结束前 Agent 没有回传结果', event: d.sent_event ?? d.model_event, kind: 'result'});
        }
        if (d.spoken) step('口播', d.spoken.text, {sub: d.result_t != null ? `结果到达后 ${fmtSec(d.spoken.t - (d.result_t ?? d.spoken.t))} 开口` : null,
          time: `${fmtT(d.spoken.t)} → ${fmtT(d.spoken.done)}`, event: d.spoken.event, kind: 'model'});
        else if (d.result != null) step('口播', '结果到达后没有找到对应的口播', {kind: 'model', event: d.result_event});
      }
      for (const r of (turn.replies ?? []).filter(x => x.for_result)) {
        const origin = delegations.find(d => d.spoken?.event === r.event);
        if (origin && origin.turn === turn.index) continue; // already shown as that delegation's 口播
        step('口播结果', r.text, {sub: origin?.turn != null ? `第 ${origin.turn} 回合委派的结果` : '委派结果',
          time: `${fmtT(r.t)} → ${fmtT(r.done)}`, event: r.done_event ?? r.event, also: [r.event], kind: 'model'});
      }
      if (!u && !own.length && !(turn.delegations ?? []).length) continue;
      if (u && !own.length && !(turn.delegations ?? []).length) step('模型动作', '没有回应', {kind: 'model'});
      const notes = turn.notes ?? [];
      const title = turn.opening ? '开场' : `第 ${turn.index} 回合`;
      box.append(h('section.turn', {'data-turn': turn.index, 'aria-label': title},
        h('div.turn-head', h('h3.turn-title', title), h('span.mono.note', fmtT(turn.t_start)),
          notes.length ? h('div.flag-chips', notes.filter(n => n.flag).map(n => flagChip({label: n.label, count: 1},
            n.event != null ? () => this.select(n.event, true) : null))) : null),
        notes.filter(n => n.flag).length ? h('ul.turn-notes', notes.filter(n => n.flag).map(n => h('li', `${n.label}：${n.text}`))) : null,
        steps));
    }
    return box;
  }

  // ------------------------------------------------------------------ 泳道视图
  lanes() {
    const call = this.call;
    const events = call.events ?? [];
    const wrap = h('div.lanes-view');
    const groups = h('div.chips.chips-sm.lane-filters', {role: 'group', 'aria-label': '按类型筛选'},
      EVENT_GROUPS.map(([id, label]) => {
        const n = events.filter(e => eventGroup(e) === id).length;
        if (!n) return null;
        return h('button.chip', {type: 'button', 'aria-pressed': String(!this.lane.hidden.has(id)), onclick: () => {
          if (this.lane.hidden.has(id)) this.lane.hidden.delete(id);
          else this.lane.hidden.add(id);
          this.setView('lanes');
        }}, `${label} ${n}`);
      }));
    const ZOOMS = [0, 8, 20, 50];
    const zoomText = this.lane.zoom === 0 ? '紧凑排列' : `按时间间隔：${ZOOMS[this.lane.zoom]} 像素 / 秒`;
    const zoom = h('div.lane-zoom', {role: 'group', 'aria-label': '缩放'},
      h('button.pill-btn', {type: 'button', 'aria-label': '缩小', disabled: this.lane.zoom === 0,
        onclick: () => { this.lane.zoom = Math.max(0, this.lane.zoom - 1); this.setView('lanes'); }}, '−'),
      h('span.note', zoomText),
      h('button.pill-btn', {type: 'button', 'aria-label': '放大', disabled: this.lane.zoom === ZOOMS.length - 1,
        onclick: () => { this.lane.zoom = Math.min(ZOOMS.length - 1, this.lane.zoom + 1); this.setView('lanes'); }}, '+'));
    const visible = events.filter(e => !this.lane.hidden.has(eventGroup(e)));
    const hidden = events.length - visible.length;
    const agentLabel = call.agent_kind === 'computer' ? '电脑 Agent' : '服务端 Agent';
    const head = h('div.lane-head', {'aria-hidden': 'true'}, h('span.lane-gutter', '时间'),
      LANES.map(([id, label]) => h('span.lane-name', id === 'agent' ? agentLabel : label)));
    const rows = h('div.lane-rows', {role: 'list', 'aria-label': '消息'});
    const scale = ZOOMS[this.lane.zoom];
    let last = null;
    for (const e of visible) {
      const from = laneOf(e.from);
      const to = laneOf(e.to);
      const gap = last == null || e.t == null || !scale ? 0 : Math.min(160, Math.max(0, (e.t - last) * scale));
      last = e.t ?? last;
      const lo = Math.min(from, to);
      const span = Math.abs(to - from);
      const label = `${eventLabel(e)}${e.summary ? `：${short(e.summary, 48)}` : ''}`;
      // the label starts where the message starts and may run past a short arrow to the board's edge
      const side = !span && lo >= 3 ? 'left' : 'right';
      const arrow = [span ? h('span.lane-arrow', {'data-dir': to > from ? 'right' : 'left', style: `--lo: ${lo}; --span: ${span}`})
        : h('span.lane-self', {style: `--lo: ${lo}`}),
      h('span.lane-label', {'data-side': side, style: `--lo: ${lo}`}, label)];
      rows.append(h('div', {role: 'listitem', style: gap ? `margin-top: ${Math.round(gap)}px` : undefined},
        h('button.lane-row', {type: 'button', 'data-event': e.id, 'data-group': eventGroup(e),
          'aria-label': `${fmtT(e.t)} ${LANE_WORDS[e.from] ?? e.from} 到 ${LANE_WORDS[e.to] ?? e.to}，${label}`,
          onclick: () => this.select(e.id)},
        h('span.lane-gutter.mono', fmtT(e.t)), h('span.lane-track', arrow))));
    }
    if (!visible.length) rows.append(h('p.note.lane-empty', '所有类型都被隐藏了，点上面的类型重新显示。'));
    wrap.append(h('div.lane-tools', groups, zoom),
      hidden ? h('p.note', `已隐藏 ${hidden} 条（${[...this.lane.hidden].map(id => EVENT_GROUPS.find(g => g[0] === id)?.[1]).join('、')}）`) : null,
      h('div.lane-board', head, rows));
    return wrap;
  }

  // ------------------------------------------------------------------ 明细栏
  select(id, scroll = false) {
    if (id == null) return;
    this.selected = id;
    this.renderPanel();
    this.markSelected(scroll);
    if (this.isNarrow()) this.openDrawer();
  }

  markSelected(scroll = false) {
    const roots = [this.main, this.timelineBox].filter(Boolean);
    if (!roots.length) return;
    for (const root of roots) for (const el of root.querySelectorAll('[data-selected]')) el.removeAttribute('data-selected');
    if (this.selected == null || !this.main) return;
    const hits = this.main.querySelectorAll(`[data-event="${this.selected}"], [data-also~="${this.selected}"]`);
    for (const el of this.timelineBox?.querySelectorAll(`[data-event="${this.selected}"]`) ?? []) el.setAttribute('data-selected', '');
    for (const el of hits) el.setAttribute('data-selected', '');
    if (scroll) hits[0]?.scrollIntoView?.({block: 'center'});
  }

  renderPanel() {
    const box = this.panelBox;
    if (!box) return;
    const events = this.call?.events ?? [];
    const e = events[this.selected];
    const close = h('button.icon-btn.panel-close', {type: 'button', 'aria-label': '关闭明细', onclick: () => this.closeDrawer()},
      icon('x'));
    if (!e) {
      box.replaceChildren(close, h('h3.panel-title', '明细'),
        h('p.note', this.mine ? '点时间轴上的任一块，或回合里的任意一步，这里显示它的完整内容。'
          : '点时间轴上的任一块、回合里的任意一步或逐跳消息里的任一条，这里显示它的完整内容；工程详情里有原始数据。'));
      return;
    }
    const nav = (delta, text) => h('button.pill-btn', {type: 'button', disabled: !events[e.id + delta],
      onclick: () => this.select(e.id + delta, true)}, text);
    const json = JSON.stringify(e.payload ?? null, null, 2);
    const copy = h('button.text-action', {type: 'button', onclick: async () => {
      try {
        await navigator.clipboard.writeText(json);
        this.admin.ui?.toast?.('已复制。');
      } catch {
        this.admin.ui?.toast?.('复制失败，可以手动选中内容复制。');
      }
    }}, '复制 JSON');
    const turn = e.turn != null ? (e.turn === 0 ? '开场' : `第 ${e.turn} 回合`) : null;
    const who = name => (this.mine && name === 'user' ? '你' : LANE_WORDS[name] ?? '系统');
    const engineering = this.mine ? null : h('details.advanced.panel-eng', h('summary', '工程详情'),
      h('div.stack-8',
        h('dl.panel-facts',
          h('div', h('dt', '类型'), h('dd.mono', e.type)),
          h('div', h('dt', '来源'), h('dd.mono.dt-wrap', sourceText(e.source))),
          e.call_id ? h('div', h('dt', '委派编号'), h('dd.mono', e.call_id)) : null),
        h('div.panel-json-head', h('span.label', '原始数据（已脱敏）'), copy),
        h('pre.panel-json', json)));
    box.replaceChildren(close,
      h('h3.panel-title', eventLabel(e)),
      h('dl.panel-facts',
        h('div', h('dt', '时间'), h('dd.mono', fmtT(e.t))),
        h('div', h('dt', '方向'), h('dd', `${who(e.from)} → ${who(e.to)}`)),
        turn ? h('div', h('dt', '回合'), h('dd', turn)) : null),
      readableSummary(e) ? h('p.panel-summary', readableSummary(e)) : h('p.note', '这一步没有可显示的文字内容。'),
      engineering,
      h('div.panel-nav', nav(-1, '上一步'), h('span.note.mono', `${e.id + 1} / ${events.length}`), nav(1, '下一步')));
  }

  openDrawer() {
    if (!this.panelBox) return;
    this.drawerOpen = true;
    this.panelBox.dataset.open = 'true';
    this.panelBox.focus?.();
  }

  closeDrawer() {
    this.drawerOpen = false;
    if (this.panelBox) delete this.panelBox.dataset.open;
    if (this.isNarrow()) this.main?.querySelector(`[data-event="${this.selected}"]`)?.focus?.();
  }
}
