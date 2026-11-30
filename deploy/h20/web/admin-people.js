/*
 * 管理控制台 → 用户 and 邀请码 (accounts). Reads and writes only the gateway's /admin/users and /admin/invites (the
 * contract is at the top of admin.js). 用户: status tabs with counts from /admin/status users[], search, a paged table,
 * batch 批准 for pending accounts, and a drawer per account (facts, limits, account actions, 系统提示词).
 * 邀请码: lifecycle tabs, a paged table with usage and expiry, 撤销 / 删除记录, and 新建邀请码 (admin.js dialog).
 */
import {h, ADMIN_API, systemPromptState, promptSummaryLine, CALL_MODE_NAMES, sourceLabel} from './admin.js';
import {Drawer, drawerSection, facts, listTable, stateBlock, pager, segTabs, toolbar, button, busy, failText,
  confirm, dateTime, fullDateTime, relative, usage, meter, status, twoLine} from './admin-format.js';

const USER_PAGE = 50;
const INVITE_PAGE = 20;
const USER_STATUS = {active: ['ok', '已启用'], pending: ['warn', '待审批'], disabled: ['error', '已停用']};
const ROLE = {admin: '管理员', user: '普通用户'};
export const DISABLE_CHOICES = [['1 小时', 60], ['24 小时', 1440], ['7 天', 10080], ['直到手动恢复', 0]];
export const USER_TABS = [['all', '全部', {}], ['pending', '待审批', {status: 'pending'}], ['active', '已启用', {status: 'active'}],
  ['disabled', '已停用', {status: 'disabled'}], ['admin', '管理员', {role: 'admin'}]];

/** Tab counts from /admin/status users[] (every account's status and role); null when the gateway does not send it. */
export function userCounts(users) {
  if (!Array.isArray(users)) return null;
  return {all: users.length, pending: users.filter(u => u.status === 'pending').length,
    active: users.filter(u => u.status === 'active').length, disabled: users.filter(u => u.status === 'disabled').length,
    admin: users.filter(u => u.role === 'admin').length};
}

/** A user's status cell: dot + words, and until when a temporary disable lasts. */
export function userStatus(u) {
  const [state, text] = USER_STATUS[u.status] ?? ['idle', u.status ?? '—'];
  const until = u.status === 'disabled' && u.disabled_until > 0 ? `至 ${dateTime(u.disabled_until)}` : null;
  return h('span.ap-two', status(state, text), until ? h('span.ap-two-sub', until) : null);
}

const limitText = u => {
  const minutes = u.daily_minutes ?? Math.round((u.daily_seconds ?? 0) / 60);
  return `${u.max_sessions ? `${u.max_sessions} 路` : '不限并发'} · ${minutes ? `每日 ${minutes} 分钟` : '每日不限'}`;
};

/**
 * 停用… : a native menu (keyboard friendly) of how long, then a confirmation. Returns null for the admin's own account
 * (the gateway refuses cannot_modify_self). host: {call, confirm, toast, me}.
 */
export function disableMenu(host, user, label, done, className = 'ap-select-btn ap-danger') {
  if (user === host.me()) return null;
  const select = h('select', {class: className, 'aria-label': `停用 ${label}`},
    h('option', {value: ''}, '停用…'),
    ...DISABLE_CHOICES.map(([text, minutes]) => h('option', {value: String(minutes)}, minutes ? `停用 ${text}` : '停用，直到手动恢复')));
  select.addEventListener('change', async () => {
    if (select.value === '') return;
    const minutes = Number(select.value);
    const text = DISABLE_CHOICES.find(c => c[1] === minutes)?.[0] ?? '';
    select.value = '';
    if (!await host.confirm({title: minutes ? `停用「${label}」${text}？` : `停用「${label}」？`,
      body: (minutes ? `${text}内` : '停用后') + '不能登录、通话或使用服务端工作区，进行中的通话和连接会在几秒内断开。'
        + (minutes ? '到期自动恢复，也可以在「用户」里提前启用。' : '需要在「用户」里手动启用。'),
      action: '停用', danger: true})) return;
    select.disabled = true;
    try {
      await host.call(ADMIN_API.userAction(user, 'disable'), minutes ? {minutes} : {});
      host.toast(minutes ? `已停用 ${text}。` : '已停用。');
      done();
    } catch (error) {
      host.toast(failText(error));
    } finally {
      select.disabled = false;
    }
  });
  return select;
}

// ===================================================================== 用户

export class UsersPage {
  /** admin: the AdminView (call, ui, auth, statusData, loadStatus, select); panel: this page's region. */
  constructor(admin, panel) {
    this.admin = admin;
    this.panel = panel;
    this.tab = 'all';
    this.q = '';
    this.offset = 0;
    this.selected = new Set();
    this.generation = 0;
    this.drawer = new Drawer({label: '用户详情', onClose: () => this.markOpen()});
    this.host = {call: (...a) => admin.call(...a), confirm, toast: t => admin.ui.toast(t),
      me: () => admin.auth.user?.id};
  }

  close() {
    this.generation++;
    this.drawer.close({restoreFocus: false});
  }

  /** preset: 'pending' from the 概览 tile; openId: open that account's drawer once loaded. */
  open({preset, openId} = {}) {
    if (preset) {
      this.tab = preset;
      this.offset = 0;
      this.q = '';
    }
    this.openId = openId;
    this.search = h('input.adm-input.ap-search', {type: 'search', placeholder: '搜索名字或 ID', 'aria-label': '搜索用户',
      enterkeyhint: 'search', value: this.q});
    let timer;
    this.search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        this.q = this.search.value.trim();
        this.offset = 0;
        this.load();
      }, 250);
    });
    this.tabsBox = h('div');
    this.batchBar = h('div.ap-batch', {hidden: true, role: 'region', 'aria-label': '批量操作'});
    this.tableBox = h('div');
    this.pagerBox = h('div');
    this.panel.replaceChildren(
      h('div.ap-page', h('div.ap-list',
        toolbar(this.tabsBox, this.search), this.batchBar, this.tableBox, this.pagerBox), this.drawer.el));
    this.renderTabs();
    this.load();
  }

  renderTabs() {
    const counts = userCounts(this.admin.statusData?.users);
    this.tabsBox.replaceChildren(segTabs({label: '按状态筛选用户', value: this.tab, onChange: id => {
      this.tab = id;
      this.offset = 0;
      this.selected.clear();
      this.renderTabs();
      this.load();
    }, items: USER_TABS.map(([id, label]) => ({id, label, count: counts ? counts[id] : undefined}))}));
  }

  async load() {
    const generation = ++this.generation;
    this.tableBox.replaceChildren(this.table([], {loading: true}));
    const filter = USER_TABS.find(t => t[0] === this.tab)?.[2] ?? {};
    const query = new URLSearchParams({limit: String(USER_PAGE), offset: String(this.offset), ...(this.q ? {q: this.q} : {}), ...filter});
    let data;
    try {
      data = await this.admin.call(['GET', `/admin/users?${query}`]);
    } catch (error) {
      if (generation !== this.generation) return;
      this.pagerBox.replaceChildren();
      return this.tableBox.replaceChildren(this.table([], {node: stateBlock({level: 'error', title: '用户列表读取失败',
        body: failText(error), action: error.status === 403 ? null : button('重试', {onclick: () => this.load()})})}));
    }
    if (generation !== this.generation) return;
    const users = data.users ?? [];
    const total = Number(data.total) || 0;
    if (!users.length && this.offset > 0) {
      this.offset = Math.max(0, this.offset - USER_PAGE);
      return this.load();
    }
    this.users = users;
    this.admin.markUpdated?.();
    for (const key of [...this.selected]) if (!users.some(u => u.id === key && u.status === 'pending')) this.selected.delete(key);
    const filtered = this.q || this.tab !== 'all';
    this.tableBox.replaceChildren(this.table(users, users.length ? null : {node: stateBlock(filtered
      ? {title: this.q ? `没有找到「${this.q}」` : '这个分类下没有用户', body: this.q ? '换个名字或 ID 再试。' : null,
        action: button('查看全部用户', {onclick: () => this.reset()})}
      : {title: '还没有用户', body: '用邀请码邀请第一个用户。', action: button('去生成邀请码', {onclick: () => this.admin.select('invites')})})}));
    this.pagerBox.replaceChildren(users.length ? pager({offset: this.offset, limit: USER_PAGE, shown: users.length, total, unit: '个',
      onPage: offset => {
        this.offset = offset;
        this.load();
      }}) : '');
    this.renderBatch();
    if (this.openId) {
      const u = users.find(x => x.id === this.openId);
      this.openId = undefined;
      if (u) this.openUser(u);
    } else if (this.drawer.isOpen) {
      const u = users.find(x => x.id === this.drawer.key);
      if (u) this.openUser(u, {keepFocus: true});
    }
  }

  reset() {
    this.q = '';
    this.search.value = '';
    this.tab = 'all';
    this.offset = 0;
    this.renderTabs();
    this.load();
  }

  table(users, state) {
    const me = this.host.me();
    const pendingOnly = this.tab === 'pending';
    return listTable({label: '用户列表', rows: users, rowKey: u => u.id, state, selectedKey: this.drawer.key ?? null,
      onRowClick: u => this.openUser(u),
      select: pendingOnly ? {selected: this.selected, selectable: u => u.status === 'pending', onChange: next => {
        this.selected = next;
        this.tableBox.replaceChildren(this.table(this.users, null));
        this.renderBatch();
      }} : null,
      columns: [
        {key: 'name', title: '用户', primary: true, render: u => h('span.ap-user',
          h('span.ap-avatar', {'aria-hidden': 'true'}, [...(u.display_name || u.id)][0]),
          h('span.ap-two', h('span.ap-two-main', h('span.ap-name', u.display_name || u.id),
            u.role === 'admin' ? h('span.ap-tag', '管理员') : null, u.id === me ? h('span.ap-tag', '我') : null,
            systemPromptState(u.system_prompt) ? h('span.ap-tag.ap-prompt-tag', {'data-state': systemPromptState(u.system_prompt).state},
              `提示词·${systemPromptState(u.system_prompt).text}`) : null),
          h('span.ap-two-sub.mono', u.id)))},
        {key: 'status', title: '状态', width: '112px', render: u => userStatus(u)},
        {key: 'source', title: '来源', width: '96px', render: u => sourceLabel(u.source) || '—'},
        {key: 'limits', title: '限额', width: '168px', render: u => limitText(u)},
        {key: 'today', title: '今日用量', width: '160px', render: u => h('span.ap-two',
          meter(usage(u.used_seconds_today, u.daily_minutes ?? Math.round((u.daily_seconds ?? 0) / 60)), '今日用量'),
          u.active_sessions ? h('span.ap-two-sub.ap-live', `通话中 ${u.active_sessions} 路`) : null)},
        {key: 'created', title: '创建时间', width: '120px', render: u => h('span.ap-num', {title: fullDateTime(u.created)}, dateTime(u.created))},
        {key: 'act', title: '操作', width: '120px', actions: true, render: u => h('span.ap-row-actions',
          u.status === 'pending' ? button('批准', {kind: 'primary', label: `批准 ${u.display_name || u.id}`,
            onclick: event => this.approve([u], event.currentTarget)}) : null,
          button('详情', {kind: 'link', label: `查看 ${u.display_name || u.id} 的详情`, onclick: () => this.openUser(u)}))},
      ]});
  }

  renderBatch() {
    const n = this.selected.size;
    this.batchBar.hidden = this.tab !== 'pending' || !n;
    if (this.batchBar.hidden) return this.batchBar.replaceChildren();
    const users = (this.users ?? []).filter(u => this.selected.has(u.id));
    this.batchBar.replaceChildren(h('span', `已选 ${n} 个待审批账号`),
      button(`批准所选（${n}）`, {kind: 'primary', id: 'adminBatchApprove', onclick: event => this.approve(users, event.currentTarget)}),
      button('取消选择', {kind: 'link', onclick: () => {
        this.selected.clear();
        this.tableBox.replaceChildren(this.table(this.users, null));
        this.renderBatch();
      }}));
  }

  /** 批准 one or several pending accounts (one request each, the gateway has no batch call). */
  async approve(users, buttonEl) {
    if (!users.length) return;
    const names = users.map(u => `「${u.display_name || u.id}」`).join('、');
    if (users.length > 1 && !await this.host.confirm({title: `批准 ${users.length} 个账号？`,
      body: `${names}批准后即可登录和通话，使用各自账号上的并发与时长限额。`, action: '批准'})) return;
    await busy(buttonEl, async () => {
      const failed = [];
      for (const u of users) {
        try {
          await this.admin.call(ADMIN_API.userAction(u.id, 'approve'));
        } catch (error) {
          failed.push(`${u.display_name || u.id}：${failText(error)}`);
        }
      }
      const ok = users.length - failed.length;
      this.host.toast(failed.length ? `已批准 ${ok} 个，${failed.length} 个没有批准。${failed.join('；')}` : `已批准 ${ok} 个账号。`);
      this.selected.clear();
      await this.admin.loadStatus();
      this.renderTabs();
      this.load();
    }, '正在批准…');
  }

  markOpen() {
    for (const tr of this.tableBox.querySelectorAll('tr[data-key]')) tr.setAttribute('aria-selected', String(tr.dataset.key === this.drawer.key));
  }

  /** The account's drawer: facts, limits, actions, 系统提示词, and links to its calls and audit rows. */
  openUser(u, {keepFocus = false} = {}) {
    const me = u.id === this.host.me();
    const name = u.display_name || u.id;
    const refresh = async () => {
      await this.admin.loadStatus();
      this.renderTabs();
      this.load();
    };
    const act = async (action, body, done, buttonEl) => busy(buttonEl, async () => {
      try {
        await this.admin.call(ADMIN_API.userAction(u.id, action), body);
        this.host.toast(done);
        refresh();
      } catch (error) {
        this.host.toast(failText(error));
      }
    });
    const actions = [];
    if (u.status === 'pending') actions.push(button('批准', {kind: 'primary', onclick: e => act('approve', {}, '已批准。', e.currentTarget)}));
    if (u.status === 'disabled') actions.push(button('启用', {kind: 'primary', onclick: e => act('enable', {}, '已启用。', e.currentTarget)}));
    if (u.status !== 'disabled') actions.push(disableMenu(this.host, u.id, name, refresh));
    const admin = u.role === 'admin';
    if (!me) actions.push(button(admin ? '取消管理员' : '设为管理员', {onclick: async event => {
      const el = event.currentTarget;
      if (!await this.host.confirm({title: admin ? `取消「${name}」的管理员？` : `设「${name}」为管理员？`,
        body: admin ? '对方将不能再管理用户和邀请码。' : '管理员可以创建邀请码、停用任何账号、断开任何人的通话。',
        action: admin ? '取消管理员' : '设为管理员', danger: true})) return;
      act('role', {role: admin ? 'user' : 'admin'}, admin ? '已取消管理员。' : '已设为管理员。', el);
    }}));
    actions.push(button('全部退出', {kind: 'danger', onclick: async event => {
      const el = event.currentTarget;
      if (!await this.host.confirm({title: `让「${name}」在所有设备上退出？`,
        body: `吊销该用户的全部登录（网页、Pi 设备）${me ? '，包括你现在这台' : ''}。个人密钥不受影响。`,
        action: '全部退出', danger: true})) return;
      act('logout', {}, '已让该用户全部退出。', el);
    }}));

    const daily = u.daily_minutes ?? Math.round((u.daily_seconds ?? 0) / 60);
    const sessions = h('input.adm-input.mono', {type: 'number', min: 0, max: 1000, value: u.max_sessions ?? 1, inputmode: 'numeric',
      id: 'adminUserSessions'});
    const minutes = h('input.adm-input.mono', {type: 'number', min: 0, max: 1440, value: daily, inputmode: 'numeric', id: 'adminUserDaily'});
    const limitError = h('p.ap-field-error', {role: 'alert', hidden: true});
    const save = button('保存限额', {kind: 'primary', id: 'adminUserSaveLimits', disabled: true});
    const values = () => ({max_sessions: Number(sessions.value), daily_minutes: Number(minutes.value)});
    const check = () => {
      const v = values();
      const bad = !Number.isInteger(v.max_sessions) || v.max_sessions < 0 || v.max_sessions > 1000 ? '并发上限填 0–1000 的整数。'
        : !Number.isInteger(v.daily_minutes) || v.daily_minutes < 0 || v.daily_minutes > 1440 ? '每日分钟填 0–1440 的整数。' : '';
      limitError.textContent = bad;
      limitError.hidden = !bad;
      save.disabled = Boolean(bad) || (v.max_sessions === (u.max_sessions ?? 1) && v.daily_minutes === daily);
    };
    sessions.addEventListener('input', check);
    minutes.addEventListener('input', check);
    save.addEventListener('click', event => act('limits', values(), '已保存限额。', event.currentTarget));

    const link = (text, onclick) => h('button.ap-link', {type: 'button', onclick}, text);
    const body = [
      drawerSection('账号信息', facts([
        ['用户 ID', u.id, true], ['角色', ROLE[u.role] ?? u.role], ['来源', sourceLabel(u.source) || '—'],
        ['创建时间', `${fullDateTime(u.created)}（${relative(u.created)}）`],
        ['今日已用', usage(u.used_seconds_today, daily).text], ['正在通话', u.active_sessions ? `${u.active_sessions} 路` : '没有'],
        u.active_devices != null ? ['已登录设备', `${u.active_devices} 个`] : null,
        u.active_keys != null ? ['有效密钥', `${u.active_keys} 个`] : null,
        u.status === 'disabled' && u.disabled_until > 0 ? ['停用到', fullDateTime(u.disabled_until)] : null]),
      h('div.ap-links', link('查看该用户的通话', () => this.admin.select('calls', undefined, {user: u.id})),
        link('查看相关审计记录', () => this.admin.select('audit', undefined, {user: u.id})))),
      drawerSection('限额',
        h('div.ap-form-row',
          h('label.ap-field', {for: sessions.id}, h('span.ap-label', '并发上限'), sessions, h('span.ap-hint', '0 表示不限')),
          h('label.ap-field', {for: minutes.id}, h('span.ap-label', '每日分钟'), minutes, h('span.ap-hint', '0 表示不限'))),
        limitError, h('div.ap-inline-actions', save)),
      drawerSection('账号操作', h('div.ap-inline-actions.ap-wrap', actions.filter(Boolean)),
        me ? h('p.ap-hint', '这是你自己的账号：不能停用自己或取消自己的管理员。') : null),
      u.system_prompt ? this.promptSection(u, refresh) : null,
    ];
    this.drawer.open({key: u.id, title: name, extra: [userStatus(u), u.role === 'admin' ? h('span.ap-tag', '管理员') : null], body});
    if (keepFocus) this.drawer.el.blur();
    this.markOpen();
  }

  /** 系统提示词: state, the text on request (each read is audited), 停用 / 恢复 for calls. */
  promptSection(u, refresh) {
    const summary = u.system_prompt;
    const state = systemPromptState(summary);
    const name = u.display_name || u.id;
    const style = summary.agent_style_length > 0;
    const out = h('div.ap-stack');
    const view = button('查看内容', {onclick: async event => {
      const el = event.currentTarget;
      out.replaceChildren(h('p.ap-hint', {role: 'status'}, '正在读取…'));
      await busy(el, async () => {
        try {
          const data = await this.admin.call(ADMIN_API.systemPrompt(u.id));
          const text = (label, value) => h('div.ap-stack', h('div.ap-label', label), h('div.ap-prompt', value));
          const modes = data.call_prompts ?? {};
          const parts = [
            ...Object.entries(CALL_MODE_NAMES).map(([mode, label]) => modes[mode]
              ? text(`${label} · ${modes[mode].kind === 'replace' ? '整段提示词' : '补充要求'}`, modes[mode].instructions) : null),
            data.agent_style ? text('服务端 Agent 提示词', data.agent_style) : null,
            data.profile ? text('提示词调试台规则（只用于调试台试用）', data.profile.instructions) : null].filter(Boolean);
          out.replaceChildren(...(parts.length ? parts : [h('p.ap-hint', '该用户已删除提示词。')]));
          el.hidden = true;
        } catch (error) {
          out.replaceChildren(h('p.ap-field-error', {role: 'alert'}, `没能读取：${failText(error)}`));
        }
      });
    }});
    view.hidden = !summary.saved && !style;
    const toggle = button(summary.blocked ? '恢复提示词' : '停用提示词', {kind: summary.blocked ? 'quiet' : 'danger', onclick: async event => {
      const el = event.currentTarget;
      const block = !summary.blocked;
      if (block && !await this.host.confirm({title: `停用「${name}」的系统提示词？`,
        body: '从下一次通话起不再使用它和「服务端 Agent 提示词」，进行中的通话不受影响。对方仍可修改，恢复前不会生效。',
        action: '停用提示词', danger: true})) return;
      await busy(el, async () => {
        try {
          await this.admin.call(ADMIN_API.userAction(u.id, block ? 'system-prompt-block' : 'system-prompt-restore'));
          this.host.toast(block ? '已停用该用户的系统提示词。' : '已恢复，下一次通话起按用户的设置使用。');
          refresh();
        } catch (error) {
          this.host.toast(failText(error));
        }
      });
    }});
    return drawerSection('系统提示词',
      h('p.ap-body', state ? status(state.state === 'disabled' ? 'error' : state.state === 'active' ? 'ok' : 'idle', state.text) : null,
        ' ', promptSummaryLine(summary)),
      h('div.ap-inline-actions', view, summary.saved || style || summary.blocked ? toggle : null),
      out, h('p.ap-hint', '查看内容会记入审计。'));
  }
}

// ===================================================================== 邀请码

const INVITE_STATES = {active: ['ok', '有效'], used_up: ['idle', '已用完'], expired: ['idle', '已过期'], revoked: ['error', '已撤销']};
export const INVITE_TABS = [['all', '全部'], ['active', '有效'], ['used_up', '已用完'], ['expired', '已过期'], ['revoked', '已撤销']];

/** An invite's lifecycle state (the gateway sends state; older ones only the raw fields). */
export function inviteState(inv, now = Date.now() / 1000) {
  if (inv.state) return inv.state;
  const exp = typeof inv.expires === 'number' ? inv.expires : Date.parse(inv.expires) / 1000;
  return inv.revoked ? 'revoked' : exp < now ? 'expired' : (inv.uses ?? 0) >= inv.max_uses ? 'used_up' : 'active';
}

export class InvitesPage {
  constructor(admin, panel) {
    this.admin = admin;
    this.panel = panel;
    this.tab = 'all';
    this.offset = 0;
    this.generation = 0;
    this.host = {confirm, toast: t => admin.ui.toast(t)};
  }

  close() {
    this.generation++;
  }

  open() {
    this.tabsBox = h('div');
    this.tableBox = h('div');
    this.pagerBox = h('div');
    const create = button('新建邀请码', {kind: 'primary', id: 'adminInviteNew',
      onclick: () => this.admin.openInviteDialog(() => {
        this.tab = 'all';
        this.offset = 0;
        this.renderTabs();
        this.load();
      })});
    this.admin.setHeader?.({actions: [create]});
    this.panel.replaceChildren(h('div.ap-list', this.tabsBox, this.tableBox, this.pagerBox,
      h('p.ap-hint', '有效的邀请码可以撤销；撤销、过期或用完后可以删除记录，审计记录仍会保留。邀请码本身只在生成时显示一次。')));
    this.renderTabs();
    this.load();
  }

  renderTabs() {
    this.tabsBox.replaceChildren(segTabs({label: '按状态筛选邀请码', value: this.tab, onChange: id => {
      this.tab = id;
      this.offset = 0;
      this.renderTabs();
      this.load();
    }, items: INVITE_TABS.map(([id, label]) => ({id, label}))}));
  }

  async load() {
    const generation = ++this.generation;
    this.tableBox.replaceChildren(this.table([], {loading: true}));
    let data;
    try {
      data = await this.admin.call(ADMIN_API.invites(this.offset, this.tab));
    } catch (error) {
      if (generation !== this.generation) return;
      this.pagerBox.replaceChildren();
      return this.tableBox.replaceChildren(this.table([], {node: stateBlock({level: 'error', title: '邀请码读取失败',
        body: failText(error), action: error.status === 403 ? null : button('重试', {onclick: () => this.load()})})}));
    }
    if (generation !== this.generation) return;
    const invites = data.invites ?? data.items ?? [];
    this.admin.markUpdated?.();
    const total = Number(data.total) || 0;
    if (!invites.length && this.offset > 0) {
      this.offset = Math.max(0, this.offset - INVITE_PAGE);
      return this.load();
    }
    this.tableBox.replaceChildren(this.table(invites, invites.length ? null : {node: stateBlock(this.tab === 'all'
      ? {title: '还没有邀请码', body: '生成邀请码发给要试用的人，对方兑换后即可登录。',
        action: button('新建邀请码', {kind: 'primary', onclick: () => document.getElementById('adminInviteNew')?.click()})}
      : {title: `没有${INVITE_TABS.find(t => t[0] === this.tab)?.[1] ?? ''}的邀请码`,
        action: button('查看全部', {onclick: () => {
          this.tab = 'all';
          this.renderTabs();
          this.load();
        }})})}));
    this.pagerBox.replaceChildren(invites.length ? pager({offset: this.offset, limit: INVITE_PAGE, shown: invites.length, total,
      onPage: offset => {
        this.offset = offset;
        this.load();
      }}) : '');
  }

  table(invites, state) {
    const now = Date.now() / 1000;
    return listTable({label: '邀请码列表', rows: invites, rowKey: inv => inv.id, state, columns: [
      {key: 'label', title: '用途', primary: true, render: inv => twoLine(inv.label || inv.id, inv.label ? inv.id : null, {mono: true})},
      {key: 'state', title: '状态', width: '96px', render: inv => {
        const [s, text] = INVITE_STATES[inviteState(inv, now)] ?? ['idle', inv.state];
        return status(s, text);
      }},
      {key: 'uses', title: '已兑换', width: '128px', render: inv => meter({text: `${inv.uses ?? 0} / ${inv.max_uses ?? '?'} 次`,
        ratio: inv.max_uses ? Math.min(1, (inv.uses ?? 0) / inv.max_uses) : null, level: ''}, '兑换次数')},
      {key: 'limits', title: '账号限额', width: '168px', render: inv => limitText(inv)},
      {key: 'expires', title: '到期', width: '136px', render: inv => {
        const st = inviteState(inv, now);
        return twoLine(h('span.ap-num', {title: fullDateTime(inv.expires)}, dateTime(inv.expires)),
          st === 'active' ? `${relative(inv.expires)}到期` : st === 'expired' ? `${relative(inv.expires)}过期` : null);
      }},
      {key: 'created', title: '创建时间', width: '120px', render: inv => h('span.ap-num', {title: fullDateTime(inv.created)}, dateTime(inv.created))},
      {key: 'act', title: '操作', width: '104px', actions: true, render: inv => this.action(inv, now)},
    ]});
  }

  action(inv, now) {
    const name = inv.label || inv.id;
    if (inviteState(inv, now) === 'active') return button('撤销', {kind: 'danger', label: `撤销邀请码 ${name}`, onclick: async event => {
      const el = event.currentTarget;
      if (!await this.host.confirm({title: '撤销邀请码？', body: `「${name}」撤销后不能再兑换，已兑换的账号不受影响。`,
        action: '撤销', danger: true})) return;
      await busy(el, async () => {
        try {
          await this.admin.call(ADMIN_API.revokeInvite(inv.id));
          this.host.toast('已撤销。');
          this.load();
        } catch (error) {
          this.host.toast(failText(error));
        }
      });
    }});
    return button('删除记录', {kind: 'link-danger', label: `删除邀请码记录 ${name}`, onclick: async event => {
      const el = event.currentTarget;
      if (!await this.host.confirm({title: '删除历史记录？', body: `「${name}」将从邀请码列表移除，审计记录仍会保留。`,
        action: '删除记录', danger: true})) return;
      await busy(el, async () => {
        try {
          await this.admin.call(ADMIN_API.deleteInvite(inv.id));
          this.host.toast('历史记录已删除。');
          this.load();
        } catch (error) {
          this.host.toast(failText(error));
        }
      });
    }});
  }
}
