/*
 * Shared by the 管理控制台 data pages (admin-calls / admin-people / admin-sessions / admin-audit / admin-settings):
 * how times, durations and usage read, and the side drawer the pages open a row in. Pure helpers are unit-tested in
 * test/admin-format.test.mjs; nothing here talks to the gateway.
 */
import {h, statusBadge, dataTable, pagination, tabs, emptyState, errorState, confirmDialog, descriptionList,
  button as admButton} from './admin-ui.js';

const pad = n => String(n).padStart(2, '0');
const toMs = value => {
  if (value == null || value === '') return NaN;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  return Date.parse(value);
};

/** A point in time for tables: 「11-26 04:47」 this year, 「2025-11-26 04:47」 otherwise; seconds on request. */
export function dateTime(value, {seconds = false, now = Date.now()} = {}) {
  const t = toMs(value);
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t);
  const day = d.getFullYear() === new Date(now).getFullYear() ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}`;
}

/** The full stamp for drawers and tooltips: 「2026-11-26 04:47:40」. */
export function fullDateTime(value) {
  const t = toMs(value);
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** How long ago / from now in words: 「刚刚」「12 分钟前」「3 小时后」「5 天前」. */
export function relative(value, now = Date.now()) {
  const t = toMs(value);
  if (!Number.isFinite(t)) return '';
  const diff = (t - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return diff < 0 ? '刚刚' : '1 分钟内';
  const [n, unit] = abs < 3600 ? [Math.round(abs / 60), '分钟'] : abs < 86400 ? [Math.round(abs / 3600), '小时']
    : [Math.round(abs / 86400), '天'];
  return `${n} ${unit}${diff < 0 ? '前' : '后'}`;
}

/** Seconds as 「1:35」 / 「1:02:03」 (tables); null stays 「—」. */
export function clockDuration(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—';
  const s = Math.max(0, Math.round(Number(seconds)));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/** Seconds in words: 「45 秒」「12 分钟」「2 小时 5 分」. */
export function wordsDuration(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—';
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟`;
  const m = Math.round((s % 3600) / 60);
  return `${Math.floor(s / 3600)} 小时${m ? ` ${m} 分` : ''}`;
}

/**
 * Today's usage against the daily limit: {text, ratio (0–1 or null when unlimited), level ('' | 'warn' | 'error')}.
 * used: seconds; limitMinutes: 0 = unlimited.
 */
export function usage(usedSeconds, limitMinutes) {
  const used = Math.round((Number(usedSeconds) || 0) / 60);
  const limit = Number(limitMinutes) || 0;
  if (!limit) return {text: `${used} 分钟`, ratio: null, level: ''};
  const ratio = Math.min(1, used / limit);
  return {text: `${used} / ${limit} 分钟`, ratio, level: ratio >= 1 ? 'error' : ratio >= 0.8 ? 'warn' : ''};
}

/** Usage as its number with a thin bar under it (the text carries the number; the bar only helps scanning). */
export function meter({text, ratio, level}, label) {
  const bar = ratio == null ? null : h('span.adm-meter', {role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100,
    'aria-valuenow': Math.round(ratio * 100), 'aria-valuetext': text, 'data-state': level || 'ok'},
  h('span.adm-meter-track', h('span.adm-meter-fill', {style: `width: ${Math.round(ratio * 100)}%`})));
  return h('span.ap-meter', h('span.ap-meter-text', text), bar);
}

/** A state as icon + words (admin-ui statusBadge). state: ok | warn | error | idle (calm, e.g. a normal end) | unknown. */
export function status(state, text) {
  return statusBadge(state, text);
}

/** Two lines in a cell: the main text and a quieter one under it (an id, a source). */
export function twoLine(main, sub, {mono = false} = {}) {
  return h('span.ap-two', h('span.ap-two-main', main), sub ? h(`span.ap-two-sub${mono ? '.mono' : ''}`, sub) : null);
}

/**
 * The page's side drawer: a non-modal panel on wide screens (the list stays usable), full width on narrow ones.
 * One drawer per page; open() replaces its content. onClose runs when it closes (Esc, ×, or close()).
 */
export class Drawer {
  constructor({label, onClose} = {}) {
    this.onClose = onClose;
    this.title = h('h2.ap-drawer-title', {id: `apDrawer${Drawer.seq = (Drawer.seq ?? 0) + 1}`});
    this.extra = h('div.ap-drawer-extra');
    this.body = h('div.ap-drawer-body');
    this.foot = h('div.ap-drawer-foot', {hidden: true});
    this.closeButton = admButton('', {icon: 'x', label: `关闭${label ?? '详情'}`, onClick: () => this.close()});
    this.el = h('aside.ap-drawer', {role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': this.title.id, hidden: true,
      tabindex: '-1'},
    h('header.ap-drawer-head', h('div.ap-drawer-heading', this.title, this.extra), this.closeButton), this.body, this.foot);
    this.onKey = event => {
      if (event.key === 'Escape' && this.isOpen && !document.querySelector('dialog[open], #sheet:not([hidden])')) this.close();
    };
  }

  get isOpen() {
    return !this.el.hidden;
  }

  /** title: text; extra: nodes beside it (a status); body/foot: nodes. Focus moves into the drawer. */
  open({title, extra = [], body = [], foot = [], key} = {}) {
    if (!this.isOpen) this.returnFocus = document.activeElement;
    this.key = key;
    this.title.textContent = title ?? '';
    this.extra.replaceChildren(...[extra].flat().filter(Boolean));
    this.body.replaceChildren(...[body].flat().filter(Boolean));
    const footer = [foot].flat().filter(Boolean);
    this.foot.replaceChildren(...footer);
    this.foot.hidden = !footer.length;
    this.el.hidden = false;
    document.addEventListener('keydown', this.onKey);
    this.el.focus({preventScroll: true});
  }

  close({restoreFocus = true} = {}) {
    if (!this.isOpen) return;
    this.el.hidden = true;
    this.key = undefined;
    document.removeEventListener('keydown', this.onKey);
    this.onClose?.();
    if (restoreFocus && this.returnFocus?.isConnected) this.returnFocus.focus({preventScroll: true});
  }
}

/** A labelled group inside a drawer. */
export function drawerSection(title, ...children) {
  return h('section.ap-section', title ? h('h3.ap-section-title', title) : null, ...children.flat().filter(Boolean));
}

/** label/value pairs (admin-ui descriptionList); rows with a null value are dropped; [label, value, true] is monospace. */
export function facts(rows) {
  return descriptionList(rows.filter(r => r && r[1] != null && r[1] !== '').map(([label, value, mono]) =>
    [label, mono ? h('span.adm-mono', value) : value]));
}

/**
 * A list table on admin-ui's dataTable, framed as the page's main card.
 *   columns: [{key, title, width?, primary?, actions? (the row's buttons, right-aligned, no label on cards), render(row)}]
 *   rows, rowKey(row), onRowClick?, selectedKey?, label, rowAttrs?(row) -> extra attributes for the <tr>,
 *   select?: {selected: Set, selectable(row), onChange(Set), labelOf(row)} adds a checkbox column (batch actions),
 *   state?: {loading: true} | {node: an empty / error block (stateBlock)} | {error: {title, body?, action?}}
 */
export function listTable({columns, rows = [], rowKey, onRowClick, selectedKey, label, select, state, className = '', rowAttrs}) {
  const cols = columns.map(col => ({key: col.key, label: col.actions ? '' : col.title, width: col.width, primary: col.primary,
    align: col.actions || col.align === 'end' ? 'right' : undefined, render: col.render}));
  if (select) cols.unshift({key: '__select', label: '', width: '36px', render: row => {
    const can = select.selectable?.(row) ?? true;
    const key = rowKey(row);
    const box = h('input.ap-check', {type: 'checkbox', 'aria-label': `选择 ${select.labelOf?.(row) ?? key}`, disabled: !can});
    box.checked = select.selected.has(key);
    box.addEventListener('change', () => {
      const next = new Set(select.selected);
      if (box.checked) next.add(key); else next.delete(key);
      select.onChange(next);
    });
    return box;
  }});
  const table = dataTable({columns: cols, rows: state?.loading ? [] : rows, rowKey, onRowClick, selectedKey: selectedKey ?? undefined,
    caption: label, loading: Boolean(state?.loading), error: state?.node ?? (state?.error ? errorState(state.error) : undefined),
    empty: state?.empty ?? {title: '没有数据'}});
  if (rowAttrs) for (const row of rows) {
    const tr = table.querySelector(`tr[data-key="${CSS.escape(String(rowKey(row)))}"]`);
    for (const [k, v] of Object.entries(rowAttrs(row) ?? {})) if (k === 'class') tr?.classList.add(...String(v).split(' ')); else tr?.setAttribute(k, v);
  }
  return h(`div.ap-table-card${className ? `.${className}` : ''}`, table);
}

/** An empty / error block outside a table. level 'error' for failures. */
export function stateBlock({title, body, action, level} = {}) {
  return (level === 'error' ? errorState : emptyState)({title, body, action});
}

/** Offset pagination (admin-ui pagination), only once the total is known. */
export function pager({offset, limit, total, onPage}) {
  return pagination({total, offset, limit, onChange: onPage});
}

/** Filter tabs with counts (admin-ui tabs): items [{id, label, count?}]; counts come from real reads only. */
export function segTabs({items, value, onChange, label}) {
  return tabs({label, active: value, onChange: id => id !== value && onChange(id),
    items: items.map(item => ({key: item.id, label: item.label, count: item.count}))});
}

/** A toolbar row above a table: filters on the left, page actions on the right. */
export function toolbar(left, right) {
  return h('div.ap-toolbar', h('div.ap-toolbar-left', ...[left].flat().filter(Boolean)),
    h('div.ap-toolbar-right', ...[right].flat().filter(Boolean)));
}

const KINDS = {quiet: 'default', primary: 'primary', danger: 'danger-outline', link: 'text', 'link-danger': 'danger-outline'};
/** A small button (admin-ui button). kind: quiet | primary | danger (outlined) | link. */
export function button(text, {kind = 'quiet', onclick, label, id, disabled, type = 'button'} = {}) {
  const el = admButton(text, {kind: KINDS[kind] ?? kind, onClick: onclick, label, id, disabled, type});
  if (kind === 'link-danger') el.classList.add('ap-btn-compact');
  return el;
}

/** A confirmation (admin-ui confirmDialog), taking the console's older option names too: {title, body, action, danger, diff}. */
export function confirm({title, body, action, confirmText, danger = false, diff}) {
  return confirmDialog({title, body, diff, confirmText: confirmText ?? action ?? '确认', danger});
}

/** Run an async action from a button: disabled while it runs, re-enabled on failure (never left stuck). */
export async function busy(buttonEl, run, busyText) {
  if (buttonEl?.disabled) return undefined;
  const label = buttonEl?.querySelector('span') ?? buttonEl;
  const text = label?.textContent;
  if (buttonEl) {
    buttonEl.disabled = true;
    if (busyText) label.textContent = busyText;
  }
  try {
    return await run();
  } finally {
    if (buttonEl?.isConnected) {
      buttonEl.disabled = false;
      if (busyText) label.textContent = text;
    }
  }
}

/** An action's failure in words (for the toast after a button); unknown errors keep the auth layer's message. */
const ERRORS = {
  cannot_modify_self: '不能对自己的账号执行这个操作。', last_admin: '至少要保留一个启用中的管理员。',
  not_pending: '这个账号已经不是待审批状态，列表已刷新。', super_admin_required: '需要超级管理员权限。',
  invite_active: '有效的邀请码要先撤销，才能删除记录。', not_found: '找不到这条记录，可能已被其他管理员处理。',
  not_admin: '没有管理员权限。', invalid_filter: '筛选条件无效，请清除筛选后重试。',
};
export function failText(error, fallback = '操作失败，请重试。') {
  if (ERRORS[error?.code]) return ERRORS[error.code];
  if (error?.status === 403) return '没有管理员权限。';
  if (error?.kind === 'network') return '网络连接失败，请检查网络后重试。';
  return error?.message || fallback;
}
