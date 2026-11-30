/*
 * 管理控制台 → 审计日志: GET /admin/audit?offset&limit&action=<prefix>&user=<id> (user matches actor or target).
 * Category tabs, a person filter, a paged table, and a drawer with one entry's full detail. Every read of this list
 * writes an admin.audit.list row at the top, so later pages are offset by how much the total grew since page one.
 */
import {h, ADMIN_API, auditDetail, auditActionLabel} from './admin.js';
import {Drawer, drawerSection, facts, listTable, stateBlock, pager, segTabs, toolbar, button, failText,
  dateTime, fullDateTime, relative} from './admin-format.js';

const PAGE = 50;
export const AUDIT_TABS = [['key', '关键操作', ''], ['invite', '邀请码', 'invite.'], ['user', '用户', 'user.'],
  ['login', '登录', 'refresh.'], ['admin', '管理', 'admin.'], ['settings', '全局设置', 'settings.'], ['all', '全部（含查看）', '']];
/** Reads an admin makes while browsing (each list open is audited); hidden under 关键操作. */
export const isViewEntry = e => /^admin\.(users|invites|sessions|audit|calls)\.list$|^admin\.(model|settings)\.view$|^admin\.status$|^admin\.services$|^admin\.settings\.history$/
  .test(e.action ?? '');

export class AuditPage {
  constructor(admin, panel) {
    this.admin = admin;
    this.panel = panel;
    this.tab = 'key';
    this.user = '';
    this.offset = 0;
    this.generation = 0;
    this.drawer = new Drawer({label: '审计详情', onClose: () => this.markOpen()});
  }

  close() {
    this.generation++;
    this.drawer.close({restoreFocus: false});
  }

  /** user: show this account's rows (actor or target), from 用户 → 查看相关审计记录. */
  async open({user} = {}) {
    if (user !== undefined) {
      this.user = user;
      this.offset = 0;
      this.baseTotal = undefined;
    }
    this.tabsBox = h('div');
    this.userBox = h('div.ap-filter');
    this.hint = h('p.ap-hint');
    this.tableBox = h('div');
    this.pagerBox = h('div');
    this.panel.replaceChildren(h('div.ap-page', h('div.ap-list', toolbar(this.tabsBox, this.userBox), this.hint, this.tableBox,
      this.pagerBox), this.drawer.el));
    this.renderTabs();
    await this.admin.loadNames();
    this.renderUser();
    this.load();
  }

  renderTabs() {
    this.tabsBox.replaceChildren(segTabs({label: '按类别筛选审计记录', value: this.tab, onChange: id => {
      this.tab = id;
      this.reload();
    }, items: AUDIT_TABS.map(([id, label]) => ({id, label}))}));
    this.hint.textContent = this.tab === 'key' ? '不含管理员打开列表、查看状态等只读记录；要看这些，选「全部（含查看）」。'
      : this.tab === 'all' ? '包括管理员打开各列表时自动记下的查看记录。' : '按操作类别筛选，含这一类的查看记录。';
  }

  renderUser() {
    const names = [...(this.admin.names ?? new Map()).entries()].sort((a, b) => a[1].localeCompare(b[1], 'zh'));
    if (this.user && !names.some(([id]) => id === this.user)) names.unshift([this.user, this.user]);
    const select = h('select.adm-input', {id: 'auditUser', 'aria-label': '按人筛选'},
      h('option', {value: ''}, '所有人'), names.map(([id, name]) => h('option', {value: id}, name)));
    select.value = this.user;
    select.addEventListener('change', () => {
      this.user = select.value;
      this.renderUser();
      document.getElementById('auditUser')?.focus();
      this.reload();
    });
    this.userBox.replaceChildren(...[h('label.ap-inline-label', {for: 'auditUser'}, '相关的人'), select,
      this.user ? button('清除', {kind: 'link', onclick: () => {
        this.user = '';
        this.renderUser();
        this.reload();
      }}) : null].filter(Boolean));
  }

  reload() {
    this.offset = 0;
    this.baseTotal = undefined;
    this.drawer.close({restoreFocus: false});
    this.renderTabs();
    this.load();
  }

  async load() {
    const generation = ++this.generation;
    const prefix = AUDIT_TABS.find(t => t[0] === this.tab)?.[2] ?? '';
    // this list's own reads land on top (admin.audit.list, written after each answer): skip what was added since page one
    const ownRows = (prefix === '' || prefix === 'admin.') && (!this.user || this.user === this.admin.auth.user?.id) ? 1 : 0;
    const shift = this.offset && this.baseTotal != null && this.total != null ? Math.max(0, this.total - this.baseTotal + ownRows) : 0;
    this.tableBox.replaceChildren(this.table([], {loading: true}));
    let data;
    try {
      const [method, path] = ADMIN_API.audit(this.offset + shift, prefix);
      data = await this.admin.call([method, `${path}${this.user ? `&user=${encodeURIComponent(this.user)}` : ''}`]);
    } catch (error) {
      if (generation !== this.generation) return;
      this.pagerBox.replaceChildren();
      return this.tableBox.replaceChildren(this.table([], {node: stateBlock({level: 'error', title: '审计记录读取失败',
        body: failText(error), action: error.status === 403 ? null : button('重试', {onclick: () => this.load()})})}));
    }
    if (generation !== this.generation) return;
    const all = data.entries ?? data.items ?? [];
    this.admin.markUpdated?.();
    this.total = data.total ?? null;
    if (!this.offset) this.baseTotal = this.total;
    const entries = this.tab === 'key' ? all.filter(e => !isViewEntry(e)) : all;
    const hidden = all.length - entries.length;
    this.entries = entries;
    const filtered = this.user || this.tab !== 'all';
    this.tableBox.replaceChildren(this.table(entries, entries.length ? null : {node: stateBlock(all.length
      ? {title: '这一页只有查看记录', body: '已按「关键操作」隐藏。翻到下一页继续找，或选「全部（含查看）」。'}
      : {title: filtered ? '没有符合条件的记录' : '还没有审计记录', action: filtered ? button('清除筛选', {onclick: () => {
        this.user = '';
        this.tab = 'all';
        this.renderUser();
        this.reload();
      }}) : null})}));
    this.pagerBox.replaceChildren(h('div.ap-pager-row',
      hidden ? h('span.ap-hint', `本页隐藏了 ${hidden} 条查看记录`) : h('span'),
      pager({offset: this.offset, limit: PAGE, shown: all.length, total: this.total == null ? null : Math.max(0, this.total - shift),
        onPage: offset => {
          this.offset = offset;
          this.load();
        }})));
    if (this.drawer.isOpen && !entries.some(e => String(e.id) === this.drawer.key)) this.drawer.close({restoreFocus: false});
  }

  who(id) {
    return id == null || id === '' ? '—' : this.admin.nameOf(id) || '—';
  }

  table(entries, state) {
    return listTable({label: '审计记录', rows: entries, rowKey: e => String(e.id), state, selectedKey: this.drawer.key ?? null,
      onRowClick: e => this.openEntry(e), columns: [
        {key: 'ts', title: '时间', width: '150px', render: e => h('span.ap-num', {title: fullDateTime(e.ts)}, dateTime(e.ts, {seconds: true}))},
        {key: 'action', title: '操作', primary: true, width: '180px', render: e => h('span.ap-name', auditActionLabel(e.action))},
        {key: 'actor', title: '操作者', width: '140px', render: e => this.who(e.actor)},
        {key: 'target', title: '对象', width: '140px', render: e => (e.user_id && e.user_id !== e.actor ? this.who(e.user_id) : '—')},
        {key: 'detail', title: '详情', render: e => h('span.ap-clamp', auditDetail(e.detail) || '—')},
        {key: 'ip', title: 'IP', width: '128px', render: e => h('span.mono.ap-sub-text', e.ip || '—')},
      ]});
  }

  markOpen() {
    for (const tr of this.tableBox?.querySelectorAll('tr[data-key]') ?? []) tr.setAttribute('aria-selected', String(tr.dataset.key === this.drawer.key));
  }

  openEntry(e) {
    const detail = auditDetail(e.detail);
    this.drawer.open({key: String(e.id), title: auditActionLabel(e.action), body: [
      drawerSection(null, facts([
        ['时间', `${fullDateTime(e.ts)}（${relative(e.ts)}）`],
        ['操作者', this.who(e.actor)],
        ['对象', e.user_id && e.user_id !== e.actor ? this.who(e.user_id) : '—'],
        ['IP', e.ip || '—', true]])),
      drawerSection('详情', detail ? h('ul.ap-detail-list', detail.split(' · ').map(part => h('li', part)))
        : h('p.ap-hint', '这条记录没有更多信息。')),
      e.actor && this.admin.names?.has(e.actor) ? h('div.ap-links', h('button.ap-link', {type: 'button', onclick: () => {
        this.user = e.actor;
        this.renderUser();
        this.reload();
      }}, `只看「${this.who(e.actor)}」相关的记录`)) : null,
    ]});
    this.markOpen();
  }
}
