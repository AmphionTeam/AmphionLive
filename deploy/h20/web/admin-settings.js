/*
 * 管理控制台 → 全局设置 (global_settings.py on the gateway). Everyone with role=admin can read; super admins change.
 *
 *   GET  /admin/settings          -> {ok, available, version, can_edit, categories:[{id, label}],
 *                                     items:[{key, category, label, help, effect, editable, ...}]}
 *        editable items: {type: int|float|bool|choice, unit, min, max, step, zero_label, choices:[{value, label}], value, default,
 *                         source: page|config|default, updated, updated_by, updated_by_name}
 *        read-only items: {value_text}; effect gateway_restart | model_restart
 *   PUT  /admin/settings {version, changes:{key: value|null}} -> the same body + changed
 *        errors: 409 version_conflict, 400 invalid_setting|unknown_setting|login_method_required {key, reason},
 *                403 super_admin_required, 503 settings_unavailable
 *   GET  /admin/settings/history?offset&limit -> {ok, total, entries:[{id, ts, actor, actor_name, action,
 *                                     detail:{key, setting, old, new, unit, version}}]}
 *
 * Unsaved edits live in this view (not in storage) and survive switching sections until saved or discarded.
 * Parameters with a page of their own (LINKED: ui_theme -> 界面模板) show here as a line pointing there, so one value
 * is never edited in two places.
 */
import {h} from './admin.js';
import {listTable, stateBlock, status, confirm, dateTime, fullDateTime} from './admin-format.js';

export const SETTINGS_API = {
  view: () => ['GET', '/admin/settings'],
  save: () => ['PUT', '/admin/settings'],
  history: (offset = 0) => ['GET', `/admin/settings/history?limit=${HISTORY_PAGE}&offset=${offset}`],
};
const HISTORY_PAGE = 20;

/** How a change reaches the service, in words (items[].effect). */
export const EFFECTS = {
  runtime: {text: '立即生效', state: 'ok', note: '保存后，新的通话和请求立即使用；进行中的通话不受影响。'},
  gateway_restart: {text: '需重启网关', state: 'warn', note: '网关启动时读取，需重启网关，按发布流程修改。'},
  model_restart: {text: '需重启模型', state: 'warn', note: '模型启动参数，需重启模型，按发布流程修改。'},
};
const SOURCES = {page: '在本页修改', config: '服务器配置', default: '内置默认'};
/** Parameters changed on their own console page: key -> {section, label}. */
export const LINKED = {ui_theme: {section: 'themes', label: '界面模板'}};

/**
 * Audit labels for admin.js's 审计日志: {actions, detail}. A function declaration (initialised before either module
 * runs), so admin.js can merge it while the two modules import each other; it reads no module constant when called.
 */
export function settingsAuditLabels() {
  const plain = v => (v === true ? '开' : v === false ? '关' : v === null ? '默认' : String(v));
  const source = v => ({page: '在本页修改', config: '服务器配置', default: '内置默认'})[v] ?? v;
  return {
    actions: {'settings.update': '修改全局设置', 'settings.reset': '全局设置恢复默认', 'admin.settings.view': '查看全局设置',
      'admin.settings.history': '查看全局设置记录', 'user.super_admin': '超级管理员权限'},
    detail: {setting: ['设置项'], old: ['原值', plain], new: ['新值', plain], unit: ['单位'], version: ['版本'],
      old_source: ['原来源', source], new_source: ['现来源', source], super_admin: ['超级管理员', v => (v ? '授予' : '收回')]},
  };
}

const number = v => (Number.isInteger(v) ? String(v) : String(Math.round(Number(v) * 100) / 100));

/** One value as the page shows it: 开/关, the zero meaning (不排队), or the number with its unit. */
export function formatValue(item, value) {
  if (value === undefined || value === null) return '—';
  if (item.type === 'bool') return value ? '开' : '关';
  if (item.type === 'choice') return item.choices?.find(c => c.value === value)?.label ?? String(value);
  if (Number(value) === 0 && item.zero_label) return item.zero_label;
  return [number(value), item.unit].filter(Boolean).join(' ');
}

/** The allowed values of a number item, e.g. 「5–600 秒，或 0（不断开）」. */
export function rangeText(item) {
  if (item.type === 'bool') return '开或关';
  const unit = item.unit ? ` ${item.unit}` : '';
  const span = item.min != null && item.max != null ? `${number(item.min)}–${number(item.max)}${unit}` : '';
  return item.zero_label ? `${span}，或 0（${item.zero_label}）` : span;
}

/** A typed value from the form control's text: {value} or {error: what to fix}. Mirrors global_settings.Spec.validate. */
export function parseInput(item, raw) {
  if (item.type === 'bool') return {value: raw === true || raw === 'true'};
  const text = String(raw ?? '').trim();
  if (!text) return {error: '请填写一个数值。'};
  const value = Number(text);
  if (!Number.isFinite(value)) return {error: '请填写数字。'};
  if (item.type === 'int' && !Number.isInteger(value)) return {error: '请填写整数。'};
  if (value === 0 && item.zero_label) return {value};
  if ((item.min != null && value < item.min) || (item.max != null && value > item.max))
    return {error: `超出可设范围：${rangeText(item)}。`};
  return {value};
}

/** Unsaved changes against the loaded items: [{item, from, to, reset}] in page order. pending: Map key -> value|null. */
export function pendingDiff(items, pending) {
  const rows = [];
  for (const item of items) {
    if (!pending.has(item.key)) continue;
    const next = pending.get(item.key);
    const to = next === null ? item.default : next;
    const reset = next === null || (to === item.default && item.source === 'page');
    if (to === item.value && !(reset && item.source === 'page')) continue;
    rows.push({item, from: item.value, to, reset});
  }
  return rows;
}

/** A save failure in words; {key, text} marks the field when the gateway named one. */
export function saveError(error) {
  const code = error?.code;
  const key = error?.body?.key;
  if (code === 'version_conflict')
    return {conflict: true, text: '保存前，其他管理员刚修改过全局设置，这次没有保存。你的修改还在页面上，点「载入最新值」看到对方的改动后再保存。'};
  if (code === 'super_admin_required') return {text: '你没有修改全局设置的权限，修改没有保存。需要超级管理员授权。'};
  if (code === 'login_method_required')
    return {key, text: '至少要留一种注册方式：飞书登录没有开放时，不能关闭邀请码注册；两者也不能同时关闭。'};
  if (code === 'invalid_setting' || code === 'unknown_setting')
    return {key, text: code === 'unknown_setting' ? '这一项已不再支持，请刷新页面。' : '这一项的值不符合要求，请按可设范围修改。'};
  if (code === 'settings_unavailable' || error?.status === 503)
    return {text: '全局设置暂时不可用，修改没有保存，内容仍保留在页面上。请稍后重试。'};
  if (error?.kind === 'network') return {text: '网络连接失败，修改没有保存，内容仍保留在页面上。'};
  return {text: `保存失败，修改仍保留在页面上。${error?.message ?? ''}`.trim()};
}

function when(seconds) {
  if (!seconds) return '';
  const d = new Date(seconds * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const effectTag = effect => status(EFFECTS[effect]?.state ?? 'warn', EFFECTS[effect]?.text ?? '只读');

export class SettingsView {
  /** admin: the AdminView (call()); ui: {toast, confirm} */
  constructor(admin, panel, ui) {
    this.admin = admin;
    this.panel = panel;
    this.ui = ui;
    this.pending = new Map();
    this.errors = new Map();
    this.data = undefined;
    this.generation = 0;
    this.history = {entries: [], total: 0, error: null, loading: false};
  }

  close() {
    this.generation += 1;   // late answers for a section no longer on screen are dropped
  }

  async open() {
    const generation = ++this.generation;
    if (!this.data) this.panel.replaceChildren(h('p.note', {role: 'status'}, '正在读取全局设置…'));
    try {
      const data = await this.admin.call(SETTINGS_API.view());
      if (generation !== this.generation) return;
      this.adopt(data);
      this.loadError = null;
    } catch (error) {
      if (generation !== this.generation) return;
      this.loadError = error;
    }
    this.render();
    this.loadHistory(true);
  }

  /** A fresh server view; unsaved edits stay unless the server now has that value already. */
  adopt(data) {
    this.data = data;
    const items = this.editable();
    for (const key of [...this.pending.keys()]) {
      const item = items.find(i => i.key === key);
      if (!item || !data.can_edit) this.pending.delete(key);
    }
    for (const key of [...this.pending.keys()])
      if (!pendingDiff(items, new Map([[key, this.pending.get(key)]])).length) this.pending.delete(key);
  }

  editable() {
    return (this.data?.items ?? []).filter(i => i.editable && !LINKED[i.key]);
  }

  async loadHistory(reset = false) {
    if (this.history.loading) return;
    const generation = this.generation;
    this.history.loading = true;
    const offset = reset ? 0 : this.history.entries.length;
    try {
      const data = await this.admin.call(SETTINGS_API.history(offset));
      if (generation !== this.generation) return;
      this.history = {entries: [...(reset ? [] : this.history.entries), ...(data.entries ?? [])], total: data.total ?? 0,
        error: null, loading: false};
    } catch (error) {
      this.history = {...this.history, error, loading: false};
    } finally {
      this.history.loading = false;
    }
    if (generation === this.generation) this.renderHistory();
  }

  // ------------------------------------------------------------------ rendering

  render() {
    const data = this.data;
    if (!data) {
      const text = this.loadError?.status === 403 ? '没有管理员权限，看不到全局设置。'
        : this.loadError?.status === 404 ? '这台服务还没有开放全局设置。' : `全局设置读取失败：${this.loadError?.message ?? ''}`;
      this.panel.replaceChildren(h('div.notice', {'data-level': 'error', role: 'alert'}, text,
        this.loadError?.status === 403 || this.loadError?.status === 404 ? null
          : h('button.text-action.notice-action', {type: 'button', onclick: () => this.open()}, '重试')));
      return;
    }
    const canEdit = Boolean(data.can_edit);
    const head = [];
    if (this.loadError) head.push(h('div.notice', {'data-level': 'error', role: 'alert'},
      `刷新失败，下面是上次读到的内容：${this.loadError.message}`,
      h('button.text-action.notice-action', {type: 'button', onclick: () => this.open()}, '重试')));
    if (data.available === false) head.push(h('div.notice', {'data-level': 'error', role: 'alert'},
      '可修改的设置暂时读不到，正在运行的服务按上次读到的值继续工作。下面只列出启动配置。',
      h('button.text-action.notice-action', {type: 'button', onclick: () => this.open()}, '重试')));
    else if (!canEdit) head.push(h('div.notice', {role: 'note'}, '你可以查看全局设置。修改需要超级管理员权限。'));
    const latest = this.editable().filter(i => i.source === 'page' && i.updated).sort((a, b) => b.updated - a.updated)[0];
    const summary = h('p.ap-hint', {id: 'settingsSummary'}, [`设置版本 ${data.version ?? 0}`,
      latest ? `最近修改：${latest.updated_by_name ?? latest.updated_by} ${when(latest.updated)}` : '还没有在本页修改过'].join(' · '));
    this.feedback = h('div', {id: 'settingsFeedback'});
    this.bar = h('div.gs-bar-slot', {id: 'settingsSaveBar'});
    this.historyBox = h('section.gs-card', {'aria-labelledby': 'settingsHistoryTitle', id: 'settingsHistory'});
    const categories = (data.categories ?? []).filter(c => (data.items ?? []).some(i => i.category === c.id));
    const sections = categories.map(category => this.section(category, canEdit)).filter(Boolean);
    const jump = (event, target) => {
      event.preventDefault();
      target?.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    };
    const nav = h('nav.gs-nav', {'aria-label': '设置分类'}, categories.map(c => h('a.gs-nav-item', {href: `#settingsCat-${c.id}`,
      onclick: event => jump(event, document.getElementById(`settingsCat-${c.id}`))}, c.label)),
    h('a.gs-nav-item', {href: '#settingsHistory', onclick: event => jump(event, this.historyBox)}, '修改记录'));
    this.panel.replaceChildren(h('div.gs-layout', nav, h('div.gs-main', ...head, summary, this.feedback, ...sections, this.historyBox, this.bar)));
    this.renderBar();
    this.renderHistory();
  }

  section(category, canEdit) {
    const items = (this.data.items ?? []).filter(i => i.category === category.id);
    if (!items.length) return null;
    const title = h('h3.gs-card-title', {id: `settingsCat-${category.id}`}, category.label);
    if (!items[0].editable) {
      const effect = items[0].effect;
      return h('section.gs-card', {'aria-labelledby': title.id, 'data-category': category.id},
        h('header.gs-card-head', h('div.ap-stack', title, h('p.ap-hint', EFFECTS[effect]?.note ?? '')), effectTag(effect)),
        h('dl.gs-rows', items.map(item => h('div.gs-row.gs-row-fixed', {'data-key': item.key},
          h('dt.gs-label', h('span.gs-name', item.label), item.help ? h('span.gs-help', item.help) : null),
          h('dd.gs-value', h('span.gs-readonly', item.value_text ?? '—'))))));
    }
    const runtime = items.every(i => i.effect === 'runtime');
    return h('section.gs-card', {'aria-labelledby': title.id, 'data-category': category.id},
      h('header.gs-card-head', title, runtime ? status('ok', '修改后立即生效') : null),
      h('div.gs-rows', items.map(item => this.row(item, canEdit))));
  }

  /** A parameter changed on its own page: what it is now, and the way there. */
  linkedRow(item) {
    const link = LINKED[item.key];
    const source = item.source === 'page' && (item.updated_by_name || item.updated_by)
      ? `在「${link.label}」修改 · ${item.updated_by_name ?? item.updated_by}${item.updated ? ` ${when(item.updated)}` : ''}` : SOURCES[item.source] ?? '';
    return h('div.gs-row', {'data-key': item.key, 'data-linked': link.section},
      h('div.gs-label', h('span.gs-name', item.label), h('span.gs-help', item.help)),
      h('div.gs-value',
        h('div.gs-input', h('span.gs-readonly', formatValue(item, item.value)),
          h('button.adm-btn.adm-btn-default', {type: 'button', id: `settingLink-${item.key}`,
            onclick: () => this.admin.select(link.section)}, `到「${link.label}」修改`)),
        h('span.gs-meta', `默认 ${formatValue(item, item.default)}`),
        h('span.gs-meta', source)));
  }

  row(item, canEdit) {
    if (LINKED[item.key]) return this.linkedRow(item);
    const pending = this.pending.has(item.key);
    const shown = pending ? (this.pending.get(item.key) ?? item.default) : item.value;
    const errorId = `settingErr-${item.key}`;
    const error = this.errors.get(item.key);
    let control;
    if (!canEdit) control = h('span.gs-readonly', formatValue(item, item.value));
    else if (item.type === 'bool') {
      control = h('select.adm-input.gs-control', {id: `setting-${item.key}`, 'aria-label': item.label,
        'aria-describedby': error ? errorId : undefined, onchange: event => this.edit(item, event.target.value)},
      h('option', {value: 'true'}, '开'), h('option', {value: 'false'}, '关'));
      control.value = String(Boolean(shown));
    } else {
      control = h('input.adm-input.gs-control.mono', {id: `setting-${item.key}`, type: 'number', inputmode: 'decimal',
        min: item.zero_label ? 0 : item.min ?? undefined, max: item.max ?? undefined, step: item.step ?? (item.type === 'int' ? 1 : 'any'),
        'aria-label': item.unit ? `${item.label}（${item.unit}）` : item.label, 'aria-invalid': error ? 'true' : undefined,
        'aria-describedby': error ? errorId : undefined,
        oninput: event => this.edit(item, event.target.value, false), onchange: event => this.edit(item, event.target.value)});
      control.value = this.drafts?.get(item.key) ?? number(shown);
    }
    const source = item.source === 'page'
      ? `在本页修改${item.updated_by_name || item.updated_by ? ` · ${item.updated_by_name ?? item.updated_by}` : ''}${item.updated ? ` ${when(item.updated)}` : ''}`
      : SOURCES[item.source] ?? '';
    const canReset = canEdit && (item.source === 'page' || pending) && !(pending && this.pending.get(item.key) === null);
    const reset = canReset ? h('button.adm-btn.adm-btn-text', {type: 'button', 'aria-label': `${item.label}恢复默认`,
      onclick: () => this.resetItem(item)}, pending && item.source !== 'page' ? '撤销' : '恢复默认') : null;
    return h('div.gs-row', {'data-key': item.key, 'data-pending': pending ? 'true' : undefined},
      h('div.gs-label', h(canEdit ? 'label.gs-name' : 'span.gs-name', canEdit ? {for: `setting-${item.key}`} : {}, item.label,
        pending ? h('span.ap-tag.gs-pending-tag', '未保存') : null), h('span.gs-help', item.help),
      item.effect !== 'runtime' ? effectTag(item.effect) : null),
      h('div.gs-value',
        h('div.gs-input', control, canEdit && item.type !== 'bool' && item.unit ? h('span.gs-unit', item.unit) : null, reset),
        error ? h('p.ap-field-error', {id: errorId, role: 'alert'}, error) : null,
        h('span.gs-meta', `默认 ${formatValue(item, item.default)} · 可设 ${rangeText(item)}`),
        h('span.gs-meta', pending ? `未保存（现在 ${formatValue(item, item.value)}）` : source)));
  }

  /** commit: false while typing (only the error and the bar update, the field keeps focus). */
  edit(item, raw, commit = true) {
    this.drafts ??= new Map();
    const parsed = parseInput(item, raw);
    if (parsed.error) {
      this.errors.set(item.key, parsed.error);
      this.drafts.set(item.key, String(raw));
      this.pending.delete(item.key);
    } else {
      this.errors.delete(item.key);
      this.drafts.delete(item.key);
      if (parsed.value === item.value) this.pending.delete(item.key);   // back to what is saved
      else this.pending.set(item.key, parsed.value);
    }
    if (commit) this.rerenderRow(item);
    else this.updateFieldError(item);
    this.renderBar();
  }

  resetItem(item) {
    this.errors.delete(item.key);
    this.drafts?.delete(item.key);
    if (this.pending.has(item.key) && item.source !== 'page') this.pending.delete(item.key);   // 撤销 an unsaved edit
    else this.pending.set(item.key, null);
    this.rerenderRow(item);
    this.renderBar();
  }

  rerenderRow(item) {
    const old = this.panel.querySelector(`.gs-row[data-key="${CSS.escape(item.key)}"]`);
    const focused = document.activeElement?.id;
    if (old) old.replaceWith(this.row(item, Boolean(this.data.can_edit)));
    if (focused) document.getElementById(focused)?.focus();
  }

  updateFieldError(item) {
    const row = this.panel.querySelector(`.gs-row[data-key="${CSS.escape(item.key)}"]`);
    const input = row?.querySelector('input');
    if (!input) return;
    const errorId = `settingErr-${item.key}`;
    let box = row.querySelector(`#${CSS.escape(errorId)}`);
    const error = this.errors.get(item.key);
    if (!error) {
      box?.remove();
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
      return;
    }
    if (!box) {
      box = h('p.ap-field-error', {id: errorId, role: 'alert'});
      input.closest('.gs-input').after(box);
    }
    box.textContent = error;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', errorId);
  }

  /** The unsaved changes as a diff, with 保存修改 / 放弃修改; empty when nothing is pending. */
  renderBar() {
    if (!this.bar) return;
    const diff = pendingDiff(this.editable(), this.pending);
    const invalid = this.errors.size;
    if (!diff.length && !invalid) return this.bar.replaceChildren();
    const lines = diff.map(({item, from, to, reset}) => h('li', {'data-key': item.key},
      `${item.label}：${formatValue(item, from)} → ${formatValue(item, to)}${reset ? '（恢复默认）' : ''}`));
    const save = h('button.adm-btn.adm-btn-primary', {type: 'button', id: 'settingsSave', disabled: this.saving || !diff.length || invalid > 0,
      onclick: () => this.save()}, this.saving ? '正在保存…' : `保存 ${diff.length} 项修改`);
    const discard = h('button.adm-btn.adm-btn-default', {type: 'button', id: 'settingsDiscard', disabled: this.saving,
      onclick: () => this.discard()}, '放弃修改');
    this.bar.replaceChildren(h('div.gs-bar', {role: 'region', 'aria-label': '未保存的修改'},
      h('div.gs-bar-text',
        h('strong', diff.length ? `未保存的修改（${diff.length} 项）` : '还有填写不正确的项'),
        diff.length ? h('ul.gs-bar-diff', lines) : null,
        invalid ? h('p.ap-field-error', `有 ${invalid} 项填写不正确，改正后才能保存。`) : null),
      h('div.gs-bar-actions', discard, save)));
  }

  discard() {
    this.pending.clear();
    this.errors.clear();
    this.drafts?.clear();
    this.feedback?.replaceChildren();
    this.render();
  }

  async save() {
    const diff = pendingDiff(this.editable(), this.pending);
    if (!diff.length || this.saving) return;
    const ok = await confirm({title: `保存 ${diff.length} 项全局设置？`, confirmText: '保存',
      body: diff.some(d => d.item.effect === 'runtime') ? EFFECTS.runtime.note : '',
      diff: diff.map(({item, from, to, reset}) => [item.label, formatValue(item, from), `${formatValue(item, to)}${reset ? '（默认）' : ''}`])});
    if (!ok) return;
    const changes = Object.fromEntries(diff.map(({item}) => [item.key, this.pending.get(item.key)]));
    const generation = this.generation;
    this.saving = true;
    this.feedback.replaceChildren();
    this.renderBar();
    try {
      const data = await this.admin.call(SETTINGS_API.save(), {version: this.data.version, changes});
      this.pending.clear();
      this.errors.clear();
      this.saving = false;
      if (generation !== this.generation) return;
      this.adopt(data);
      this.render();
      this.ui.toast(data.changed ? `已保存 ${data.changed} 项，已经生效。` : '没有需要保存的修改。');
      this.loadHistory(true);
    } catch (error) {
      this.saving = false;
      if (generation !== this.generation) return;
      const failure = saveError(error);
      if (failure.key && this.pending.has(failure.key)) this.errors.set(failure.key, failure.text);
      if (error?.code === 'super_admin_required') {
        this.pending.clear();
        return this.open().then(() => this.showFailure(failure));
      }
      this.render();
      this.showFailure(failure);
    }
  }

  showFailure(failure) {
    this.feedback.replaceChildren(h('div.notice', {'data-level': 'error', role: 'alert', id: 'settingsError'}, failure.text,
      failure.conflict ? h('button.text-action.notice-action', {type: 'button', id: 'settingsReload', onclick: () => this.reloadKeeping()}, '载入最新值')
        : h('button.text-action.notice-action', {type: 'button', onclick: () => this.feedback.replaceChildren()}, '知道了')));
    this.feedback.querySelector('button')?.focus();
  }

  /** After a conflict: the other admin's values, with this admin's edits still on top for review. */
  async reloadKeeping() {
    this.feedback.replaceChildren();
    await this.open();
    if (this.pending.size) this.ui.toast('已载入最新值，你的修改仍在，请核对后再保存。');
  }

  renderHistory() {
    if (!this.historyBox) return;
    const {entries, total, error} = this.history;
    const title = h('header.gs-card-head', h('h3.gs-card-title', {id: 'settingsHistoryTitle'}, '修改记录'),
      total ? h('span.ap-hint', `共 ${total} 条`) : null);
    if (error && !entries.length) {
      return this.historyBox.replaceChildren(title, stateBlock({level: 'error', title: '修改记录读取失败', body: error.message,
        action: h('button.adm-btn.adm-btn-default', {type: 'button', onclick: () => this.loadHistory(true)}, '重试')}));
    }
    const labels = new Map((this.data?.items ?? []).map(i => [i.key, i]));
    const change = entry => {
      const d = entry.detail ?? {};
      const item = labels.get(d.key) ?? {type: typeof d.new === 'boolean' ? 'bool' : 'float', unit: d.unit};
      return d.new === null && entry.action === 'settings.reset' && !labels.has(d.key)
        ? `${formatValue(item, d.old)} → 默认值` : `${formatValue(item, d.old)} → ${formatValue(item, d.new)}`;
    };
    const more = entries.length < total ? h('button.adm-btn.adm-btn-default', {type: 'button', onclick: () => this.loadHistory()}, '加载更多') : null;
    this.historyBox.replaceChildren(title,
      listTable({label: '全局设置修改记录', rows: entries, rowKey: e => String(e.id),
        state: entries.length ? null : {node: stateBlock({title: '还没有人在本页修改过全局设置。'})}, columns: [
          {key: 'ts', title: '时间', width: '120px', render: e => h('span.ap-num', {title: fullDateTime(e.ts)}, dateTime(e.ts))},
          {key: 'setting', title: '设置项', primary: true, render: e => h('span.ap-two',
            h('span.ap-two-main', e.detail?.setting ?? labels.get(e.detail?.key)?.label ?? '已删除的设置'),
            e.action === 'settings.reset' ? h('span.ap-two-sub', '恢复默认') : null)},
          {key: 'change', title: '修改', render: e => h('span.ap-num', change(e))},
          {key: 'actor', title: '操作者', width: '140px', render: e => e.actor_name ?? (String(e.actor).startsWith('cli:') ? '服务器命令行' : e.actor)},
        ]}),
      ...[error ? h('p.ap-field-error', `更多记录读取失败：${error.message}`) : null,
        more ? h('div.ap-pager', h('span.ap-pager-info', `已显示 ${entries.length} / ${total} 条`), h('span.ap-pager-btns', more)) : null].filter(Boolean));
  }
}
