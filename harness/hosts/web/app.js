import {docsCaption, docsPanel, docsTool} from './help-docs.js';
import {voiceAuditions} from './voice-auditions.js';
import {DuplexSession, DEFAULT_VOICE, VOICES, defaultServerUrl, probeHealth, FAILURES, redact, offeredProtocols, networkUnstable,
  UNSTABLE_TEXT} from './client.js';
import {AudioIO, audioSupport} from './audio.js';
import {OpusDownlink, OpusUplink, opusSupported} from './opus.js';
import {Auth} from './auth.js';
import {ORB_LOOKS, Orb} from './orb.js';
import {APP_TOOL_NAMES, FOURHZ_SCENE_ALIASES, HELP_TOPICS, aboutLanguage, appSessionTools, gatewayAbout, guessScene, helpEntry, helpIndex, runAppTool, sceneName} from './app-tools.js';
import {AdminView} from './admin.js';
import {MemoryView} from './memory.js';
import {CALLS_PATH, callRoute, MyCallsView} from './my-calls.js';
import {ControlApi, ControlView, hostState, takeControlToken} from './control.js';
import {VoiceprintView} from './voiceprint.js';
import {attachActivity, finishLocalTask, hasSummary, renderActivity} from './task-card.js';
import {withUserTexts} from './paste-refs.js';
import {icon, mountIcons} from './ui-icons.js';
import {WorkspacePreview, answerFromSite, canAddWorkspaces, configureWorkspaces, demoAutoApproves, demoHasPageTools, demoIsGame, demoRank, demoReadOnly,
  demoSessionTools, voiceToolsForLanguage, demoVoiceInstructions, demoWorkspace, demoWorkspaces, isBrowsingTool, loadDemoWorkspaces, localWorkspaces, reloadDemoWorkspaces,
  resolveCallPreview, runDemoTool, siteAnswerAlreadySpoken, siteCaption, workspaceRunsTools, workspacesNeedAccount} from './workspace-preview.js';
import {MAX_SECONDS as CLONE_MAX_SECONDS, cloneWavUrl, forgetClone, loadClone, prepareSample, recordSample, saveClone}
  from './voice-clone.js';
import {KIND_TITLE, SERVICE_WITHOUT_TOOLS, ServiceBackend, loadServiceCalls, renderPromptView, renderStoreCard,
  renderStoreDetails, serviceStore, serviceStores} from './service-calls.js';
import {SERVING_NAME_RULE, SUBMITTED_TEXT_RULE, assemblePrompt, loadPromptTemplate, promptTemplate, usesTrainedSchema}
  from './prompt-template.js';
import {rememberMode, restoreMode} from './mode-prefs.js';
import {language, messages, mountLanguageMenu, translatePage} from './i18n.js';
import PAGE_TEXT from './locales/page.js';
import CONTROL_TEXT from './locales/control.js';
import APP_TEXT from './locales/app.js';
import {configurePublicDemo, publicDemo, recordPublicEvent, timedDemo} from './public-demo.js';
import {mountSceneMenu, mountSceneTips, sceneGuide} from './scene-picker.js';
import {loadGreetingAudio, sceneGreeting} from './scene-greetings.js';
import {loadReportSample, renderBenchmarks} from './info-report.js';
import {createTrialLimit, FAREWELL_TIMEOUT_MS, TRIAL_FAREWELL, TRIAL_MS} from './trial-limit.js';
import {DEFAULT_TONE_ID, TONE_MODES, typedReplyLanguage, buildDynamicOpener, buildPreviewOpening, openingMessage, storyGuidance, buildSceneDynamicOpener, timeOfDayLabel, resolveTonePrompt, toneById, toneDisplay} from './tone-modes.js';

const $ = id => document.getElementById(id);
const tr = messages(APP_TEXT);
const desktopText = messages(CONTROL_TEXT);
const VIEWS = ['login', 'ready', 'talking', 'busy', 'workspace', 'tokens', 'help', 'keys', 'admin', 'memory', 'voiceprint', 'calls'];
// The sidebar entry each view belongs to.
const NAV_OF = {ready: 'chat', talking: 'chat', busy: 'chat', workspace: 'workspace', tokens: 'settings', keys: 'settings',
  admin: 'settings', memory: 'settings', voiceprint: 'settings', calls: 'settings', help: 'help'};
const SETTINGS_TABS = ['frontend', 'backend', 'account'];
const PREFS = {promptLanguage: 'amphionlive.app.promptLanguage', voice: 'amphionlive.app.voice',
  server: 'amphionlive.app.server', codec: 'amphionlive.app.codec', mode: 'amphionlive.app.mode',
  agent: 'amphionlive.app.agent', labs: 'amphionlive.app.labs', details: 'amphionlive.app.details',
  voiceprint: 'amphionlive.app.voiceprint', execution: 'amphionlive.app.execution',
  serverAgent: 'amphionlive.app.serverAgent', demoDelegate: 'amphionlive.app.demoDelegate',
  liveCaptions: 'amphionlive.app.liveCaptions', host: 'amphionlive.app.backendHost',
  orbLook: 'amphionlive.app.orbLook', hideConnectionBadges: 'amphionlive.app.hideConnectionBadges',
  homeScenePicker: 'amphionlive.app.homeScenePicker', autoHideConversation: 'amphionlive.app.autoHideConversation',
  sceneTips: 'amphionlive.app.sceneTips', serviceTab: 'amphionlive.app.serviceTab',
  serviceLang: 'amphionlive.app.serviceLang', serviceStore: 'amphionlive.app.serviceStore',
  appTools: 'amphionlive.app.appTools', workspaceTab: 'amphionlive.app.workspaceTab',
  prompts: 'amphionlive.app.serverPrompts', scene: 'amphionlive.app.scene',
  toneMode: 'amphionlive.app.toneMode', toneCustom: 'amphionlive.app.toneCustom',
  recentOpeners: 'amphionlive.app.recentOpeners'};
const PUBLIC_PREFS = new Set([PREFS.scene, PREFS.serviceTab, PREFS.serviceStore, PREFS.serviceLang, PREFS.workspaceTab]);
// Local folder slugs cannot contain a colon.
const ABOUT_SCENE = 'scene:about';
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

const legacyPreference = key => key.replace(/^amphionlive\.app\./, 'livecode.app.');
const pref = {
  get(key) {
    if (publicDemo && !PUBLIC_PREFS.has(key)) return '';
    try {
      return localStorage.getItem(key) ?? localStorage.getItem(legacyPreference(key)) ?? '';
    } catch {
      return '';
    }
  },
  set(key, value) {
    if (publicDemo && !PUBLIC_PREFS.has(key)) return;
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      localStorage.removeItem(legacyPreference(key));
    } catch {
      // storage blocked: the setting lasts for this visit
    }
  },
};

const auth = new Auth();
// A deployment's own additions to every call (an online service's extra session.start fields and socket parameters):
// registered with onSessionStart by a module the deployment loads beside this one.
const sessionHooks = [];

/** hook(plan, call?) -> {extras?: {field: value}, query?: {param: value}, memories?: [text]}. memories join the plan
 * (sessionPlan, so the Configuration tab shows them), after the workspace's own; extras and query are read as each
 * call connects. Kept cheap and without side effects: plans are made for every render of the Configuration tab. */
export function onSessionStart(hook) {
  if (!publicDemo) sessionHooks.push(hook);
}

/** For a deployment's modules: the signed-in account this page uses. */
export {auth};
let view = 'login';
let call; // the conversation in progress, if any
let methods = {feishu: false, invite: true};
let voice = !publicDemo && pref.get(PREFS.voice) === 'clone' ? 'clone' : DEFAULT_VOICE;
let orb; // the crystal orb (orb.js): the chat page's start button and the call's one visual
let previewOn = false; // preview mode: the call's page fills the area beside the conversation
let previewFull = false; // and the conversation hidden: the page alone, with subtitles
const scenePickerDefault = document.documentElement.hasAttribute('data-home-scene-picker');
const hideConversationDefault = document.documentElement.hasAttribute('data-auto-hide-conversation');
const localPreview = () => methods.local && !publicDemo;
const homeScenePicker = () => localPreview() || scenePickerDefault || pref.get(PREFS.homeScenePicker) === '1';
const autoHideConversation = () => hideConversationDefault || pref.get(PREFS.autoHideConversation) === '1';
let sceneMenu;
let showTips;
let sceneTipsOn = pref.get(PREFS.sceneTips) !== 'off';
let settingsTab = 'frontend';
let controlOk = false;
let controlChecked = false; // the token from the Local setup link has been tried (setupControl)
let appToolsOn = pref.get(PREFS.appTools) !== 'off'; // the voice model's tools for this page (app-tools.js)
let adminView;
let memoryView;
let myCallsView;
let callsOffered = false;
let callsBack = 'ready';
let voiceprintView;
let controlView; // 本机配置: only with serve.mjs on this computer and its #control=<token> link
let controlApi; // its requests (control.js), also to the coding agents here that take delegated tasks (local-agents.mjs)
const controlFresh = /(?:^#|&)control=/.test(location.hash); // opened from the link serve.mjs printed
const desktopSettings = new URLSearchParams(location.hash.slice(1)).get('settings') === 'desktop';
const startWithDsh = !publicDemo && controlFresh && new URLSearchParams(location.hash.slice(1)).get('backend') === 'dsh';
const controlToken = publicDemo ? undefined : takeControlToken();
let preview; // the demo workspace view in a call (workspace-preview.js); shows nothing outside a demo server
let readyPreview; // the same on the start screen, for the workspace picked there
let bundledScene; // the selected starter scene, independent of remote-agent selection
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

function show(next, {announceAbout = true} = {}) {
  if (publicDemo && NAV_OF[next] === 'settings') return;
  if (next === 'workspace' && homeScenePicker() && !localPreview()) return goChat();
  if (next !== 'ready') sceneMenu?.close();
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
  if (view !== next && (view === 'help' || next === 'help') && call?.session?.readyInfo?.fourhz_about === 1) {
    // View state follows every transition. Only the first visit can request an introduction.
    const open = next === 'help';
    call.session.sendJson({type: 'about.view', open, announce: open && announceAbout && !call.aboutVisited});
    if (open) call.aboutVisited = true;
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
  if (next === 'workspace') renderWorkspacePage();
  requestAnimationFrame(() => updateOrb(true));
  renderSuggestions();
  if (next === 'ready') renderDelegationCard(); // the scene may have changed on another page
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

/** Where a call is in its life, for the orb: off, connecting, listening, hearing the user, speaking, muted. */
function callState(current = call) {
  if (!current) return 'idle';
  if (!current.readyAt) return 'connecting';
  if (current.audio.muted) return 'muted';
  if (current.botActive) return 'speaking';
  return current.hearing ? 'hearing' : 'listening';
}

let orbMode = '';

/**
 * The orb is one fixed element over the page: in the chat page's slot (big before a call, smaller in it), or in a
 * corner: the preview's in preview mode, the window's on every other page. It glides between places (moved: a new
 * page or layout); while it stays put it follows its slot without animating (scrolling, resizing). Its look follows
 * the call (callState): with none it is the crystal as it is on the start screen, and frosted glass in a corner or
 * whenever no call could start. In the window's corner a tap starts a call that stays on the page (settings can be
 * changed by voice while they are in sight) or goes back to the call going on.
 */
function updateOrb(moved = false) {
  const el = $('orb');
  if (!el || !orb) return;
  let place = 'hidden';
  let rect;
  if (view === 'ready') [place, rect] = ['stage', $('orbSlot').getBoundingClientRect()];
  else if (view === 'talking') [place, rect] = ['stage', $('orbStage').getBoundingClientRect()];
  else if (view !== 'login') {
    const phone = matchMedia('(max-width: 759px)').matches;
    const size = phone ? 72 : 96;
    rect = {left: innerWidth - size - (phone ? 16 : 28), top: innerHeight - size - (phone ? 84 : 28), width: size, height: size};
    place = 'dock';
  }
  if (rect && (rect.width < 8 || rect.height < 8)) place = 'hidden';
  if (el.dataset.place !== place || moved) {
    el.classList.add('orb-moving');
    clearTimeout(updateOrb.timer);
    updateOrb.timer = setTimeout(() => el.classList.remove('orb-moving'), 650);
  }
  el.dataset.place = place;
  if (rect && place !== 'hidden') {
    const size = Math.min(rect.width, rect.height);
    el.style.setProperty('--orb-x', `${Math.round(rect.left + (rect.width - size) / 2)}px`);
    el.style.setProperty('--orb-y', `${Math.round(rect.top + (rect.height - size) / 2)}px`);
    el.style.setProperty('--orb-size', `${Math.round(size)}px`);
  }
  const state = callState();
  el.dataset.state = state;
  const canStart = !$('start').disabled && !['unavailable', 'unknown'].includes(frontendHealth);
  const mode = place === 'hidden' ? 'off' : state === 'idle' ? (view === 'ready' && canStart ? 'ready' : 'idle')
    : state === 'muted' ? 'muted' : state === 'connecting' ? 'connecting' : 'live';
  if (mode !== orbMode) orb.state(orbMode = mode);
  const corner = place === 'dock' && view !== 'talking';
  const label = view === 'ready' ? tr('orb.start') : view === 'talking' || !corner ? ''
    : call ? tr('orb.backToCall') : view === 'workspace' ? tr('orb.start') : tr('orb.talkHere');
  const button = $('orbButton');
  button.hidden = !label;
  button.disabled = !call && $('start').disabled;
  if (label) button.setAttribute('aria-label', label);
  button.title = label;
  $('suggestions').classList.toggle('above-orb', corner);
}

/** How the orb looks (Settings › Audio front end › Orb): the breathing disc unless another was picked. */
function orbLook() {
  const stored = pref.get(PREFS.orbLook);
  return ORB_LOOKS.includes(stored) ? stored : 'disc';
}

function wireOrbLook() {
  const group = $('orbLook');
  const buttons = [...group.querySelectorAll('[data-look]')];
  const show = () => {
    for (const button of buttons) {
      const on = button.dataset.look === orbLook();
      button.setAttribute('aria-checked', String(on));
      button.tabIndex = on ? 0 : -1;
    }
  };
  const pick = button => {
    pref.set(PREFS.orbLook, button.dataset.look);
    orb.look(button.dataset.look);
    show();
  };
  group.addEventListener('click', event => {
    const button = event.target.closest('[data-look]');
    if (button) pick(button);
  });
  // A radio group: the arrow keys move the choice.
  group.addEventListener('keydown', event => {
    const step = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
    if (!step) return;
    event.preventDefault();
    const next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length];
    pick(next);
    next.focus();
  });
  show();
}

/**
 * Tapping the orb: go back to the call, or start one. On Help the call is about the app (a plain voice call that stays
 * on the page, with Help's digest and read_help: sessionPlan); everywhere else it is the call Chat would start, with
 * the scene picked and the Delegation switch as they are set.
 */
function orbClicked() {
  if (view === 'talking') return;
  if (call) return goChat();
  if (view === 'help') return startCall({stay: true, plain: true, help: true});
  startCall();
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

function applyLayoutPreferences() {
  const badgesHidden = publicDemo || pref.get(PREFS.hideConnectionBadges) === '1';
  const scenePicker = homeScenePicker();
  document.documentElement.toggleAttribute('data-hide-connection-badges', badgesHidden);
  document.documentElement.toggleAttribute('data-scene-picker-enabled', scenePicker);
  document.documentElement.toggleAttribute('data-scene-picker-only', scenePicker && !localPreview());
  $('hideConnectionBadges').checked = badgesHidden;
  $('homeScenePicker').checked = scenePicker;
  $('homeScenePicker').closest('label').hidden = localPreview();
  $('autoHideConversation').checked = autoHideConversation();
  $('startSummary').hidden = scenePicker;
  $('homeSceneMenu').hidden = !scenePicker;
  if (!scenePicker) sceneMenu?.close();
}

async function boot() {
  document.documentElement.lang = language;
  translatePage(messages(PAGE_TEXT));
  // Switching reloads the page, which would drop a call in progress.
  mountLanguageMenu($('languageButton'), $('languageList'), {beforeSwitch: () => {
    if (!call) return true;
    toast(messages(PAGE_TEXT)('language.endCallFirst'));
    return false;
  }, onSwitch: async next => {
    if (methods?.local && controlOk) {
      await controlApi.call('PUT', '/control/desktop-language', {language: next}).catch(() => {});
    }
  }});
  mountIcons();
  sceneMenu = mountSceneMenu($('homeSceneMenu'));
  showTips = mountSceneTips($('sceneTip'), promptLanguageChoice());
  applyLayoutPreferences();
  orb = new Orb($('orbCanvas'), orbLook());
  wireOrbLook();
  $('orbButton').addEventListener('click', orbClicked);
  // The orb follows its slot as the page scrolls or resizes.
  let placing = 0;
  const follow = () => {
    cancelAnimationFrame(placing);
    placing = requestAnimationFrame(() => updateOrb());
  };
  window.addEventListener('resize', follow);
  document.addEventListener('scroll', follow, {capture: true, passive: true});
  const placement = new ResizeObserver(follow);
  placement.observe(document.querySelector('.app-main'));
  placement.observe(document.querySelector('.chat-hero')); // custom persona field, including drag-resize
  wireNav();
  wireLogin();
  wireReady();
  wireTalking();
  if (!publicDemo) wireTokens();
  wireHelp();
  wireWorkspacePage();
  renderInstallGuides();
  if (publicDemo) {
    for (const el of document.querySelectorAll('[data-nav="settings"], #view-tokens, #delegationCard, #demoDelegateRow, #frontendChip, #backendChip'))
      el.inert = true;
    try {
      await configurePublicDemo();
    } catch (error) {
      loginError(error.message);
      return;
    }
  }
  // The page fills the call area in preview mode: bring it up when the coding agent shows a page.
  preview = new WorkspacePreview($('previewPane'), {sourcePane: $('callSources'), confirmReset: confirmWorkspaceReset, icon,
    onNavigate: () => setPreviewMode(true), onTools: pageToolsChanged});
  readyPreview = new WorkspacePreview($('readyPreview'), {sourcePane: $('wsSources'), confirmReset: confirmWorkspaceReset, icon});
  loadDemoWorkspaces().then(() => {
    // The workspace picked last time, if it is still there.
    const saved = pref.get(PREFS.scene);
    if (saved === ABOUT_SCENE || (saved && demoWorkspace({workspace: saved}))) bundledScene = {workspace: saved};
    else if (saved) pref.set(PREFS.scene, '');
    if (!call) setMode(mode);
    if (backendVisible()) renderAgentList();
  });
  loadServiceCalls().then(() => !call && renderWorkspacePage());
  loadPromptTemplate().then(() => view === 'workspace' && renderWorkspacePage());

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
    applyLayoutPreferences();
  });
  let restored = 'none';
  await methodsLoaded;
  if (publicDemo || methods.local) {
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
    if (restored === 'local' && !publicDemo) setupControl();
    if (invite) toast(tr('login.alreadySignedIn'), 5000);
  }

  const unsupported = audioSupport();
  if (unsupported) {
    readyNotice(unsupported, 'error');
    $('start').disabled = true;
    updateOrb();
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
    configureWorkspaces({reset: async () => {
      throw new Error(tr('ws.resetNeedsLink'));
    }});
    return;
  }
  // 本机配置 splits across the settings: the model servers under the front end (the hosts' voice model is the Model
  // card's), the host plugins, their language and their updates under the backend.
  controlApi = new ControlApi(controlToken);
  // The blank project's working copy here is reset through Local setup, like the other changes to this computer.
  configureWorkspaces({reset: name => controlApi.call('POST', `/control/workspaces/${encodeURIComponent(name)}/reset`, {})});
  controlView = new ControlView({alert: $('controlAlert'), hosts: $('controlHosts'), models: $('controlModels'), desktop: $('controlDesktop'),
    language: $('controlLanguage'), updates: $('controlUpdates')}, controlApi, {
    toast, icon, copy: text => copy(text, tr('copy.command')),
    confirm: ({title, body, action, note}) => confirmSheet({title, body, action, note}),
    chosenHost: () => chosenHost()?.id, chooseHost, installGuide,
    canApproveLogin: () => auth.mode === 'account', watchLogin,
    practice: () => {
      if (call) return toast(desktopText('desktop.practiceOff'));
      if (!demoWorkspace({workspace: 'fourhz'})) return toast(desktopText('desktop.noPractice'));
      pickScene('fourhz');
      show('workspace');
      renderWorkspacePage();
      selectPane($('wsDetail'), 'preview', readyPreview);
      $('wsDetailActions').scrollIntoView({block: 'nearest'});
    },
  });
  const ok = await controlView.available();
  controlOk = ok;
  controlChecked = true;
  // Only a verified Local setup tab may pick a backend. The unauthenticated shell can never start DSH.
  await refreshAgents();
  if (ok && !call) {
    const saved = restoreMode(pref, PREFS);
    if (startWithDsh) {
      const dsh = agents.find(a => a.kind === 'local' && a.host === 'dsh' && a.online);
      if (dsh) {
        agentId = dsh.agent_id;
        pref.set(PREFS.host, dsh.host);
        pref.set(PREFS.agent, agentId);
        pref.set(PREFS.serverAgent, 'off');
        setMode('delegation', 'computer', {remember: true});
      } else {
        setMode('qa');
        readyNotice(language === 'zh-CN' ? '本机 DSH 不可用' : 'Local DSH is unavailable', 'error');
      }
    } else if (saved.mode === 'delegation' && saved.execution === 'computer' && selectedAgent()?.online) {
      setMode('delegation', 'computer');
    }
  }
  $('controlFrontend').hidden = $('controlBackend').hidden = !ok;
  // With 本机配置 the guides live in its host list (each host's Set up); the card keeps only how to connect.
  $('hostSetupGuides').hidden = ok;
  $('controlHint').hidden = ok;
  if (!ok) $('controlHint').textContent = controlView.sessionError?.message ?? tr('control.unavailable');
  if (ok && desktopSettings && !call) {
    await openTokens('frontend');
    requestAnimationFrame(() => $('controlDesktop').scrollIntoView({block: 'center'}));
  } else if (ok && controlFresh && !startWithDsh && !call) openTokens('backend'); // opened from the startup link: straight to the plugins
  else if (ok) controlView.open().then(renderBackendSummary);
}

function applyMethods() {
  document.documentElement.classList.toggle('christmas-preview', methods.local && !publicDemo);
  $('serverAddressSetting').hidden = publicDemo || methods.local;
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
  if (!publicDemo && params.get('return') === 'device') {
    const code = params.get('code');
    location.replace(`device/${code ? `?code=${encodeURIComponent(code)}` : ''}`);
    return;
  }
  const name = auth.displayName || tr('user.signedIn');
  $('userName').textContent = name;
  $('avatar').textContent = [...name.replace(/\s+/g, '')][0] ?? tr('avatar.fallback');
  $('accountChip').hidden = !accountsHere();
  $('accountChip').title = name;
  show('ready');
  setMode(mode);
  // Workspaces that belong to the account (an online service) load once someone is signed in.
  if (workspacesNeedAccount()) loadDemoWorkspaces().then(() => !call && setMode(mode));
  refreshStatus();
  const epoch = authEpoch;
  refreshCallsEntry(epoch);
  refreshAgents().then(() => {
    if (!publicDemo && epoch === authEpoch && auth.signedIn && mode === 'delegation' && execution === 'server'
        && agentsAvailable && hosted.enabled && !selectedAgent()?.online)
      return hostedAction('POST', {automatic: true});
  });
  refreshVoiceprintEntry();
}

// ---------------------------------------------------------------- remote delegation: pick a computer

/** GET /auth/agents decides whether the mode exists at all: a gateway without it (404) hides the mode. */
async function refreshAgents({registrationOnly = false} = {}) {
  if (methods.local && !publicDemo) return refreshLocalAgents();
  if (!auth.signedIn) return;
  const epoch = ++agentsEpoch;
  agentsLoading = true;
  if (backendVisible()) renderAgentList();
  try {
    const data = await auth.api('GET', '/auth/agents');
    if (epoch !== agentsEpoch || !auth.signedIn) return;
    const listed = Array.isArray(data.agents) ? data.agents.filter(agent => !publicDemo || agent.kind === 'server') : [];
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

/**
 * serve.mjs on this computer: no account, so no computers of one. The backends are the coding agents installed here
 * (local-agents.mjs: Pi, Codex CLI), reached with the Local setup token; the host picked in Settings › Agent backend
 * goes first.
 */
async function refreshLocalAgents() {
  const epoch = ++agentsEpoch;
  const data = controlOk ? await controlApi.call('GET', '/control/agents').catch(error => ({error})) : {};
  if (epoch !== agentsEpoch) return;
  agents = (data.agents ?? []).filter(a => a.ready).map(a => ({agent_id: `local:${a.id}`, kind: 'local', host: a.id,
    name: tr('agent.local', {name: a.name}), online: true, busy: false, folder: data.folder, apps: a.apps === true}));
  hosted = {enabled: false, state: 'disabled'};
  agentsAvailable = agents.length > 0;
  agentsLoading = false;
  agentsError = data.error?.message ?? '';
  pickLocalAgent();
  $('modeBlock').hidden = !agentsAvailable;
  if (!agentsAvailable && mode === 'delegation') setMode('qa');
  else setMode(mode);
  if (backendVisible()) renderAgentList();
}

/** The agent here for the host picked in Settings › Agent backend; else the one already picked; else the first. */
function pickLocalAgent() {
  const chosen = agents.find(a => a.kind === 'local' && a.host === pref.get(PREFS.host));
  if (chosen) agentId = chosen.agent_id;
  else if (!agents.some(a => a.agent_id === agentId)) agentId = agents[0]?.agent_id ?? agentId;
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
  // The server agent only where the page offers it: restoreMode takes it as on by default (the hosted page's), which on
  // serve.mjs, with no server agent, left Delegation on with nobody to hand work to; there the agent here takes it.
  const server = execution === 'server' && hosted.enabled;
  const id = server ? hosted.agent_id : agentId;
  return agents.find(a => a.agent_id === id && (a.kind === 'server') === server);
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
  execution = publicDemo ? 'server' : target;
  mode = (publicDemo || next === 'delegation' && (agentsAvailable || agentsLoading)) ? 'delegation' : 'qa';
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
  renderWorkspacePage();
  renderDelegationCard();
  renderBackendSummary();
}

let toneMode = toneById(pref.get(PREFS.toneMode) || DEFAULT_TONE_ID).id;
let toneCustom = pref.get(PREFS.toneCustom) || '';

function loadOpenerHistory() {
  try {
    const parsed = JSON.parse(pref.get(PREFS.recentOpeners) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function nextDynamicOpener(plan, {switched = false, continuation} = {}) {
  if (localPreview()) {
    const scene = plan.service ? 'order' : plan.target.help ? 'about' : plan.target.workspace?.name;
    const {nextHistory, ...opening} = buildPreviewOpening(plan.tone?.id, {
      lang: plan.promptLanguage ?? serviceLanguage(), scene, history: loadOpenerHistory(), continuation,
    });
    pref.set(PREFS.recentOpeners, JSON.stringify(nextHistory));
    plan.greeting = false;
    return opening;
  }
  const isScene = plan?.target?.kind !== 'plain' || Boolean(plan?.target?.help);
  const hasTone = Boolean(plan?.tone && plan.tone.id !== 'default');
  // Default tone on any scene preserves the exact original scene greeting behavior (no dynamic override).
  if (isScene && !hasTone) return '';
  const id = plan.tone?.id ?? 'default';
  const lang = plan.promptLanguage || promptLanguageChoice();
  if (isScene && hasTone) {
    const sceneId = plan.target?.help
      ? 'about'
      : plan.target?.kind === 'service'
        ? 'order'
        : (plan.target?.workspace?.name || plan.agent?.workspace || '');
    const guide = sceneId ? sceneGuide(sceneId, lang) : undefined;
    const sceneName = plan.target?.help
      ? (guide?.title || 'About')
      : (plan.service?.name || plan.target?.workspace?.title || guide?.title || sceneId || '');
    const sceneDescription = plan.service?.description || plan.target?.workspace?.tagline || plan.target?.workspace?.what || guide?.description || '';
    const baseGreeting = sceneGreeting(sceneId, lang)?.text || '';
    const sceneKind = plan.target?.help ? 'help' : plan.target?.kind || '';
    const {cue, nextHistory} = buildSceneDynamicOpener(id, {
      sceneId,
      sceneName,
      sceneKind,
      sceneDescription,
      baseGreeting,
      lang,
      history: loadOpenerHistory(),
    });
    pref.set(PREFS.recentOpeners, JSON.stringify(nextHistory));
    return cue;
  }
  const {cue, nextHistory} = buildDynamicOpener(id, {lang, history: loadOpenerHistory(), switched});
  pref.set(PREFS.recentOpeners, JSON.stringify(nextHistory));
  return cue;
}

function wireToneModes() {
  const lang = promptLanguageChoice();
  const card = $('toneCard');
  const live = $('liveToneSelect');
  $('personaLabel').textContent = lang === 'zh' ? '人设' : 'Persona';
  live.setAttribute('aria-label', lang === 'zh' ? '切换语气' : 'Change tone');
  for (const tone of TONE_MODES) {
    const label = toneDisplay(tone, lang).label;
    const button = node('button', 'tone-pill');
    button.type = 'button';
    button.dataset.tone = tone.id;
    button.textContent = label;
    button.addEventListener('click', () => selectToneMode(tone.id));
    card.append(button);
    live.add(new Option(label, tone.id));
  }
  const input = $('toneCustomInput');
  input.setAttribute('aria-label', lang === 'zh' ? '自定义人设' : 'Custom persona');
  input.placeholder = lang === 'zh'
    ? '例如，你是深夜电台的主持人，声音温柔，偶尔开个冷玩笑。先听我说完，再接一句。'
    : 'For example, you host a late-night radio show. Listen closely, reply warmly and slip in the occasional dry joke.';
  input.value = toneCustom;
  input.addEventListener('input', () => {
    toneCustom = input.value;
    pref.set(PREFS.toneCustom, toneCustom);
    syncLiveToneSelect();
  });
  live.addEventListener('change', () => selectToneMode(live.value));
  renderToneCard();
}

function selectToneMode(id) {
  if (toneMode === id) return;
  toneMode = toneById(id).id;
  pref.set(PREFS.toneMode, toneMode);
  renderToneCard();
  showPersonaChange();
  if (call) swapScene(call, sessionPlan(call.plan.target), {toneChange: true});
  else if (toneMode === 'custom') $('toneCustomInput').focus();
}

function showPersonaChange() {
  const label = call ? $('liveToneWrap') : $('personaLabel').parentElement;
  const spark = node('span', 'persona-spark');
  spark.setAttribute('aria-hidden', 'true');
  label.append(spark);
  const motion = {
    open: ['translate(-5px, -5px) rotate(-18deg)', 'translate(4px, -17px) rotate(24deg)'],
    romantic: ['translate(-5px, -3px) scale(1.25)', 'translate(3px, -22px) scale(.85)'],
    custom: ['translate(-6px, -4px) rotate(-65deg)', 'translate(4px, -13px) rotate(-40deg)'],
    unhinged: ['translate(3px, -5px) scale(1.55) rotate(-22deg)', 'translate(-4px, -19px) rotate(16deg)'],
  }[toneMode];
  spark.animate([{opacity: 0, transform: 'scale(.25)'}, {opacity: 1, transform: motion[0], offset: .35},
    {opacity: 0, transform: motion[1]}], {duration: 640, easing: 'ease-out'}).finished.finally(() => spark.remove());
}

function renderToneCard() {
  document.documentElement.dataset.persona = toneMode;
  $('toneCustomInput').hidden = toneMode !== 'custom';
  for (const button of $('toneCard').querySelectorAll('[data-tone]')) {
    button.setAttribute('aria-pressed', String(button.dataset.tone === toneMode));
    button.disabled = Boolean(call);
  }
  syncLiveToneSelect();
}

function syncLiveToneSelect() {
  $('liveToneWrap').hidden = !call;
  const select = $('liveToneSelect');
  const custom = select.querySelector('[value="custom"]');
  if (custom) custom.disabled = !toneCustom.trim();
  select.value = call?.plan?.tone?.id ?? toneMode;
}

/** 对话 › 委派能力: on only with a backend to hand work to; the note says what it does. */
function renderDelegationCard() {
  renderToneCard();
  const on = mode === 'delegation';
  const ready = backendReady();
  const waiting = agentsLoading || hostedPending;
  $('delegationToggle').checked = on;
  $('delegationToggle').disabled = !!call || waiting || (!ready && !on);
  $('delegationNeedsBackend').hidden = ready || on || waiting;
  const agent = selectedAgent();
  // The switch is the user's: a scene picked only recommends a value (selectWorkspace). A store's call alone runs
  // without hand-offs whatever it says (the trained call format), and the card says so.
  const offHere = on && !call && selectedTarget().kind === 'service';
  $('delegationState').textContent = waiting ? tr('delegation.checking')
    : offHere ? tr('delegation.offInService')
    : on ? (execution === 'server' ? tr('delegation.onServer', {state: $('hostedStatus').textContent})
      : agent ? tr('delegation.onComputer', {name: agentTitle(agent), state: agentState(agent).text}) : tr('agent.pick'))
      : ready ? tr('delegation.off') : tr(!methods.local || agentsAvailable ? 'delegation.unavailable'
        // a tab still holding the link of an earlier launch (each launch has its own token)
        : controlToken && controlChecked && !controlOk ? 'delegation.staleLink' : 'delegation.localOnly');
  $('delegationCard').dataset.on = String(on && !offHere);
}

/**
 * The host on this computer that is the page's agent backend. Only one is active at a time: the one picked in
 * Settings › Agent backend (or launched last), else the first one set up.
 */
function chosenHost() {
  const ready = controlOk ? (controlView.hosts?.hosts ?? []).filter(host => hostState(host).state === 'active') : [];
  return ready.find(host => host.id === pref.get(PREFS.host)) ?? ready[0];
}

let loginWatch = 0;

/**
 * After Sign in & launch: follows Pi's sign-in through 本机配置 (GET /control/login) for up to ten minutes. A page
 * signed in to the account of that server approves the waiting code by itself; either way it says when this computer
 * is signed in.
 */
function watchLogin() {
  clearInterval(loginWatch);
  const started = Date.now();
  const sameServer = server => {
    try {
      return new URL(server).host === new URL(serverUrl()).host;
    } catch {
      return false;
    }
  };
  let approved = '';
  loginWatch = setInterval(async () => {
    if (Date.now() - started > 600_000) return clearInterval(loginWatch);
    const state = await controlView.api.call('GET', '/control/login').catch(() => undefined);
    const pending = state?.pending;
    if (pending && pending.user_code !== approved && auth.mode === 'account' && sameServer(pending.server)) {
      approved = pending.user_code;
      try {
        await auth.api('POST', '/auth/device/approve', {user_code: pending.user_code, approve: true});
        toast(tr('login.approved', {code: pending.user_code}));
      } catch (error) {
        toast(tr('login.approveFailed', {reason: error.message}), 6000);
      }
    }
    if (!pending && state?.account && state.account.saved >= started) {
      clearInterval(loginWatch);
      toast(tr('login.signedIn', {name: state.account.user?.display_name ?? state.account.user?.id ?? '—',
        server: state.account.server}), 6000);
    }
  }, 2000);
}

function chooseHost(id) {
  pref.set(PREFS.host, id);
  if (methods.local) {
    pickLocalAgent();
    setMode(mode);
  }
  renderBackendSummary();
}

/** 设置 › Agent 后端: one line on what is connected, and a dot on the tab when nothing is. */
function renderBackendSummary() {
  const computers = agents.filter(a => a.kind !== 'server');
  const online = computers.filter(a => a.online);
  const host = chosenHost();
  const parts = [];
  if (agentsLoading) parts.push(tr('backend.checking'));
  else if (agentsAvailable) {
    parts.push(online.length ? tr('backend.computersOnline', {count: online.length, names: online.map(a => a.name).join(tr('list.separator'))})
      : computers.length ? tr('backend.computersOffline', {count: computers.length}) : tr('backend.noComputers'));
    if (hosted.enabled) parts.push(selectedAgent()?.kind === 'server' && selectedAgent()?.online ? tr('backend.serverOn') : tr('backend.serverOffered'));
  }
  if (host) parts.push(tr('backend.activeHere', {name: host.name}));
  $('backendSummary').textContent = parts.join(' · ') || tr('backend.none');
  $('backendUnavailable').hidden = agentsAvailable || agentsLoading;
  $('backendBadge').hidden = backendReady() || agentsLoading;
  renderStatusChips();
}

function renderHostedConnection() {
  const server = mode === 'delegation' && execution === 'server';
  const waiting = server && (agentsLoading || hostedPending);
  const status = $('agentReadyStatus');
  status.textContent = waiting ? tr('hosted.connecting') : server ? hostedError : '';
  status.hidden = !status.textContent;
  status.className = waiting ? 'note' : 'error-text';
  $('start').disabled = !!audioSupport() || waiting;
  updateOrb();
}

function openAgents() {
  openTokens('backend');
}

/** "Computer · folder", or "Demo title · computer" for a demo workspace. */
/** A computer's name as the page shows it; the gateway names the server agent in Chinese, so it gets the page's own. */
function agentName(agent) {
  return agent?.kind === 'server' ? tr('backend.serverAgent') : agent?.name || agent?.agent_id;
}

function agentTitle(agent) {
  const demo = demoWorkspace(agent);
  // The bundled blank starter stands in for the temporary folder a delegated call builds in.
  const name = agentName(agent);
  if (demo?.name === 'blank' && demoReadOnly() && !demo.live) return `${name} · ${tr('demo.tempFolder')}`;
  if (demo) return `${demo.title} · ${name}`;
  return `${name}${agent.workspace ? ` · ${agent.workspace}` : ''}`;
}

function confirmWorkspaceReset(workspace) {
  // On this computer the copy as it was is kept (bundled-workspaces.mjs: ~/AmphionLive/.reset/).
  return confirmSheet({title: tr('reset.title', {name: workspace.title}), body: tr(methods.local ? 'reset.bodyLocal' : 'reset.body'),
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
  fourhz: {image: 'fourhz.png', kind: 'site'},
  'robot-yard': {image: 'robot-yard.png', kind: 'game'},
  // A picture with words in it has one per interface language.
  blank: {image: 'blank.png', imageZh: 'blank-zh.png', kind: 'build'},
};

function sceneImage(name) {
  const details = SCENE_DETAILS[name];
  return (language === 'zh-CN' && details?.imageZh) || details?.image;
}

/** An element with a class and text, the page's small building block. */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** A card on the Workspace page: art and a kind badge, the title, and what it is. */
function workspaceCard({id, title, subtitle, kind, image, art, selected, disabled = false, hint = '', onSelect}) {
  const button = node('button', 'scene-card');
  button.type = 'button';
  button.dataset.scene = id;
  button.tabIndex = selected ? 0 : -1;
  button.disabled = disabled;
  button.setAttribute('role', 'radio');
  button.setAttribute('aria-checked', String(selected));
  button.setAttribute('aria-label', title);
  if (hint) button.title = hint;
  const frame = node('span', 'scene-art');
  frame.setAttribute('aria-hidden', 'true');
  if (image) {
    const picture = node('img');
    picture.alt = '';
    picture.loading = 'lazy';
    picture.decoding = 'async';
    picture.src = `scenes/${image}`;
    picture.addEventListener('error', () => picture.remove(), {once: true});
    frame.append(picture);
  } else if (art) frame.append(art);
  frame.append(node('span', 'scene-badge', tr(`demo.kind.${kind}`)));
  const description = node('span', 'scene-subtitle', subtitle);
  button.setAttribute('aria-description', subtitle);
  button.append(frame, node('span', 'scene-title', title), description);
  button.addEventListener('click', onSelect);
  return button;
}

/** The big icon a card without a screenshot shows. */
function cardArt(name, extra = '') {
  const box = node('span', `scene-icon${extra ? ` ${extra}` : ''}`);
  box.append(icon(name));
  return box;
}

function voiceLabel(id = voice) {
  return (id === 'clone' ? tr('clone.chip') : VOICES.find(option => option.id === id)?.label ?? id).replace(/（.*）/, '');
}

/** What the next conversation opens with, as Workspace shows it. */
function sceneLabel() {
  const target = selectedTarget();
  if (target.kind === 'service') return target.store ? tr('ws.serviceNamed', {name: target.store.name}) : tr('ws.serviceTitle');
  if (target.help || target.workspace) return targetLabel(target);
  return mode === 'delegation' ? tr('demo.tempFolder') : tr('demo.plainCall');
}

/** The chat page's summary: what the next conversation uses, each a way to change it. */
function renderStartSummary() {
  renderToneCard();
  if (homeScenePicker()) return renderHomeSceneMenu();
  const chip = (label, value, onclick) => {
    const button = node('button', 'summary-chip');
    button.type = 'button';
    button.append(node('span', '', label), node('strong', '', value), icon('chevron-right'));
    button.addEventListener('click', onclick);
    return button;
  };
  // The voice is set in Settings, and the prompt follows the interface language: only the scene is picked here.
  $('startSummary').replaceChildren(chip(tr('summary.scene'), sceneLabel(), () => show('workspace')));
}

const FOURHZ_SCENE_ORDER = new Map(['normal', 'fourhz', 'order', 'blank', ABOUT_SCENE, 'robot-yard', 'voice-cloning']
  .map((id, index) => [id, index]));

/** Reuse the same selection callbacks as Scenes, including the default store and delegated workspace rules. */
function renderHomeSceneMenu() {
  const target = selectedTarget();
  const lang = promptLanguageChoice();
  const items = [{id: 'normal', ...sceneGuide('normal', lang), select: selectPlain}];
  const readOnly = demoReadOnly();
  for (const workspace of demoWorkspaces()) {
    const agent = readOnly ? undefined : agents.find(agent => agent.kind !== 'server' && agent.workspace === workspace.name && agent.online);
    const details = sceneGuide(workspace.name, lang) ?? {icon: 'monitor', title: workspace.title, description: workspace.tagline || workspace.what};
    items.push({id: workspace.name, ...details, disabled: !readOnly && (!agent || agent.busy),
      select: () => selectWorkspace(workspace, agent)});
  }
  for (const folder of localWorkspaces()) {
    items.push({id: folder.name, icon: 'folder', title: folder.title, description: folder.what || shortPath(folder.path),
      select: () => selectWorkspace(folder)});
  }
  if (serviceStores(serviceLanguage(), 'order').length)
    items.push({id: 'order', ...sceneGuide('order', lang), select: selectService});
  items.push({id: ABOUT_SCENE, ...sceneGuide('about', lang), select: selectAbout});
  if (publicDemo || localPreview()) {
    const rank = id => FOURHZ_SCENE_ORDER.get(id) ?? FOURHZ_SCENE_ORDER.size;
    items.sort((a, b) => rank(a.id) - rank(b.id));
  }
  const selected = target.help ? ABOUT_SCENE : target.kind === 'service' ? 'order' : target.workspace?.name ?? 'normal';
  sceneMenu?.render(items, selected);
}

// ---------------------------------------------------------------- workspace page

/** The service-call workspace is picked (the stores load from /demo/service-calls). */
function serviceSelected() {
  return pref.get(PREFS.serviceTab) === '1' && serviceStores('en').length + serviceStores('zh').length > 0;
}

/** Stores are drawn in the conversation's language: the prompt language, else the interface's. */
function serviceLanguage() {
  return promptLanguageChoice() ?? (language === 'zh-CN' ? 'zh' : 'en');
}

/** A random store of the conversation's language, other than `except`; it becomes the drawn one. */
function drawStore(except) {
  const pool = serviceStores(serviceLanguage());
  const others = pool.filter(store => store.id !== except);
  const store = (others.length ? others : pool)[Math.floor(Math.random() * (others.length || pool.length))];
  if (store) pref.set(PREFS.serviceStore, store.id);
  return store;
}

/** The drawn store, drawn again when there is none yet or the language changed. */
function drawnStore() {
  const store = serviceStore(pref.get(PREFS.serviceStore));
  return store?.lang === serviceLanguage() ? store : drawStore();
}

/** The store a service call would dial, when the service-call workspace is picked. */
function selectedService() {
  return serviceSelected() ? drawnStore() : undefined;
}

/**
 * What the next conversation opens with: {kind: 'plain' | 'demo' | 'local' | 'service', workspace?, agent?, store?}.
 * A demo deployment's workspaces are computers (each in its folder); everywhere else a scene is picked on its own.
 */
function selectedTarget() {
  if (serviceSelected()) return {kind: 'service', store: drawnStore()};
  if (bundledScene?.workspace === ABOUT_SCENE) return {kind: 'plain', voiceOnly: true, help: true};
  if (bundledScene) {
    const workspace = demoWorkspace(bundledScene);
    if (workspace) return {kind: workspace.source === 'local' ? 'local' : 'demo', workspace, agent: bundledScene};
  }
  const computer = !demoReadOnly() && mode === 'delegation' && execution === 'computer' ? selectedAgent() : undefined;
  const workspace = demoWorkspace(computer);
  return workspace ? {kind: 'demo', workspace, agent: computer} : {kind: 'plain'};
}

function pickScene(name) {
  bundledScene = name ? {workspace: name} : undefined;
  pref.set(PREFS.scene, name ?? '');
  if (publicDemo) recordPublicEvent('scene', {scene: name === ABOUT_SCENE ? 'about' : name || 'normal'});
  pref.set(PREFS.serviceTab, '');
}

function selectPlain() {
  if (!demoReadOnly() && selectedTarget().kind === 'demo') return selectQaMode();
  pickScene();
  renderWorkspacePage();
}

function selectAbout() {
  pickScene(ABOUT_SCENE);
  readyNotice('');
  renderWorkspacePage();
}

function selectWorkspace(workspace, agent) {
  if (workspace.source === 'local' || demoReadOnly()) {
    pickScene(workspace.name);
    readyNotice('');
    renderWorkspacePage();
    if (!homeScenePicker()) toast(tr('ws.picked', {name: workspace.title}));
    // A build scene (the blank project, the to-do list ...) is built by the backend: picking one turns delegation on,
    // where a backend is there to do it (never a detour to its settings) and can work in it (the account's own copy;
    // a starter as it ships, as on serve.mjs, is read-only).
    // On also when it is nominally on with no agent behind it (the server agent picked on a page that has none).
    if (workspace.kind === 'build' && workspace.live && (mode !== 'delegation' || !selectedAgent()?.online) && !call
      && backendReady()) setDelegation(true);
    // A game or a site plays on its own tools, so picking one recommends delegation off. Only a recommendation: the
    // switch stays the user's, and a call follows whatever it says (sessionPlan).
    else if (workspace.source !== 'local' && mode === 'delegation' && !call && selectedAgent()?.host !== 'dsh'
      && (demoIsGame({workspace: workspace.name}) || demoHasPageTools({workspace: workspace.name}))) setDelegation(false);
    return;
  }
  // A demo deployment: the workspace is its computer.
  agentId = agent.agent_id;
  pref.set(PREFS.agent, agentId);
  pref.set(PREFS.serverAgent, 'off');
  pref.set(PREFS.serviceTab, '');
  setMode('delegation', 'computer', {remember: true});
}

function selectService() {
  pickScene();
  // A store's call never hands off (its trained format), so picking one recommends delegation off, as for a game.
  if (!publicDemo && mode === 'delegation' && !call && selectedAgent()?.host !== 'dsh') setDelegation(false);
  pref.set(PREFS.serviceTab, '1');
  drawnStore();
  if (publicDemo) recordPublicEvent('scene', {scene: 'service'});
  renderWorkspacePage();
}

/** Whether a folder can be added from this page: the server keeps them, and (serve.mjs) the Local setup link opened it. */
function canAddFolder() {
  return canAddWorkspaces() && (!methods.local || Boolean(controlToken));
}

/** The Workspace page: demos, the service-call workspace, the person's folders, and the picked one's details. */
function renderWorkspacePage() {
  renderStartSummary();
  const target = selectedTarget();
  const readOnly = demoReadOnly();
  const computers = agents.filter(a => a.kind !== 'server');
  const grid = $('demoWorkspaces');
  const focused = document.activeElement?.closest?.('.scene-card')?.dataset.scene;
  const demos = [workspaceCard({id: 'normal', title: tr('demo.plainCall'), subtitle: tr('demo.tagline.normal'), kind: 'voice',
    image: 'normal.svg', selected: target.kind === 'plain' && !target.help, onSelect: selectPlain})];
  for (const workspace of demoWorkspaces()) {
    const agent = readOnly ? undefined : computers.find(a => a.workspace === workspace.name && a.online)
      ?? computers.find(a => a.workspace === workspace.name);
    demos.push(workspaceCard({id: workspace.name, title: workspace.title,
      subtitle: workspace.tagline || workspace.what || tr(`demo.description.${workspace.name}`), kind: SCENE_DETAILS[workspace.name]?.kind ?? workspace.kind,
      image: sceneImage(workspace.name), art: cardArt(workspace.game ? 'layout-grid' : 'monitor'),
      selected: target.workspace === workspace, disabled: !readOnly && (!agent?.online || agent.busy),
      hint: readOnly ? '' : agent ? agentState(agent).text : tr('demo.notConnected'), onSelect: () => selectWorkspace(workspace, agent)}));
  }
  const about = sceneGuide('about', promptLanguageChoice());
  const aboutCard = workspaceCard({id: ABOUT_SCENE, title: about.title, subtitle: about.description,
    kind: 'voice', art: cardArt(about.icon), selected: Boolean(target.help), onSelect: selectAbout});
  const robotYard = demos.findIndex(card => card.dataset.scene === 'robot-yard');
  demos.splice(robotYard < 0 ? demos.length : robotYard, 0, aboutCard);
  grid.replaceChildren(...demos);
  const stores = serviceStores('en').length + serviceStores('zh').length;
  $('serviceSection').hidden = !stores;
  if (stores) {
    $('serviceCards').replaceChildren(workspaceCard({id: 'service', title: tr('ws.serviceTitle'),
      subtitle: tr('ws.serviceTagline'),
      kind: 'service', image: 'service-call.svg', art: cardArt('phone', 'scene-icon-service'), selected: target.kind === 'service', onSelect: selectService}));
  }
  const addable = canAddFolder();
  const add = node('button', 'scene-card scene-add');
  add.type = 'button';
  add.dataset.scene = 'add';
  add.append(cardArt('plus'), node('span', 'scene-title', tr('ws.addFolder')), node('span', 'scene-subtitle', tr('ws.addFolderSub')));
  add.addEventListener('click', () => openWorkspaceForm());
  $('localWorkspaces').replaceChildren(...localWorkspaces().map(folder => workspaceCard({id: folder.name, title: folder.title,
    subtitle: folder.what || shortPath(folder.path), kind: 'local', art: cardArt('folder'), selected: target.workspace === folder,
    hint: folder.path, onSelect: () => selectWorkspace(folder)})), ...(addable ? [add] : []));
  $('localNote').hidden = addable;
  $('localNote').textContent = !canAddWorkspaces() ? tr('ws.cannotAdd') : tr('ws.needsLink');
  for (const box of [grid, $('serviceCards'), $('localWorkspaces')]) {
    if (!box.querySelector('[tabindex="0"]')) box.querySelector('.scene-card')?.setAttribute('tabindex', '0');
  }
  if (focused) document.querySelector(`.scene-card[data-scene="${CSS.escape(focused)}"]`)?.focus({preventScroll: true});
  const sites = target.kind === 'demo' && !readOnly && demoHasPageTools(target.agent) && !demoIsGame(target.agent);
  $('demoDelegateRow').hidden = !sites;
  $('demoDelegateNote').hidden = !sites;
  $('demoDelegate').checked = demoDelegating();
  $('demoDelegateNote').textContent = demoDelegating() ? tr('demo.delegateOn') : tr('demo.delegateOff');
  renderWorkspaceDetail(target);
}

/** "~/projects/site" for a folder under the home folder. */
function shortPath(path) {
  return String(path ?? '').replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

const PANES = {
  plain: ['config'],
  about: ['preview', 'config'],
  service: ['store', 'config'],
  workspace: ['preview', 'config', 'source'],
};

/** Shows one pane of a tabbed area (the picked workspace, or the call's page) and marks its tab. */
function selectPane(area, pane, workspacePreview, tabs = area) {
  area.dataset.tab = pane;
  for (const tab of tabs.querySelectorAll('[role="tab"][data-pane]')) {
    const on = tab.dataset.pane === pane;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  workspacePreview?.showSources(pane === 'source');
}

/** Texts read as one: a space between sentences, none after Chinese punctuation. */
function joinText(...parts) {
  return parts.filter(Boolean).reduce((text, part) => (text ? `${text}${/[。！？；：]$/.test(text) ? '' : ' '}${part}` : part), '');
}

/** The picked workspace beside the list: its description, and its page, configuration and files. */
function renderWorkspaceDetail(target = selectedTarget()) {
  const detail = $('wsDetail');
  const actions = [];
  const button = (label, name, onclick, className = 'pill-btn') => {
    const element = node('button', className);
    element.type = 'button';
    element.append(icon(name), document.createTextNode(label));
    element.addEventListener('click', onclick);
    actions.push(element);
  };
  let title;
  let badge;
  let description;
  let meta = '';
  let panes;
  if (target.help) {
    const about = sceneGuide('about', promptLanguageChoice());
    [title, badge, description, panes] = [about.title, tr('demo.kind.voice'), about.description, PANES.about];
  } else if (target.kind === 'plain') {
    [title, badge, description, panes] = [tr('demo.plainCall'), tr('demo.kind.voice'), joinText(tr('ws.plainWhat'), tr('ws.plainInteract')),
      PANES.plain];
  } else if (target.kind === 'service') {
    const store = target.store;
    title = store ? tr('ws.serviceNamed', {name: store.name}) : tr('ws.serviceTitle');
    badge = store ? KIND_TITLE[store.kind] : tr('demo.kind.service');
    // Who is who on this call: you are the store's customer, the assistant its staff (order) or service desk (returns).
    description = store ? tr(`ws.serviceAbout.${store.kind === 'returns' ? 'returns' : 'order'}`, {name: store.name})
      : joinText(tr('ws.serviceWhat', {count: serviceStores(serviceLanguage()).length}), tr('ws.serviceInteract'));
    meta = store ? (store.lang === 'zh' ? tr('service.langZh') : tr('service.langEn')) : '';
    button(tr('ws.drawAgain'), 'shuffle', () => {
      drawStore(store?.id);
      renderWorkspacePage();
    });
    panes = PANES.service;
    renderStoreDetails($('serviceDetails'), store, {prompt: false});
  } else {
    const workspace = target.workspace;
    title = workspace.title;
    badge = tr(`demo.kind.${workspace.source === 'local' ? 'local' : SCENE_DETAILS[workspace.name]?.kind ?? workspace.kind}`);
    description = joinText(workspace.what || tr(`demo.description.${workspace.name}`), workspace.interact);
    panes = PANES.workspace;
    // Rehearse against the same browsing preview that handles voice requests.
    // These buttons have no path to the Mac or the model.
    if (!call && methods.local && workspace.name === 'fourhz') {
      const practice = async (name, args) => {
        if (call || readyPreview.workspace?.name !== 'fourhz') return;
        selectPane(detail, 'preview', readyPreview);
        const result = await runDemoTool({workspace: 'fourhz'}, {name, arguments: args},
          language === 'zh-CN' ? '中文' : '', readyPreview.frame,
          page => { readyPreview.goTo(page); return true; }, direction => readyPreview.navigateHistory(direction));
        if (result?.error) {
          const message = {go_back: 'desktop.noBack', go_forward: 'desktop.noForward'}[name];
          toast(desktopText(message ?? 'desktop.noPractice'));
        }
      };
      button(desktopText('desktop.pricing'), 'globe', () => practice('show_page', {page: '/billing/'}));
      for (const direction of ['down', 'up'])
        button(desktopText('desktop.' + direction), 'arrow-' + direction, () => practice('scroll', {direction}));
      button(desktopText('desktop.back'), 'chevron-left', () => practice('go_back', {}));
      button(desktopText('desktop.forward'), 'chevron-right', () => practice('go_forward', {}));
    }
    if (workspace.source === 'local') {
      meta = shortPath(workspace.path);
      button(tr('ws.edit'), 'settings', () => openWorkspaceForm(workspace));
      if (controlOk && controlView.hosts?.hosts?.some(host => host.id === 'pi' && host.launchable))
        button(tr('ws.launchPi'), 'terminal', () => launchPi(workspace.path));
      button(tr('ws.remove'), 'x', () => removeWorkspace(workspace), 'pill-btn danger-text');
    }
  }
  $('wsDetailTitle').textContent = title;
  $('wsDetailBadge').textContent = badge;
  $('wsDetailMeta').textContent = meta;
  $('wsDetailMeta').hidden = !meta;
  $('wsDescription').textContent = description || '—';
  $('wsDetailActions').replaceChildren(...actions);
  for (const tab of detail.querySelectorAll('[role="tab"][data-pane]')) tab.hidden = !panes.includes(tab.dataset.pane);
  // The page of the picked workspace (none in a call: it is in the call's own preview).
  const shown = target.workspace && !call ? readyPreview.show(target.agent ?? {workspace: target.workspace.name}) : false;
  if (!shown) readyPreview.hide();
  $('wsAboutPreview').hidden = !target.help;
  const empty = target.workspace && (call ? tr('ws.inCall') : target.workspace.source === 'local' && !target.workspace.hasPage
    ? tr('ws.noPage') : '');
  $('wsNoPage').textContent = empty || '';
  $('wsNoPage').hidden = !empty;
  $('wsOpen').hidden = !shown;
  // Only a project that can be put back: the account's own copy on a hosted server, or the blank project's working copy
  // on this computer (serve.mjs); never a starter as it ships, or a folder of yours.
  $('wsReset').hidden = !shown || readyPreview.resetButton.hidden;
  if (shown) $('wsOpen').href = readyPreview.pageUrl(readyPreview.page ?? '');
  const remembered = pref.get(PREFS.workspaceTab);
  selectPane(detail, panes.includes(remembered) ? remembered : panes[0], shown ? readyPreview : undefined);
  renderConfiguration($('wsConfig'), target);
}

function wireWorkspacePage() {
  for (const tab of $('wsTabs').querySelectorAll('[role="tab"][data-pane]')) {
    tab.addEventListener('click', () => {
      pref.set(PREFS.workspaceTab, tab.dataset.pane);
      selectPane($('wsDetail'), tab.dataset.pane, readyPreview.active ? readyPreview : undefined);
    });
  }
  $('wsReset').addEventListener('click', () => readyPreview.reset());
  for (const tab of $('callTabs').querySelectorAll('[role="tab"][data-pane]'))
    tab.addEventListener('click', () => selectPane($('callPreview'), tab.dataset.pane, preview, $('callTabs')));
  for (const area of [$('wsTabs'), $('callTabs'), $('demoWorkspaces'), $('serviceCards'), $('localWorkspaces')]) {
    area.addEventListener('keydown', event => {
      const step = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1}[event.key];
      const items = [...area.querySelectorAll(':scope > [role="tab"]:not([hidden]), :scope > .scene-card:enabled')];
      const at = items.indexOf(document.activeElement);
      if (!step || at < 0) return;
      event.preventDefault();
      const next = items[(at + step + items.length) % items.length];
      next.focus();
      next.click();
    });
  }
  wireWorkspaceForm();
}

// ---------------------------------------------------------------- configuration

/** Where a tool in a prompt comes from, for its tag. */
function toolOrigin(name, plan) {
  if (['delegate', 'memory'].includes(name)) return tr('config.originContract');
  if (APP_TOOL_NAMES.has(name)) return tr('config.originApp');
  if (plan.service) return tr('config.originStore');
  if (PAGE_TOOL_NAMES.has(name) || isBrowsingTool(plan.target.agent, name)) return tr('config.originSite');
  return plan.target.kind === 'local' ? tr('config.originFolder') : tr('config.originGame');
}

/** A short hash of the parts of a plan that shape the prompt, to keep the server's copy per configuration. */
function planKey(plan) {
  const text = JSON.stringify([plan.target.kind, plan.target.workspace?.name ?? plan.target.store?.id ?? '', plan.sessionMode,
    plan.promptLanguage ?? '', plan.tools, plan.memories, plan.sceneInstructions, plan.instructions, plan.basePrompt,
    plan.withoutTools, promptTemplate()?.profile]);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

function savedPrompts() {
  try {
    return JSON.parse(pref.get(PREFS.prompts) || '{}');
  } catch {
    return {};
  }
}

/** The server's copy of a prompt, kept for the next time this configuration is looked at (the newest twelve). */
function keepServerPrompt(key, entry, memoryEnabled) {
  // A memory opt-in applies to that call. Its notes must not reappear in a default preview.
  if (usesTrainedSchema(promptTemplate()?.profile) && memoryEnabled !== false) return;
  const all = {...savedPrompts(), [key]: entry};
  const newest = Object.entries(all).sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 12);
  pref.set(PREFS.prompts, JSON.stringify(Object.fromEntries(newest)));
}

/** One tool as the system prompt gives it to the model, pretty-printed, with where it comes from. */
function toolCard(tool, origin) {
  const card = node('section', 'tool-def');
  const head = node('div', 'tool-def-head');
  head.append(node('code', 'tool-def-name', tool.name), node('span', 'tool-def-origin', origin));
  card.append(head, node('pre', 'prompt-code tool-def-json', JSON.stringify({type: 'function', function: tool}, null, 2)));
  return card;
}

/**
 * Configuration: the tools the model is given for `target`, each pretty-printed as the system prompt has it, then the
 * system prompt itself, verbatim with its tools message. `live` ({systemPrompt, tools, model}): the server's own copy,
 * in a call. Otherwise the server's last copy for the same configuration, else the copy this page assembles from the
 * serving files (prompt-template.js).
 */
function renderConfiguration(container, target, live) {
  const plan = sessionPlan(target);
  const kept = savedPrompts()[planKey(plan)];
  let prompt;
  let problem = '';
  if (live?.systemPrompt !== undefined) prompt = live;
  else if (kept) prompt = kept;
  else if (promptTemplate()) {
    try {
      prompt = assemblePrompt(promptTemplate(), {mode: plan.sessionMode, language: plan.promptLanguage ?? 'en',
        memories: plan.memories, sceneInstructions: plan.sceneInstructions, sessionTools: plan.tools,
        withoutTools: plan.withoutTools, instructions: plan.instructions,
        basePrompt: plan.basePrompt});
    } catch (error) {
      problem = tr('config.assembleFailed', {error: error.message});
    }
  } else {
    problem = tr('config.unknown');
  }
  const parts = [];
  if (problem) {
    const note = node('div', 'notice config-source');
    note.dataset.level = 'warn';
    note.textContent = problem;
    parts.push(note);
  }
  const tools = prompt?.tools ?? plan.tools;
  const list = node('section', 'config-tools');
  list.append(node('h3', '', tr('config.tools', {count: tools.length})));
  if (!prompt) list.append(node('p', 'note', tr('config.toolsOwn')));
  list.append(...tools.map(tool => toolCard(tool, toolOrigin(tool.name, plan))));
  if (!tools.length) list.append(node('p', 'note', tr('config.noTools')));
  parts.push(list);
  if (prompt) {
    const box = node('div');
    renderPromptView(box, {systemPrompt: prompt.systemPrompt, tools: prompt.tools ?? []});
    parts.push(box);
  }
  if (target.kind === 'local' && target.workspace.tools.length) {
    const how = node('section', 'config-howto');
    how.append(node('h3', '', tr('config.howTitle')), node('p', 'note', tr('config.howNote')),
      node('pre', 'prompt-code', [
        "window.addEventListener('message', event => {",
        "  const call = event.data;",
        "  if (call?.type !== 'amphion.tool') return;",
        `  // call.name: ${target.workspace.tools.map(tool => tool.name).join(' | ')}; call.arguments: its parameters`,
        "  const result = {ok: true};   // do the work, then say what happened",
        "  event.source.postMessage({type: 'amphion.tool.result', id: call.id, result}, event.origin);",
        '});'].join('\n')));
    parts.push(how);
  }
  container.replaceChildren(...parts);
}

// ---------------------------------------------------------------- adding a folder

let editing; // the folder the form edits, or undefined when it adds one

const PARAM_TYPES = [['string', 'wsForm.typeText'], ['number', 'wsForm.typeNumber'], ['integer', 'wsForm.typeInteger'],
  ['boolean', 'wsForm.typeBoolean'], ['enum', 'wsForm.typeEnum']];

function field(label, input, className = 'field') {
  const box = node('label', className);
  box.append(node('span', 'label', label), input);
  return box;
}

function textInput(value, placeholder, {className = 'input', maxLength} = {}) {
  const input = node('input', className);
  input.value = value ?? '';
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (maxLength) input.maxLength = maxLength;
  return input;
}

/** One parameter of a tool, as a row of fields: name, kind of value, the choices, required, what it means. */
function paramRow(name = '', spec = {type: 'string'}, required = false) {
  const row = node('div', 'param-row');
  const nameInput = textInput(name, tr('wsForm.paramPlaceholder'), {className: 'input mono', maxLength: 64});
  const type = node('select', 'input');
  for (const [value, key] of PARAM_TYPES) type.append(new Option(tr(key), value));
  type.value = spec.enum ? 'enum' : spec.type ?? 'string';
  const choices = textInput((spec.enum ?? []).join(', '), tr('wsForm.choicesPlaceholder'));
  const need = node('input');
  need.type = 'checkbox';
  need.checked = required;
  const needBox = node('label', 'check param-required');
  needBox.append(need, node('span', '', tr('wsForm.required')));
  const about = textInput(spec.description, tr('wsForm.paramAbout'), {maxLength: 300});
  const remove = node('button', 'icon-btn');
  remove.type = 'button';
  remove.setAttribute('aria-label', tr('wsForm.removeParam'));
  remove.append(icon('x'));
  remove.addEventListener('click', () => {
    row.remove();
    updateToolJson(row.closest('.tool-card') ?? undefined);
  });
  const choicesField = field(tr('wsForm.choices'), choices, 'field param-choices');
  const sync = () => {
    choicesField.hidden = type.value !== 'enum';
    updateToolJson(row.closest('.tool-card'));
  };
  type.addEventListener('change', sync);
  for (const input of [nameInput, choices, need, about]) input.addEventListener('input', () => updateToolJson(row.closest('.tool-card')));
  choicesField.hidden = type.value !== 'enum';
  row.append(field(tr('wsForm.param'), nameInput), field(tr('wsForm.type'), type), needBox, remove, choicesField,
    field(tr('wsForm.paramAboutLabel'), about, 'field param-about'));
  Object.assign(row, {nameInput, type, choices, need, about});
  return row;
}

/** A tool as a form: its name, what it does, its parameters; the JSON the model gets stays in sight below. */
function toolEditor(tool = {name: '', description: '', parameters: {type: 'object', properties: {}}}) {
  const card = node('div', 'tool-card');
  const name = textInput(tool.name, tr('wsForm.toolPlaceholder'), {className: 'input mono', maxLength: 64});
  const about = node('textarea', 'input textarea');
  about.rows = 2;
  about.maxLength = 1000;
  about.value = tool.description ?? '';
  about.placeholder = tr('wsForm.toolAboutPlaceholder');
  const remove = node('button', 'icon-btn');
  remove.type = 'button';
  remove.setAttribute('aria-label', tr('wsForm.removeTool'));
  remove.append(icon('x'));
  remove.addEventListener('click', () => card.remove());
  const head = node('div', 'tool-card-head');
  head.append(field(tr('wsForm.toolName'), name), remove);
  const params = node('div', 'param-list');
  const required = new Set(tool.parameters?.required ?? []);
  for (const [param, spec] of Object.entries(tool.parameters?.properties ?? {})) params.append(paramRow(param, spec, required.has(param)));
  const addParam = node('button', 'text-action');
  addParam.type = 'button';
  addParam.textContent = tr('wsForm.addParam');
  addParam.addEventListener('click', () => {
    const row = paramRow();
    params.append(row);
    row.nameInput.focus();
    updateToolJson(card);
  });
  const json = node('details', 'tool-json');
  json.append(node('summary', '', tr('wsForm.json')), node('pre', 'prompt-code'));
  card.append(head, field(tr('wsForm.toolAbout'), about), node('div', 'label', tr('wsForm.params')), params, addParam, json);
  Object.assign(card, {nameInput: name, aboutInput: about, params});
  for (const input of [name, about]) input.addEventListener('input', () => updateToolJson(card));
  updateToolJson(card);
  return card;
}

/** The tool a card describes, as the model gets it. */
function toolFrom(card) {
  const properties = {};
  const required = [];
  for (const row of card.params.querySelectorAll('.param-row')) {
    const name = row.nameInput.value.trim();
    if (!name) continue;
    const isEnum = row.type.value === 'enum';
    const choices = row.choices.value.split(/[,，、\n]/).map(value => value.trim()).filter(Boolean);
    const about = row.about.value.trim();
    properties[name] = {type: isEnum ? 'string' : row.type.value, ...(about ? {description: about} : {}),
      ...(isEnum && choices.length ? {enum: choices} : {})};
    if (row.need.checked) required.push(name);
  }
  return {name: card.nameInput.value.trim(), description: card.aboutInput.value.trim(),
    parameters: {type: 'object', properties, ...(required.length ? {required} : {})}};
}

function updateToolJson(card) {
  if (!card) return;
  card.querySelector('.tool-json pre').textContent = JSON.stringify(toolFrom(card), null, 2);
}

function openWorkspaceForm(folder) {
  if (!folder && !canAddFolder()) return toast(canAddWorkspaces() ? tr('ws.needsLink') : tr('ws.cannotAdd'));
  editing = folder;
  $('wsDialogTitle').textContent = folder ? tr('wsForm.editTitle') : tr('wsForm.addTitle');
  $('wsPath').value = folder?.path ?? '';
  $('wsTitle').value = folder?.title ?? '';
  // The page cannot learn a folder's path; 本机配置 opens the system's folder picker on this computer.
  $('wsPick').hidden = !controlOk;
  $('wsDescriptionInput').value = [folder?.what, folder?.interact].filter(Boolean).join('\n');
  $('wsTools').replaceChildren(...(folder?.tools ?? []).map(tool => toolEditor(tool)));
  $('wsFormError').hidden = true;
  $('wsSave').disabled = false;
  $('wsDialog').showModal();
  (folder ? $('wsTitle') : $('wsPath')).focus();
}

/** The control-token request this page makes for folders (the mock needs none). */
async function workspaceRequest(method, path, body) {
  const headers = {'content-type': 'application/json', 'x-amphionlive-language': language};
  if (controlToken) headers['x-amphionlive-control'] = controlToken;
  const response = await fetch(path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.message || tr('wsForm.failed', {status: response.status}));
  return data;
}

function wireWorkspaceForm() {
  $('wsPick').addEventListener('click', async () => {
    $('wsPick').disabled = true;
    try {
      // A POST to the control API must carry JSON (control.mjs gate): an empty body, or the pick fails with 415.
      const picked = await controlView.api.call('POST', '/control/pick-folder', {});
      if (picked?.path) $('wsPath').value = picked.path;
    } catch (error) {
      toast(error.message, 5000);
    } finally {
      $('wsPick').disabled = false;
    }
  });
  const dialog = $('wsDialog');
  for (const close of dialog.querySelectorAll('[data-close]')) close.addEventListener('click', () => dialog.close());
  $('wsAddTool').addEventListener('click', () => {
    const card = toolEditor();
    $('wsTools').append(card);
    card.nameInput.focus();
  });
  $('wsForm').addEventListener('submit', async event => {
    event.preventDefault();
    const error = message => {
      $('wsFormError').textContent = message;
      $('wsFormError').hidden = false;
    };
    const tools = [...$('wsTools').querySelectorAll('.tool-card')].map(toolFrom);
    const bad = tools.find(tool => !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(tool.name));
    if (!$('wsPath').value.trim()) return error(tr('wsForm.needPath'));
    if (bad) return error(tr('wsForm.badToolName', {name: bad.name || '?'}));
    if (tools.some(tool => !tool.description)) return error(tr('wsForm.needToolAbout'));
    $('wsSave').disabled = true;
    try {
      // The name and the description are optional: a folder without a name is Untitled.
      const body = {path: $('wsPath').value.trim(), title: $('wsTitle').value.trim() || tr('wsForm.untitled'), what: $('wsDescriptionInput').value.trim(),
        interact: '', tools};
      const {workspace} = editing
        ? await workspaceRequest('PUT', `/control/workspaces/${encodeURIComponent(editing.name)}`, body)
        : await workspaceRequest('POST', '/control/workspaces', body);
      dialog.close();
      await reloadDemoWorkspaces();
      pickScene(workspace.name);
      renderWorkspacePage();
      toast(editing ? tr('ws.saved', {name: workspace.title}) : tr('ws.added', {name: workspace.title}));
    } catch (failure) {
      error(failure.message);
    } finally {
      $('wsSave').disabled = false;
    }
  });
}

async function removeWorkspace(folder) {
  if (!(await confirmSheet({title: tr('ws.removeTitle', {name: folder.title}), body: tr('ws.removeBody', {path: folder.path}),
    action: tr('ws.remove'), danger: true}))) return;
  try {
    await workspaceRequest('DELETE', `/control/workspaces/${encodeURIComponent(folder.name)}`);
    await reloadDemoWorkspaces();
    pickScene();
    renderWorkspacePage();
    toast(tr('ws.removed', {name: folder.title}));
  } catch (error) {
    toast(error.message);
  }
}

/** Pi in a new terminal, in `folder`, talking from the start (本机配置: POST /control/hosts/pi/launch). */
async function launchPi(folder) {
  try {
    const result = await controlView.api.call('POST', '/control/hosts/pi/launch', {folder});
    toast(result.message, 6000);
  } catch (error) {
    if (!error.command) return toast(error.message);
    await confirmSheet({title: tr('launch.manualTitle'), body: `${error.message}\n\n${error.command}`, action: tr('launch.copy'),
      cancel: tr('sheet.cancel')}) && copy(error.command, tr('copy.command'));
  }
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
      toast(tr('agents.chosen', {name: agentName(a)}));
    });
    box.append(item);
  }
}

async function hostedAction(method, {automatic = false} = {}) {
  if (publicDemo && (method !== 'POST' || !automatic)) return;
  if (hostedPending || call && !(publicDemo && !publicNeedsAgent(call.plan.target))) return;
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
    link.download = 'AmphionLive-1.0-workspace.zip';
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

let frontendHealth = 'checking'; // ok | unavailable | unknown | checking

async function refreshStatus() {
  frontendHealth = 'checking';
  renderStatusChips();
  const bearer = await auth.bearer().catch(() => undefined);
  const health = await probeHealth(serverUrl(), bearer ?? '');
  // A server that answers at all is there: one asking for a key or full right now still counts as connected.
  frontendHealth = ['ok', 'auth', 'busy'].includes(health) ? 'ok' : health === 'unavailable' ? 'unavailable' : 'unknown';
  renderStatusChips();
  renderSuggestions();
  updateOrb();
}

/**
 * While the audio front end cannot be reached, one pill in the bottom-right corner says so. Tapping it checks again
 * and opens the model settings on the local page or the server address on a hosted page.
 */
function renderSuggestions() {
  const box = $('suggestions');
  const offline = ['unavailable', 'unknown'].includes(frontendHealth) && !call && view !== 'login';
  box.hidden = !offline;
  if (!offline) return box.replaceChildren();
  const pill = node('button', 'suggestion suggestion-status');
  pill.type = 'button';
  pill.title = tr('suggest.fix');
  pill.append(icon('x'), document.createTextNode(frontendHealth === 'unavailable' ? tr('suggest.down') : tr('suggest.unreachable')),
    icon('chevron-right'));
  pill.addEventListener('click', () => {
    openTokens('frontend');
    refreshStatus();
    if (methods.local) {
      $('frontendModels').querySelector('[data-card="amphionlive"] .model-pick')?.focus();
      return;
    }
    const advanced = $('server').closest('details');
    if (advanced) advanced.open = true;
    $('server').focus();
    $('server').scrollIntoView({block: 'center'});
  });
  box.replaceChildren(pill);
}

/**
 * The header: the audio front end this page talks to and whether it is up, and the one agent backend that does
 * delegated work and how it is. Each opens its part of Settings; a cross marks a part that is down (red) or not set
 * up (grey).
 */
function renderStatusChips() {
  const front = {ok: ['ok', tr('status.online')], unavailable: ['down', tr('status.maintenance')],
    checking: ['', tr('status.checking')], unknown: ['down', tr('status.unknown')]}[frontendHealth];
  $('statusDot').dataset.state = front[0];
  $('statusText').textContent = front[1];
  $('frontendName').textContent = 'AmphionLive-1.1';
  $('frontendChip').title = `${tr('status.frontend')}: AmphionLive-1.0 · ${front[1]}${call?.model ? ` · ${call.model}` : ''}\n${serverUrl()}`;
  const agent = selectedAgent();
  const host = chosenHost();
  let back;
  if (call && !call.computer) back = ['none', tr('status.notOnCall'), ''];
  else if (call?.computer) back = [call.agentOffline ? 'down' : 'ok', agentName(call.computer),
    call.agentOffline ? tr('agent.offline') : tr('status.connected')];
  else if (mode === 'delegation' && agentsAvailable) {
    const state = !agent ? ['none', tr('agent.none'), ''] : agent.online && !agent.busy ? ['ok', agentState(agent).text]
      : [agent.busy ? 'busy' : 'down', agentState(agent).text];
    back = [state[0], agent ? agentName(agent) : tr('agent.none'), state[1] ?? ''];
  } else if (agentsAvailable && backendReady()) back = ['idle', tr('status.delegationOff'), tr('delegation.off')];
  else if (host) back = ['idle', host.name, tr('status.activeHere')];
  else back = ['none', tr('status.noBackend'), tr('delegation.unavailable')];
  $('backendDot').dataset.state = back[0];
  $('backendName').textContent = back[1];
  $('backendChip').title = `${tr('status.backend')}: ${back[1]}${back[2] ? ` · ${back[2]}` : ''}`;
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
  if (!publicDemo) wireClone();
  selectVoice(voice);
  wireToneModes();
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
  $('wsToChat').addEventListener('click', () => {
    if (!call && selectedTarget().help) startCall();
    else goChat();
  });
  $('demoDelegate').addEventListener('change', event => {
    pref.set(PREFS.demoDelegate, event.target.checked ? '1' : '');
    renderWorkspacePage();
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

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !call) return;
    call.trialLimit?.check();
    call?.audio.resumeIfInterrupted();
    if (call?.readyAt) requestWakeLock(call);
  });
  // Some browsers require a user gesture to resume audio after a system interruption.
  document.addEventListener('click', () => call?.audio.resumeIfInterrupted(), {capture: true});
  window.addEventListener('pagehide', () => call && endCall(''));
}

/**
 * 对话 › 委派能力. On: the selected computer if it is online, else the first one online, else the server agent; the
 * choice is remembered like the settings' own. Off: plain calls (the scene stays as chosen).
 */
async function setDelegation(on) {
  if (publicDemo || call) return;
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
  if (publicDemo && id !== DEFAULT_VOICE) return;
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
  // The standalone host owns the model address and supplies its SK on the browser's behalf.
  if (publicDemo || methods.local) return defaultServerUrl(location);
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

/**
 * Starts a call to what Workspace has selected. `stay`: from the dock on another page, which stays in sight. `plain`:
 * a plain voice call instead, with no scene and no delegation (the orb on Settings, Help and the other pages).
 */
let preparingPublicAgent;
let publicStartPending = false;

function publicNeedsAgent(target) {
  return !target.help && target.kind !== 'service' && target.workspace?.name !== 'robot-yard';
}

function preparePublicAgent() {
  preparingPublicAgent ??= (async () => {
    await refreshAgents();
    if (!selectedAgent()?.online) await hostedAction('POST', {automatic: true});
    const agent = selectedAgent();
    if (agent?.busy) throw new Error(tr('start.targetBusy'));
    if (!agent?.online) throw new Error(tr('start.targetOffline'));
  })().finally(() => { preparingPublicAgent = undefined; });
  return preparingPublicAgent;
}

async function startPublicCall(target, stay) {
  if (publicStartPending) return;
  if (!publicNeedsAgent(target)) {
    if (target.kind !== 'service' || target.store) startCallWith(sessionPlan(target), {stay});
    return;
  }
  const audio = new AudioIO();
  try {
    audio.unlock();
  } catch {
    readyNotice(tr('start.audioFailed'), 'error');
    return;
  }
  publicStartPending = true;
  readyNotice(tr('start.checkingBackend'));
  try {
    await preparePublicAgent();
    const plan = sessionPlan(target);
    if (!plan.computer) throw new Error(tr('start.targetOffline'));
    startCallWith(plan, {stay, audio});
  } catch (error) {
    audio.stop();
    readyNotice(error.message, 'error');
    if (stay) toast(error.message);
  } finally {
    publicStartPending = false;
  }
}

function startCall({stay = false, plain = false, help = false, retried = false, rechecked = false} = {}) {
  if (call) return;
  if (voice === 'clone' && !clone) {
    renderClone(tr('clone.needSample'), 'error');
    if (stay) toast(tr('clone.needSampleNotice'));
    return readyNotice(tr('clone.needSampleNotice'), 'error');
  }
  const target = plain ? {kind: 'plain', voiceOnly: true, help} : selectedTarget();
  if (target.help) {
    openHelp();
    stay = true;
  }
  if (publicDemo) return startPublicCall(target, stay);
  const sceneAgent = target.kind === 'demo' && demoReadOnly() && mode === 'delegation' ? selectedAgent() : null;
  if (sceneAgent !== null && (!sceneAgent || !sceneAgent.online && !sceneAgent.busy) && !rechecked) {
    // The switch says delegate but the page last heard the backend as missing or offline: ask again (and reconnect a
    // stopped workspace) before a call that would run without it.
    readyNotice(tr('start.checkingBackend'));
    refreshAgents().then(async () => {
      if (call) return;
      if (execution === 'server' && hosted.enabled && !selectedAgent()?.online && !selectedAgent()?.busy)
        await hostedAction('POST', {automatic: true});
      if (!call) startCall({stay, plain, help, retried, rechecked: true});
    });
    return;
  }
  const planned = sessionPlan(target);
  // Still none: the scene's call goes ahead on its own tools, and says it runs without hand-offs this time.
  if (sceneAgent !== null && !planned.computer && planned.pageToolsOnly) toast(tr('start.noBackendThisCall'));
  if (target.kind === 'demo' && !planned.computer && !planned.pageToolsOnly && demoReadOnly() && mode === 'delegation') {
    // Delegation is on with the server agent, but its workspace has stopped (it does when idle): start it, then the
    // call. Saying "turn on Delegation ability" here would ask for what is already on.
    if (target.workspace.live && mode === 'delegation' && execution === 'server' && hosted.enabled) {
      readyNotice(tr('hosted.startingForCall'));
      if (!hostedPending) {
        hostedAction('POST').then(() => {
          if (call) return;
          if (selectedAgent()?.online && !selectedAgent().busy) return startCall({stay});
          readyNotice(hostedError || tr('hosted.connectFailed'), 'error');
        });
      }
      return;
    }
    // A build project (the blank project) is built by the backend: with one there, delegation comes on for it, as
    // picking it does, and the call starts. Once: a backend that still cannot work there leaves the notice below.
    if (target.workspace.live && target.workspace.kind === 'build' && backendReady() && !retried) {
      setDelegation(true).then(() => !call && startCall({stay, retried: true}));
      return;
    }
    const notice = tr(target.workspace.live ? methods.local ? 'demo.buildNeedsLocal' : 'demo.buildNeedsServer'
      : methods.local ? 'demo.starterLocal' : 'demo.starterOnly');
    if (stay) toast(notice);
    return readyNotice(notice, 'info');
  }
  if (target.kind === 'plain' && planned.callMode === 'delegation') {
    if (agentsLoading || agentsError) {
      refreshAgents();
      return readyNotice(tr('start.refreshing'));
    }
    const agent = selectedAgent();
    if ((!agent || !agent.online && !agent.busy) && !rechecked) {
      // What the page last heard can be stale (an agent that came back, a workspace stopped while idle, a status
      // missed while another page was open): ask again, reconnect a stopped workspace as loading the page does, and
      // only then send the user to Settings.
      readyNotice(tr('start.checkingBackend'));
      refreshAgents().then(async () => {
        if (call) return;
        if (execution === 'server' && hosted.enabled && !selectedAgent()?.online && !selectedAgent()?.busy)
          await hostedAction('POST', {automatic: true});
        if (!call) startCall({stay, plain, help, retried, rechecked: true});
      });
      return;
    }
    if (!selectedAgent()) {
      if (execution === 'server') {
        hostedError = tr('hosted.notYetConnected');
        setMode(mode);
        openTokens('backend');
        return;
      }
      openAgents();
      return toast(tr('start.pickComputer'));
    }
    if (execution === 'server' && !selectedAgent().online && !selectedAgent().busy) {
      hostedError = tr('hosted.offline');
      setMode(mode);
      openTokens('backend');
      return;
    }
    if (!selectedAgent().online || selectedAgent().busy)
      return readyNotice(selectedAgent().busy ? tr('start.targetBusy') : tr('start.targetOffline'), 'error');
  }
  startCallWith(planned, {stay});
}

/**
 * What a call to `target` sends and runs, the one place the call itself and the Configuration tab both read:
 *   callMode / sessionMode   the mode chosen, and the one session.start carries (tools need the delegation contract)
 *   agent / computer         the workspace the preview shows ({workspace}), and the computer attached, if any
 *   pageToolsOnly            no computer: tools answered by this page or the workspace's own page
 *   tools, memories          session_tools and the legacy list of notes
 *   sceneInstructions        built-in guidance for servers that ignore saved memories
 *   instructions, basePrompt, withoutTools, greeting   a store's call, as its training wrote it
 */
function toneCarryInstruction(tonePrompt, lang) {
  if (!tonePrompt) return '';
  return lang === 'zh' ? `说话风格：${tonePrompt}` : `Voice style: ${tonePrompt}`;
}

// The local preview already sends named tool schemas. Give each built-in scene one job in
// the caller's language. External workspaces keep their own instructions.
function previewContext(plan, tone, lang) {
  const zh = lang === 'zh';
  const scene = plan.target.help ? 'about' : plan.target.workspace?.name;
  const guidance = {
    'voice-cloning': zh
      ? '说别换、问名字或只是提到声音，直接回答。让我换声或试听，先调 use_voice。听一个只填 voice，听两个把第二个写进 next_voice。每次换声成功就念当前那句，别再切一次。恢复原声用 change_setting，voice 选 default。'
      : 'Answer without switching if I name a voice in passing, ask about one, or say to stay put. To play a voice call use_voice first. Fill voice only, unless I request two in order. Then include next_voice. After each switch speak just that line. The player handles the sequence. To restore your own voice use change_setting, voice default.',
    'robot-yard': zh
      ? '问局面或建议只用 look。只有我下令才用 move_robot 或 go_to 移动。报完结果等我。'
      : 'Use look alone for questions about the board. Only move on my command with move_robot or go_to. Report the result and wait.',
    fourhz: zh
      ? '开网页用 show_page，问内容用 read_page，翻屏用 scroll 和 count。只做我点名的操作，做完等我。'
      : 'Use show_page to open, read_page for questions and scroll with count for screens. Do only the steps I ask for, then wait.',
    about: zh
      ? '你是 AmphionLive 讲解员。查硬件、内存、命令或配置细节先用 grep_docs，介绍项目主题先用 read_help。按问题语言、根据结果回答一次。'
      : 'Guide me through AmphionLive. Search grep_docs for requirements, RAM, commands and configuration. Use read_help for topic overviews. Answer once from the result in my language.',
  };
  if (scene === 'voice-cloning') plan.tools = voiceToolsForLanguage(plan.tools, lang, true);
  const lines = [tone];
  if (guidance[scene]) lines.push(guidance[scene]);
  else {
    if (scene) lines.push(...plan.memories);
    if (plan.tools.some(t => t.name === 'read_help'))
      lines.push(zh ? '仅查 AmphionLive 文档时用 read_help。' : 'Use read_help first for AmphionLive questions.');
  }
  if (plan.computer) lines.push(zh
    ? '用户让你委派、查实时信息或操作电脑时，先调 delegate，等结果再答。普通聊天直接答一次。'
    : 'For explicit handoffs, live lookups or computer tasks, call delegate first and answer from the result. Reply directly to ordinary chat.');
  // Supply a single short system prompt; the default delegation template includes standing
  // paste instructions. Explicit session tools and backend selection remain independent.
  const extra = sessionHooks.flatMap(hook => hook(plan)?.memories ?? []);
  if (!scene) lines.push(storyGuidance(plan.tone?.id, lang));
  plan.instructions = [...lines, ...extra].filter(Boolean).join('\n');
  plan.memories = [];
  plan.basePrompt = false;
  return plan;
}

function sessionPlan(target = selectedTarget()) {
  const activeTone = toneMode === 'default' ? {id: 'default'}
    : toneById(toneMode === 'custom' && !toneCustom.trim() ? DEFAULT_TONE_ID : toneMode);
  const lang = promptLanguageChoice();
  const style = activeTone.id !== 'default' ? resolveTonePrompt(activeTone.id, toneCustom, lang) : '';
  const zh = lang === 'zh';
  const identity = zh ? '你叫 AmphionLive。被问到名字或身份，先说“我叫 AmphionLive”。' : 'Your name is AmphionLive. If asked who you are, start with “I’m AmphionLive.”';
  const tonePrompt = style && activeTone.id !== 'custom' && target.kind !== 'service' && localPreview()
    ? identity + '\n' + style : style;
  const hasTone = Boolean(tonePrompt);
  // The standard voice uses the server prompt but remains selectable in a call.
  const standard = activeTone.id === 'open';
  const promptLanguage = lang;
  if (target.kind === 'service') {
    const store = target.store;
    // The store's tools as in training, and change_setting, so the caller can move the call on to another scene.
    const own = appToolsOn ? appSessionTools(appToolChoices()).filter(tool => tool.name === 'change_setting') : [];
    const baseInstr = store?.instructions ?? '';
    const instructions = hasTone
      ? [baseInstr, toneCarryInstruction(tonePrompt, lang)].filter(Boolean).join('\n\n')
      : baseInstr;
    return {target, callMode: 'delegation', sessionMode: 'delegation', service: store, agent: undefined, computer: undefined,
      pageToolsOnly: false, appTools: own.length > 0, tools: [...(store?.tools ?? []), ...own], memories: [],
      instructions, basePrompt: false, withoutTools: SERVICE_WITHOUT_TOOLS, promptLanguage: hasTone ? lang : undefined,
      greeting: false, tone: hasTone ? activeTone : undefined};
  }
  // A plain call delegates when the switch in Chat says so; one from the orb on another page (voiceOnly) never does.
  const usePublicAgent = publicDemo && publicNeedsAgent(target);
  const callMode = publicDemo ? (usePublicAgent ? 'delegation' : 'qa') : target.kind === 'plain' ? target.voiceOnly ? 'qa' : mode
    : target.kind === 'demo' && demoReadOnly() ? mode : 'delegation';
  let agent;
  let computer;
  let pageToolsOnly = false;
  let own = [];
  if (target.kind === 'plain') {
    // Pure plain QA call (not About/help!) with an active tone: use raw base_prompt=false override for maximum persona contrast.
    // About/help, scenes, and plain Delegation calls keep their scene/tools intact and carry the tone into sceneInstructions/memories!
    if (hasTone && !target.help && callMode !== 'delegation') {
      return {target: {kind: 'plain'}, callMode: 'qa', sessionMode: 'qa', service: undefined, agent: undefined, computer: undefined,
        pageToolsOnly: false, appTools: false, tools: [], memories: [],
        instructions: tonePrompt, basePrompt: false, withoutTools: [], promptLanguage: lang, greeting: false, tone: activeTone};
    }
    computer = callMode === 'delegation' ? selectedAgent() : undefined;
    agent = computer;
  } else if (target.kind === 'local') {
    // A folder on this computer: its page answers its tools, and with delegation on, the agent here works in it
    // (local-agents.mjs). Without one, Launch starts Pi in it instead, talking from a terminal while this page previews.
    const here = methods.local && mode === 'delegation' && selectedAgent()?.kind === 'local' ? selectedAgent() : undefined;
    computer = here && {...here, workspace: target.workspace.name};
    agent = computer ?? {workspace: target.workspace.name};
    pageToolsOnly = !computer;
    own = target.workspace.tools;
  } else {
    // The page owns its scene tools. The selected computer independently handles hand-offs.
    agent = target.agent;
    // On the starters (demoReadOnly) the Delegation switch decides; picking a scene only recommends a value. On, the
    // backend takes hand-offs in the scene's working copy where there is one (live), else in its own temporary folder
    // as on a plain call, while the page keeps its tools. A demo deployment keeps its own site switch.
    const chosen = demoReadOnly() && callMode === 'delegation' ? selectedAgent() : undefined;
    const server = ['server', 'local'].includes(chosen?.kind) && chosen.online && !chosen.busy ? chosen : undefined;
    const delegateTo = publicDemo && !usePublicAgent ? undefined
      : demoReadOnly() ? server : agent?.agent_id ? agent : undefined;
    const handOff = demoReadOnly() ? Boolean(server) : !demoIsGame(agent) && demoDelegating();
    // A page built here with its own tools.json plays on its tools alone when no computer is attached.
    pageToolsOnly = (demoHasPageTools(agent) && (!handOff || !delegateTo)) || (workspaceRunsTools(agent) && !delegateTo);
    computer = pageToolsOnly ? undefined : delegateTo;
    own = demoSessionTools(agent);
    if (!pageToolsOnly && server && target.workspace.live) agent = computer = {...server, workspace: target.workspace.name};
    else if (!pageToolsOnly && server) computer = {...server};
  }
  // The voice model's tools for this page go with every call. A game keeps to its own rules, with change_setting alone
  // of them, so the call can still move on to another scene by voice (as from a store's, above).
  const game = target.kind === 'demo' && demoIsGame(agent);
  const pageTools = appSessionTools({...appToolChoices(agent), help: Boolean(target.help || appToolsOn && !game), canDelegate: Boolean(computer)})
    .filter(tool => tool.name === 'read_help' || appToolsOn && (!game || tool.name === 'change_setting'));
  if (target.help) {
    const topic = pageTools.findIndex(t => t.name === 'read_help');
    if (topic >= 0) pageTools[topic] = {...pageTools[topic], description: promptLanguage === 'zh'
      ? '打开「关于」页的指定主题并返回概览。技术细节用 grep_docs。'
      : 'Open an About section for a topic overview. For technical details use grep_docs.'};
    pageTools.unshift(docsTool(promptLanguage === 'zh'));
  }
  const appTools = pageTools.length > 0;
  const tools = [...own, ...pageTools];
  // No computer on this call (Delegation off, page tools only): delegate stays out of the tools block, so the server
  // drops its prompt's delegate lines; the scene keeps its "no computer" line and the Q&A name rule leads. With delegate
  // declared and nothing to take it, the release 9B called it on 6 of 46 H20 calls (deleg-off-prompt-20261207).
  const offline = !computer && tools.length > 0;
  const sceneLines = target.kind === 'plain' ? [] : demoVoiceInstructions(agent, !offline);
  const isScene = target.kind !== 'plain' || Boolean(target.help);
  // Default tone on a scene preserves the exact pre-recorded scene greeting; non-default tones use a dynamic scene+tone greeting.
  const useStaticGreeting = isScene && !hasTone && !standard;
  const plan = {target, callMode, sessionMode: callMode === 'delegation' || tools.length ? 'delegation' : 'qa', service: undefined,
    agent, computer, pageToolsOnly, appTools, tools, memories: [...(offline ? [nameRule(promptLanguage)] : []), ...sceneLines],
    instructions: '', basePrompt: true, withoutTools: offline ? ['delegate'] : [], promptLanguage,
    greeting: useStaticGreeting, tone: hasTone || standard ? activeTone : undefined};
  if (methods.local && !publicDemo && (hasTone || (standard && isScene))) return previewContext(plan, tonePrompt, lang);
  if (hasTone) plan.memories.push(toneCarryInstruction(tonePrompt, lang));
  if (pageTools.some(tool => tool.name === 'read_help')) plan.memories.push(helpContext(promptLanguage, target.help));
  if (plan.sessionMode === 'delegation') plan.memories.push(SUBMITTED_TEXT_RULE[promptLanguage]);
  if (tools.some(tool => tool.name === 'change_setting')) {
    plan.memories.push(promptLanguage === 'zh'
      ? '用户要求切换到已有场景（含网站、游戏或普通通话）时，直接调用 change_setting，name 填 scene，value 填场景 ID。'
      : 'When asked to switch to an existing scene, including a website, game or plain call, call change_setting with name scene and the scene ID as value.');
  }
  // Keep the legacy order of notes, but exclude hook-provided memories from scene guidance.
  const sceneRules = [...plan.memories];
  let agentRule;
  if (computer && tools.length && methods.local) {
    agentRule = 'When a local agent is connected, it can work with the user’s files, projects and authorized apps.';
  } else if (plan.computer?.kind === 'local') {
    agentRule = localAgentLine(plan.computer);
  }
  plan.memories = [...plan.memories, ...sessionHooks.flatMap(hook => hook(plan)?.memories ?? [])];
  if (agentRule) {
    sceneRules.push(agentRule);
    plan.memories.push(agentRule);
  }
  if (plan.sessionMode === 'delegation') plan.sceneInstructions = sceneRules.join('\n\n');
  return plan;
}

/**
 * What the agent on this computer can reach, for the model. Without it the model takes the backend for a coding
 * agent in a folder and refuses the user's notes, apps and accounts itself (on H20's model, "check my Notion" was
 * refused every time without such a line and handed over with it, while small talk stayed its own). It names only
 * what the agent has: no app the agent has no connector for.
 */
/** The serving name rule ("My name is AmphionLive" / "我叫AmphionLive"), a memory on a call without a computer. */
function nameRule(language) {
  return SERVING_NAME_RULE[language === 'zh' ? 'zh' : 'en'];
}

function localAgentLine(agent) {
  const name = {codex: 'Codex CLI', dsh: 'DSH'}[agent.host] ?? 'Pi';
  const apps = agent.apps ? ", and the user's signed-in Chrome and desktop apps" : '';
  return `Your background agent is ${name} on the user's computer, with the user's files, command line and network${apps}. `
    + "Hand it any request about the user's files, projects, notes, apps, accounts or anything to look up, even one you "
    + 'doubt it can reach: it tries and reports what it found. Never refuse such a request yourself.';
}

/**
 * For a call started from the Help page: Help's topics, and every answer about the app given through read_help, which
 * opens that topic on the page as it is spoken (as a site is answered by opening its pages).
 */
function helpContext(language, dedicated) {
  if (!dedicated) return language === 'zh'
    ? '询问 AmphionLive 或「关于」页的内容时，先静默调用 read_help 打开具体章节。按本轮问题的语言回答。不要委派查网页。只要求打开关于页时用 open_view。外部任务仍可委派。'
    : 'For questions about AmphionLive or its About page, silently call read_help for the specific topic first. Use the current question’s language. Never delegate these lookups. Use open_view to open About. Delegate external tasks as usual.';
  const guide = language === 'zh' ? '你是 AmphionLive 讲解员。查硬件、内存、命令或配置细节先用 grep_docs，介绍项目主题先用 read_help。按问题语言、根据结果回答一次。' : 'Guide me through AmphionLive. Search grep_docs for requirements, RAM, commands and configuration. Use read_help for topic overviews. Answer once from the result in my language.';
  return guide + '\n' + helpIndex(language);
}

/** The name a call goes by in the dock: the workspace, or the store. */
function targetLabel(target) {
  if (target.help) return sceneGuide('about', promptLanguageChoice()).title;
  return target.kind === 'service' ? target.store?.name ?? '' : target.workspace?.title ?? '';
}

/**
 * When the model stops for the user, sent with every call (the model server's per-call decode settings): a yield
 * threshold under H20's 0.012, which a store's call missed an interruption by (its score peaked at 0.0061). The stop
 * after a second of talking over a reply (force_yield_after) stays off: the model decides.
 */
const INTERRUPTION = {yield_threshold: 0.005};

/** A call made from `plan` (sessionPlan). */
function startCallWith(plan, {stay = false, audio} = {}) {
  // Audio must start inside this tap (iOS), before any await.
  if (!audio) {
    audio = new AudioIO();
    try {
      audio.unlock();
    } catch {
      readyNotice(tr('start.audioFailed'), 'error');
      return;
    }
  }
  audio.chime('start'); // on the tap itself, not when the server answers
  const toneTag = plan.tone ? toneDisplay(plan.tone, plan.promptLanguage || promptLanguageChoice()).label : '';
  const sceneTag = targetLabel(plan.target);
  const callLabel = plan.target.kind === 'plain' ? (toneTag || sceneTag) : (toneTag && sceneTag ? `${sceneTag} · ${toneTag}` : (sceneTag || toneTag));
  const current = {audio, voice, promptLanguage: plan.promptLanguage, attempt: 0, queuedSince: 0, captions: 0,
    mode: plan.callMode, agent: plan.agent, service: plan.service, tasks: new Map(), confirms: [], plan,
    planKey: planKey(plan), label: callLabel, pageToolsOnly: plan.pageToolsOnly, appTools: plan.appTools,
    tools: plan.tools, sessionMode: plan.sessionMode, computer: plan.computer,
    opener: nextDynamicOpener(plan, {switched: false})};
  call = current;
  if (publicDemo) {
    current.publicSessionId = crypto.randomUUID();
    recordPublicEvent('session.start', {sessionId: current.publicSessionId, scene: plan.target.help ? 'about' : plan.target.workspace?.name || 'normal'});
  }
  readyPreview.hide();
  readyNotice('');
  resetTalking();
  setPill('connecting', tr('pill.connecting'));
  current.statusTimer = setInterval(() => tickTalking(current), 500);
  current.screen = 'talking';
  if (stay) {
    updateNavCall();
    updateOrb();
    if (view === 'workspace') renderWorkspacePage();
  } else show('talking');
  begin(current).catch(error => call === current && endCall(describeStartError(error), 'error'));
}

/** The model's prompt is in the interface's language (Language at the top right). */
function promptLanguageChoice() {
  return language === 'zh-CN' ? 'zh' : 'en';
}

// Use the local calendar and retain at most one completed answer on a tone-only switch.
function callPrompt(current, local, now = new Date()) {
  const {plan, opener} = current;
  let {instructions, memories, sceneInstructions} = plan;
  if (!local) return {cue: opener, instructions, memories, sceneInstructions};
  const zh = current.promptLanguage === 'zh';
  const date = now.toLocaleDateString(zh ? 'zh-CN' : 'en-US', {dateStyle: 'full'});
  const period = timeOfDayLabel(now, zh ? 'zh' : 'en');
  const christmas = now.getMonth() === 11 && now.getDate() >= 24 && now.getDate() <= 26;
  const season = christmas
    ? (zh ? [
        '正值圣诞假期。今天是平安夜，明天是圣诞节。',
        '正值圣诞假期。昨天是平安夜，今天是圣诞节。',
        '正值圣诞假期。前天是平安夜，昨天是圣诞节，今天是节礼日。',
      ] : [
        'It’s the Christmas holidays. Today is Christmas Eve. Christmas Day is tomorrow.',
        'It’s the Christmas holidays. Yesterday was Christmas Eve. Today is Christmas Day.',
        'It’s the Christmas holidays. Christmas Day was yesterday. Today is Boxing Day.',
      ])[now.getDate() - 24]
    : '';
  const note = zh ? `今天是${date}，现在是${period}。${season}` : `Today is ${date}. It’s ${period} here. ${season}`.trim();
  let cue = opener && !opener.spoken && !opener.live ? (zh ? '你好！' : 'Hello!') : '';
  if (opener?.cue) cue = opener.cue;
  // The server reads either the raw system override or the scene context, depending on the call.
  if (instructions) {
    const full = instructions + '\n' + note;
    if (full.length <= 12000) instructions = full;
    else if (cue) cue += ' ' + note;
  } else {
    memories = [...memories, note];
    if (plan.sessionMode === 'delegation') {
      const full = [sceneInstructions, note].filter(Boolean).join('\n');
      if (full.length <= 12000) sceneInstructions = full;
      else if (cue) cue += ' ' + note;
    }
  }
  return {cue, instructions, memories, sceneInstructions};
}

function toneContinuation(current, plan) {
  // Never carry a paste, a tool request, a partial answer or another scene across a socket.
  if (!localPreview() || plan.service || plan.target.kind !== 'plain' || plan.target.help) return;
  const last = current.previousAnswer;
  if (!last?.turn || last.session !== current.session || last.turn !== current.lastSpokeAt
      || current.replyOpen || current.pasteTurn === last.turn || last.turn <= (current.switchedAt ?? 0)) return;
  const text = Array.from(last.text.trim()).slice(-280).join('');
  if (!text || /[<>]|https?:|\[paste #|\[USER TEXT #/i.test(text)) return;
  return text;
}

async function begin(current) {
  if (current.opus === undefined) current.opus = wantOpus() && (await opusSupported());
  if (call !== current) return;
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

function sendCallAudio(current, pcm) {
  if (current.uplink) current.uplink.encode(pcm);
  else current.session?.sendAudio(pcm);
}

function releaseOpeningAudio(current, spoken) {
  const preroll = current.openingAudio;
  current.openingAudio = undefined;
  if (spoken && preroll) for (const pcm of preroll) sendCallAudio(current, pcm);
}

function sendRespondingText(current, ...args) {
  const sent = current.session?.sendText(...args);
  if (sent) releaseOpeningAudio(current, false);
  return sent;
}

function wireAudio(current) {
  const {audio} = current;
  audio.onPcm = pcm => {
    const preroll = current.openingAudio;
    if (!preroll) return sendCallAudio(current, pcm);
    // The capture worklet emits 20 ms packets. Preserve the start of a spoken request.
    preroll.push(pcm);
    if (preroll.length > 8) preroll.shift();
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
  // A service call: the store's rules and tools, as in training (no memories, no pre-rendered greeting: the
  // assistant opens as the store's staff), and this page as the store's backend.
  const {service} = current;
  if (service) current.serviceBackend = new ServiceBackend(service);
  const url = new URL(serverUrl());
  if (publicDemo) {
    url.searchParams.set('usage_session', current.publicSessionId);
    url.searchParams.set('usage_scene', current.plan.target.help ? 'about' : current.plan.target.workspace?.name || 'normal');
  }
  if (service) url.searchParams.set('call', 'service');
  // The call's own clip (a voice a page handed over, see useClipVoice) before the saved clone: a scene switch keeps it.
  const cloning = current.voice === 'clone' && (current.callClone ?? clone);
  current.cloneSent = cloning || undefined;
  // The agent on this computer keeps its tasks by call, across reconnects (local-agents.mjs); no gateway links it.
  if (current.computer?.kind === 'local') current.localCall ??= crypto.randomUUID();
  const {cue, instructions, memories, sceneInstructions} = callPrompt(current, methods.local && !publicDemo);
  const added = sessionHooks.map(hook => hook(current.plan, current) ?? {});
  if (publicDemo && current.plan.target.kind === 'plain' && current.computer?.kind === 'server') {
    current.requestedProject ??= 'blank-' + crypto.randomUUID().replaceAll('-', '');
  }
  const workspace = publicDemo ? current.plan.target.workspace?.name ?? current.requestedProject : undefined;
  const about = current.plan.target.help;
  if (about && current.aboutVisited) current.plan.greeting = false;
  const welcome = current.plan.greeting && (about && publicDemo && current.voice === DEFAULT_VOICE
    ? sceneGreeting('about', current.promptLanguage)
    : sceneGreeting(current.plan.target.workspace?.name, current.promptLanguage));
  const aboutGreeting = about && current.plan.greeting && !welcome ? {about_greeting: current.promptLanguage} : {};
  const welcomeAudio = welcome && loadGreetingAudio(welcome.file);
  if (welcome && !about) current.openingAudio ??= [];
  const session = new DuplexSession({url: url.href, credential, playbackEdits: true, inlineReadHelp: true,
    playbackFeedback: Boolean(current.audio.playback),
    voice: cloning ? DEFAULT_VOICE : current.voice, mode: current.sessionMode, promptLanguage: current.promptLanguage,
    extras: Object.assign({decode: INTERRUPTION, ...(publicDemo ? {fourhz_preview_capable: true} : {}),
      ...(publicDemo ? gatewayAbout(current.tools, about) : {}),
      ...(workspace ? {demo_workspace: workspace} : {}), ...aboutGreeting}, ...added.map(part => part.extras ?? {}),
      {scene_instructions: sceneInstructions}),
    query: Object.assign({}, ...added.map(part => part.query ?? {})),
    voiceSample: cloning ? cloning.pcm : '',
    agentId: current.computer?.kind === 'local' ? undefined : current.computer?.agent_id, voiceprint: focusActive(current) ? current.voiceprint.id : undefined, protocols: offeredProtocols(current.opus),
    memories, tools: current.tools, instructions,
    basePrompt: current.plan.basePrompt, withoutTools: current.plan.withoutTools, greeting: current.plan.greeting && !welcome});
  current.session = session;
  current.replyOpen = false;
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
    if (info.fourhz_about === 1 && view === 'help' && !about) {
      session.sendJson({type: 'about.view', open: true, announce: !current.aboutVisited});
      current.aboutVisited = true;
    }
    if (about) current.aboutVisited = true;
    current.previewProject = info.fourhz_local_preview === true ? current.requestedProject : undefined;
    if (current.previewProject) void resolveCallPreview(current.previewProject, '').catch(() => {});
    current.userCaptions = info.user_asr !== false;
    current.audio.setPrime?.(info.audio_prime_ms);
    if (location.pathname.startsWith('/v1.1/')) current.audio.setTempo?.(1.09);
    clearTimeout(current.queueTimer);
    clearTimeout(current.retryTimer);
    if (current.queuedSince && $('vibrate').checked) navigator.vibrate?.([120, 80, 120]);
    current.queuedSince = 0;
    current.readyAt ??= Date.now(); // a scene switch keeps the call's clock running
    if (timedDemo) {
      current.trialLimit ??= createTrialLimit({startedAt: current.readyAt, expire: () => finishPublicTrial(current)});
      tickTalking(current);
    }
    // Someone who went to another page while it connected stays there; the call waits in Chat.
    if (view === 'busy' || view === 'talking') show('talking');
    else current.screen = 'talking';
    if (!current.switchedAt) setMuted(false); // a scene switch keeps the microphone as it was
    renderCallPrompt(current, info);
    if (welcome) {
      current.plan.greeting = false;
      const spokeAt = current.lastSpokeAt;
      void welcomeAudio.then(pcm => {
        if (!mine() || current.lastSpokeAt !== spokeAt || current.replyOpen || about && view !== 'help') return;
        if (!pcm) {
          if (about && info.fourhz_about === 1) session.sendJson({type: 'about.view', open: true});
          return;
        }
        current.audio.playGreeting(pcm);
        addCaption('bot', welcome.text);
      });
    }
    // Websites and games can describe themselves when a running call changes scenes.
    if (current.opener) {
      if (localPreview()) {
        const message = openingMessage(current.opener, info);
        if (message) session.sendJson(message);
        else if (!current.opener.live && cue) session.sendJson({type: 'input.text', role: 'user', text: cue, respond: true});
      } else if (session.sendText(cue) && session.userTexts?.length) {
        Object.assign(session.userTexts.at(-1), {note: true, opening: true});
      }
      current.opener = '';
    }
    if (current.voice === 'clone' && info.voice !== 'clone')
      toast(tr('clone.unsupported'));
    if (!current.captions) addCaption('system', current.service
      ? tr('caption.connectedService', {name: current.service.name}) : tr('caption.connected'));
    updatePill(current);
    requestWakeLock(current);
  });
  session.on('greeting', buffer => {
    if (!mine()) return;
    current.audio.playGreeting(buffer);
    if (current.plan.target.help) current.plan.greeting = false; // About welcomes once across reconnects
  });
  session.on('greeting.text', text => {
    if (mine() && current.plan.target.help) addCaption('bot', text);
  });
  const afterAudio = callback => {
    if (!mine()) return;
    if (current.downlink) current.downlink.afterAudio(() => { if (mine()) callback(); });
    else callback();
  };
  const speech = current.toolSpeech = trackToolSpeech(current.audio, afterAudio);
  current.auditions?.cancel();
  current.auditions = undefined;
  if (current.agent?.workspace === 'voice-cloning'
      && current.tools.some(t => t.name === 'use_voice' && t.parameters?.properties?.next_voice)) {
    current.auditions = voiceAuditions(session, {
      currentTurn: () => current.lastRequestAt,
      active: () => mine() && !current.switchTo,
      whenPlayed: () => speech.wait(),
      failed(frame, error) {
        const result = {ok: false, error};
        if (mine()) session.sendToolResult(JSON.stringify(result));
        toolCaption(frame, {state: 'failed', result});
      },
    });
  }
  current.audio.onDrained = id => mine() && session.playbackDrained(id);
  session.on('audio', buffer => {
    if (!mine()) return;
    if (current.replyOpen) speech.start();
    if (current.downlink) current.downlink.decode(buffer);
    else current.audio.play(buffer);
  });
  session.on('audio.end', frame => {
    if (!mine()) return;
    afterAudio(() => current.audio.playback?.port.postMessage(frame));
    speech.finish();
  });
  for (const type of ['audio.segment', 'audio.retract'])
    session.on(type, id => { if (mine()) current.audio.playback?.port.postMessage({type, id}); });
  session.on('flush', options => {
    if (!mine()) return;
    if (options?.audioComplete) afterAudio(() => current.audio.flush(options));
    else {
      current.downlink?.flush();
      current.audio.flush(options);
    }
    speech.finish();
  });
  session.on('reply.started', () => {
    if (!mine()) return;
    speech.finish();
    afterAudio(() => current.audio.playback?.port.postMessage({type: 'reply.started'}));
    current.replyOpen = true;
    if (current.trialEnding) current.trialFarewellStarted = true;
    current.modelTurnAt = Date.now();
    focusActive(current) ? checkFocus(current) : markUnrecognized(current);
    startBotCaption(current);
  });
  session.on('reply.text', ({delta}) => {
    if (!mine()) return;
    if (delta.trim()) speech.start();
    heard(current, delta);
    if (!current.bot) startBotCaption(current);
    clearTimeout(current.previewCaptionTimer);
    current.bot.rawText += delta;
    const caption = siteCaption(current.agent, current.bot.rawText);
    if (preview.active) preview.caption(caption);
    current.bot.text.textContent = caption;
    scrollCaptions();
  });
  session.on('yield', () => interruptBot(current));
  session.on('reply.done', ({reason}) => {
    if (!mine()) return;
    speech.finish();
    current.replyOpen = reason === 'next_reply' || reason === 'context_limit';
    if (current.trialFarewellStarted && !current.replyOpen && reason !== 'yield') current.trialFarewellDoneAt = Date.now();
    if (reason === 'yield') interruptBot(current);
    if (current.bot?.rawText?.trim() && (reason === 'eos' || reason === 'text_eos')) {
      current.previousAnswer = {session, text: current.bot.rawText, turn: current.bot.userTurn};
    }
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
    if (final && text) {
      current.lastUserText = text;
      current.userSaidAt = Date.now();
    }
    heard(current, delta, text);
    if (focusActive(current)) return; // with a voiceprint, user.focus is the caption
    if (delta || text) clearVoice(current, true);
    if (current.plan.target.help) docsCaption(current, {delta, final, text});
    userCaption(current, delta, final, text);
  });
  session.on('focus.state', ({state, reason}) => mine() && focusState(current, state, reason));
  session.on('user.focus', ({turn, text, final}) => {
    if (!mine() || !focusActive(current)) return;
    if (text) {
      current.focus.heard = true;
      clearVoice(current, true);
    }
    if (current.plan.target.help) docsCaption(current, {text, final});
    focusCaption(current, turn, text, final);
  });
  session.on('session.continued', ({reason}) => {
    if (!mine()) return;
    speech.finish();
    current.replyOpen = false;
    finishBot(current);
    if (reason === 'tools_changed') return; // session.updated says what changed
    const divider = addCaption('system', tr('caption.continued'));
    divider.el.classList.add('divider');
  });
  session.on('session.updated', ({tools, voice: now}) => {
    if (!mine()) return;
    if (tools) {
      const own = tools.filter(name => !APP_TOOL_NAMES.has(name));
      addCaption('system', own.length ? tr('caption.toolsOn', {names: own.join(tr('list.separator'))}) : tr('caption.toolsOff'));
    }
    if (now) {
      const pending = current.voiceWait;
      // The sample protocol returns only "clone". A delayed receipt cannot confirm a newer request.
      const late = now === 'clone' && session.unconfirmedClips > 0;
      if (late) session.unconfirmedClips--;
      if (now !== 'clone') session.unconfirmedClips = 0;
      const clip = now === 'clone' && !late && pending?.pageClip;
      if (clip) {
        Object.assign(current, {voice: 'clone', cloneSent: clip.sample, callClone: clip.sample, cloneName: clip.name});
        noteDoneHere(current, 'voice');
      } else if ((late || !pending) && current.agent?.workspace === 'voice-cloning' && ['clone', 'default'].includes(now)) {
        // A late generic clone receipt does not identify which sample was applied.
        Object.assign(current, {voice: now === 'clone' ? now : VOICES[0].id,
          callClone: undefined, cloneSent: undefined, cloneName: undefined});
        noteDoneHere(current, 'voice');
      }
      preview.showAppliedVoice(clip?.name);
      addCaption('system', now === 'clone' ? (current.cloneName ? tr('caption.voiceNamed', {name: current.cloneName}) : tr('caption.voiceClone'))
        : tr('caption.voiceChanged', {voice: voiceLabel(now)}));
      if (!late && (!pending?.expectedVoice || now === pending.expectedVoice)) pending?.settle(true);
    }
  });
  session.on('update.failed', ({message}) => {
    if (!mine()) return;
    addCaption('system', tr('caption.updateFailed', {message}));
    current.voiceWait?.settle(false, message);
  });
  session.on('task.update', task => mine() && renderTask(current, task));
  session.on('tool_call', frame => {
    if (!mine()) return;
    current.toolCallAt = current.modelTurnAt = Date.now();
    dispatchClientTool(current, session, frame);
  });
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
  if (kind === 'busy') {
    // Just after a scene switch the gateway may not have freed the conversation that ended yet: try again shortly.
    if (current.switchedAt && Date.now() - current.switchedAt < 10_000 && ++current.switchRetries <= 5) {
      current.session = undefined;
      current.retryTimer = setTimeout(() => call === current && !current.session
        && begin(current).catch(error => call === current && endCall(describeStartError(error), 'error')), 400 * current.switchRetries);
      return;
    }
    return enterQueue(current, undefined, true);
  }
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

function finishPublicTrial(current) {
  if (call !== current || current.trialEnding) return;
  current.trialEnding = true;
  setMuted(true);
  current.trialEndTimer = setTimeout(() => call === current && endCall(''), FAREWELL_TIMEOUT_MS);
  if (!sendRespondingText(current, TRIAL_FAREWELL)) endCall('');
}

function endCall(message, level = 'info') {
  const current = call;
  call = undefined;
  if (current) {
    if (publicDemo) {
      recordPublicEvent('session.end', {sessionId: current.publicSessionId});
      current.trialLimit?.stop();
      clearTimeout(current.trialEndTimer);
    }
    if (current.confirming) closeSheet(null);
    clearInterval(current.statusTimer);
    clearTimeout(current.queueTimer);
    clearTimeout(current.retryTimer);
    current.session?.stop();
    if (current.localCall) controlApi?.call('POST', `/control/agents/calls/${encodeURIComponent(current.localCall)}/end`, {}).catch(() => undefined);
    closeCodecs(current);
    if (current.readyAt) current.audio.chime('end');
    current.audio.stop();
    current.wakeLock?.release().catch(() => undefined);
  }
  preview.hide();
  setPreviewMode(false);
  showTips?.();
  orb.state('idle');
  // A choice made by voice during the call (delegation, scene) is the one the next call starts with.
  ({mode, execution} = restoreMode(pref, PREFS));
  setMode(mode);
  if (view === 'talking' || view === 'busy') show('ready');
  else {
    updateNavCall();
    updateOrb(true);
  }
  readyNotice(message, level);
}

const SWITCH_QUIET_MS = 500; // the line about a switch has been said: nothing playing for this long
const SWITCH_WAIT_MS = 8000; // the longest a switch waits for that line

/**
 * change_setting(scene) on a call: the call goes on in the scene just picked. The model's line about it plays out, then
 * this conversation ends and one in the new scene starts on the same call. The microphone, voice, clock and captions
 * carry on, a divider marks the switch, and the page beside the conversation follows. The model gets no result: the
 * conversation that asked is over. Returns the tool's answer: {switching}; {note} when the call is already there; or
 * {error} when the call cannot go on in that scene now, with `before` (sceneChoice) picked again.
 */
function switchScene(current, before) {
  // A delegation choice made on this call (change_setting delegation) is the next conversation's, which this is; as in
  // setMode, there is no delegation without a backend to hand work to.
  const saved = restoreMode(pref, PREFS);
  execution = publicDemo ? 'server' : saved.execution;
  mode = publicDemo || saved.mode === 'delegation' && (agentsAvailable || agentsLoading) ? 'delegation' : 'qa';
  const target = selectedTarget();
  if (target.workspace) delegateIn(target.workspace);
  const plan = sessionPlan(target);
  const here = current.plan.target;
  if (!plan.service && !current.service && plan.target.kind === here.kind
      && plan.target.workspace?.name === here.workspace?.name && Boolean(plan.target.help) === Boolean(here.help))
    return {note: 'this call is already in that scene'};
  const blocked = switchBlocked(plan);
  if (blocked) {
    restoreScene(before);
    renderWorkspacePage();
    return {error: blocked};
  }
  current.switchTo = plan;
  const asked = Date.now();
  let quietSince = 0;
  const wait = () => {
    if (call !== current || current.switchTo !== plan) return;
    const now = Date.now();
    // Said: nothing playing, and the reply closed (or not closing: a line said before the call, then nothing).
    const quiet = !current.playback?.playing && (!current.replyOpen || now - asked > 1500);
    quietSince = quiet ? quietSince || now : 0;
    if ((quiet && now - quietSince >= SWITCH_QUIET_MS) || now - asked >= SWITCH_WAIT_MS) return swapScene(current, plan);
    current.switchTimer = setTimeout(wait, 100);
  };
  wait();
  return {switching: true};
}

/**
 * The model naming the pasted clip itself as the voice ("whisper.wav", "the pasted audio"): that is the clone. On
 * 2026-12-04 change_setting voice "whisper.wav" right after a paste failed as an unknown voice, and the model told the
 * user the voice was not available while the page already spoke in it.
 */
function pastedVoiceName(value) {
  const said = String(value ?? '').trim().toLowerCase();
  return /\.(?:wav|mp3|m4a|aac|ogg|opus|flac|webm)$/.test(said) || /\b(?:clone|cloned|pasted|paste|clip|audio|sample)\b/.test(said);
}

const SWITCH_ASKED = /\b(?:switch|scene|scenes|go (?:back )?to|take me to|open (?:the )?)\b|切换|切到|换到|换成|场景|打开|回到|去(?:到)?/i;

/**
 * A scene switch the user did not ask for, in a scene the agent builds in: the call is in a build scene (or the user's
 * own folder) with an agent attached, and the user's latest words, spoken or typed, neither name the scene nor ask to
 * switch. The model reached for a scene when asked to build or change something here: "build a game" went to Robot
 * Yard, a pasted spec for voice control to Voice Cloning and to a stray folder (2026-12-04).
 */
function unaskedSwitch(current, entry) {
  const here = current?.plan?.target?.workspace;
  if (!current?.computer || !here || (here.kind !== 'build' && here.source !== 'local')) return false;
  const typed = (current.session?.userTexts ?? []).filter(item => !item.note).slice(-2).map(item => item.text);
  const said = [current.lastUserText ?? '', ...typed].join('\n');
  if (SWITCH_ASKED.test(said)) return false;
  const lower = said.toLowerCase();
  const names = [entry.name, entry.title].filter(Boolean).map(id => String(id).toLowerCase());
  return !names.some(id => lower.includes(id) || lower.includes(id.replace(/[-_]/g, ' ')));
}

/** Why the call cannot go on in `plan` now, for the model to tell the user (startCall's checks); '' when it can. */
function switchBlocked(plan) {
  const {target} = plan;
  if (target.kind === 'service') return target.store ? '' : 'there is no store to call in this language';
  if (publicDemo) return publicNeedsAgent(target) && !plan.computer ? 'the scene’s server agent is not available' : '';
  if (target.kind === 'demo' && !plan.computer && !plan.pageToolsOnly && demoReadOnly()) {
    if (target.workspace.live && methods.local) return 'building there needs Delegation ability with Pi or Codex on this computer (Settings, Agent backend)';
    return target.workspace.live ? 'building there needs Delegation ability with the server agent running; the user turns it on in Chat'
      : 'that starter is only a preview here; to build by voice, the user adds a folder of theirs as a scene, with Delegation ability on';
  }
  if (target.kind === 'plain' && plan.callMode === 'delegation') {
    const agent = selectedAgent();
    if (!agent?.online || agent.busy) return 'the backend that takes delegated work is not available; the user checks Settings, Backend';
  }
  return '';
}

/**
 * A scene the backend builds in (a build scene's own copy, a folder of the user's): the call going there delegates,
 * where a backend can do the work, as picking the scene on the Scenes page does (setDelegation).
 */
function delegateIn(workspace) {
  if (mode === 'delegation' || !backendReady()) return;
  if (!(workspace.source === 'local' || (workspace.kind === 'build' && workspace.live))) return;
  if (!(execution === 'server' && hosted.enabled && selectedAgent()?.online)) {
    const computers = agents.filter(a => a.kind !== 'server' && a.online && !a.busy);
    if (!computers.length) return;
    if (!computers.some(a => a.agent_id === agentId)) {
      agentId = computers[0].agent_id;
      pref.set(PREFS.agent, agentId);
    }
    execution = 'computer';
    pref.set(PREFS.serverAgent, 'off');
  }
  mode = 'delegation';
  rememberMode(pref, PREFS, mode, execution);
}

/** The scene picked now: put back when a switch to another cannot start. */
function sceneChoice() {
  return {bundled: bundledScene, scene: pref.get(PREFS.scene), serviceTab: pref.get(PREFS.serviceTab), store: pref.get(PREFS.serviceStore)};
}

function restoreScene(saved) {
  bundledScene = saved.bundled;
  pref.set(PREFS.scene, saved.scene ?? '');
  pref.set(PREFS.serviceTab, saved.serviceTab ?? '');
  pref.set(PREFS.serviceStore, saved.store ?? '');
}

/**
 * The first model turn after switching to a site or a game. The note is local to the conversation.
 */
function sceneOpener(plan) {
  const zh = plan.promptLanguage === 'zh';
  const workspace = plan.target.workspace;
  if (plan.service || !workspace || sceneGreeting(workspace.name, plan.promptLanguage)
      || !(workspace.game || workspace.pages?.length)) return '';
  const title = spokenTitle(workspace);
  if (workspace.game) {
    // What the user can do there, in the scene's own words (Robot Yard: where to send the robot; Voice Cloning:
    // which voice to ask for), else how to play.
    const can = workspace.interact?.trim();
    return zh ? `（通话切换到了「${title}」，就在对话旁边。用一句话跟用户打个招呼，${can ? `说说可以怎么用：${can}` : '说说怎么玩。'}）`
      : `(The call moved to ${title}, shown beside this conversation. Greet the user in one short sentence and say `
        + `${can ? `what they can do there: ${can}` : 'how to play.'})`;
  }
  return zh ? `（通话切换到了 ${title}，这个网站开在对话旁边的首页上。用一句话跟用户打个招呼，说说这是什么网站、可以问些什么。）`
    : `(The call moved to ${title}, a website open beside this conversation on its home page. Greet the user in one `
      + 'short sentence: say what the site is and what they can ask about it.)';
}

/** The switch itself: this conversation ends, and one in `plan`'s scene starts on the same call. */
function swapScene(current, plan, {toneChange = false} = {}) {
  const followup = toneChange && toneContinuation(current, plan);
  current.previousAnswer = undefined;
  clearTimeout(current.switchTimer);
  current.switchTo = undefined;
  const old = current.session;
  current.session = undefined;
  if (current.confirming) closeSheet(null);
  clearTimeout(current.queueTimer);
  clearTimeout(current.retryTimer);
  closeCodecs(current);
  current.audio.flush();
  // The agent on this computer works in the folder its call began in (local-agents.mjs): a new scene is a new call there.
  if (current.localCall) {
    controlApi?.call('POST', `/control/agents/calls/${encodeURIComponent(current.localCall)}/end`, {}).catch(() => undefined);
    current.localCall = undefined;
  }
  plan.greeting = (plan.tone || plan.target.kind === 'plain')
    ? false : Boolean(plan.target.help || sceneGreeting(plan.target.workspace?.name, plan.promptLanguage));
  current.opener = nextDynamicOpener(plan, {switched: true, continuation: followup}) || sceneOpener(plan);
  const nextToneTag = plan.tone ? toneDisplay(plan.tone, plan.promptLanguage || promptLanguageChoice()).label : '';
  const nextSceneTag = targetLabel(plan.target);
  const nextLabel = plan.target.kind === 'plain' ? (nextToneTag || nextSceneTag) : (nextToneTag && nextSceneTag ? `${nextSceneTag} · ${nextToneTag}` : (nextSceneTag || nextToneTag));
  Object.assign(current, {mode: plan.callMode, agent: plan.agent, service: plan.service, plan, planKey: planKey(plan),
    label: nextLabel, pageToolsOnly: plan.pageToolsOnly, appTools: plan.appTools, tools: plan.tools,
    sessionMode: plan.sessionMode, computer: plan.computer, promptLanguage: plan.promptLanguage, tasks: new Map(),
    confirms: [], replyOpen: false, attempt: 0, queuedSince: 0, switchedAt: Date.now(), switchRetries: 0,
    lastClientTool: undefined, appTurnAt: undefined, appCalls: 0, gameTurnAt: undefined, lastDelegate: undefined,
    localTasks: undefined, pasteTurn: undefined, pasteTasks: undefined, heldResults: undefined, userSaidAt: undefined, modelTurnAt: undefined, localLive: false, localStep: undefined, localNote: undefined, deliveredTexts: undefined,
    lastSiteQuestion: undefined, lastUserText: undefined, serviceBackend: undefined, openingAudio: undefined});
  current.auditions?.cancel();
  current.voiceWait?.settle(false);
  current.pasteWait?.end();
  finishBot(current);
  const divider = addCaption('system', plan.service ? tr('caption.connectedService', {name: plan.service.name})
    : plan.tone ? `${plan.promptLanguage === 'zh' ? '模式切换' : 'Tone mode'} → ${toneDisplay(plan.tone, plan.promptLanguage || promptLanguageChoice()).label} (${(plan.promptLanguage || promptLanguageChoice()).toUpperCase()})`
    : tr('caption.sceneSwitched', {scene: current.label || tr('demo.plainCall')}));
  divider.el.classList.add('divider');
  renderCallScene();
  setPill('connecting', tr('pill.connecting'));
  updateNavCall();
  updateOrb();
  if (plan.target.help) openHelp(undefined, false);
  else if (NAV_OF[view] !== 'chat') goChat();
  current.audio.chime('start');
  // The gateway frees the conversation that ended when its socket closes: the new one connects after that.
  let started = false;
  const next = () => {
    if (started || call !== current || current.session) return;
    started = true;
    begin(current).catch(error => call === current && endCall(describeStartError(error), 'error'));
  };
  if (old && !['closed', 'idle'].includes(old.state)) {
    old.on('closed', next);
    setTimeout(next, 1600);
    old.stop();
  } else next();
}

async function requestWakeLock(current) {
  if (document.hidden || !navigator.wakeLock || current.requestingWakeLock || current.wakeLock?.released === false) return;
  current.requestingWakeLock = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (call === current) current.wakeLock = lock;
    else await lock.release();
  } catch {
    // Screen wake locks are optional, including during a visibility transition.
  } finally {
    current.requestingWakeLock = false;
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
  document.addEventListener('keydown', event => {
    if (!call || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
        event.isComposing || event.key.toLowerCase() !== 'c') return;
    // With text selected, or in a text field, Ctrl+C is Copy (Windows, Linux): it never hangs up.
    if (window.getSelection()?.toString() || event.target?.closest?.('input, textarea, [contenteditable]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) endCall('');
  }, true);
  $('mute').addEventListener('click', () => setMuted(!call?.audio.muted));
  $('previewToggle').addEventListener('click', () => setPreviewMode(true, previewOn ? !previewFull : autoHideConversation()));
  // Enter attaches, Shift+Enter starts a new line; an Enter that picks an input-method candidate (中文输入) does neither.
  $('text').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    $('textForm').requestSubmit();
  });
  $('textForm').addEventListener('submit', event => {
    event.preventDefault();
    const text = $('text').value.trim();
    if (!text || !call?.session?.ready || call.trialEnding) return;
    const path = audioPath(text);
    if (path) {
      $('text').value = '';
      return void openAudioPath(path);
    }
    if (!sendRespondingText(call, text)) return;
    const languageHint = localPreview() && typedReplyLanguage(call.plan, text);
    if (languageHint) call.session.sendToolResult(languageHint);
    const cap = addCaption('user', text);
    cap.el.classList.add('attached');
    cap.head.firstChild.textContent = tr('caption.youAttached');
    $('text').value = '';
    // Typed, a request as much as a spoken one: a game takes its next action for it.
    call.pasteTurn = call.lastSpokeAt = call.lastRequestAt = Date.now();
    toast(tr('text.attached'), 4500);
  });
  // Audio pasted or dropped on a call is a voice sample (pasteVoice); pasted text stays text for the box.
  document.addEventListener('paste', event => {
    if (!call) return;
    const file = audioFile(event.clipboardData?.files);
    const path = file ? undefined : audioPath(event.clipboardData?.getData('text/plain') ?? '');
    if (!file && !path) return;
    event.preventDefault();
    if (file) pasteVoice(file);
    else openAudioPath(path);
  });
  const filesDragged = event => Boolean(call) && [...(event.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragover', event => filesDragged(event) && event.preventDefault());
  document.addEventListener('drop', event => {
    if (!filesDragged(event)) return;
    event.preventDefault(); // a file dropped on a call never opens in place of the app
    const file = audioFile(event.dataTransfer.files);
    if (file) pasteVoice(file);
    else toast(tr('voice.dropAudioOnly'), 4500);
  });
  // iOS Safari has no vibration API: do not offer what cannot happen
  if (typeof navigator.vibrate !== 'function') $('vibrate').closest('.toggle-row').hidden = true;
  $('busyBack').addEventListener('click', () => endCall(tr('queue.cancelled')));
  $('busyCancel').addEventListener('click', () => endCall(tr('queue.cancelled')));
}

function resetTalking() {
  $('text').value = '';
  $('captions').replaceChildren();
  captionsFollow = true;
  renderCallScene();
  $('latestCaption').hidden = true;
  $('timer').textContent = formatTime(timedDemo ? TRIAL_MS : 0);
  $('statsLine').textContent = tr('stats.empty');
  $('statsLine').hidden = !detailsOn;
  $('netHint').hidden = true;
  setMuted(false);
}

function renderSceneTips() {
  const scene = call?.plan.target.help ? 'about' : call?.service?.kind ?? call?.plan.target.workspace?.name ?? 'normal';
  $('sceneTip').classList.toggle('scene-tip-centered', scene === 'normal');
  const guide = call && sceneTipsOn ? sceneGuide(scene, promptLanguageChoice(), Boolean(call.computer), call.plan.tone?.id) : undefined;
  showTips(guide?.tips, call, guide?.fixedTipCount);
}

/** The parts of the call view that follow its scene, drawn again when the call moves to another (switchScene). */
function renderCallScene() {
  // Workspace calls can submit text as a user turn. Service calls use their own scenario.
  const attachable = call?.sessionMode === 'delegation' && !call.service;
  $('textForm').hidden = !!call?.service;
  $('text').disabled = !attachable;
  $('attach').disabled = !attachable;
  $('text').placeholder = attachable ? tr('text.placeholder') : tr('text.unavailable');
  $('conversationLayout').dataset.mode = call?.sessionMode ?? 'qa';
  // A service call has no page to show: a shop behind the conversation sets the scene.
  $('conversationLayout').dataset.scene = call?.service ? 'service' : '';
  $('promptDetails').hidden = true;
  $('promptView').replaceChildren();
  // A workspace's page (or the temporary folder's, with a computer working in it) can fill the call area. A workspace
  // picked on its own starts there; a folder the backend builds in switches over when a page appears. Delegation off
  // keeps the page: a game or site runs on the page's own tools, and they need it open ("the page is not open").
  const target = call?.agent;
  const available = preview.show(target);
  $('previewToggle').hidden = !available;
  $('callTarget').textContent = call?.label ?? '';
  syncLiveToneSelect();
  renderSceneTips();
  previewOn = previewFull = false;
  selectPane($('callPreview'), 'preview', available ? preview : undefined, $('callTabs'));
  if (call) renderConfiguration($('callConfig'), call.plan.target);
  setPreviewMode(available && (target?.callProject || ['demo', 'local'].includes(call.plan.target.kind)));
}

/**
 * Preview mode: the page fills the call area beside the conversation (on its left). `full` hides the conversation: the
 * page takes the whole area, the model's line runs across its foot as subtitles, and the orb and the call's buttons
 * stay in a strip below it.
 */
function setPreviewMode(on, full = previewOn ? previewFull : autoHideConversation()) {
  previewOn = Boolean(on && call && preview.active);
  previewFull = previewOn && full;
  $('conversationLayout').dataset.preview = previewFull ? 'full' : previewOn ? 'on' : 'off';
  $('callPreview').hidden = !previewOn;
  $('callTabs').hidden = !previewOn;
  $('previewToggle').dataset.role = previewOn ? 'conversation' : 'preview';
  $('previewToggleLabel').textContent = !previewOn ? tr('preview.show') : previewFull ? tr('preview.showConversation')
    : tr('preview.hideConversation');
  requestAnimationFrame(() => updateOrb(true));
}

function setMuted(muted) {
  if (call?.trialEnding && !muted) return;
  call?.audio.setMuted(muted);
  $('mute').setAttribute('aria-pressed', String(muted));
  $('mute').setAttribute('aria-label', muted ? tr('mute.unmute') : tr('mute.mute'));
  $('muteLabel').textContent = muted ? tr('mute.muted') : tr('mute.label');
  if (call) updatePill(call);
}

function setPill(state, text) {
  const pill = $('pill');
  pill.hidden = !text;
  pill.dataset.state = state;
  $('pillText').textContent = text;
}

function updatePill(current) {
  updateOrb();
  if (!current.readyAt) return;
  const on = current.service ? ` · ${current.service.name}` : current.pageToolsOnly ? ` · ${tr('pill.pageTools')}`
    : current.agent && current.agent.kind !== 'server'
      ? ` · ${current.agentOffline ? tr('pill.agentOffline') : current.agentReconnecting ? tr('pill.agentReconnecting')
        : tr('pill.directing', {name: agentName(current.agent)})}`
    : '';
  // The preview orb already shows when someone is speaking. Keep the timer
  // steady through turn changes and reserve the label for actionable states.
  if (location.pathname.startsWith('/v1.1/')) {
    if (current.audio.muted) return setPill('muted', tr('pill.muted'));
    if (current.agentOffline || current.agentReconnecting) {
      return setPill('connecting', tr(current.agentOffline ? 'pill.agentOffline' : 'pill.agentReconnecting'));
    }
    return setPill('active', '');
  }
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
    if (current.openingAudio && current.session?.ready) releaseOpeningAudio(current, true);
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
  current.bot.rawText = '';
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
  current.trialLimit?.check();
  if (call !== current) return;
  const {session} = current;
  const now = Date.now();
  if (current.trialFarewellDoneAt && now - current.trialFarewellDoneAt >= 800 && !current.playback?.playing)
    return endCall('');
  if (current.readyAt) {
    const elapsed = now - current.readyAt;
    $('timer').textContent = formatTime(timedDemo ? Math.ceil(Math.max(0, TRIAL_MS - elapsed) / 1000) * 1000 : elapsed);
  }
  for (const card of current.tasks.values()) if (card.live) card.elapsed.textContent = formatTime(now - card.started);
  updateNavCall();
  updateOrb();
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

function showCompletedPreview(current, card) {
  if (call !== current || card.status !== 'done' || !card.previewed || card.previewForegrounded || !preview.active) return;
  card.previewForegrounded = true;
  selectPane($('callPreview'), 'preview', preview, $('callTabs'));
  setPreviewMode(true);
  if (view !== 'talking') show('talking');
}

/** Open the first page of a call project as soon as the preview service can serve it. */
async function watchCallProject(current, card, files) {
  if (current.agent?.callProject) return;
  const name = current.previewProject;
  const prefix = 'amphion-demo-workspaces/' + name + '/';
  const reported = (files ?? []).map(f => String(f.path ?? '')).find(path => /\.html?$/i.test(path));
  if (reported) card.previewEntry = reported.split(prefix).at(-1);
  if (card.previewWatch) return;
  const stillWatching = () => call === current && current.previewProject === name
    && current.plan.target.kind === 'plain' && !current.agent?.callProject;

  card.previewWatch = true;
  try {
    while (stillWatching()) {
      const wasLive = card.live;
      const result = await resolveCallPreview(name, card.previewEntry ?? '').catch(() => undefined);
      if (!stillWatching()) return;
      if (result?.ticket && result.entry) {
        const project = {name, title: 'Blank Project', source: 'call', kind: 'build', live: true,
          pages: [], tools: [], previewTicket: result.ticket};
        current.agent = {...current.agent, callProject: project};
        const open = () => {
          if (call !== current || current.plan.target.kind !== 'plain' || current.agent?.callProject !== project) return;
          if (preview.workspace !== project) preview.attach(project, result.entry);
          $('previewToggle').hidden = false;
          selectPane($('callPreview'), 'preview', preview, $('callTabs'));
          setPreviewMode(true, false);
        };
        open();
        card.previewed = true;
        showCompletedPreview(current, card);
        const reopen = node('button', 'task-more', tr('preview.show'));
        reopen.type = 'button';
        reopen.addEventListener('click', open);
        card.el.append(reopen);
        return;
      }
      if (!wasLive) return;
      // If the task completed during the request, check once more with its final files.
      if (card.live) await new Promise(resolve => setTimeout(resolve, 900));
    }
  } finally {
    card.previewWatch = false;
  }
}

function renderTask(current, t) {
  const summary = typeof t.summary === 'string' ? t.summary.trim() : '';
  const detailText = typeof t.detail === 'string' ? t.detail.trim() : '';
  // A final task update can carry a short summary beside the complete answer.
  const completedText = t.status === 'done' ? (detailText.length > summary.length ? detailText : summary) : '';
  if (t.presentation === 'dialogue' && t.status !== 'needs_confirm' && !completedText) return;
  // The backend's work is part of the conversation: a card in the same stream as the replies, live as it goes.
  const box = $('captions');
  let card = current.tasks.get(t.task_id);
  if (!card) {
    // Folded to its header (who, the title, how long it has been working); opened, the detail and the activity.
    const el = document.createElement('details');
    el.className = 'task cap-task';
    const who = document.createElement('div');
    who.className = 'cap-head task-who';
    who.append(icon('bot'), document.createTextNode(tr('task.backend', {name: agentName(current.agent) ?? tr('task.backendAgent')})));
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
      if (current.computer?.kind === 'local' ? cancelLocalTask(t.task_id) : current.session?.cancelTask(t.task_id)) {
        stop.disabled = true;
        stop.textContent = tr('task.stopping');
      }
    });
    const detail = document.createElement('div');
    detail.className = 'task-detail';
    const elapsed = document.createElement('span');
    elapsed.className = 'mono task-elapsed';
    head.append(badge, title, elapsed, stop);
    card = {el, badge, title, stop, detail, elapsed, started: Number(t.started_at) > 0 ? Number(t.started_at) * 1000 : Date.now()};
    // While it works, its latest note (else its latest step) under the header: the progress shows with the card
    // folded, through the long minutes an agent spends writing a big file.
    card.latest = node('div', 'task-latest');
    card.latest.hidden = true;
    disclosure.append(who, head, card.latest);
    card.copyResult = node('button', 'task-more', tr('task.copyResult'));
    card.copyResult.type = 'button';
    card.copyResult.hidden = true;
    card.copyResult.addEventListener('click', () => copy(card.result, tr('task.resultCopied')));
    el.append(disclosure, detail, ...attachActivity(card), card.copyResult);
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
  if (t.title) card.title.textContent = card.title.title = t.title; // the whole request on hover while it is cut
  if (typeof t.detail === 'string') card.detail.textContent = status === 'done' ? t.detail : t.detail.slice(0, 2000);
  renderActivity(card, completedText ? {...t, summary: completedText} : t);
  // a card with the computer's own conclusion shows that instead of the plain detail (usually the same text)
  card.detail.hidden = !card.detail.textContent || hasSummary(card);
  if (completedText) {
    card.result = completedText;
    card.copyResult.hidden = false;
    if (!card.resultShown) {
      card.resultShown = true;
      card.el.open = true;
      if (previewFull && !built && !autoHideConversation()) setPreviewMode(true, false);
    }
  }
  const live = status === 'running' || status === 'needs_confirm';
  // How long the backend has been at it: counting while it works (tickTasks), then the time it took.
  if (card.live && !live) card.finished = Date.now();
  card.live = live;
  if (live) card.latest.textContent = shortPaths(latestNote(t.summary) || t.steps?.at(-1)?.text || '') || card.latest.textContent;
  card.latest.hidden = !live || !card.latest.textContent;
  card.elapsed.textContent = formatTime((card.finished ?? Date.now()) - card.started);
  card.stop.hidden = !live;
  if (live && card.stop.textContent !== tr('task.stopping')) card.stop.disabled = false;
  // the computer moved on (approved elsewhere, timed out, stopped): drop a confirmation still on screen
  if (current.confirming?.task_id === t.task_id && status !== 'needs_confirm') closeSheet(null);
  scrollCaptions();
  // A page the backend just finished building: show it (once per task), with the orb in the corner.
  if (current.previewProject && !card.previewed && (live || status === 'done')) {
    void watchCallProject(current, card, t.files ?? card.activity.files);
  } else if ((live || status === 'done') && t.preview && current.localCall && current.plan.target.kind === 'plain' && !card.previewed) {
    const localCall = current.localCall;
    const open = () => {
      if (call !== current || current.localCall !== localCall || !preview.showCallProject(t.preview)) return false;
      $('previewToggle').hidden = false;
      selectPane($('callPreview'), 'preview', preview, $('callTabs'));
      setPreviewMode(true, false);
      return true;
    };
    if (open()) {
      current.agent = {...current.agent, callProject: preview.workspace};
      card.previewed = true;
      const reopen = node('button', 'task-more', tr('preview.show'));
      reopen.type = 'button';
      reopen.addEventListener('click', open);
      card.el.append(reopen);
    }
  } else if (status === 'done' && built && preview.active && preview.workspace.source !== 'call' && !card.previewed) {
    card.previewed = true;
    preview.refresh({reloadPage: true});
    setPreviewMode(true);
    toast(tr('preview.opened'));
  }
  showCompletedPreview(current, card);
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
const DONE_HERE_MS = 30_000; // how long after the page did something itself a hand-off of it counts as a repeat
// What a voice change said again names: a voice to speak in, a clip, a clone. Not voice as the way a page is used ("a
// game I can control by voice", "voice commands", "用声音控制"): 30 s after the call's voice went back to default, such
// a build request was dropped.
const DONE_HERE_TOPICS = {
  voice: /(?<!\bby |\bwith (?:my )?)(?<![a-z])voices?\b(?![\s-]*(?:control|command|input|recogni|activat|driven))|(?<!用)(?:声音|音色|嗓音)(?!控制|指令|命令|识别)|\bclon(?:e|ed|ing)\b|克隆/i,
};
const DONE_HERE_LONGEST = 200; // longer, a hand-off is a request of its own, not the same change said again

/** Whether a hand-off repeats what the page has just done itself (noteDoneHere): the same topic, moments later. */
function repeatsDoneHere(current, text) {
  const done = current.doneHere;
  const said = String(text ?? '');
  return Boolean(done && Date.now() - done.at < DONE_HERE_MS && said.length <= DONE_HERE_LONGEST
    && DONE_HERE_TOPICS[done.topic]?.test(said));
}

// A request about the assistant's own voice, which this page changes (change_setting, a pasted clip), not an agent:
// "change your voice", "let's change the voice", "clone my voice", "I want to give you a new voice". Not a page's own
// voice feature ("the voice commands", "the voice of the robot").
const NOT_ASSISTANT_VOICE = String.raw`(?!\s*(?:command|control|tool|input|recogni|of\b|(?:in|for) (?:the|this|my)\b))`;
const VOICE_REQUEST = new RegExp(String.raw`\b(?:chang|switch|swap|clon)\w*\b[^.?!]{0,30}\b(?:your|the|this|that|my|a new|another) voice\b`
  + NOT_ASSISTANT_VOICE + String.raw`|\b(?:your|the) voice\b` + NOT_ASSISTANT_VOICE + String.raw`[^.?!]{0,20}\b(?:chang|switch)\w*`
  + String.raw`|\bgive you\b[^.?!]{0,15}\b(?:a new|another|a different|my|this|that|his|her|their) voice\b` + NOT_ASSISTANT_VOICE
  + String.raw`|\byour new voice\b` + NOT_ASSISTANT_VOICE
  + '|换.{0,6}(?:你的)?(?:声音|音色)|你的(?:声音|音色)|(?:克隆|复刻).{0,6}(?:声音|音色)|给你.{0,4}(?:新|另).{0,3}(?:声音|音色)', 'i');

/**
 * Whether a hand-off is only texts the page sent as notes, with nothing else in it: named ([paste #n] of a note) or
 * copied out in full (the pasted-audio note came back word for word, and the agent answered "nothing to act on").
 */
function onlyNotes(text, texts) {
  let rest = text.replace(/\[(?:paste|user text) #(\d+)\]/gi, (ref, n) => (texts[n - 1]?.note ? '' : ref));
  for (const item of texts) if (item.note && item.text) rest = rest.split(item.text).join('');
  return rest !== text && !rest.trim();
}

function noteDoneHere(current, topic) {
  current.doneHere = {topic, at: Date.now()};
}

// Text and audio for one reply can straddle the tool frame. Capture the boundary when the call
// arrives, before the next reply can enter the decoder. A tool-only reply has no speech to wait for.
function trackToolSpeech(audio, afterAudio) {
  let speaking = false;
  const waiting = new Set();
  function finish() {
    speaking = false;
    if (!waiting.size) return;
    // A barge-in discards outstanding Opus callbacks. Its flush calls finish again for any
    // unfinished markers, now after the cut. Never make a pending action wait for another turn.
    const ready = [...waiting];
    afterAudio(() => {
      const pending = ready.filter(resolve => waiting.delete(resolve));
      if (pending.length) audio.whenPlayed().then(() => pending.forEach(resolve => resolve()));
    });
  }
  return {
    start() { speaking = true; },
    finish,
    wait() {
      if (!audio.playback) return;
      return new Promise(resolve => {
        waiting.add(resolve);
        if (!speaking) finish();
      });
    },
  };
}

// A preview command may be one step of a longer request. Distinct model frames can legitimately
// contain identical arguments. Serialize the page operations so each one sees the last one's result.
function dispatchClientTool(current, session, frame) {
  const name = frame.name;
  const previewAction = methods.local && !publicDemo && (
    (name === 'delegate' && current.computer?.kind === 'local' && current.computer.host === 'dsh')
    || name === 'read_help' || name === 'grep_docs' || name === 'get_settings' || name === 'open_view'
    || PAGE_TOOL_NAMES.has(name) || isBrowsingTool(current.agent, name)
    || (['voice-cloning', 'robot-yard'].includes(current.agent?.workspace)
      && current.tools?.some(tool => tool.name === name)));
  const audition = name === 'use_voice' && current.auditions;
  // A failed restore can be retried immediately. Dedupe the frame, not different attempts at the same reset.
  const reset = name === 'change_setting' && current.agent?.workspace === 'voice-cloning'
    && frame.arguments?.name === 'voice' && frame.arguments.value === 'default' && Number.isInteger(frame.frame);
  const docs = name === 'grep_docs' && current.plan?.target?.help && Number.isInteger(frame.frame);
  if (!previewAction && !audition && !reset && !docs) return runClientTool(current, session, frame);
  if (current.previewQueue?.session !== session) {
    current.previewQueue = {session, seen: new Set(), tail: Promise.resolve(), first: true};
  }
  const queue = current.previewQueue;
  if (Number.isInteger(frame.frame)) {
    const id = JSON.stringify([frame.frame, name, frame.arguments]);
    if (queue.seen.has(id)) return queue.tail;
    queue.seen.add(id);
    if (queue.seen.size > 128) queue.seen.delete(queue.seen.values().next().value);
  }
  const turn = current.lastRequestAt;
  if (audition && audition.join(frame, turn)) return queue.tail;
  const played = queue.first || queue.turn !== current.lastRequestAt ? undefined : current.toolSpeech?.wait();
  queue.turn = current.lastRequestAt;
  queue.first = false;
  queue.tail = queue.tail.then(async () => {
    if (played) await played;
    if (call !== current || current.session !== session) return;
    if (audition) {
      return audition.run(frame, step => runClientTool(current, session, step, true), turn);
    }
    await runClientTool(current, session, frame, true);
  }).catch(error => {
    if (call === current && current.session === session) {
      session.sendToolResult(`result failed\n${error.message}`);
      toolCaption(frame, {state: 'failed', note: error.message});
    }
  });
  return queue.tail;
}

async function runClientTool(current, session, frame, previewAction = false) {
  if (current.switchTo) {
    toolCaption(frame, {state: 'skipped', note: tr('tool.switching')});
    return;
  }
  // The authenticated preview handles each DSH request once, including a new request with the
  // same wording. Exclude private paste notes from the payload using the normal paste-refs path.
  if (previewAction && frame.name === 'delegate' && current.computer?.host === 'dsh') {
    const request = String(frame.arguments?.text ?? '');
    const notes = (session.userTexts ?? []).map(item => item.opening ? {} : item);
    if (onlyNotes(request, notes)) {
      const error = 'result failed\nThe page supplied a status note without a task. Wait for a user request.';
      session.sendToolResult(error);
      toolCaption(frame, {state: 'failed', result: error, note: tr('tool.noteNotTask')});
      return;
    }
    return runLocalDelegate(current, session, frame, true);
  }
  // The page has just done it (the voice changed on a pasted clip or by change_setting), and the model hands the same
  // request off as well ("And change your voice please."): dropped with no result, so the model falls quiet. A hand-off
  // the gateway carries to a computer of the account is not the page's to drop.
  if (frame.name === 'delegate') {
    const text = String(frame.arguments?.text ?? '');
    // Not the agent's: the assistant's own voice (only this page changes it: a pasted clip, change_setting), and a
    // hand-off of nothing but the page's own notes (the pasted-audio note came back as "[paste #1]"). Each such
    // hand-off restarted a DSH build. Dropped with no result, so the model falls quiet.
    const skip = repeatsDoneHere(current, text) ? 'tool.doneHere' : VOICE_REQUEST.test(text) ? 'tool.voiceHere'
      : onlyNotes(text, session.userTexts ?? []) ? 'tool.noteNotTask' : '';
    if (skip) {
      toolCaption(frame, {state: 'skipped', note: tr(skip)});
      return;
    }
  }
  // The page's own tools first: a store's call has change_setting too, so the caller can move on by voice.
  if (frame.name === 'grep_docs' && current.plan.target.help && current.tools.some(t => t.name === 'grep_docs')) {
    const started = performance.now();
    const active = () => call === current && current.session === session;
    if (view !== 'help') show('help', {announceAbout: false});
    const result = await aboutDocs.search(frame.arguments?.query, {active, caption:docsCaption(current)});
    if (!active()) return;
    if (view === 'help') $('view-help').scrollIntoView({block: 'start', behavior: 'smooth'});
    if (result.spoken && session.ready) {
      session.sendJson({type:'input.text', role:'tool', text:'result done\n'+result.spoken, spoken:result.spoken});
    } else {
      session.sendToolResult(JSON.stringify(result));
    }
    toolCaption(frame, {state: result.ok ? 'done' : 'failed', result, ms: performance.now() - started});
    return;
  }
  if (current.appTools && APP_TOOL_NAMES.has(frame.name)) return runPageAppTool(current, session, frame, previewAction);
  if (current.service) return runServiceTool(current, session, frame);
  if (frame.name === 'delegate' && current.computer?.kind === 'local') return runLocalDelegate(current, session, frame);
  if (demoIsGame(current.agent) && (current.pageToolsOnly
    || demoSessionTools(current.agent).some(tool => tool.name === frame.name))) return runGameTool(current, session, frame);
  // A folder of the person's, or a page built on a call with its own tools.json: its page answers.
  if (workspaceRunsTools(current.agent) && !demoIsGame(current.agent)
    && demoSessionTools(current.agent).some(tool => tool.name === frame.name)) return runFolderTool(current, session, frame);
  if (frame.name === 'delegate' && !current.computer && !(current.pageToolsOnly && demoHasPageTools(current.agent))) {
    // A call with this page's tools but no backend: say so, so the model can tell the user how to turn it on.
    const text = `result failed\nDelegation is off for this call: no backend agent is attached.${switchHint(current)} Otherwise `
      + 'tell the user briefly that they can switch on Delegation ability in Chat (it needs a backend; Settings, Backend) for '
      + 'the next conversation.';
    session.sendToolResult(text);
    toolCaption(frame, {state: 'refused', result: text, note: tr('tool.noBackend')});
    return;
  }
  const showPage = demoReadOnly() && demoHasPageTools(current.agent) ? page => {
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
  const browsing = isBrowsingTool(current.agent, frame.name);
  if (!previewAction) {
    if (current.lastClientTool?.key === key && Date.now() - current.lastClientTool.at < 3000
        && !(browsing && current.lastSpokeAt > current.lastClientTool.at)) return;
    current.lastClientTool = {key, at: Date.now()};
    // The hosted demo still limits unsolicited page tours to one operation per voice turn.
    if ((browsing || PAGE_TOOL_NAMES.has(frame.name)) && current.clientToolAt && !((current.lastSpokeAt ?? 0) > current.clientToolAt)) {
      toolCaption(frame, {state: 'skipped', note: tr('tool.skipNotAsked')});
      return;
    }
  }
  const started = performance.now();
  if (browsing) {
    if (!previewOn) setPreviewMode(true);
    preview.showSources(false);
  }
  const result = await runDemoTool(current.agent, frame, current.heard ?? '', browsing ? preview.frame : null, showPage,
    direction => current === call && session === current.session && preview.active && preview.navigateHistory(direction),
    async screens => {
      if (screens === 1) await current.toolSpeech?.wait();
      return current === call && session === current.session && preview.active;
    })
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
async function runPageAppTool(current, session, frame, previewAction = false) {
  const readHelp = frame.name === 'read_help';
  // A gateway lookup has already sent the answer to the model. Only move the view.
  if (readHelp && session.readyInfo?.fourhz_about === 1 && frame.fourhz_answered === true) {
    if (HELP_TOPICS.includes(frame.arguments?.topic)) {
      appToolApi.showHelp(frame.arguments.topic);
      toolCaption(frame, {state: 'done', result: {ok: true, ...frame.arguments}});
    }
    return;
  }
  const inline = readHelp && session.readyInfo?.inline_read_help === true;
  const key = `${frame.name} ${JSON.stringify(frame.arguments ?? {})}`;
  if (!previewAction && !inline && current.lastClientTool?.key === key && Date.now() - current.lastClientTool.at < 3000) return;
  current.lastClientTool = {key, at: Date.now()};
  if ((current.lastSpokeAt ?? 0) > (current.appTurnAt ?? 0) || !current.appTurnAt) {
    current.appTurnAt = Date.now();
    current.appCalls = 0;
  }
  if (!previewAction && ++current.appCalls > APP_TOOLS_PER_REQUEST) {
    toolCaption(frame, {state: 'skipped', note: tr('tool.skipNotAsked')});
    return;
  }
  const started = performance.now();
  const caption = Date.now() - current.userSaidAt < 5000 ? current.lastUserText : '';
  const lang = aboutLanguage(caption, frame.arguments?.lang, current.promptLanguage);
  const request = readHelp ? {...frame, arguments: {...frame.arguments, lang}} : frame;
  let result;
  try {
    if (publicDemo && !publicNeedsAgent(current.plan.target) && frame.name === 'change_setting' && frame.arguments?.name === 'scene') {
      const entry = requestedScene(frame.arguments.value);
      if (entry && publicNeedsAgent(entry)) await preparePublicAgent();
      if (call !== current || current.session !== session || !session.ready) return;
    }
    result = runAppTool(request, appToolApi, {
      settingsLocked: publicDemo, canResetVoice: current.agent?.workspace === 'voice-cloning',
      language: lang,
    });
  } catch (error) {
    result = {ok: false, error: error.message};
  }
  if (call !== current || current.session !== session) return;
  if (result?.awaitPaste) return holdPasteResult(current, session, frame, result, started);
  if (result?.awaitVoice) return holdVoiceResult(current, session, frame, result, started);
  // A scene switch is answered by the switch: this conversation ends once its line is said (switchScene).
  if (!result?.switching) session.sendToolResult(JSON.stringify(result), readHelp ? {readHelpFrame: frame.frame} : undefined);
  toolCaption(request, {state: result?.ok === false ? 'failed' : 'done', result, ms: performance.now() - started});
}

const VOICE_CONFIRM_MS = 15_000; // a voice applies between replies: after the line being said, then confirmed

/**
 * change_setting voice on a call: the result goes to the model when the server confirms the new voice (session.updated),
 * not when it is asked for, so the model says it is done in that voice (it said "done" in the old one before). A refused
 * update (update.failed), or no confirmation in time, answers that it did not change.
 */
function holdVoiceResult(current, session, frame, result, started, pageClip) {
  const {awaitVoice, ...answer} = result;
  const reset = answer.voice === 'default' && (publicDemo || current.agent?.workspace === 'voice-cloning');
  const expectedVoice = reset ? 'default' : frame.name === 'use_voice' ? 'clone' : undefined;
  current.voiceWait?.settle(false);
  let finish;
  const confirmed = new Promise(resolve => { finish = resolve; });
  const wait = {expectedVoice, pageClip, settle(ok, error) {
    if (current.voiceWait !== wait) return;
    clearTimeout(wait.timer);
    // Timeout or replacement ends our wait, but a server may still apply this clip. An explicit refusal is final.
    if (pageClip && !ok && error === undefined) session.unconfirmedClips = (session.unconfirmedClips ?? 0) + 1;
    current.voiceWait = undefined;
    finish(ok);
    if (ok && expectedVoice === 'default') {
      Object.assign(current, {voice: VOICES[0].id, callClone: undefined, cloneSent: undefined, cloneName: undefined});
      noteDoneHere(current, 'voice');
    }
    const reply = ok ? {...answer, note: current.auditions?.noteFor(frame) ?? 'changed: this reply is in the new voice'}
      : {ok: false, error: error || 'the voice server did not confirm the change'};
    if (call === current && current.session === session) session.sendToolResult(JSON.stringify(reply));
    toolCaption(frame, {state: ok ? 'done' : 'failed', result: reply, ms: performance.now() - started});
  }};
  wait.timer = setTimeout(() => wait.settle(false), VOICE_CONFIRM_MS);
  current.voiceWait = wait;
  return confirmed;
}

const PASTE_WAIT_MS = 30_000; // change_setting clone asked before the paste: how long its answer waits for the clip

/**
 * change_setting clone on a call before the user pastes the clip ("I will send you an audio file"): the answer waits
 * for the paste, which switches the voice by itself (pasteVoice), then for the server's confirmation (holdVoiceResult),
 * so the model says it is done in the new voice. No paste in time answers that nothing changed.
 */
function holdPasteResult(current, session, frame, result, started) {
  const {awaitPaste, ...answer} = result;
  current.pasteWait?.end();
  const wait = {
    /** Stops waiting; whether this call's conversation can still take the answer. */
    end() {
      if (current.pasteWait !== wait) return false;
      clearTimeout(wait.timer);
      current.pasteWait = undefined;
      return call === current && current.session === session;
    },
    settle(reply) {
      if (!wait.end()) return;
      session.sendToolResult(JSON.stringify(reply));
      toolCaption(frame, {state: reply.ok === false ? 'failed' : 'done', result: reply, ms: performance.now() - started});
    },
    pasted() {
      if (wait.end()) holdVoiceResult(current, session, frame, {...answer, awaitVoice: true}, started);
    },
  };
  wait.timer = setTimeout(() => wait.settle({ok: false,
    error: 'nothing changed: no clip was pasted. A clip the user pastes changes the voice by itself'}), PASTE_WAIT_MS);
  current.pasteWait = wait;
}

/**
 * The local agent (local-agents.mjs) starts or steers work using the request text.
 * A model-generated kind never triggers the task card's Stop action.
 */
async function runLocalDelegate(current, session, frame, ordered = false) {
  const {text, kind} = frame.arguments ?? {};
  const request = typeof text === 'string' ? text.trim() : '';
  if (!request || (kind !== undefined && !['task', 'interrupt', 'cancel'].includes(kind))) {
    const error = 'result failed\nA delegation needs a nonempty text and a valid task kind.';
    session.sendToolResult(error);
    toolCaption(frame, {state: 'failed', result: error});
    return;
  }
  // "Are you still there?" while a task runs is a question for the model, not a new instruction for the agent.
  if (current.localLive && isCheckIn(request)) {
    session.sendToolResult(progressReply(current.localStep, current.localNote));
    toolCaption(frame, {state: 'answered', note: tr('tool.stillRunning')});
    return;
  }
  // Ordered tools are distinct model frames, including deliberate repeated actions.
  if (!ordered && current.lastDelegate?.text === request && Date.now() - current.lastDelegate.at < 5000) return;
  current.lastDelegate = {text: request, at: Date.now()};
  try {
    // The agent cannot see the call: the texts the user typed or pasted go with the task (paste-refs.js).
    const texts = session.userTexts ?? [];
    const delivered = new Set(current.deliveredTexts);
    const task = withUserTexts(request, texts, delivered);
    const turn = current.pasteTurn;
    const last = texts.at(-1);
    const copy = ordered && turn && turn === current.lastSpokeAt && (!kind || kind === 'task') && last && !last.note
      && (request === last.text.trim()
        || request.toLowerCase() === `[paste #${texts.length}]` || request.toLowerCase() === `[user text #${texts.length}]`);
    const accepted = await controlApi.call('POST', `/control/agents/${current.computer.host}/tasks`,
      {call: current.localCall, text: task, workspace: current.computer.workspace});
    if (call !== current || current.session !== session) return;
    const sent = current.deliveredTexts ??= new Set();
    for (const n of delivered) sent.add(n);
    if (copy && accepted?.task_id != null && !accepted.steered) {
      (current.pasteTasks ??= new Map()).set(accepted.task_id, {turn, paste: last.text});
    }
    toolCaption(frame, {state: 'delegated'});
    followLocalTasks(current);
  } catch (error) {
    if (call !== current || current.session !== session) return;
    session.sendToolResult(`result failed\n${error.message}`);
    toolCaption(frame, {state: 'failed', note: error.message});
  }
}

/** While the call lasts: the cards of its tasks on this computer as they change, and each end to the model. */
async function followLocalTasks(current) {
  const id = current.localCall;
  if (current.localFollowing === id) return;
  current.localFollowing = id;
  let after = 0;
  const ticker = setInterval(() => {
    deliverHeldResults(current);
    tellLocalProgress(current);
  }, 500);
  // A scene switch starts a new call there (swapScene): this one's records stop at the switch.
  while (call === current && current.localCall === id) {
    const data = await controlApi.call('GET', `/control/agents/events?call=${encodeURIComponent(id)}&after=${after}`)
      .catch(() => undefined);
    if (call !== current || current.localCall !== id) break;
    if (!data) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      continue;
    }
    // DSH answers a request beside a running task as a task of its own (local-agents.mjs): each has its card and its
    // result, and a check-in hears about the earliest one still running (the build the others came beside).
    const tasks = current.localTasks ??= new Map();
    for (const record of data.events) {
      if (record.type === 'task.update') {
        renderTask(current, record);
        const task = tasks.get(record.task_id) ?? {since: Date.now(), told: 0};
        tasks.set(record.task_id, {...task, title: record.title ?? task.title, live: !task.resultSeen && record.status === 'running',
          step: record.steps?.at(-1)?.text ?? task.step, note: record.status === 'running' ? latestNote(record.summary) : ''});
      } else if (record.type === 'task.result') {
        const task = finishLocalTask(tasks, record.task_id);
        if (!task) continue;
        const source = current.pasteTasks?.get(record.task_id);
        current.pasteTasks?.delete(record.task_id);
        const copy = source && record.status === 'done' ? {...source, result: record.text?.replace(/^result done\n/, '')} : {};
        (current.heldResults ??= []).push({...copy, text: namedResult(record.text, task.title, tasks.size > 1), at: Date.now()});
        deliverHeldResults(current);
      }
      const running = [...tasks.values()].find(task => task.live);
      current.localLive = Boolean(running);
      current.localStep = running?.step ?? current.localStep;
      current.localNote = running?.note ?? '';
    }
    after = data.next ?? after;
  }
  clearInterval(ticker);
  if (current.localFollowing === id) current.localFollowing = undefined;
}

const PROGRESS_FIRST_MS = 15_000;
const PROGRESS_EVERY_MS = 30_000;
const PROGRESS_MAX = 2;
const PROGRESS_GAP_MS = 15_000; // between two progress lines, whichever tasks they are about
const RESULT_HOLD_MS = 15_000; // a result waits at most this long for a quiet moment

/**
 * Whether the call is quiet enough for news from the agent: nobody speaking, nothing playing, no page tool just used.
 * A result told over the user's next request (a game move) was answered with the move and then never read
 * (2026-12-04 22:26: the stock-market answer).
 */
function quietForNews(current, now = Date.now()) {
  // The user's last words wait for the model first: news sent right after them was answered instead of them
  // (2026-12-04 22:34: "How's the stock market today" got "Still working on ..." twice and was never handed off).
  // The final caption lags the speech: a reply begun up to 1.5 s before it answers it.
  const unanswered = (current.userSaidAt ?? 0) - 1500 > (current.modelTurnAt ?? 0) && now - current.userSaidAt < 8000;
  return !unanswered && !current.replyOpen && !current.playback?.playing && now - (current.lastVoiceAt ?? 0) >= 1500
    && now - (current.toolCallAt ?? 0) >= 2000;
}

// A local task may finish after the voice has already summarized the very same paste.
// Keep the complete result card and all tool executions. Only avoid a second readout
// of a successful paraphrase. New numbers, links, failures and later turns always speak.
function pasteEcho(current, held) {
  const last = current.previousAnswer;
  if (!held.paste || !last || last.session !== current.session || current.replyOpen
      || last.turn !== held.turn || current.lastSpokeAt !== held.turn) return false;
  const {paste, result} = held;
  if (!result || /https?:|\n\s*\x60\x60\x60|[=@/]|\b(?:failed|error|cannot|incorrect|correction)\b|失败|更正|有误|纠正|不对|出错/i.test(result)) return false;
  const clean = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const reply = clean(last.text);
  const line = clean(result);
  if (reply.length < 25 || line.length < 25) return false;
  if (reply.includes(line)) return true;
  const negatives = s => s.match(/不(?!过|用)|没|无|未|(?:\b(?:never|no|not|cannot)\b)|n’t/gi)?.length ?? 0;
  if (negatives(result) !== negatives(paste)) return false;
  const numbers = s => s.match(/[-+]?\d+(?:[.,]\d+)?/g) ?? [];
  const known = new Set(numbers(paste));
  if (numbers(result).some(n => !known.has(n))) return false;
  const pairs = s => new Set(Array.from({length: s.length - 1}, (_, i) => s.slice(i, i + 2)));
  const source = pairs(clean(paste));
  const spoken = pairs(reply);
  const summary = [...pairs(line)];
  const shared = summary.filter(pair => source.has(pair));
  return shared.length >= 14 && shared.length >= .6 * summary.length
    && shared.filter(pair => spoken.has(pair)).length >= .5 * shared.length;
}

/** Task results held for a quiet moment, one at a time; one held past RESULT_HOLD_MS goes as soon as nothing plays. */
function deliverHeldResults(current) {
  const next = current.heldResults?.[0];
  if (!next || call !== current || !current.session) return;
  const now = Date.now();
  const overdue = now - next.at >= RESULT_HOLD_MS && !current.playback?.playing;
  if (!quietForNews(current, now) && !overdue) return;
  if (!pasteEcho(current, next) && !current.session.sendToolResult(next.text)) return;
  current.heldResults.shift();
  current.progressAt = now; // no progress line right on top of a result
}

/**
 * While a task on this computer runs, the model hears now and then what the agent is doing (a progress event, as the
 * contract's backend sends), so the call is not silent through a long build: the agent's latest note, else its latest
 * step, once something new has happened, never over the user or a reply.
 */
function tellLocalProgress(current) {
  if (call !== current || !current.session) return;
  const now = Date.now();
  if (!quietForNews(current, now) || current.heldResults?.length) return;
  if (now - (current.progressAt ?? 0) < PROGRESS_GAP_MS) return;
  const live = [...(current.localTasks?.values() ?? [])].filter(entry => entry.live);
  // The task that has waited longest for news, of those with something new to tell.
  const task = live.map(entry => ({entry, line: entry.note || (entry.step ? shortPaths(entry.step) : '')}))
    .filter(({entry, line}) => line && line !== entry.toldLine && entry.told < PROGRESS_MAX
      && now - entry.since >= PROGRESS_FIRST_MS && now - (entry.toldAt ?? 0) >= PROGRESS_EVERY_MS)
    .sort((a, b) => (a.entry.toldAt ?? a.entry.since) - (b.entry.toldAt ?? b.entry.since))[0];
  if (!task) return;
  const {entry, line} = task;
  Object.assign(entry, {told: entry.told + 1, toldAt: now, toldLine: line});
  current.progressAt = now;
  const which = live.length > 1 && entry.title ? ` on the request "${entry.title}"` : '';
  current.session.sendToolResult('progress\nThe task is still running; there is no result yet. Tell the user in one short '
    + `sentence what the agent${which} is doing now: ${line}\nDo not say it is done and do not give a result.`);
}

/** A task's result, with the request it answers when the call has more than one, so the model reads it as that one's. */
function namedResult(text, title, several) {
  if (!several || !title) return text;
  const [head, ...body] = String(text).split('\n');
  return [head, `Request: ${title}`, ...body].join('\n');
}

const CHECK_IN = new RegExp('^(?:hello|hi|hey|uh|um|嗯|呃|喂)*(?:areyou(?:still)?(?:there|here|working|searching|onit)|imstill(?:there|here)|'
  + 'anyupdates?|isit(?:ready|done)(?:yet)?|howsitgoing|howisitgoing|stillworking|你?还在吗|在吗|你?还在(?:查|处理|做|搜索)吗|'
  + '查到了吗|好了没|好了吗|做好了吗|完成了吗|有结果了吗|还没结果吗|进度怎么样|进展如何|还要多久|还需要多久|要等多久)(?:了|呢|啊|呀)*$', 'u');

// A question whether the work is done, in a sentence ("please check again whether the voice game is ready").
const CHECK_IN_ASKED = /^\W*(?:(?:uh|um|so|okay|ok|and|please|can you|could you)\W+)*(?:(?:check|see)\b.{0,20}\b(?:whether|if)\b.{0,50}\b(?:ready|done|finished|working)\b|is (?:it|the [\w ]{1,30}) (?:ready|done|finished)\b)|(?:好了没|好了吗|做好了吗|完成了吗|准备好了吗)/i;

/** A check-in on a running task ("Are you still there?", "进度怎么样", "check whether it is ready"), not something to do. */
function isCheckIn(text) {
  const said = String(text);
  return CHECK_IN.test(said.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')) || (said.length < 120 && CHECK_IN_ASKED.test(said));
}

/** The agent's last line so far: the one-sentence note it writes before each main step (local-agents.mjs asks for it). */
function latestNote(summary) {
  const line = String(summary ?? '').trim().split('\n').filter(Boolean).at(-1) ?? '';
  return line.length > 200 ? `…${line.slice(-200)}` : line;
}

/** A step as one line: file paths by their names ("Write /Users/…/blank/index.html" is "Write index.html"). */
function shortPaths(text) {
  return String(text).replace(/(?:\/[^\s/]+)+\/([^\s/]+)/g, '$1');
}

/** What the model hears for a check-in while a task on this computer runs: the latest step and the agent's latest note. */
function progressReply(step, note) {
  return 'progress\nThe task is still running; there is no result yet.' + (step ? `\nLatest step: ${step}` : '')
    + (note ? `\nThe agent's latest note: ${note}` : '')
    + '\nAnswer the user about its progress briefly; do not hand it over again or say it is done.';
}

/** The card's Stop action for a task on this computer. */
function cancelLocalTask(taskId) {
  controlApi.call('POST', `/control/agents/tasks/${encodeURIComponent(taskId)}/cancel`, {}).catch(() => undefined);
  return true;
}

/** A tool of a folder the person added: its page in the preview answers it (amphion.tool messages). */
async function runFolderTool(current, session, frame) {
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
  if (!previewOn) setPreviewMode(true); // the page has to be open to answer
  const result = await runDemoTool(current.agent, frame, current.heard ?? '', preview.frame)
    .catch(error => ({ok: false, error: error.message}));
  if (call !== current || current.session !== session) return;
  session.sendToolResult(JSON.stringify(result ?? {ok: false, error: 'not one of the page tools'}));
  toolCaption(frame, {state: result?.ok === false ? 'failed' : 'done', result, ms: performance.now() - started,
    note: tr('tool.folderPage')});
}

/**
 * The page in this call's preview wrote, changed or lost its tools.json (the computer built a game on the call): the
 * call takes the page's tools without hanging up (session.update: the server goes on with a prompt that has them,
 * at a quiet moment), where the server can; session.updated then says so. Otherwise the next call starts with them.
 */
function pageToolsChanged(workspace) {
  const current = call;
  if (!current?.session || current.service || demoWorkspace(current.agent) !== workspace) return;
  // Names the app's own tools already use would be refused with the whole update.
  const own = demoSessionTools(current.agent).filter(tool => !APP_TOOL_NAMES.has(tool.name));
  // Keep the exact app tools and restrictions negotiated at startup, including read_help.
  const tools = [...own, ...current.tools.filter(tool => APP_TOOL_NAMES.has(tool.name))];
  if (current.session.update({tools, withoutTools: current.plan.withoutTools})) current.tools = tools;
  else if (own.length) addCaption('system', tr('caption.toolsNextCall', {names: own.map(tool => tool.name).join(tr('list.separator'))}));
}

const AUDIO_FILE = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|webm)$/i;

/** The first audio file among pasted or dropped files. */
function audioFile(files) {
  return [...(files ?? [])].find(file => file.type.startsWith('audio/') || AUDIO_FILE.test(file.name));
}

/**
 * An audio file named by its path or its name alone, pasted or typed (Finder's Copy as Pathname, a terminal; a browser
 * that pastes a copied file as its name): {path, name}, else undefined.
 */
function audioPath(text) {
  let path = text.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (/^file:\/\//i.test(path)) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      return undefined;
    }
  }
  const name = path.split(/[\\/]/).pop();
  if (/[\n\r]/.test(path) || !AUDIO_FILE.test(name)) return undefined;
  if (/^(\/|~\/|[A-Za-z]:\\)/.test(path)) return {path, name};
  return /^[^\s\\/]+$/.test(path) ? {path: undefined, name} : undefined; // a name alone, not a sentence ending in one
}

/**
 * The voice sample is that file. serve.mjs on this computer reads it for the page (Local setup token); a hosted page
 * cannot open a file by its path, so its line offers the file picker, one click from the clip.
 */
async function openAudioPath({path, name}) {
  if (path && methods.local && controlOk) {
    try {
      const {data, type} = await new ControlApi(controlToken).call('POST', '/control/audio-file', {path});
      return void pasteVoice(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, {type}));
    } catch (error) {
      toast(tr('voice.pasteFailed', {message: error.message}), 4500);
      return;
    }
  }
  const cap = addCaption('user', tr('voice.pathOnly', {name}));
  cap.el.classList.add('attached');
  const pick = node('button', 'pill-btn', tr('voice.chooseFile'));
  pick.type = 'button';
  pick.addEventListener('click', () => {
    const input = Object.assign(document.createElement('input'), {type: 'file', accept: 'audio/*'});
    input.addEventListener('change', () => input.files?.[0] && pasteVoice(input.files[0]));
    input.click();
  });
  cap.el.append(pick);
  scrollCaptions();
}

/**
 * Audio pasted or dropped on a call: a voice sample (声音克隆), switched to at once where the server can (from the next
 * reply), and the model told that its voice changed. Left to the model, H20's model was unreliable: told nothing it
 * never switched, told of the clip it sometimes switched unasked and sometimes only said it had. change_setting voice
 * clone on the voice already in use changes nothing.
 */
async function pasteVoice(file) {
  if (publicDemo) return;
  const current = call;
  if (!current?.session?.ready) return;
  let sample;
  try {
    sample = await prepareSample(file, 'upload');
  } catch (error) {
    toast(tr('voice.pasteFailed', {message: error.message}), 4500);
    return;
  }
  if (call !== current) return;
  current.pastedAt = Date.now();
  // The clip of the voice already in use (pasted again, or the saved one): nothing to switch, nothing to tell the model,
  // which took such a note for a new request and handed it off.
  if (current.voice === 'clone' && current.cloneSent?.pcm === sample.pcm) {
    addCaption('system', tr('caption.voiceAlready'));
    current.pasteWait?.settle({ok: true, voice: 'clone'});
    return;
  }
  current.pastedVoice = sample;
  const name = file.name || tr('voice.pastedName');
  const cap = addCaption('user', tr('caption.pastedAudio', {name, seconds: sample.seconds}));
  cap.head.firstChild.textContent = tr('caption.youPastedAudio');
  cap.el.classList.add('attached');
  useClone(sample);
  selectVoice('clone'); // the voice from now on, as one chosen in Settings or by voice: the next calls keep it
  if (!current.session.update({voiceSample: sample.pcm})) {
    toast(tr('voice.pasteNextCall'), 6000);
    current.pasteWait?.settle({ok: false, error: 'this server cannot change the voice during a call: the next call speaks in the pasted clip'});
    return;
  }
  Object.assign(current, {voice: 'clone', cloneSent: sample, callClone: sample, cloneName: undefined});
  noteDoneHere(current, 'voice');
  current.pasteWait?.pasted();
  // Read, not answered: the user's own words ("…用他的音色说话") get the one reply.
  if (current.sessionMode === 'delegation') current.session.sendText(tr('voice.pastedNote', {name, seconds: sample.seconds}), {respond: false});
}

/** A pasted sample becomes the 声音克隆 sample, as one uploaded in Settings would. */
function useClone(sample) {
  clone = sample;
  saveClone(clone);
  renderClone();
}

/** The call on now, as get_settings reports it: its scene (or plain) and whether it can delegate. */
function callDescription(current) {
  const scene = current.service ? `service call to ${current.service.name}` : current.plan.target.workspace?.title ?? 'plain call';
  return `${scene}, ${current.computer ? 'delegating to the backend' : 'no delegation'}`;
}

/** A scene's title as the voice model should say it: the 4Hz site is "Four Hertz" aloud (as "FourHz" it was misread). */
function spokenTitle(workspace) {
  return workspace.name === 'fourhz' ? 'Four Hertz, fourhz.ai' : workspace.title;
}

/** The scenes a call can go to, as change_setting and guessScene know them: {name, title, kind, workspace?}. */
function sceneEntries() {
  const holdsCall = w => !methods.local || w.live || demoHasPageTools({workspace: w.name});
  return [{name: 'plain', title: tr('demo.plainCall'), kind: 'plain'},
    {name: 'about', title: sceneGuide('about', promptLanguageChoice()).title, kind: 'about', help: true},
    ...(demoReadOnly() ? demoWorkspaces().filter(holdsCall) : []).map(w => ({name: w.name, title: w.title, kind: w.kind, workspace: w})),
    ...localWorkspaces().map(w => ({name: w.name, title: w.title, kind: 'local', workspace: w})),
    ...(serviceStores(serviceLanguage()).length ? [{name: 'service_call', title: tr('ws.serviceTitle'), kind: 'service'}] : [])];
}

/**
 * What change_setting accepts, for the tool's description: each scene by name, with its title where that differs (people
 * say "4Hz" or "服务电话", not fourhz or service_call). On this computer a starter that holds no call is left out (the
 * blank project is a read-only preview here, with no tools), so "a new project" goes to a folder of the user's.
 */
function appToolChoices(agent) {
  // Each scene with its title where that differs, and what kind it is, so "the company website" finds the site.
  const named = (name, title, kind) => {
    const words = [title && title.toLowerCase() !== name.toLowerCase() ? title : '', kind].filter(Boolean);
    return words.length ? `${name} (${words.join(', ')})` : name;
  };
  const kinds = {site: 'website', game: 'game', build: 'new project', local: 'folder'};
  const holdsCall = w => !methods.local || w.live || demoHasPageTools({workspace: w.name});
  const scenes = [named('plain', tr('demo.plainCall')), named('about', sceneGuide('about', promptLanguageChoice()).title),
    ...(demoReadOnly() ? demoWorkspaces().filter(holdsCall).map(w => named(w.name,
      w.name === 'fourhz' ? FOURHZ_SCENE_ALIASES.join(', ') : spokenTitle(w), kinds[w.kind])) : []),
    ...localWorkspaces().map(w => named(w.name, w.title, kinds.local)),
    ...(serviceStores('en').length + serviceStores('zh').length
      ? [named('service_call', tr('ws.serviceTitle'), 'phone call to a store')] : [])];
  // The talker's own voice is default to the model; clone always (audio pasted on the call makes one).
  return {voices: [...VOICES.map(v => v.id), 'clone'], scenes, settingsLocked: publicDemo,
    canResetVoice: agent?.workspace === 'voice-cloning'};
}

function requestedScene(value) {
  const said = sceneName(value);
  const is = id => Boolean(id) && id.toLowerCase() === said.toLowerCase();
  const scenes = sceneEntries();
  return scenes.find(scene => is(scene.name) || is(scene.title)) ?? guessScene(said, scenes);
}

const onOff = value => (value ? 'on' : 'off');

/** The app as the page tools see it (app-tools.js runAppTool). */
const appToolApi = {
  open(target, section) {
    if (target === 'chat') goChat();
    else if (target === 'workspace') show('workspace');
    else if (target === 'settings') openTokens(section);
    else if (target === 'help') openHelp(undefined, false);
  },
  settings() {
    const agent = selectedAgent();
    return {
      // No voice: the model need not know which voice it speaks in (told it was a clone, it claimed changes).
      interface_language: language === 'zh-CN' ? 'zh' : 'en',
      scene: sceneLabel(),
      delegation: onOff(mode === 'delegation'),
      backend: !backendReady() ? 'none connected' : mode !== 'delegation' ? 'available'
        : execution === 'server' ? 'server agent' : agent ? `${agent.name} (${agentState(agent).text})` : 'no computer chosen',
      live_captions: onOff(liveCaptionsOn),
      connection_details: onOff(detailsOn),
      front_end_model: 'AmphionLive-1.0',
      preview: call && preview.active ? previewFull ? 'page only' : onOff(previewOn) : 'no page',
      in_call: Boolean(call),
      // The scene and delegation above are the next conversation's; this one runs as it started.
      ...(call ? {this_call: callDescription(call)} : {}),
    };
  },
  change(name, value) {
    const resetsVoice = call?.agent?.workspace === 'voice-cloning' && name === 'voice' && value === 'default';
    // A preset belongs to this call. Keep it active until the server confirms a reset.
    if (resetsVoice) {
      if (call.voice === DEFAULT_VOICE && !call.voiceWait?.pageClip && !call.session?.unconfirmedClips) return {value: 'default'};
      if (!call.session?.update({voice: 'default'})) return {error: 'this voice server cannot change the voice during a call'};
      return {awaitVoice: true, value: 'default'};
    }
    if (publicDemo && name !== 'scene') return {error: 'this demo’s settings are managed by the site'};
    const next = call ? tr('tool.nextCall') : undefined;
    if (name === 'voice') {
      const id = VOICES.find(v => v.id === value || v.label.toLowerCase().includes(value.toLowerCase()))?.id
        ?? (value === 'clone' || pastedVoiceName(value) ? 'clone' : undefined);
      if (!id) return {error: `unknown voice; one of ${appToolChoices().voices.join(', ')}`};
      // On a call, the clone is a clip the user pastes on it, and a paste switches by itself (pasteVoice). Asked before
      // the paste ("I will send you an audio file"), the answer waits for it (holdPasteResult): answered at once, the
      // model said the voice from the user's audio was on, in a clone saved from an earlier call. Just after a paste, it
      // is the voice in use; a clip pasted earlier on this call can be switched back to. The answers never say which
      // voice the call speaks in: the model need not know, and "already" made it claim a change.
      if (id === 'clone' && call) {
        if (call.voice === 'clone' && Date.now() - (call.pastedAt ?? -Infinity) < DONE_HERE_MS) return {value: 'clone'};
        if (call.voice === 'clone' || !call.pastedVoice) return {awaitPaste: true, value: 'clone'};
      }
      const sample = id !== 'clone' ? undefined : call ? call.pastedVoice : clone;
      if (id === 'clone' && !sample) {
        return {error: 'no voice sample yet: the user can paste an audio clip of the voice here, or record one in Settings, Voice front end'};
      }
      // Already this call's voice: nothing to change, and nothing to tell.
      if (call && call.voice === id) return {value: id};
      // On a call the voice changes now where the server can (from the next reply); otherwise from the next call.
      const now = call?.session?.update(sample ? {voiceSample: sample.pcm} : {voice: id});
      if (sample) useClone(sample);
      selectVoice(id);
      if (!now) return {note: next, value: id};
      Object.assign(call, {voice: id, cloneSent: sample, ...(sample ? {callClone: sample} : {}), cloneName: undefined});
      noteDoneHere(call, 'voice');
      // Answered once the server confirms the change (holdVoiceResult), so "done" is said in the new voice.
      return {awaitVoice: true, value: id};
    }
    if (name === 'scene') {
      const entry = requestedScene(value);
      if (!entry) return {error: `unknown scene; one of ${appToolChoices().scenes.join(', ')}`};
      // "Build me a game" in a build scene is work for the backend, not a trip to a game scene the words happen to match.
      if (unaskedSwitch(call, entry)) return {error: 'the user did not ask to change scene: what they asked for here (build, '
        + 'add or change something) is work for the backend: hand their request to it with delegate, in their words, and '
        + 'stay in this scene'};
      const scene = entry.name;
      const before = sceneChoice();
      if (entry.kind === 'plain') pickScene();
      else if (entry.kind === 'about') pickScene(ABOUT_SCENE);
      else if (entry.kind === 'service') {
        pickScene();
        pref.set(PREFS.serviceTab, '1');
        drawStore(pref.get(PREFS.serviceStore)); // another store than the last one, also from a store's call
      } else pickScene(entry.workspace.name);
      renderWorkspacePage();
      // On a call the scene changes now: the call goes on there (switchScene).
      return call ? {...switchScene(call, before), value: scene} : {value: scene};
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
    return {error: 'unknown setting'};
  },
  showHelp(topic) {
    openHelp(topic);
  },
  /** The scenes on the Scenes page, as read_help(scenes) lists them; `scene` is what change_setting takes. */
  scenes() {
    const scene = (id, title, about) => ({scene: id, title, about: about || ''});
    const stores = serviceStores('en').length + serviceStores('zh').length;
    const about = sceneGuide('about', promptLanguageChoice());
    return [scene('plain', tr('demo.plainCall'), tr('ws.plainWhat')), scene('about', about.title, about.description),
      ...demoWorkspaces().map(w => scene(w.name, w.title, w.what || w.tagline)),
      ...(stores ? [scene('service_call', tr('ws.serviceTitle'), tr('ws.serviceTagline'))] : []),
      ...localWorkspaces().map(w => scene(w.name, w.title, w.what))];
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
    const text = `result failed\nThere is no computer on this call.${switchHint(current)} Otherwise use the store's tools `
      + `(${names}), or tell the caller briefly that this cannot be done on the phone.`;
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
  current.model = typeof info.model === 'string' ? info.model : undefined;
  renderStatusChips();
  if (typeof info.system_prompt === 'string') {
    current.prompt = {systemPrompt: info.system_prompt, tools: Array.isArray(info.tools) ? info.tools : [], model: current.model};
    keepServerPrompt(current.planKey, {...current.prompt, at: Math.round(Date.now() / 1000)}, info.memory_enabled);
    renderConfiguration($('callConfig'), current.plan.target, current.prompt);
  }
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

// Game-style previews can limit follow-up calls to one action per spoken request.
const GAME_LOOKS_PER_REQUEST = 3;
const GAME_READ_TOOLS = new Set(['look']);

/**
 * For a hand-off refused on a call that can change scene: what was asked may be another scene (on 2026-12-03 a store's
 * model handed off "the next scenario is touring a website" and apologised), so the refusal names change_setting.
 */
function switchHint(current) {
  if (!current.tools?.some(tool => tool.name === 'change_setting')) return '';
  return ' If the user wants to go somewhere else (a website, a game, a plain call, a new project), move the call there now '
    + `with change_setting (name: scene; value: one of ${appToolChoices().scenes.join(', ')}).`;
}

/** A game call (demoIsGame): the game page in the call's preview runs it; its JSON result goes back to the model. */
async function runGameTool(current, session, frame) {
  if (frame.name === 'delegate') {
    const names = demoSessionTools(current.agent).map(tool => tool.name).join(', ');
    const text = `result failed\nThere is no computer on this call.${switchHint(current)} Otherwise use the game tools `
      + `(${names}), or tell the user briefly that the game cannot do that.`;
    session.sendToolResult(text);
    toolCaption(frame, {state: 'refused', result: text, note: tr('tool.gameRefused')});
    return;
  }
  const paced = !['robot-yard', 'voice-cloning'].includes(current.agent?.workspace);
  const reading = GAME_READ_TOOLS.has(frame.name);
  if (paced) {
    if ((current.lastRequestAt ?? 0) > (current.gameTurnAt ?? 0)) {
      current.gameTurnAt = Date.now();
      current.gameActed = false;
      current.gameLooks = 0;
      current.gameRetries = 0;
    }
    // Not run, and no result: any result starts another reply, while none lets the model fall quiet.
    const skip = current.gameActed ? tr('tool.gameActed')
      : reading && current.gameLooks >= GAME_LOOKS_PER_REQUEST ? tr('tool.gameLooked') : '';
    if (skip) {
      toolCaption(frame, {state: 'skipped', note: skip});
      return;
    }
    if (reading) current.gameLooks = (current.gameLooks ?? 0) + 1;
    else current.gameActed = true;
  }
  const started = performance.now();
  const result = await runDemoTool(current.agent, frame, current.heard ?? '', preview.frame)
    .catch(error => ({ok: false, error: error.message}));
  if (call !== current || current.session !== session) return;
  if (!result) {
    toolCaption(frame, {state: 'forwarded', note: tr('tool.gateway')});   // memory: the gateway's
    return;
  }
  // A call the game refused (bad arguments, no path) changed nothing: the model may try again, twice.
  if (paced && !reading && result.ok === false && (current.gameRetries = (current.gameRetries ?? 0) + 1) <= 2) current.gameActed = false;
  // A voice the page hands over (the voice-cloning demo: voice_clip, the clip as a Blob): the call speaks in it.
  if (result.ok !== false && result.voice_clip instanceof Blob) return useClipVoice(current, session, frame, result, started);
  session.sendToolResult(JSON.stringify(result));
  toolCaption(frame, {state: result.ok === false ? 'failed' : 'done', result, ms: performance.now() - started});
}

/**
 * A page tool's answer with a voice clip (voice_clip, a Blob: the voice-cloning demo): the call speaks in it from the next
 * reply, as with a pasted clip, and the model's answer waits for the server's confirmation (holdVoiceResult). The voice
 * is this call's alone: Settings keep their voice and clone, so the next call starts as before.
 */
async function useClipVoice(current, session, frame, result, started) {
  const {voice_clip: clip, ...answer} = result;
  const fail = error => {
    const reply = {ok: false, error};
    session.sendToolResult(JSON.stringify(reply));
    toolCaption(frame, {state: 'failed', result: reply, ms: performance.now() - started});
  };
  let sample;
  try {
    sample = await prepareSample(clip, 'page');
  } catch (error) {
    if (call === current && current.session === session) fail(`the clip could not be used: ${error.message}`);
    return;
  }
  if (call !== current || current.session !== session) return;
  if (!session.update({voiceSample: sample.pcm})) return fail('this voice server cannot change the voice during a call');
  const name = typeof answer.voice === 'string' && answer.voice ? answer.voice : undefined;
  if (current.agent?.workspace === 'voice-cloning' && frame.name === 'use_voice') {
    return holdVoiceResult(current, session, frame, answer, started, {sample, name});
  }
  Object.assign(current, {voice: 'clone', cloneSent: sample, callClone: sample, cloneName: name});
  noteDoneHere(current, 'voice');
  return holdVoiceResult(current, session, frame, {...answer, awaitVoice: true}, started);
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
    note: tr('confirm.note', {name: agentName(current.agent) ?? 'Agent'})});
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
    toast(tr('agent.reconnecting', {name: agentName(current.agent) ?? 'Agent'}));
  } else {
    toast(tr('agent.reconnected', {name: agentName(current.agent) ?? 'Agent'}));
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
  for (const key of ['hideConnectionBadges', 'homeScenePicker', 'autoHideConversation']) {
    $(key).addEventListener('change', event => {
      pref.set(PREFS[key], event.target.checked ? '1' : '');
      applyLayoutPreferences();
      renderStartSummary();
    });
  }
  $('sceneTips').checked = sceneTipsOn;
  $('sceneTips').addEventListener('change', event => {
    sceneTipsOn = event.target.checked;
    pref.set(PREFS.sceneTips, sceneTipsOn ? '' : 'off');
    renderSceneTips();
  });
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
    refreshStatus();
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
/**
 * A sheet that asks, or tells: `steps` are numbered lines under the body (`code` in backticks), and an empty `cancel`
 * leaves only the action button.
 */
function confirmSheet({title, body, steps, action = tr('sheet.ok'), cancel = tr('sheet.cancel'), danger = false, note = '',
  dismissable = true}) {
  closeSheet(null);
  sheetFocus = document.activeElement;
  const sheet = $('sheet');
  $('sheetTitle').textContent = title;
  $('sheetBody').replaceChildren(...(body ? [node('p', '', body)] : []), ...(steps?.length ? [stepList(steps)] : []));
  $('sheetOk').textContent = action;
  $('sheetOk').dataset.danger = String(danger);
  $('sheetCancel').textContent = cancel;
  $('sheetCancel').hidden = !cancel;
  $('sheetNote').textContent = note;
  $('sheetNote').hidden = !note;
  sheet.hidden = false;
  (cancel ? $('sheetCancel') : $('sheetOk')).focus();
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

/** Numbered steps, with `code` in backticks set as code. */
function stepList(steps) {
  const list = node('ol', 'sheet-steps');
  for (const step of steps) {
    const item = node('li');
    step.split('`').forEach((part, i) => item.append(i % 2 ? node('code', '', part) : document.createTextNode(part)));
    list.append(item);
  }
  return list;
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
const WEB_VERSION = 'v198';

/** "网页 v18", plus the Android shell version from its User-Agent ("AmphionLiveAndroid/1.0.3"). */
function versionText(ua = navigator.userAgent) {
  const app = /AmphionLiveAndroid(?:\/([\d.]+))?/.exec(ua);
  const parts = [];
  if (app) parts.push(app[1] ? tr('version.android', {version: app[1]}) : tr('version.androidOld'));
  parts.push(tr('version.web', {version: WEB_VERSION}));
  return parts.join(' · ');
}

/** Accounts (devices, keys, call history) belong to the online service; this page running locally has none. */
function accountsHere() {
  return auth.signedIn && auth.mode !== 'local';
}

function selectSettingsTab(tab) {
  $('setTabAccount').hidden = !accountsHere();
  settingsTab = SETTINGS_TABS.includes(tab) && (tab !== 'account' || accountsHere()) ? tab : 'frontend';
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
  if (settingsTab === 'frontend') {
    renderFrontendModels();
    loadHostFrontend();
  }
  if (controlOk && settingsTab !== 'account') controlView.open().then(renderBackendSummary);
}

/** The endpoints offered when editing the AmphionLive front end on this computer; any other ws/wss address also goes. */
const LOCAL_ENDPOINT = {id: 'thisComputer', label: 'endpoint.thisComputer', url: 'ws://127.0.0.1:8765'};
const ENDPOINTS = [
  {id: 'fourhzAi', label: 'endpoint.fourhz', url: 'wss://live.fourhz.ai/api/preview/voice'},
  {id: 'fourhzCn', label: 'endpoint.fourhz', url: 'wss://live.fourhz.cn/api/preview/voice'},
  LOCAL_ENDPOINT,
];

let editingFrontend = ''; // the card whose settings are open
let hostFrontend; // 本机配置's view of the terminal hosts' front end (GET /control/config), on this computer

/** The card the terminal hosts use: amphionlive, openai, or chatgpt; undefined until known. */
function hostsUse() {
  if (!hostFrontend) return undefined;
  const frontend = hostFrontend.frontend;
  if (!frontend) return 'chatgpt';
  const provider = frontend.provider ?? 'openai-realtime';
  return ['amphionlive-1', 'amphionlive-1-qa'].includes(provider) ? 'amphionlive' : provider === 'openai-realtime' ? 'openai' : undefined;
}

function frontendName(id) {
  return id === 'amphionlive' ? 'AmphionLive-1.0' : id === 'openai' ? 'OpenAI Realtime' : tr('frontend.chatgpt');
}

async function loadHostFrontend() {
  if (!controlOk) return;
  hostFrontend = await controlView.api.call('GET', '/control/config').catch(() => hostFrontend);
  if (view === 'tokens' && settingsTab === 'frontend') renderFrontendModels();
}

/**
 * 设置 › 音频前端: the voice models. This page talks to AmphionLive-1.0 (its card shows where and how it authorizes);
 * the terminal hosts use the card picked here. The standalone page can edit its own connection. Local setup can also
 * configure the terminal hosts.
 */
function renderFrontendModels() {
  const local = Boolean(methods.local);
  const used = hostsUse();
  const cards = [
    {id: 'amphionlive', sub: tr('frontend.amphionlive')},
    {id: 'openai', sub: tr('frontend.openaiSub')},
    {id: 'chatgpt', sub: tr('frontend.chatgptSub')},
  ];
  $('frontendModels').replaceChildren(...cards.map(card => {
    const option = node('div', 'model-option');
    option.setAttribute('role', 'listitem');
    option.dataset.card = card.id;
    // The dot marks what the terminal hosts use; until that is known (and online), the page's own model.
    option.dataset.on = String(card.id === (used ?? 'amphionlive'));
    const pick = node('button', 'model-pick');
    pick.type = 'button';
    pick.append(node('span', 'item-title', frontendName(card.id)), node('span', 'item-sub', card.sub));
    pick.addEventListener('click', () => pickFrontend(card.id));
    const text = node('span', 'item-text');
    text.append(pick);
    const tags = node('span', 'model-tags');
    if (card.id === 'amphionlive') tags.append(node('span', 'model-tag', tr('frontend.tagPage')));
    if (card.id === used) tags.append(node('span', 'model-tag', tr('frontend.tagHosts')));
    if (tags.childElementCount) text.append(tags);
    if (editingFrontend === card.id) text.append(card.id === 'amphionlive' ? endpointForm() : openaiForm());
    else if (card.id === 'amphionlive') text.append(endpointDetails());
    else if (card.id === 'openai' && used === 'openai') text.append(openaiDetails());
    else if (card.id === 'chatgpt' && hostFrontend) text.append(chatgptDetails());
    option.append(text);
    if (local && !editingFrontend && card.id !== 'chatgpt' && (card.id !== 'amphionlive' || methods.model?.editable !== false)) {
      const edit = node('button', 'pill-btn model-edit');
      edit.type = 'button';
      edit.append(icon('pencil'), document.createTextNode(tr('endpoint.edit')));
      edit.addEventListener('click', () => editFrontend(card.id));
      option.append(edit);
    }
    // The whole card answers a click, except what is inside it to press or fill in.
    option.addEventListener('click', event => {
      if (!event.target.closest('button, a, input, select, textarea, label, form')) pickFrontend(card.id);
    });
    return option;
  }));
  $('frontendStatus').textContent = $('statusText').textContent;
}

function canEditWebModel() {
  return methods.local && (methods.model?.editable ?? controlOk);
}

function editFrontend(id) {
  if (id === 'amphionlive' ? !canEditWebModel() : !controlOk) return showFrontendHelp(id);
  editingFrontend = id;
  renderFrontendModels();
  $('frontendModels').querySelector('.endpoint-form :is(select, input)')?.focus();
}

/**
 * A card was clicked. On this computer with 本机配置 it becomes what the terminal hosts use (OpenAI Realtime asks for
 * its key and model first; ChatGPT voice needs Codex CLI signed in). Otherwise: how to set it up.
 */
async function pickFrontend(id) {
  if (editingFrontend) return;
  if (!methods.local || !controlOk) {
    if (id === 'amphionlive' && methods.local) return editFrontend(id);
    if (id !== 'amphionlive') showFrontendHelp(id);
    return;
  }
  if (!hostFrontend) await loadHostFrontend();
  const used = hostsUse();
  if (id === used) return id === 'chatgpt' ? undefined : editFrontend(id);
  if (id === 'openai') return editFrontend('openai');
  if (id === 'chatgpt' && !hostFrontend?.codexLogin) return showFrontendHelp('chatgpt');
  if (id === 'amphionlive' && !methods.model) return editFrontend('amphionlive');
  try {
    hostFrontend = await controlView.api.call('POST', '/control/frontend', {use: id});
    renderFrontendModels();
    toast(tr('frontend.hostsNow', {name: frontendName(id)}), 5000);
  } catch (error) {
    toast(error.message, 6000);
  }
}

/** Where a front end cannot be set up from this page: the steps for the terminal hosts. */
function showFrontendHelp(id) {
  if (id === 'amphionlive') {
    const note = methods.model?.editable === false ? 'endpoint.fixed' : 'endpoint.needsLink';
    return confirmSheet({title: tr('frontendHelp.amphionliveTitle'), steps: [tr(note)], action: tr('sheet.ok'), cancel: ''});
  }
  const name = frontendName(id);
  const here = !methods.local ? tr('frontendHelp.computer', {name}) : controlOk ? tr('frontendHelp.again', {name})
    : tr('frontendHelp.here', {name});
  const steps = id === 'openai' ? [tr('frontendHelp.openai1'), here, tr('frontendHelp.openaiCli'), tr('frontendHelp.start')]
    : [tr('frontendHelp.chatgpt1'), here, tr('frontendHelp.chatgptCli'), tr('frontendHelp.start')];
  confirmSheet({title: tr(`frontendHelp.${id}Title`), steps, action: tr('sheet.ok'), cancel: ''});
}

/** A card's settings as rows of label and value. */
function settingRows(rows, extra) {
  const list = node('dl', 'model-endpoint');
  for (const [label, value, mono] of rows) {
    const item = node('div');
    item.append(node('dt', '', label), node('dd', mono ? 'mono' : '', value));
    list.append(item);
  }
  if (extra) list.append(extra);
  return list;
}

/** Where the page's voice model is and how it authorizes; online, set by the server. */
function endpointDetails() {
  const local = Boolean(methods.local);
  let lock;
  if (!local || methods.model?.editable === false) {
    lock = node('p', 'model-lock');
    lock.append(icon('lock'), document.createTextNode(tr(local ? 'endpoint.fixed' : 'endpoint.locked')));
  }
  const rows = [
    [tr('endpoint.address'), local ? methods.model?.url ?? LOCAL_ENDPOINT.url : serverUrl(), true],
    [tr('endpoint.auth'), !local ? tr('endpoint.account') : methods.model?.key ? tr('endpoint.keySaved') : tr('endpoint.noKey')],
  ];
  if (hostsOnAmphionLive()) {
    const frontend = hostFrontend.frontend;
    rows.push([tr('frontend.hostVoice'), VOICES.find(voice => voice.id === frontend.voice)?.label ?? frontend.voice
      ?? tr('frontend.serverDefault')], [tr('frontend.promptLanguage'), promptLanguageName(frontend.promptLanguage)]);
  }
  return settingRows(rows, lock);
}

/** Whether the terminal hosts use AmphionLive-1.0, as 本机配置 on this computer reads them. */
function hostsOnAmphionLive() {
  return Boolean(methods.local && controlOk) && hostsUse() === 'amphionlive';
}

const PROMPT_LANGUAGES = [['', 'frontend.serverDefault'], ['zh', '中文'], ['en', 'English']];

function promptLanguageName(value) {
  const name = PROMPT_LANGUAGES.find(([id]) => id === (value ?? ''))?.[1] ?? value;
  return name.startsWith('frontend.') ? tr(name) : name;
}

/**
 * What the terminal hosts add to AmphionLive-1.0, for its Edit form when they use it: the voice (the page's presets, a
 * saved voice ID, or the server's default) and the system prompt language. They always delegate.
 */
function hostFields() {
  const frontend = hostFrontend.frontend;
  const choices = (select, options, current) => {
    for (const [value, label] of options) {
      const option = node('option', '', label);
      option.value = value;
      option.selected = value === (current ?? '');
      select.append(option);
    }
    return select;
  };
  const voices = [['', tr('frontend.serverDefault')], ...VOICES.map(voice => [voice.id, voice.label])];
  if (frontend.voice && !voices.some(([id]) => id === frontend.voice)) voices.push([frontend.voice, frontend.voice]);
  const voice = choices(node('select', 'input'), voices, frontend.voice);
  const language = choices(node('select', 'input'), PROMPT_LANGUAGES.map(([id]) => [id, promptLanguageName(id)]),
    frontend.promptLanguage);
  return {
    fields: [formField(tr('frontend.hostVoice'), voice, tr('frontend.hostVoiceNote')), formField(tr('frontend.promptLanguage'), language)],
    settings: () => ({voice: voice.value, promptLanguage: language.value}),
  };
}

function openaiDetails() {
  const frontend = hostFrontend?.frontend ?? {};
  return settingRows([
    ['Base URL', frontend.baseUrl || 'https://api.openai.com/v1', true],
    [tr('frontend.model'), frontend.model || tr('frontend.byDefault')],
    [tr('frontend.voice'), frontend.voice || tr('frontend.byDefault')],
    [tr('frontend.apiKey'), hostFrontend?.apiKey?.set ? tr('endpoint.keySaved') : tr('endpoint.noKey')],
  ]);
}

function chatgptDetails() {
  return settingRows([[tr('frontend.codexLogin'), hostFrontend.codexLogin ? tr('frontend.codexSignedIn') : tr('frontend.codexSignedOut')]]);
}

/** A settings form inside a card: its fields, an error line, Cancel and Save (which runs `save`). */
function cardForm(fields, save) {
  const form = node('form', 'endpoint-form');
  form.autocomplete = 'off';
  const error = node('p', 'error-text');
  error.hidden = true;
  const actions = node('div', 'endpoint-actions');
  const cancel = node('button', 'btn btn-quiet', tr('endpoint.cancel'));
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    editingFrontend = '';
    renderFrontendModels();
  });
  const submit = node('button', 'btn btn-primary', tr('endpoint.save'));
  submit.type = 'submit';
  actions.append(cancel, submit);
  form.append(...fields, error, actions);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const message = await save();
      editingFrontend = '';
      renderFrontendModels();
      toast(message, 5000);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
      submit.disabled = false;
    }
  });
  return form;
}

function formField(label, control, note) {
  const wrap = node('label', 'stack-8');
  wrap.append(node('span', 'label', label), control);
  if (note) wrap.append(node('span', 'note', note));
  return wrap;
}

function cardInput(type, value, placeholder) {
  const input = node('input', 'input mono');
  input.type = type;
  input.value = value ?? '';
  input.placeholder = placeholder ?? '';
  if (type === 'password') input.autocomplete = 'new-password';
  return input;
}

/** The page's AmphionLive server and key. Local setup can also save the terminal host settings. */
function endpointForm() {
  const current = methods.model?.url ?? '';
  const preset = ENDPOINTS.find(endpoint => endpoint.url === current);
  const select = node('select', 'input');
  for (const endpoint of [...ENDPOINTS, {id: 'custom'}]) {
    const option = node('option', '', endpoint.url ? `${tr(endpoint.label)} · ${endpoint.url}` : tr('endpoint.custom'));
    option.value = endpoint.id;
    option.selected = endpoint.id === (preset?.id ?? 'custom');
    select.append(option);
  }
  const custom = cardInput('url', preset ? '' : current, 'ws://… / wss://…');
  custom.hidden = Boolean(preset);
  select.addEventListener('change', () => {
    custom.hidden = select.value !== 'custom';
    if (!custom.hidden) custom.focus();
  });
  const endpoint = formField(tr('endpoint.address'), select);
  endpoint.append(custom);
  const key = cardInput('password', '', methods.model?.key ? tr('endpoint.keyKeep') : tr('endpoint.keyNone'));
  const remove = node('label', 'check');
  const removeBox = node('input');
  removeBox.type = 'checkbox';
  remove.append(removeBox, document.createTextNode(` ${tr('endpoint.removeKey')}`));
  remove.hidden = !methods.model?.key;
  const hosts = hostsOnAmphionLive() ? hostFields() : undefined;
  return cardForm([endpoint, formField(tr('endpoint.key'), key, tr('endpoint.keyNote')), remove, ...hosts?.fields ?? []], async () => {
    const url = select.value === 'custom' ? custom.value.trim() : ENDPOINTS.find(e => e.id === select.value).url;
    if (!/^wss?:\/\/[^\s]+$/.test(url)) throw new Error(tr('endpoint.badUrl'));
    const typed = key.value.trim();
    const api = controlOk ? controlView.api : new ControlApi();
    const {model} = await api.call('PUT', '/control/web-model',
      {websocketUrl: url, ...(typed ? {apiKey: typed} : removeBox.checked ? {apiKey: null} : {})});
    if (hosts) await controlView.api.call('POST', '/control/frontend', {use: 'amphionlive', settings: hosts.settings()});
    methods = {...methods, model: {...methods.model, ...model}};
    await loadHostFrontend();
    refreshStatus();
    return tr(hosts ? 'endpoint.saved' : 'endpoint.savedWeb');
  });
}

/** OpenAI Realtime for the terminal hosts: saving picks it (its key in the .env as AMPHIONLIVE_REALTIME_API_KEY). */
function openaiForm() {
  const frontend = hostsUse() === 'openai' ? hostFrontend?.frontend ?? {} : {};
  const baseUrl = cardInput('url', frontend.baseUrl, 'https://api.openai.com/v1');
  const model = cardInput('text', frontend.model, 'gpt-realtime-2.1-mini');
  const voice = cardInput('text', frontend.voice, 'marin');
  const saved = hostsUse() === 'openai' && hostFrontend?.apiKey?.set;
  const key = cardInput('password', '', saved ? tr('endpoint.keyKeep') : tr('frontend.keyRequired'));
  return cardForm([formField('Base URL', baseUrl), formField(tr('frontend.model'), model), formField(tr('frontend.voice'), voice),
    formField(tr('frontend.apiKey'), key, tr('frontend.apiKeyNote'))], async () => {
    hostFrontend = await controlView.api.call('POST', '/control/frontend', {use: 'openai',
      settings: {baseUrl: baseUrl.value, model: model.value, voice: voice.value}, ...(key.value.trim() ? {apiKey: key.value.trim()} : {})});
    return tr('frontend.hostsNow', {name: 'OpenAI Realtime'});
  });
}

const REPO_URL = 'https://github.com/AmphionTeam/AmphionLive';
/** The agent backends AmphionLive installs into, from source: the installer's --host and how voice starts there. */
const INSTALL_HOSTS = [
  {id: 'pi', name: 'Pi', start: ['pi', '/live']},
  {id: 'dsh', name: 'DSH', start: ['/live']},
  {id: 'claude', name: 'Claude Code', start: ['claude', '/live']},
  {id: 'codex', name: 'Codex CLI', start: ['codex', '$live']},
];

/** What to paste into a coding agent so it installs AmphionLive into `host` from source (README: Install with a coding agent). */
function installPrompt(host) {
  return [`Install AmphionLive for ${host.name} on this computer from source: ${REPO_URL}`,
    'Reuse an existing checkout or clone the repository. Follow docs/get-started/from-source.md: run '
    + `./scripts/install.sh --host ${host.id} --dry-run first, then carry out the setup. Ask before using sudo or editing `
    + 'my shell profile.',
    `Reuse my model and account in ${host.name} for delegated tasks. If setup is needed, show me where to sign in or enter my provider's API key.`,
    host.id === 'codex'
      ? 'Run amphionlive-codex doctor --test in my project. Tell me which steps passed and exactly what to type in Terminal or Codex for anything still needed. Show me how to verify $live status, start a call with $live and hang up.'
      : `Verify that the AmphionLive plugin loads in ${host.name}, then show me how to start a voice call (${host.start.at(-1)}).`]
    .join('\n\n');
}

function codeRow(text, label) {
  const row = node('div', 'codebox');
  const button = node('button', 'copy-btn');
  button.type = 'button';
  button.setAttribute('aria-label', tr('install.copy', {command: label ?? text}));
  button.append(icon('copy'));
  button.addEventListener('click', () => copy(text, tr('copy.command')));
  row.append(node('code', 'mono', text), button);
  return row;
}

/** One agent backend's install guide, both ways from source: a prompt for a coding agent, or the steps to run. */
function installGuide(id) {
  const host = INSTALL_HOSTS.find(item => item.id === id);
  if (!host) return null;
  const box = node('div', 'install-tabs');
  const tabs = node('div', 'pane-tabs');
  tabs.setAttribute('role', 'tablist');
  const prompt = installPrompt(host);
  const copyPrompt = node('button', 'pill-btn', tr('install.copyPrompt'));
  copyPrompt.type = 'button';
  copyPrompt.addEventListener('click', () => copy(prompt, tr('install.promptCopied')));
  const agent = node('div', 'install-panel');
  agent.append(node('p', 'note', tr('install.agentNote')), node('pre', 'prompt-code install-prompt', prompt), copyPrompt);
  const manual = node('div', 'install-panel');
  manual.append(node('p', 'note', tr('install.manualNote')),
    codeRow(`git clone ${REPO_URL}.git && cd AmphionLive`),
    codeRow(`./scripts/install.sh --host ${host.id} --dry-run`), codeRow(`./scripts/install.sh --host ${host.id}`));
  if (id !== 'codex') manual.append(node('p', 'note', tr('install.startNote', {name: host.name})),
    ...host.start.map(command => codeRow(command)));
  const panels = {agent, manual};
  const select = name => {
    for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== name;
    for (const tab of tabs.children) tab.setAttribute('aria-selected', String(tab.dataset.pane === name));
  };
  for (const name of ['agent', 'manual']) {
    const tab = node('button', '', tr(name === 'agent' ? 'install.tabAgent' : 'install.tabManual'));
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.dataset.pane = name;
    tab.addEventListener('click', () => select(name));
    tabs.append(tab);
  }
  box.append(node('p', 'body-14', tr(`install.${id}`)), tabs, agent, manual);
  if (id === 'codex') {
    box.append(node('strong', '', tr('install.codexFirstCall')));
    const steps = node('ol');
    for (const step of ['Project', 'Hooks', 'Resume', 'Start', 'Stop'])
      steps.append(node('li', '', tr(`install.codex${step}`)));
    box.append(steps);
  } else {
    box.append(node('p', 'note', tr(id === 'claude' ? 'install.stopClaude' : 'install.stopCall')));
  }
  select('agent');
  return box;
}

/** Settings › Agent backend without 本机配置: each agent backend and how to install it from source. */
function renderInstallGuides() {
  $('installGuides').replaceChildren(...INSTALL_HOSTS.map(host => {
    const box = node('details', 'install-guide');
    const summary = node('summary');
    summary.append(node('span', 'item-title', host.name));
    box.append(summary, installGuide(host.id));
    return box;
  }));
}

async function openTokens(tab = settingsTab) {
  if (publicDemo) return;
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
      // The address alone: the server's default model answers it, so no model name needs showing.
      $('modelEndpoint').textContent = model.endpoint.split('?')[0];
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
  $('frontendChip').addEventListener('click', () => openTokens('frontend'));
  $('backendChip').addEventListener('click', () => openTokens('backend'));
}

/** About topics stay in sync with the voice model's read_help entries. */
let aboutDocs;
function wireHelp() {
  const lang = language === 'zh-CN' ? 'zh' : 'en';
  const t = messages(PAGE_TEXT);
  const supplement = $('aboutSupplement').content.cloneNode(true);
  translatePage(t, supplement);
  renderBenchmarks(supplement.getElementById('infoBenchmarkCharts'), t);
  const illustratedTopics = new Set([...supplement.querySelectorAll('[data-about-topic] figure')]
    .map(figure => figure.closest('[data-about-topic]').dataset.aboutTopic));
  const topics = ['overview', ...HELP_TOPICS.filter(topic => topic !== 'overview' && illustratedTopics.has(topic)),
    ...HELP_TOPICS.filter(topic => topic !== 'overview' && !illustratedTopics.has(topic))];
  $('helpIndex').replaceChildren(...topics.map(topic => {
    const link = document.createElement('a');
    link.href = `#help-${topic}`;
    link.textContent = helpEntry(topic, lang).title;
    link.addEventListener('click', event => {
      event.preventDefault();
      openHelp(topic);
    });
    return link;
  }));
  $('helpTopics').replaceChildren(...topics.map(topic => {
    const {title, text} = helpEntry(topic, lang);
    const section = document.createElement('section');
    section.className = 'help-topic';
    section.id = `help-${topic}`;
    section.tabIndex = -1;
    const heading = document.createElement('h2');
    heading.textContent = title;
    const supplementalSections = supplement.querySelectorAll(`[data-about-topic="${topic}"]`);
    const headingLinks = supplement.querySelectorAll(`[data-about-heading="${topic}"]`);
    section.append(heading, ...headingLinks, ...helpBlocks(text), ...supplementalSections);
    return section;
  }));
  aboutDocs?.el.remove();
  aboutDocs = docsPanel({
    mount: $('helpTopics').parentElement, zh: lang === 'zh', openTopic: openHelp, hosted: publicDemo,
    quoteFacts: location.pathname.startsWith('/v1.1/'),
    topics: HELP_TOPICS.map(topic => {
      const entry = helpEntry(topic, lang);
      return [topic, 0, entry.title, entry.text, entry.say];
    }),
  });
  const overview = $('help-overview').cloneNode(true);
  overview.removeAttribute('id');
  overview.removeAttribute('tabindex');
  $('wsAboutPreview').replaceChildren(overview);
}

/** A Help body as the page shows it: paragraphs split by blank lines, and a list where every line starts "- ". */
function helpBlocks(text) {
  return text.split(/\n{2,}/).map(block => {
    const lines = block.split('\n');
    if (!lines.every(line => line.startsWith('- '))) return node('p', '', block);
    const list = node('ul');
    list.append(...lines.map(line => node('li', '', line.slice(2))));
    return list;
  });
}

let reportSampleLoaded = false;

function openHelp(topic, announce = !topic) {
  if (view !== 'help') {
    show('help', {announceAbout: announce});
    // Older servers do not speak on manual navigation. A voice command already has its own receipt.
    const current = call;
    if (announce && current?.session?.ready && !current.aboutVisited && current.session.readyInfo?.fourhz_about !== 1
        && current.tools.some(tool => tool.name === 'read_help') && !current.replyOpen) {
      const session = current.session;
      const spokeAt = current.lastSpokeAt;
      current.aboutVisited = true;
      const welcome = sceneGreeting('about', current.promptLanguage);
      void loadGreetingAudio(welcome.file).then(pcm => {
        if (!pcm || call !== current || session !== current.session || view !== 'help'
            || current.lastSpokeAt !== spokeAt || current.replyOpen) return;
        current.audio.playGreeting(pcm);
        addCaption('bot', welcome.text);
      });
    }
  }
  if (!reportSampleLoaded) {
    reportSampleLoaded = true;
    loadReportSample($('infoDatasetSample'), messages(PAGE_TEXT));
  }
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
