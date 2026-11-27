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
import {messages} from './i18n.js';
import TEXT from './locales/admin.js';

const t = messages(TEXT);
/** A table entry for a value the gateway sends (a status, an action), or undefined for one this page does not know. */
const known = (prefix, value) => (value != null && Object.hasOwn(TEXT.en, `${prefix}.${value}`) ? t(`${prefix}.${value}`) : undefined);

const PAGE = 50;
const INVITE_PAGE = 20;
export const INVITE_EXPIRY_PRESETS = ['72', '168', '720', '2160', '4320', '8760', 'custom']
  .map(value => [value, t(`expiry.${value}`)]);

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

const STATUS = {active: t('status.active'), pending: t('status.pending'), disabled: t('status.disabled')};

/** A user id as its display name (names: Map id -> name); the gateway's non-user actors in words; unknown ids stay. */
export function displayName(id, names) {
  if (id == null || id === '') return '';
  return names?.get(id) ?? known('actor', id) ?? String(id);
}

export const endReason = reason => known('end', reason) ?? reason ?? t('end.closed');

/** The facts shown for one session row: source, client, mode, start time, duration. */
export function sessionFacts(s) {
  const seconds = s.duration_s ?? s.age_s;
  return [s.source ? sourceLabel(s.source) : null, known('client', s.client) ?? s.client ?? null,
    known('mode', s.mode) ?? s.mode ?? null, s.started_at ? t('fact.started', {when: when(s.started_at)}) : null,
    seconds != null ? t('fact.duration', {duration: duration(seconds)}) : null].filter(Boolean);
}


/** One transcript entry as a row: who, time, the text (an interrupted reply says so). */
export function transcriptLine(e) {
  const label = e.kind === 'tool_call' ? `${t('who.tool_call')} · ${e.name ?? ''}` : e.kind === 'task'
    ? `${t('who.task')} · ${known('task', e.status) ?? e.status ?? ''}` : known('who', e.kind) ?? e.role;
  return h(`div.t-line.t-${e.role}`,
    h('div.t-head', h('span', label), h('span.mono', clock(e.ts)), e.interrupted ? h('span.tag', t('interrupted')) : null),
    h('div.t-text', e.text || (e.interrupted ? t('interruptedEmpty') : '')));
}

function monitorNote(monitor) {
  if (monitor && monitor.enabled === false) return h('p.note.monitor-note', t('monitorOff'));
  const hours = Math.round((monitor?.keep_seconds ?? 86400) / 3600);
  return h('p.note.monitor-note', t('monitorOn', {hours}));
}

/** Where an account came from (users.source), in words. */
export const SOURCES = {invite: t('source.invite'), feishu: t('source.feishu'), admin: t('source.admin'), legacy: t('source.legacy')};
export const sourceLabel = source => SOURCES[source] ?? source ?? '';

const ROLES = {admin: t('role.admin'), user: t('role.user')};
const CLIENTS = {web: t('client.web'), app: t('clientShort.app'), pi: t('client.pi')};
const ORIGINS = {...SOURCES, user: t('origin.user'), model: t('origin.model'), agent: t('origin.agent')};
const count = unit => v => t(`unit.${unit}`, {n: v});
const quoted = v => t('quoted', {value: v});
const limit = v => (Number(v) ? v : t('unlimited'));
/** Audit detail fields the gateway writes (auth_store.py, auth_http.py, agent_bridge.py): label and how to show the value. */
const DETAIL = {
  source: [t('detail.source'), v => ORIGINS[v] ?? v], role: [t('detail.role'), v => ROLES[v] ?? v],
  status: [t('detail.status'), v => STATUS[v] ?? v], display_name: [t('detail.display_name'), quoted],
  max_sessions: [t('detail.max_sessions'), limit],
  daily_seconds: [t('detail.daily'), v => (Number(v) ? t('minutesValue', {n: Math.round(v / 60)}) : t('unlimited'))],
  daily_minutes: [t('detail.daily'), v => (Number(v) ? t('minutesValue', {n: v}) : t('unlimited'))],
  max_uses: [t('detail.max_uses'), count('times')], refresh_revoked: [t('detail.refresh_revoked'), count('items')],
  count: [t('detail.count'), count('items')], length: [t('detail.length'), count('chars')],
  memories: [t('detail.memories'), count('items')], failed_tasks: [t('detail.failed_tasks'), count('items')],
  open_tasks: [t('detail.open_tasks'), count('items')], summary_len: [t('detail.summary_len'), count('chars')],
  client: [t('detail.client'), v => CLIENTS[v] ?? v], approve: [t('detail.approve'), v => (v ? t('approved') : t('denied'))],
  invite_id: [t('detail.invite_id')], key_id: [t('detail.key_id')], family: [t('detail.family')], memory_id: [t('detail.memory_id')],
  agent_id: [t('detail.agent_id')], session: [t('detail.session')], sid: [t('detail.sid')], task_id: [t('detail.task_id')],
  confirm_id: [t('detail.confirm_id')], live: [t('detail.live'), v => (v ? t('inCall') : t('ended'))],
  reason: [t('detail.reason')], path: [t('detail.path')], q: [t('detail.q'), quoted],
  offset: [t('detail.offset'), v => t('fromItem', {n: Number(v) + 1})],
};
const SECRET_FIELD = /token|secret|password|ticket|^key$|^code$|cookie|authorization/i;
const SECRET_VALUE = /\b(?:lck|lct|lcv1|at|rt)[._][A-Za-z0-9._-]{6,}|\bLC-[A-Z0-9]{4}-[A-Z0-9]{4}\b|[A-Za-z0-9_-]{40,}/g;

/** One audit row's detail in words; unknown fields stay as key=value. Credentials never show. */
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
  const ms = typeof seconds === 'number' ? (seconds < 1e12 ? seconds * 1000 : seconds) : Date.parse(seconds);
  if (!Number.isFinite(ms)) return String(seconds);
  const d = new Date(ms);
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
  return m ? t('dailyMinutes', {n: m}) : t('dailyUnlimited');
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
    const tabs = ['invites', 'users', 'sessions', 'audit'].map(id => [id, t(`tab.${id}`)]);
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
      this.status.textContent = t('statusLine.online', {active, capacity: capacity ? ` / ${capacity}` : ''}) +
        (s.queue_waiting ? t('statusLine.queue', {n: s.queue_waiting}) : '') +
        (workers.length ? t('statusLine.models', {ready: workers.length - down, total: workers.length}) : '') +
        (s.opus_available === false ? t('statusLine.noOpus') : '');
    } catch (error) {
      this.status.textContent = error.status === 404 ? t('statusLine.closed') : t('statusLine.error', {message: error.message});
    }
  }

  failed(panel, error) {
    const text = error.status === 403 ? t('noAdmin') : error.status === 404 ? t('apiMissing') : error.message;
    panel.replaceChildren(h('div.notice', {'data-level': 'error'}, text));
  }

  // ------------------------------------------------------------ invites

  renderInvites() {
    const panel = this.panels.invites;
    const field = (label, input) => h('label.stack-8', h('span.label', label), input);
    const label = h('input.input', {placeholder: t('purposePlaceholder'), maxlength: 64});
    const uses = h('input.input.mono', {type: 'number', min: 1, max: 1000, value: 1, inputmode: 'numeric'});
    const expiry = h('select.input', {'aria-label': t('expiryPresets')},
      INVITE_EXPIRY_PRESETS.map(([value, text]) => h('option', {value}, text)));
    const customAmount = h('input.input.mono', {type: 'number', min: 1, max: 365, step: 1, value: 1,
      inputmode: 'numeric', 'aria-label': t('customAmount')});
    const customUnit = h('select.input', {'aria-label': t('customUnit')},
      h('option', {value: 'days'}, t('days')), h('option', {value: 'hours'}, t('hours')));
    const custom = h('div.row-10', {hidden: true}, customAmount, customUnit);
    const expiryHint = h('p.note', t('expiryHint'));
    const syncCustomExpiry = () => {
      const customMode = expiry.value === 'custom';
      custom.hidden = !customMode;
      customAmount.max = customUnit.value === 'hours' ? '8760' : '365';
      customAmount.step = customUnit.value === 'hours' ? '1' : '1';
      customAmount.setAttribute('aria-label', t('customAmountUnit', {unit: customUnit.value === 'hours' ? t('hours') : t('days')}));
    };
    expiry.addEventListener('change', syncCustomExpiry);
    customUnit.addEventListener('change', syncCustomExpiry);
    const sessions = h('input.input.mono', {type: 'number', min: 0, max: 1000, value: 1, inputmode: 'numeric'});
    const daily = h('input.input.mono', {type: 'number', min: 0, max: 1440, value: 0, inputmode: 'numeric'});
    const expiryError = h('div.error-text', {role: 'alert', hidden: true});
    const create = h('button.btn.btn-primary.btn-52', {type: 'submit'}, t('createInvite'));
    const stateFilter = h('select.input', {'aria-label': t('stateFilter')},
      ['all', 'active', 'revoked', 'expired', 'used_up'].map(value => h('option', {value}, t(`state.${value}`))));
    const listBox = h('div.list.invite-list');
    const range = h('span.note', '');
    const prev = h('button.btn.btn-quiet.btn-48', {type: 'button', 'aria-label': t('prev'), disabled: true}, t('prev'));
    const next = h('button.btn.btn-quiet.btn-48', {type: 'button', 'aria-label': t('next'), disabled: true}, t('next'));
    let offset = 0;
    let inviteRequest = 0;
    this.secret = h('div');
    const form = h('form.card.stack-12', {autocomplete: 'off', onsubmit: async event => {
      event.preventDefault();
      if (!label.value.trim()) return this.ui.toast(t('purposeRequired'));
      const expiresHours = inviteExpiryHours(expiry.value, customAmount.value, customUnit.value);
      if (expiresHours == null) {
        expiryError.textContent = t('expiryInvalid');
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
        if (!code) throw new Error(t('noCode'));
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
    field(t('field.purpose'), label),
    h('div.grid-2', field(t('field.uses'), uses),
      field(t('field.expiry'), h('div.stack-8', expiry, custom, expiryHint, expiryError)),
      field(t('field.sessions'), sessions), field(t('field.daily'), daily)),
    create);
    const pager = h('div.admin-pager', h('div.row-8', prev, next), range);
    const listHead = h('div.invite-list-head',
      h('div.stack-4', h('div.label', t('records')), h('p.note', t('recordsHint'))),
      h('label.stack-8', h('span.label', t('show')), stateFilter));
    const loadInvites = async (reset = false) => {
      if (reset) offset = 0;
      const request = ++inviteRequest;
      listBox.replaceChildren(h('div.item', h('div.item-sub', t('loading'))));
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
      listBox.replaceChildren(...(invites.length ? invites.map(inv => {
        const exp = typeof inv.expires === 'number' ? inv.expires : Date.parse(inv.expires) / 1000;
        const key = inv.state ?? (inv.revoked ? 'revoked' : exp < now ? 'expired' : inv.uses >= inv.max_uses ? 'used_up' : 'active');
        const live = key === 'active';
        const action = live ? h('button.pill-btn', {type: 'button', 'aria-label': t('revokeLabel', {name: inv.label || inv.id}), onclick: async () => {
          if (!await this.ui.confirm({title: t('revokeTitle'), body: t('revokeBody', {label: inv.label}),
            action: t('revoke'), danger: true})) return;
          try {
            action.disabled = true;
            await this.call(ADMIN_API.revokeInvite(inv.id));
            this.ui.toast(t('revoked'));
            await loadInvites();
          } catch (error) {
            this.ui.toast(error.message);
          } finally {
            action.disabled = false;
          }
        }}, t('revoke')) : h('button.pill-btn.danger-text', {type: 'button', 'aria-label': t('deleteLabel', {name: inv.label || inv.id}), onclick: async () => {
          if (!await this.ui.confirm({title: t('deleteTitle'), body: t('deleteBody', {label: inv.label}),
            action: t('deleteRecord'), danger: true})) return;
          try {
            action.disabled = true;
            await this.call(ADMIN_API.deleteInvite(inv.id));
            this.ui.toast(t('recordDeleted'));
            await loadInvites();
          } catch (error) {
            this.ui.toast(error.message);
          } finally {
            action.disabled = false;
          }
        }}, t('deleteRecord'));
        return h('div.item',
          h('div.item-text',
            h('div.item-title', inv.label || inv.id),
            h('div.item-sub', t('inviteSub', {state: known('state', key) ?? key, uses: inv.uses ?? 0,
              max: inv.max_uses ?? '?', sessions: inv.max_sessions || t('unlimited'), minutes: minutes(inv),
              expires: when(inv.expires)}))),
          h('div.invite-item-actions', action));
      }) : [h('div.item', h('div.item-sub', total ? t('emptyPage') : t('noInvites')))]));
      const first = total ? offset + 1 : 0;
      const last = Math.min(offset + invites.length, total);
      range.textContent = total ? t('range', {first, last, total}) : t('rangeEmpty');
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
      qr.textContent = t('noQr');
    }
    this.secret.replaceChildren(h('div.card.stack-12.secret-card',
      h('div.label', t('newInvite', {label})),
      h('div.row-10.space', h('code.mono.user-code.small-code', code),
        h('button.copy-btn', {type: 'button', 'aria-label': t('copyInvite'), onclick: () => this.copy(code, t('inviteCopied'))}, t('copy'))),
      qr,
      h('p.note', t('secretNote')),
      h('div.row-10',
        h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: () => this.copy(link, t('linkCopied'))}, t('copyLink')),
        h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: () => this.dropSecret()}, t('close')))));
    this.secret.scrollIntoView?.({block: 'start'});
  }

  dropSecret() {
    this.secret?.replaceChildren();
  }

  // ------------------------------------------------------------ users

  renderUsers() {
    const panel = this.panels.users;
    const search = h('input.input', {type: 'search', placeholder: t('searchUsers'), enterkeyhint: 'search'});
    const box = h('div.list');
    const filters = [[t('filter.all'), {}], [t('filter.pending'), {status: 'pending'}], [t('filter.disabled'), {status: 'disabled'}],
      [t('filter.admin'), {role: 'admin'}]];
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
    if (!users.length) return box.replaceChildren(h('div.item', h('div.item-sub', q ? t('noMatch') : t('noUsers'))));
    box.replaceChildren(...users.map(u => this.userItem(u, () => this.loadUsers(box, q, filter))));
  }

  userItem(u, reload) {
    const me = this.auth.user?.id === u.id;
    const badge = h('span.badge', {'data-state': u.status}, STATUS[u.status] ?? u.status);
    const summary = h('button.item.item-button', {type: 'button', 'aria-expanded': 'false'},
      h('div.avatar.avatar-sm', [...(u.display_name || u.id)][0]),
      h('div.item-text',
        h('div.item-title', u.display_name || u.id, u.role === 'admin' ? h('span.role', t('role.admin')) : null, me ? h('span.role', t('me')) : null),
        h('div.item-sub', [sourceLabel(u.source), t('concurrent', {n: u.max_sessions || t('unlimited')}), minutes(u),
          u.used_seconds_today ? t('today', {n: Math.round(u.used_seconds_today / 60)}) : null,
          u.active_sessions ? t('inCallCount', {n: u.active_sessions}) : null].filter(Boolean).join(' · '))),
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
      actions.push(h('button.btn.btn-primary.btn-48.grow', {type: 'button', onclick: () => act('approve', {}, t('approvedToast'))}, t('approve')));
    if (u.status === 'disabled')
      actions.push(h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: () => act('enable', {}, t('enabledToast'))}, t('enable')));
    if (u.status !== 'disabled' && !me)
      actions.push(h('button.btn.btn-danger-outline.btn-48.grow', {type: 'button', onclick: async () => {
        if (!await this.ui.confirm({title: t('disableTitle', {name: u.display_name}),
          body: t('disableBody'), action: t('disable'), danger: true})) return;
        act('disable', {}, t('disabledToast'));
      }}, t('disable')));
    const sessions = h('input.input.mono', {type: 'number', min: 0, max: 1000, value: u.max_sessions ?? 1, inputmode: 'numeric'});
    const daily = h('input.input.mono', {type: 'number', min: 0, max: 1440,
      value: u.daily_minutes ?? Math.round((u.daily_seconds ?? 0) / 60), inputmode: 'numeric'});
    const admin = u.role === 'admin';
    editor.replaceChildren(...[
      h('div.kv-mini.mono', [`ID ${u.id}`, u.created ? t('created', {when: when(u.created)}) : null,
        u.active_devices != null ? t('devices', {n: u.active_devices}) : null,
        u.active_keys != null ? t('keys', {n: u.active_keys}) : null]
        .filter(Boolean).join(' · ')),
      actions.length ? h('div.row-10', actions) : null,
      h('div.grid-2',
        h('label.stack-8', h('span.label', t('field.sessions')), sessions),
        h('label.stack-8', h('span.label', t('field.daily')), daily)),
      h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => act('limits',
        {max_sessions: Math.max(0, Math.round(Number(sessions.value) || 0)),
          daily_minutes: Math.max(0, Math.round(Number(daily.value) || 0))}, t('limitsSaved'))}, t('saveLimits')),
      me ? h('p.note', t('selfNote')) : null,
      h('div.row-10',
        me ? null : h('button.btn.btn-quiet.btn-48.grow', {type: 'button', onclick: async () => {
          if (!await this.ui.confirm({title: t(admin ? 'demoteTitle' : 'promoteTitle', {name: u.display_name}),
            body: admin ? t('demoteBody') : t('promoteBody'),
            action: t('confirm'), danger: true})) return;
          act('role', {role: admin ? 'user' : 'admin'}, admin ? t('demoted') : t('promoted'));
        }}, admin ? t('demote') : t('promote')),
        h('button.btn.btn-danger-outline.btn-48.grow', {type: 'button', onclick: async () => {
          if (!await this.ui.confirm({title: t('logoutTitle', {name: u.display_name}),
            body: me ? t('logoutBodySelf') : t('logoutBody'),
            action: t('logoutAll'), danger: true})) return;
          act('logout', {}, t('loggedOut'));
        }}, t('logoutAll')))].filter(Boolean));
  }

  // ------------------------------------------------------------ live sessions + monitor

  /** 在线: who is connected (name, source, client, mode, start, duration, speaking), the queue, recently ended. */
  async renderSessions(quiet = false) {
    const panel = this.panels.sessions;
    if (this.viewing) return; // a transcript is open; its own timer refreshes it
    if (!quiet) panel.replaceChildren(h('div.list', h('div.item', h('div.item-sub', t('loading')))));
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
    if (!sessions.length) box.append(h('div.item', h('div.item-sub', t('noCalls'))));
    for (const s of sessions) {
      const sid = s.sid ?? s.id;
      const lag = s.input_lag_ms;
      const open = monitor?.enabled ? () => this.openTranscript(sid) : undefined;
      box.append(h('div.item.session-item',
        h(open ? 'button.item-text.item-button.session-open' : 'div.item-text', open ? {type: 'button', onclick: open} : {},
          h('div.item-title', name(s), s.speaking ? h('span.role.speaking', known('speaking', s.speaking) ?? s.speaking) : null),
          h('div.item-sub', sessionFacts(s).join(' · ')),
          h('div.item-sub.mono', [s.codec === 'opus' ? 'Opus' : s.codec ? 'PCM' : null, s.worker,
            lag != null ? t('lag', {n: lag}) : null, s.idle_s > 5 ? t('idle', {n: Math.round(s.idle_s)}) : null]
            .filter(Boolean).join(' · '))),
        h('button.pill-btn.danger-text', {type: 'button', onclick: async () => {
          if (!await this.ui.confirm({title: t('disconnectTitle'), body: t('disconnectBody', {name: name(s)}),
            action: t('disconnect'), danger: true})) return;
          try {
            await this.call(ADMIN_API.disconnect(sid));
            this.ui.toast(t('disconnected'));
            this.renderSessions(true);
            this.loadStatus();
          } catch (error) {
            this.ui.toast(error.message);
          }
        }}, t('disconnect'))));
    }
    parts.push(h('div.label', t('online', {n: sessions.length})), box);
    if (queue.length) {
      parts.push(h('div.label', t('queued', {n: queue.length})), h('div.list', queue.map(q => h('div.item',
        h('div.item-text', h('div.item-title', `${q.position}. ${name(q)}`),
          h('div.item-sub.mono', t('waited', {duration: duration(q.waited_s)})))))));
    }
    if (monitor?.enabled) {
      const hours = Math.round((monitor.keep_seconds ?? 86400) / 3600);
      parts.push(h('div.label', t('recent', {hours, max: monitor.max_sessions ?? 200})),
        h('div.list', recent.length ? recent.map(r => h('button.item.item-button.session-open', {type: 'button',
          onclick: () => this.openTranscript(r.sid)},
          h('div.item-text', h('div.item-title', name(r)),
            h('div.item-sub', [...sessionFacts(r), endReason(r.end_reason)].join(' · '))))) :
          h('div.item', h('div.item-sub', t('noEnded')))));
    }
    parts.push(h('p.note', t('autoRefresh')));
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
    const back = h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.closeTranscript()}, t('backToOnline'));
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
        h('div.item-sub', view.live ? (s.speaking ? t('liveSpeaking', {speaking: known('speaking', s.speaking) ?? s.speaking})
          : t('liveRefresh')) : t('endedReason', {reason: endReason(s.end_reason)})));
      dropped.hidden = !page.dropped;
      dropped.textContent = t('dropped', {n: page.dropped});
      const doc = document.scrollingElement;
      const follow = view.after === 0 || !doc || doc.scrollHeight - doc.scrollTop - doc.clientHeight < 120;
      const entries = list(page, 'entries');
      if (view.after === 0 && !entries.length) lines.replaceChildren(h('p.note', t('noConversation')));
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
    const more = h('button.btn.btn-quiet.btn-48', {type: 'button'}, t('more'));
    // every admin read is audited too; those rows are hidden unless asked for
    const filters = [[t('audit.actions'), ''], [t('audit.invites'), 'invite.'], [t('audit.users'), 'user.'],
      [t('audit.logins'), 'refresh.'], [t('audit.admin'), 'admin.'], [t('audit.all'), '*']];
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
            h('div.item-title', known('action', e.action) ?? e.action),
            h('div.item-sub.mono', [when(e.ts), this.nameOf(e.actor),
              e.user_id && e.user_id !== e.actor ? `→ ${this.nameOf(e.user_id)}` : null, e.ip]
              .filter(Boolean).join(' · ')),
            extra ? h('div.item-sub.mono.wrap', extra) : null)));
      }
      if (!box.childElementCount) box.append(h('div.item', h('div.item-sub', more.hidden === false ? t('onlyViews') : t('noRecords'))));
      offset += entries.length;
      more.hidden = entries.length < PAGE || (total != null && offset >= total);
      more.textContent = total != null ? t('moreCount', {offset, total}) : t('more');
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
      this.ui.toast(t('copyFailed'));
    }
  }
}
