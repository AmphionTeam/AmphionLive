/*
 * 管理控制台 → 实时通话 (sessions and agents): GET /admin/sessions every 5 s while on screen (pausable), shown as
 * four tabs — 进行中, Agent 连接, 排队, 最近结束 — with 查看对话 (a live transcript drawer that keeps updating while the
 * list refreshes), 断开 / 停止, and 停用…. Contract: top of admin.js.
 */
import {h, ADMIN_API, transcriptLine, sessionFacts, endReason, sourceLabel} from './admin.js';
import {disableMenu} from './admin-people.js';
import {Drawer, drawerSection, facts, listTable, stateBlock, segTabs, toolbar, button, busy, failText,
  confirm, dateTime, fullDateTime, clockDuration, status, twoLine} from './admin-format.js';

const CLIENT_KINDS = {web: '网页', app: '安卓 App', pi: 'Pi'};
const AGENT_KINDS = {server: '服务端工作区', computer: '自己的电脑'};
const MODES = {qa: '语音问答', delegation: 'Agent 委派'};
const SPEAKING = {assistant: '助手在说', user: '用户在说'};
const REFRESH_MS = 5000;

/** The tab counts and capacity line from one /admin/sessions read. */
export function sessionSummary(data) {
  const workers = data.workers ?? [];
  const capacity = workers.reduce((n, w) => n + (w.effective_capacity ?? w.capacity ?? 0), 0);
  return {live: (data.sessions ?? []).length, agents: (data.agents ?? []).length, queue: (data.queue ?? []).length,
    recent: (data.recent ?? []).length, capacity};
}

export class SessionsPage {
  constructor(admin, panel) {
    this.admin = admin;
    this.panel = panel;
    this.tab = 'live';
    this.paused = false;
    this.generation = 0;
    this.drawer = new Drawer({label: '对话内容', onClose: () => this.stopTranscript()});
    this.host = {call: (...a) => admin.call(...a), confirm, toast: t => admin.ui.toast(t),
      me: () => admin.auth.user?.id};
  }

  close() {
    this.generation++;
    clearInterval(this.timer);
    this.timer = undefined;
    this.drawer.close({restoreFocus: false});
  }

  open() {
    this.close();
    this.tabsBox = h('div');
    this.when = h('span.ap-hint', {role: 'status'});
    this.pauseButton = button('暂停刷新', {kind: 'link', onclick: () => this.togglePause()});
    this.capacity = h('span.ap-hint');
    this.body = h('div');
    this.note = h('p.ap-hint');
    this.panel.replaceChildren(h('div.ap-page', h('div.ap-list',
      toolbar(this.tabsBox, [this.capacity, h('span.ap-refresh', this.when, this.pauseButton)]),
      this.body, this.note), this.drawer.el));
    this.body.replaceChildren(this.liveTable([], {loading: true}));
    this.renderTabs();
    this.load();
    this.timer = setInterval(() => !document.hidden && !this.paused && this.load(true), REFRESH_MS);
  }

  togglePause() {
    this.paused = !this.paused;
    this.pauseButton.textContent = this.paused ? '恢复刷新' : '暂停刷新';
    if (!this.paused) this.load(true);
    this.when.textContent = this.paused ? '已暂停自动刷新' : '每 5 秒自动刷新';
  }

  renderTabs() {
    const s = this.data ? sessionSummary(this.data) : null;
    const items = [['live', '进行中', s?.live], ['agents', 'Agent 连接', s?.agents], ['queue', '排队', s?.queue]];
    if (this.data?.monitor?.enabled) items.push(['recent', '最近结束', s?.recent]);
    this.tabsBox.replaceChildren(segTabs({label: '实时通话分类', value: this.tab, onChange: id => {
      this.tab = id;
      this.renderTabs();
      this.renderBody();
    }, items: items.map(([id, label, count]) => ({id, label, count}))}));
  }

  async load(quiet = false) {
    const generation = this.generation;
    let data;
    try {
      data = await this.admin.call(ADMIN_API.sessions());
      await this.admin.loadNames();
    } catch (error) {
      if (generation !== this.generation) return;
      if (quiet && this.data) {
        this.admin.markUpdated?.(this.lastRead, true);
        return;
      }
      clearInterval(this.timer);
      return this.body.replaceChildren(stateBlock({level: 'error', title: '实时通话读取失败', body: failText(error),
        action: error.status === 403 ? null : button('重试', {onclick: () => this.open()})}));
    }
    if (generation !== this.generation) return;
    this.data = data;
    this.lastRead = new Date();
    this.admin.markUpdated?.(this.lastRead);
    this.when.textContent = this.paused ? '已暂停自动刷新' : '每 5 秒自动刷新';
    const sessions = data.sessions ?? [];
    const queue = data.queue ?? [];
    this.admin.showStatus({...(Array.isArray(data.workers) ? {workers: data.workers} : {}), sessions, queue, queue_waiting: queue.length});
    const sum = sessionSummary(data);
    this.capacity.textContent = sum.capacity ? `容量 ${sum.live} / ${sum.capacity} 路` : '';
    if (this.tab === 'recent' && !data.monitor?.enabled) this.tab = 'live';
    this.renderTabs();
    this.renderBody();
    const monitor = data.monitor;
    const hours = Math.round((monitor?.keep_seconds ?? 86400) / 3600);
    this.note.textContent = monitor && monitor.enabled === false ? '对话监控没有开启：这里只显示在线名单，不保存对话内容。'
      : `对话内容仅保存在内存中，${hours} 小时内自动清除（服务重启也会清空），不录音。每次打开某个会话的对话都会记入审计。`;
  }

  name(row) {
    return row.name ?? this.admin.nameOf(row.user);
  }

  renderBody() {
    const d = this.data ?? {};
    const refresh = () => this.load(true);
    const node = {
      live: () => this.liveTable(d.sessions ?? []),
      agents: () => this.agentTable(d.agents ?? [], refresh),
      queue: () => this.queueTable(d.queue ?? []),
      recent: () => this.recentTable(d.recent ?? []),
    }[this.tab]();
    this.body.replaceChildren(node);
  }

  userCell(row) {
    return twoLine(this.name(row), row.source ? sourceLabel(row.source) : null);
  }

  liveTable(rows, state) {
    const watch = this.data?.monitor?.enabled;
    return listTable({label: '进行中的通话', rows, rowKey: s => s.sid ?? s.id, selectedKey: this.drawer.key ?? null,
      onRowClick: watch ? s => this.openTranscript(s.sid ?? s.id) : null,
      state: state ?? (rows.length ? null : {node: stateBlock({title: '现在没有进行中的通话', body: '有人开始通话后会出现在这里。'})}),
      columns: [
        {key: 'user', title: '用户', primary: true, render: s => this.userCell(s)},
        {key: 'client', title: '客户端 · 模式', width: '150px', render: s => twoLine(CLIENT_KINDS[s.client] ?? s.client ?? '—', MODES[s.mode] ?? s.mode)},
        {key: 'start', title: '开始', width: '110px', render: s => h('span.ap-num', {title: fullDateTime(s.started_at)}, s.started_at ? dateTime(s.started_at) : '—')},
        {key: 'dur', title: '时长', width: '80px', render: s => h('span.ap-num', clockDuration(s.duration_s ?? s.age_s))},
        {key: 'state', title: '状态', width: '110px', render: s => s.speaking ? status('ok', SPEAKING[s.speaking] ?? s.speaking)
          : s.idle_s > 5 ? status('idle', `静默 ${Math.round(s.idle_s)} 秒`) : status('ok', '通话中')},
        {key: 'conn', title: '连接', width: '170px', render: s => twoLine(h('span.mono', String(s.worker ?? '—').replace(/^127\.0\.0\.1:/, '实例 ')),
          [s.codec === 'opus' ? 'Opus' : s.codec ? 'PCM' : null, s.input_lag_ms != null ? `延迟 ${s.input_lag_ms} ms` : null].filter(Boolean).join(' · '))},
        {key: 'act', title: '操作', width: '230px', actions: true, render: s => {
          const sid = s.sid ?? s.id;
          return h('span.ap-row-actions',
            watch ? button('查看对话', {kind: 'link', label: `查看 ${this.name(s)} 的对话`, onclick: () => this.openTranscript(sid)}) : null,
            button('断开', {kind: 'danger', label: `断开 ${this.name(s)} 的通话`, onclick: async event => {
              const el = event.currentTarget;
              if (!await this.host.confirm({title: '断开这个通话？', body: `「${this.name(s)}」的通话会立即结束，对方可以重新开始。`,
                action: '断开', danger: true})) return;
              await busy(el, async () => {
                try {
                  await this.admin.call(ADMIN_API.disconnect(sid));
                  this.host.toast('已断开。');
                  this.load(true);
                } catch (error) {
                  this.host.toast(failText(error));
                }
              });
            }}),
            disableMenu(this.host, s.user, this.name(s), () => this.load(true)));
        }},
      ]});
  }

  agentTable(rows, refresh) {
    return listTable({label: 'Agent 连接', className: 'ap-agents', rows, rowKey: a => `${a.user}/${a.agent_id}`,
      state: rows.length ? null : {node: stateBlock({title: '现在没有连着的 Agent',
        body: '用户的电脑连上，或开始一通服务端 Agent 通话后会出现在这里。'})},
      columns: [
        {key: 'user', title: '用户', primary: true, render: a => this.userCell(a)},
        {key: 'kind', title: '类型', width: '128px', render: a => AGENT_KINDS[a.kind] ?? a.kind ?? '—'},
        {key: 'name', title: '名称', render: a => a.agent_name || '—'},
        {key: 'conn', title: '已连接', width: '96px', render: a => h('span.ap-num', clockDuration(a.connected_s))},
        {key: 'state', title: '状态', width: '96px', render: a => a.busy ? status('ok', '通话中') : status('idle', '空闲')},
        {key: 'act', title: '操作', width: '200px', actions: true, render: a => {
          const server = a.kind === 'server';
          return h('span.ap-row-actions', button(server ? '停止' : '断开', {kind: 'danger', label: `断开 ${this.name(a)} 的 Agent`,
            onclick: async event => {
              const el = event.currentTarget;
              if (!await this.host.confirm({title: server ? '停止这个服务端工作区？' : '断开这台电脑？',
                body: server ? `「${this.name(a)}」的服务端工作区会停止，名额立即释放，文件和对话记忆都保留；对方再开始通话时会重新启动。`
                  : `「${this.name(a)}」的这台电脑会断开连接，它的程序可能自动重连；要阻止使用，请停用该用户。`,
                action: server ? '停止' : '断开', danger: true})) return;
              await busy(el, async () => {
                try {
                  await this.admin.call(ADMIN_API.agentDisconnect(a.agent_id), {user: a.user});
                  this.host.toast(server ? '已停止，名额已释放。' : '已断开。');
                  refresh();
                } catch (error) {
                  this.host.toast(failText(error));
                }
              });
            }}), disableMenu(this.host, a.user, this.name(a), refresh));
        }},
      ]});
  }

  queueTable(rows) {
    return listTable({label: '排队中', rows, rowKey: q => q.sid ?? `${q.user}-${q.position}`,
      state: rows.length ? null : {node: stateBlock({title: '没有人在排队', body: '语音实例满载时，新通话会在这里排队等待。'})},
      columns: [
        {key: 'user', title: '用户', primary: true, render: q => this.userCell(q)},
        {key: 'pos', title: '位置', width: '120px', render: q => `第 ${q.position} 位`},
        {key: 'wait', title: '已等待', width: '120px', render: q => h('span.ap-num', clockDuration(q.waited_s))},
      ]});
  }

  recentTable(rows) {
    const monitor = this.data?.monitor ?? {};
    const hours = Math.round((monitor.keep_seconds ?? 86400) / 3600);
    return listTable({label: '最近结束的通话', rows, rowKey: t => t.sid, selectedKey: this.drawer.key ?? null,
      onRowClick: t => this.openTranscript(t.sid),
      state: rows.length ? null : {node: stateBlock({title: '还没有结束的通话', body: `结束后 ${hours} 小时内的通话会列在这里（最多 ${monitor.max_sessions ?? 200} 个）。`})},
      columns: [
        {key: 'user', title: '用户', primary: true, render: t => this.userCell(t)},
        {key: 'client', title: '客户端 · 模式', width: '150px', render: t => twoLine(CLIENT_KINDS[t.client] ?? t.client ?? '—', MODES[t.mode] ?? t.mode)},
        {key: 'start', title: '开始', width: '110px', render: t => h('span.ap-num', {title: fullDateTime(t.started_at)}, t.started_at ? dateTime(t.started_at) : '—')},
        {key: 'dur', title: '时长', width: '80px', render: t => h('span.ap-num', clockDuration(t.duration_s ?? t.age_s))},
        {key: 'end', title: '结束原因', width: '150px', render: t => endReason(t.end_reason)},
        {key: 'act', title: '操作', width: '110px', actions: true, render: t => button('查看对话', {kind: 'link',
          label: `查看 ${this.name(t)} 的对话`, onclick: () => this.openTranscript(t.sid)})},
      ]});
  }

  /** One conversation in the drawer, refreshed every 2.5 s while live (incremental: ?after=<last seq>). */
  async openTranscript(sid) {
    this.stopTranscript();
    const view = {sid, after: 0, live: true};
    this.viewing = view;
    const factsBox = h('div');
    const lines = h('div.ap-transcript', {'aria-live': 'polite'}, h('p.ap-hint', {role: 'status'}, '正在读取对话…'));
    const dropped = h('p.ap-hint', {hidden: true});
    const stateEl = h('span');
    this.drawer.open({key: sid, title: '对话内容', extra: stateEl, body: [factsBox, dropped, drawerSection('对话', lines)],
      foot: h('p.ap-hint', '打开对话会记入审计。对话只保存在内存中，不录音。')});
    this.renderBody();
    const load = async () => {
      if (this.viewing !== view) return;
      let page;
      try {
        page = await this.admin.call(ADMIN_API.transcript(sid, view.after));
      } catch (error) {
        if (this.viewing !== view) return;
        clearInterval(this.transcriptTimer);
        if (view.after === 0) lines.replaceChildren(stateBlock({level: 'error', title: '对话读取失败', body: failText(error),
          action: button('重试', {onclick: () => this.openTranscript(sid)})}));
        return;
      }
      if (this.viewing !== view) return;
      const s = page.session ?? {};
      view.live = s.live !== false;
      this.drawer.title.textContent = s.name ?? this.admin.nameOf(s.user) ?? '对话内容';
      stateEl.replaceChildren(view.live ? status('ok', s.speaking ? `进行中 · ${SPEAKING[s.speaking]}` : '进行中')
        : status('idle', `已结束 · ${endReason(s.end_reason)}`));
      factsBox.replaceChildren(facts([['概要', sessionFacts(s).join(' · ') || '—'],
        ['刷新', view.live ? '每 2.5 秒自动追加' : '通话已结束，不再刷新']]));
      dropped.hidden = !page.dropped;
      dropped.textContent = `更早的 ${page.dropped} 条已超出单个会话的保存上限，不再显示。`;
      const box = this.drawer.body;
      const follow = view.after === 0 || box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      const entries = page.entries ?? [];
      if (view.after === 0) lines.replaceChildren(...(entries.length ? [] : [h('p.ap-hint', '还没有对话内容。')]));
      for (const e of entries) {
        if (e.seq <= view.after) continue;
        lines.querySelector('p.ap-hint')?.remove();
        lines.append(transcriptLine(e));
      }
      view.after = page.last_seq ?? view.after;
      if (follow && entries.length) box.scrollTop = box.scrollHeight;
      if (!view.live) clearInterval(this.transcriptTimer);
    };
    await load();
    clearInterval(this.transcriptTimer);
    if (view.live && this.viewing === view) this.transcriptTimer = setInterval(() => !document.hidden && load(), 2500);
  }

  stopTranscript() {
    clearInterval(this.transcriptTimer);
    this.transcriptTimer = undefined;
    this.viewing = undefined;
    if (this.body && this.data) this.renderBody();
  }
}
