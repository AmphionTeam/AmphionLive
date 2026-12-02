/*
 * 本机配置: the page half of control.mjs. Shown only by serve.mjs on this computer, and only when the page was opened
 * with the link serve.mjs prints (#control=<token>); the hosted deployment has no /control/ API and never shows it.
 *
 * The token moves from the address bar into sessionStorage (this tab only) and goes out as X-LiveCode-Control.
 * What the page says is what the server read back: host states come from GET /control/hosts after every action,
 * the settings from GET /control/config after every save.
 */
import {h} from './admin.js';
import {VOICES} from './client.js';
import {language, messages} from './i18n.js';
import TEXT from './locales/control.js';

const t = messages(TEXT);

const TOKEN_KEY = 'livecode.control.token';
const HEADER = 'X-LiveCode-Control';
const LANGUAGE_HEADER = 'X-LiveCode-Language';
const MASK = '••••••';

export const FRONTENDS = [
  {id: '', label: t('frontend.chatgpt'), sub: t('frontend.chatgptSub')},
  {id: 'amphionlive-1', label: t('frontend.delegation'), sub: t('frontend.delegationSub')},
  {id: 'amphionlive-1-qa', label: t('frontend.qa'), sub: t('frontend.qaSub')},
  {id: 'openai-realtime', label: t('frontend.openai'), sub: t('frontend.openaiSub')},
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
    const headers = {[HEADER]: this.token, [LANGUAGE_HEADER]: language};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await this.fetchImpl(path, {method, headers, cache: 'no-store', credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body)});
    } catch {
      throw Object.assign(new Error(t('api.offline')), {code: 'offline'});
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw Object.assign(new Error(data.message || t('api.failed', {status: response.status})),
        {code: data.error, status: response.status, hint: data.hint, output: data.output, changes: data.changes, command: data.command});
    }
    return data;
  }
}

function badge(state, text) {
  return h('span.badge', {'data-state': state}, text);
}

function steps(lines, copy, allCommands = false) {
  return h('div.stack-8', lines.map(line => allCommands || /^[a-z]/.test(line) || line.startsWith('pnpm')
    ? h('div.codebox', h('code.mono', line),
      h('button.copy-btn', {type: 'button', 'aria-label': t('copyCommand'), title: t('copyCommand'), onclick: () => copy(line)}, t('copy')))
    : h('p.body-14', line)));
}

export function hostState(host) {
  if (!host.installed) {
    return {state: 'disabled', badge: host.id === 'dsh' ? t('host.noDsh') : t('host.notInstalled', {name: host.name}),
      sub: host.reason ?? ''};
  }
  const own = [host.version && `${host.name} ${host.version}`, host.plugin.installed &&
    `AmphionLive ${host.plugin.version ?? ''}`.trim()].filter(Boolean).join(' · ');
  if (host.id === 'pi') {
    return host.plugin.installed
      ? {state: 'active', badge: t('host.configured'), sub: `${own} · ${host.plugin.route === 'npm' ? t('host.published') : t('host.source')}`}
      : {state: 'pending', badge: t('host.noPlugin'), sub: own || t('host.installed', {name: 'Pi'})};
  }
  if (host.id === 'claude') {
    if (host.plugin.installed && host.plugin.configured) return {state: 'active', badge: t('host.configured'), sub: own};
    if (host.plugin.installed) return {state: 'pending', badge: t('host.notAutoloaded'), sub: `${own} · ${t('host.needsPluginDir')}`};
    return {state: 'pending', badge: t('host.noPlugin'), sub: own};
  }
  if (host.id === 'dsh') {
    const route = host.plugin.route === 'source' ? ` · ${t('host.source')}` : host.plugin.route === 'npm' ? ` · ${t('host.published')}` : '';
    // A source link downloads Electron when the pet first starts; only the published package needs it ahead.
    const ready = host.plugin.electron || host.plugin.route === 'source';
    if (host.plugin.installed && host.plugin.configured && ready) return {state: 'active', badge: t('host.configured'), sub: `${own}${route}`};
    if (host.plugin.installed && host.plugin.configured) return {state: 'pending', badge: t('host.noPetRuntime'), sub: `${own}${route}`};
    if (host.plugin.source && !host.configurable) return {state: 'pending', badge: t('host.handMade'), sub: own || host.reason || ''};
    return {state: 'pending', badge: t('host.noPlugin'), sub: own || t('host.installed', {name: 'DSH'})};
  }
  if (host.plugin.installed && host.plugin.configured && host.plugin.commands) {
    return {state: 'active', badge: t('host.pluginEnabled'), sub: `${own} · ${t('host.codexHooks')}`};
  }
  if (host.plugin.installed && !host.plugin.commands) return {state: 'pending', badge: t('host.notOnPath'), sub: own};
  if (host.plugin.installed) return {state: 'pending', badge: t('host.notEnabled'), sub: own};
  return {state: 'pending', badge: t('host.noPlugin'), sub: own || host.reason || ''};
}

function confirmText(host) {
  if (host.id === 'pi') {
    return {title: t('confirm.piTitle'), action: t('confirm.install'), body: t('confirm.piBody'), note: t('confirm.privateNote')};
  }
  if (host.id === 'dsh') {
    const steps = host.plugin.installed && host.plugin.configured
      ? t('confirm.dshElectron')
      : t('confirm.dshFull', {profile: host.profile});
    return {title: t('confirm.dshTitle'), action: t('confirm.install'), body: t('confirm.dshBody', {steps}),
      note: host.running ? t('confirm.dshRunning') : t('confirm.dshQuit')};
  }
  if (host.id === 'codex') {
    return {title: t('confirm.codexTitle'), action: t('confirm.configure'),
      body: t(host.plugin.commands ? 'confirm.codexBody' : 'confirm.codexBodyLink'), note: t('confirm.codexNote')};
  }
  return {title: t('confirm.claudeTitle'), action: t('confirm.configure'),
    body: t(host.plugin.installed ? 'confirm.claudeBody' : 'confirm.claudeBodyInstall', {profile: host.plugin.profile}),
    note: host.plugin.installed ? '' : t('confirm.privateNote')};
}

export class ControlView {
  /**
   * root: one element for every part, or {alert, hosts, models, settings, updates}, an element for each.
   * ui: {toast(text), confirm({title, body, action, note}) -> Promise<bool>, copy(text)}
   */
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
    this.openHosts = new Set(); // host rows opened to their details, kept open across redraws
    this.openGuides = new Set(); // host rows showing how to install from source (Set up)
    this.launchFolder = '~';
    this.codexCheck = null;
    this.setupSince = Date.now();
    this.checkingCodex = false;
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
      baseUrl: f.baseUrl ?? '', model: f.model ?? '', voice: f.voice ?? '', promptLanguage: f.promptLanguage ?? '', apiKey: '',
      language: config.language ?? 'auto'};
  }

  // ---------------------------------------------------------- render

  /** Redraws one part (or all): a host check finishing must not take the focus out of the settings form. */
  render(part) {
    if (!this.slots && typeof this.root.replaceChildren !== 'function') {
      // Each part in a place of its own (the settings page splits them between the front end and the backend).
      this.slots = {...this.root};
    } else if (!this.slots) {
      this.slots = {alert: h('div'), hosts: h('div'), models: h('div'), settings: h('div'), updates: h('div')};
      this.root.replaceChildren(
        h('p.body-14', t('intro')),
        ...Object.values(this.slots));
    }
    const unauthorized = Object.values(this.errors).find(error => error?.status === 401 || error?.code === 'offline');
    this.slots.alert.replaceChildren(...(unauthorized
      ? [h('div.notice', {'data-level': 'error', role: 'alert'}, unauthorized.message)] : []));
    this.slots.alert.hidden = !unauthorized;
    if (!part || part === 'hosts') this.slots.hosts.replaceChildren(this.renderHosts());
    if (!part || part === 'models') this.slots.models.replaceChildren(this.renderModels());
    if (!part || part === 'updates') this.slots.updates.replaceChildren(this.renderUpdates());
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
    const refresh = this.refreshButton(t('hosts.refresh'), () => this.loadHosts());
    if (this.errors.hosts) return this.section(t('hosts.title'), refresh, h('div.notice', {'data-level': 'error'}, this.errors.hosts.message));
    if (!this.hosts) return this.section(t('hosts.title'), refresh, h('p.note', {role: 'status'}, t('hosts.loading')));
    return this.section(t('hosts.title'), refresh, h('div.list.host-list', this.hosts.hosts.map(host => this.renderHost(host))));
  }

  renderHost(host) {
    const state = hostState(host);
    const result = this.results[host.id];
    const running = this.running === host.id;
    const done = state.state === 'active';
    const action = host.configurable && !done
      ? h('button.btn.btn-primary.btn-44.host-action', {type: 'button', disabled: Boolean(this.running),
        onclick: () => this.configure(host)}, running ? t('hosts.configuring') : (['pi', 'dsh'].includes(host.id) ? t('hosts.install') : t('hosts.configure')))
      : null;
    const warning = host.id === 'dsh' && host.running && host.configurable && !done && !running
      ? h('div.notice', {'data-level': 'warn'}, t('hosts.dshRunning')) : null;
    const manual = !done && !host.configurable
      ? h('details.host-steps', h('summary', t('hosts.manual')), steps(host.manual, text => this.ui.copy(text)),
        host.reason && host.installed ? h('p.note', host.reason) : null)
      : null;
    // Only one host is the agent backend at a time: of those set up, one is picked (ui.chosenHost), the rest wait.
    const chosen = done && this.ui.chosenHost?.() === host.id;
    const pick = done && this.ui.chooseHost
      ? h('input.host-pick', {type: 'radio', name: 'agent-backend', checked: chosen, title: t('hosts.pick', {name: host.name}),
        'aria-label': t('hosts.pick', {name: host.name}), onclick: event => {
          event.stopPropagation();
          this.ui.chooseHost(host.id);
          this.render('hosts');
        }})
      : null;
    // Set up: every way to install into this host, in the row: one click where 本机配置 can do it, then from source,
    // for a coding agent or by hand (ui.installGuide).
    const guide = this.ui.installGuide?.(host.id) ?? null;
    const setupOpen = this.openGuides.has(host.id);
    const setup = action || manual || guide ? h('button.pill-btn.host-setup', {type: 'button', 'aria-expanded': String(setupOpen),
      onclick: event => {
        event.preventDefault();
        event.stopPropagation();
        if (setupOpen) this.openGuides.delete(host.id);
        else {
          this.openGuides.add(host.id);
          this.openHosts.add(host.id);
          if (host.id === 'codex' && done && !this.codexCheck) void this.checkCodex();
        }
        this.render('hosts');
      }}, t('hosts.setup')) : null;
    const panel = setupOpen ? h('div.host-guide', action, warning, manual,
      host.id === 'codex' && done ? this.codexSetup() : null,
      guide ? (host.id === 'codex' && done
        ? h('details.host-steps', h('summary', t('hosts.fromSource')), guide)
        : h('div.stack-8', h('span.label', t('hosts.fromSource')), guide)) : null) : null;
    // A row opens to what the host runs on: its program, the plugin, the model its agent uses, the voice model.
    const details = host.details?.length
      ? h('dl.host-details', host.details.map(row => h('div', h('dt', row.label), h(row.mono ? 'dd.mono' : 'dd', row.value)))) : null;
    return h('details.host', {'data-host': host.id, open: this.openHosts.has(host.id),
      ontoggle: event => (event.currentTarget.open ? this.openHosts.add(host.id) : this.openHosts.delete(host.id))},
    h('summary.host-head', pick,
      h('div.item-text', h('span.item-title', host.name), state.sub ? h('span.item-sub', state.sub) : null),
      chosen ? badge('active', t('host.active')) : badge(done ? 'idle' : state.state, state.badge), setup),
    details, panel, host.launchable ? this.renderLaunch(host) : null,
    running ? h('p.note', {role: 'status'}, t('hosts.running')) : null,
    result ? this.renderResult(result) : null);
  }

  /** Launch: the host in a new terminal window, in a folder, with voice on as it starts. */
  renderLaunch(host) {
    const result = this.results[`launch:${host.id}`];
    const folder = h('input.input.mono', {value: this.launchFolder, placeholder: '~/projects/my-site', autocomplete: 'off',
      spellcheck: 'false', 'aria-label': t('launch.folder'), oninput: event => { this.launchFolder = event.target.value; }});
    return h('div.host-launch',
      h('span.label', t('launch.title')),
      h('div.row-10', folder, h('button.btn.btn-primary.btn-44', {type: 'button', disabled: Boolean(this.running),
        onclick: () => this.launch(host)}, t('launch.button')),
      h('button.btn.btn-outline.btn-44', {type: 'button', disabled: Boolean(this.running), title: t('launch.signInNote'),
        onclick: () => this.launch(host, {signIn: true})}, t('launch.signIn'))),
      h('p.note', t('launch.note', {name: host.name})),
      result ? this.renderResult(result) : null);
  }

  /**
   * Launch, or Sign in & launch: Pi signs in to the account first (/live login), and voice comes on once its code is
   * approved; this page approves it by itself when it is signed in to that account (ui.watchLogin).
   */
  async launch(host, {signIn = false} = {}) {
    const key = `launch:${host.id}`;
    this.results[key] = undefined;
    try {
      const approveHere = signIn && Boolean(this.ui.canApproveLogin?.());
      const data = await this.api.call('POST', `/control/hosts/${host.id}/launch`, {folder: this.launchFolder, signIn, approveHere});
      this.results[key] = {ok: true, message: signIn ? `${data.message} ${t(approveHere ? 'launch.signInHere' : 'launch.signInBrowser')}` : data.message};
      this.ui.chooseHost?.(host.id); // the host just launched is the one at work
      if (signIn) this.ui.watchLogin?.();
    } catch (error) {
      this.results[key] = {ok: false, message: error.message, output: error.output,
        hint: error.command ? t('launch.manual', {command: error.command}) : undefined};
    }
    this.render('hosts');
  }

  renderResult(result) {
    return h('div.notice', {'data-level': result.ok ? 'info' : 'error', role: result.ok ? 'status' : 'alert'},
      h('div', result.message),
      ...(result.changes ?? []).map(change => h('div.note', `· ${change}`)),
      result.hint ? h('div', result.hint) : null,
      result.output ? h('details', h('summary.note', t('hosts.output')), h('pre.mono.control-output', result.output)) : null);
  }

  async checkCodex(test = false, model) {
    if (this.checkingCodex) return;
    this.checkingCodex = true;
    this.render('hosts');
    try {
      const next = await this.api.call('POST', '/control/hosts/codex/check', {test, model});
      if (!test && next.skill && next.tools && !next.missingHooks.length && !next.review.length && this.codexCheck?.turn?.state === 'passed') {
        next.turn = this.codexCheck.turn;
        next.testedModel = this.codexCheck.testedModel;
      }
      this.codexCheck = next;
    } catch (error) {
      this.codexCheck = {error: error.message};
    } finally {
      this.checkingCodex = false;
      this.render('hosts');
    }
  }

  codexSetup() {
    const check = this.codexCheck;
    const box = h('div.stack-8', h('strong', t('wizard.title')));
    const note = text => box.append(h('p.note', text));
    const commands = (...values) => box.append(steps(values, value => this.ui.copy(value), true));
    const button = (label, click) => box.append(h('button.pill-btn', {type:'button', onclick:click}, label));
    if (this.checkingCodex) {
      box.append(h('p.note', {role:'status'}, t('wizard.checking')));
      return box;
    }
    if (check?.error) note(check.error);
    if (!check || check.error) {
      button(t('wizard.recheck'), () => this.checkCodex());
      return box;
    }
    if (!check.skill || !check.tools || check.missingHooks.length) {
      note(t('wizard.repair'));
      commands('livecode-codex install');
    } else if (check.review.length) {
      note(t('wizard.trust', {events:check.review.map(e => e[0].toUpperCase() + e.slice(1)).join(', ')}));
      commands('/hooks');
    } else {
      note(t('wizard.verified'));
      const state = check.turn?.state;
      if (state === 'passed') {
        note(t('wizard.passed'));
        if (check.voice && check.voice.state !== 'firstCall') {
          note(t('wizard.voice.' + check.voice.state));
          if (check.voice.state === 'voiceLogin') commands(`codex -c 'cli_auth_credentials_store="file"' login`);
          if (check.voice.state !== 'healthy') button(t('wizard.recheck'), () => this.checkCodex());
        }
        note(t('wizard.terminal'));
        commands(check.testedModel ? 'codex -m ' + check.testedModel : 'codex');
        if (check.activity?.call?.at >= this.setupSince) {
          note(t('wizard.callObserved', {cwd:check.activity.call.cwd}));
        } else {
          if (!(check.activity?.status?.at >= this.setupSince)) {
            note(t('wizard.nativeStatus'));
            commands('$live status');
          } else note(t('wizard.statusObserved', {cwd:check.activity.status.cwd}));
          note(t('wizard.firstCall'));
          commands('$live');
          button(t('wizard.checkCall'), () => this.checkCodex());
        }
      } else {
        if (state) note(t('wizard.' + state));
        if (state === 'login') commands('codex login');
        if (state === 'model') commands('/model');
        if (state === 'context') commands('$live status');
        note(t('wizard.testNote', {cwd:check.cwd}));
        button(t('wizard.test'), () => this.checkCodex(true));
        if (state === 'model' && check.suggestedModel)
          button(t('wizard.testModel', {model:check.suggestedModel}), () => this.checkCodex(true, check.suggestedModel));
      }
    }
    if (!check.turn || check.turn.state !== 'passed') button(t('wizard.recheck'), () => this.checkCodex());
    return box;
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
      this.results[host.id] = {ok: false, message: error.message, hint: error.hint, output: error.output, changes: error.changes};
    }
    this.running = '';
    await this.loadHosts();
    if (host.id === 'codex' && this.results.codex?.ok) await this.checkCodex();
    if (this.updates) this.loadUpdates();
  }

  // ---------------------------------------------------------- updates

  async loadUpdates() {
    this.checkingUpdates = true;
    this.errors.updates = undefined;
    this.render('updates');
    try {
      this.updates = await this.api.call('GET', '/control/updates');
    } catch (error) {
      this.errors.updates = error;
    }
    this.checkingUpdates = false;
    this.render('updates');
  }

  renderUpdates() {
    const title = t('updates.title');
    const check = h('button.btn.btn-quiet.btn-48', {type: 'button', disabled: this.checkingUpdates || Boolean(this.running),
      onclick: () => this.loadUpdates()}, this.checkingUpdates ? t('updates.checking') : (this.updates ? t('updates.again') : t('updates.check')));
    const body = [];
    if (this.errors.updates) body.push(h('div.notice', {'data-level': 'error', role: 'alert'}, this.errors.updates.message));
    if (!this.updates) {
      body.push(h('p.note', t('updates.note')));
      return this.section(title, check, ...body);
    }
    const {repo, packages, source} = this.updates;
    const rows = packages.map(item => {
      const running = this.running === `update:${item.host}`;
      const [state, text] = item.error ? ['', t('updates.unknown')] : item.update ? ['down', t('updates.available', {version: item.latest})] : ['ok', t('updates.current')];
      const result = this.results[`update:${item.host}`];
      return h('div.item.update-item', {'data-host': item.host},
        h('div.item-text', h('span.item-title', t('updates.plugin', {name: item.name})),
          h('span.item-sub', `${t('updates.installed', {version: item.installed ?? t('updates.unknownVersion')})}${item.latest ? ` · ${t('updates.latest', {version: item.latest})}` : ''}`),
          item.error ? h('span.item-sub', item.error) : null,
          result ? this.renderResult(result) : null),
        item.update
          ? h('button.btn.btn-primary.btn-48', {type: 'button', disabled: Boolean(this.running), onclick: () => this.update(item)},
            running ? t('updates.updating') : t('updates.update'))
          : h('span.model-state', h('span.dot', {'data-state': state}), text));
    });
    const repoText = repo.error ? repo.error
      : t(repo.behind ? 'updates.repoBehind' : 'updates.repoCurrent', {remote: repo.remote, branch: repo.branch ?? '', head: repo.head});
    const repoRow = h('div.item.update-item', {'data-host': 'repo'},
      h('div.item-text', h('span.item-title', t('updates.repo')),
        h('span.item-sub', repoText), repo.path ? h('span.item-sub.mono.model-url', repo.path) : null,
        repo.behind ? h('details.host-steps', h('summary', t('updates.steps')), steps(['git pull', 'pnpm install', 'pnpm build', 'pnpm audio:package',
          t((source ?? []).includes('Codex CLI') ? 'updates.restartCodex' : 'updates.restart', {hosts: (source ?? []).join(t('listSeparator'))})],
        text => this.ui.copy(text))) : null),
      h('span.model-state', h('span.dot', {'data-state': repo.error ? '' : repo.behind ? 'down' : 'ok'}),
        repo.error ? t('updates.unchecked') : repo.behind ? t('updates.canUpdate') : t('updates.current')));
    body.push(h('div.list', repoRow, ...rows));
    if (!packages.length) body.push(h('p.note', t('updates.noPackages')));
    return this.section(title, check, ...body);
  }

  async update(item) {
    if (this.running) return;
    const restart = {pi: t('updates.restartPi'), claude: t('updates.restartClaude'), dsh: t('updates.restartDsh')}[item.host];
    if (!(await this.ui.confirm({title: t('updates.confirmTitle', {name: item.name}), action: t('updates.update'),
      body: t('updates.confirmBody', {from: item.installed ?? t('updates.currentVersion'), to: item.latest, restart})}))) return;
    const key = `update:${item.host}`;
    this.running = key;
    this.results[key] = undefined;
    this.render('updates');
    try {
      const data = await this.api.call('POST', `/control/hosts/${item.host}/update`, {});
      this.results[key] = {ok: true, message: data.message, changes: data.changes};
    } catch (error) {
      this.results[key] = {ok: false, message: error.message, hint: error.hint, output: error.output};
    }
    this.running = '';
    await this.loadUpdates();
    this.loadHosts();
  }

  renderModels() {
    const refresh = this.refreshButton(t('models.refresh'), () => {
      this.models = undefined;
      this.render('models');
      this.loadModels();
    });
    if (this.errors.models) return this.section(t('models.title'), refresh, h('div.notice', {'data-level': 'error'}, this.errors.models.message));
    if (!this.models) return this.section(t('models.title'), refresh, h('p.note', {role: 'status'}, t('models.loading')));
    return this.section(t('models.title'), refresh, h('div.list', this.models.targets.map(target => {
      const [state, text] = !target.probed ? ['', t('models.notChecked')]
        : target.ready ? ['ok', t('models.ready', {ms: target.latencyMs})]
          : target.status === 401 || target.status === 403 ? ['ok', t('models.needsKey', {ms: target.latencyMs})]
            : target.reachable ? ['down', target.status === 503 ? t('models.loadingModel') : t('models.httpError', {status: target.status})]
              : ['down', target.error ?? t('models.unreachable')];
      return h('div.item.model-item',
        h('div.item-text', h('span.item-title', target.label),
          h('span.item-sub.mono.model-url', target.url ?? target.source),
          target.note ? h('span.item-sub', target.note) : null),
        h('span.model-state', h('span.dot', {'data-state': state}), text));
    })));
  }

  renderSettings() {
    const title = t('settings.title');
    if (this.errors.config) return this.section(title, null, h('div.notice', {'data-level': 'error'}, this.errors.config.message));
    if (!this.config || !this.draft) return this.section(title, null, h('p.note', {role: 'status'}, t('settings.loading')));
    const config = this.config;
    if (!config.built) {
      return this.section(title, null, h('div.notice', {'data-level': 'warn'},
        t('settings.notBuilt')));
    }
    if (config.invalid) {
      return this.section(title, null, h('div.notice', {'data-level': 'error'},
        t('settings.invalid', {path: config.path, reason: config.invalid})),
      h('button.btn.btn-quiet.btn-48', {type: 'button', onclick: () => this.loadConfig()}, t('settings.refresh')));
    }
    const d = this.draft;
    const set = (key, value) => {
      d[key] = value;
      this.saveResult = undefined;
    };
    const provider = h('div.chips.frontend-chips', {role: 'radiogroup', 'aria-label': t('settings.model')}, FRONTENDS.map(option =>
      h('button.chip', {type: 'button', role: 'radio', 'aria-checked': String(d.provider === option.id),
        onclick: () => { set('provider', option.id); this.render('settings'); }}, option.label)));
    const chosen = FRONTENDS.find(option => option.id === d.provider) ?? FRONTENDS[0];
    const field = (key, label, attrs = {}, note) => h('label.stack-8', h('span.label', label),
      h('input.input.mono', {value: d[key], autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...attrs,
        oninput: event => set(key, event.target.value)}), note ? h('span.note', note) : null);
    const webModel = this.models?.targets?.find(target => target.id === 'web')?.url;
    const fields = [];
    if (FLEXISLM.includes(d.provider)) {
      fields.push(field('websocketUrl', t('settings.websocketUrl'), {type: 'url', required: true, placeholder: webModel ?? 'ws://127.0.0.1:8765'},
        webModel && !d.websocketUrl ? t('settings.websocketHint') : null));
      // A hosted server (live.amphiondev.com) takes an SK; this page and the hosts send it, a model server of
      // your own needs none.
      fields.push(field('apiKey', t('settings.serverKey', {env: config.apiKey?.env ?? 'LIVECODE_REALTIME_API_KEY'}),
        {type: 'password', placeholder: config.apiKey?.set ? t('settings.keySaved') : t('settings.optional'), autocomplete: 'new-password'},
        t('settings.serverKeyNote')));
      fields.push(h('div.stack-8', h('span.label', t('settings.voice')), h('div.chips', {role: 'radiogroup', 'aria-label': t('settings.voice')},
        VOICES.map(voice => h('button.chip', {type: 'button', role: 'radio',
          'aria-checked': String((d.voice || VOICES[0].id) === voice.id),
          onclick: () => { set('voice', voice.id); this.render('settings'); }}, voice.label)))));
      if (d.voice && !VOICES.some(voice => voice.id === d.voice)) {
        fields.push(field('voice', t('settings.savedVoiceId')));
      }
      fields.push(h('label.stack-8', h('span.label', t('settings.promptLanguage')), h('select.input', {onchange: event => set('promptLanguage', event.target.value)},
        [['', t('settings.serverDefault')], ['zh', '中文'], ['en', 'English']].map(([value, text]) =>
          h('option', {value, selected: d.promptLanguage === value}, text)))));
    } else if (d.provider === 'openai-realtime') {
      fields.push(field('baseUrl', t('settings.baseUrl'), {type: 'url', placeholder: 'https://api.openai.com/v1'}));
      fields.push(field('model', t('settings.modelName'), {placeholder: 'gpt-realtime-2.1-mini'}));
      fields.push(field('voice', t('settings.voiceName'), {placeholder: 'marin'}));
      const saved = config.apiKey?.set;
      fields.push(field('apiKey', t('settings.apiKey', {env: config.apiKey?.env ?? 'LIVECODE_REALTIME_API_KEY'}),
        {type: 'password', placeholder: saved ? t('settings.keySaved') : t('settings.required'), autocomplete: 'new-password'},
        saved ? null : t('settings.keyMissing')));
    }
    // The terminal hosts and the DSH pet read it; this page keeps its own choice (the switch at the top).
    fields.push(h('label.stack-8', h('span.label', t('settings.language')),
      h('select.input', {onchange: event => set('language', event.target.value)},
        [['auto', t('settings.languageAuto')], ['en', 'English'], ['zh-CN', '中文']].map(([value, text]) =>
          h('option', {value, selected: d.language === value}, text))),
      h('span.note', t('settings.languageNote'))));
    const save = h('button.btn.btn-primary.btn-52', {type: 'submit', disabled: this.saving}, this.saving ? t('settings.saving') : t('settings.save'));
    const form = h('form.card.stack-16', {autocomplete: 'off', onsubmit: event => {
      event.preventDefault();
      this.save();
    }},
    h('div.stack-8', h('span.label', t('settings.model')), provider, h('p.note', chosen.sub)),
    ...fields,
    this.saveResult ? h('div.notice', {'data-level': this.saveResult.ok ? 'info' : 'error',
      role: this.saveResult.ok ? 'status' : 'alert'}, this.saveResult.message) : null,
    save,
    h('p.note.mono.config-path', t('settings.writes', {path: config.path})),
    config.other?.length ? h('p.note', t('settings.other', {keys: config.other.join(t('listSeparator'))})) : null,
    h('p.note', t('settings.projectNote')));
    return this.section(title, null, form);
  }

  async save() {
    if (this.saving) return;
    const d = this.draft;
    const saved = this.config.frontend;
    if (!d.provider && saved && !(await this.ui.confirm({title: t('settings.revertTitle'), action: t('settings.revert'),
      body: t('settings.revertBody')}))) return;
    let frontend = null;
    if (d.provider) {
      // Keep the keys this form does not show; an emptied field means "use the default".
      frontend = {...(saved ?? {}), provider: d.provider};
      const shown = FLEXISLM.includes(d.provider) ? ['websocketUrl', 'voice', 'promptLanguage'] : ['baseUrl', 'model', 'voice'];
      for (const key of shown) frontend[key] = d[key] || null;
    }
    const body = {frontend, language: d.language};
    if ((d.provider === 'openai-realtime' || FLEXISLM.includes(d.provider)) && d.apiKey && d.apiKey !== MASK) body.apiKey = d.apiKey;
    this.saving = true;
    this.saveResult = undefined;
    this.render('settings');
    try {
      this.config = await this.api.call('PUT', '/control/config', body);
      this.draft = this.formFrom(this.config);
      this.saveResult = {ok: true, message: t('settings.saved')};
      this.loadModels();
    } catch (error) {
      this.saveResult = {ok: false, message: error.message};
    }
    this.saving = false;
    this.render('settings');
  }
}
