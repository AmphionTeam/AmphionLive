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
 *        (403 cannot_modify_self / last_admin; 409 not_pending)
 *   GET  /admin/invites?offset=&limit=&state= -> {ok, total, invites:[{id, label, created, expires, max_uses, uses,
 *                                                   max_sessions, daily_minutes, revoked, state}]}
 *   POST /admin/invites {label, expires_hours, max_uses, max_sessions, daily_minutes} -> {ok, invite, code}
 *   POST /admin/invites/{id}/revoke           -> {ok, invite}
 *   POST /admin/invites/{id}/delete           -> {ok, deleted, invite_id} (history only; audit row retained)
 *   GET  /admin/sessions                      -> {ok, workers, sessions:[{sid, user, worker, codec, age_s, idle_s,
 *                                                   input_lag_ms?, ...}], queue:[{sid, user, position, waited_s}]}
 *   POST /admin/sessions/{sid}/disconnect     -> {ok, sid, user}   (the caller gets error admin_disconnect, close 1008)
 *   GET  /admin/audit?offset=&limit=          -> {ok, total, entries:[{id, ts, actor, action, user_id, ip, detail}]}
 *
 * Invite codes are shown once in the DOM and dropped when dismissed or when leaving the page; nothing here
 * touches localStorage, and every request is cache: no-store.
 */
import {qrSvg} from './qr.js';
import {redact} from './client.js';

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
  invites: (offset = 0, state = 'all') => ['GET', `/admin/invites?limit=${INVITE_PAGE}&offset=${offset}&state=${encodeURIComponent(state)}`],
  createInvite: () => ['POST', '/admin/invites'],
  revokeInvite: id => ['POST', `/admin/invites/${encodeURIComponent(id)}/revoke`],
  deleteInvite: id => ['POST', `/admin/invites/${encodeURIComponent(id)}/delete`],
  sessions: () => ['GET', '/admin/sessions'],
  disconnect: sid => ['POST', `/admin/sessions/${encodeURIComponent(sid)}/disconnect`],
  transcript: (sid, after = 0) => ['GET', `/admin/sessions/${encodeURIComponent(sid)}/transcript?after=${after}`],
  audit: (offset = 0, action = '') => ['GET', `/admin/audit?limit=${PAGE}&offset=${offset}${action ? `&action=${encodeURIComponent(action)}` : ''}`],
};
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
  'admin.denied': '越权访问被拒', 'admin.session.disconnect': '断开会话', 'admin.users.list': '查看用户',
  'admin.invites.list': '查看邀请码', 'admin.sessions.list': '查看在线', 'admin.audit.list': '查看审计',
  'admin.status': '查看状态', 'admin.transcript.view': '查看对话内容', 'agent.attach': '电脑接入通话', 'agent.offline': '电脑离线', 'agent.forbidden': '越权使用电脑被拒',
  'agent.confirm_request': '电脑请求确认', 'agent.confirm': '网页确认', 'agent.confirm_timeout': '确认超时', 'agent.cancel': '停止任务',
  'agent.detach': '电脑离开通话', 'agent.confirm_auto_denied': '确认自动拒绝', 'device.deny': '拒绝设备授权',
  'memory.add': '添加记忆', 'memory.remove': '删除记忆', 'memory.remove_unmatched': '删除记忆（未找到）',
  'memory.delete': '删除记忆', 'memory.clear': '清空记忆', 'memory.evict': '淘汰旧记忆',
};

/** A user id as its display name (names: Map id -> name); the gateway's non-user actors in words; unknown ids stay. */
const ACTORS = {system: '系统', anonymous: '匿名', admin: '管理员（命令行）'};
export function displayName(id, names) {
  if (id == null || id === '') return '';
  return names?.get(id) ?? ACTORS[id] ?? String(id);
}

const CLIENT_KINDS = {web: '网页', app: '安卓 App', pi: 'Pi'};
const MODES = {qa: '问答', delegation: '干活'};
const SPEAKING = {assistant: '助手在说', user: '用户在说'};
const END_REASONS = {client_closed: '用户结束', upstream_closed: '模型结束', closed: '已结束', idle_timeout: '长时间没有声音',
  max_duration: '达到单次时长上限', daily_limit: '当日时长用完', admin_disconnect: '管理员断开', revoked: '凭证被撤销',
  busy: '模型繁忙', agent_offline: '电脑离线', agent_busy: '电脑忙', agent_forbidden: '电脑不属于该账号'};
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

function monitorNote(monitor) {
  if (monitor && monitor.enabled === false) return h('p.note.monitor-note', '对话监控没有开启：这里只显示在线名单，不保存对话内容。');
  const hours = Math.round((monitor?.keep_seconds ?? 86400) / 3600);
  return h('p.note.monitor-note', `对话内容仅保存在内存中，${hours} 小时内自动清除（服务重启也会清空），不录音。` +
    '每次打开某个会话的对话都会记入审计。');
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
  length: ['长度', count('字')], memories: ['注入记忆', count('条')], failed_tasks: ['失败任务', count('个')],
  open_tasks: ['未完成任务', count('个')], summary_len: ['说明长度', count('字')],
  client: ['客户端', v => CLIENTS[v] ?? v], approve: ['结果', v => (v ? '批准' : '拒绝')],
  invite_id: ['邀请码编号'], key_id: ['密钥编号'], family: ['登录编号'], memory_id: ['记忆编号'],
  agent_id: ['电脑'], session: ['通话'], sid: ['会话'], task_id: ['任务'], confirm_id: ['确认'],
  live: ['当时', v => (v ? '通话中' : '已结束')],
  reason: ['原因'], path: ['路径'], q: ['搜索', v => `「${v}」`], offset: ['从第', v => `${Number(v) + 1} 条起`],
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

/** h('div.class', {attr}, ...children): small DOM builder; text children are text nodes, never HTML. */
export function h(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = undefined;
  }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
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

function minutes(item) {
  const m = item.daily_minutes ?? Math.round((item.daily_seconds ?? 0) / 60);
  return m ? `每日 ${m} 分钟` : '每日不限';
}

export class AdminView {
  /** auth: the Auth instance; ui: {toast(text), confirm({title, body, action, danger}) -> Promise<bool>} */
  constructor(root, auth, ui) {
    this.root = root;
    this.auth = auth;
    this.ui = ui;
    this.tab = 'invites';
    this.panels = {};
    this.timer = undefined;
    this.build();
  }

  call(entry, body) {
    const [method, path] = entry;
    return this.auth.api(method, path, body);
  }

  build() {
    const tabs = [['invites', '邀请码'], ['users', '用户'], ['sessions', '在线'], ['audit', '审计']];
    this.status = h('div.mono.admin-status', '…');
    this.tabBar = h('div.segmented.seg-4', {role: 'tablist'}, tabs.map(([id, label]) =>
      h('button', {type: 'button', role: 'tab', 'data-tab': id, onclick: () => this.select(id)}, label)));
    for (const [id] of tabs) this.panels[id] = h('div.stack-12.admin-panel', {role: 'tabpanel', 'data-panel': id});
    this.root.replaceChildren(this.status, this.tabBar, ...Object.values(this.panels));
  }

  open() {
    this.select(this.tab);
    this.loadStatus();
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    clearInterval(this.transcriptTimer);
    this.transcriptTimer = undefined;
    this.viewing = undefined;
    this.names = undefined;
    this.dropSecret();
  }

  select(tab) {
    this.tab = tab;
    clearInterval(this.timer);
    this.timer = undefined;
    clearInterval(this.transcriptTimer);
    this.transcriptTimer = undefined;
    this.viewing = undefined;
    for (const b of this.tabBar.children) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
    for (const [id, panel] of Object.entries(this.panels)) panel.hidden = id !== tab;
    if (tab !== 'invites') this.dropSecret();
    ({invites: () => this.renderInvites(), users: () => this.renderUsers(), sessions: () => this.renderSessions(),
      audit: () => this.renderAudit()})[tab]();
    if (tab === 'sessions') this.timer = setInterval(() => !document.hidden && this.renderSessions(true), 5000);
  }

  async loadStatus() {
    try {
      const data = await this.call(ADMIN_API.status());
      const s = data.status ?? data;
      const workers = list(s, 'workers');
      const active = Array.isArray(s.sessions) ? s.sessions.length : workers.reduce((n, w) => n + (w.active ?? 0), 0);
      const capacity = workers.reduce((n, w) => n + (w.effective_capacity ?? w.capacity ?? 0), 0);
      const down = workers.filter(w => w.ready === false).length;
      this.status.textContent = `在线 ${active}${capacity ? ` / ${capacity}` : ''} 路` +
        (s.queue_waiting ? ` · 排队 ${s.queue_waiting}` : '') +
        (workers.length ? ` · 模型 ${workers.length - down}/${workers.length} 就绪` : '') +
        (s.opus_available === false ? ' · Opus 不可用' : '');
    } catch (error) {
      this.status.textContent = error.status === 404 ? '状态接口未开放' : `状态：${error.message}`;
    }
  }

  failed(panel, error) {
    const text = error.status === 403 ? '没有管理员权限。' : error.status === 404 ? '这个管理接口还没有开放。' : error.message;
    panel.replaceChildren(h('div.notice', {'data-level': 'error'}, text));
  }

  // ------------------------------------------------------------ invites

  renderInvites() {
    const panel = this.panels.invites;
    const field = (label, input) => h('label.stack-8', h('span.label', label), input);
    const label = h('input.input', {placeholder: '用途，例如 客户试用', maxlength: 64});
    const uses = h('input.input.mono', {type: 'number', min: 1, max: 1000, value: 1, inputmode: 'numeric'});
    const expiry = h('select.input', {'aria-label': '有效期快捷选项'},
      INVITE_EXPIRY_PRESETS.map(([value, text]) => h('option', {value}, text)));
    const customAmount = h('input.input.mono', {type: 'number', min: 1, max: 365, step: 1, value: 1,
      inputmode: 'numeric', 'aria-label': '自定义有效期数量'});
    const customUnit = h('select.input', {'aria-label': '自定义有效期单位'},
      h('option', {value: 'days'}, '天'), h('option', {value: 'hours'}, '小时'));
    const custom = h('div.row-10', {hidden: true}, customAmount, customUnit);
    const expiryHint = h('p.note', '默认 3 天，最长 1 年；选择“自定义”后可按天或小时设置。');
    const syncCustomExpiry = () => {
      const customMode = expiry.value === 'custom';
      custom.hidden = !customMode;
      customAmount.max = customUnit.value === 'hours' ? '8760' : '365';
      customAmount.step = customUnit.value === 'hours' ? '1' : '1';
      customAmount.setAttribute('aria-label', `自定义有效期数量（${customUnit.value === 'hours' ? '小时' : '天'}）`);
    };
    expiry.addEventListener('change', syncCustomExpiry);
    customUnit.addEventListener('change', syncCustomExpiry);
    const sessions = h('input.input.mono', {type: 'number', min: 0, max: 1000, value: 1, inputmode: 'numeric'});
    const daily = h('input.input.mono', {type: 'number', min: 0, max: 1440, value: 0, inputmode: 'numeric'});
    const expiryError = h('div.error-text', {role: 'alert', hidden: true});
    const create = h('button.btn.btn-primary.btn-52', {type: 'submit'}, '生成邀请码');
    const stateFilter = h('select.input', {'aria-label': '筛选邀请码状态'},
      h('option', {value: 'all'}, '全部记录'), h('option', {value: 'active'}, '有效'),
      h('option', {value: 'revoked'}, '已撤销'), h('option', {value: 'expired'}, '已过期'),
      h('option', {value: 'used_up'}, '已用完'));
    const listBox = h('div.list.invite-list');
    const range = h('span.note', '');
    const prev = h('button.btn.btn-quiet.btn-48', {type: 'button', 'aria-label': '上一页', disabled: true}, '上一页');
    const next = h('button.btn.btn-quiet.btn-48', {type: 'button', 'aria-label': '下一页', disabled: true}, '下一页');
    let offset = 0;
    let inviteRequest = 0;
    this.secret = h('div');
    const form = h('form.card.stack-12', {autocomplete: 'off', onsubmit: async event => {
      event.preventDefault();
      if (!label.value.trim()) return this.ui.toast('请填写用途，方便以后识别。');
      const expiresHours = inviteExpiryHours(expiry.value, customAmount.value, customUnit.value);
      if (expiresHours == null) {
        expiryError.textContent = '有效期需大于 0，最长不能超过 1 年。';
        expiryError.hidden = false;
        return;
      }
      expiryError.hidden = true;
      create.disabled = true;
      try {
        const data = await this.call(ADMIN_API.createInvite(), {label: label.value.trim(),
          max_uses: Math.max(1, Math.round(Number(uses.value) || 1)), expires_hours: expiresHours,
          max_sessions: Math.max(0, Math.round(Number(sessions.value) || 0)),
          daily_minutes: Math.max(0, Math.round(Number(daily.value) || 0))});
        const code = data.code ?? data.invite_code;
        if (!code) throw new Error('服务器没有返回邀请码。');
        this.showSecret(code, label.value.trim());
        label.value = '';
        expiry.value = '72';
        customAmount.value = '1';
        customUnit.value = 'days';
        syncCustomExpiry();
        await loadInvites(true);
      } catch (error) {
        this.ui.toast(error.message);
      } finally {
        create.disabled = false;
      }
    }},
    field('用途', label),
    h('div.grid-2', field('可用次数', uses), field('有效期', h('div.stack-8', expiry, custom, expiryHint, expiryError)),
      field('并发上限（0 不限）', sessions), field('每日分钟（0 不限）', daily)),
    create);
    const pager = h('div.admin-pager', h('div.row-8', prev, next), range);
    const listHead = h('div.invite-list-head',
      h('div.stack-4', h('div.label', '邀请码记录'), h('p.note', '有效记录可撤销；历史记录可移除，审计记录仍会保留。')),
      h('label.stack-8', h('span.label', '显示'), stateFilter));
    const loadInvites = async (reset = false) => {
      if (reset) offset = 0;
      const request = ++inviteRequest;
      listBox.replaceChildren(h('div.item', h('div.item-sub', '加载中…')));
      prev.disabled = true;
      next.disabled = true;
      let invites, total;
      try {
        const data = await this.call(ADMIN_API.invites(offset, stateFilter.value));
        if (request !== inviteRequest) return;
        invites = list(data, 'invites', 'items');
        total = Number(data.total) || 0;
      } catch (error) {
        if (request !== inviteRequest) return;
        range.textContent = '';
        return this.failed(listBox, error);
      }
      if (!invites.length && offset > 0) {
        offset = Math.max(0, offset - INVITE_PAGE);
        return loadInvites();
      }
      const now = Date.now() / 1000;
      const STATES = {active: '有效', revoked: '已撤销', expired: '已过期', used_up: '已用完'};
      listBox.replaceChildren(...(invites.length ? invites.map(inv => {
        const exp = typeof inv.expires === 'number' ? inv.expires : Date.parse(inv.expires) / 1000;
        const key = inv.state ?? (inv.revoked ? 'revoked' : exp < now ? 'expired' : inv.uses >= inv.max_uses ? 'used_up' : 'active');
        const live = key === 'active';
        const action = live ? h('button.pill-btn', {type: 'button', 'aria-label': `撤销邀请码 ${inv.label || inv.id}`, onclick: async () => {
          if (!await this.ui.confirm({title: '撤销邀请码？', body: `「${inv.label}」撤销后不能再兑换，已兑换的账号不受影响。`,
            action: '撤销', danger: true})) return;
          try {
            action.disabled = true;
            await this.call(ADMIN_API.revokeInvite(inv.id));
            this.ui.toast('已撤销。');
            await loadInvites();
          } catch (error) {
            this.ui.toast(error.message);
          } finally {
            action.disabled = false;
          }
        }}, '撤销') : h('button.pill-btn.danger-text', {type: 'button', 'aria-label': `删除邀请码记录 ${inv.label || inv.id}`, onclick: async () => {
          if (!await this.ui.confirm({title: '删除历史记录？', body: `「${inv.label}」将从邀请码列表移除，审计记录仍会保留。`,
            action: '删除记录', danger: true})) return;
          try {
            action.disabled = true;
            await this.call(ADMIN_API.deleteInvite(inv.id));
            this.ui.toast('历史记录已删除。');
            await loadInvites();
          } catch (error) {
            this.ui.toast(error.message);
          } finally {
            action.disabled = false;
          }
        }}, '删除记录');
        return h('div.item',
          h('div.item-text',
            h('div.item-title', inv.label || inv.id),
            h('div.item-sub', `${STATES[key] ?? key} · 已用 ${inv.uses ?? 0}/${inv.max_uses ?? '?'} · 并发 ${inv.max_sessions || '不限'} · ` +
              `${minutes(inv)} · 到期 ${when(inv.expires)}`)),
          h('div.invite-item-actions', action));
      }) : [h('div.item', h('div.item-sub', total ? '这一页没有记录' : '还没有符合条件的邀请码'))]));
      const first = total ? offset + 1 : 0;
      const last = Math.min(offset + invites.length, total);
      range.textContent = total ? `${first}–${last} / 共 ${total} 条` : '共 0 条';
      prev.disabled = offset <= 0;
      next.disabled = offset + invites.length >= total;
    };
    stateFilter.addEventListener('change', () => loadInvites(true));
    prev.addEventListener('click', () => { offset = Math.max(0, offset - INVITE_PAGE); loadInvites(); });
    next.addEventListener('click', () => { offset += INVITE_PAGE; loadInvites(); });
    panel.replaceChildren(this.secret, form, listHead, listBox, pager);
    loadInvites();
  }

  /** The code exists only in this element until dismissed: copy it, or let the other person scan the QR. */
  showSecret(code, label) {
    const link = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}#invite=${encodeURIComponent(code)}`;
    const qr = h('div.qr-box');
    try {
      qr.append(qrSvg(link));
    } catch {
      qr.textContent = '无法生成二维码';
    }
    this.secret.replaceChildren(h('div.card.stack-12.secret-card',
      h('div.label', `新邀请码 · ${label}`),
      h('div.row-10.space', h('code.mono.user-code.small-code', code),
        h('button.copy-btn', {type: 'button', 'aria-label': '复制邀请码', onclick: () => this.copy(code, '已复制邀请码')}, '复制')),
      qr,
      h('p.note', '只显示这一次，关闭后无法再查看。对方扫码或打开链接即可进入登录页并自动填好邀请码。'),
      h('div.row-10',
        h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: () => this.copy(link, '已复制邀请链接')}, '复制链接'),
        h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: () => this.dropSecret()}, '关闭'))));
    this.secret.scrollIntoView?.({block: 'start'});
  }

  dropSecret() {
    this.secret?.replaceChildren();
  }

  // ------------------------------------------------------------ users

  renderUsers() {
    const panel = this.panels.users;
    const search = h('input.input', {type: 'search', placeholder: '搜索名字或 ID', enterkeyhint: 'search'});
    const box = h('div.list');
    const filters = [['全部', {}], ['待审批', {status: 'pending'}], ['已停用', {status: 'disabled'}], ['管理员', {role: 'admin'}]];
    let filter = {};
    let timer;
    const reload = () => this.loadUsers(box, search.value.trim(), filter);
    const chips = h('div.chips.chips-sm', filters.map(([label, f], i) => h('button.chip', {type: 'button',
      'aria-checked': String(i === 0), onclick: event => {
        filter = f;
        for (const c of chips.children) c.setAttribute('aria-checked', String(c === event.currentTarget));
        reload();
      }}, label)));
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(reload, 250);
    });
    panel.replaceChildren(search, chips, box);
    reload();
  }

  async loadUsers(box, q, filter = {}) {
    let users;
    try {
      users = list(await this.call(ADMIN_API.users(q, filter)), 'users', 'items');
    } catch (error) {
      return this.failed(box, error);
    }
    // filter locally too, in case the server ignores q
    const needle = q.toLowerCase();
    if (needle) users = users.filter(u => `${u.display_name} ${u.id} ${u.source} ${sourceLabel(u.source)}`.toLowerCase().includes(needle));
    users.sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0));
    if (!users.length) return box.replaceChildren(h('div.item', h('div.item-sub', q ? '没有匹配的用户' : '还没有用户')));
    box.replaceChildren(...users.map(u => this.userItem(u, () => this.loadUsers(box, q, filter))));
  }

  userItem(u, reload) {
    const me = this.auth.user?.id === u.id;
    const badge = h('span.badge', {'data-state': u.status}, STATUS[u.status] ?? u.status);
    const summary = h('button.item.item-button', {type: 'button', 'aria-expanded': 'false'},
      h('div.avatar.avatar-sm', [...(u.display_name || u.id)][0]),
      h('div.item-text',
        h('div.item-title', u.display_name || u.id, u.role === 'admin' ? h('span.role', '管理员') : null, me ? h('span.role', '我') : null),
        h('div.item-sub', [sourceLabel(u.source), `并发 ${u.max_sessions || '不限'}`, minutes(u),
          u.used_seconds_today ? `今日 ${Math.round(u.used_seconds_today / 60)} 分钟` : null,
          u.active_sessions ? `通话中 ${u.active_sessions}` : null].filter(Boolean).join(' · '))),
      badge);
    const editor = h('div.user-editor.stack-12', {hidden: true});
    const wrap = h('div.user-wrap', summary, editor);
    summary.addEventListener('click', () => {
      const open = editor.hidden;
      editor.hidden = !open;
      summary.setAttribute('aria-expanded', String(open));
      if (open && !editor.childElementCount) this.fillEditor(editor, u, me, reload);
    });
    return wrap;
  }

  fillEditor(editor, u, me, reload) {
    const act = async (action, body, done) => {
      try {
        await this.call(ADMIN_API.userAction(u.id, action), body);
        this.ui.toast(done);
        reload();
      } catch (error) {
        this.ui.toast(error.message);
      }
    };
    const actions = [];
    if (u.status === 'pending')
      actions.push(h('button.btn.btn-primary.btn-48.grow', {type: 'button', onclick: () => act('approve', {}, '已批准。')}, '批准'));
    if (u.status === 'disabled')
      actions.push(h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: () => act('enable', {}, '已启用。')}, '启用'));
    if (u.status !== 'disabled' && !me)
      actions.push(h('button.btn.btn-danger-outline.btn-48.grow', {type: 'button', onclick: async () => {
        if (!await this.ui.confirm({title: `停用「${u.display_name}」？`,
          body: '停用后不能登录或通话，进行中的通话会在几秒内断开。可以随时重新启用。', action: '停用', danger: true})) return;
        act('disable', {}, '已停用。');
      }}, '停用'));
    const sessions = h('input.input.mono', {type: 'number', min: 0, max: 1000, value: u.max_sessions ?? 1, inputmode: 'numeric'});
    const daily = h('input.input.mono', {type: 'number', min: 0, max: 1440,
      value: u.daily_minutes ?? Math.round((u.daily_seconds ?? 0) / 60), inputmode: 'numeric'});
    const admin = u.role === 'admin';
    editor.replaceChildren(...[
      h('div.kv-mini.mono', [`ID ${u.id}`, u.created ? `创建于 ${when(u.created)}` : null,
        u.active_devices != null ? `设备 ${u.active_devices}` : null, u.active_keys != null ? `密钥 ${u.active_keys}` : null]
        .filter(Boolean).join(' · ')),
      actions.length ? h('div.row-10', actions) : null,
      h('div.grid-2',
        h('label.stack-8', h('span.label', '并发上限（0 不限）'), sessions),
        h('label.stack-8', h('span.label', '每日分钟（0 不限）'), daily)),
      h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => act('limits',
        {max_sessions: Math.max(0, Math.round(Number(sessions.value) || 0)),
          daily_minutes: Math.max(0, Math.round(Number(daily.value) || 0))}, '已保存限额。')}, '保存限额'),
      me ? h('p.note', '这是你自己的账号：不能停用自己或取消自己的管理员。') : null,
      h('div.row-10',
        me ? null : h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: async () => {
          if (!await this.ui.confirm({title: admin ? `取消「${u.display_name}」的管理员？` : `设「${u.display_name}」为管理员？`,
            body: admin ? '对方将不能再管理用户和邀请码。' : '管理员可以创建邀请码、停用任何账号、断开任何人的通话。',
            action: '确定', danger: true})) return;
          act('role', {role: admin ? 'user' : 'admin'}, admin ? '已取消管理员。' : '已设为管理员。');
        }}, admin ? '取消管理员' : '设为管理员'),
        h('button.btn.btn-danger-outline.btn-48.grow', {type: 'button', onclick: async () => {
          if (!await this.ui.confirm({title: `让「${u.display_name}」在所有设备上退出？`,
            body: `吊销该用户的全部登录（网页、Pi 设备）${me ? '，包括你现在这台' : ''}。个人密钥不受影响。`,
            action: '全部退出', danger: true})) return;
          act('logout', {}, '已让该用户全部退出。');
        }}, '全部退出'))].filter(Boolean));
  }

  // ------------------------------------------------------------ live sessions + monitor

  /** 在线: who is connected (name, source, client, mode, start, duration, speaking), the queue, recently ended. */
  async renderSessions(quiet = false) {
    const panel = this.panels.sessions;
    if (this.viewing) return; // a transcript is open; its own timer refreshes it
    if (!quiet) panel.replaceChildren(h('div.list', h('div.item', h('div.item-sub', '加载中…'))));
    let data;
    try {
      data = await this.call(ADMIN_API.sessions());
      await this.loadNames(); // older gateways send only user ids
    } catch (error) {
      clearInterval(this.timer);
      return this.failed(panel, error);
    }
    if (this.viewing || this.tab !== 'sessions') return;
    const name = row => row.name ?? this.nameOf(row.user);
    const sessions = list(data, 'sessions', 'items');
    const queue = list(data, 'queue');
    const recent = list(data, 'recent');
    const monitor = data.monitor;
    this.monitorConfig = monitor;
    const parts = [monitorNote(monitor)];
    const box = h('div.list');
    if (!sessions.length) box.append(h('div.item', h('div.item-sub', '现在没有进行中的通话')));
    for (const s of sessions) {
      const sid = s.sid ?? s.id;
      const lag = s.input_lag_ms;
      const open = monitor?.enabled ? () => this.openTranscript(sid) : undefined;
      box.append(h('div.item.session-item',
        h(open ? 'button.item-text.item-button.session-open' : 'div.item-text', open ? {type: 'button', onclick: open} : {},
          h('div.item-title', name(s), s.speaking ? h('span.role.speaking', SPEAKING[s.speaking] ?? s.speaking) : null),
          h('div.item-sub', sessionFacts(s).join(' · ')),
          h('div.item-sub.mono', [s.codec === 'opus' ? 'Opus' : s.codec ? 'PCM' : null, s.worker,
            lag != null ? `延迟 ${lag} ms` : null, s.idle_s > 5 ? `静默 ${Math.round(s.idle_s)} s` : null]
            .filter(Boolean).join(' · '))),
        h('button.pill-btn.danger-text', {type: 'button', onclick: async () => {
          if (!await this.ui.confirm({title: '断开这个通话？', body: `「${name(s)}」的通话会立即结束，对方可以重新开始。`,
            action: '断开', danger: true})) return;
          try {
            await this.call(ADMIN_API.disconnect(sid));
            this.ui.toast('已断开。');
            this.renderSessions(true);
            this.loadStatus();
          } catch (error) {
            this.ui.toast(error.message);
          }
        }}, '断开')));
    }
    parts.push(h('div.label', `在线 ${sessions.length} 路`), box);
    if (queue.length) {
      parts.push(h('div.label', `排队中 ${queue.length} 人`), h('div.list', queue.map(q => h('div.item',
        h('div.item-text', h('div.item-title', `${q.position}. ${name(q)}`),
          h('div.item-sub.mono', `已等待 ${duration(q.waited_s)}`))))));
    }
    if (monitor?.enabled) {
      const hours = Math.round((monitor.keep_seconds ?? 86400) / 3600);
      parts.push(h('div.label', `最近结束（${hours} 小时内，最多 ${monitor.max_sessions ?? 200} 个）`),
        h('div.list', recent.length ? recent.map(t => h('button.item.item-button.session-open', {type: 'button',
          onclick: () => this.openTranscript(t.sid)},
          h('div.item-text', h('div.item-title', name(t)),
            h('div.item-sub', [...sessionFacts(t), endReason(t.end_reason)].join(' · '))))) :
          h('div.item', h('div.item-sub', '还没有结束的通话'))));
    }
    parts.push(h('p.note', '每 5 秒自动刷新。'));
    panel.replaceChildren(...parts);
  }

  /** One conversation as text, refreshed every 2.5 s while it is live (incremental: ?after=<last seq>). */
  async openTranscript(sid) {
    clearInterval(this.timer);
    this.timer = undefined;
    const panel = this.panels.sessions;
    const view = {sid, after: 0, live: true};
    this.viewing = view;
    const head = h('div.card.stack-8');
    const lines = h('div.transcript', {'aria-live': 'polite'});
    const dropped = h('p.note', {hidden: true});
    const back = h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.closeTranscript()}, '返回在线列表');
    panel.replaceChildren(back, head, monitorNote(this.monitorConfig), dropped, lines);
    const load = async () => {
      if (this.viewing !== view) return;
      let page;
      try {
        page = await this.call(ADMIN_API.transcript(sid, view.after));
      } catch (error) {
        clearInterval(this.transcriptTimer);
        if (view.after === 0) return this.failed(lines, error);
        return; // keep what is shown; the next open retries
      }
      if (this.viewing !== view) return;
      const s = page.session ?? {};
      view.live = s.live !== false;
      head.replaceChildren(
        h('div.item-title', s.name ?? this.nameOf(s.user)),
        h('div.item-sub', sessionFacts(s).join(' · ')),
        h('div.item-sub', view.live ? (s.speaking ? `进行中 · ${SPEAKING[s.speaking]}` : '进行中 · 每 2.5 秒刷新')
          : `已结束 · ${endReason(s.end_reason)}`));
      dropped.hidden = !page.dropped;
      dropped.textContent = `更早的 ${page.dropped} 条已超出单个会话的保存上限，不再显示。`;
      const doc = document.scrollingElement;
      const follow = view.after === 0 || !doc || doc.scrollHeight - doc.scrollTop - doc.clientHeight < 120;
      const entries = list(page, 'entries');
      if (view.after === 0 && !entries.length) lines.replaceChildren(h('p.note', '还没有对话内容。'));
      else if (view.after === 0) lines.replaceChildren();
      for (const e of entries) {
        if (e.seq <= view.after) continue;
        lines.querySelector('p.note')?.remove();
        lines.append(transcriptLine(e));
      }
      view.after = page.last_seq ?? view.after;
      if (follow && entries.length) lines.lastElementChild?.scrollIntoView?.({block: 'nearest'}); // keep up with a live call
      if (!view.live) clearInterval(this.transcriptTimer);
    };
    await load();
    clearInterval(this.transcriptTimer);
    if (view.live && this.viewing === view)
      this.transcriptTimer = setInterval(() => !document.hidden && load(), 2500);
  }

  closeTranscript() {
    clearInterval(this.transcriptTimer);
    this.transcriptTimer = undefined;
    this.viewing = undefined;
    this.select('sessions');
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

  // ------------------------------------------------------------ audit

  renderAudit() {
    const panel = this.panels.audit;
    const box = h('div.list');
    const more = h('button.btn.btn-quiet.btn-48', {type: 'button'}, '加载更多');
    // every admin read is audited too; those rows are hidden unless asked for
    const filters = [['操作', ''], ['邀请码', 'invite.'], ['用户', 'user.'], ['登录', 'refresh.'], ['管理', 'admin.'], ['全部', '*']];
    let action = '';
    let offset = 0;
    let seen = new Set();
    const isView = e => /^admin\.(users|invites|sessions|audit)\.list$|^admin\.status$/.test(e.action);
    const chips = h('div.chips.chips-sm', filters.map(([label, a], i) => h('button.chip', {type: 'button',
      'aria-checked': String(i === 0), onclick: event => {
        action = a;
        offset = 0;
        seen = new Set();
        box.replaceChildren();
        for (const c of chips.children) c.setAttribute('aria-checked', String(c === event.currentTarget));
        load();
      }}, label)));
    const load = async () => {
      more.disabled = true;
      let entries;
      let total;
      try {
        await this.loadNames();
        const data = await this.call(ADMIN_API.audit(offset, action === '*' ? '' : action));
        entries = list(data, 'entries', 'audit', 'items');
        total = data.total;
      } catch (error) {
        more.hidden = true;
        return this.failed(box, error);
      }
      for (const e of entries) {
        if (seen.has(e.id)) continue; // reading the audit adds a row, which shifts the next page by one
        seen.add(e.id);
        if (action === '' && isView(e)) continue;
        const extra = auditDetail(e.detail);
        box.append(h('div.item.audit-item',
          h('div.item-text',
            h('div.item-title', ACTIONS[e.action] ?? e.action),
            h('div.item-sub.mono', [when(e.ts), this.nameOf(e.actor),
              e.user_id && e.user_id !== e.actor ? `→ ${this.nameOf(e.user_id)}` : null, e.ip]
              .filter(Boolean).join(' · ')),
            extra ? h('div.item-sub.mono.wrap', extra) : null)));
      }
      if (!box.childElementCount) box.append(h('div.item', h('div.item-sub', more.hidden === false ? '这一页都是查看记录，点「加载更多」' : '没有记录')));
      offset += entries.length;
      more.hidden = entries.length < PAGE || (total != null && offset >= total);
      more.textContent = total != null ? `加载更多（${offset}/${total}）` : '加载更多';
      more.disabled = false;
    };
    more.addEventListener('click', load);
    panel.replaceChildren(chips, box, more);
    load();
  }

  async copy(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      this.ui.toast(done);
    } catch {
      this.ui.toast('无法自动复制，请长按选择后复制。');
    }
  }
}
