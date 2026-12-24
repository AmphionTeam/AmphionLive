import {Transcript} from './transcript.mjs';
import {petLanguage, petMessages} from './messages.mjs';
let language;
let t;
function applyLanguage(tag) {
  language = petLanguage(tag);
  t = petMessages(language);
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const name of ['aria-label', 'title'])
    for (const node of document.querySelectorAll(`[data-i18n-${name}]`)) node.setAttribute(name, t(node.getAttribute(`data-i18n-${name}`)));
}
applyLanguage(new URLSearchParams(location.search).get('lang'));
const bubbleMode = new URLSearchParams(location.search).has('bubble');
const detailsMode = new URLSearchParams(location.search).has('details');
// Only the visible surface plays the clip: the pet, or the voice window's avatar.
const video = bubbleMode ? null : document.querySelector(detailsMode ? '.avatar video' : '#pet video');
document.getElementById('pet').hidden = detailsMode || bubbleMode;
document.getElementById('speech').hidden = !bubbleMode;
document.getElementById('details').hidden = !detailsMode;
let clip;
let currentView;
// AmphionLive-1.0 leaves approval to DSH. Only voice approvals have spoken answer words.
function dshAction(view) {
  if (view?.lifecycle !== 'on' || view.approval || view.controlPending) return;
  if (view.status?.state === 'approval') return 'approval';
  if (!view.working && view.status?.state === 'listening') return view.modelIssue;
}

/** The pet's one-line status; with voice off it only shows on hover. */
function petStatus(view, action) {
  if (!view) return t('status.noSession');
  if (view.controlPending) return t('status.pending');
  if (view.lifecycle === 'off') return t('status.off');
  if (view.lifecycle === 'connecting') return t('status.connecting');
  if (view.lifecycle === 'stopping') return t('status.stopping');
  if (view.status?.state === 'unavailable') return t('status.unavailable');
  if (action) return t(`status.${action}`);
  if (view.status?.muted && clip !== 'speaking') return t('status.muted');
  if (clip !== 'idle') return t(`status.${clip}`);
  return view.talkMode === 'push' ? t('status.push', {key: view.pttKey ?? 'F8'}) : t('status.listening');
}
/**
 * The record button: `on`, this session is being recorded; `armed`, the switch is on for the
 * next session; `unavailable`, the switch is on, but this session's voice model is not
 * recorded; `off`.
 */
function recordState(view) {
  if (view?.recordingActive) return 'on';
  if (!view?.recordingEnabled) return 'off';
  return view.recordingUnavailable ? 'unavailable' : 'armed';
}
function windowStatus(view, action) {
  if (!view) return t('status.noSession');
  if (view.controlPending) return t('state.pending');
  if (action) return t(`status.${action}`);
  if (view.lifecycle !== 'on') return t(`state.${view.lifecycle}`);
  if (view.working) return t('state.working');
  const state = view.status?.state;
  return ['speaking', 'hearing', 'listening', 'unavailable'].includes(state)
    ? t(`state.${state}`) : t('state.on');
}
function modeHint(view) {
  if (!view) return t('hint.noSession');
  if (view.lifecycle === 'off') return t('hint.off');
  if (view.lifecycle === 'connecting') return t('hint.connecting');
  if (view.lifecycle === 'stopping') return t('hint.stopping');
  if (view.status?.muted) return t('hint.muted');
  return view.talkMode === 'push'
    ? t('hint.push', {key: view.pttKey ?? 'F8'})
    : t('hint.open');
}
function renderApproval(approval) {
  const notice = element('notice');
  const part = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  // The sentence is translated whole; the two answer words are set in bold where its placeholders stand.
  const words = part('div', 'approval-words', '');
  for (const piece of t('approval.say').split(/(\{approve\}|\{deny\})/)) {
    if (piece === '{approve}') words.append(part('b', '', approval.approveWord));
    else if (piece === '{deny}') words.append(part('b', '', approval.denyWord));
    else if (piece) words.append(piece);
  }
  notice.replaceChildren(
    part('div', 'approval-title', t('approval.title')),
    part('div', 'approval-tool', approval.title),
    ...(approval.summary ? [part('div', 'approval-summary', approval.summary)] : []),
    words
  );
}
const setLabel = (id, text) => { element(id).querySelector('.label').textContent = text; };
document.addEventListener('keydown', event => {
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.isComposing ||
      event.key.toLowerCase() !== 'c' || !['connecting', 'on'].includes(currentView?.lifecycle)) return;
  event.preventDefault();
  if (!event.repeat) window.amphionlivePet.command('stop');
}, true);
document.getElementById('voice-control').onclick = () => window.amphionlivePet.command(currentView?.lifecycle === 'off' ? 'start' : 'stop');
document.getElementById('pet-mode').onclick = () => window.amphionlivePet.command('mode-pet');
const transcript = new Transcript((key, params) => t(key, params));
const element = id => document.getElementById(id);
let rendered;
function renderConversation(older = false) {
  const rows = transcript.rows();
  const signature = JSON.stringify([language, rows, transcript.live, transcript.beforeSeq, transcript.complete]);
  if (signature === rendered) return;
  rendered = signature;
  const panel = element('conversation');
  const bottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 60;
  const height = panel.scrollHeight;
  function render(id, lines) {
    element(id).replaceChildren(...lines.map(line => {
      const row = document.createElement('div');
      row.className = `line ${line.role}${id === 'live-lines' ? ' live' : ''}`;
      const label = document.createElement('strong');
      label.textContent = t(line.role === 'user' ? 'line.user' : line.role === 'assistant' ? 'line.assistant' : 'line.notice');
      const text = document.createElement('div');
      text.textContent = line.text;
      row.append(label, text);
      return row;
    }));
  }
  render('history', rows);
  render('live-lines', transcript.live);
  element('empty').hidden = rows.length + transcript.live.length > 0;
  element('earlier').hidden = transcript.complete || transcript.beforeSeq === undefined;
  if (older) panel.scrollTop += panel.scrollHeight - height;
  else if (bottom) panel.scrollTop = panel.scrollHeight;
}
element('earlier').onclick = () => window.amphionlivePet.loadHistory(transcript.beforeSeq);
for (const action of ['devices', 'voice']) element(action).onclick = () => {
  element('setting-hint').textContent = t('settings.inDsh');
  window.amphionlivePet.command(action);
};
element('record').onclick = () => window.amphionlivePet.command(currentView.recordingEnabled ? 'record-off' : 'record-on');

// ── Inline voice model switcher & configuration sheet ─────────────────────
const PRESET_IDS = ['amphionlive', 'codex', 'amphionlive-local', 'openai', 'qwen', 'azure'];
const HOSTED_WS = 'wss://live.fourhz.ai/api/preview/voice';
const LOCAL_WS = 'ws://127.0.0.1:8765';
const QWEN_WS = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime';
let configSnapshot = null;
let modelDraft = null;
let modelBusy = false;

function draftFromConfig(cfg) {
  return {
    preset: cfg.preset ?? 'amphionlive-local',
    provider: cfg.provider ?? 'amphionlive-1',
    websocketUrl: cfg.websocketUrl ?? '',
    baseUrl: cfg.baseUrl ?? '',
    model: cfg.model ?? '',
    voice: cfg.voice ?? '',
    promptLanguage: cfg.promptLanguage ?? '',
    protocol: cfg.protocol ?? '',
    transport: cfg.transport ?? '',
    apiKey: '',
    clearApiKey: false,
  };
}

function applyPresetToDraft(draft, preset) {
  switch (preset) {
    case 'codex':
      return {...draft, preset, provider: 'codex', websocketUrl: '', baseUrl: '', model: '', protocol: '', transport: '', promptLanguage: ''};
    case 'amphionlive':
      return {...draft, preset, provider: 'amphionlive-1', websocketUrl: HOSTED_WS, baseUrl: '', model: '', protocol: '', transport: ''};
    case 'amphionlive-local':
      return {...draft, preset, provider: 'amphionlive-1', websocketUrl: LOCAL_WS, baseUrl: '', model: '', protocol: '', transport: ''};
    case 'openai':
      return {...draft, preset, provider: 'openai-realtime', protocol: 'openai-realtime', transport: 'webrtc', websocketUrl: '', promptLanguage: ''};
    case 'qwen':
      return {...draft, preset, provider: 'openai-realtime', protocol: 'qwen-audio-realtime', transport: 'websocket', websocketUrl: QWEN_WS, baseUrl: '', promptLanguage: ''};
    case 'azure':
      return {...draft, preset, provider: 'openai-realtime', protocol: 'azure-openai-realtime', transport: 'websocket', promptLanguage: ''};
    default:
      return draft;
  }
}

const providerError = /frontend\.provider must be one of/;
let resolvedProviderError;
let modelNotice;
function showTranslatedNotice(tone, key, params) {
  showModelBanner('m-notice', tone, t(key, params));
  modelNotice = {tone, key, params};
}
function showModelBanner(id, tone, text) {
  if (id === 'm-notice') modelNotice = undefined;
  const node = element(id);
  if (!node) return;
  node.hidden = !text;
  node.className = `m-banner${tone ? ` ${tone}` : ''}`;
  node.textContent = providerError.test(text) ? t('error.provider') : text ?? '';
}

function updateModelChip() {
  const chip = element('model-chip');
  if (!chip) return;
  if (!configSnapshot) {
    chip.hidden = true;
    return;
  }
  chip.hidden = false;
  chip.textContent = t(`model.short.${configSnapshot.preset}`);
}

function modelLocked() {
  return currentView ? currentView.lifecycle !== 'off' : Boolean(configSnapshot?.voiceActive);
}

function renderModelSheet() {
  if (!detailsMode || !configSnapshot || !modelDraft) return;
  const locked = modelLocked();
  const isAmphion = modelDraft.provider === 'amphionlive-1' || modelDraft.provider === 'amphionlive-1-qa';
  const isCodex = modelDraft.provider === 'codex';
  const isRealtime = !isAmphion && !isCodex;
  const disabled = locked || modelBusy;

  const warn = element('m-active-warn');
  warn.hidden = !locked;
  warn.textContent = t('model.activeWarn');

  const presetsWrap = element('m-presets');
  presetsWrap.replaceChildren(...PRESET_IDS.map(id => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'm-preset';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(modelDraft.preset === id));
    btn.dataset.preset = id;
    btn.dataset.selected = String(modelDraft.preset === id);
    btn.disabled = disabled;
    const name = document.createElement('span');
    name.className = 'm-preset-name';
    name.textContent = t(`model.preset.${id}`);
    const desc = document.createElement('span');
    desc.className = 'm-preset-desc';
    desc.textContent = t(`model.preset.${id}.desc`);
    btn.append(name, desc);
    btn.onclick = () => {
      modelDraft = applyPresetToDraft(modelDraft, id);
      showModelBanner('m-notice', '', '');
      showModelBanner('m-probe', '', '');
      renderModelSheet();
    };
    return btn;
  }));

  element('m-codex-hint').hidden = !isCodex;
  element('m-codex-hint').textContent = t('model.codexHint');
  element('m-fields').hidden = isCodex;

  for (const node of document.querySelectorAll('.m-realtime-only')) node.hidden = !isRealtime;
  for (const node of document.querySelectorAll('.m-amphion-only')) node.hidden = !isAmphion;

  const wsInput = element('m-ws-url');
  wsInput.value = modelDraft.websocketUrl;
  wsInput.placeholder = isAmphion ? HOSTED_WS : 'wss://…';
  wsInput.disabled = disabled;

  const modelInput = element('m-model');
  modelInput.value = modelDraft.model;
  modelInput.disabled = disabled;

  const protoSelect = element('m-protocol');
  protoSelect.value = modelDraft.protocol || 'openai-realtime';
  protoSelect.disabled = disabled;

  const transportSelect = element('m-transport');
  transportSelect.value = modelDraft.transport || 'webrtc';
  transportSelect.disabled = disabled;

  const baseInput = element('m-base-url');
  baseInput.value = modelDraft.baseUrl;
  baseInput.disabled = disabled;

  const voiceSelect = element('m-voice-select');
  const voiceInput = element('m-voice-input');
  if (isAmphion) {
    voiceSelect.hidden = false;
    voiceInput.hidden = true;
    const options = ['', ...(configSnapshot.voices ?? [])];
    voiceSelect.replaceChildren(...options.map(voice => {
      const opt = document.createElement('option');
      opt.value = voice;
      opt.textContent = voice || t('model.voiceDefault');
      return opt;
    }));
    voiceSelect.value = modelDraft.voice;
    voiceSelect.disabled = disabled;
  } else {
    voiceSelect.hidden = true;
    voiceInput.hidden = false;
    voiceInput.value = modelDraft.voice;
    voiceInput.placeholder = t('model.voiceDefault');
    voiceInput.disabled = disabled;
  }

  element('m-prompt-auto').textContent = t('model.promptAuto');
  const langSelect = element('m-prompt-lang');
  langSelect.value = modelDraft.promptLanguage;
  langSelect.disabled = disabled;

  element('m-key-status').textContent = configSnapshot.hasApiKey
    ? t('model.keySet', {env: configSnapshot.apiKeyEnv})
    : t('model.keyMissing', {env: configSnapshot.apiKeyEnv});
  const keyInput = element('m-api-key');
  keyInput.value = modelDraft.apiKey;
  keyInput.placeholder = t('model.keyPlaceholder');
  keyInput.disabled = disabled;
  element('m-clear-key-row').hidden = !configSnapshot.hasApiKey;
  element('m-clear-key').checked = modelDraft.clearApiKey;
  element('m-clear-key').disabled = disabled;

  element('m-save').disabled = disabled;
  element('m-test').disabled = modelBusy;
  element('m-config-path').textContent = t('model.configPath', {path: configSnapshot.configPath});

  const hostedCard = element('m-hosted-card');
  hostedCard.hidden = !isAmphion;
  if (isAmphion) {
    element('m-auth-status').textContent = configSnapshot.hasApiKey
      ? t('model.authKey', {env: configSnapshot.apiKeyEnv})
      : configSnapshot.account
        ? t('model.authAccount', {server: configSnapshot.account.server, name: configSnapshot.account.displayName ?? '—'})
        : t('model.authNone');
    showModelBanner(
      'm-login-pending',
      'ok',
      configSnapshot.loginPending ? t('model.loginPending', {code: configSnapshot.loginPending.code}) : ''
    );
    element('m-invite-code').placeholder = t('model.invitePlaceholder');
    element('m-display-name').placeholder = t('model.namePlaceholder');
    element('m-invite-code').disabled = disabled;
    element('m-display-name').disabled = disabled;
    element('m-redeem').disabled = disabled || !element('m-invite-code').value.trim();
    element('m-login').disabled = modelBusy || Boolean(configSnapshot.loginPending);
    element('m-logout').hidden = !configSnapshot.account;
    element('m-logout').disabled = modelBusy;
  }
}

async function refreshConfig(resetDraft = false) {
  if (!window.amphionlivePet.getConfig) return;
  try {
    configSnapshot = await window.amphionlivePet.getConfig();
    if (resetDraft || !modelDraft) modelDraft = draftFromConfig(configSnapshot);
    updateModelChip();
    if (!element('model-sheet').hidden) renderModelSheet();
  } catch (error) {
    if (!element('model-sheet').hidden) {
      showModelBanner('m-notice', 'error', error instanceof Error ? error.message : String(error));
    }
  }
}

async function openModelSheet() {
  if (!detailsMode) return;
  if (!window.amphionlivePet.getConfig) {
    element('setting-hint').textContent = t('model.unavailable');
    return;
  }
  element('model-sheet').hidden = false;
  showModelBanner('m-notice', '', '');
  showModelBanner('m-probe', '', '');
  await refreshConfig(true);
  if (configSnapshot?.configError) {
    showTranslatedNotice('warn', 'model.configInvalid', {error: configSnapshot.configError});
  }
}

function closeModelSheet() {
  const sheet = element('model-sheet');
  if (sheet) sheet.hidden = true;
}

if (detailsMode) {
  element('model').onclick = () => void openModelSheet();
  element('model-chip').onclick = () => void openModelSheet();
  element('model-close').onclick = () => closeModelSheet();
  window.amphionlivePet.onOpenModel?.(() => void openModelSheet());

  element('m-ws-url').oninput = e => { if (modelDraft) modelDraft.websocketUrl = e.target.value; };
  element('m-model').oninput = e => { if (modelDraft) modelDraft.model = e.target.value; };
  element('m-protocol').onchange = e => { if (modelDraft) modelDraft.protocol = e.target.value; };
  element('m-transport').onchange = e => { if (modelDraft) modelDraft.transport = e.target.value; };
  element('m-base-url').oninput = e => { if (modelDraft) modelDraft.baseUrl = e.target.value; };
  element('m-voice-select').onchange = e => { if (modelDraft) modelDraft.voice = e.target.value; };
  element('m-voice-input').oninput = e => { if (modelDraft) modelDraft.voice = e.target.value; };
  element('m-prompt-lang').onchange = e => { if (modelDraft) modelDraft.promptLanguage = e.target.value; };
  element('m-api-key').oninput = e => {
    if (!modelDraft) return;
    modelDraft.apiKey = e.target.value;
    modelDraft.clearApiKey = false;
    element('m-clear-key').checked = false;
  };
  element('m-clear-key').onchange = e => {
    if (!modelDraft) return;
    modelDraft.clearApiKey = e.target.checked;
    if (modelDraft.clearApiKey) {
      modelDraft.apiKey = '';
      element('m-api-key').value = '';
    }
  };
  element('m-invite-code').oninput = () => {
    element('m-redeem').disabled = modelLocked() || modelBusy || !element('m-invite-code').value.trim();
  };
  element('m-portal').onclick = () => window.amphionlivePet.openPortal?.();

  element('m-form').onsubmit = async event => {
    event.preventDefault();
    if (!modelDraft || !window.amphionlivePet.saveConfig) return;
    modelBusy = true;
    element('m-save').textContent = t('model.saving');
    showModelBanner('m-notice', '', '');
    showModelBanner('m-probe', '', '');
    renderModelSheet();
    try {
      const isCodex = modelDraft.provider === 'codex';
      const isAmphion = modelDraft.provider === 'amphionlive-1' || modelDraft.provider === 'amphionlive-1-qa';
      const isRealtime = !isCodex && !isAmphion;
      const patch = isCodex
        ? {preset: 'codex'}
        : {
            ...(modelDraft.preset !== 'custom' ? {preset: modelDraft.preset} : {}),
            provider: modelDraft.provider,
            websocketUrl: modelDraft.websocketUrl.trim() || null,
            baseUrl: isRealtime ? modelDraft.baseUrl.trim() || null : null,
            model: isRealtime ? modelDraft.model.trim() || null : null,
            voice: modelDraft.voice.trim() || null,
            promptLanguage: isAmphion ? modelDraft.promptLanguage.trim() || null : null,
            protocol: isRealtime ? modelDraft.protocol.trim() || null : null,
            transport: isRealtime ? modelDraft.transport.trim() || null : null,
            ...(modelDraft.clearApiKey
              ? {apiKey: null}
              : modelDraft.apiKey.trim()
                ? {apiKey: modelDraft.apiKey.trim()}
                : {}),
          };
      configSnapshot = await window.amphionlivePet.saveConfig(patch);
      modelDraft = draftFromConfig(configSnapshot);
      updateModelChip();
      resolvedProviderError = currentView?.status?.reason;
      showTranslatedNotice('ok', 'model.saved');
    } catch (error) {
      showModelBanner('m-notice', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      modelBusy = false;
      element('m-save').textContent = t('html.modelSave');
      renderModelSheet();
    }
  };

  element('m-test').onclick = async () => {
    if (!window.amphionlivePet.probeServer) return;
    modelBusy = true;
    element('m-test').textContent = t('model.testing');
    showModelBanner('m-probe', '', '');
    renderModelSheet();
    try {
      const probe = await window.amphionlivePet.probeServer();
      const tone = probe.status === 'ready' ? 'ok' : probe.status === 'unauthorized' ? 'warn' : 'error';
      showModelBanner('m-probe', tone, `${probe.detail} (${probe.latencyMs} ms)`);
    } catch (error) {
      showModelBanner('m-probe', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      modelBusy = false;
      element('m-test').textContent = t('html.modelTest');
      renderModelSheet();
    }
  };

  element('m-hosted-card').onsubmit = async event => {
    event.preventDefault();
    const code = element('m-invite-code').value.trim();
    if (!code || !window.amphionlivePet.redeemInvite) return;
    const displayName = element('m-display-name').value.trim();
    modelBusy = true;
    element('m-redeem').textContent = t('model.redeeming');
    showModelBanner('m-notice', '', '');
    showModelBanner('m-probe', '', '');
    renderModelSheet();
    try {
      const result = await window.amphionlivePet.redeemInvite({
        code,
        ...(displayName ? {displayName} : {}),
        websocketUrl: modelDraft?.websocketUrl.trim() || configSnapshot?.hostedWebsocketUrl || HOSTED_WS,
      });
      configSnapshot = result.config;
      modelDraft = draftFromConfig(configSnapshot);
      element('m-invite-code').value = '';
      updateModelChip();
      resolvedProviderError = currentView?.status?.reason;
      showTranslatedNotice('ok', 'model.redeemDone', {server: result.server, name: result.displayName});
    } catch (error) {
      showModelBanner('m-notice', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      modelBusy = false;
      element('m-redeem').textContent = t('html.modelRedeem');
      renderModelSheet();
    }
  };

  element('m-login').onclick = async () => {
    if (!window.amphionlivePet.startLogin) return;
    modelBusy = true;
    showModelBanner('m-notice', '', '');
    renderModelSheet();
    try {
      const started = await window.amphionlivePet.startLogin();
      if (configSnapshot) {
        configSnapshot = {...configSnapshot, loginPending: {code: started.code, url: started.url}};
      }
      showTranslatedNotice('ok', 'model.loginPending', {code: started.code});
    } catch (error) {
      showModelBanner('m-notice', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      modelBusy = false;
      renderModelSheet();
    }
  };

  element('m-logout').onclick = async () => {
    if (!window.amphionlivePet.logout) return;
    modelBusy = true;
    showModelBanner('m-notice', '', '');
    renderModelSheet();
    try {
      configSnapshot = await window.amphionlivePet.logout();
      modelDraft = draftFromConfig(configSnapshot);
      updateModelChip();
    } catch (error) {
      showModelBanner('m-notice', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      modelBusy = false;
      renderModelSheet();
    }
  };

  void refreshConfig(true);
}
window.amphionlivePet.history(value => {
  if (!transcript.merge(value)) return;
  element('history-error').textContent = '';
  renderConversation(value.older);
});
window.amphionlivePet.historyError(message => { element('history-error').textContent = t('history.failed', {message}); });
window.amphionlivePet.subscribe((view, nextLanguage) => {
  if (bubbleMode) {
    element('speech-text').textContent = view.bubbleText;
    element('speech').classList.toggle('below', view.below);
    element('speech').style.setProperty('--tail', `${view.tail - 10}px`);
    return;
  }
  const languageChanged = nextLanguage && nextLanguage !== language;
  if (languageChanged) {
    applyLanguage(nextLanguage);
    updateModelChip();
    if (modelNotice) showTranslatedNotice(modelNotice.tone, modelNotice.key, modelNotice.params);
  }
  const wasLocked = modelLocked();
  currentView = view;
  const label = view?.primaryLabel ?? t('status.noSession');
  talk.setAttribute('aria-label', label);
  talk.setAttribute('aria-disabled', String(!view?.primaryEnabled));
  talk.title = t('talk.title', {label});
  const next = view?.lifecycle !== 'on' ? 'idle'
    : view.status?.state === 'speaking' ? 'speaking'
    : view.approval || view.status?.state === 'approval' ? 'waiting'
    : view.status?.state === 'hearing' ? 'hearing'
    : view.working ? 'working' : 'idle';
  if (next !== clip) {
    clip = next;
    video.src = `../assets/pet/${next}.webm`;
    void video.play().catch(() => undefined);
  }
  document.body.dataset.state = next;
  document.body.dataset.lifecycle = view?.lifecycle ?? 'off';
  document.body.dataset.muted = String(view?.lifecycle === 'on' && Boolean(view.status?.muted));
  const action = dshAction(view);
  element('pet-status-text').textContent = petStatus(view, action);
  if (detailsMode) {
    const control = document.getElementById('voice-control');
    control.querySelector('.label').textContent = label;
    control.disabled = !view?.primaryEnabled;
    element('mode-hint').textContent = action ? t(`notice.${action}`) : modeHint(view);
    element('state').textContent = windowStatus(view, action);
    document.getElementById('session').textContent = view ? [t('session.bound', {title: view.sessionTitle ?? t('session.untitled')}), view.selectedSessionId, t('session.sends'), t(view.lifecycle === 'off' ? 'session.changeOff' : 'session.changeOn')].join('\n') : '';
    transcript.select(view?.selectedSessionId);
    transcript.caption(view?.caption);
    renderConversation();
    element('session-title').textContent = t(view?.selectedSessionId ? 'session.current' : 'session.none');
    for (const id of ['devices', 'voice']) element(id).disabled = !view || view.controlPending || view.lifecycle !== 'off';
    element('record').disabled = !view || view.controlPending;
    const recording = recordState(view);
    setLabel('record', t(`record.${recording}`));
    element('record').classList.toggle('on', recording === 'on' || recording === 'armed');
    element('record').classList.toggle('armed', recording === 'armed');
    element('record').classList.toggle('unavailable', recording === 'unavailable');
    // A recording that goes on after the switch went off: a click turns it back on.
    element('record').title = t(recording === 'on' && !view.recordingEnabled ? 'record.offTitle' : `record.${recording}Title`);
    if (languageChanged || !view?.controlPending) element('setting-hint').textContent = t(view?.lifecycle !== 'off' ? 'settings.hintOn' : 'settings.hintOff');
    element('notice').classList.toggle('approval', Boolean(view?.approval));
    if (view?.status?.reason !== resolvedProviderError) resolvedProviderError = undefined;
    if (view?.approval) renderApproval(view.approval);
    else if (view?.historyFailed) element('notice').textContent = t('history.saveFailed');
    else if (providerError.test(view?.status?.reason)) element('notice').textContent = resolvedProviderError ? '' : t('error.provider');
    else element('notice').textContent = view?.status?.reason ?? '';
    // Rebuilding select options on every 150 ms poll dismisses an open native menu.
    if (!element('model-sheet').hidden && (languageChanged || wasLocked !== modelLocked())) renderModelSheet();
  }
});
const talk = document.getElementById('talk');
let pointer = null;
talk.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.isPrimary === false) return;
  pointer = event.pointerId;
  talk.setPointerCapture(pointer);
  window.amphionlivePet.pointer('down', {x:event.screenX, y:event.screenY});
});
talk.addEventListener('pointermove', event => {
  if (event.pointerId === pointer) window.amphionlivePet.pointer('move', {x:event.screenX, y:event.screenY});
});
talk.addEventListener('pointerup', event => {
  if (event.pointerId !== pointer) return;
  pointer = null;
  window.amphionlivePet.pointer('up', {x:event.screenX, y:event.screenY});
});
for (const type of ['pointercancel', 'lostpointercapture']) talk.addEventListener(type, () => {
  if (pointer === null) return;
  pointer = null;
  window.amphionlivePet.pointer('cancel');
});
window.addEventListener('blur', () => {
  pointer = null;
  window.amphionlivePet.pointer('cancel');
});
// Keyboard activation is explicit; pointer clicks are classified by the main process.
talk.addEventListener('click', event => { if (event.detail === 0) window.amphionlivePet.talk(); });
document.addEventListener('contextmenu', event => { event.preventDefault(); window.amphionlivePet.menu(); });
