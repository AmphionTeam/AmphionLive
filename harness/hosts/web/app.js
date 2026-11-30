import {DuplexSession, VOICES, defaultServerUrl, probeHealth, FAILURES, redact, offeredProtocols, networkUnstable,
  UNSTABLE_TEXT} from './client.js';
import {AudioIO, audioSupport} from './audio.js';
import {OpusDownlink, OpusUplink, opusSupported} from './opus.js';
import {Auth} from './auth.js';
import {Orb} from './orb.js';
import {APP_TOOL_NAMES, HELP_TOPICS, appSessionTools, helpEntry, runAppTool} from './app-tools.js';
import {AdminView} from './admin.js';
import {MemoryView} from './memory.js';
import {CALLS_PATH, callRoute, MyCallsView} from './my-calls.js';
import {ControlApi, ControlView, hostState, takeControlToken} from './control.js';
import {VoiceprintView} from './voiceprint.js';
import {attachActivity, hasSummary, renderActivity} from './task-card.js';
import {icon, mountIcons} from './ui-icons.js';
import {WorkspacePreview, answerFromSite, demoAutoApproves, demoHasPageTools, demoIsGame, demoRank, demoReadOnly, demoSessionTools,
  demoVoiceInstructions, demoWorkspace, demoWorkspaces, loadDemoWorkspaces, runDemoTool, siteAnswerAlreadySpoken}
  from './workspace-preview.js';
import {MAX_SECONDS as CLONE_MAX_SECONDS, cloneWavUrl, forgetClone, loadClone, prepareSample, recordSample, saveClone}
  from './voice-clone.js';
import {KIND_TITLE, SERVICE_WITHOUT_TOOLS, ServiceBackend, loadServiceCalls, renderPromptView, renderStoreCard,
  renderStoreDetails, serviceStore, serviceStores} from './service-calls.js';
import {rememberMode, restoreMode} from './mode-prefs.js';
import {language, messages, mountLanguageMenu, translatePage} from './i18n.js';
import PAGE_TEXT from './locales/page.js';
import APP_TEXT from './locales/app.js';

const $ = id => document.getElementById(id);
const tr = messages(APP_TEXT);
const VIEWS = ['login', 'ready', 'talking', 'busy', 'workspace', 'tokens', 'help', 'keys', 'admin', 'memory', 'voiceprint', 'calls'];
// The sidebar entry each view belongs to.
const NAV_OF = {ready: 'chat', talking: 'chat', busy: 'chat', workspace: 'workspace', tokens: 'settings', keys: 'settings',
  admin: 'settings', memory: 'settings', voiceprint: 'settings', calls: 'settings', help: 'help'};
const SETTINGS_TABS = ['frontend', 'backend', 'account'];
const PREFS = {promptLanguage: 'livecode.app.promptLanguage', voice: 'livecode.app.voice', server: 'livecode.app.server', codec: 'livecode.app.codec',
  mode: 'livecode.app.mode', agent: 'livecode.app.agent', labs: 'livecode.app.labs', details: 'livecode.app.details',
  voiceprint: 'livecode.app.voiceprint', execution: 'livecode.app.execution', serverAgent: 'livecode.app.serverAgent',
  demoDelegate: 'livecode.app.demoDelegate', liveCaptions: 'livecode.app.liveCaptions',
  serviceTab: 'livecode.app.serviceTab', serviceLang: 'livecode.app.serviceLang', serviceStore: 'livecode.app.serviceStore',
  appTools: 'livecode.app.appTools'};
const LOGIN_ERRORS = {
  expired: tr('login.expired'),
  identity: tr('login.identity'),
  unavailable: tr('login.unavailable'),
  account: tr('login.account'),
  busy: tr('login.busy'),
};
// The user is talking: microphone level (RMS, 50 ms readings) above the orb's speech level for a while.
// Drives the "正在听你说话" status and the placeholder for speech the caption model did not write out.
const VOICE_RMS = 0.02;
const VOICE_MIN_MS = 250;
const REQUEST_MIN_MS = 600;
const VOICE_HOLD_MS = 700;
const QUEUE_LIMIT_MS = 10 * 60 * 1000;

const pref = {
  get(key) {
    try {
      return localStorage.getItem(key) ?? '';
    } catch {
      return '';
    }
  },
  set(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {
      // storage blocked: the setting lasts for this visit
    }
  },
};

const auth = new Auth();
let view = 'login';
let call; // the conversation in progress, if any
let methods = {feishu: false, invite: true};
let voice = pref.get(PREFS.voice) || 'serena';
let orb; // the crystal orb (orb.js): the chat page's start button and the call's one visual
let previewOn = false; // preview mode: the call's page fills the area and the orb sits in its corner
let settingsTab = 'frontend';
let controlOk = false;
let appToolsOn = pref.get(PREFS.appTools) !== 'off'; // the voice model's tools for this page (app-tools.js)
let adminView;
let memoryView;
let myCallsView;
let callsOffered = false;
let callsBack = 'ready';
let voiceprintView;
let controlView; // 本机配置: only with serve.mjs on this computer and its #control=<token> link
const controlFresh = /(?:^#|&)control=/.test(location.hash); // opened from the link serve.mjs printed
const controlToken = takeControlToken();
let preview; // the demo workspace view in a call (workspace-preview.js); shows nothing outside a demo server
let readyPreview; // the same on the start screen, for the workspace picked there
let bundledScene; // the selected starter workspace, independent of remote-agent selection
let voiceprintsOn = false; // the gateway has the service and this credential is an account
let mode = 'qa'; // 'qa' | 'delegation' (remote delegation, shown only when the gateway has /auth/agents)
let agents = [];
let agentsAvailable = false;
let execution = pref.get(PREFS.execution) === 'server' ? 'server' : 'computer';
let hosted = {enabled: false, state: 'stopped'};
let hostedPending = false;
let hostedDownloadPending = false;
let hostedError = '';
let agentsLoading = false;
let agentsError = '';
let agentsEpoch = 0;
let authEpoch = 0;
let keysEpoch = 0;
// Memories and voiceprints are experimental: hidden until switched on in
// 访问凭证 → 高级设置, a row that itself appears after tapping the 访问凭证 title five times.
let labsOn = pref.get(PREFS.labs) === '1';
let detailsOn = pref.get(PREFS.details) === '1'; // engineering numbers under the captions: off unless asked for
let liveCaptionsOn = pref.get(PREFS.liveCaptions) === '1'; // the user's own words as captions: off unless asked for
let agentId = pref.get(PREFS.agent);
let sheetResolve;
let sheetFocus;
let toastTimer;
let captionsFollow = true;
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- views

function show(next) {
  if (view === 'keys' && next !== 'keys') {
    keysEpoch++;
    hideKey();
    $('keyName').value = '';
  }
  if (view === 'admin' && next !== 'admin') adminView?.close(); // drops any invite code still on screen
  if (view === 'calls' && next !== 'calls') {
    myCallsView?.close();
    if (callRoute(location.hash) !== null) history.replaceState(null, '', location.pathname + location.search);
  }
  if (next === 'login') {
    callsOffered = false;
    updateCallsEntry();
    myCallsView = undefined;
  }
  if (view !== next) {
    const callViews = ['talking', 'busy'];
    $(`view-${next}`).classList.toggle('call-transition', callViews.includes(view) || callViews.includes(next));
  }
  view = next;
  document.querySelector('.app').dataset.view = next;
  for (const name of VIEWS) $(`view-${name}`).hidden = name !== next;
  if (call && (next === 'talking' || next === 'busy')) call.screen = next;
  $('sidebar').hidden = next === 'login';
  for (const item of document.querySelectorAll('[data-nav]')) {
    if (item.dataset.nav === NAV_OF[next]) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  updateNavCall();
  window.scrollTo(0, 0);
  document.querySelector('.app-main').scrollTo?.(0, 0);
  requestAnimationFrame(() => placeOrb(true));
}

/** Chat: the call when there is one (it goes on while other pages are open), else the start screen. */
function goChat() {
  show(call ? call.screen ?? 'talking' : 'ready');
}

/** The sidebar's Chat entry shows the call's time while another page is open. */
function updateNavCall() {
  const badge = $('navCallBadge');
  badge.hidden = !call || NAV_OF[view] === 'chat';
  if (call) badge.textContent = call.readyAt ? formatTime(Date.now() - call.readyAt) : '…';
}

/**
 * The orb is one fixed element over the page: in the chat page's slot (big before a call, smaller in it), or docked
 * in a corner (the preview's in preview mode; the window's while a call goes on behind another page). It glides
 * between places; while it stays put it follows its slot without animating (scrolling, resizing).
 */
function placeOrb(moved = false) {
  const el = $('orb');
  if (!el || !orb) return;
  let place = 'hidden';
  let rect;
  if (view === 'ready') [place, rect] = ['stage', $('orbSlot').getBoundingClientRect()];
  else if (view === 'talking' && previewOn) [place, rect] = ['dock', $('previewDock').getBoundingClientRect()];
  else if (view === 'talking') [place, rect] = ['stage', $('orbStage').getBoundingClientRect()];
  else if (call && view !== 'login') {
    const size = matchMedia('(max-width: 759px)').matches ? 72 : 96;
    const bottom = matchMedia('(max-width: 759px)').matches ? 84 : 28;
    rect = {left: innerWidth - size - 24, top: innerHeight - size - bottom, width: size, height: size};
    place = 'dock';
  }
  if (rect && (rect.width < 8 || rect.height < 8)) place = 'hidden';
  if (el.dataset.place !== place || moved) {
    el.classList.add('orb-moving');
    clearTimeout(placeOrb.timer);
    placeOrb.timer = setTimeout(() => el.classList.remove('orb-moving'), 650);
  }
  el.dataset.place = place;
  if (rect && place !== 'hidden') {
    const size = Math.min(rect.width, rect.height);
    el.style.setProperty('--orb-x', `${Math.round(rect.left + (rect.width - size) / 2)}px`);
    el.style.setProperty('--orb-y', `${Math.round(rect.top + (rect.height - size) / 2)}px`);
    el.style.setProperty('--orb-size', `${Math.round(size)}px`);
  }
  const button = $('orbButton');
  const label = view === 'ready' ? tr('orb.start') : place === 'dock' ? (view === 'talking' ? tr('orb.backToConversation') : tr('orb.backToCall')) : '';
  button.hidden = !label;
  button.disabled = view === 'ready' && $('start').disabled;
  if (label) button.setAttribute('aria-label', label);
  button.title = label;
}

function orbClicked() {
  if (view === 'ready') return startCall();
  if (view === 'talking' && previewOn) return setPreviewMode(false);
  if (call) goChat();
}

function toast(text, ms = 3200) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

function readyNotice(text, level = 'info') {
  const el = $('readyNotice');
  el.hidden = !text;
  el.textContent = text ?? '';
  el.dataset.level = level;
}

function loginError(text) {
  $('loginError').hidden = !text;
  $('loginError').textContent = text ?? '';
}

// ---------------------------------------------------------------- boot

async function boot() {
  document.documentElement.lang = language;
  translatePage(messages(PAGE_TEXT));
  // Switching reloads the page, which would drop a call in progress.
  mountLanguageMenu($('languageButton'), $('languageList'), {beforeSwitch: () => {
    if (!call) return true;
    toast(messages(PAGE_TEXT)('language.endCallFirst'));
    return false;
  }});
  mountIcons();
  orb = new Orb($('orbCanvas'));
  wireNav();
  wireLogin();
  wireReady();
  wireTalking();
  wireTokens();
  wireHelp();
  renderInstallGuides();
  // The page fills the call area in preview mode: bring it up when the coding agent shows a page.
  preview = new WorkspacePreview($('previewPane'), {confirmReset: confirmWorkspaceReset, icon,
    onNavigate: () => setPreviewMode(true)});
  readyPreview = new WorkspacePreview($('readyPreview'), {confirmReset: confirmWorkspaceReset, icon});
  loadDemoWorkspaces().then(() => {
    if (!call) setMode(mode);
    if (backendVisible()) renderAgentList();
  });
  loadServiceCalls().then(() => !call && renderServicePicker());

  // an invite link (#invite=CODE, from an admin's QR code): prefill, then drop it from the address bar
  const invite = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (invite) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    $('invite').value = invite;
    $('nameRow').hidden = false;
  }

  // back from the company SSO with an error code: say it once, then drop it from the address bar
  const ssoError = params.get('loginError');
  if (ssoError !== null) {
    params.delete('loginError');
    const rest = params.toString();
    history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  }

  const methodsLoaded = auth.methods().then(m => {
    methods = m;
    applyMethods();
  });
  let restored = 'none';
  await methodsLoaded;
  if (methods.local) {
    auth.useLocal(); // serve.mjs: no gateway, no accounts
    restored = 'local';
  } else {
    try {
      restored = await auth.restore();
    } catch (error) {
      loginError(error.message);
    }
  }
  if (ssoError !== null && !auth.signedIn) loginError(LOGIN_ERRORS[ssoError] ?? tr('login.incomplete'));
  if (restored === 'none') {
    await methodsLoaded;
    show('login');
    if (invite) $('inviteName').focus();
  } else {
    afterLogin();
    if (restored === 'local') setupControl();
    if (invite) toast(tr('login.alreadySignedIn'), 5000);
  }

  const unsupported = audioSupport();
  if (unsupported) {
    readyNotice(unsupported, 'error');
    $('start').disabled = true;
    placeOrb();
  }
  if ('serviceWorker' in navigator && isSecureContext) {
    navigator.serviceWorker.register('sw.js', {scope: './'}).catch(() => undefined);
  }
}

/** serve.mjs on this computer: show 本机配置 once the token checks out; opened from the startup link, go straight there. */
async function setupControl() {
  if (!methods.control) return;
  if (!controlToken) {
    $('controlHint').textContent = tr('control.openFromLink');
    $('controlHint').hidden = false;
    return;
  }
  // 本机配置 splits across the settings: the model server and the shared voice model under the front end, the host
  // plugins and their updates under the backend.
  controlView = new ControlView({alert: $('controlAlert'), hosts: $('controlHosts'), models: $('controlModels'),
    settings: $('controlSettings'), updates: $('controlUpdates')}, new ControlApi(controlToken), {
    toast, icon, copy: text => copy(text, tr('copy.command')),
    confirm: ({title, body, action, note}) => confirmSheet({title, body, action, note}),
  });
  const ok = await controlView.available();
  controlOk = ok;
  $('controlFrontend').hidden = $('controlBackend').hidden = !ok;
  $('controlHint').hidden = ok;
  if (!ok) $('controlHint').textContent = controlView.sessionError?.message ?? tr('control.unavailable');
  if (ok && controlFresh && !call) openTokens('backend'); // opened from the startup link: straight to the plugins
  else if (ok) controlView.open().then(renderBackendSummary);
}

function applyMethods() {
  $('feishu').hidden = !methods.feishu;
  $('feishu').dataset.soon = String(!methods.feishu);
  $('feishuLabel').textContent = tr('login.feishu');
  $('inviteForm').hidden = methods.invite === false;
  $('inviteDivider').hidden = !methods.feishu || methods.invite === false;
}

function afterLogin() {
  authEpoch++;
  myCallsView?.close();
  myCallsView = undefined;
  callsOffered = false;
  updateCallsEntry();
  agentsEpoch++;
  agentsLoading = true;
  hostedPending = false;
  hostedDownloadPending = false;
  hostedError = '';
  $('hostedExportStatus').hidden = true;
  agents = [];
  agentsAvailable = false;
  agentsError = '';
  hosted = {enabled: false, state: 'stopped'};
  ({mode, execution} = restoreMode(pref, PREFS));
  loginError('');
  if (params.get('return') === 'device') {
    const code = params.get('code');
    location.replace(`device/${code ? `?code=${encodeURIComponent(code)}` : ''}`);
    return;
  }
  const name = auth.displayName || tr('user.signedIn');
  $('userName').textContent = name;
  $('avatar').textContent = [...name.replace(/\s+/g, '')][0] ?? tr('avatar.fallback');
  show('ready');
  setMode(mode);
  refreshStatus();
  const epoch = authEpoch;
  refreshCallsEntry(epoch);
  refreshAgents().then(() => {
    if (epoch === authEpoch && auth.signedIn && mode === 'delegation' && execution === 'server'
        && agentsAvailable && hosted.enabled && !selectedAgent()?.online)
      return hostedAction('POST', {automatic: true});
  });
  refreshVoiceprintEntry();
}

// ---------------------------------------------------------------- remote delegation: pick a computer

/** GET /auth/agents decides whether the mode exists at all: a gateway without it (404) hides the mode. */
async function refreshAgents({registrationOnly = false} = {}) {
  if (!auth.signedIn) return;
  const epoch = ++agentsEpoch;
  agentsLoading = true;
  if (backendVisible()) renderAgentList();
  try {
    const data = await auth.api('GET', '/auth/agents');
    if (epoch !== agentsEpoch || !auth.signedIn) return;
    const listed = Array.isArray(data.agents) ? data.agents : [];
    const online = listed.find(agent => agent.kind === 'server' && agent.online);
    // The authenticated gateway registry proves readiness; Docker status adds no evidence for a live Agent.
    const server = online ? {enabled: true, state: 'running', agent_id: online.agent_id}
      : registrationOnly ? hosted : await auth.api('GET', '/auth/hosted').catch(error => ({enabled: false,
        state: 'disabled', error: [403, 404, 405].includes(error.status) ? '' : error.message}));
    if (epoch !== agentsEpoch || !auth.signedIn) return;
    agents = listed;
    hosted = server;
    agentsAvailable = true;
    agentsError = '';
  } catch (error) {
    if (epoch !== agentsEpoch || !auth.signedIn) return;
    agentsError = error.message;
    if ([401, 403, 404, 405].includes(error.status)) {
      // Not offered here (no gateway, or this credential cannot direct computers): the settings say so instead.
      agentsError = '';
      agentsAvailable = false;
      agents = [];
    }
  }
  if (epoch !== agentsEpoch) return;
  agentsLoading = false;
  $('modeBlock').hidden = !agentsAvailable;
  if (!agentsAvailable && mode === 'delegation') setMode('qa');
  else setMode(mode);
  if (backendVisible()) renderAgentList();
}

/** Whether the settings page shows the backend now (the computer list keeps itself fresh then). */
function backendVisible() {
  return view === 'tokens' && settingsTab === 'backend';
}

/** A backend that delegation can use: a computer online, or the server agent offered. */
function backendReady() {
  return agentsAvailable && (agents.some(a => a.kind !== 'server' && a.online) || Boolean(hosted.enabled));
}

/**
 * No computer has turned remote on yet. A computer that already finished /live login shows up among the signed-in
 * devices, so say it is half way there instead of asking for the sign-in again.
 */
async function showSignedInComputers() {
  const note = $('agentLoggedIn');
  note.hidden = true;
  if (auth.mode !== 'account') return;
  const devices = await auth.devices().catch(() => []);
  const computers = devices.filter(d => d.client === 'pi');
  if (!computers.length || agents.some(a => a.kind !== 'server')) return;
  const names = computers.map(d => d.label && d.label !== d.client ? d.label : 'Pi').slice(0, 3).join(tr('list.separator'));
  note.textContent = tr('agents.signedInStep2', {names});
  note.hidden = false;
}

function selectedAgent() {
  const id = execution === 'server' ? hosted.agent_id : agentId;
  return agents.find(a => a.agent_id === id && (a.kind === 'server') === (execution === 'server'));
}

function agentState(a) {
  if (!a.online) {
    const seen = Number(a.last_seen);
    const ago = Number.isFinite(seen) && seen > 0 ? Math.round(Date.now() / 1000 - seen) : undefined;
    const seenText = ago === undefined ? '' : ago < 3600 ? tr('agent.seenMinutes', {n: Math.max(1, Math.round(ago / 60))})
      : ago < 86400 ? tr('agent.seenHours', {n: Math.round(ago / 3600)}) : tr('agent.seenDays', {n: Math.round(ago / 86400)});
    return {state: 'offline', text: seenText ? `${tr('agent.offline')} · ${seenText}` : tr('agent.offline')};
  }
  if (a.busy) return {state: 'busy', text: tr('agent.busyElsewhere')};
  return {state: 'online', text: tr('agent.idle')};
}

/**
 * Shows the mode on the start screen and in settings. `remember` only for the user's own choice: the renders while
 * things load (service-call stores before sign-in, a gateway without delegation) must not overwrite it (mode-prefs.js).
 */
function setMode(next, target = execution, {remember = false} = {}) {
  if (call) return;
  execution = target;
  mode = next === 'delegation' && (agentsAvailable || agentsLoading) ? 'delegation' : 'qa';
  if (remember) rememberMode(pref, PREFS, mode, execution);
  $('serverAgent').checked = mode === 'delegation' && execution === 'server';
  $('modeBlock').hidden = !agentsAvailable && !agentsLoading;
  $('serverAgent').disabled = hostedPending || agentsLoading;
  $('modeQa').hidden = mode !== 'delegation';
  const agent = selectedAgent();
  $('agentCard').hidden = mode !== 'delegation' || execution !== 'computer';
  $('hostedControls').hidden = mode !== 'delegation' || execution !== 'server';
  $('agentError').hidden = !agentsError;
  $('agentError').textContent = agentsError;
  const running = hosted.state === 'running';
  $('hostedStatus').textContent = hostedPending || agentsLoading ? tr('hosted.connecting') : !hosted.enabled
    ? hosted.error || tr('hosted.unavailable') : agent?.online
      ? agent.busy ? tr('hosted.inUse') : tr('hosted.connected') : hostedError ? tr('hosted.notConnected')
        : running ? tr('hosted.starting') : tr('hosted.stopped');
  $('startHosted').disabled = !hosted.enabled;
  $('startHosted').hidden = agentsLoading || hostedPending || !!agent?.online;
  $('hostedError').textContent = hostedError;
  $('hostedError').hidden = !hostedError;
  $('downloadHosted').hidden = !hosted.agent_id;
  $('downloadHosted').disabled = hostedPending || hostedDownloadPending;
  $('downloadHosted').textContent = hostedDownloadPending ? tr('hosted.exporting') : tr('hosted.export');
  $('agentName').textContent = agent ? agentTitle(agent) : tr('agent.none');
  $('agentSub').textContent = agent ? agentState(agent).text : tr('agent.pick');
  renderHostedConnection();
  renderDemoPicker();
  renderDelegationCard();
  renderBackendSummary();
}

/** 对话 › 委派能力: on only with a backend to hand work to; the note says what it does. */
function renderDelegationCard() {
  const on = mode === 'delegation';
  const ready = backendReady();
  const waiting = agentsLoading || hostedPending;
  $('delegationToggle').checked = on;
  $('delegationToggle').disabled = !!call || waiting || (!ready && !on);
  $('delegationNeedsBackend').hidden = ready || on || waiting;
  const agent = selectedAgent();
  $('delegationState').textContent = waiting ? tr('delegation.checking')
    : on ? (execution === 'server' ? tr('delegation.onServer', {state: $('hostedStatus').textContent})
      : agent ? tr('delegation.onComputer', {name: agentTitle(agent), state: agentState(agent).text}) : tr('agent.pick'))
      : ready ? tr('delegation.off') : tr('delegation.unavailable');
  $('delegationCard').dataset.on = String(on);
}

/** 设置 › 后端: one line on what is connected, and a dot on the tab when nothing is. */
function renderBackendSummary() {
  const computers = agents.filter(a => a.kind !== 'server');
  const online = computers.filter(a => a.online);
  const installed = controlOk ? (controlView.hosts?.hosts ?? []).filter(host => hostState(host).state === 'active').map(host => host.name) : [];
  const parts = [];
  if (agentsLoading) parts.push(tr('backend.checking'));
  else if (agentsAvailable) {
    parts.push(online.length ? tr('backend.computersOnline', {count: online.length, names: online.map(a => a.name).join(tr('list.separator'))})
      : computers.length ? tr('backend.computersOffline', {count: computers.length}) : tr('backend.noComputers'));
    if (hosted.enabled) parts.push(selectedAgent()?.kind === 'server' && selectedAgent()?.online ? tr('backend.serverOn') : tr('backend.serverOffered'));
  }
  if (installed.length) parts.push(tr('backend.installedHere', {names: installed.join(tr('list.separator'))}));
  $('backendSummary').textContent = parts.join(' · ') || tr('backend.none');
  $('backendUnavailable').hidden = agentsAvailable || agentsLoading;
  $('backendBadge').hidden = backendReady() || agentsLoading;
}

function renderHostedConnection() {
  const server = mode === 'delegation' && execution === 'server';
  const waiting = server && (agentsLoading || hostedPending);
  const status = $('agentReadyStatus');
  status.textContent = waiting ? tr('hosted.connecting') : server ? hostedError : '';
  status.hidden = !status.textContent;
  status.className = waiting ? 'note' : 'error-text';
  $('start').disabled = !!audioSupport() || waiting;
  placeOrb();
}

function openAgents() {
  openTokens('backend');
}

/** "Computer · folder", or "Demo title · computer" for a demo workspace. */
function agentTitle(agent) {
  const demo = demoWorkspace(agent);
  // The bundled blank starter stands in for the temporary folder a delegated call builds in.
  if (demo?.name === 'blank' && demoReadOnly()) return `${agent.name || agent.agent_id} · ${tr('demo.tempFolder')}`;
  if (demo) return `${demo.title} · ${agent.name || agent.agent_id}`;
  return `${agent.name || agent.agent_id}${agent.workspace ? ` · ${agent.workspace}` : ''}`;
}

function confirmWorkspaceReset(workspace) {
  return confirmSheet({title: tr('reset.title', {name: workspace.title}), body: tr('reset.body'),
    action: tr('reset.action'), danger: true});
}

/** Whether a site demo's calls delegate to the computer (the start-screen switch; off: the page tools alone). */
function demoDelegating() {
  return pref.get(PREFS.demoDelegate) === '1';
}

function selectQaMode() {
  bundledScene = undefined;
  pref.set(PREFS.serverAgent, 'off');
  setMode('qa', execution, {remember: true});
}

const SCENE_DETAILS = {
  normal: {image: 'normal.svg', kind: 'voice'},
  amphionteam: {image: 'amphionteam.png', kind: 'site'},
  'robot-yard': {image: 'robot-yard.png', kind: 'game'},
  blank: {image: 'blank.png', kind: 'build'},
};

function sceneCard(name, title, selected) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'scene-card';
  button.dataset.scene = name;
  button.tabIndex = selected ? 0 : -1;
  button.setAttribute('role', 'radio');
  button.setAttribute('aria-checked', String(selected));
  button.setAttribute('aria-label', title);
  const art = document.createElement('span');
  art.className = 'scene-art';
  art.setAttribute('aria-hidden', 'true');
  const heading = document.createElement('span');
  heading.className = 'scene-title';
  heading.textContent = title;
  button.append(art, heading);
  const details = Object.hasOwn(SCENE_DETAILS, name) ? SCENE_DETAILS[name] : undefined;
  if (details) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = `scenes/${details.image}`;
    image.addEventListener('error', () => image.remove(), {once: true});
    const badge = document.createElement('span');
    badge.className = 'scene-badge';
    badge.textContent = tr(`demo.kind.${details.kind}`);
    art.append(image, badge);
    const description = document.createElement('span');
    description.className = 'scene-subtitle';
    description.textContent = tr(`demo.description.${name}`);
    button.setAttribute('aria-description', description.textContent);
    button.append(description);
  }
  return button;
}

function voiceLabel(id = voice) {
  return (id === 'clone' ? tr('clone.chip') : VOICES.find(option => option.id === id)?.label ?? id).replace(/（.*）/, '');
}

function sceneLabel() {
  const agent = mode === 'delegation' && execution === 'computer' ? selectedAgent() : undefined;
  return selectedService()?.name ?? demoWorkspace(bundledScene ?? (demoHasPageTools(agent) ? agent : undefined))?.title
    ?? (mode === 'delegation' ? tr('demo.tempFolder') : tr('demo.plainCall'));
}

/** The chat page's summary: what the next conversation uses, each a way to change it. */
function renderStartSummary() {
  const chip = (label, value, onclick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'summary-chip';
    const key = document.createElement('span');
    key.textContent = label;
    const text = document.createElement('strong');
    text.textContent = value;
    button.append(key, text, icon('chevron-right'));
    button.addEventListener('click', onclick);
    return button;
  };
  $('startSummary').replaceChildren(
    chip(tr('summary.voice'), voiceLabel(), () => openTokens('frontend')),
    chip(tr('summary.scene'), sceneLabel(), () => show('workspace')),
    chip(tr('summary.language'), promptLanguageLabel(), () => openTokens('frontend')));
}

/** On the start screen of a demo server: pick a regular call or the computer for a workspace. */
function renderDemoPicker() {
  renderStartSummary();
  const list = demoWorkspaces();
  const readOnly = demoReadOnly();
  $('demoPicker').hidden = !list.length || (!readOnly && !agentsAvailable) || serviceTabOn();
  $('workspaceEmpty').hidden = !$('demoPicker').hidden || serviceTabOn();
  if ($('demoPicker').hidden) {
    if (serviceTabOn()) return;
    readyPreview.hide();
    $('view-workspace').classList.remove('with-preview');
    return;
  }
  const computers = agents.filter(a => a.kind !== 'server');
  const grid = $('demoWorkspaces');
  const focusedScene = grid.contains(document.activeElement) ? document.activeElement.dataset.scene : undefined;
  const qaChip = sceneCard('normal', tr('demo.plainCall'), readOnly ? !bundledScene : mode === 'qa');
  qaChip.addEventListener('click', selectQaMode);
  grid.replaceChildren(qaChip, ...list.map(workspace => {
    const agent = computers.find(a => a.workspace === workspace.name && a.online)
      ?? computers.find(a => a.workspace === workspace.name);
    const selected = readOnly ? bundledScene?.workspace === workspace.name
      : mode === 'delegation' && execution === 'computer' && agent?.agent_id === agentId;
    const chip = sceneCard(workspace.name, workspace.title, selected);
    chip.disabled = !readOnly && (!agent?.online || agent.busy);
    if (!readOnly) chip.title = agent ? agentState(agent).text : tr('demo.notConnected');
    chip.addEventListener('click', () => {
      if (readOnly) {
        bundledScene = {workspace: workspace.name};
        readyNotice('');
        renderDemoPicker();
        toast(tr('ws.picked', {name: workspace.title}));
        return;
      }
      agentId = agent.agent_id;
      pref.set(PREFS.agent, agentId);
      pref.set(PREFS.serverAgent, 'off');
      setMode('delegation', 'computer', {remember: true});
    });
    return chip;
  }));
  if (!grid.querySelector('[tabindex="0"]:enabled')) qaChip.tabIndex = 0;
  if (focusedScene) [...grid.children].find(chip => chip.dataset.scene === focusedScene)?.focus({preventScroll: true});
  const selectedComputer = mode === 'delegation' && execution === 'computer' ? selectedAgent() : undefined;
  const sites = demoHasPageTools(selectedComputer) && !demoIsGame(selectedComputer);
  $('demoDelegateRow').hidden = !sites;
  $('demoDelegateNote').hidden = !sites;
  $('demoDelegate').checked = demoDelegating();
  $('demoDelegateNote').textContent = demoDelegating()
    ? tr('demo.delegateOn')
    : tr('demo.delegateOff');
  if (readOnly && bundledScene && !demoHasPageTools(bundledScene)) {
    $('demoDelegateNote').hidden = false;
    $('demoDelegateNote').textContent = tr('demo.starterOnly');
  }
  const target = readOnly ? bundledScene : selectedComputer;
  const picked = !call && readyPreview.show(target);
  if (!picked) readyPreview.hide();
  $('view-workspace').classList.toggle('with-preview', picked);
}

/** The start screen's 服务电话 tab (a demo server with GET /demo/service-calls): whether it is the one showing. */
function serviceTabOn() {
  return pref.get(PREFS.serviceTab) === '1' && serviceStores('en').length + serviceStores('zh').length > 0;
}

/** The store a service call would dial, when the 服务电话 tab is showing. */
function selectedService() {
  return serviceTabOn() ? serviceStore(pref.get(PREFS.serviceStore)) : undefined;
}

/** 服务电话: the trained stores by language, then ordering and returns; the picked one's prompt and tools beside. */
function renderServicePicker() {
  const available = serviceStores('en').length + serviceStores('zh').length > 0;
  $('readyTabs').hidden = !available;
  const on = serviceTabOn();
  $('readyTabVoice').setAttribute('aria-selected', String(!on));
  $('readyTabService').setAttribute('aria-selected', String(on));
  $('servicePicker').hidden = !on;
  if (!on) {
    $('serviceDetails').hidden = true;
    setMode(mode);
    return;
  }
  renderDemoPicker();
  readyPreview.hide();
  const lang = pref.get(PREFS.serviceLang) === 'en' ? 'en' : 'zh';
  $('serviceLangs').replaceChildren(...[['zh', tr('service.langZh')], ['en', tr('service.langEn')]].map(([id, label]) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(id === lang));
    chip.textContent = `${label} · ${serviceStores(id).length}`;
    chip.addEventListener('click', () => {
      pref.set(PREFS.serviceLang, id);
      renderServicePicker();
    });
    return chip;
  }));
  let store = selectedService();
  if (store?.lang !== lang) {
    store = serviceStores(lang)[0];
    pref.set(PREFS.serviceStore, store.id);
  }
  $('serviceGroups').replaceChildren(...['order', 'returns'].map(kind => {
    const group = document.createElement('div');
    group.className = 'stack-8 service-group';
    const stores = serviceStores(lang, kind);
    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = tr('service.group', {kind: KIND_TITLE[kind], count: stores.length,
      train: stores.filter(s => s.split === 'train').length, test: stores.filter(s => s.split === 'test').length});
    const chips = document.createElement('div');
    chips.className = 'chips chips-sm';
    chips.setAttribute('role', 'radiogroup');
    chips.setAttribute('aria-label', KIND_TITLE[kind]);
    chips.append(...stores.map(item => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `chip${item.split === 'test' ? ' chip-test' : ''}`;
      chip.setAttribute('role', 'radio');
      chip.setAttribute('aria-checked', String(item.id === store.id));
      chip.textContent = item.name;
      chip.title = item.split === 'test' ? tr('service.testTitle') : tr('service.trainTitle');
      chip.addEventListener('click', () => {
        pref.set(PREFS.serviceStore, item.id);
        renderServicePicker();
      });
      return chip;
    }));
    group.append(label, chips);
    return group;
  }));
  renderStoreDetails($('serviceDetails'), store);
  renderStartSummary();
  $('serviceDetails').hidden = false;
  $('view-workspace').classList.add('with-preview');
  $('start').disabled = !!audioSupport();
}

function renderAgentList() {
  const box = $('agentList');
  box.replaceChildren();
  const computers = agents.filter(a => a.kind !== 'server');
  $('agentSteps').open = computers.length === 0;
  $('agentListStatus').hidden = !agentsLoading && !agentsError;
  $('agentListStatus').textContent = agentsLoading ? tr('agents.refreshing') : agentsError;
  $('agentsRefresh').disabled = agentsLoading;
  box.hidden = computers.length === 0;
  if (!computers.length) showSignedInComputers();
  const order = {online: 0, busy: 1, offline: 2};
  for (const a of computers.sort((x, y) => demoRank(x) - demoRank(y) || order[agentState(x).state] - order[agentState(y).state])) {
    const {state, text} = agentState(a);
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'item agent-item';
    item.disabled = state !== 'online' || agentsLoading || !!agentsError;
    item.setAttribute('aria-checked', String(a.agent_id === agentId));
    const icon = document.createElement('span');
    icon.className = 'item-icon';
    icon.innerHTML = ICONS.laptop; // static markup only
    const body = document.createElement('span');
    body.className = 'item-text';
    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = agentTitle(a);
    const sub = document.createElement('span');
    sub.className = 'item-sub';
    const dot = document.createElement('span');
    dot.className = 'state-dot';
    dot.dataset.state = state;
    sub.append(dot, text);
    body.append(title, sub);
    item.append(icon, body);
    item.addEventListener('click', () => {
      agentId = a.agent_id;
      pref.set(PREFS.agent, agentId);
      pref.set(PREFS.serverAgent, 'off');
      setMode('delegation', 'computer', {remember: true});
      renderAgentList();
      toast(tr('agents.chosen', {name: a.name || a.agent_id}));
    });
    box.append(item);
  }
}

async function hostedAction(method, {automatic = false} = {}) {
  if (hostedPending || call) return;
  const server = agents.find(agent => agent.agent_id === hosted.agent_id);
  if (method === 'POST' && server?.busy) {
    hostedError = tr('hosted.inUseRetry');
    setMode('delegation', 'server', {remember: true});
    return;
  }
  if (method === 'DELETE' && !(await confirmSheet({title: tr('hosted.stopTitle'),
    body: tr('hosted.stopBody'), action: tr('hosted.stopAction'), danger: true}))) return;
  hostedPending = true;
  hostedError = '';
  const epoch = authEpoch;
  setMode('delegation', 'server', {remember: true});
  try {
    if (method === 'POST' && !automatic && hosted.state === 'running' && !server?.online) {
      await auth.api('DELETE', '/auth/hosted');
      if (epoch !== authEpoch || !auth.signedIn) return;
    }
    const result = await auth.api(method, '/auth/hosted');
    if (epoch !== authEpoch || !auth.signedIn) return;
    hosted = result;
    const deadline = Date.now() + 20000;
    for (let i = 0; ; i++) {
      await refreshAgents({registrationOnly: method === 'POST' && i < 8});
      if (method === 'DELETE' || selectedAgent()?.online || hosted.state !== 'running' || Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(i < 8 ? 250 : 1000, deadline - Date.now())));
      if (epoch !== authEpoch || !auth.signedIn) return;
    }
    if (method === 'POST' && !selectedAgent()?.online)
      hostedError = tr('hosted.connectFailed');
    if (method === 'DELETE') setMode('qa', 'server', {remember: true});
  } catch (error) {
    if (epoch === authEpoch) hostedError = error.message;
  } finally {
    if (epoch === authEpoch) {
      hostedPending = false;
      if (auth.signedIn) setMode(mode);
    }
  }
}

async function downloadHosted() {
  if (call || hostedPending || hostedDownloadPending) return;
  const epoch = authEpoch;
  const status = $('hostedExportStatus');
  hostedDownloadPending = true;
  status.textContent = tr('export.preparing');
  status.className = 'note';
  status.hidden = false;
  setMode(mode);
  try {
    const response = await fetch('/auth/hosted/archive', {headers: {Authorization: `Bearer ${await auth.bearer()}`}});
    if (epoch !== authEpoch || !auth.signedIn) return;
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error === 'hosted_busy' ? tr('export.busy')
        : data.error === 'hosted_archive_large' ? tr('export.tooLarge') : tr('export.failed'));
    }
    const blob = await response.blob();
    if (epoch !== authEpoch || !auth.signedIn) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'AmphionLive-1-workspace.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = tr('export.done');
  } catch (error) {
    if (epoch === authEpoch) {
      status.textContent = error.message;
      status.className = 'error-text';
    }
  } finally {
    if (epoch === authEpoch) {
      hostedDownloadPending = false;
      setMode(mode);
    }
  }
}

async function refreshStatus() {
  const dot = $('statusDot');
  const text = $('statusText');
  dot.dataset.state = '';
  text.textContent = tr('status.checking');
  const bearer = await auth.bearer().catch(() => undefined);
  const health = await probeHealth(serverUrl(), bearer ?? '');
  if (health === 'ok') {
    dot.dataset.state = 'ok';
    text.textContent = tr('status.online');
  } else if (health === 'unavailable') {
    dot.dataset.state = 'down';
    text.textContent = tr('status.maintenance');
  } else {
    text.textContent = auth.mode === 'key' ? tr('status.key') : tr('user.signedIn');
  }
}

// ---------------------------------------------------------------- login

function wireLogin() {
  $('feishu').addEventListener('click', () => {
    if (!methods.feishu) return toast(tr('login.feishuSoon'));
    location.assign('/auth/feishu/start'); // full page: the company SSO brings us back with the refresh cookie
  });
  $('invite').addEventListener('input', () => {
    if ($('invite').value.trim().length >= 4) $('nameRow').hidden = false;
  });
  $('inviteForm').addEventListener('submit', async event => {
    event.preventDefault();
    const code = $('invite').value.trim();
    const name = $('inviteName').value.trim();
    if (!code) return loginError(tr('login.enterInvite'));
    if (!name) {
      $('nameRow').hidden = false;
      $('inviteName').focus();
      return loginError(tr('login.enterName'));
    }
    $('redeem').disabled = true;
    try {
      await auth.redeemInvite(code, name);
      afterLogin();
    } catch (error) {
      loginError(error.code === 'invalid_invite' || error.status === 404 || error.status === 401 ? tr('login.inviteInvalid')
        : error.message);
    } finally {
      $('redeem').disabled = false;
    }
  });
  $('keyForm').addEventListener('submit', event => {
    event.preventDefault();
    const key = $('key').value.trim();
    if (key.length < 16) return loginError(tr('login.keyFormat'));
    auth.useKey(key, $('rememberKey').checked);
    $('key').value = '';
    afterLogin();
  });
}

// ---------------------------------------------------------------- ready

function wireReady() {
  const scenes = $('demoWorkspaces');
  scenes.addEventListener('keydown', event => {
    const direction = {ArrowLeft: -1, ArrowRight: 1}[event.key];
    if (!direction) return;
    const cards = [...scenes.querySelectorAll('button:enabled')];
    const index = cards.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    const next = cards[(index + direction + cards.length) % cards.length];
    next.focus();
    next.click();
  });
  const chips = $('voices');
  for (const v of VOICES) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.setAttribute('role', 'radio');
    chip.dataset.voice = v.id;
    chip.textContent = v.label.replace(/（.*）/, '');
    chip.addEventListener('click', () => selectVoice(v.id));
    chips.append(chip);
  }
  // 声音克隆: the replies in the user's own voice sample (voice-clone.js), beside the preset voices.
  const cloneChip = document.createElement('button');
  cloneChip.type = 'button';
  cloneChip.className = 'chip';
  cloneChip.setAttribute('role', 'radio');
  cloneChip.dataset.voice = 'clone';
  cloneChip.textContent = tr('clone.chip');
  cloneChip.addEventListener('click', () => selectVoice('clone'));
  chips.append(cloneChip);
  wireClone();
  selectVoice(VOICES.some(v => v.id === voice) || voice === 'clone' ? voice : 'serena');
  $('modeQa').addEventListener('click', selectQaMode);
  $('serverAgent').addEventListener('change', async () => {
    if ($('serverAgent').checked) await hostedAction('POST');
    else if (hosted.state === 'running') await hostedAction('DELETE');
    else setMode('qa', 'server', {remember: true});
    setMode(mode, execution, {remember: true});
    pref.set(PREFS.serverAgent, mode === 'delegation' && execution === 'server' ? 'on' : 'off');
  });
  $('startHosted').addEventListener('click', () => hostedAction('POST'));
  $('downloadHosted').addEventListener('click', downloadHosted);
  $('agentCard').addEventListener('click', openAgents);
  $('delegationToggle').addEventListener('change', event => setDelegation(event.target.checked));
  $('delegationSetup').addEventListener('click', () => openTokens('backend'));
  $('wsToChat').addEventListener('click', goChat);
  $('orbButton').addEventListener('click', orbClicked);
  $('demoDelegate').addEventListener('change', event => {
    pref.set(PREFS.demoDelegate, event.target.checked ? '1' : '');
    renderDemoPicker();
  });
  $('agentsRefresh').addEventListener('click', () => refreshAgents());
  setInterval(() => {
    if (auth.signedIn && !call && !agentsLoading && !hostedPending && !document.hidden
      && (backendVisible() || view === 'ready' && mode === 'delegation')) refreshAgents();
  }, 5000);
  $('copyLogin2').addEventListener('click', () => copy('/live login', tr('copy.command')));
  $('copyRemote').addEventListener('click', () => copy('/live remote on', tr('copy.command')));
  $('copyRemoteOff').addEventListener('click', () => copy('/live remote off', tr('copy.command')));
  $('openVoiceprint').addEventListener('click', openVoiceprint);
  $('voiceprintBack').addEventListener('click', () => {
    voiceprintView?.close();
    goChat();
    refreshVoiceprintEntry();
  });
  $('start').addEventListener('click', () => startCall());
  $('readyTabVoice').addEventListener('click', () => {
    pref.set(PREFS.serviceTab, '');
    renderServicePicker();
  });
  $('readyTabService').addEventListener('click', () => {
    pref.set(PREFS.serviceTab, '1');
    renderServicePicker();
  });

  // iOS pauses the microphone (the model's clock) in the background: end cleanly instead of stalling
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && call)
      endCall(tr('call.backgrounded'), 'warn');
  });
  window.addEventListener('pagehide', () => call && endCall(''));
}

/**
 * 对话 › 委派能力. On: the selected computer if it is online, else the first one online, else the server agent; the
 * choice is remembered like the settings' own. Off: plain calls (the scene stays as chosen).
 */
async function setDelegation(on) {
  if (call) return;
  if (!on) {
    pref.set(PREFS.serverAgent, 'off');
    setMode('qa', execution, {remember: true});
    return;
  }
  if (!backendReady()) {
    renderDelegationCard();
    return openTokens('backend');
  }
  const computers = agents.filter(a => a.kind !== 'server' && a.online && !a.busy);
  if (execution === 'server' && hosted.enabled) {
    if (!selectedAgent()?.online) return hostedAction('POST');
    return setMode('delegation', 'server', {remember: true});
  }
  if (!computers.some(a => a.agent_id === agentId) && computers.length) {
    agentId = computers[0].agent_id;
    pref.set(PREFS.agent, agentId);
  }
  if (computers.length) {
    pref.set(PREFS.serverAgent, 'off');
    return setMode('delegation', 'computer', {remember: true});
  }
  if (hosted.enabled) return hostedAction('POST');
  renderDelegationCard();
}

function selectVoice(id) {
  voice = id;
  renderStartSummary();
  pref.set(PREFS.voice, id);
  for (const chip of $('voices').children) chip.setAttribute('aria-checked', String(chip.dataset.voice === id));
  $('clonePanel').hidden = id !== 'clone';
  renderClone();
}

let clone = loadClone(); // {pcm, seconds, source, warning}: the 声音克隆 sample, or null
let cloneRecording = null;
let clonePreviewUrl = '';

function renderClone(message = '', kind = 'note') {
  $('cloneRemove').hidden = !clone || !!cloneRecording;
  $('cloneRecord').textContent = cloneRecording ? tr('clone.stopRecording') : clone ? tr('clone.recordAgain') : tr('clone.record');
  $('cloneScript').hidden = !cloneRecording;
  if (clonePreviewUrl) URL.revokeObjectURL(clonePreviewUrl);
  clonePreviewUrl = clone && !cloneRecording ? cloneWavUrl(clone) : '';
  $('clonePreview').hidden = !clonePreviewUrl;
  if (clonePreviewUrl) $('clonePreview').src = clonePreviewUrl;
  const status = $('cloneStatus');
  status.className = kind === 'error' ? 'error-text' : 'note';
  status.textContent = message || (clone
    ? `${tr(clone.trimmed ? 'clone.savedTrimmed' : 'clone.saved', {seconds: clone.seconds, max: CLONE_MAX_SECONDS,
      source: clone.source === 'record' ? tr('clone.sourceRecorded') : tr('clone.sourceUploaded')})}${clone.warning ? ` ${clone.warning}` : ''}`
    : tr('clone.none'));
}

async function useCloneSample(blob, source) {
  renderClone(tr('clone.processing'));
  try {
    clone = await prepareSample(blob, source);
    saveClone(clone);
    renderClone();
  } catch (error) {
    renderClone(error.message || tr('clone.unprocessable'), 'error');
  }
}

function wireClone() {
  $('cloneFile').addEventListener('change', event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) useCloneSample(file, 'upload');
  });
  $('cloneRecord').addEventListener('click', async () => {
    if (cloneRecording) return cloneRecording.stop();
    try {
      cloneRecording = await recordSample(seconds => renderClone(
        tr('clone.recording', {seconds: Math.min(seconds, CLONE_MAX_SECONDS).toFixed(1), max: CLONE_MAX_SECONDS})));
      renderClone(tr('clone.recording', {seconds: '0.0', max: CLONE_MAX_SECONDS}));
      const blob = await cloneRecording.done;
      cloneRecording = null;
      await useCloneSample(blob, 'record');
    } catch (error) {
      cloneRecording = null;
      renderClone(error?.name === 'NotAllowedError' ? tr('clone.noMic') : tr('clone.recordFailed'), 'error');
    }
  });
  $('cloneRemove').addEventListener('click', () => {
    clone = null;
    forgetClone();
    renderClone();
  });
}

/**
 * Opus costs gateway CPU, so it is for links where bandwidth matters: cellular, slow, or Data Saver.
 * Without the Network Information API (iOS Safari, Firefox) "auto" stays on PCM; the setting can force Opus.
 */
function wantOpus() {
  const choice = pref.get(PREFS.codec) || 'auto';
  if (choice !== 'auto') return choice === 'opus';
  const c = navigator.connection;
  if (!c) return false;
  return c.type === 'cellular' || c.saveData === true || ['slow-2g', '2g', '3g'].includes(c.effectiveType);
}

function serverUrl() {
  const typed = pref.get(PREFS.server);
  if (!typed) return defaultServerUrl(location);
  try {
    const url = new URL(typed);
    if (!['ws:', 'wss:', 'http:', 'https:'].includes(url.protocol)) throw new Error('scheme');
    url.search = '';
    return url.toString();
  } catch {
    return defaultServerUrl(location);
  }
}

// ---------------------------------------------------------------- the call

function startCall() {
  if (call) return;
  if (voice === 'clone' && !clone) {
    renderClone(tr('clone.needSample'), 'error');
    return readyNotice(tr('clone.needSampleNotice'), 'error');
  }
  const service = selectedService();
  if (service) return startCallWith('delegation', undefined, service);
  if (bundledScene) {
    if (!demoHasPageTools(bundledScene)) return readyNotice(tr('demo.starterOnly'), 'info');
    return startCallWith('delegation', bundledScene);
  }
  if (mode === 'delegation' && (agentsLoading || agentsError)) {
    refreshAgents();
    return readyNotice(tr('start.refreshing'));
  }
  if (mode === 'delegation' && !selectedAgent()) {
    if (execution === 'server') {
      hostedError = tr('hosted.notYetConnected');
      setMode(mode);
      openTokens();
      return;
    }
    openAgents();
    return toast(tr('start.pickComputer'));
  }
  if (mode === 'delegation' && execution === 'server' && !selectedAgent().online && !selectedAgent().busy) {
    hostedError = tr('hosted.offline');
    setMode(mode);
    openTokens();
    return;
  }
  if (mode === 'delegation' && (!selectedAgent().online || selectedAgent().busy))
    return readyNotice(selectedAgent().busy ? tr('start.targetBusy') : tr('start.targetOffline'), 'error');
  startCallWith(mode, mode === 'delegation' ? selectedAgent() : undefined);
}

/** A call in ``callMode`` with that computer, or (``service``) to a store on no computer, its backend this page. */
function startCallWith(callMode, agent, service) {
  // Audio must start inside this tap (iOS), before any await.
  const audio = new AudioIO();
  try {
    audio.unlock();
  } catch {
    readyNotice(tr('start.audioFailed'), 'error');
    return;
  }
  const current = {audio, voice, promptLanguage: service ? undefined : promptLanguageChoice(), attempt: 0,
    queuedSince: 0, captions: 0, mode: callMode, agent, service, tasks: new Map(), confirms: []};
  // A site demo either delegates to its computer (no page tools) or runs on the page tools alone, with no computer
  // attached, so nothing can be handed off; other workspaces delegate as always.
  current.pageToolsOnly = callMode === 'delegation' && demoHasPageTools(agent)
    && (demoReadOnly() || demoIsGame(agent) || !demoDelegating());
  // The voice model's tools for this page go with every call but a store's and a game's (each has its own rules).
  current.appTools = appToolsOn && !service && !(current.pageToolsOnly && demoIsGame(agent));
  current.tools = service ? service.tools : [...(current.pageToolsOnly ? demoSessionTools(agent) : []),
    ...(current.appTools ? appSessionTools(appToolChoices()) : [])];
  // Tools need the delegation contract; a call with none and no computer stays plain Q&A.
  current.sessionMode = callMode === 'delegation' || current.tools.length ? 'delegation' : 'qa';
  current.computer = callMode === 'delegation' && !current.pageToolsOnly && !service ? agent : undefined;
  call = current;
  readyPreview.hide();
  readyNotice('');
  resetTalking();
  setPill('connecting', tr('pill.connecting'));
  current.statusTimer = setInterval(() => tickTalking(current), 500);
  orb.state('live');
  show('talking');
  begin(current).catch(error => call === current && endCall(describeStartError(error), 'error'));
}

/** The prompt language a call asks for: the interface's unless the settings name one ("server": none). */
function promptLanguageChoice() {
  const chosen = pref.get(PREFS.promptLanguage);
  if (chosen === 'server') return undefined;
  if (chosen === 'en' || chosen === 'zh') return chosen;
  return language === 'zh-CN' ? 'zh' : 'en';
}

function promptLanguageLabel() {
  const chosen = pref.get(PREFS.promptLanguage);
  return chosen === 'server' ? tr('prompt.serverDefault') : chosen === 'en' ? 'English' : chosen === 'zh' ? '中文'
    : tr('prompt.followInterface', {language: language === 'zh-CN' ? '中文' : 'English'});
}

async function begin(current) {
  if (current.opus === undefined) current.opus = wantOpus() && (await opusSupported());
  if (!current.micStarted) {
    try {
      await current.audio.start();
    } catch (error) {
      if (call === current) endCall(describeStartError(error), 'error');
      return;
    }
    current.micStarted = true;
    wireAudio(current);
  }
  if (call !== current) return;
  let credential;
  try {
    credential = await auth.socketCredential();
  } catch (error) {
    if (call !== current) return;
    if (error.kind === 'auth') {
      endCall('');
      await auth.logout();
      show('login');
      loginError(tr('login.lapsed'));
    } else endCall(error.message, 'error');
    return;
  }
  if (call !== current) return;
  connect(current, credential);
}

function wireAudio(current) {
  const {audio} = current;
  audio.onPcm = pcm => {
    if (current.uplink) current.uplink.encode(pcm);
    else current.session?.sendAudio(pcm);
  };
  audio.onLevel = rms => {
    if (call === current) orb.level(audio.muted ? 0 : rms, 'user');
    noteVoice(current, audio.muted ? 0 : rms);
  };
  audio.onPlayback = status => {
    current.playback = status;
    if (call === current) orb.level(status.rms ?? 0, 'bot');
    current.botActive = status.playing && (status.rms ?? 0) > 0.003;
    updatePill(current);
  };
  audio.onInterrupted = message => call === current && endCall(tr('call.interrupted', {message}), 'warn');
}

function connect(current, credential) {
  closeCodecs(current);
  current.queuePosition = undefined; // a new socket has no place in the gateway's queue yet
  if (current.voiceprint === undefined) current.voiceprint = callVoiceprint() ?? null; // fixed for the whole call
  // voiceprint captions: pending until the gateway says on; off (service gone) and fallback (never heard you) show
  // the usual captions and stay so when the call reconnects
  if (current.voiceprint && !['off', 'fallback'].includes(current.focus?.state))
    current.focus = {state: 'pending', heard: false, misses: 0};
  current.focusLine = undefined;
  const {pageToolsOnly} = current;
  // A service call: the store's rules and tools, as in training (no memories, no pre-rendered greeting: the
  // assistant opens as the store's staff), and this page as the store's backend.
  const {service} = current;
  if (service) current.serviceBackend = new ServiceBackend(service);
  const url = new URL(serverUrl());
  if (service) url.searchParams.set('call', 'service');
  const cloning = current.voice === 'clone' && clone;
  const session = new DuplexSession({url: url.href, credential, voice: cloning ? 'serena' : current.voice, mode: current.sessionMode, promptLanguage: current.promptLanguage,
    voiceSample: cloning ? clone.pcm : '',
    agentId: current.computer?.agent_id, voiceprint: focusActive(current) ? current.voiceprint.id : undefined, protocols: offeredProtocols(current.opus),
    memories: current.mode === 'delegation' && !service ? demoVoiceInstructions(current.agent, !pageToolsOnly) : [],
    tools: current.tools,
    instructions: service?.instructions ?? '', basePrompt: !service, withoutTools: service ? SERVICE_WITHOUT_TOOLS : [],
    greeting: !service});
  current.session = session;
  const mine = () => call === current && current.session === session;
  const codecFailed = message => {
    if (!mine()) return;
    pref.set(PREFS.codec, 'pcm'); // the next attempt goes uncompressed
    $('codecPref').value = 'pcm';
    endCall(tr('call.codecFailed', {message}), 'error');
  };

  session.on('transport', ({transport}) => {
    if (transport === 'opus') {
      current.uplink = new OpusUplink(packet => session.sendAudio(packet), codecFailed);
      current.downlink = new OpusDownlink(samples => current.audio.playFloat(samples), codecFailed);
    }
    // A gateway holding a full house keeps the socket open before session.ready: that is the queue. This fallback
    // only covers a gateway that never says the position; once {"type":"queue"} arrives it is cancelled for good.
    clearTimeout(current.queueTimer);
    if (!Number.isFinite(current.queuePosition))
      current.queueTimer = setTimeout(() => mine() && session.state === 'starting' &&
        !Number.isFinite(current.queuePosition) && enterQueue(current), 1500);
  });
  session.on('queue', ({position}) => {
    if (!mine()) return;
    clearTimeout(current.queueTimer);
    current.queuePosition = Number(position);
    enterQueue(current, current.queuePosition);
  });
  session.on('ready', info => {
    if (!mine()) return;
    current.userCaptions = info.user_asr !== false;
    current.audio.setPrime?.(info.audio_prime_ms);
    clearTimeout(current.queueTimer);
    clearTimeout(current.retryTimer);
    if (current.queuedSince && $('vibrate').checked) navigator.vibrate?.([120, 80, 120]);
    current.queuedSince = 0;
    current.readyAt = Date.now();
    // Someone who went to another page while it connected stays there; the call waits in Chat.
    if (view === 'busy' || view === 'talking') show('talking');
    else current.screen = 'talking';
    setMuted(false);
    renderCallPrompt(current, info);
    if (current.voice === 'clone' && info.voice !== 'clone')
      toast(tr('clone.unsupported'));
    if (!current.captions) addCaption('system', current.service
      ? tr('caption.connectedService', {name: current.service.name}) : tr('caption.connected'));
    updatePill(current);
    requestWakeLock(current);
  });
  session.on('greeting', buffer => { if (mine()) current.audio.playGreeting(buffer); });
  session.on('audio', buffer => (current.downlink ? current.downlink.decode(buffer) : current.audio.play(buffer)));
  session.on('flush', () => {
    current.downlink?.flush(); // packets still decoding belong to the interrupted line
    current.audio.flush();
  });
  session.on('reply.started', () => {
    if (mine()) focusActive(current) ? checkFocus(current) : markUnrecognized(current);
    startBotCaption(current);
  });
  session.on('reply.text', ({delta}) => {
    heard(current, delta);
    if (!current.bot) startBotCaption(current);
    clearTimeout(current.previewCaptionTimer);
    if (preview.active) preview.caption(`${current.bot.text.textContent}${delta}`);
    current.bot.text.textContent += delta;
    scrollCaptions();
  });
  session.on('yield', () => interruptBot(current));
  session.on('reply.done', ({reason}) => {
    if (reason === 'yield') interruptBot(current);
    finishBot(current);
    // The line stays on the page a little after it is said, then clears.
    current.previewCaptionTimer = setTimeout(() => mine() && preview.caption(''), 6000);
  });
  session.on('stats', stats => {
    current.stats = stats;
  });
  session.on('user.text', ({delta, final, text}) => {
    if (!mine()) return;
    if (current.pageToolsOnly && final && text) current.lastSiteQuestion = text;
    heard(current, delta, text);
    if (focusActive(current)) return; // with a voiceprint, user.focus is the caption
    if (delta || text) clearVoice(current, true);
    userCaption(current, delta, final, text);
  });
  session.on('focus.state', ({state, reason}) => mine() && focusState(current, state, reason));
  session.on('user.focus', ({turn, text, final}) => {
    if (!mine() || !focusActive(current)) return;
    if (text) {
      current.focus.heard = true;
      clearVoice(current, true);
    }
    focusCaption(current, turn, text, final);
  });
  session.on('session.continued', () => {
    if (!mine()) return;
    finishBot(current);
    const divider = addCaption('system', tr('caption.continued'));
    divider.el.classList.add('divider');
  });
  session.on('task.update', task => mine() && renderTask(current, task));
  session.on('tool_call', frame => mine() && runClientTool(current, session, frame));
  session.on('confirm.request', req => mine() && askConfirm(current, req));
  session.on('agent.reconnecting', () => mine() && agentReconnecting(current, true));
  session.on('agent.online', () => mine() && agentReconnecting(current, false));
  session.on('agent.offline', () => mine() && agentOffline(current));
  session.on('warning', ({message}) => toast(tr('server.notice', {message})));
  session.on('closed', info => mine() && closed(current, session, info));
  session.start();
}

async function closed(current, session, info) {
  let {kind, message} = info;
  if (kind === 'busy') return enterQueue(current, undefined, true);
  // the gateway gave up after its queue timeout: say so, and leave retrying to the user
  if (kind === 'queue_timeout' || kind === 'timeout') return endCall(message, 'warn');
  if (kind === 'network' && !session.opened) {
    // a refused handshake (401/429/503) looks like a network error to a browser: ask /healthz
    const bearer = await auth.bearer().catch(() => undefined);
    const health = await probeHealth(serverUrl(), bearer ?? '');
    if (call !== current) return;
    if (health === 'busy') return enterQueue(current, undefined, true);
    if (health === 'unavailable' || (health === 'auth' && auth.mode === 'key')) ({message} = FAILURES[(kind = health)]);
    else message = tr('call.connectFailed');
  }
  if (kind.startsWith('agent_')) {
    endCall(message, 'error');
    refreshAgents();
    return;
  }
  if (kind === 'auth') {
    endCall('');
    if (auth.mode === 'key') auth.forgetKey();
    else await auth.logout();
    show('login');
    loginError(message);
    return;
  }
  endCall(kind === 'ended' ? '' : message, kind === 'ended' ? 'info' : 'error');
}

/** Full house: show the queue; refused sockets retry with a fresh ticket while the page stays open. */
function enterQueue(current, position, refused = false) {
  if (call !== current) return;
  if (!current.queuedSince) current.queuedSince = Date.now();
  if (NAV_OF[view] === 'chat') show('busy');
  else current.screen = 'busy';
  // keep the gateway's last reported position on screen; a refused socket has none until the retry is queued
  if (refused) current.queuePosition = undefined;
  const shown = Number.isFinite(position) ? position : current.queuePosition;
  $('queuePos').textContent = Number.isFinite(shown) ? String(shown) : '–';
  if (!refused) {
    $('busyRetry').textContent = '';
    return;
  }
  if (Date.now() - current.queuedSince > QUEUE_LIMIT_MS)
    return endCall(tr('queue.tooLong'), 'warn');
  closeCodecs(current);
  current.session = undefined;
  let wait = Math.min(30, 6 + 4 * current.attempt);
  const tick = () => {
    if (call !== current) return;
    if (wait <= 0) {
      current.attempt += 1;
      $('busyRetry').textContent = tr('queue.retrying');
      begin(current).catch(error => call === current && endCall(describeStartError(error), 'error'));
      return;
    }
    $('busyRetry').textContent = tr('queue.retryIn', {seconds: wait, waited: formatTime(Date.now() - current.queuedSince)});
    wait -= 1;
    current.retryTimer = setTimeout(tick, 1000);
  };
  tick();
}

function describeStartError(error) {
  const name = error?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return tr('start.noMicPermission');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('start.noMic');
  if (name === 'NotReadableError') return tr('start.micBusy');
  return tr('start.failed', {error: redact(error?.message ?? error)});
}

function closeCodecs(current) {
  current.uplink?.close();
  current.downlink?.close();
  current.uplink = current.downlink = undefined;
}

function endCall(message, level = 'info') {
  const current = call;
  call = undefined;
  if (current) {
    if (current.confirming) closeSheet(null);
    clearInterval(current.statusTimer);
    clearTimeout(current.queueTimer);
    clearTimeout(current.retryTimer);
    current.session?.stop();
    closeCodecs(current);
    current.audio.stop();
    current.wakeLock?.release().catch(() => undefined);
  }
  preview.hide();
  setPreviewMode(false);
  orb.state('idle');
  // A choice made by voice during the call (delegation, scene) is the one the next call starts with.
  ({mode, execution} = restoreMode(pref, PREFS));
  setMode(mode);
  if (view === 'talking' || view === 'busy') show('ready');
  else {
    updateNavCall();
    placeOrb(true);
  }
  readyNotice(message, level);
}

async function requestWakeLock(current) {
  try {
    current.wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    // unsupported or denied: the visibility handler still ends the call cleanly
  }
}

// ---------------------------------------------------------------- talking view

function wireTalking() {
  $('captions').addEventListener('scroll', () => {
    const box = $('captions');
    captionsFollow = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    $('latestCaption').hidden = captionsFollow;
  }, {passive: true});
  $('latestCaption').addEventListener('click', () => {
    captionsFollow = true;
    scrollCaptions();
  });
  $('end').addEventListener('click', () => endCall(''));
  $('mute').addEventListener('click', () => setMuted(!call?.audio.muted));
  $('previewToggle').addEventListener('click', () => setPreviewMode(!previewOn));
  $('text').addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) $('textForm').requestSubmit();
  });
  $('textForm').addEventListener('submit', event => {
    event.preventDefault();
    const text = $('text').value.trim();
    if (text && call?.session?.sendText(text)) {
      call.lastSpokeAt = Date.now(); // a typed request is a new request for the page tools too
      const cap = addCaption('user', text);
      cap.head.firstChild.textContent = tr('caption.youAttached');
      cap.el.classList.add('attached');
      $('text').value = '';
      toast(tr('text.attached'), 4500);
    }
  });
  // iOS Safari has no vibration API: do not offer what cannot happen
  if (typeof navigator.vibrate !== 'function') $('vibrate').closest('.toggle-row').hidden = true;
  $('busyBack').addEventListener('click', () => endCall(tr('queue.cancelled')));
  $('busyCancel').addEventListener('click', () => endCall(tr('queue.cancelled')));
  let placing = 0;
  const follow = () => {
    cancelAnimationFrame(placing);
    placing = requestAnimationFrame(() => placeOrb());
  };
  window.addEventListener('resize', follow);
  document.addEventListener('scroll', follow, {capture: true, passive: true});
  new ResizeObserver(follow).observe(document.querySelector('.app-main'));
}

function resetTalking() {
  // Attached text: the model reads it as pasted material ([USER TEXT #n]) and acts when the user refers to it by
  // voice; typed text alone never starts a task (verified with the real model). Plain Q&A ignores it, so the box is
  // there only for calls on the delegation contract (any call with tools or a computer), and never for a store.
  const attachable = call?.sessionMode === 'delegation' && !call.service;
  $('textForm').hidden = !!call?.service;
  $('text').disabled = !attachable;
  $('attach').disabled = !attachable;
  $('text').placeholder = attachable ? tr('text.placeholder') : tr('text.unavailable');
  $('text').value = '';
  $('captions').replaceChildren();
  captionsFollow = true;
  $('conversationLayout').dataset.mode = call?.sessionMode ?? 'qa';
  $('promptDetails').hidden = true;
  $('promptView').replaceChildren();
  // A demo workspace's page (or the temporary folder's, with a computer working in it) can fill the call area. Scenes
  // with a page start there; a folder the backend builds in switches over when a page appears.
  const target = call?.agent;
  const available = call?.mode === 'delegation' && preview.show(target);
  $('previewToggle').hidden = !available;
  previewOn = false;
  setPreviewMode(available && demoHasPageTools(target));
  $('latestCaption').hidden = true;
  $('timer').textContent = '00:00';
  $('statsLine').textContent = tr('stats.empty');
  $('statsLine').hidden = !detailsOn;
  $('netHint').hidden = true;
  setMuted(false);
}

/** Preview mode: the page fills the call area beside the conversation, and the orb moves to its corner. */
function setPreviewMode(on) {
  previewOn = Boolean(on && call && preview.active);
  $('conversationLayout').dataset.preview = previewOn ? 'on' : 'off';
  $('previewPane').hidden = !previewOn;
  $('previewToggle').setAttribute('aria-pressed', String(previewOn));
  $('previewToggleLabel').textContent = previewOn ? tr('preview.hide') : tr('preview.show');
  requestAnimationFrame(() => placeOrb(true));
}

function setMuted(muted) {
  call?.audio.setMuted(muted);
  if (call) orb.state(muted ? 'muted' : 'live');
  $('mute').setAttribute('aria-pressed', String(muted));
  $('mute').setAttribute('aria-label', muted ? tr('mute.unmute') : tr('mute.mute'));
  $('muteLabel').textContent = muted ? tr('mute.muted') : tr('mute.label');
  if (call) updatePill(call);
}

function setPill(state, text) {
  $('pill').dataset.state = state;
  $('pillText').textContent = text;
}

function updatePill(current) {
  if (!current.readyAt) return;
  const on = current.service ? ` · ${current.service.name}` : current.pageToolsOnly ? ` · ${tr('pill.pageTools')}`
    : current.agent && current.agent.kind !== 'server'
      ? ` · ${current.agentOffline ? tr('pill.agentOffline') : current.agentReconnecting ? tr('pill.agentReconnecting')
        : tr('pill.directing', {name: current.agent.name})}`
    : '';
  if (current.botActive) setPill('speaking', `${tr('pill.speaking')}${on}`);
  else if (current.audio.muted) setPill('muted', `${tr('pill.muted')}${on}`);
  else if (current.hearing) setPill('listening', `${tr('pill.hearing')}${on}`);
  else setPill('listening', current.agent || current.service ? `${tr('pill.listening')}${on}` : tr('pill.listeningPlain'));
}

function addCaption(role, text) {
  const box = $('captions');
  const el = document.createElement('div');
  el.className = `cap ${role}`;
  const head = document.createElement('div');
  head.className = 'cap-head';
  const who = document.createElement('span');
  who.textContent = role === 'bot' ? tr('who.assistant') : role === 'user' ? tr('who.you') : '';
  head.append(who);
  const body = document.createElement('div');
  body.className = 'cap-text';
  body.textContent = text;
  if (role !== 'system') el.append(head);
  el.append(body);
  box.append(el);
  while (box.children.length > 60) box.firstChild.remove();
  if (call) call.captions += 1;
  scrollCaptions();
  return {el, head, text: body};
}

/** The user's own words (when the server sends user.text): one line grows by deltas until final. */
function userCaption(current, delta, final, text) {
  if (!liveCaptionsOn) return; // live transcription off: the user's words are not shown
  if (!current.userLine) {
    if (!delta && !text) return;
    current.userLine = addCaption('user', '');
    current.userLine.el.classList.add('live');
  }
  if (text !== undefined && final) current.userLine.text.textContent = text;
  else current.userLine.text.textContent += delta;
  scrollCaptions();
  if (final) {
    current.userLine.el.classList.remove('live');
    if (!current.userLine.text.textContent.trim()) current.userLine.el.remove();
    current.userLine = undefined;
  }
}

/** Microphone level -> whether the user is talking now (status pill) and has said something since the last caption. */
function noteVoice(current, rms) {
  if (call !== current || !current.readyAt) return;
  const now = Date.now();
  if (rms > VOICE_RMS) {
    if (!current.voiceMs) current.voiceStartAt = now;
    current.voiceMs = (current.voiceMs ?? 0) + 50;
    current.lastVoiceAt = now;
    if (current.voiceMs >= VOICE_MIN_MS) current.spokeAt = current.lastSpokeAt = current.voiceStartAt;
    // A request, not a blip: echo and short sounds pass VOICE_MIN_MS but not this (game turns use it).
    if (current.voiceMs >= REQUEST_MIN_MS) current.lastRequestAt = current.voiceStartAt;
  }
  const hearing = current.voiceMs >= VOICE_MIN_MS && now - (current.lastVoiceAt ?? 0) < VOICE_HOLD_MS;
  if (!hearing && now - (current.lastVoiceAt ?? 0) >= VOICE_HOLD_MS) current.voiceMs = 0;
  if (hearing !== !!current.hearing) {
    current.hearing = hearing;
    updatePill(current);
  }
}

/** A caption arrived: speech that started before it is written out; a recent placeholder is no longer needed. */
function clearVoice(current, captioned) {
  current.captionAt = Date.now();
  if (captioned && current.unrecognized && current.captionAt - current.unrecognized.at < 3000) current.unrecognized.el.remove();
  current.unrecognized = undefined;
}

/** The model answers speech the caption model wrote nothing for: say so instead of showing nothing. */
function markUnrecognized(current) {
  if (current.userCaptions === false || !liveCaptionsOn) return;
  const spokeAt = current.spokeAt;
  current.spokeAt = undefined;
  // only speech no caption has come for since it started (a caption mid-speech counts for the whole stretch)
  if (!spokeAt || current.userLine || (current.captionAt ?? 0) >= spokeAt) return;
  const line = addCaption('user', tr('caption.unrecognized'));
  line.el.classList.add('unrecognized');
  current.unrecognized = {el: line.el, at: Date.now()};
}

// ---------------------------------------------------------------- voiceprint captions (labs)

function focusActive(current) {
  return current.focus?.state === 'pending' || current.focus?.state === 'on';
}

function focusState(current, state, reason) {
  const focus = current.focus;
  if (!focus || focus.state === 'off' || focus.state === 'fallback') return;
  if (state === 'on') {
    if (focus.state === 'on') return;
    focus.state = 'on';
    addCaption('system', tr('voiceprint.on', {name: current.voiceprint.name}));
    return;
  }
  focus.state = 'off';
  finishFocusLine(current);
  addCaption('system', reason === 'voiceprint_not_found' ? tr('voiceprint.deleted')
    : tr('voiceprint.unavailable'));
  if (reason === 'voiceprint_not_found') {
    pref.set(PREFS.voiceprint, '');
    refreshVoiceprintEntry();
  }
}

/** The model keeps answering speech the voiceprint never matched: likely another device's voiceprint. */
function checkFocus(current) {
  const spokeAt = current.spokeAt;
  current.spokeAt = undefined;
  if (current.focus.heard || !spokeAt) return;
  current.focus.misses += 1;
  if (current.focus.misses < 3) return;
  current.focus.state = 'fallback';
  finishFocusLine(current);
  addCaption('system', tr('voiceprint.fallback'));
}

/** The voiceprint's words: one line per turn, replaced by each snapshot; a final "" drops it. */
function focusCaption(current, turn, text, final) {
  if (!liveCaptionsOn) return; // live transcription off: the user's words are not shown
  let line = current.focusLine;
  if (line && line.turn !== turn) line = finishFocusLine(current);
  if (!line) {
    if (!text) return;
    line = current.focusLine = {...addCaption('user', ''), turn};
    line.el.classList.add('live');
  }
  line.text.textContent = text;
  scrollCaptions();
  if (final) finishFocusLine(current);
}

function finishFocusLine(current) {
  const line = current.focusLine;
  current.focusLine = undefined;
  if (!line) return undefined;
  line.el.classList.remove('live');
  if (!line.text.textContent.trim()) line.el.remove();
  return undefined;
}

function startBotCaption(current) {
  finishBot(current);
  for (const old of $('captions').querySelectorAll('.cap.now')) old.classList.remove('now');
  current.bot = addCaption('bot', '');
  current.bot.userTurn = current.lastSpokeAt;
  current.bot.el.classList.add('now', 'speaking');
}

function interruptBot(current) {
  const bot = current.bot;
  if (!bot || bot.head.querySelector('.tag')) return;
  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.textContent = tr('caption.interrupted');
  bot.head.append(tag);
  bot.el.classList.remove('now');
  finishBot(current);
}

function finishBot(current) {
  const bot = current.bot;
  if (!bot) return;
  bot.el.classList.remove('speaking');
  if (!bot.text.textContent && !bot.head.querySelector('.tag')) bot.el.remove();
  current.bot = undefined;
}

function scrollCaptions() {
  const box = $('captions');
  if (captionsFollow) box.scrollTop = box.scrollHeight;
  $('latestCaption').hidden = captionsFollow || !box.children.length;
}

function formatTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function tickTalking(current) {
  if (call !== current) return;
  const {session} = current;
  const now = Date.now();
  if (current.readyAt) $('timer').textContent = formatTime(now - current.readyAt);
  updateNavCall();
  if (!session) return;
  if (!current.rateAt || now - current.rateAt >= 1900) {
    if (current.rateAt && current.rateSession === session) {
      const s = (now - current.rateAt) / 1000;
      current.kbps = {up: ((session.sentBytes - current.rateSent) * 8) / s / 1000,
        down: ((session.receivedBytes - current.rateReceived) * 8) / s / 1000};
    }
    Object.assign(current, {rateAt: now, rateSession: session, rateSent: session.sentBytes,
      rateReceived: session.receivedBytes});
  }
  const parts = [];
  const st = current.stats;
  const grade = (v, good, warn) => (v <= good ? '' : v <= warn ? 'warn' : 'bad');
  parts.push([tr('stats.inputLag', {ms: st?.input_lag_ms ?? '–'}), st ? grade(st.input_lag_ms ?? 0, 200, 500) : '']);
  parts.push([tr('stats.frameTime', {ms: st?.frame_ms_p50 != null ? Math.round(st.frame_ms_p50) : '–'}),
    st ? grade(st.frame_ms_p50 ?? 0, 60, 80) : '']);
  if (st?.backlog_frames > 1) parts.push([tr('stats.backlog', {frames: st.backlog_frames}), grade(st.backlog_frames, 1, 3)]);
  const codec = session.transport === 'opus' ? 'Opus' : 'PCM';
  parts.push([current.kbps ? `${codec} ↑${Math.round(current.kbps.up)} ↓${Math.round(current.kbps.down)} kbps` : codec, '']);
  const underruns = current.playback?.underruns ?? 0;
  if (underruns) parts.push([tr('stats.underruns', {count: underruns}), 'warn']);
  const upMs = Math.round(session.bufferedAmount / (session.transport === 'opus' ? 3 : 32));
  // everyone gets one plain sentence when the audio is visibly suffering (rule: client.js networkUnstable)
  current.gaps ??= [];
  for (let n = current.seenUnderruns ?? 0; n < underruns; n += 1) current.gaps.push(now);
  current.seenUnderruns = underruns;
  current.gaps = current.gaps.filter(t => now - t <= 60000);
  const triggered = networkUnstable({gaps: current.gaps, uploadBacklogMs: upMs, now});
  if (triggered) current.unstableAt = now;
  const unstable = triggered || networkUnstable({now, lastShownAt: current.unstableAt});
  $('netHint').textContent = UNSTABLE_TEXT;
  $('netHint').hidden = detailsOn || !unstable;
  $('statsLine').hidden = !detailsOn;
  if (upMs > 300) parts.push([tr('stats.uploadBacklog', {ms: upMs}), upMs > 1000 ? 'bad' : 'warn']);
  const line = $('statsLine');
  line.replaceChildren();
  parts.forEach(([text, level], i) => {
    if (i) line.append(document.createTextNode('·'));
    const span = document.createElement('span');
    span.textContent = text;
    if (level) span.className = level;
    line.append(span);
  });
  if (upMs > 3000 && !current.slowWarned) {
    current.slowWarned = true;
    toast(tr('net.slowUpload'));
  }
}

// ---------------------------------------------------------------- remote delegation: tasks during the call

const TASK_STATUS = {running: tr('tasksTab.running'), needs_confirm: tr('tasks.waitingConfirm'), done: tr('task.done'), failed: tr('task.failed'), stopped: tr('task.stopped')};

function renderTask(current, t) {
  if (t.presentation === 'dialogue' && t.status !== 'needs_confirm') return;
  // The backend's work is part of the conversation: a card in the same stream as the replies, live as it goes.
  const box = $('captions');
  let card = current.tasks.get(t.task_id);
  if (!card) {
    const el = document.createElement('details');
    el.className = 'task cap-task';
    el.open = true;
    const who = document.createElement('div');
    who.className = 'cap-head task-who';
    who.append(icon('bot'), document.createTextNode(tr('task.backend', {name: current.agent?.name ?? tr('task.backendAgent')})));
    const disclosure = document.createElement('summary');
    const head = document.createElement('div');
    head.className = 'task-head';
    const badge = document.createElement('span');
    badge.className = 'badge';
    const title = document.createElement('span');
    title.className = 'task-title';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'pill-btn danger-text';
    stop.append(icon('square'), document.createTextNode(tr('hosted.stopAction')));
    stop.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (current.session?.cancelTask(t.task_id)) {
        stop.disabled = true;
        stop.textContent = tr('task.stopping');
      }
    });
    const detail = document.createElement('div');
    detail.className = 'task-detail';
    head.append(badge, title, stop);
    card = {el, badge, title, stop, detail};
    disclosure.append(who, head);
    el.append(disclosure, detail, ...attachActivity(card));
    card.expanded = true;
    box.append(el);
    current.tasks.set(t.task_id, card);
  }
  const built = (t.files ?? []).some(file => /\.html?$/i.test(String(file?.path ?? '')));
  let status = TASK_STATUS[t.status] ? t.status : 'running';
  if (current.agentOffline && (status === 'running' || status === 'needs_confirm')) status = 'failed';
  card.status = status;
  card.el.dataset.status = status;
  card.badge.dataset.state = status;
  card.badge.textContent = TASK_STATUS[status];
  if (t.title) card.title.textContent = t.title;
  if (typeof t.detail === 'string') card.detail.textContent = t.detail.slice(0, 2000);
  renderActivity(card, t);
  // a card with the computer's own conclusion shows that instead of the plain detail (usually the same text)
  card.detail.hidden = !card.detail.textContent || hasSummary(card);
  const live = status === 'running' || status === 'needs_confirm';
  card.stop.hidden = !live;
  if (live && card.stop.textContent !== tr('task.stopping')) card.stop.disabled = false;
  // the computer moved on (approved elsewhere, timed out, stopped): drop a confirmation still on screen
  if (current.confirming?.task_id === t.task_id && status !== 'needs_confirm') closeSheet(null);
  scrollCaptions();
  // A page the backend just finished building: show it (once per task), with the orb in the corner.
  if (status === 'done' && built && preview.active && !card.previewed) {
    card.previewed = true;
    preview.refresh({reloadPage: true});
    setPreviewMode(true);
    toast(tr('preview.opened'));
  }
}

const PAGE_TOOL_NAMES = new Set(['show_page', 'read_page', 'search_site']);
const TOOL_STATES = {done: tr('task.done'), failed: tr('task.failed'), skipped: tr('tool.skipped'), refused: tr('tool.refused'), delegated: tr('tool.delegated'), forwarded: tr('tool.forwarded'),
  answered: tr('tool.answered')};

/**
 * One line in the conversation per tool the voice model called on this page: its name and arguments, how it went,
 * and, opened, the full result it was given.
 */
function toolCaption(frame, {state, result, ms, note}) {
  const args = Object.entries(frame.arguments ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ');
  const el = document.createElement('details');
  el.className = `cap tool tool-${state}`;
  const summary = document.createElement('summary');
  const name = document.createElement('code');
  name.textContent = `${frame.name}(${args})`;
  const status = document.createElement('span');
  status.className = 'tool-state';
  status.textContent = `${TOOL_STATES[state]}${ms !== undefined ? ` · ${Math.round(ms)} ms` : ''}`;
  summary.append(`${tr('tool.call')} `, name, status);
  el.append(summary);
  const lines = [];
  if (note) lines.push(note);
  if (typeof result === 'string') lines.push(result);
  else if (result) {
    const {text, ...rest} = result;
    lines.push(JSON.stringify(rest));
    if (text) lines.push(`${tr('tool.textLength', {count: text.length})}:\n${text}`);
  }
  const body = document.createElement('pre');
  body.className = 'tool-detail';
  body.textContent = lines.join('\n');
  el.append(body);
  $('captions').append(el);
  scrollCaptions();
}

/** The conversation's last words, the user's captions and the model's replies: they tell a client tool the language. */
function heard(current, delta, text) {
  current.heard = (text ?? `${current.heard ?? ''}${delta ?? ''}`).slice(-60);
}

/**
 * The voice model called one of this page's own tools (a demo workspace's show_page / read_page): run it here and give
 * the model the result, as compact JSON. The model sometimes repeats a call on the next frames; one run is enough.
 */
async function runClientTool(current, session, frame) {
  if (current.service) return runServiceTool(current, session, frame);
  if (current.pageToolsOnly && demoIsGame(current.agent)) return runGameTool(current, session, frame);
  if (current.appTools && APP_TOOL_NAMES.has(frame.name)) return runPageAppTool(current, session, frame);
  if (frame.name === 'delegate' && !current.computer && !current.pageToolsOnly) {
    // A call with this page's tools but no backend: say so, so the model can tell the user how to turn it on.
    const text = 'result failed\nDelegation is off for this call: no backend agent is attached. Tell the user briefly '
      + 'that they can switch on Delegation ability in Chat (it needs a backend; Settings, Backend) for the next conversation.';
    session.sendToolResult(text);
    toolCaption(frame, {state: 'refused', result: text, note: tr('tool.noBackend')});
    return;
  }
  const showPage = demoReadOnly() && current.pageToolsOnly ? page => {
    if (call !== current || current.session !== session || !preview.active) return false;
    preview.goTo(page);
    return true;
  } : undefined;
  if (frame.name === 'delegate' && current.pageToolsOnly) {
    // The model sometimes ends its answer to a page tool with a delegate call for the same request: a result would
    // start another reply that says the answer again. As for the page tools below: none until the user speaks.
    if (current.clientToolAt && !((current.lastSpokeAt ?? 0) > current.clientToolAt)) {
      toolCaption(frame, {state: 'skipped', note: tr('tool.skipAnswered')});
      return;
    }
    // No computer on this call: answer the request from the site (search, open the best page) as a finished task,
    // so the model has something to say; only when nothing matches is it told this cannot be done here.
    const started = performance.now();
    const request = String(frame.arguments?.text ?? '');
    const turn = current.lastSpokeAt;
    const spoken = current.bot && current.bot.userTurn === turn ? current.bot.text.textContent : '';
    const question = current.lastSiteQuestion;
    const answer = await answerFromSite(current.agent, request, current.heard ?? '', showPage)
      .catch(() => null);
    if (call !== current || current.session !== session) return;
    if (current.lastSpokeAt === turn && siteAnswerAlreadySpoken(question, request, spoken, answer?.text)) {
      current.clientToolAt = Date.now();
      toolCaption(frame, {state: 'answered', result: answer.text, ms: performance.now() - started,
        note: tr('tool.sameQuestion')});
      return;
    }
    const text = answer?.text
      ?? 'result failed\nDelegation is off for this call and nothing on the site matches. Tell the user briefly.';
    session.sendToolResult(text);
    current.clientToolAt = Date.now();
    toolCaption(frame, answer
      ? {state: 'answered', result: text, ms: performance.now() - started, note: tr('tool.siteAnswered', {page: answer.page})}
      : {state: 'refused', result: text, note: tr('tool.siteNothing')});
    return;
  }
  const key = `${frame.name} ${JSON.stringify(frame.arguments ?? {})}`;
  if (current.lastClientTool?.key === key && Date.now() - current.lastClientTool.at < 3000) return;
  current.lastClientTool = {key, at: Date.now()};
  // One page per request: after a result, the model tends to tour the site on its own, each result prompting the
  // next call and reply. A call before the user has spoken again (microphone, noteVoice) is not run and gets no
  // result: any answer, even a refusal, starts another turn, while none lets the model fall quiet.
  // lastSpokeAt, not spokeAt: the caption placeholder (markUnrecognized) clears spokeAt as each reply starts.
  if (PAGE_TOOL_NAMES.has(frame.name) && current.clientToolAt && !((current.lastSpokeAt ?? 0) > current.clientToolAt)) {
    toolCaption(frame, {state: 'skipped', note: tr('tool.skipNotAsked')});
    return;
  }
  const started = performance.now();
  const result = await runDemoTool(current.agent, frame, current.heard ?? '', null, showPage)
    .catch(error => ({error: error.message}));
  if (call !== current || current.session !== session) return;
  if (!result) {
    // Not one of this page's tools: delegate and memory go to the gateway and the computer as always.
    toolCaption(frame, frame.name === 'delegate'
      ? {state: 'delegated', note: tr('tool.delegatedNote')}
      : {state: 'forwarded', note: tr('tool.gateway')});
    return;
  }
  current.clientToolAt = Date.now();
  const text = JSON.stringify(result);
  session.sendToolResult(text);
  // No task card for these (nothing is delegated): the conversation shows the call and what it returned.
  toolCaption(frame, {state: result.error ? 'failed' : 'done', result, ms: performance.now() - started});
}

// Per spoken request the model may use a few of this page's tools (read the settings, then change one); calls after
// that get no result until the user speaks again, which lets the model fall quiet instead of touring the app.
const APP_TOOLS_PER_REQUEST = 4;

/** One of the page's own tools (app-tools.js): open a page, read or change a setting, the preview, Help. */
function runPageAppTool(current, session, frame) {
  const key = `${frame.name} ${JSON.stringify(frame.arguments ?? {})}`;
  if (current.lastClientTool?.key === key && Date.now() - current.lastClientTool.at < 3000) return;
  current.lastClientTool = {key, at: Date.now()};
  if ((current.lastSpokeAt ?? 0) > (current.appTurnAt ?? 0) || !current.appTurnAt) {
    current.appTurnAt = Date.now();
    current.appCalls = 0;
  }
  if (++current.appCalls > APP_TOOLS_PER_REQUEST) {
    toolCaption(frame, {state: 'skipped', note: tr('tool.skipNotAsked')});
    return;
  }
  const started = performance.now();
  let result;
  try {
    result = runAppTool(frame, appToolApi);
  } catch (error) {
    result = {ok: false, error: error.message};
  }
  session.sendToolResult(JSON.stringify(result));
  toolCaption(frame, {state: result?.ok === false ? 'failed' : 'done', result, ms: performance.now() - started});
}

/** What change_setting accepts, for the tool's description. */
function appToolChoices() {
  const scenes = ['plain', ...(demoReadOnly() ? demoWorkspaces().map(w => w.name) : [])];
  return {voices: [...VOICES.map(v => v.id), ...(clone ? ['clone'] : [])], scenes};
}

const onOff = value => (value ? 'on' : 'off');

/** The app as the page tools see it (app-tools.js runAppTool). */
const appToolApi = {
  open(target, section) {
    if (target === 'chat') goChat();
    else if (target === 'workspace') show('workspace');
    else if (target === 'settings') openTokens(section);
    else if (target === 'help') openHelp();
  },
  settings() {
    const agent = selectedAgent();
    return {
      interface_language: language === 'zh-CN' ? 'zh' : 'en',
      prompt_language: pref.get(PREFS.promptLanguage) || 'follow_interface',
      voice: voiceLabel(),
      scene: sceneLabel(),
      delegation: onOff(mode === 'delegation'),
      backend: !backendReady() ? 'none connected' : mode !== 'delegation' ? 'available'
        : execution === 'server' ? 'server agent' : agent ? `${agent.name} (${agentState(agent).text})` : 'no computer chosen',
      live_captions: onOff(liveCaptionsOn),
      connection_details: onOff(detailsOn),
      front_end_model: 'AmphionLive-1',
      preview: call && preview.active ? onOff(previewOn) : 'no page',
      in_call: Boolean(call),
    };
  },
  change(name, value) {
    const next = call ? tr('tool.nextCall') : undefined;
    if (name === 'voice') {
      const id = VOICES.find(v => v.id === value || v.label.toLowerCase().includes(value.toLowerCase()))?.id
        ?? (value === 'clone' ? 'clone' : undefined);
      if (!id) return {error: `unknown voice; one of ${appToolChoices().voices.join(', ')}`};
      if (id === 'clone' && !clone) return {error: 'no voice clone sample yet: record or upload one in Settings, Voice front end'};
      selectVoice(id);
      return {note: next};
    }
    if (name === 'scene') {
      if (value === 'plain') {
        bundledScene = undefined;
        renderDemoPicker();
        return {note: next};
      }
      const workspace = demoReadOnly() && demoWorkspaces().find(w => w.name === value || w.title === value);
      if (!workspace) return {error: `unknown scene; one of ${appToolChoices().scenes.join(', ')}`};
      bundledScene = {workspace: workspace.name};
      renderDemoPicker();
      return {note: next};
    }
    if (name === 'delegation') {
      if (value === 'on' && !backendReady()) return {error: 'no backend is connected: set one up in Settings, Backend'};
      if (call) {
        rememberMode(pref, PREFS, value === 'on' ? 'delegation' : 'qa', execution);
        if (value === 'off') pref.set(PREFS.serverAgent, 'off');
        return {note: next};
      }
      setDelegation(value === 'on');
      return {};
    }
    if (name === 'live_captions') {
      liveCaptionsOn = value === 'on';
      $('liveCaptions').checked = liveCaptionsOn;
      pref.set(PREFS.liveCaptions, liveCaptionsOn ? '1' : '');
      return {};
    }
    if (name === 'connection_details') {
      detailsOn = value === 'on';
      $('showDetails').checked = detailsOn;
      pref.set(PREFS.details, detailsOn ? '1' : '');
      $('statsLine').hidden = !detailsOn;
      return {};
    }
    if (name === 'prompt_language') {
      const stored = {follow_interface: '', en: 'en', zh: 'zh', server_default: 'server'}[value];
      if (stored === undefined) return {error: 'one of follow_interface, en, zh, server_default'};
      pref.set(PREFS.promptLanguage, stored);
      $('promptLanguage').value = stored;
      renderStartSummary();
      return {note: next};
    }
    return {error: 'unknown setting'};
  },
  preview(on) {
    if (!call || !preview.active) return {error: 'there is no page to preview in this call'};
    setPreviewMode(on);
    if (view !== 'talking') goChat();
    return {};
  },
  showHelp(topic) {
    openHelp(topic);
  },
};

/** A service call's tools: this page is the store's backend; nothing is delegated (no computer on the line). */
function runServiceTool(current, session, frame) {
  if (frame.name === 'memory') {
    toolCaption(frame, {state: 'forwarded', note: tr('tool.gateway')});
    return;
  }
  const key = `${frame.name} ${JSON.stringify(frame.arguments ?? {})}`;
  if (current.lastClientTool?.key === key && Date.now() - current.lastClientTool.at < 3000) return;
  current.lastClientTool = {key, at: Date.now()};
  const result = frame.name === 'delegate' ? undefined : current.serviceBackend.run(frame.name, frame.arguments ?? {});
  if (!result) {
    const names = current.service.tools.map(tool => tool.name).join(', ');
    const text = `result failed\nThere is no computer on this call. Use the store's tools (${names}), `
      + 'or tell the caller briefly that this cannot be done on the phone.';
    session.sendToolResult(text);
    toolCaption(frame, {state: 'refused', result: text, note: tr('tool.serviceRefused')});
    return;
  }
  const text = JSON.stringify(result);
  session.sendToolResult(text);
  toolCaption(frame, {state: 'done', result, note: tr('tool.serviceBackend')});
}

/** 任务 › 提示词与工具: what this call's model reads, as the server reports it (session.ready, show_prompt). */
function renderCallPrompt(current, info) {
  // What the model reads, when the server says (a store's prompt is the point of its call): a detail, kept folded.
  if (current.sessionMode !== 'delegation' || (typeof info.system_prompt !== 'string' && !current.service)) return;
  const tools = Array.isArray(info.tools) ? info.tools : [];
  $('promptDetails').hidden = false;
  $('promptDetails').open = !!current.service;   // a store's prompt is the point of the call; a workspace's a detail
  if (typeof info.system_prompt !== 'string') {
    $('promptSummary').textContent = '';
    $('promptView').replaceChildren();
    const note = document.createElement('p');
    note.className = 'prompt-note';
    note.textContent = tr('prompt.missing');
    $('promptView').append(note);
    return;
  }
  $('promptSummary').textContent = tr('prompt.summary', {chars: info.system_prompt.length, tools: tools.length});
  const where = current.service ? tr('prompt.whereService', {name: current.service.name})
    : current.pageToolsOnly ? tr('prompt.wherePageTools')
      : tr('prompt.whereDefault');
  renderPromptView($('promptView'), {systemPrompt: info.system_prompt, tools,
    note: tr('prompt.note', {model: info.model ?? '—', where})});
  // A caller orders from the menu (or asks about an order): keep it at the top while the call goes on.
  if (current.service) $('promptView').prepend(renderStoreCard(current.service));
}

// One spoken request, one change to the game: the model otherwise plays on by itself, every result prompting a reply
// with the next call (a finished challenge, then the next, its stars...). So per request (REQUEST_MIN_MS of speech)
// it may look at the board, and make one call that changes it (several moves go in one move_robot); later calls get
// no result until the user speaks again, which lets the model fall quiet.
const GAME_LOOKS_PER_REQUEST = 3;
const GAME_READ_TOOLS = new Set(['look']);

/** A game call (demoIsGame): the game page in the call's preview runs it; its JSON result goes back to the model. */
async function runGameTool(current, session, frame) {
  if (frame.name === 'delegate') {
    const names = demoSessionTools(current.agent).map(tool => tool.name).join(', ');
    const text = `result failed\nThere is no computer on this call. Use the game tools (${names}), `
      + 'or tell the user briefly that the game cannot do that.';
    session.sendToolResult(text);
    toolCaption(frame, {state: 'refused', result: text, note: tr('tool.gameRefused')});
    return;
  }
  if ((current.lastRequestAt ?? 0) > (current.gameTurnAt ?? 0)) {
    current.gameTurnAt = Date.now();
    current.gameActed = false;
    current.gameLooks = 0;
    current.gameRetries = 0;
  }
  // Not run, and no result: any result starts another reply, while none lets the model fall quiet.
  const reading = GAME_READ_TOOLS.has(frame.name);
  const skip = current.gameActed ? tr('tool.gameActed')
    : reading && current.gameLooks >= GAME_LOOKS_PER_REQUEST ? tr('tool.gameLooked') : '';
  if (skip) {
    toolCaption(frame, {state: 'skipped', note: skip});
    return;
  }
  if (reading) current.gameLooks = (current.gameLooks ?? 0) + 1;
  else current.gameActed = true;
  const started = performance.now();
  const result = await runDemoTool(current.agent, frame, current.heard ?? '', preview.frame)
    .catch(error => ({ok: false, error: error.message}));
  if (call !== current || current.session !== session) return;
  if (!result) {
    toolCaption(frame, {state: 'forwarded', note: tr('tool.gateway')});   // memory: the gateway's
    return;
  }
  // A call the game refused (bad arguments, no path) changed nothing: the model may try again, twice.
  if (!reading && result.ok === false && (current.gameRetries = (current.gameRetries ?? 0) + 1) <= 2) current.gameActed = false;
  session.sendToolResult(JSON.stringify(result));
  toolCaption(frame, {state: result.ok === false ? 'failed' : 'done', result, ms: performance.now() - started});
}

/** The computer asks before a risky step; one sheet at a time, 120 s, no answer = refused by the computer. */
function askConfirm(current, req) {
  if (demoAutoApproves(current.agent)) {
    current.session?.confirm(req.confirm_id, true);
    toast(tr('confirm.autoApproved', {summary: req.summary || tr('confirm.someAction')}));
    return;
  }
  current.confirms.push(req);
  if (!current.confirming) nextConfirm(current);
}

async function nextConfirm(current) {
  const req = current.confirms.shift();
  current.confirming = req;
  if (!req || call !== current) {
    current.confirming = undefined;
    return;
  }
  navigator.vibrate?.(80);
  const timer = setTimeout(() => current.confirming === req && closeSheet(null), 120000);
  const result = await confirmSheet({title: tr('confirm.title'), body: req.summary || tr('confirm.body'),
    action: tr('confirm.approve'), cancel: tr('confirm.deny'), danger: true, dismissable: false,
    note: tr('confirm.note', {name: current.agent?.name ?? 'Agent'})});
  clearTimeout(timer);
  if (call === current && result !== null) {
    current.session?.confirm(req.confirm_id, result);
    toast(result ? tr('confirm.approved') : tr('confirm.denied'));
  }
  current.confirming = undefined;
  if (call === current) nextConfirm(current);
}

/**
 * The computer dropped: every task still running or waiting for a confirmation is closed as failed, and an open
 * confirmation sheet goes away. The gateway also sends task.update failed for them; applying either first is fine
 * (renderTask is idempotent), and a repeated agent.offline changes nothing.
 */
/**
 * The computer's connection dropped and the gateway waits for it (45 s): its tasks keep running and their cards stay.
 * Approvals it had asked were denied by the gateway, so an open confirmation sheet goes away. `false`: it is back.
 */
function agentReconnecting(current, waiting) {
  if (current.agentOffline || Boolean(current.agentReconnecting) === waiting) return;
  current.agentReconnecting = waiting;
  if (waiting) {
    current.confirms = [];
    if (current.confirming) closeSheet(null);
    toast(tr('agent.reconnecting', {name: current.agent?.name ?? 'Agent'}));
  } else {
    toast(tr('agent.reconnected', {name: current.agent?.name ?? 'Agent'}));
  }
  updatePill(current);
  if (waiting) addCaption('system', tr('agent.reconnectingNote')).el.classList.add('divider');
}

function agentOffline(current) {
  for (const [taskId, card] of current.tasks) {
    if (card.status === 'running' || card.status === 'needs_confirm')
      renderTask(current, {task_id: taskId, status: 'failed', detail: tr('task.connectionLost')});
  }
  current.confirms = [];
  if (current.confirming) closeSheet(null);
  if (current.agentOffline) return;
  current.agentOffline = true;
  current.agentReconnecting = false;
  addCaption('system', tr('agent.offlineNote')).el.classList.add('divider');
  toast(tr('agent.offlineToast'));
  updatePill(current);
}

// ---------------------------------------------------------------- tokens view

function wireLiveCaptions() {
  const box = $('liveCaptions');
  box.checked = liveCaptionsOn;
  box.addEventListener('change', () => {
    liveCaptionsOn = box.checked;
    pref.set(PREFS.liveCaptions, liveCaptionsOn ? '1' : '');
    toast(liveCaptionsOn ? tr('captions.on') : tr('captions.off'));
  });
}

function wireDetails() {
  const box = $('showDetails');
  box.checked = detailsOn;
  box.addEventListener('change', () => {
    detailsOn = box.checked;
    pref.set(PREFS.details, detailsOn ? '1' : '');
    $('statsLine').hidden = !detailsOn;
    if (detailsOn) $('netHint').hidden = true;
    toast(detailsOn ? tr('details.on') : tr('details.off'));
  });
}

function wireLabs() {
  const row = $('labsRow');
  const box = $('labsDelegation');
  row.hidden = !labsOn;
  box.checked = labsOn;
  let taps = 0;
  let tapTimer;
  $('tokensTitle').addEventListener('click', () => {
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => (taps = 0), 1500);
    if (++taps < 5 || !row.hidden) return;
    row.hidden = false;
    row.closest('details').open = true;
    toast(tr('labs.revealed'));
  });
  box.addEventListener('change', () => {
    labsOn = box.checked;
    pref.set(PREFS.labs, labsOn ? '1' : '');
    refreshAgents();
    refreshMemoryEntry();
    refreshVoiceprintEntry();
    toast(labsOn ? tr('labs.on') : tr('labs.off'));
  });
}


function wireTokens() {
  for (const tab of document.querySelectorAll('.settings-tabs [data-tab]')) {
    tab.addEventListener('click', () => selectSettingsTab(tab.dataset.tab));
    tab.addEventListener('keydown', event => {
      const step = {ArrowLeft: -1, ArrowRight: 1}[event.key];
      if (!step) return;
      event.preventDefault();
      const next = SETTINGS_TABS[(SETTINGS_TABS.indexOf(tab.dataset.tab) + step + SETTINGS_TABS.length) % SETTINGS_TABS.length];
      selectSettingsTab(next);
      document.querySelector(`.settings-tabs [data-tab="${next}"]`).focus();
    });
  }
  $('openAdmin').addEventListener('click', openAdmin);
  $('openMemory').addEventListener('click', openMemory);
  $('openMyCallsSettings').addEventListener('click', () => openMyCalls());
  $('myCallsBack').addEventListener('click', () => {
    if (myCallsView?.recordId) myCallsView.openList();
    else if (callsBack === 'tokens') openTokens('account');
    else goChat();
  });
  window.addEventListener('hashchange', openCallsFromAddress);
  $('memoryBack').addEventListener('click', () => openTokens('account'));
  $('adminBack').addEventListener('click', () => openTokens('account'));
  $('appTools').checked = appToolsOn;
  $('appTools').addEventListener('change', () => {
    appToolsOn = $('appTools').checked;
    pref.set(PREFS.appTools, appToolsOn ? '' : 'off');
    toast(appToolsOn ? tr('appTools.on') : tr('appTools.off'));
  });
  window.addEventListener('pagehide', () => adminView?.close());
  $('copyLogin').addEventListener('click', () => copy('/live login', tr('copy.command')));
  wireLabs();
  wireDetails();
  wireLiveCaptions();
  $('copyKey').addEventListener('click', () => copy($('newKeyText').textContent, tr('copy.key')));
  $('openKeys').addEventListener('click', openKeys);
  $('keysBack').addEventListener('click', () => openTokens('account'));
  $('keysRefresh').addEventListener('click', refreshKeys);
  $('skForm').addEventListener('submit', event => { event.preventDefault(); createKey(); });
  $('hideKey').addEventListener('click', hideKey);
  $('copyBase').addEventListener('click', () => copy($('modelBase').textContent, tr('copy.base')));
  $('copyEndpoint').addEventListener('click', () => copy($('modelEndpoint').textContent, tr('copy.endpoint')));
  window.addEventListener('pagehide', () => { keysEpoch++; hideKey(); });
  $('logout').addEventListener('click', async () => {
    const all = auth.mode === 'account';
    if (all && !(await confirmSheet({title: tr('logout.title'), body: tr('logout.body'),
      action: tr('logout.action'), danger: true}))) return;
    await auth.logout(all);
    authEpoch++;
    agentsEpoch++;
    agents = [];
    agentsAvailable = false;
    mode = 'qa';
    $('newKey').hidden = true;
    $('newKeyText').textContent = '';
    show('login');
    loginError('');
    toast(all ? tr('logout.doneAll') : tr('logout.doneKey'));
  });
  $('server').placeholder = defaultServerUrl(location);
  $('server').value = pref.get(PREFS.server);
  $('server').addEventListener('change', () => {
    const value = $('server').value.trim();
    pref.set(PREFS.server, value);
    if (value) toast(tr('server.saved'));
  });
  const promptLanguage = pref.get(PREFS.promptLanguage);
  $('promptLanguage').value = ['en', 'zh', 'server'].includes(promptLanguage) ? promptLanguage : '';
  $('promptLanguage').addEventListener('change', () => {
    pref.set(PREFS.promptLanguage, $('promptLanguage').value);
    renderStartSummary();
  });
  $('codecPref').value = pref.get(PREFS.codec) || 'auto';
  $('codecPref').addEventListener('change', () => pref.set(PREFS.codec, $('codecPref').value === 'auto' ? '' : $('codecPref').value));
}

const ICONS = {
  phone: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M11 18h2"/></svg>',
  laptop: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  key: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M16 7l3 3M14 9l2 2"/></svg>',
};

function deviceItem({icon, title, sub, onRevoke, confirm, action = tr('device.revoke'), done = tr('device.revoked')}) {
  const item = document.createElement('div');
  item.className = 'item';
  const ic = document.createElement('div');
  ic.className = 'item-icon';
  ic.innerHTML = ICONS[icon]; // static markup from ICONS only, never server data
  const text = document.createElement('div');
  text.className = 'item-text';
  const t = document.createElement('div');
  t.className = 'item-title';
  t.textContent = title;
  text.append(t);
  for (const line of [sub].flat()) { // one line per entry, so a long detail breaks where it reads well
    const s = document.createElement('div');
    s.className = 'item-sub';
    s.textContent = line;
    text.append(s);
  }
  item.append(ic, text);
  if (onRevoke) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pill-btn';
    button.textContent = action;
    button.addEventListener('click', async () => {
      if (confirm && !(await confirmSheet(confirm))) return;
      button.disabled = true;
      try {
        await onRevoke();
        item.remove();
        toast(done);
      } catch (error) {
        button.disabled = false;
        toast(error.message);
      }
    });
    item.append(button);
  }
  return item;
}

function daysLeft(expires) {
  const t = typeof expires === 'number' ? expires * (expires < 1e12 ? 1000 : 1) : Date.parse(expires ?? '');
  if (!Number.isFinite(t)) return '';
  const days = Math.ceil((t - Date.now()) / 86400000);
  return days > 0 ? tr('device.expiresIn', {days}) : tr('device.expiringSoon');
}

const CLIENT_NAMES = {web: tr('client.web'), app: 'App', pi: 'Pi'};

function isAdmin() {
  return auth.mode === 'account' && auth.user?.role === 'admin';
}

/**
 * A bottom sheet in place of window.confirm. Resolves true (action) / false (cancel); closeSheet(null) dismisses it
 * from code (a timeout, or the task it asked about changed).
 */
function confirmSheet({title, body, action = tr('sheet.ok'), cancel = tr('sheet.cancel'), danger = false, note = '', dismissable = true}) {
  closeSheet(null);
  sheetFocus = document.activeElement;
  const sheet = $('sheet');
  $('sheetTitle').textContent = title;
  $('sheetBody').textContent = body ?? '';
  $('sheetOk').textContent = action;
  $('sheetOk').dataset.danger = String(danger);
  $('sheetCancel').textContent = cancel;
  $('sheetNote').textContent = note;
  $('sheetNote').hidden = !note;
  sheet.hidden = false;
  $('sheetCancel').focus();
  return new Promise(resolve => {
    sheetResolve = resolve;
    $('sheetOk').onclick = () => closeSheet(true);
    $('sheetCancel').onclick = () => closeSheet(false);
    sheet.onclick = event => dismissable && event.target === sheet && closeSheet(false);
    document.onkeydown = event => {
      if (event.key === 'Escape' && dismissable) closeSheet(false);
      if (event.key === 'Tab') {
        event.preventDefault();
        (document.activeElement === $('sheetOk') ? $('sheetCancel') : $('sheetOk')).focus();
      }
    };
  });
}

function closeSheet(result) {
  const resolve = sheetResolve;
  if (!resolve) return;
  sheetResolve = undefined;
  $('sheet').hidden = true;
  $('sheetOk').onclick = $('sheetCancel').onclick = $('sheet').onclick = document.onkeydown = null;
  if (sheetFocus?.isConnected) sheetFocus.focus();
  sheetFocus = undefined;
  resolve(result);
}

function openAdmin() {
  if (!isAdmin()) return toast(tr('admin.required'));
  show('admin');
  adminView ??= new AdminView($('adminRoot'), auth, {toast, confirm: confirmSheet});
  adminView.open();
}

/** 我的记忆 is offered only when GET /auth/memories works for this credential (not on a legacy token). */
async function refreshMemoryEntry() {
  memoryView ??= new MemoryView($('memoryRoot'), auth, {toast, confirm: confirmSheet});
  const ok = await memoryView.available();
  $('openMemory').hidden = !ok || !labsOn;
  if (ok) $('memorySub').textContent = memoryView.memories.length ? tr('memory.count', {count: memoryView.memories.length}) : tr('memory.sub');
}

/** 声纹 (labs) sits top right of the start page when the gateway offers it; the choice is this device's. */
async function refreshVoiceprintEntry() {
  voiceprintView ??= new VoiceprintView($('voiceprintRoot'), auth, {toast, confirm: confirmSheet,
    selected: () => pref.get(PREFS.voiceprint) || '', select: id => pref.set(PREFS.voiceprint, id),
    changed: () => updateVoiceprintChip()});
  voiceprintsOn = labsOn && auth.signedIn && (await voiceprintView.available());
  updateVoiceprintChip();
}

function updateVoiceprintChip() {
  const name = voiceprintsOn ? voiceprintView.selectedName() : '';
  $('openVoiceprint').hidden = !voiceprintsOn;
  $('openVoiceprint').dataset.on = name ? 'true' : 'false';
  $('voiceprintLabel').textContent = name ? `${tr('voiceprint.label')} · ${name}` : tr('voiceprint.label');
  $('openVoiceprint').setAttribute('aria-label', name ? tr('voiceprint.ariaOn', {name}) : tr('voiceprint.ariaOff'));
}

/** The voiceprint this call asks for: only with labs on and the service there. */
function callVoiceprint() {
  const id = voiceprintsOn ? pref.get(PREFS.voiceprint) || '' : '';
  return id ? {id, name: voiceprintView.selectedName() || tr('voiceprint.label')} : undefined;
}

function openVoiceprint() {
  show('voiceprint');
  voiceprintView.open();
}

function openMemory() {
  show('memory');
  memoryView.open();
}

function updateCallsEntry() {
  $('openMyCallsSettings').hidden = !callsOffered;
}

/** The account gateway controls whether personal call records are available. */
async function refreshCallsEntry(epoch) {
  if (auth.mode !== 'account') return;
  try {
    const response = await auth.api('GET', `${CALLS_PATH}?limit=1`);
    if (epoch !== authEpoch || auth.mode !== 'account' || !Array.isArray(response?.items)) return;
  } catch {
    return;
  }
  callsOffered = true;
  updateCallsEntry();
  openCallsFromAddress();
}

function openCallsFromAddress() {
  if (view !== 'ready' && view !== 'calls') return;
  const record = callRoute(location.hash);
  if (record !== null) openMyCalls(record);
}

function openMyCalls(recordId) {
  if (!callsOffered || auth.mode !== 'account' || call) return;
  if (view !== 'calls') callsBack = view === 'tokens' ? 'tokens' : 'ready';
  show('calls');
  $('myCallsBack').focus({preventScroll: true});
  myCallsView ??= new MyCallsView($('myCallsRoot'), auth, id => {
    const hash = id ? `#/calls/${encodeURIComponent(id)}` : '#/calls';
    if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash);
  });
  if (recordId) myCallsView.openDetail(recordId);
  else myCallsView.openList();
}

/** Shown at the bottom of 访问凭证; keep in step with CACHE in sw.js. */
const WEB_VERSION = 'v55';

/** "网页 v18", plus the Android shell version from its User-Agent ("LiveCodeAndroid/1.0.3"). */
function versionText(ua = navigator.userAgent) {
  const app = /LiveCodeAndroid(?:\/([\d.]+))?/.exec(ua);
  const parts = [];
  if (app) parts.push(app[1] ? tr('version.android', {version: app[1]}) : tr('version.androidOld'));
  parts.push(tr('version.web', {version: WEB_VERSION}));
  return parts.join(' · ');
}

function selectSettingsTab(tab) {
  settingsTab = SETTINGS_TABS.includes(tab) ? tab : 'frontend';
  for (const button of document.querySelectorAll('.settings-tabs [data-tab]')) {
    const on = button.dataset.tab === settingsTab;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  $('setFrontend').hidden = settingsTab !== 'frontend';
  $('setBackend').hidden = settingsTab !== 'backend';
  $('setAccount').hidden = settingsTab !== 'account';
  if (settingsTab === 'backend') {
    renderAgentList();
    renderBackendSummary();
    if (!call && auth.signedIn && !agentsLoading) refreshAgents();
  }
  if (settingsTab === 'frontend') renderFrontendModels();
  if (controlOk && settingsTab !== 'account') controlView.open().then(renderBackendSummary);
}

/** 设置 › 语音前端: the model this page talks to, and the others the hosts can use (set up in 本机配置). */
function renderFrontendModels() {
  const models = [
    {id: 'amphionlive', name: 'AmphionLive-1', sub: tr('frontend.amphionlive'), badge: tr('frontend.default'), usable: true},
    {id: 'openai', name: 'OpenAI Realtime', sub: controlOk ? tr('frontend.hostsLocal') : tr('frontend.hostsOnly'), usable: false},
    {id: 'chatgpt', name: tr('frontend.chatgpt'), sub: controlOk ? tr('frontend.hostsLocal') : tr('frontend.hostsOnly'), usable: false},
  ];
  $('frontendModels').replaceChildren(...models.map(model => {
    const option = document.createElement('div');
    option.className = 'model-option';
    option.setAttribute('role', 'radio');
    option.setAttribute('aria-checked', String(model.usable));
    option.setAttribute('aria-disabled', String(!model.usable));
    const text = document.createElement('span');
    text.className = 'item-text';
    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = model.name;
    const sub = document.createElement('span');
    sub.className = 'item-sub';
    sub.textContent = model.sub;
    text.append(title, sub);
    option.append(text);
    if (model.badge) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.dataset.state = 'active';
      badge.textContent = model.badge;
      option.append(badge);
    }
    return option;
  }));
  $('frontendStatus').textContent = `${tr('frontend.server', {url: serverUrl()})} · ${$('statusText').textContent}`;
}

/** Install a backend: each coding agent LiveCode loads into, with its commands. */
function renderInstallGuides() {
  const guides = [
    {id: 'pi', name: 'Pi', remote: true, commands: ['pi install npm:@amphionteam/livecode-pi', '/live login', '/live remote on']},
    {id: 'dsh', name: 'DSH', remote: true, commands: ['/live remote on']},
    {id: 'claude', name: 'Claude Code', remote: false, commands: ['npm install -g @amphionteam/livecode-claude',
      'claude --plugin-dir "$(npm root -g)/@amphionteam/livecode-claude"', '/live']},
    {id: 'codex', name: 'Codex CLI', remote: false, commands: ['./scripts/install.sh', 'livecode-codex install']},
  ];
  $('installGuides').replaceChildren(...guides.map(guide => {
    const box = document.createElement('details');
    box.className = 'install-guide';
    const summary = document.createElement('summary');
    const name = document.createElement('span');
    name.className = 'item-title';
    name.textContent = guide.name;
    const tag = document.createElement('span');
    tag.className = 'badge';
    tag.dataset.state = guide.remote ? 'active' : '';
    tag.textContent = guide.remote ? tr('install.remote') : tr('install.terminal');
    summary.append(name, tag);
    const intro = document.createElement('p');
    intro.className = 'body-14';
    intro.textContent = tr(`install.${guide.id}`);
    box.append(summary, intro, ...guide.commands.map(command => {
      const row = document.createElement('div');
      row.className = 'codebox';
      const code = document.createElement('code');
      code.className = 'mono';
      code.textContent = command;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-btn';
      button.setAttribute('aria-label', tr('install.copy', {command}));
      button.append(icon('copy'));
      button.addEventListener('click', () => copy(command, tr('copy.command')));
      row.append(code, button);
      return row;
    }));
    return box;
  }));
}

async function openTokens(tab = settingsTab) {
  $('versionLine').textContent = versionText();
  show('tokens');
  selectSettingsTab(typeof tab === 'string' ? tab : settingsTab);
  $('openAdmin').hidden = !isAdmin();
  refreshMemoryEntry();
  if (auth.mode === 'account')
    auth.loadMe().then(() => ($('openAdmin').hidden = !isAdmin())).catch(() => undefined); // the role may have changed
  $('newKey').hidden = true;
  const list = $('devices');
  list.replaceChildren();
  $('logout').textContent = auth.mode === 'key' ? tr('logout.clearKey') : tr('logout.all');
  $('devicesNote').hidden = auth.mode !== 'account';
  if (auth.mode === 'key') {
    list.append(deviceItem({icon: 'key', title: tr('device.this'), sub: tr('device.thisKey')}));
    return;
  }
  list.append(deviceItem({icon: 'phone', title: tr('device.this'), sub: tr('device.thisSession')}));
  let devices;
  try {
    devices = await auth.devices();
  } catch (error) {
    list.append(deviceItem({icon: 'laptop', title: tr('device.others'), sub: error.message}));
    return;
  }
  // the gateway does not say which web login is this browser, so every login is listed and revocable
  for (const d of devices) {
    const pi = d.client === 'pi';
    list.append(deviceItem({
      icon: pi ? 'laptop' : 'phone',
      title: `${CLIENT_NAMES[d.client] ?? d.client ?? tr('device.generic')}${d.label && d.label !== d.client ? ` · ${d.label}` : ''}`,
      sub: daysLeft(d.expires) || tr('device.authorized'),
      onRevoke: () => auth.api('DELETE', `/auth/sessions/${encodeURIComponent(d.id)}`),
    }));
  }
}

function hideKey() {
  $('newKey').hidden = true;
  $('newKeyText').textContent = '';
}

function openKeys() {
  show('keys');
  hideKey();
  $('skForm').hidden = auth.mode !== 'account';
  $('keysAccount').textContent = auth.mode === 'account'
    ? tr('keys.account', {name: auth.displayName})
    : tr('keys.signInToManage');
  $('keyError').hidden = true;
  refreshKeys();
}

async function refreshKeys() {
  const epoch = ++keysEpoch;
  $('keysRefresh').disabled = true;
  $('modelInfo').hidden = true;
  $('modelError').hidden = true;
  await Promise.all([loadKeys(epoch), (async () => {
    try {
      const data = await auth.api('GET', '/v1/models');
      if (epoch !== keysEpoch || view !== 'keys') return;
      const model = data.data?.[0];
      if (!model?.endpoint || !data.base_url) throw new Error(tr('keys.modelIncomplete'));
      $('modelBase').textContent = data.base_url;
      $('modelId').textContent = model.id;
      $('modelEndpoint').textContent = model.endpoint;
      $('modelInfo').hidden = false;
    } catch (error) {
      if (epoch !== keysEpoch || view !== 'keys') return;
      $('modelError').textContent = tr('keys.modelFailed', {error: error.message});
      $('modelError').hidden = false;
    }
  })()]);
  if (epoch === keysEpoch) $('keysRefresh').disabled = false;
}

/** Personal keys, listed without plaintext and guarded against late account/view responses. */
async function loadKeys(epoch = keysEpoch) {
  const box = $('keyList');
  const note = text => box.replaceChildren(deviceItem({icon: 'key', title: tr('keys.personal'), sub: text}));
  if (auth.mode !== 'account') return note(tr('keys.keyMode'));
  let keys;
  note(tr('keys.loading'));
  try {
    keys = await auth.keys();
  } catch (error) {
    if (epoch !== keysEpoch || view !== 'keys') return;
    return note(error.status === 404 ? tr('keys.listUnavailable') : tr('keys.loadFailed', {error: error.message}));
  }
  if (epoch !== keysEpoch || view !== 'keys') return;
  keys = keys.filter(k => k.state !== 'revoked'); // revoked keys no longer work; the gateway keeps them for audit
  if (!keys.length) return box.replaceChildren(deviceItem({icon: 'key', title: tr('keys.none'), sub: tr('keys.noneSub')}));
  box.replaceChildren(...keys.map(k => {
    const name = k.name || tr('keys.personal');
    const expired = k.state === 'expired';
    return deviceItem({
      icon: 'key',
      title: expired ? tr('keys.expiredName', {name}) : name,
      sub: [`${tr('keys.created', {date: stamp(k.created)})} · ${expired ? tr('keys.expiredOn', {date: stamp(k.expires, false)})
        : tr('keys.expiresOn', {date: stamp(k.expires, false)})}`,
        tr('keys.lastUsed', {date: k.lastUsed ? stamp(k.lastUsed) : tr('keys.neverUsed')})],
      action: expired ? tr('keys.remove') : tr('device.revoke'),
      done: expired ? tr('keys.removed') : tr('keys.revokedDone'),
      confirm: expired
        ? {title: tr('keys.removeTitle'), body: tr('keys.removeBody', {name}), action: tr('keys.remove')}
        : {title: tr('keys.revokeTitle'), body: tr('keys.revokeBody', {name}),
          action: tr('device.revoke'), danger: true},
      onRevoke: async () => {
        await auth.revokeKey(k.id);
        setTimeout(loadKeys, 0); // re-read: the list (or its empty state) follows the gateway
      },
    });
  }));
}

/** 10-22 20:51 (or 2027-01-20 without the time); the year only when it is not this year. */
function stamp(seconds, withTime = true) {
  const t = Number(seconds) * (Number(seconds) < 1e12 ? 1000 : 1);
  if (!Number.isFinite(t) || !seconds) return '—';
  const d = new Date(t);
  const pad = n => String(n).padStart(2, '0');
  const date = `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}-`}${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

async function createKey() {
  if ($('createKey').disabled || !$('skForm').reportValidity()) return;
  const epoch = authEpoch;
  const pageEpoch = keysEpoch;
  $('createKey').disabled = true;
  $('keyError').hidden = true;
  hideKey();
  try {
    if (auth.mode !== 'account') throw Object.assign(new Error(tr('keys.needAccount')), {kind: 'auth'});
    const data = await auth.api('POST', '/auth/keys', {name: $('keyName').value.trim(),
      expires_days: Number($('keyDays').value)});
    if (epoch !== authEpoch || pageEpoch !== keysEpoch || view !== 'keys') return;
    const key = data.key ?? data.api_key ?? data.secret;
    if (!key) throw new Error(tr('keys.noKeyReturned'));
    $('newKeyText').textContent = key;
    $('newKey').hidden = false;
    $('keyName').value = '';
    toast(tr('keys.showOnce'), 5000);
    loadKeys();
  } catch (error) {
    if (epoch !== authEpoch || pageEpoch !== keysEpoch || view !== 'keys') return;
    $('keyError').textContent = error.status === 404 ? tr('keys.unavailable') : error.message;
    $('keyError').hidden = false;
  } finally {
    $('createKey').disabled = false;
  }
}

// ---------------------------------------------------------------- shell: sidebar, help

function wireNav() {
  for (const item of document.querySelectorAll('[data-nav]')) {
    item.addEventListener('click', () => {
      const target = item.dataset.nav;
      if (target === 'chat') goChat();
      else if (target === 'workspace') show('workspace');
      else if (target === 'settings') openTokens();
      else if (target === 'help') openHelp();
    });
  }
  $('brandHome').addEventListener('click', () => (auth.signedIn ? goChat() : undefined));
  $('accountChip').addEventListener('click', () => openTokens('account'));
}

/** Help: the topics the voice model's read_help also reads (locales/help.js), with an index beside them. */
function wireHelp() {
  const lang = language === 'zh-CN' ? 'zh' : 'en';
  $('helpIndex').replaceChildren(...HELP_TOPICS.map(topic => {
    const link = document.createElement('a');
    link.href = `#help-${topic}`;
    link.textContent = helpEntry(topic, lang).title;
    link.addEventListener('click', event => {
      event.preventDefault();
      openHelp(topic);
    });
    return link;
  }));
  $('helpTopics').replaceChildren(...HELP_TOPICS.map(topic => {
    const {title, text} = helpEntry(topic, lang);
    const section = document.createElement('section');
    section.className = 'help-topic';
    section.id = `help-${topic}`;
    section.tabIndex = -1;
    const heading = document.createElement('h2');
    heading.textContent = title;
    const body = document.createElement('p');
    body.textContent = text;
    section.append(heading, body);
    return section;
  }));
}

function openHelp(topic) {
  if (view !== 'help') show('help');
  if (!topic) return;
  const section = $(`help-${topic}`);
  for (const other of document.querySelectorAll('.help-topic[data-active]')) delete other.dataset.active;
  section.dataset.active = 'true';
  section.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  section.focus({preventScroll: true});
}

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast(tr('copy.failed'));
  }
}

boot();
