/*
 * 本机配置: the page half of control.mjs. Shown only by serve.mjs on this computer, and only when the page was opened
 * with the link serve.mjs prints (#control=<token>); the hosted deployment has no /control/ API and never shows it.
 *
 * The token moves from the address bar into sessionStorage (this tab only) and goes out as X-LiveCode-Control.
 * What the page says is what the server read back: host states come from GET /control/hosts after every action,
 * the settings from GET /control/config after every save.
 */
import {h} from './admin.js';

const TOKEN_KEY = 'livecode.control.token';
const HEADER = 'X-LiveCode-Control';
const MASK = '••••••';

/** FlexiSLM's voices (docs/reference/configuration.md, frontend.voice). */
export const FLEXISLM_VOICES = [
  {id: 'serena', label: 'Serena（默认女声）'}, {id: 'vivian', label: 'Vivian'}, {id: 'sohee', label: 'Sohee'},
  {id: 'ono_anna', label: 'Ono Anna'}, {id: 'ryan', label: 'Ryan'},
];

export const FRONTENDS = [
  {id: '', label: 'ChatGPT 语音登录（默认）', sub: '用 Codex 的 ChatGPT 账号登录，无需填写地址或密钥。'},
  {id: 'amphionlive-1', label: 'AmphionLive-1 · 语音指挥编程', sub: '自己的模型服务器，模型可以把任务交给编程助手。'},
  {id: 'amphionlive-1-qa', label: 'AmphionLive-1 · 语音问答', sub: '自己的模型服务器，只回答问题，不调用工具。'},
  {id: 'openai-realtime', label: 'OpenAI Realtime 接口', sub: '需要 API Key；也可以填兼容接口的地址。'},
];

const FLEXISLM = ['amphionlive-1', 'amphionlive-1-qa'];

/** Takes #control=<token> out of the address bar into this tab's storage; returns the token in use, if any. */
export function takeControlToken(win = window) {
  const fragment = new URLSearchParams(win.location.hash.slice(1));
  const fresh = fragment.get('control');
  if (fresh) {
    fragment.delete('control');
    const rest = fragment.toString();
    win.history.replaceState(null, '', `${win.location.pathname}${win.location.search}${rest ? `#${rest}` : ''}`);
    try {
      win.sessionStorage.setItem(TOKEN_KEY, fresh);
    } catch {
      // storage blocked: the token lasts for this page only
    }
    return fresh;
  }
  try {
    return win.sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export class ControlApi {
  constructor(token, fetchImpl = (...args) => globalThis.fetch(...args)) {
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  async call(method, path, body) {
    const headers = {[HEADER]: this.token};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await this.fetchImpl(path, {method, headers, cache: 'no-store', credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body)});
    } catch {
      throw Object.assign(new Error('连不上本机服务：serve.mjs 可能已经停了。在终端重新运行它，再用新打印的链接打开。'), {code: 'offline'});
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw Object.assign(new Error(data.message || `请求失败（${response.status}）`),
        {code: data.error, status: response.status, hint: data.hint, output: data.output});
    }
    return data;
  }
}

function badge(state, text) {
  return h('span.badge', {'data-state': state}, text);
}

function steps(lines, copy) {
  return h('div.stack-8', lines.map(line => /^[a-z]/.test(line) || line.startsWith('pnpm')
    ? h('div.codebox', h('code.mono', line),
      h('button.copy-btn', {type: 'button', 'aria-label': '复制命令', title: '复制命令', onclick: () => copy(line)}, '复制'))
    : h('p.body-14', line)));
}

function hostState(host) {
  if (!host.installed) {
    return {state: 'disabled', badge: host.id === 'dsh' ? '未找到 DSH' : `未安装 ${host.name}`,
      sub: host.reason ?? ''};
  }
  const own = [host.version && `${host.name} ${host.version}`, host.plugin.installed &&
    `LiveCode ${host.plugin.version ?? ''}`.trim()].filter(Boolean).join(' · ');
  if (host.id === 'pi') {
    return host.plugin.installed
      ? {state: 'active', badge: '已配置', sub: `${own} · ${host.plugin.route === 'npm' ? '发布版' : '源码'}`}
      : {state: 'pending', badge: '未装插件', sub: own || 'Pi 已安装'};
  }
  if (host.id === 'claude') {
    if (host.plugin.installed && host.plugin.configured) return {state: 'active', badge: '已配置', sub: own};
    if (host.plugin.installed) return {state: 'pending', badge: '未自动加载', sub: `${own} · 启动时需要 --plugin-dir`};
    return {state: 'pending', badge: '未装插件', sub: own};
  }
  if (host.plugin.installed && host.plugin.configured) return {state: 'active', badge: '已配置', sub: own};
  return {state: 'pending', badge: '需手动安装', sub: own || host.reason || ''};
}

function confirmText(host) {
  if (host.id === 'pi') {
    return {title: '为 Pi 安装 LiveCode？', action: '安装',
      body: '将运行 pi install npm:@amphionteam/livecode-pi。装好后重启 Pi，输入 /live 开始语音。',
      note: '包是私有的，需要 ~/.npmrc 里有 GitHub packages 的 token。'};
  }
  const install = host.plugin.installed ? '' : '运行 npm install -g @amphionteam/livecode-claude，并';
  return {title: '为 Claude Code 配置 LiveCode？', action: '配置',
    body: `将${install}在 ${host.plugin.profile} 末尾加三行（export CLAUDE_CODE_PLUGIN_DIRS=…），以后启动的 Claude Code 都会加载 LiveCode，不用再加 --plugin-dir。删掉这三行即可撤销。`,
    note: host.plugin.installed ? '' : '包是私有的，需要 ~/.npmrc 里有 GitHub packages 的 token。'};
}

export class ControlView {
  /** ui: {toast(text), confirm({title, body, action, note}) -> Promise<bool>, copy(text)} */
  constructor(root, api, ui) {
    this.root = root;
    this.api = api;
    this.ui = ui;
    this.hosts = undefined;
    this.models = undefined;
    this.config = undefined;
    this.errors = {};
    this.results = {}; // host id -> {ok, message, changes, hint, output}
    this.running = '';
    this.draft = undefined; // the settings form while it differs from what was read
    this.saving = false;
    this.saveResult = undefined;
  }

  /** The token is good: the entry may be shown. */
  async available() {
    try {
      await this.api.call('GET', '/control/session');
      return true;
    } catch (error) {
      this.sessionError = error;
      return false;
    }
  }

  async open() {
    this.slots = undefined;
    this.render();
    await Promise.all([this.loadHosts(), this.loadModels(), this.loadConfig()]);
  }

  async load(name, path) {
    this.errors[name] = undefined;
    try {
      this[name] = await this.api.call('GET', path);
    } catch (error) {
      this.errors[name] = error;
    }
    this.render(name === 'config' ? 'settings' : name);
  }

  loadHosts() { return this.load('hosts', '/control/hosts'); }
  loadModels() { return this.load('models', '/control/models'); }
  async loadConfig() {
    await this.load('config', '/control/config');
    if (this.config) this.draft = this.formFrom(this.config);
    this.render('settings');
  }

  formFrom(config) {
    const f = config.frontend ?? {};
    return {provider: config.frontend ? (f.provider ?? 'openai-realtime') : '', websocketUrl: f.websocketUrl ?? '',
      baseUrl: f.baseUrl ?? '', model: f.model ?? '', voice: f.voice ?? '', promptLanguage: f.promptLanguage ?? '', apiKey: ''};
  }

  // ---------------------------------------------------------- render

  /** Redraws one part (or all): a host check finishing must not take the focus out of the settings form. */
  render(part) {
    if (!this.slots) {
      this.slots = {alert: h('div'), hosts: h('div'), models: h('div'), settings: h('div')};
      this.root.replaceChildren(
        h('p.body-14', '在这里设置一次，Pi、Claude Code、Codex CLI 和 DSH 下次开始语音时都会用同一份设置。'),
        ...Object.values(this.slots));
    }
    const unauthorized = Object.values(this.errors).find(error => error?.status === 401 || error?.code === 'offline');
    this.slots.alert.replaceChildren(...(unauthorized
      ? [h('div.notice', {'data-level': 'error', role: 'alert'}, unauthorized.message)] : []));
    this.slots.alert.hidden = !unauthorized;
    if (!part || part === 'hosts') this.slots.hosts.replaceChildren(this.renderHosts());
    if (!part || part === 'models') this.slots.models.replaceChildren(this.renderModels());
    if (!part || part === 'settings' || (part === 'models' && !this.draft?.websocketUrl)) this.slots.settings.replaceChildren(this.renderSettings());
  }

  section(title, action, ...body) {
    return h('section.stack-10.control-section', h('div.row-10.space', h('h2.h1-18', title), action), ...body);
  }

  refreshButton(label, onclick) {
    const button = h('button.icon-btn', {type: 'button', 'aria-label': label, title: label, onclick});
    button.append(this.ui.icon('refresh-cw'));
    return button;
  }

  renderHosts() {
    const refresh = this.refreshButton('重新检测各端', () => this.loadHosts());
    if (this.errors.hosts) return this.section('各端插件', refresh, h('div.notice', {'data-level': 'error'}, this.errors.hosts.message));
    if (!this.hosts) return this.section('各端插件', refresh, h('p.note', {role: 'status'}, '正在检测本机的 Pi、Claude Code、DSH、Codex CLI…'));
    return this.section('各端插件', refresh, h('div.list.host-list', this.hosts.hosts.map(host => this.renderHost(host))));
  }

  renderHost(host) {
    const state = hostState(host);
    const result = this.results[host.id];
    const running = this.running === host.id;
    const done = state.state === 'active';
    const action = host.configurable && !done
      ? h('button.btn.btn-primary.btn-48.host-action', {type: 'button', disabled: Boolean(this.running),
        onclick: () => this.configure(host)}, running ? '正在配置…' : (host.id === 'pi' ? '一键安装' : '一键配置'))
      : null;
    const manual = !done && !host.configurable
      ? h('details.host-steps', h('summary', '手动安装步骤'), steps(host.manual, text => this.ui.copy(text)),
        host.reason && host.installed ? h('p.note', host.reason) : null)
      : null;
    return h('div.host', {'data-host': host.id},
      h('div.host-head',
        h('div.item-text', h('span.item-title', host.name), state.sub ? h('span.item-sub', state.sub) : null),
        badge(state.state, state.badge)),
      action, running ? h('p.note', {role: 'status'}, '正在运行安装命令，可能要一两分钟…') : null,
      result ? this.renderResult(result) : null, manual);
  }

  renderResult(result) {
    return h('div.notice', {'data-level': result.ok ? 'info' : 'error', role: result.ok ? 'status' : 'alert'},
      h('div', result.message),
      ...(result.changes ?? []).map(change => h('div.note', `· ${change}`)),
      result.hint ? h('div', result.hint) : null,
      result.output ? h('details', h('summary.note', '命令输出'), h('pre.mono.control-output', result.output)) : null);
  }

  async configure(host) {
    if (this.running) return;
    if (!(await this.ui.confirm(confirmText(host)))) return;
    this.running = host.id;
    this.results[host.id] = undefined;
    this.render('hosts');
    try {
      const data = await this.api.call('POST', `/control/hosts/${host.id}/configure`, {});
      this.results[host.id] = {ok: true, message: data.message, changes: data.changes};
    } catch (error) {
      this.results[host.id] = {ok: false, message: error.message, hint: error.hint, output: error.output};
    }
    this.running = '';
    await this.loadHosts();
  }

  renderModels() {
    const refresh = this.refreshButton('重新检测模型服务', () => {
      this.models = undefined;
      this.render('models');
      this.loadModels();
    });
    if (this.errors.models) return this.section('模型服务', refresh, h('div.notice', {'data-level': 'error'}, this.errors.models.message));
    if (!this.models) return this.section('模型服务', refresh, h('p.note', {role: 'status'}, '正在检测…'));
    return this.section('模型服务', refresh, h('div.list', this.models.targets.map(target => {
      const [state, text] = !target.probed ? ['', '不检测']
        : target.ready ? ['ok', `就绪 · ${target.latencyMs} ms`]
          : target.status === 401 || target.status === 403 ? ['ok', `可连接，需要密钥 · ${target.latencyMs} ms`]
            : target.reachable ? ['down', target.status === 503 ? '服务在，模型还没就绪' : `异常（HTTP ${target.status}）`]
              : ['down', target.error ?? '连不上'];
      return h('div.item.model-item',
        h('div.item-text', h('span.item-title', target.label),
          h('span.item-sub.mono.model-url', target.url ?? target.source),
          target.note ? h('span.item-sub', target.note) : null),
        h('span.model-state', h('span.dot', {'data-state': state}), text));
    })));
  }

  renderSettings() {
    const title = '语音设置（各端共用）';
    if (this.errors.config) return this.section(title, null, h('div.notice', {'data-level': 'error'}, this.errors.config.message));
    if (!this.config || !this.draft) return this.section(title, null, h('p.note', {role: 'status'}, '正在读取…'));
    const config = this.config;
    if (!config.built) {
      return this.section(title, null, h('div.notice', {'data-level': 'warn'},
        '保存设置要用到各端共用的校验代码，需要先构建：在仓库根目录运行 pnpm install && pnpm build，然后重启 serve.mjs。'));
    }
    if (config.invalid) {
      return this.section(title, null, h('div.notice', {'data-level': 'error'},
        `${config.path} 现在无法读取，为免覆盖你的内容，这里先不改它。请手动修好后点刷新：${config.invalid}`),
      h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.loadConfig()}, '刷新'));
    }
    const d = this.draft;
    const set = (key, value) => {
      d[key] = value;
      this.saveResult = undefined;
    };
    const provider = h('div.chips.frontend-chips', {role: 'radiogroup', 'aria-label': '语音模型'}, FRONTENDS.map(option =>
      h('button.chip', {type: 'button', role: 'radio', 'aria-checked': String(d.provider === option.id),
        onclick: () => { set('provider', option.id); this.render('settings'); }}, option.label)));
    const chosen = FRONTENDS.find(option => option.id === d.provider) ?? FRONTENDS[0];
    const field = (key, label, attrs = {}, note) => h('label.stack-8', h('span.label', label),
      h('input.input.mono', {value: d[key], autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...attrs,
        oninput: event => set(key, event.target.value)}), note ? h('span.note', note) : null);
    const webModel = this.models?.targets?.find(target => target.id === 'web')?.url;
    const fields = [];
    if (FLEXISLM.includes(d.provider)) {
      fields.push(field('websocketUrl', '模型地址（WebSocket）', {type: 'url', required: true, placeholder: webModel ?? 'ws://127.0.0.1:8765'},
        webModel && !d.websocketUrl ? '网页问答现在用的是上面「网页问答用的模型服务」的地址，插件一般也填它。' : null));
      fields.push(h('div.stack-8', h('span.label', '音色'), h('div.chips', {role: 'radiogroup', 'aria-label': '音色'},
        FLEXISLM_VOICES.map(voice => h('button.chip', {type: 'button', role: 'radio',
          'aria-checked': String((d.voice || 'serena') === voice.id),
          onclick: () => { set('voice', voice.id); this.render('settings'); }}, voice.label)))));
      fields.push(h('label.stack-8', h('span.label', '系统提示词语言'), h('select.input', {onchange: event => set('promptLanguage', event.target.value)},
        [['', '服务器默认'], ['zh', '中文'], ['en', 'English']].map(([value, text]) =>
          h('option', {value, selected: d.promptLanguage === value}, text)))));
    } else if (d.provider === 'openai-realtime') {
      fields.push(field('baseUrl', '接口地址（可不填）', {type: 'url', placeholder: 'https://api.openai.com/v1'}));
      fields.push(field('model', '模型（可不填）', {placeholder: 'gpt-realtime-2.1-mini'}));
      fields.push(field('voice', '音色（可不填）', {placeholder: 'marin'}));
      const saved = config.apiKey?.set;
      fields.push(field('apiKey', `API Key（保存在 ~/.config/livecode/.env 的 ${config.apiKey?.env ?? 'LIVECODE_REALTIME_API_KEY'}）`,
        {type: 'password', placeholder: saved ? '已保存，留空则不修改' : '必填', autocomplete: 'new-password'},
        saved ? null : '还没有保存 API Key，不填的话语音会启动失败。'));
    }
    const save = h('button.btn.btn-primary.btn-52', {type: 'submit', disabled: this.saving}, this.saving ? '正在保存…' : '保存');
    const form = h('form.card.stack-16', {autocomplete: 'off', onsubmit: event => {
      event.preventDefault();
      this.save();
    }},
    h('div.stack-8', h('span.label', '语音模型'), provider, h('p.note', chosen.sub)),
    ...fields,
    this.saveResult ? h('div.notice', {'data-level': this.saveResult.ok ? 'info' : 'error',
      role: this.saveResult.ok ? 'status' : 'alert'}, this.saveResult.message) : null,
    save,
    h('p.note.mono.config-path', `写入 ${config.path}`),
    config.other?.length ? h('p.note', `文件里的其他设置（${config.other.join('、')}）会原样保留。`) : null,
    h('p.note', '项目目录里的 .livecode.json 会覆盖这里的语音模型；在那个项目里开始语音时以它为准。'));
    return this.section(title, null, form);
  }

  async save() {
    if (this.saving) return;
    const d = this.draft;
    const saved = this.config.frontend;
    if (!d.provider && saved && !(await this.ui.confirm({title: '改回 ChatGPT 语音登录？', action: '改回',
      body: '将删除配置文件里的 frontend 设置（地址、模型、音色等），各端改用 ChatGPT 语音登录。已保存的 API Key 不受影响。'}))) return;
    let frontend = null;
    if (d.provider) {
      // Keep the keys this form does not show; an emptied field means "use the default".
      frontend = {...(saved ?? {}), provider: d.provider};
      const shown = FLEXISLM.includes(d.provider) ? ['websocketUrl', 'voice', 'promptLanguage'] : ['baseUrl', 'model', 'voice'];
      for (const key of shown) frontend[key] = d[key] || null;
    }
    const body = {frontend};
    if (d.provider === 'openai-realtime' && d.apiKey && d.apiKey !== MASK) body.apiKey = d.apiKey;
    this.saving = true;
    this.saveResult = undefined;
    this.render('settings');
    try {
      this.config = await this.api.call('PUT', '/control/config', body);
      this.draft = this.formFrom(this.config);
      this.saveResult = {ok: true, message: '已保存。各端下次开始语音时生效，不用重启。'};
      this.loadModels();
    } catch (error) {
      this.saveResult = {ok: false, message: error.message};
    }
    this.saving = false;
    this.render('settings');
  }
}
