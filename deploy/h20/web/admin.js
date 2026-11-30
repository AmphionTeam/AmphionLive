/*
 * Admin view (role=admin): invites, users, live sessions, audit. Depends only on the gateway's /admin/* HTTP API
 * (auth_http.py), called with the signed-in account's access token (lcv1.; personal keys are refused). Every path
 * and response field the page reads is in ADMIN_API / the readers below.
 *
 *   GET  /admin/status                        -> {ok, status:{workers:[{name, capacity, active, ready, ...}],
 *                                                   queue_waiting, sessions:[...], ...}}
 *   GET  /admin/users?q=&offset=&limit=       -> {ok, total, users:[{id, display_name, source, status, role,
 *                                                   max_sessions, daily_seconds, daily_minutes, created,
 *                                                   active_sessions, used_seconds_today, active_keys, active_devices}]}
 *   POST /admin/users/{id}/approve | disable | enable | logout     -> {ok, user}
 *   POST /admin/users/{id}/limits {max_sessions?, daily_minutes?} -> {ok, user}
 *   POST /admin/users/{id}/role   {role: "user"|"admin"}          -> {ok, user}
 *   GET  /admin/users/{id}/system-prompt      -> {ok, profile:{instructions, prompt_mode, apply_to_calls}|null, blocked,
 *                                                   blocked_at, blocked_by, max_chars, agent_style}  (each read is audited)
 *   POST /admin/users/{id}/system-prompt-block | system-prompt-restore -> {ok, user, system_prompt}
 *        (users[].system_prompt {saved, apply_to_calls, prompt_mode, length, blocked, agent_style_length} only when the gateway offers
 *         account system prompts; without it the section stays hidden)
 *        (403 cannot_modify_self / last_admin; 409 not_pending)
 *   GET  /admin/invites?offset=&limit=&state= -> {ok, total, invites:[{id, label, created, expires, max_uses, uses,
 *                                                   max_sessions, daily_minutes, revoked, state}]}
 *   POST /admin/invites {label, expires_hours, max_uses, max_sessions, daily_minutes} -> {ok, invite, code}
 *   POST /admin/invites/{id}/revoke           -> {ok, invite}
 *   POST /admin/invites/{id}/delete           -> {ok, deleted, invite_id} (history only; audit row retained)
 *   GET  /admin/sessions                      -> {ok, workers, sessions:[{sid, user, worker, codec, age_s, idle_s,
 *                                                   input_lag_ms?, ...}], queue:[{sid, user, position, waited_s}]}
 *   POST /admin/sessions/{sid}/disconnect     -> {ok, sid, user}   (the caller gets error admin_disconnect, close 1008)
 *   GET  /admin/sessions also lists agents:[{user, agent_id, agent_name, kind: server|computer, busy, connected_s}]
 *   POST /admin/agents/{agent_id}/disconnect {user} -> {ok, workspace_stopped}  (a 服务端工作区 is stopped, files kept)
 *   POST /admin/users/{id}/disable {minutes?}  -> a temporary disable comes back by itself (user.disabled_until)
 *   GET  /admin/audit?offset=&limit=          -> {ok, total, entries:[{id, ts, actor, action, user_id, ip, detail}]}
 *   GET  /admin/model                         -> {ok, current, profiles:[{id, label, model, configured, current}]}
 *   GET  /admin/metrics?range=1h|24h|7d       -> 趋势图历史 (admin-trends.js has the shape; admin-charts.js draws it)
 *   GET  /admin/calls?... | /admin/calls/{record_id}  -> recorded calls, hop by hop (calls.js; the tab shows only
 *                                                   when /admin/status answers features.calls)
 *   POST /admin/model {profile}               -> {ok, current, profiles:[...]}
 *   GET/PUT /admin/settings, GET /admin/settings/history -> 全局设置 (admin-settings.js); its ui_theme -> 界面模板 (admin-themes.js)
 *
 * Invite codes are shown once in the DOM and dropped when dismissed or when leaving the page; nothing here
 * touches localStorage, and every request is cache: no-store.
 */
import {qrSvg} from './qr.js';
import {CallsView} from './calls.js';
import {SettingsView, settingsAuditLabels} from './admin-settings.js';
import {ThemesView} from './admin-themes.js';
import {UsersPage, InvitesPage} from './admin-people.js';
import {SessionsPage} from './admin-sessions.js';
import {AuditPage} from './admin-audit.js';
import {redact} from './client.js';
import {h, pageHeader, statGrid, statusBadge, meter, card, dataTable, descriptionList, emptyState, errorState, errorText,
  confirmDialog, adminLayout, updatedAt, button} from './admin-ui.js';
import {LATENCY_ALERTS, metricsState, metricsFailure, seriesOf, hourWindow, hourlyCalls, healthRows, targetName, maxOf,
  latest, valueText} from './admin-trends.js';
import {timeChart, hourBars, healthTimeline, sparkline, chartStatus, rangeSwitch, legend} from './admin-charts.js';

export {h};

const PAGE = 50;
const INVITE_PAGE = 20;
export const INVITE_EXPIRY_PRESETS = [
  ['72', '3 天（默认）'], ['168', '7 天'], ['720', '30 天'], ['2160', '90 天'],
  ['4320', '180 天'], ['8760', '1 年'], ['custom', '自定义'],
];

/** Convert the expiry controls into the API's hour value. Returns null for invalid custom input. */
export function inviteExpiryHours(preset, amount, unit) {
  if (preset !== 'custom') {
    const hours = Number(preset);
    return Number.isFinite(hours) && hours > 0 && hours <= 365 * 24 ? hours : null;
  }
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return null;
  const hours = value * (unit === 'hours' ? 1 : 24);
  return Number.isFinite(hours) && hours <= 365 * 24 ? hours : null;
}

export const ADMIN_API = {
  status: () => ['GET', '/admin/status'],
  users: (q, filter = {}, offset = 0) => ['GET', `/admin/users?limit=200&offset=${offset}${q ? `&q=${encodeURIComponent(q)}` : ''}` +
    Object.entries(filter).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')],
  userAction: (id, action) => ['POST', `/admin/users/${encodeURIComponent(id)}/${action}`],
  systemPrompt: id => ['GET', `/admin/users/${encodeURIComponent(id)}/system-prompt`],
  invites: (offset = 0, state = 'all') => ['GET', `/admin/invites?limit=${INVITE_PAGE}&offset=${offset}&state=${encodeURIComponent(state)}`],
  createInvite: () => ['POST', '/admin/invites'],
  revokeInvite: id => ['POST', `/admin/invites/${encodeURIComponent(id)}/revoke`],
  deleteInvite: id => ['POST', `/admin/invites/${encodeURIComponent(id)}/delete`],
  sessions: () => ['GET', '/admin/sessions'],
  disconnect: sid => ['POST', `/admin/sessions/${encodeURIComponent(sid)}/disconnect`],
  agentDisconnect: agent => ['POST', `/admin/agents/${encodeURIComponent(agent)}/disconnect`],
  transcript: (sid, after = 0) => ['GET', `/admin/sessions/${encodeURIComponent(sid)}/transcript?after=${after}`],
  audit: (offset = 0, action = '') => ['GET', `/admin/audit?limit=${PAGE}&offset=${offset}${action ? `&action=${encodeURIComponent(action)}` : ''}`],
  model: () => ['GET', '/admin/model'],
  services: () => ['GET', '/admin/services'],
  problemCalls: since => ['GET', `/admin/calls?flag=any&limit=8&since=${Math.floor(since)}`],
  recentCalls: since => ['GET', `/admin/calls?limit=1&since=${Math.floor(since)}`],
  workerCalls: since => ['GET', `/admin/calls?limit=200&since=${Math.floor(since)}`],
  updateModel: () => ['POST', '/admin/model'],
  metrics: (range = '24h') => ['GET', `/admin/metrics?range=${encodeURIComponent(range)}`],
  hourCalls: (since, until, cursor) => ['GET', `/admin/calls?limit=200&since=${Math.floor(since)}&until=${Math.floor(until)}` +
    (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')],
};
/** 每小时通话 reads at most this many pages of /admin/calls (200 each); beyond that the older hours say 未统计. */
const HOUR_CALL_PAGES = 5;
const list = (data, ...keys) => {
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k];
  return Array.isArray(data) ? data : [];
};

const STATUS = {active: '已启用', pending: '待审批', disabled: '已停用'};
const ACTIONS = {
  'invite.create': '创建邀请码', 'invite.revoke': '撤销邀请码', 'invite.delete': '删除邀请码记录', 'invite.redeem': '兑换邀请码',
  'invite.redeem_failed': '邀请码兑换失败', 'user.create': '创建用户', 'user.update': '修改用户',
  'user.logout_everywhere': '全部退出', 'key.create': '创建密钥', 'key.revoke': '吊销密钥',
  'device.approve': '设备授权', 'device.token': '设备领取令牌', 'refresh.revoke': '退出登录',
  'refresh.revoke_all': '吊销全部登录', 'refresh.reuse_detected': '刷新令牌被重放（已吊销）',
  'admin.denied': '越权访问被拒', 'admin.session.disconnect': '断开会话', 'admin.agent.disconnect': '断开 Agent', 'admin.users.list': '查看用户',
  'admin.invites.list': '查看邀请码', 'admin.sessions.list': '查看在线', 'admin.audit.list': '查看审计',
  'admin.status': '查看状态', 'admin.model.view': '查看模型设置', 'admin.model.update': '切换当前模型', 'admin.model.save': '保存模型配置', 'admin.model.test': '测试模型连接',
  'admin.transcript.view': '查看对话内容', 'agent.attach': '电脑接入通话', 'agent.offline': '电脑离线', 'agent.forbidden': '越权使用电脑被拒',
  'agent.confirm_request': '电脑请求确认', 'agent.confirm': '网页确认', 'agent.confirm_timeout': '确认超时', 'agent.cancel': '停止任务',
  'agent.detach': '电脑离开通话', 'agent.confirm_auto_denied': '确认自动拒绝', 'device.deny': '拒绝设备授权',
  'memory.add': '添加记忆', 'memory.remove': '删除记忆', 'memory.remove_unmatched': '删除记忆（未找到）',
  'memory.delete': '删除记忆', 'memory.clear': '清空记忆', 'memory.evict': '淘汰旧记忆',
  'prompt_test.save': '保存系统提示词', 'prompt_test.delete': '删除系统提示词', 'admin.system_prompt.view': '查看系统提示词',
  'system_prompt.block': '停用系统提示词', 'system_prompt.restore': '恢复系统提示词',
  'admin.calls.list': '查看通话列表', 'call.view': '查看通话详情',
  'agent_style.save': '保存服务端 Agent 提示词', 'agent_style.delete': '服务端 Agent 提示词恢复默认',
  'call_prompt.save': '保存通话提示词', 'call_prompt.delete': '通话提示词恢复默认',
  ...settingsAuditLabels().actions,
};

/** An audit action in words; an action this page does not know yet keeps its own name. */
export const auditActionLabel = action => ACTIONS[action] ?? action ?? '—';

/** The user list's system prompt column (users[].system_prompt), in words; null when the user has none. */
export function systemPromptState(summary) {
  const style = summary?.agent_style_length > 0;   // 「服务端 Agent 提示词」: used whenever saved, same 停用
  if (!summary?.saved && !style) return summary?.blocked ? {text: '已停用', state: 'disabled'} : null;
  if (summary.blocked) return {text: '已停用', state: 'disabled'};
  return summary.apply_to_calls || style ? {text: '用于通话', state: 'active'} : {text: '仅保存', state: 'saved'};
}
export const PROMPT_MODES = {append: '追加到默认提示词', replace_qa: '替换整段提示词（仅语音问答）',
  replace_delegation: '替换整段提示词（仅服务端 Agent）'};
export const CALL_MODE_NAMES = {qa: '语音问答', delegation: '服务端 Agent'};

/** The user editor's one line about what the account's calls carry (users[].system_prompt). */
export function promptSummaryLine(summary) {
  const modes = summary?.call_prompts ?? {};
  const parts = Object.entries(CALL_MODE_NAMES).filter(([mode]) => modes[mode]).map(([mode, name]) =>
    `${name}：${modes[mode].kind === 'replace' ? '整段修改' : '补充要求'} ${modes[mode].length} 字`);
  if (summary?.agent_style_length > 0) parts.push(`服务端 Agent：${summary.agent_style_length} 字`);
  if (!parts.length) return summary?.blocked ? '还没有提示词 · 已停用，以后保存的也不会用于通话' : '通话使用默认提示词';
  return `${parts.join('；')} · ${summary.blocked ? '管理员已停用，通话不使用' : '用于该用户的通话'}`;
}

/** A user id as its display name (names: Map id -> name); the gateway's non-user actors in words; unknown ids stay. */
const ACTORS = {system: '系统', anonymous: '匿名', admin: '管理员（命令行）'};
export function displayName(id, names) {
  if (id == null || id === '') return '';
  return names?.get(id) ?? ACTORS[id] ?? String(id);
}

const CLIENT_KINDS = {web: '网页', app: '安卓 App', pi: 'Pi'};
const MODES = {qa: '问答', delegation: '干活'};
const END_REASONS = {client_closed: '用户结束', upstream_closed: '模型结束', closed: '已结束', idle_timeout: '长时间没有声音',
  max_duration: '达到单次时长上限', daily_limit: '当日时长用完', admin_disconnect: '管理员断开', revoked: '凭证被撤销',
  busy: '模型繁忙', agent_offline: '电脑离线', agent_busy: '电脑忙', agent_forbidden: '电脑不属于该账号',
  prompt_test_unavailable: '测试规则未加载', account_prompt_unavailable: '系统提示词未加载'};
export const endReason = reason => END_REASONS[reason] ?? reason ?? '已结束';

/** The facts shown for one session row: source, client, mode, start time, duration. */
export function sessionFacts(s) {
  const seconds = s.duration_s ?? s.age_s;
  return [s.source ? sourceLabel(s.source) : null, CLIENT_KINDS[s.client] ?? s.client ?? null, MODES[s.mode] ?? s.mode ?? null,
    s.started_at ? `开始 ${when(s.started_at)}` : null, seconds != null ? `时长 ${duration(seconds)}` : null].filter(Boolean);
}

const STATUS_WORDS = {running: '进行中', needs_confirm: '等待确认', done: '已完成', failed: '失败', stopped: '已停止'};
const WHO = {speech: '用户说', typed: '用户打字', reply: '助手', tool_call: '任务调用', task: '任务'};

/** One transcript entry as a row: who, time, the text (an interrupted reply says so). */
export function transcriptLine(e) {
  const label = e.kind === 'tool_call' ? `${WHO.tool_call} · ${e.name ?? ''}` : e.kind === 'task'
    ? `${WHO.task} · ${STATUS_WORDS[e.status] ?? e.status ?? ''}` : WHO[e.kind] ?? e.role;
  return h(`div.t-line.t-${e.role}`,
    h('div.t-head', h('span', label), h('span.mono', clock(e.ts)), e.interrupted ? h('span.tag', '已被打断') : null),
    h('div.t-text', e.text || (e.interrupted ? '（还没说出内容就被打断）' : '')));
}

/** Where an account came from (users.source), in words. */
export const SOURCES = {invite: '邀请码', feishu: '飞书', admin: '管理员创建', legacy: '旧 Token'};
export const sourceLabel = source => SOURCES[source] ?? source ?? '';

const ROLES = {admin: '管理员', user: '普通用户'};
const CLIENTS = {web: '网页', app: 'App', pi: 'Pi'};
const ORIGINS = {...SOURCES, user: '用户', model: '模型', agent: '电脑'};
const count = unit => v => `${v} ${unit}`;
/** Audit detail fields the gateway writes (auth_store.py, auth_http.py, agent_bridge.py): label and how to show the value. */
const DETAIL = {
  source: ['来源', v => ORIGINS[v] ?? v], role: ['角色', v => ROLES[v] ?? v], status: ['状态', v => STATUS[v] ?? v],
  display_name: ['显示名', v => `「${v}」`], max_sessions: ['并发上限', v => (Number(v) ? v : '不限')],
  daily_seconds: ['每日时长', v => (Number(v) ? `${Math.round(v / 60)} 分钟` : '不限')],
  daily_minutes: ['每日时长', v => (Number(v) ? `${v} 分钟` : '不限')],
  max_uses: ['可用次数', count('次')], refresh_revoked: ['吊销登录', count('个')], count: ['数量', count('条')],
  length: ['长度', count('字')], prompt_mode: ['方式', v => PROMPT_MODES[v] ?? v],
  call_mode: ['模式', v => CALL_MODE_NAMES[v] ?? v], kind: ['用法', v => ({replace: '整段修改', append: '补充要求'})[v] ?? v],
  apply_to_calls: ['用于通话', v => (v ? '是' : '否')], memories: ['注入记忆', count('条')], failed_tasks: ['失败任务', count('个')],
  open_tasks: ['未完成任务', count('个')], summary_len: ['说明长度', count('字')],
  client: ['客户端', v => CLIENTS[v] ?? v], approve: ['结果', v => (v ? '批准' : '拒绝')],
  invite_id: ['邀请码编号'], key_id: ['密钥编号'], family: ['登录编号'], memory_id: ['记忆编号'],
  agent_id: ['电脑'], session: ['通话'], sid: ['会话'], task_id: ['任务'], confirm_id: ['确认'],
  live: ['当时', v => (v ? '通话中' : '已结束')],
  record_id: ['通话编号'], archived_only: ['只剩归档', v => (v ? '是' : '否')], cursor: ['翻页起点'],
  reason: ['原因'], path: ['路径'], q: ['搜索', v => `「${v}」`], offset: ['从第', v => `${Number(v) + 1} 条起`],
  ...settingsAuditLabels().detail,
};
const SECRET_FIELD = /token|secret|password|ticket|^key$|^code$|cookie|authorization/i;
const SECRET_VALUE = /\b(?:lck|lct|lcv1|at|rt)[._][A-Za-z0-9._-]{6,}|\bLC-[A-Z0-9]{4}-[A-Z0-9]{4}\b|[A-Za-z0-9_-]{40,}/g;

/** One audit row's detail as readable Chinese; unknown fields stay as key=value. Credentials never show. */
export function auditDetail(detail) {
  if (detail == null || detail === '') return '';
  if (typeof detail === 'string') {
    try {
      detail = JSON.parse(detail);
    } catch {
      return redact(detail).replace(SECRET_VALUE, '***');
    }
  }
  if (typeof detail !== 'object') return redact(String(detail)).replace(SECRET_VALUE, '***');
  const parts = [];
  for (const [k, v] of Object.entries(detail)) {
    if (v === null || v === undefined || v === '') continue;
    if (SECRET_FIELD.test(k)) continue;
    const raw = typeof v === 'object' ? JSON.stringify(v) : String(v);
    const [label, show = x => x] = DETAIL[k] ?? [k];
    const text = redact(String(DETAIL[k] ? show(typeof v === 'object' ? raw : v) : raw)).replace(SECRET_VALUE, '***');
    parts.push(DETAIL[k] ? `${label} ${text}` : `${k}=${text}`);
  }
  return parts.join(' · ');
}

function when(seconds) {
  if (seconds == null || seconds === '') return '—';
  const t = typeof seconds === 'number' ? (seconds < 1e12 ? seconds * 1000 : seconds) : Date.parse(seconds);
  if (!Number.isFinite(t)) return String(seconds);
  const d = new Date(t);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function clock(seconds) {
  const d = new Date(Number(seconds) * 1000);
  if (!Number.isFinite(d.getTime()) || !seconds) return '';
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
}

function duration(seconds) {
  const s = Math.max(0, Math.round(seconds ?? 0));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}



/** The voice chain a worker serves (gateway /status workers[].tts_line). */
export const TTS_LINES = {standard: '标准语音', paraling: '副语言语音'};
// the recognizer that writes the user's words (gateway.json asr; null: the voice model's own ASR)
export const asrLabel = asr => asr ? '独立识别' : '内置识别';


const FLAG_WORDS = {dsh_clarify: 'Agent 要求补充', repeat_reply: '重复回复', tool_failed: '工具失败', delegate_timeout: '委派超时',
  long_verbatim: '长结果原样口播', barge_no_yield: '插话未让话', no_reply: '说了话不回复', abnormal_end: '异常结束',
  echo_delegate: '复读委派', progress_delegate: '催问派活', unprompted_reply: '任务中自发回复'};
const shortTime = epoch => {
  if (!epoch) return '—';
  const d = new Date(epoch * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const LINE_MODEL = {standard: '标准语音模型', paraling: '副语言语音模型'};
const port = name => String(name ?? '').replace(/^.*:(\d+)$/, '$1');
const YIELD_WORDS = {model_yield: '模型自主让话'};
const READOUT_WORDS = {either: '任一信号', hidden: '隐藏状态', logit: '输出概率'};

/** A voice worker's state in words: ok / warn / error. */
export function voiceState(v) {
  if (v.ready === false || v.error) return {state: 'error', text: v.error ? '读不到状态' : '不可用'};
  if (v.draining) return {state: 'warn', text: '暂停接入'};
  if (v.talker_alive === false) return {state: 'error', text: '合成进程异常'};
  if (v.recording && v.recording.ok === false) return {state: 'warn', text: '录音异常'};
  return {state: 'ok', text: '正常'};
}

/** The calls an instance can take now: the gateway's configured capacity, lowered by what the worker reports. */
export function effectiveCapacity(v) {
  const configured = Number(v?.capacity);
  const reported = v?.reported_capacity;
  if (reported != null && Number.isFinite(Number(reported))) return Number.isFinite(configured) && configured > 0
    ? Math.min(configured, Number(reported)) : Number(reported);
  return Number.isFinite(configured) && configured > 0 ? configured : null;
}

/** Load against capacity: full is a warning (new calls queue), 80% and up is close to it. */
export function loadState({active, capacity}) {
  if (!capacity) return 'unknown';
  const r = (active ?? 0) / capacity;
  return r >= 0.8 ? 'warn' : 'ok';
}

/** /admin/status in numbers: calls on line, capacity, the queue and how many instances take calls. */
export function capacitySummary(st) {
  const workers = Array.isArray(st?.workers) ? st.workers : [];
  const active = Array.isArray(st?.sessions) ? st.sessions.length : workers.reduce((n, w) => n + (w.active ?? 0), 0);
  const capacity = workers.reduce((n, w) => n + (w.effective_capacity ?? w.capacity ?? 0), 0);
  const waiting = st?.queue_waiting ?? (Array.isArray(st?.queue) ? st.queue.length : 0);
  return {active, capacity, waiting, total: workers.length, ready: workers.filter(w => w.ready !== false).length};
}

/** /admin/services in numbers for the 模型与服务 stat row; latencies are the highest p99 any instance reports. */
export function servicesSummary(data) {
  const voice = data?.voice ?? [];
  const out = {ok: 0, warn: 0, error: 0, active: 0, capacity: 0, frameP99: null, lagP99: null, refused: 0, closedWithError: 0,
    errorsKnown: false};
  for (const v of voice) {
    out[voiceState(v).state] += 1;
    out.active += v.active ?? 0;
    out.capacity += effectiveCapacity(v) ?? 0;
    const f = v.latency?.frame_ms_p99;
    const l = v.latency?.input_lag_ms_p99;
    if (f != null) out.frameP99 = Math.max(out.frameP99 ?? 0, f);
    if (l != null) out.lagP99 = Math.max(out.lagP99 ?? 0, l);
    if (v.errors && (v.errors.refused != null || v.errors.closed_with_error != null)) {
      out.errorsKnown = true;
      out.refused += v.errors.refused ?? 0;
      out.closedWithError += v.errors.closed_with_error ?? 0;
    }
  }
  return out;
}

/** The services a call depends on besides the voice instances, each with a state in words. */
export function dependencyRows(data) {
  const rows = [];
  const cap = data?.captions?.available;
  rows.push({key: 'captions', name: '独立语音识别', role: '可选：替换屏幕文字、通话记录和 Agent 上下文里用户说的话',
    ...(cap == null ? {state: 'idle', stateText: '未配置', detail: '通话使用语音模型的内置识别'}
      : cap ? {state: 'ok', stateText: '可用', detail: '用户可在「设置 → 语音识别」选择'}
        : {state: 'warn', stateText: '暂不可用', detail: '选了它的通话自动改用内置识别'})});
  for (const v of data?.voice ?? []) {
    const para = v.line === 'paraling';
    rows.push({key: `tts-${v.name}`, name: `${para ? '副语言' : '标准'}语音合成 · ${port(v.name)}`,
      role: para ? `实例 ${port(v.name)} 调用的独立合成服务` : `实例 ${port(v.name)} 内置`,
      ...(v.talker_alive == null ? {state: 'unknown', stateText: '未上报'} : v.talker_alive ? {state: 'ok', stateText: '运行中'}
        : {state: 'error', stateText: '进程异常', detail: '这台实例的通话没有声音'})});
  }
  const agent = data?.agent ?? {};
  const current = (agent.model?.profiles ?? []).find(p => p.current);
  rows.push({key: 'agent', name: '服务端 Agent', role: '查资料、用工具、组织答案',
    ...(!agent.enabled ? {state: 'idle', stateText: '未开启'} : agent.model?.error ? {state: 'error', stateText: '读不到状态', detail: 'Agent 服务没有响应'}
      : current?.configured === false ? {state: 'error', stateText: '未配置 Key', detail: current.label}
        : {state: 'ok', stateText: '运行中', detail: current ? [current.label, current.model].filter(Boolean).join(' · ') : null})});
  const prompts = data?.prompts;
  const entries = prompts ? ['qa', 'delegation', 'agent'].map(k => prompts[k]).filter(Boolean) : [];
  rows.push({key: 'prompts', name: '默认提示词', role: '每通电话开始前模型读的说明',
    ...(!prompts ? {state: 'unknown', stateText: '读不到'} : (prompts.unavailable ?? []).length
      ? {state: 'warn', stateText: '部分读不到', detail: prompts.unavailable.join('、')}
      : entries.some(e => e.source?.verified === false) ? {state: 'warn', stateText: '与模型不一致', detail: '发布文件与运行中的模型对不上'}
        : {state: 'ok', stateText: '正常'})});
  const lines = data?.routing?.lines ?? [];
  rows.push({key: 'routing', name: '线路分配', role: '用户在设置里选的语音线路分到哪类实例',
    ...(lines.length ? {state: 'ok', stateText: '正常', detail: `可选 ${lines.map(l => TTS_LINES[l] ?? l).join('、')} · 默认 ${TTS_LINES[data.routing.default] ?? '—'}`}
      : {state: 'error', stateText: '没有线路', detail: '没有可用实例'})});
  return rows;
}

/** 概览 → 链路健康: one item per stage of the call chain. */
export function healthItems(data) {
  const items = [];
  for (const v of data.voice ?? []) {
    const st = voiceState(v);
    const capacity = effectiveCapacity(v);
    items.push({name: `${LINE_MODEL[v.line] ?? '语音模型'} · ${port(v.name)}`, role: '听、想、说', state: st.state, stateText: st.text,
      load: capacity ? {active: v.active ?? 0, capacity} : null,
      sub: st.state === 'ok' ? `${v.active ?? 0} / ${capacity ?? '—'} 路在线` : st.text});
  }
  if (!(data.voice ?? []).length) items.push({name: '语音模型', role: '听、想、说', state: 'error', stateText: '没有实例', sub: '没有可用实例'});
  for (const dep of dependencyRows(data).filter(d => d.key === 'captions' ? d.state !== 'idle' : d.key === 'agent')) {
    items.push({name: dep.key === 'agent' ? '服务端 Agent 大模型' : dep.name, role: dep.key === 'agent' ? '办事' : '识别（可选）',
      state: dep.state, stateText: dep.stateText, sub: dep.detail ?? dep.stateText});
  }
  return items;
}

/** 概览 → 需要处理: what is wrong or waiting, most severe first, each with where to act on it. */
export function attentionItems({status, services, cap, pending, problems}) {
  const items = [];
  if (services === null) items.push({state: 'warn', text: '读不到模型与服务状态，无法确认各实例是否正常。', target: 'services'});
  if (services) {
    for (const v of services.voice ?? []) {
      const st = voiceState(v);
      if (st.state !== 'ok') items.push({state: st.state, text: `${LINE_MODEL[v.line] ?? '语音模型'} ${port(v.name)}：${st.text}`, target: 'services'});
    }
    for (const d of dependencyRows(services)) {
      if (d.key === 'routing' || d.key.startsWith('tts-')) continue;   // already covered by the instance itself
      if (d.state === 'error' || d.state === 'warn') items.push({state: d.state, text: `${d.name}：${d.stateText}${d.detail ? `（${d.detail}）` : ''}`,
        target: 'services'});
    }
  }
  if (cap && !cap.total) items.push({state: 'error', text: '没有可用的语音实例，新通话无法接入。', target: 'services'});
  if (cap?.waiting) items.push({state: 'warn', text: `${cap.waiting} 人在排队等待空闲线路。`, target: 'sessions'});
  else if (cap?.capacity && cap.active >= cap.capacity) items.push({state: 'warn', text: '在线通话已到容量上限，新来电会排队。', target: 'sessions'});
  if (status?.opus_available === false) items.push({state: 'warn', text: 'Opus 音频压缩不可用。'});
  if (pending) items.push({state: 'warn', text: `${pending} 个新账号等待审批。`, target: 'users'});
  if (problems) items.push({state: 'warn', text: `最近 24 小时有 ${problems} 通通话被标记为有问题。`, target: 'calls'});
  return items.sort((a, b) => (a.state === 'error' ? 0 : 1) - (b.state === 'error' ? 0 : 1));
}

/** Last 24 h of /admin/calls per instance: exact call counts from the facets, the rest from the loaded rows. */
export function callsByWorker(res) {
  const items = res?.items ?? [];
  const workers = {};
  const median = values => {
    const v = values.filter(x => x != null && Number.isFinite(Number(x))).map(Number).sort((a, b) => a - b);
    return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null;
  };
  const byName = {};
  for (const item of items) if (item.worker) (byName[item.worker] ??= []).push(item);
  const names = new Set([...Object.keys(byName), ...(res?.facets?.workers ?? []).map(f => f.value)]);
  for (const name of names) {
    const rows = byName[name] ?? [];
    workers[name] = {
      calls: (res?.facets?.workers ?? []).find(f => f.value === name)?.count ?? rows.length,
      problems: rows.filter(r => Object.values(r.flags ?? {}).some(n => n > 0)).length,
      upstreamClosed: rows.filter(r => r.end_reason === 'upstream_closed').length,
      readyMedian: median(rows.map(r => r.ready_ms)),
      durationMedian: median(rows.map(r => r.duration_s)),
    };
  }
  return {workers, sample: items.length, truncated: res?.total != null && res.total > items.length};
}

/** Seconds as 「3 天 4 小时」「2 小时 5 分」「12 分钟」. */
export function uptimeText(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} 天 ${hr} 小时` : hr ? `${hr} 小时 ${m} 分` : `${m} 分钟`;
}

/** The console's sections: title, one line on what it is for, its nav icon. */
export const SECTIONS = {
  overview: {title: '概览', desc: '服务是否正常、有多少人在通话、有什么需要处理', icon: 'layout-dashboard'},
  sessions: {title: '实时会话', desc: '进行中和排队的通话、已连接的电脑与工作区', icon: 'activity'},
  calls: {title: '通话', desc: '所有账号的通话记录：说了什么、各环节做了什么、用时多少', icon: 'route'},
  services: {title: '模型与服务', desc: '每个模型实例的状态、负载、版本与延迟，以及通话依赖的服务', icon: 'server'},
  settings: {title: '全局设置', desc: '全服务共用的通话、排队、登录和频率参数', icon: 'sliders-horizontal'},
  themes: {title: '界面模板', desc: '所有人看到的网页风格：预览各模板，选一套作为默认', icon: 'palette'},
  users: {title: '用户', desc: '审批新账号，调整限额、角色和提示词', icon: 'users'},
  invites: {title: '邀请码', desc: '生成、撤销邀请码，查看使用情况', icon: 'ticket'},
  audit: {title: '审计日志', desc: '谁在什么时候做了什么', icon: 'scroll-text'},
};
export const SECTION_GROUPS = [['运行', ['overview', 'sessions', 'calls']], ['服务', ['services', 'settings', 'themes']], ['账号', ['users', 'invites']],
  ['安全', ['audit']]];

export class AdminView {
  /** auth: the Auth instance; ui: {toast(text), confirm({title, body, action, danger}) -> Promise<bool>} */
  constructor(root, auth, ui) {
    this.root = root;
    this.auth = auth;
    this.ui = ui;
    this.tab = 'overview';
    this.panels = {};
    this.timer = undefined;
    this.statusData = undefined;
    this.build();
  }

  call(entry, body) {
    const [method, path] = entry;
    return this.auth.api(method, path, body);
  }

  build() {
    this.statusTime = h('span.adm-head-meta');
    this.refreshStatus = button('刷新', {icon: 'refresh-cw', onClick: () => this.refresh(), id: 'adminRefresh'});
    this.layout = adminLayout({
      groups: SECTION_GROUPS.map(([group, ids]) => [group, ids.map(id => ({id, label: SECTIONS[id].title, icon: SECTIONS[id].icon,
        hidden: id === 'calls'}))]),
      onSelect: id => this.select(id),
      onBack: () => document.getElementById('adminBack')?.click(),
    });
    this.nav = this.layout.el;
    this.pageHead = h('div.adm-head-slot');
    // a failed /admin/status read: on 概览 the page says so in place; elsewhere a line under the header
    this.statusError = h('div.notice.admin-status-error', {'data-level': 'error', role: 'alert', hidden: true});
    for (const id of Object.keys(SECTIONS)) this.panels[id] = h('div.admin-panel', {role: 'region', id: `adminPanel-${id}`,
      'data-panel': id, 'aria-label': SECTIONS[id].title});
    this.root.replaceChildren(h('div.console', this.nav,
      h('div.console-main', this.pageHead, this.statusError, ...Object.values(this.panels))));
    this.calls = new CallsView(this, this.panels.calls, {route: id => this.ui.route?.(id ? `calls/${id}` : 'calls')});
    this.pages = {users: new UsersPage(this, this.panels.users), invites: new InvitesPage(this, this.panels.invites),
      sessions: new SessionsPage(this, this.panels.sessions), audit: new AuditPage(this, this.panels.audit)};
    this.settings = new SettingsView(this, this.panels.settings, this.ui);
    this.themes = new ThemesView(this, this.panels.themes, this.ui);
  }

  /**
   * The page header for the section on screen: title, its one-line purpose, when its data was read, 刷新 and any
   * page actions. Pages call it again with {actions, meta} to add their own (e.g. 新建邀请码).
   */
  setHeader({actions = [], meta} = {}) {
    const section = SECTIONS[this.tab];
    if (!section) return;
    this.pageHead.replaceChildren(pageHeader({title: section.title, description: section.desc,
      meta: meta ?? this.statusTime, actions: [...actions, this.refreshStatus]}));
  }

  /** When the page's data was read; stale: the last refresh failed and the page still shows the earlier read. */
  markUpdated(date = new Date(), stale = false) {
    this.statusTime.replaceChildren(updatedAt(date, {stale}));
  }

  /** Sections the gateway offers (GET /admin/status features); 通话 stays hidden until it says calls: true. */
  setFeatures(features) {
    this.features = features ?? {};
    this.layout.setHidden('calls', !features?.calls);
    if (!features?.calls && this.tab === 'calls') this.select('overview');
  }

  get callsOn() {
    return !this.nav.querySelector('[data-tab="calls"]').hidden;
  }

  /** route: 'overview' | 'calls' | 'calls/<record id>' | ... (the part of the address after #/admin/). */
  async open(route) {
    const [tab, sub] = String(route || '').split('/');
    const next = SECTIONS[tab] ? tab : this.tab || 'overview';
    // the gateway's features (通话 on or off) first, so the section opens with the right content
    if (!this.statusData) {
      for (const panel of Object.values(this.panels)) panel.hidden = true;
      await this.loadStatus();
    } else this.loadStatus();
    if (next === 'calls' && !this.callsOn) {
      this.ui.toast('这台服务还没有开放通话记录。');
      return this.select('overview');
    }
    this.select(next, sub);
  }

  close() {
    if (this.modelKeyInput) this.modelKeyInput.value = '';
    this.modelGeneration = (this.modelGeneration || 0) + 1;
    this.generation = (this.generation || 0) + 1;
    clearInterval(this.timer);
    this.timer = undefined;
    this.names = undefined;
    this.calls?.close();
    for (const page of Object.values(this.pages ?? {})) page.close();
    this.settings?.close();
    this.themes?.close();
    this.dropSecret();
  }

  /** 刷新: the status and the section on screen. 概览 and 模型与服务 re-read everything they show. */
  async refresh() {
    if (this.tab === 'overview') {
      await this.loadStatus();
      return this.select('overview');
    }
    this.loadStatus();
    this.select(this.tab);
  }

  /** opts: page-specific options, e.g. {user} to open 通话 / 审计 filtered to one account. */
  select(tab, sub, opts = {}) {
    if (this.modelKeyInput) this.modelKeyInput.value = '';
    this.modelGeneration = (this.modelGeneration || 0) + 1;
    this.generation = (this.generation || 0) + 1;
    this.tab = tab;
    clearInterval(this.timer);
    this.timer = undefined;
    this.layout.setActive(tab);
    this.setHeader();
    for (const [id, panel] of Object.entries(this.panels)) panel.hidden = id !== tab;
    this.statusError.hidden = tab === 'overview' || !this.statusFailed;
    if (tab !== 'invites') this.dropSecret();
    if (tab !== 'calls') this.calls?.close();
    if (tab !== 'settings') this.settings?.close();
    if (tab !== 'themes') this.themes?.close();
    for (const [id, page] of Object.entries(this.pages)) if (id !== tab) page.close();
    if (tab !== 'calls' || !sub) this.ui.route?.(tab);
    ({overview: () => this.renderOverview(), services: () => this.renderServices(), settings: () => this.settings.open(), themes: () => this.themes.open(),
      calls: () => this.calls.open(sub, opts), users: () => this.pages.users.open({preset: this.userPreset, ...opts}),
      invites: () => this.pages.invites.open(), sessions: () => this.pages.sessions.open(),
      audit: () => this.pages.audit.open(opts)})[tab]();
    this.userPreset = undefined;
  }

  /** 待审批: open 用户 filtered to pending accounts. */
  showPending() {
    this.userPreset = 'pending';
    this.select('users');
  }

  /**
   * GET /admin/status. Each read is audited, so it runs on open, on 刷新 and after changes only (no polling).
   * A failure keeps the last good read on screen (marked stale) instead of blanking the page.
   */
  async loadStatus() {
    this.refreshStatus.disabled = true;
    try {
      const data = await this.call(ADMIN_API.status());
      this.setFeatures(data.features);
      this.showStatus(data.status ?? data);
      this.statusFailed = undefined;
      this.statusError.hidden = true;
    } catch (error) {
      this.statusFailed = error;
      const {title, body} = errorText(error, '服务状态');
      this.statusError.textContent = this.statusRead ? `${title}，显示的是 ${clock(this.statusRead.getTime() / 1000)} 的数据。${body}`
        : `${title}。${body}`;
      this.statusError.hidden = this.tab === 'overview';
      if (this.statusRead && this.tab !== 'services') this.markUpdated(this.statusRead, true);
    } finally {
      this.refreshStatus.disabled = false;
    }
  }

  /** s: a gateway status (or the workers / sessions / queue of /admin/sessions); fields it lacks keep their last value. */
  showStatus(s) {
    this.statusData = {...this.statusData, ...s};
    this.statusRead = new Date();
    const st = this.statusData;
    if (Array.isArray(st.users)) {
      const pending = st.users.filter(u => u.status === 'pending').length;
      this.layout.setCount('users', pending, `${pending} 个待审批`);
    }
    if (this.tab !== 'services') this.markUpdated(this.statusRead);   // 模型与服务 shows when its own read happened
  }

  failed(panel, error) {
    const text = error.status === 403 ? '没有管理员权限。' : error.status === 404 ? '这个管理接口还没有开放。' : error.message;
    panel.replaceChildren(h('div.notice', {'data-level': 'error'}, text));
  }

  // ------------------------------------------------------------ invites (the page is admin-people.js)

  /** 新建邀请码 as a modal dialog; after creation the same dialog shows the code once (see showSecret). */
  openInviteDialog(created) {
    this.dropSecret();
    const field = (label, input, hint) => h('label.stack-8', h('span.label', label), input, hint ?? null);
    const label = h('input.input', {placeholder: '例如 客户试用', maxlength: 64, id: 'adminInviteLabel'});
    const uses = h('input.input.mono', {type: 'number', min: 1, max: 1000, value: 1, inputmode: 'numeric'});
    const expiry = h('select.input', {'aria-label': '有效期'},
      INVITE_EXPIRY_PRESETS.map(([value, text]) => h('option', {value}, text)));
    const customAmount = h('input.input.mono', {type: 'number', min: 1, max: 365, step: 1, value: 1,
      inputmode: 'numeric', 'aria-label': '自定义有效期数量'});
    const customUnit = h('select.input', {'aria-label': '自定义有效期单位'},
      h('option', {value: 'days'}, '天'), h('option', {value: 'hours'}, '小时'));
    const custom = h('div.row-10', {hidden: true}, customAmount, customUnit);
    const syncCustomExpiry = () => {
      custom.hidden = expiry.value !== 'custom';
      customAmount.max = customUnit.value === 'hours' ? '8760' : '365';
      customAmount.setAttribute('aria-label', `自定义有效期数量（${customUnit.value === 'hours' ? '小时' : '天'}）`);
    };
    expiry.addEventListener('change', syncCustomExpiry);
    customUnit.addEventListener('change', syncCustomExpiry);
    const sessions = h('input.input.mono', {type: 'number', min: 0, max: 1000, value: 1, inputmode: 'numeric'});
    const daily = h('input.input.mono', {type: 'number', min: 0, max: 1440, value: 0, inputmode: 'numeric'});
    const error = h('div.error-text', {role: 'alert', hidden: true});
    const submit = h('button.btn.btn-primary.btn-48', {type: 'submit'}, '生成邀请码');
    const cancel = h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.dropSecret()}, '取消');
    const fail = text => {
      error.textContent = text;
      error.hidden = false;
    };
    const form = h('form.stack-16', {autocomplete: 'off', onsubmit: async event => {
      event.preventDefault();
      if (submit.disabled) return;
      error.hidden = true;
      if (!label.value.trim()) {
        fail('请填写用途，方便以后识别。');
        return label.focus();
      }
      const expiresHours = inviteExpiryHours(expiry.value, customAmount.value, customUnit.value);
      if (expiresHours == null) return fail('有效期需大于 0，最长不能超过 1 年。');
      submit.disabled = true;
      submit.textContent = '正在生成…';
      try {
        const data = await this.call(ADMIN_API.createInvite(), {label: label.value.trim(),
          max_uses: Math.max(1, Math.round(Number(uses.value) || 1)), expires_hours: expiresHours,
          max_sessions: Math.max(0, Math.round(Number(sessions.value) || 0)),
          daily_minutes: Math.max(0, Math.round(Number(daily.value) || 0))});
        const code = data.code ?? data.invite_code;
        if (!code) throw new Error('服务器没有返回邀请码。');
        if (this.dialog !== dialog) return;
        this.showSecret(code, label.value.trim());
        created?.();
      } catch (e) {
        fail(`没有生成：${e.message}`);
      } finally {
        submit.disabled = false;
        submit.textContent = '生成邀请码';
      }
    }},
    h('h2.admin-h2', {id: 'adminInviteTitle'}, '新建邀请码'),
    field('用途', label),
    h('div.grid-2', field('可用次数', uses), field('有效期', h('div.stack-8', expiry, custom)),
      field('并发上限（0 不限）', sessions), field('每日分钟（0 不限）', daily)),
    h('p.note', '有效期默认 3 天，最长 1 年；选择「自定义」可按天或小时设置。'),
    error,
    h('div.dialog-actions', cancel, submit));
    label.addEventListener('input', () => (error.hidden = true));
    const dialog = h('dialog.admin-dialog', {'aria-labelledby': 'adminInviteTitle'}, form);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.dropSecret();
    });
    this.dialog = dialog;
    this.root.append(dialog);
    dialog.showModal?.() ?? dialog.setAttribute('open', '');
    label.focus();
  }

  /** The code exists only in the dialog until it closes: copy it, or let the other person scan the QR. */
  showSecret(code, label) {
    const dialog = this.dialog;
    if (!dialog) return;
    const link = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}#invite=${encodeURIComponent(code)}`;
    const qr = h('div.qr-box');
    try {
      qr.append(qrSvg(link));
    } catch {
      qr.textContent = '无法生成二维码';
    }
    const copied = h('span.note.copy-state', {role: 'status', 'aria-live': 'polite'});
    const copy = async (text, done) => {
      try {
        await navigator.clipboard.writeText(text);
        copied.textContent = done;
      } catch {
        copied.textContent = '无法自动复制，请选中后手动复制。';
      }
    };
    const finish = h('button.btn.btn-primary.btn-48', {type: 'button', onclick: () => this.dropSecret()}, '完成');
    dialog.replaceChildren(h('div.stack-16.secret-card',
      h('h2.admin-h2', {id: 'adminInviteTitle'}, `邀请码已生成 · ${label}`),
      h('div.codebox-row', h('code.mono.user-code.small-code', code),
        h('button.pill-btn', {type: 'button', 'aria-label': '复制邀请码', onclick: () => copy(code, '已复制邀请码')}, '复制')),
      qr,
      h('p.note', '只显示这一次，关闭后无法再查看。对方扫码或打开链接即可进入登录页并自动填好邀请码。'),
      copied,
      h('div.dialog-actions',
        h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => copy(link, '已复制邀请链接')}, '复制链接'), finish)));
    finish.focus();
  }

  /** Close the invite dialog; a code shown in it is gone for good. */
  dropSecret() {
    const dialog = this.dialog;
    this.dialog = undefined;
    if (!dialog) return;
    if (dialog.open) dialog.close?.();
    dialog.remove();
    if (this.tab === 'invites') document.getElementById('adminInviteNew')?.focus();
  }

  /** id -> display name from GET /admin/users, once per visit to the admin page; on failure ids stay ids. */
  async loadNames() {
    if (this.names) return;
    try {
      const users = list(await this.call(ADMIN_API.users('')), 'users', 'items');
      this.names = new Map(users.filter(u => u.display_name).map(u => [u.id, u.display_name]));
    } catch {
      this.names = undefined;
    }
  }

  nameOf(id) {
    return displayName(id, this.names);
  }

  // ------------------------------------------------------------ 概览

  /**
   * 概览 answers, in this order: is the service healthy, how many people are on it against capacity, and what needs
   * an admin now (pending accounts, a queue, calls with problems). Everything shown comes from /admin/status,
   * /admin/services and /admin/calls; a part whose read fails says so in place and the rest still shows.
   */
  renderOverview() {
    const panel = this.panels.overview;
    const generation = this.generation;
    const live = () => generation === this.generation && this.tab === 'overview';
    const go = tab => () => this.select(tab);
    const st = this.statusData;
    if (!st) {
      const {title, body} = errorText(this.statusFailed, '服务状态');
      panel.replaceChildren(errorState({title, body, action: button('重试', {onClick: () => this.refresh()})}));
      return;
    }
    const cap = capacitySummary(st);
    const pending = Array.isArray(st.users) ? st.users.filter(u => u.status === 'pending').length : null;
    const callsOn = this.callsOn;
    const since = Date.now() / 1000 - 86400;

    const attention = h('div.ov-attention', {'aria-live': 'polite'});
    const stats = h('div');
    const health = h('div');
    const problems = h('div');
    let services;                 // undefined: reading; null: failed
    let callsDay = callsOn ? undefined : false; // {total, problems: {total, items}} | null on failure
    let metrics;                  // /admin/metrics?range=24h: undefined reading, {failure} on error
    let hourly;                   // 每小时通话: undefined reading, {hours, total, loaded, truncated} | {failure}
    let onlineSpark = null;
    let callsSpark = null;
    const drawStats = () => stats.replaceChildren(statGrid([
      {key: 'online', label: '在线通话', value: cap.active, unit: cap.capacity ? `/ ${cap.capacity} 路` : '路',
        hint: cap.capacity ? `占用 ${Math.round(cap.active / cap.capacity * 100)}%` : '容量未知',
        state: cap.capacity && cap.active >= cap.capacity ? 'warn' : undefined, onClick: go('sessions'), spark: onlineSpark,
        ariaLabel: `在线通话 ${cap.active} 路，查看实时会话`},
      {key: 'queue', label: '排队', value: cap.waiting, unit: '人', state: cap.waiting ? 'warn' : undefined,
        hint: cap.waiting ? '容量已满，新通话在等待' : '无人等待'},
      // the instances' own status (/admin/services) once read; until then the gateway's view (/admin/status)
      services?.voice ? (() => {
        const sum = servicesSummary(services);
        const total = services.voice.length;
        return {key: 'workers', label: '语音实例', value: total ? sum.ok : null, unit: total ? `/ ${total} 正常` : '',
          state: !total || sum.error ? 'error' : sum.warn ? 'warn' : undefined,
          hint: !total ? '没有配置实例' : sum.error ? `${sum.error} 个不可用` : sum.warn ? `${sum.warn} 个需要注意` : '全部可接入',
          onClick: go('services'), ariaLabel: '语音实例，查看模型与服务'};
      })() : {key: 'workers', label: '语音实例', value: cap.total ? cap.ready : null, unit: cap.total ? `/ ${cap.total} 就绪` : '',
        state: !cap.total ? 'error' : cap.ready < cap.total ? 'error' : undefined,
        hint: !cap.total ? '没有实例信息' : cap.ready === cap.total ? '全部可接入' : `${cap.total - cap.ready} 个不可接入`,
        onClick: go('services'), ariaLabel: '语音实例，查看模型与服务'},
      pending == null ? null : {key: 'pending', label: '待审批用户', value: pending, unit: '个', state: pending ? 'warn' : undefined,
        hint: pending ? '点此审批' : '无需处理', onClick: pending ? () => this.showPending() : go('users')},
      callsDay === false ? null : {key: 'calls24', label: '24 小时通话', value: callsDay?.total ?? (callsDay === null ? null : '…'),
        unit: '通', hint: callsDay === null ? '读取失败' : '含进行中', onClick: go('calls'), spark: callsSpark},
      callsDay === false ? null : {key: 'problems24', label: '24 小时问题通话', value: callsDay?.problems.total ?? (callsDay === null ? null : '…'),
        unit: '通', state: callsDay?.problems.total ? 'warn' : undefined,
        hint: callsDay?.total ? `占 ${Math.round(callsDay.problems.total / callsDay.total * 100)}%` : callsDay === null ? '读取失败' : ''},
    ]));
    const drawAttention = () => {
      const items = attentionItems({status: st, services, cap, pending, problems: callsDay?.problems?.total});
      if (services === undefined && !items.length) return attention.replaceChildren();
      const link = (text, fn) => button(text, {kind: 'text', onClick: fn});
      const target = {services: ['查看模型与服务', go('services')], users: ['去审批', () => this.showPending()],
        sessions: ['查看实时会话', go('sessions')], calls: ['查看通话', go('calls')]};
      attention.replaceChildren(items.length
        ? h('ul.ov-alerts', {'aria-label': '需要处理'}, items.map(item => h('li.ov-alert', {'data-state': item.state},
          statusBadge(item.state, item.state === 'error' ? '异常' : '注意'), h('span.ov-alert-text', item.text),
          item.target ? link(...target[item.target]) : null)))
        : h('div.ov-allclear', statusBadge('ok', '正常'), h('span', '所有服务运行正常，暂无需要处理的事项。')));
    };
    drawStats();

    // 趋势: 在线通话 24 小时、每小时通话、健康时间线 (GET /admin/metrics, /admin/calls by hour)
    const trendCard = ({title, sub, id, keys, body}) => card({title: h('span.chart-card-title', title, sub), id,
      actions: keys ? [keys] : [], body});
    const onlineSub = h('span.chart-sub', '最近 24 小时 · 每 5 分钟峰值');
    const onlineBody = h('div.chart-body', chartStatus('loading'));
    const hourlySub = h('span.chart-sub', '最近 24 小时');
    const hourlyBody = h('div.chart-body', callsOn ? chartStatus('loading') : chartStatus('calls-off'));
    const healthSub = h('span.chart-sub', '最近 24 小时');
    const healthBody = h('div.chart-body', chartStatus('loading'));
    const voiceLabel = name => {
      const v = (services?.voice ?? []).find(x => x.name === name);
      return v ? `${LINE_MODEL[v.line] ?? '语音模型'} · ${port(name)}` : undefined;
    };
    const metricsStatus = () => {
      if (metrics === undefined) return chartStatus('loading');
      if (metrics.failure) return chartStatus(metrics.failure, {onRetry: () => this.renderOverview()});
      const state = metricsState(metrics);
      return state === 'ok' ? null : chartStatus(state, {interval: metrics.interval_s, onRetry: () => this.renderOverview()});
    };
    const drawTrends = () => {
      const blocked = metricsStatus();
      if (blocked) {
        onlineBody.replaceChildren(blocked);
        healthBody.replaceChildren(metricsStatus());
        return;
      }
      const all = seriesOf(metrics);
      if (!all) onlineBody.replaceChildren(chartStatus('empty', {interval: metrics.interval_s}));
      else onlineBody.replaceChildren(timeChart({data: metrics, series: all, area: true, integer: true, unit: '路', label: '在线通话，最近 24 小时',
        lines: [{key: 's1', label: '在线（峰值）', values: all.active_max, tip: i => all.active_avg[i] != null ? `平均 ${valueText(all.active_avg[i])}` : null}],
        capacity: {values: all.capacity, label: v => `容量 ${v} 路`}}));
      const rows = healthRows(metrics, target => targetName(target, voiceLabel));
      healthBody.replaceChildren(rows.length ? healthTimeline({data: metrics, rows, label: '健康时间线，最近 24 小时'})
        : chartStatus('empty', {interval: metrics.interval_s}),
      metrics.health?.truncated ? h('p.chart-note', '这段时间状态变化太多，只显示了前 2000 条。') : '');
    };
    const drawHourly = () => {
      if (!callsOn) return;
      if (hourly === undefined) return hourlyBody.replaceChildren(chartStatus('loading'));
      if (hourly.failure) return hourlyBody.replaceChildren(chartStatus(hourly.failure, {onRetry: () => this.renderOverview()}));
      const counted = hourly.hours.filter(x => x.covered);
      const sum = counted.reduce((n, x) => n + x.calls, 0);
      const bad = counted.reduce((n, x) => n + x.problems, 0);
      hourlySub.textContent = `最近 24 小时 · ${sum} 通 · 有问题 ${bad} 通`;
      hourlyBody.replaceChildren(hourBars({hours: hourly.hours, label: '每小时通话，最近 24 小时'}),
        hourly.truncated ? h('p.chart-note', `通话较多，只统计了最近 ${hourly.loaded} 通（共 ${hourly.total ?? '更多'} 通）；更早的小时标为「未统计」。`) : '');
    };

    panel.replaceChildren(attention, stats,
      h('div.trend-grid',
        trendCard({title: '在线通话', sub: onlineSub, id: 'ovTrendOnline', body: onlineBody,
          keys: legend([{key: 's1', label: '在线路数'}, {key: 'capacity', label: '容量', mark: 'dash'}])}),
        trendCard({title: '每小时通话', sub: hourlySub, id: 'ovTrendHourly', body: hourlyBody,
          keys: callsOn ? legend([{key: 'bar', label: '通话', mark: 'box'}, {key: 'bad', label: '有问题', mark: 'box'}]) : null})),
      trendCard({title: '健康时间线', sub: healthSub, id: 'ovTrendHealth', body: healthBody,
        keys: legend([{key: 'ok', label: '正常', mark: 'box'}, {key: 'down', label: '异常', mark: 'box'}, {key: 'off', label: '未配置', mark: 'box'},
          {key: 'stopped', label: '网关未运行', mark: 'hatch'}, {key: 'unknown', label: '无记录', mark: 'box'}, {key: 'restart', label: '网关启动', mark: 'restart'}])}),
      h('div.adm-grid-main',
        card({title: '链路健康', id: 'ovHealth', dense: true, actions: [button('模型与服务', {kind: 'text', onClick: go('services')})],
          body: health}),
        card({title: '运行信息', id: 'ovRuntime', body: descriptionList([
          ['网关已运行', st.uptime_s != null ? uptimeText(st.uptime_s) : null],
          ['已连接的电脑 / 工作区', Array.isArray(st.agents) ? `${st.agents.length} 个（${st.agents.filter(a => a.busy).length} 个通话中）` : null],
          ['账号', Array.isArray(st.users) ? `${st.users.length} 个（管理员 ${st.users.filter(u => u.role === 'admin').length} 个）` : null],
          ['飞书登录', st.sso_enabled == null ? null : st.sso_enabled ? '已开启' : '未开启'],
          ['音频压缩（Opus）', st.opus_available == null ? null : st.opus_available ? '可用' : '不可用'],
          ['排队上限', st.config?.queue_max != null ? `${st.config.queue_max} 人 · 最长等 ${st.config.queue_timeout_s ?? '—'} 秒` : null],
        ])})),
      card({title: '最近 24 小时有问题的通话', id: 'ovProblems', dense: true,
        actions: callsOn ? [button('全部通话', {kind: 'text', onClick: go('calls')})] : [], body: problems}));

    health.replaceChildren(dataTable({columns: [], rows: [], rowKey: 'name', loading: true}));
    this.call(ADMIN_API.services()).then(data => {
      if (!live()) return;
      services = data;
      health.replaceChildren(this.healthTable(data, go('services')));
      drawStats();
      drawAttention();
      if (metrics && !metrics.failure) drawTrends();
    }, error => {
      if (!live()) return;
      services = null;
      const {title, body} = errorText(error, '模型与服务状态');
      health.replaceChildren(errorState({title, body, action: button('重试', {onClick: () => this.renderOverview()})}));
      drawAttention();
    });

    this.call(ADMIN_API.metrics('24h')).then(data => {
      if (!live()) return;
      metrics = data;
      const all = metricsState(data) === 'ok' ? seriesOf(data) : null;
      const peak = all ? maxOf(all.active_max) : null;
      onlineSpark = all && peak != null ? sparkline(all.active_max, {label: `最近 24 小时在线通话，最高 ${peak} 路`}) : null;
      drawStats();
      drawTrends();
    }, error => {
      if (!live()) return;
      metrics = {failure: metricsFailure(error)};
      drawTrends();
    });
    if (callsOn) this.loadHourlyCalls().then(result => {
      if (!live()) return;
      hourly = result;
      const counted = result.hours.map(x => (x.covered ? x.calls : null));
      callsSpark = sparkline(counted, {label: `最近 24 小时每小时通话，最多 ${maxOf(counted) ?? 0} 通`});
      drawStats();
      drawHourly();
    }, error => {
      if (!live()) return;
      hourly = {failure: error?.status === 404 ? 'error' : metricsFailure(error)};
      drawHourly();
    });

    if (!callsOn) {
      problems.replaceChildren(emptyState({title: '这台服务没有开启通话记录', body: '开启录音目录后，这里会列出有问题的通话。'}));
      drawAttention();
      return;
    }
    problems.replaceChildren(dataTable({columns: [{label: ''}], rows: [], rowKey: 'record_id', loading: true}));
    Promise.all([this.call(ADMIN_API.recentCalls(since)), this.call(ADMIN_API.problemCalls(since)), this.loadNames?.()]).then(([all, bad]) => {
      if (!live()) return;
      const items = bad.items ?? [];
      callsDay = {total: all.total ?? null, problems: {total: bad.total ?? items.length, items}};
      drawStats();
      drawAttention();
      const labels = {...FLAG_WORDS, ...(bad.flag_labels ?? {})};
      problems.replaceChildren(dataTable({
        rowKey: 'record_id',
        rows: items,
        caption: '最近 24 小时有问题的通话',
        onRowClick: row => this.select('calls', row.record_id),
        empty: {title: '最近 24 小时没有发现有问题的通话', body: '通话结束后会自动检查打断、重复回复、委派超时等问题。', icon: 'circle-check'},
        columns: [
          {key: 'started_at', label: '开始', width: 112, render: row => h('span.adm-num', shortTime(row.started_at))},
          {key: 'user', label: '用户', primary: true, render: row => row.name ?? this.nameOf(row.user_id) ?? '未知用户'},
          {key: 'mode', label: '模式', width: 112, render: row => CALL_MODE_NAMES[row.mode] ?? row.mode},
          {key: 'flags', label: '问题', render: row => h('span.ov-flags', Object.entries(row.flags ?? {}).filter(([, n]) => n > 0)
            .map(([k, n]) => h('span.ov-flag', n > 1 ? `${labels[k] ?? k} ×${n}` : labels[k] ?? k)))},
          {key: 'duration_s', label: '时长', width: 72, align: 'right', render: row => row.duration_s != null
            ? h('span.adm-num', duration(row.duration_s)) : row.status === 'live' ? '进行中' : null},
          {key: 'end_reason', label: '结束原因', width: 120, render: row => row.end_reason ? endReason(row.end_reason) : null},
          {key: 'go', label: '', width: 88, align: 'right', render: row => button('查看链路', {kind: 'text',
            label: `查看 ${shortTime(row.started_at)} 这通电话的链路`, onClick: () => this.select('calls', row.record_id)})},
        ],
      }), (bad.total ?? 0) > items.length ? h('div.adm-card-foot', `显示最近 ${items.length} 通，共 ${bad.total} 通。`,
        button('在通话页查看全部', {kind: 'text', onClick: go('calls')})) : '');
    }, error => {
      if (!live()) return;
      callsDay = null;
      drawStats();
      drawAttention();
      const {title, body} = errorText(error, '通话记录');
      problems.replaceChildren(errorState({title, body, action: button('重试', {onClick: () => this.renderOverview()})}));
    });
  }

  /**
   * 每小时通话: the calls that started in the last 24 local hours, newest first, up to HOUR_CALL_PAGES pages of 200;
   * when there are more, the hours older than the oldest loaded call are marked not counted (never drawn low).
   */
  async loadHourlyCalls(now = Date.now() / 1000) {
    const {since, until} = hourWindow(now);
    const items = [];
    let cursor = null;
    let total = null;
    for (let page = 0; page < HOUR_CALL_PAGES; page++) {
      const res = await this.call(ADMIN_API.hourCalls(since, until, cursor));
      if (page === 0) total = res.total ?? null;
      items.push(...(res.items ?? []));
      cursor = res.next_cursor ?? null;
      if (!cursor) break;
    }
    const truncated = Boolean(cursor);
    const oldest = truncated ? Math.min(...items.map(i => i.started_at).filter(Number.isFinite)) : null;
    return {hours: hourlyCalls(items, now, {oldest}), total, loaded: items.length, truncated};
  }

  /** 链路健康: one row per stage of a call (each voice instance with its load, captions, synthesis, the agent model). */
  healthTable(data, open) {
    return dataTable({
      rowKey: 'name',
      rows: healthItems(data),
      caption: '链路健康',
      onRowClick: open,
      columns: [
        {key: 'name', label: '环节', primary: true, render: row => h('span.stack-2', h('span', row.name),
          row.role ? h('span.adm-cell-sub', row.role) : null)},
        {key: 'state', label: '状态', width: 112, render: row => statusBadge(row.state, row.stateText)},
        {key: 'load', label: '负载 / 说明', render: row => row.load
          ? h('span.ov-load', meter({value: row.load.active, max: row.load.capacity, state: loadState(row.load),
            label: `${row.name} 占用`}), h('span.adm-num', `${row.load.active} / ${row.load.capacity} 路`))
          : h('span.adm-cell-sub', row.sub ?? '')},
      ],
    });
  }

  // ------------------------------------------------------------ 模型与服务

  /**
   * 模型与服务 answers: is every voice instance taking calls, how loaded is each against its capacity, which line and
   * checkpoint it runs, how fast it is (p99 frame / input lag), what failed since it started, how the services a call
   * depends on are doing, and which agent model is in use (the only thing changed here; voice models go through a
   * release). Data: GET /admin/services (read fresh from each worker), plus the last 24 h of /admin/calls per instance.
   */
  renderServices(selected) {
    const panel = this.panels.services;
    const generation = this.generation;
    const live = () => generation === this.generation && this.tab === 'services';
    const previous = this.servicesData;
    this.svcMetrics = {};   // range -> Promise of /admin/metrics, read again on every 刷新
    this.svcRange ??= '24h';
    if (!previous) panel.replaceChildren(statGrid(['语音实例', '在线通话', '每帧处理 p99', '输入延迟 p99', '依赖服务']
      .map(label => ({label, value: '…'}))), card({title: '语音模型实例', dense: true,
      body: dataTable({columns: [{label: '实例'}, {label: '状态'}, {label: '负载'}, {label: '版本'}], rows: [], rowKey: 'name', loading: true})}));
    this.call(ADMIN_API.services()).then(data => {
      if (!live()) return;
      this.servicesData = data;
      this.servicesRead = new Date();
      this.markUpdated(this.servicesRead);
      this.drawServices(data, selected);
    }, error => {
      if (!live()) return;
      const {title, body} = errorText(error, '模型与服务状态');
      if (previous) {
        // keep the last good read, say it is old
        this.markUpdated(this.servicesRead, true);
        this.drawServices(previous, selected, errorState({title: `${title}，下面是 ${clock(this.servicesRead.getTime() / 1000)} 的数据`, body,
          action: button('重试', {onClick: () => this.renderServices(selected)})}));
        return;
      }
      panel.replaceChildren(errorState({title, body, action: button('重试', {onClick: () => this.renderServices(selected)})}));
    });
  }

  drawServices(data, selectedName, banner) {
    const panel = this.panels.services;
    const voice = data.voice ?? [];
    const sum = servicesSummary(data);
    const deps = dependencyRows(data);
    const depBad = deps.filter(d => d.state === 'error' || d.state === 'warn').length;
    const depUnknown = deps.filter(d => d.state === 'unknown').length;
    const depIdle = deps.filter(d => d.state === 'idle').length;
    const depOk = deps.length - depBad - depUnknown - depIdle;   // 未配置 / 未开启 is a choice: counted apart, not as a fault
    const statItems = sparks => [
      {key: 'instances', label: '语音实例', value: voice.length ? sum.ok : null, unit: voice.length ? `/ ${voice.length} 正常` : '',
        state: !voice.length || sum.error ? 'error' : sum.warn ? 'warn' : 'ok',
        hint: !voice.length ? '没有配置实例' : sum.error ? `${sum.error} 个不可用` : sum.warn ? `${sum.warn} 个需要注意` : '全部可接入'},
      {key: 'load', label: '在线通话', value: sum.active, unit: sum.capacity ? `/ ${sum.capacity} 路` : '路',
        hint: sum.capacity ? `占用 ${Math.round(sum.active / sum.capacity * 100)}%` : '容量未知',
        state: sum.capacity && sum.active >= sum.capacity ? 'warn' : undefined, spark: sparks?.load},
      {key: 'frame', label: '每帧处理 p99', value: sum.frameP99, unit: 'ms', hint: sum.frameP99 == null ? '实例未上报' : '各实例中最高值',
        spark: sparks?.frame},
      {key: 'lag', label: '输入延迟 p99', value: sum.lagP99, unit: 'ms', hint: sum.lagP99 == null ? '实例未上报' : '各实例中最高值',
        spark: sparks?.lag},
      {key: 'errors', label: '拒绝 / 异常断开', value: sum.errorsKnown ? `${sum.refused} / ${sum.closedWithError}` : null,
        unit: sum.errorsKnown ? '次' : '', state: sum.closedWithError ? 'warn' : undefined, hint: '实例本次启动以来累计'},
      {key: 'deps', label: '依赖服务', value: depOk, unit: `/ ${deps.length} 正常`,
        state: deps.some(d => d.state === 'error') ? 'error' : depBad ? 'warn' : depUnknown ? 'unknown' : 'ok',
        hint: [depBad ? `${depBad} 项需要注意` : null, depUnknown ? `${depUnknown} 项未上报` : null,
          depIdle ? `${depIdle} 项未开启` : null].filter(Boolean).join('，') || '全部正常'},
    ];
    const stats = h('div.svc-stats', statGrid(statItems()));
    // KPI sparklines from the last 24 h (the whole gateway); without history the tiles stay as they are
    const generation = this.generation;
    this.loadServiceMetrics('24h').then(m => {
      if (generation !== this.generation || metricsState(m) !== 'ok') return;
      const all = seriesOf(m);
      if (!all) return;
      const spark = (values, what, unit) => {
        const top = maxOf(values);
        return top == null ? null : sparkline(values, {label: `最近 24 小时${what}，最高 ${valueText(top, unit)}`});
      };
      stats.replaceChildren(statGrid(statItems({load: spark(all.active_max, '在线通话', '路'),
        frame: spark(all.frame_ms_p99_max, '每帧处理 p99', 'ms'), lag: spark(all.input_lag_ms_p99_max, '输入延迟 p99', 'ms')})));
    }, () => undefined);

    // instances: one row each; the selected one's settings open underneath
    let selected = voice.find(v => v.name === selectedName) ?? voice.find(v => voiceState(v).state !== 'ok') ?? voice[0];
    const detail = h('div.svc-detail');
    const day = h('span');
    const showDetail = () => detail.replaceChildren(...(selected ? [this.instanceDetail(selected, this.callsByWorker)] : []));
    const table = dataTable({
      rowKey: 'name',
      rows: voice,
      selectedKey: selected?.name,
      caption: '语音模型实例',
      empty: {title: '没有语音实例', body: '网关没有配置可用的语音实例，通话无法接入。'},
      onRowClick: row => {
        selected = row;
        table.update({selectedKey: row.name});
        showDetail();
      },
      columns: [
        {key: 'name', label: '实例', primary: true, render: v => h('span.stack-2', h('span', `${LINE_MODEL[v.line] ?? '语音模型'}`),
          h('span.adm-cell-sub.adm-num', v.name))},
        {key: 'state', label: '状态', width: 112, render: v => statusBadge(voiceState(v).state, voiceState(v).text)},
        {key: 'load', label: '负载', width: 168, render: v => {
          const c = effectiveCapacity(v);
          return h('span.ov-load', meter({value: v.active ?? 0, max: c, state: loadState({active: v.active ?? 0, capacity: c}),
            label: `${v.name} 占用`}), h('span.adm-num', c ? `${v.active ?? 0} / ${c} 路` : `${v.active ?? 0} 路`));
        }},
        {key: 'checkpoint', label: '版本', render: v => v.checkpoint ? h('span.adm-num.svc-ckpt', {title: v.checkpoint}, v.checkpoint) : null},
        {key: 'latency', label: '每帧 / 输入 p99', width: 148, align: 'right', render: v => v.latency?.frame_ms_p99 != null
          || v.latency?.input_lag_ms_p99 != null ? h('span.adm-num', `${v.latency?.frame_ms_p99 ?? '—'} / ${v.latency?.input_lag_ms_p99 ?? '—'} ms`) : null},
        {key: 'sessions_total', label: '累计通话', width: 88, align: 'right', render: v => v.sessions_total != null
          ? h('span.adm-num', String(v.sessions_total)) : null},
        {key: 'errors', label: '拒绝 / 异常', width: 96, align: 'right', render: v => v.errors && (v.errors.refused != null
          || v.errors.closed_with_error != null) ? h('span.adm-num', {'data-state': v.errors.closed_with_error ? 'warn' : undefined},
          `${v.errors.refused ?? 0} / ${v.errors.closed_with_error ?? 0}`) : null},
      ],
    });
    showDetail();
    const instances = card({title: '语音模型实例', id: 'svcInstances', dense: true, actions: [day], body: h('div', table, detail),
      footer: '更换版本或调整让话参数走发布流程（逐台暂停接入 → 真实通话验证 → 打断验收对比基线后切换），这里只读。'});

    const depTable = dataTable({
      rowKey: 'key',
      rows: deps,
      caption: '依赖服务',
      columns: [
        {key: 'name', label: '服务', primary: true, render: d => h('span.stack-2', h('span', d.name), h('span.adm-cell-sub', d.role))},
        {key: 'state', label: '状态', width: 112, render: d => statusBadge(d.state, d.stateText)},
        {key: 'detail', label: '说明', render: d => h('span.adm-cell-sub', d.detail ?? '')},
      ],
    });
    const prompts = data.prompts;
    const verified = entry => !entry ? null : entry.source?.kind === 'model_status' ? statusBadge('ok', '由运行中的模型提供')
      : entry.source?.verified === true ? statusBadge('ok', '已与运行中的模型核对')
        : entry.source?.verified === false ? statusBadge('error', '与运行中的模型不一致') : statusBadge('unknown', '未逐字核对');
    const promptRow = (label, entry) => [label, entry ? h('span.svc-prompt', h('span.adm-num', `${entry.length} 字`), verified(entry)) : null];
    const promptCard = card({title: '默认提示词', id: 'svcPrompts',
      body: prompts ? descriptionList([promptRow('语音问答', prompts.qa), promptRow('服务端 Agent · 语音模型', prompts.delegation),
        prompts.agent ? ['服务端 Agent 自身', h('span.adm-num', `${prompts.agent.length} 字`)] : ['服务端 Agent 自身', null],
        (prompts.unavailable ?? []).length ? ['读不到', prompts.unavailable.join('、')] : null])
        : emptyState({title: '读不到默认提示词', body: '网关没有加载提示词目录，或读取失败。'}),
      footer: '默认内容随发布更新；每个账号可以在「设置 → 通话提示词」改自己的版本。'});

    const llm = h('div.model-llm');
    const agentState = data.agent?.enabled ? (data.agent.model?.error ? statusBadge('error', '读不到状态') : statusBadge('ok', '运行中'))
      : statusBadge('idle', '未开启');
    const agentCard = card({title: '服务端 Agent 大模型', id: 'svcAgent', actions: [agentState],
      body: data.agent?.enabled ? llm : emptyState({title: '服务端 Agent 没有开启', body: '开启后可以在这里选择、测试和切换 Agent 使用的大模型。'})});

    panel.replaceChildren(...[banner, stats, instances, h('div.adm-grid-main', card({title: '依赖服务', id: 'svcDeps', dense: true, body: depTable}),
      promptCard), agentCard].filter(Boolean));
    if (data.agent?.enabled) this.renderModel(llm);

    // the last 24 h of calls per instance (/admin/calls facets and items); optional, the page stands without it
    if (this.callsOn && voice.length) {
      day.textContent = '读取 24 小时通话…';
      day.className = 'adm-cell-sub';
      this.call(ADMIN_API.workerCalls(Date.now() / 1000 - 86400)).then(res => {
        if (generation !== this.generation) return;
        this.callsByWorker = callsByWorker(res);
        day.textContent = this.callsByWorker.truncated ? `24 小时统计基于最近 ${this.callsByWorker.sample} 通` : '';
        // only the 「最近 24 小时」 part changes: the trend charts (and keyboard focus in them) stay
        const slot = detail.querySelector('.svc-day');
        if (slot && selected && slot.dataset.instance === selected.name) slot.replaceChildren(this.instanceDay(selected, this.callsByWorker));
        else showDetail();
      }, () => {
        if (generation !== this.generation) return;
        day.textContent = '24 小时通话统计读取失败';
      });
    }
  }

  /** /admin/metrics for 模型与服务, one read per range per visit (the read covers every instance). */
  loadServiceMetrics(range) {
    this.svcMetrics ??= {};
    const cached = this.svcMetrics[range];
    if (cached) return cached;
    const read = this.call(ADMIN_API.metrics(range));
    this.svcMetrics[range] = read;
    read.catch(() => { if (this.svcMetrics[range] === read) delete this.svcMetrics[range]; });
    return read;
  }

  /**
   * The selected instance's 负载 (with its capacity) and 延迟 p99 (输入延迟、每帧处理, with the alert lines) over
   * 1 小时 / 24 小时 / 7 天. Switching the range keeps the charts on screen, dimmed, until the new read arrives.
   */
  instanceTrends(name) {
    const generation = this.generation;
    const loadBody = h('div.chart-body', chartStatus('loading'));
    const lagBody = h('div.chart-body', chartStatus('loading'));
    const charts = h('div.trend-grid.svc-trend-charts',
      h('section.chart-panel', {'aria-label': '负载'}, h('div.chart-panel-head', h('h4.adm-card-title.chart-panel-title', '负载（路）'),
        legend([{key: 's1', label: '在线峰值'}, {key: 'capacity', label: '容量', mark: 'dash'}])), loadBody),
      h('section.chart-panel', {'aria-label': '延迟 p99'}, h('div.chart-panel-head', h('h4.adm-card-title.chart-panel-title', '延迟 p99（ms）'),
        legend([{key: 's1', label: '输入延迟'}, {key: 's2', label: '每帧处理'}, {key: 'threshold', label: '告警线', mark: 'dash'}])), lagBody));
    const status = h('div.svc-trend-status');
    const box = h('section.svc-trends', {'aria-labelledby': `svcTrendTitle-${name.replace(/[^\w-]/g, '_')}`});
    const load = () => {
      const range = this.svcRange;
      box.setAttribute('aria-busy', 'true');
      this.loadServiceMetrics(range).then(data => {
        if (generation !== this.generation || range !== this.svcRange) return;
        box.removeAttribute('aria-busy');
        const state = metricsState(data);
        if (state !== 'ok') {
          status.replaceChildren(chartStatus(state, {interval: data.interval_s, onRetry: load}));
          charts.hidden = true;
          return;
        }
        const s = seriesOf(data, name);
        if (!s) {
          status.replaceChildren(chartStatus('empty', {interval: data.interval_s, onRetry: load}));
          charts.hidden = true;
          return;
        }
        status.replaceChildren();
        charts.hidden = false;
        const avg = key => i => s[key][i] != null ? `平均 ${valueText(s[key][i])}` : null;
        const words = {'1h': '最近 1 小时', '24h': '最近 24 小时', '7d': '最近 7 天'}[range];
        loadBody.replaceChildren(timeChart({data, series: s, integer: true, unit: '路', area: true, label: `${name} 负载，${words}`,
          lines: [{key: 's1', label: '在线（峰值）', values: s.active_max, tip: i => s.load_max[i] != null ? `占用 ${Math.round(s.load_max[i] * 100)}%` : null}],
          capacity: {values: s.capacity, label: v => `容量 ${v} 路`}}));
        lagBody.replaceChildren(timeChart({data, series: s, unit: 'ms', label: `${name} 延迟 p99，${words}`,
          lines: [{key: 's1', label: '输入延迟（最高）', values: s.input_lag_ms_p99_max, tip: avg('input_lag_ms_p99_avg')},
            {key: 's2', label: '每帧处理（最高）', values: s.frame_ms_p99_max, tip: avg('frame_ms_p99_avg')}],
          thresholds: [{value: LATENCY_ALERTS.input_lag, label: `输入延迟告警 ${LATENCY_ALERTS.input_lag} ms`},
            {value: LATENCY_ALERTS.frame, label: `每帧告警 ${LATENCY_ALERTS.frame} ms`}]}));
        const lagNow = latest(s.input_lag_ms_p99_max);
        lagBody.append(lagNow == null && latest(s.frame_ms_p99_max) == null
          ? h('p.chart-note', '这段时间实例没有上报延迟。') : '');
      }, error => {
        if (generation !== this.generation || range !== this.svcRange) return;
        box.removeAttribute('aria-busy');
        status.replaceChildren(chartStatus(metricsFailure(error), {onRetry: load}));
        charts.hidden = true;
      });
    };
    box.append(h('div.svc-trends-head', h('h3.svc-detail-title', {id: `svcTrendTitle-${name.replace(/[^\w-]/g, '_')}`}, '负载与延迟趋势'),
      rangeSwitch({value: this.svcRange, label: '趋势时间范围', onChange: range => {
        this.svcRange = range;
        load();
      }})), status, charts);
    load();
    return box;
  }

  /** The selected instance: what it runs, how it decides to yield, its recording disk, its last 24 h of calls. */
  instanceDetail(v, byWorker) {
    const d = v.decode ?? {};
    const st = voiceState(v);
    const c = effectiveCapacity(v);
    const rec = v.recording ?? {};
    const yieldParts = [READOUT_WORDS[v.yield_readout] ?? v.yield_readout, d.yield_threshold != null ? `阈值 ${d.yield_threshold}` : null,
      d.yield_window != null ? `窗口 ${d.yield_window} 帧` : null, d.yield_speech_grace_frames != null ? `宽限 ${d.yield_speech_grace_frames} 帧` : null]
      .filter(Boolean);
    const recText = rec.free_gb == null ? (rec.enabled === false ? '未开启' : null)
      : `剩余 ${Math.round(rec.free_gb)} GB${rec.minimum_free_gb != null ? `（低于 ${rec.minimum_free_gb} GB 停止录音）` : ''}`;
    return h('div.svc-detail-body', {'aria-label': `${v.name} 详情`, role: 'group'},
      h('div.svc-detail-head', h('span.adm-card-title', `${LINE_MODEL[v.line] ?? '语音模型'} · ${v.name}`), statusBadge(st.state, st.text),
        v.error ? h('span.adm-cell-sub', '实例的状态接口 2 秒内没有响应，下列数值来自网关的最后记录。') : null),
      this.instanceTrends(v.name),
      h('div.adm-grid-2',
        h('section.stack-8', h('h3.svc-detail-title', '运行配置'), descriptionList([
          ['线路', TTS_LINES[v.line] ?? v.line],
          ['版本（checkpoint）', v.checkpoint ? h('span.adm-num', v.checkpoint) : null],
          ['容量', c ? `${c} 路${v.reported_capacity != null && v.reported_capacity !== v.capacity ? `（网关配置 ${v.capacity}，实例上报 ${v.reported_capacity}）` : ''}` : null],
          ['用户语音识别', v.user_asr == null ? null : v.user_asr ? '开启（内置识别）' : '关闭'],
          ['打断方式', YIELD_WORDS[v.interruption] ?? v.interruption],
          ['让话判定', yieldParts.join(' · ')],
          d.eos_threshold != null ? ['结束判定阈值', String(d.eos_threshold)] : null,
          d.min_user_speech_frames != null ? ['最短用户语音', `${d.min_user_speech_frames} 帧`] : null,
          ['语音合成进程', v.talker_alive == null ? null : v.talker_alive ? statusBadge('ok', '运行中') : statusBadge('error', '异常')],
          ['录音存储', recText == null ? null : rec.ok === false ? h('span', statusBadge('warn', '异常'), ' ', recText) : recText],
        ])),
        h('div.svc-day', {'data-instance': v.name}, this.instanceDay(v, byWorker))));
  }

  /** The selected instance's last 24 h of calls (/admin/calls per worker). */
  instanceDay(v, byWorker) {
    const day = byWorker?.workers?.[v.name];
    return h('section.stack-8', h('h3.svc-detail-title', '最近 24 小时'), !this.callsOn
          ? h('p.adm-cell-sub', '这台服务没有开启通话记录，无法统计。')
          : !byWorker ? h('p.adm-cell-sub', '读取中…')
            : descriptionList([
              ['通话', `${day?.calls ?? 0} 通`],
              ['有问题的通话', day ? `${day.problems} 通` : '0 通'],
              ['模型侧结束', day ? `${day.upstreamClosed} 通` : '0 通'],
              ['接通耗时中位数', day?.readyMedian != null ? `${Math.round(day.readyMedian)} ms` : null],
              ['通话时长中位数', day?.durationMedian != null ? duration(day.durationMedian) : null],
            ]),
      byWorker?.truncated ? h('p.adm-cell-sub', `仅统计最近 ${byWorker.sample} 通；通话数为全部。`) : null);
  }

  /**
   * 服务端 Agent 大模型: what is in use now, then pick, test, save and switch a profile (GET/POST /admin/model).
   * Saving the profile in use and switching profiles change what later requests use, so both confirm with a diff.
   * The key never comes back from the server and is cleared from the form whenever the page changes.
   */
  renderModel(llm) {
    const generation = this.modelGeneration = (this.modelGeneration || 0) + 1;
    const current = () => generation === this.modelGeneration;
    const message = h('div.notice', {hidden: true, role: 'status', 'aria-live': 'polite'});
    const notify = (text, level = 'error') => {
      message.textContent = text;
      message.dataset.level = level;
      message.hidden = false;
    };
    const errors = {
      model_profile_unconfigured: '请先填写并保存这个模型的 Key。',
      model_endpoint_key_required: '更换接口地址后，请重新填写对应平台的 Key。',
      invalid_model_endpoint: '请选择支持的 HTTPS 接口地址。',
      invalid_model_name: '请填写有效的模型名称。',
      invalid_model_key: 'Key 格式不正确，请检查是否含空格或换行。',
      model_test_failed: '连接测试失败。请检查接口地址、模型名称、Key 和账户额度后重试。',
      model_update_failed: '配置未能保存，请重试。',
    };
    const retry = button('重新加载', {onClick: () => this.renderModel(llm)});
    llm.replaceChildren(h('div', {'aria-busy': 'true'}, h('span.adm-skel')));
    const load = async () => {
      let data;
      try { data = await this.call(ADMIN_API.model()); }
      catch (error) {
        if (current()) {
          const msg = error.code === 'hosted_disabled' ? '服务端 Agent 没有开启，大模型配置暂不可用。'
            : (error.status === 403 ? '没有管理员权限。' : '模型配置加载失败，请重试。');
          llm.replaceChildren(errorState({title: msg, action: error.code === 'hosted_disabled' ? null : retry}));
        }
        return;
      }
      if (!current()) return;
      const profiles = data.profiles || [];
      let selected = profiles.find(p => p.id === data.current) || profiles[0];
      if (!selected) {
        llm.replaceChildren(emptyState({title: '没有可管理的模型配置', body: '网关没有提供任何模型配置。', action: retry}));
        return;
      }
      let busy = false;
      let confirming = false;
      let dirty = false;
      // older backends only switch between saved profiles: no endpoints list, no save/test actions
      const editable = Array.isArray(data.endpoints) && data.endpoints.length > 0;
      const inUse = h('div.model-inuse');
      const effect = h('p.adm-cell-sub', {id: 'adminModelEffect'});
      const choice = h('select.adm-select.model-select', {id: 'adminModelProfile', 'aria-describedby': 'adminModelEffect'}, profiles.map(p =>
        h('option', {value: p.id}, p.label + (p.current ? '（当前使用）' : ''))));
      const endpoint = h('select.adm-select', {id: 'adminModelEndpoint'}, (data.endpoints || []).map(url => h('option', {value: url}, url)));
      const model = h('input.adm-input.adm-mono', {id: 'adminModelName', maxlength: 160, autocomplete: 'off', spellcheck: 'false'});
      const key = h('input.adm-input.adm-mono', {id: 'adminModelKey', type: 'password', autocomplete: 'new-password',
        maxlength: 4096, spellcheck: 'false', autocapitalize: 'none'});
      this.modelKeyInput = key;
      const keyHint = h('p.adm-cell-sub', {id: 'adminModelKeyHint'});
      key.setAttribute('aria-describedby', 'adminModelKeyHint');
      const field = (label, input, ...extra) => h('div.adm-field', h('label.adm-label', {for: input.id}, label), input, ...extra);
      const test = button('测试连接', {id: 'adminModelTest'});
      const save = button('保存配置', {id: 'adminModelSave', kind: 'primary'});
      const activate = button('设为当前模型', {id: 'adminModelActivate'});
      const controls = [choice, endpoint, model, key, test, save, activate];
      const label = (b, text) => { b.querySelector('span').textContent = text; };
      const sync = () => {
        for (const control of controls) control.disabled = busy || confirming;
        activate.disabled = busy || confirming || dirty || selected.id === data.current || !selected.configured;
        activate.hidden = selected.id === data.current;
        save.disabled = busy || confirming || !dirty;
        label(test, busy && this.modelOperation === 'test' ? '正在测试…' : '测试连接');
        label(save, busy && this.modelOperation === 'save' ? '正在保存…' : '保存配置');
      };
      const confirm = async options => {
        if (busy || confirming) return false;
        confirming = true;
        sync();
        try { return await confirmDialog(options); }
        finally {
          confirming = false;
          if (current()) sync();
        }
      };
      const using = () => profiles.find(p => p.id === data.current);
      const drawInUse = () => {
        const p = using();
        inUse.replaceChildren(descriptionList([
          ['当前使用', p ? h('span.model-inuse-name', p.label, p.configured === false ? statusBadge('error', '未配置 Key') : null) : '未知'],
          ['模型', p?.model ? h('span.adm-num', p.model) : null],
          ['接口地址', p?.provider_url ? h('span.adm-num', p.provider_url) : null],
          ['可选配置', `${profiles.length} 个（已配置 Key ${profiles.filter(x => x.configured).length} 个）`],
        ], {columns: 2}));
      };
      const fill = () => {
        choice.value = selected.id;
        endpoint.value = selected.provider_url;
        model.value = selected.model;
        key.value = '';
        key.placeholder = selected.configured ? '已配置；留空保留，填写后替换' : '粘贴模型平台提供的 Key';
        keyHint.textContent = selected.configured ? 'Key 已保存在服务端，不会回显。留空保留原值；更换接口地址时必须重新填写。'
          : 'Key 仅提交到本服务的 HTTPS 管理接口，不存入浏览器；保存后不会回显。';
        effect.textContent = !editable
          ? (selected.id === data.current ? `这是当前模型（${selected.model}）。`
            : selected.configured ? `模型 ${selected.model}，需要时点「设为当前模型」，执行中的请求继续完成。`
              : '服务端尚未配置这个模型的 Key，暂不能切换。')
          : selected.id === data.current
          ? '这是当前模型：保存后后续请求立即使用新配置，执行中的请求继续完成。'
          : !selected.configured ? '备用配置，尚未保存 Key：填写并保存后才能设为当前模型。'
            : '备用配置：保存不会切换当前模型，需要时点「设为当前模型」。';
        dirty = false;
        drawInUse();
        sync();
      };
      choice.addEventListener('change', async () => {
        const next = choice.value;
        choice.value = selected.id;
        if (dirty && !await confirm({title: '放弃未保存的修改？', body: '切换配置会清空表单中的修改和未保存的 Key。', confirmText: '放弃并切换'})) return;
        if (!current()) return;
        selected = profiles.find(p => p.id === next);
        message.hidden = true;
        fill();
      });
      for (const input of [endpoint, model, key]) input.addEventListener('input', () => {
        dirty = true;
        message.hidden = true;
        sync();
      });
      const run = async action => {
        if (busy || confirming) return;
        busy = true;
        this.modelOperation = action;
        message.hidden = true;
        sync();
        let saved = false;
        try {
          const body = {action, profile: selected.id};
          if (action !== 'update') Object.assign(body, {provider_url: endpoint.value, model: model.value.trim(), api_key: key.value.trim()});
          const result = await this.call(ADMIN_API.updateModel(), body);
          if (!current()) return;
          if (action === 'test') {
            if (result.tested !== true) throw new Error('未取得测试成功结果。');
            notify('连接成功。测试仅验证模型接口，尚未保存配置。', 'ok');
          } else {
            saved = true;
            key.value = '';
            data = await this.call(ADMIN_API.model());
            if (!current()) return;
            profiles.splice(0, profiles.length, ...data.profiles);
            selected = profiles.find(p => p.id === selected.id);
            for (const option of choice.options) {
              const profile = profiles.find(p => p.id === option.value);
              option.textContent = profile.label + (profile.current ? '（当前使用）' : '');
            }
            fill();
            notify(action === 'save' ? '配置已保存并回读确认。' : '已启用。后续请求使用这个模型，执行中的请求保持不变。', 'ok');
          }
        } catch (error) {
          if (current()) notify(saved ? '操作已保存，但回读失败，请重新加载确认。' : (errors[error.code] || '操作失败，请检查网络后重试。'));
        } finally {
          busy = false;
          if (current()) sync();
        }
      };
      test.addEventListener('click', () => run('test'));
      save.addEventListener('click', async () => {
        if (save.disabled) return;
        if (selected.id === data.current) {
          const diff = [['模型名称', selected.model, model.value.trim()], ['接口地址', selected.provider_url, endpoint.value],
            ['Key', selected.configured ? '已配置' : '未配置', key.value.trim() ? '替换为新填写的 Key' : '保留原 Key']]
            .filter(([name, before, after]) => name === 'Key' || before !== after);
          if (!await confirm({title: '保存并立即生效？', body: '这是当前使用的模型，保存后后续请求立即使用新配置；执行中的请求继续完成。',
            diff, confirmText: '保存并生效'})) return;
          if (!current()) return;
        }
        run('save');
      });
      activate.addEventListener('click', async () => {
        if (activate.disabled) return;
        const was = using();
        const approved = await confirm({title: '切换服务端 Agent 模型？', body: '后续请求使用新模型，正在执行的请求继续完成。可以随时切回。',
          diff: [['配置', was?.label, selected.label], ['模型', was?.model, selected.model], ['接口地址', was?.provider_url, selected.provider_url]],
          confirmText: '切换模型'});
        if (approved && current()) run('update');
      });
      fill();
      llm.replaceChildren(inUse, h('section.model-form', {'aria-labelledby': 'adminModelFormTitle'},
        h('h3.svc-detail-title', {id: 'adminModelFormTitle'}, editable ? '查看或修改配置' : '切换配置'),
        h('div.model-profile', field('配置', choice), activate), effect,
        editable ? h('div.model-fields', field('接口地址（Base URL）', endpoint), field('模型名称', model)) : null,
        editable ? field('API Key', key, keyHint) : null,
        message,
        editable ? h('div.model-actions', test, save) : null));
    };
    load();
  }

}
