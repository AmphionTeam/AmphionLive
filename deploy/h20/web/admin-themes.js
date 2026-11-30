/*
 * 管理控制台 → 界面模板: the web page's visual themes (themes/manifest.json) and which one everybody gets by default.
 *
 * The default is the 全局设置 parameter ui_theme (global_settings.py), so it shares that page's version check,
 * permissions and audit trail: GET /admin/settings for the current value, version and can_edit, and
 * PUT /admin/settings {version, changes: {ui_theme: <id>}} to change it (super admins only). 全局设置 itself shows the
 * parameter as a line pointing here, so there is one place to change it.
 *
 * Each card: thumbnail, name, one line, state (当前默认 with an icon and words), 预览 (a new tab with ?theme=<id>,
 * this tab only) and 设为默认 (confirm with before / after; a failure stays on screen with 重试 and keeps the choice).
 */
import {h} from './admin.js';
import {stateBlock, status, confirm} from './admin-format.js';
import {SETTINGS_API} from './admin-settings.js';
import {THEME_DEFAULT, loadThemeManifest} from './theme.js';
import {icon} from './ui-icons.js';

export const THEME_KEY = 'ui_theme';

/** 预览 link for a theme: the app's own page with ?theme=<id> (theme-boot.js keeps it for that tab only). */
export function previewHref(id, base = globalThis.location?.href ?? 'http://localhost/app/') {
  const url = new URL('./', base);
  url.search = `?theme=${encodeURIComponent(id)}`;
  return url.pathname + url.search;
}

/**
 * The cards as data: manifest themes joined with the gateway's view of ui_theme.
 * item: the /admin/settings item for ui_theme (undefined on a gateway without it).
 * -> [{id, name, description, thumbnail, dark, current, known, canSet, reason}]
 */
export function themeCards(themes, item, {canEdit = false, available = true} = {}) {
  const current = item?.value ?? THEME_DEFAULT;
  const known = new Set((item?.choices ?? []).map(c => c.value));
  return themes.map(theme => {
    const isCurrent = theme.id === current;
    const listed = !item || known.has(theme.id);
    let reason = '';
    if (!item) reason = '网关还不支持设置默认模板，升级网关后可以在这里切换。';
    else if (!available) reason = '全局设置暂时读不到，现在不能修改默认模板。';
    else if (!canEdit) reason = '设为默认需要超级管理员权限。';
    else if (!listed) reason = '网关的模板清单里还没有这一套，随网页一起发布网关的清单后才能设为默认。';
    return {...theme, current: isCurrent, known: listed, canSet: !isCurrent && !reason, reason: isCurrent ? '' : reason};
  });
}

/** A save failure in words; conflict: offer 载入最新值. Never shows the gateway's error codes. */
export function themeSaveError(error) {
  const code = error?.code;
  if (code === 'version_conflict')
    return {conflict: true, text: '保存前，其他管理员刚修改过全局设置，这次没有保存。点「载入最新值」看到最新的默认模板后，再决定是否切换。'};
  if (code === 'super_admin_required') return {denied: true, text: '你没有修改默认模板的权限，修改没有保存。需要超级管理员授权。'};
  if (code === 'invalid_setting' || code === 'unknown_setting')
    return {text: '网关不认识这一套模板（网关的模板清单和网页不一致），修改没有保存。请先发布网关的模板清单。'};
  if (code === 'settings_unavailable' || error?.status === 503)
    return {text: '全局设置暂时不可用，修改没有保存。请稍后重试。'};
  if (error?.kind === 'network') return {text: '网络连接失败，修改没有保存。'};
  return {text: '保存失败，修改没有保存。请重试。'};
}

export class ThemesView {
  /** admin: the AdminView (call()); ui: {toast} */
  constructor(admin, panel, ui) {
    this.admin = admin;
    this.panel = panel;
    this.ui = ui;
    this.generation = 0;
    this.data = undefined;      // /admin/settings
    this.themes = undefined;    // manifest themes
    this.failure = null;        // {text, conflict, retryId}: stays until dismissed, retried or saved
    this.saving = '';
  }

  close() {
    this.generation += 1;
  }

  async open() {
    const generation = ++this.generation;
    if (!this.data && !this.themes) this.panel.replaceChildren(h('p.note', {role: 'status', id: 'themesLoading'}, '正在读取界面模板…'));
    const [settings, manifest] = await Promise.allSettled([this.admin.call(SETTINGS_API.view()), loadThemeManifest()]);
    if (generation !== this.generation) return;
    this.settingsError = settings.status === 'rejected' ? settings.reason : null;
    this.manifestError = manifest.status === 'rejected' ? manifest.reason : null;
    if (!this.settingsError) this.data = settings.value;
    if (!this.manifestError) this.themes = manifest.value.themes;
    this.render();
  }

  item() {
    return (this.data?.items ?? []).find(i => i.key === THEME_KEY && i.editable);
  }

  render() {
    const retry = () => this.open();
    const retryButton = h('button.adm-btn.adm-btn-default', {type: 'button', id: 'themesRetry', onclick: retry}, '重试');
    if (this.settingsError && !this.data) {
      const status = this.settingsError.status;
      const text = status === 403 ? '没有管理员权限，看不到界面模板。'
        : status === 404 ? '这台服务还没有开放全局设置，暂时不能管理界面模板。' : '界面模板读取失败。';
      return this.panel.replaceChildren(stateBlock({level: 'error', title: text,
        body: status === 403 || status === 404 ? '' : '网络或服务暂时不可用，稍后重试。', action: status === 403 || status === 404 ? null : retryButton}));
    }
    if (this.manifestError && !this.themes) {
      return this.panel.replaceChildren(stateBlock({level: 'error', title: '模板清单读取失败',
        body: '读不到网页的模板清单（themes/manifest.json），所有人仍按当前默认模板显示。', action: retryButton}));
    }
    const item = this.item();
    const canEdit = Boolean(this.data?.can_edit);
    const available = this.data?.available !== false;
    const head = [];
    if (this.settingsError || this.manifestError) head.push(h('div.notice', {'data-level': 'error', role: 'alert'},
      '刷新失败，下面是上次读到的内容。', h('button.text-action.notice-action', {type: 'button', onclick: retry}, '重试')));
    if (!item) head.push(h('div.notice', {role: 'note', id: 'themesNoSetting'},
      '网关还不支持设置默认模板：所有人看到「声波」。可以先预览各模板，升级网关后在这里切换。'));
    else if (!available) head.push(h('div.notice', {'data-level': 'error', role: 'alert'},
      '全局设置暂时读不到，正在运行的服务按上次读到的默认模板继续显示。', h('button.text-action.notice-action', {type: 'button', onclick: retry}, '重试')));
    else if (!canEdit) head.push(h('div.notice', {role: 'note', id: 'themesReadOnly'}, '你可以预览各模板。设为默认需要超级管理员权限。'));
    const cards = themeCards(this.themes ?? [], item, {canEdit, available});
    const current = cards.find(c => c.current);
    const summary = h('p.ap-hint', {id: 'themesSummary'}, [
      `当前默认：${current?.name ?? item?.value ?? '声波'}`,
      item?.source === 'page' && item.updated_by_name ? `由 ${item.updated_by_name} 设置` : null,
      '「预览」只改变你新打开的那个标签页，不影响别人。'].filter(Boolean).join(' · '));
    this.feedback = h('div', {id: 'themesFeedback'});
    this.renderFailure();
    const grid = cards.length
      ? h('ul.tm-grid', {'aria-label': '界面模板'}, cards.map(card => this.card(card)))
      : stateBlock({title: '清单里还没有模板', body: '在 themes/manifest.json 里登记模板后，会出现在这里。'});
    this.panel.replaceChildren(h('div.tm-layout', ...head, summary, this.feedback, grid));
  }

  card(card) {
    const titleId = `themeName-${card.id}`;
    const reasonId = `themeReason-${card.id}`;
    const thumb = card.thumbnail
      ? h('img.tm-thumb', {src: card.thumbnail, alt: `「${card.name}」开始页缩略图`, loading: 'lazy', width: '640', height: '400'})
      : h('div.tm-thumb.tm-thumb-empty', {'aria-hidden': 'true'}, '无缩略图');
    const tags = [card.current ? status('ok', '当前默认') : null, card.dark ? h('span.ap-tag', '深色') : null,
      !card.known ? status('warn', '网关未登记') : null].filter(Boolean);
    const preview = h('a.adm-btn.adm-btn-default.tm-preview', {href: previewHref(card.id), target: '_blank', rel: 'noopener',
      'aria-label': `在新标签页预览「${card.name}」`}, icon('external-link'), h('span', '预览'));
    const saving = this.saving === card.id;
    const setDefault = card.current ? null : h('button.adm-btn.adm-btn-primary.tm-set', {type: 'button', 'data-theme-id': card.id,
      disabled: !card.canSet || Boolean(this.saving), 'aria-describedby': card.reason ? reasonId : undefined,
      onclick: () => this.setDefault(card.id)}, saving ? '正在保存…' : '设为默认');
    return h('li.tm-card', {'data-theme-id': card.id, 'data-current': card.current ? 'true' : undefined, 'aria-labelledby': titleId},
      h('div.tm-thumb-box', thumb),
      h('div.tm-body',
        h('div.tm-title-row', h('h3.tm-name', {id: titleId}, card.name), ...tags),
        card.description ? h('p.tm-desc', card.description) : null,
        card.reason ? h('p.tm-reason', {id: reasonId}, card.reason) : null,
        h('div.tm-actions', preview, setDefault)));
  }

  renderFailure() {
    if (!this.feedback) return;
    const failure = this.failure;
    if (!failure) return this.feedback.replaceChildren();
    const action = failure.conflict
      ? h('button.text-action.notice-action', {type: 'button', id: 'themesReload', onclick: () => this.reloadAfterConflict()}, '载入最新值')
      : failure.retryId ? h('button.text-action.notice-action', {type: 'button', id: 'themesRetrySave', onclick: () => this.setDefault(failure.retryId, {confirmed: true})}, '重试')
        : null;
    const dismiss = h('button.text-action.notice-action', {type: 'button', onclick: () => {
      this.failure = null;
      this.renderFailure();
    }}, '知道了');
    this.feedback.replaceChildren(h('div.notice', {'data-level': 'error', role: 'alert', id: 'themesError'}, failure.text, action, dismiss));
  }

  async reloadAfterConflict() {
    this.failure = null;
    await this.open();
    this.ui.toast('已载入最新值，请核对当前默认模板后再决定是否切换。');
  }

  /** 设为默认: confirm with before / after, save with the version read, read the answer back. */
  async setDefault(id, {confirmed = false} = {}) {
    if (this.saving) return;
    const item = this.item();
    const cards = themeCards(this.themes ?? [], item, {canEdit: Boolean(this.data?.can_edit), available: this.data?.available !== false});
    const target = cards.find(c => c.id === id);
    if (!item || !target || !target.canSet) return;
    const from = cards.find(c => c.current)?.name ?? item.value;
    if (!confirmed) {
      const ok = await confirm({title: `把默认界面模板改为「${target.name}」？`, confirmText: '设为默认',
        body: '保存后，所有人（包括未登录的开始页）下次打开或刷新网页时看到新模板；正在进行的通话不受影响。',
        diff: [['默认界面模板', from, target.name]]});
      if (!ok) return;
    }
    const generation = this.generation;
    this.saving = id;
    this.failure = null;
    this.render();
    try {
      const data = await this.admin.call(SETTINGS_API.save(), {version: this.data.version, changes: {[THEME_KEY]: id}});
      this.saving = '';
      if (generation !== this.generation) return;
      this.data = data;
      this.render();
      const saved = this.item()?.value;
      this.ui.toast(saved === id ? `已设为默认：${target.name}。所有人刷新网页后生效。` : '没有需要保存的修改。');
      // this tab follows the new default too (unless it is previewing another theme)
      document.dispatchEvent(new CustomEvent('livecode:theme-default', {detail: {id: saved}}));
    } catch (error) {
      this.saving = '';
      if (generation !== this.generation) return;
      const failure = themeSaveError(error);
      this.failure = {...failure, retryId: failure.conflict || failure.denied ? '' : id};
      if (failure.denied) return this.open();   // now shown read-only, with the reason; the failure stays above
      this.render();
      this.feedback.querySelector('button')?.focus();
    }
  }
}
