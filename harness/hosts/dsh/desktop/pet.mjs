import {Transcript} from './transcript.mjs';
import {petLanguage, petMessages} from './messages.mjs';
const language = petLanguage(new URLSearchParams(location.search).get('lang'));
const t = petMessages(language);
document.documentElement.lang = language;
for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
for (const name of ['aria-label', 'title'])
  for (const node of document.querySelectorAll(`[data-i18n-${name}]`)) node.setAttribute(name, t(node.getAttribute(`data-i18n-${name}`)));
const bubbleMode = new URLSearchParams(location.search).has('bubble');
const detailsMode = new URLSearchParams(location.search).has('details');
// Only the visible surface plays the clip: the pet, or the voice window's avatar.
const video = bubbleMode ? null : document.querySelector(detailsMode ? '.avatar video' : '#pet video');
document.getElementById('pet').hidden = detailsMode || bubbleMode;
document.getElementById('speech').hidden = !bubbleMode;
document.getElementById('details').hidden = !detailsMode;
let clip;
let currentView;
const STATUS = {hearing:t('status.hearing'), speaking:t('status.speaking'), working:t('status.working'), waiting:t('status.waiting')};
/** The pet's one-line status; with voice off it only shows on hover. */
function petStatus(view) {
  if (!view) return t('status.noSession');
  if (view.controlPending) return t('status.pending');
  if (view.lifecycle === 'off') return t('status.off');
  if (view.lifecycle === 'connecting') return t('status.connecting');
  if (view.lifecycle === 'stopping') return t('status.stopping');
  if (view.status?.state === 'unavailable') return t('status.unavailable');
  if (view.status?.muted && clip !== 'speaking') return t('status.muted');
  return STATUS[clip] ?? (view.talkMode === 'push' ? t('status.push', {key: view.pttKey ?? 'F8'}) : t('status.listening'));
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
const transcript = new Transcript(t);
const element = id => document.getElementById(id);
let rendered;
function renderConversation(older = false) {
  const rows = transcript.rows();
  const signature = JSON.stringify([rows, transcript.live, transcript.beforeSeq, transcript.complete]);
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
window.amphionlivePet.history(value => {
  if (!transcript.merge(value)) return;
  element('history-error').textContent = '';
  renderConversation(value.older);
});
window.amphionlivePet.historyError(message => { element('history-error').textContent = t('history.failed', {message}); });
window.amphionlivePet.subscribe(view => {
  if (bubbleMode) {
    element('speech-text').textContent = view.bubbleText;
    element('speech').classList.toggle('below', view.below);
    element('speech').style.setProperty('--tail', `${view.tail - 10}px`);
    return;
  }
  currentView = view;
  const label = view?.primaryLabel ?? t('status.noSession');
  talk.setAttribute('aria-label', label);
  talk.setAttribute('aria-disabled', String(!view?.primaryEnabled));
  talk.title = t('talk.title', {label});
  const next = view?.lifecycle !== 'on' ? 'idle'
    : view.status?.state === 'speaking' ? 'speaking'
    : view.approval ? 'waiting'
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
  element('pet-status-text').textContent = petStatus(view);
  if (detailsMode) {
    const control = document.getElementById('voice-control');
    control.querySelector('.label').textContent = label;
    control.disabled = !view?.primaryEnabled;
    element('mode-hint').textContent = modeHint(view);
    document.getElementById('state').textContent = view ? view.controlPending ? t('state.pending') : ({off:t('state.off'), connecting:t('state.connecting'), stopping:t('state.stopping'), on: view.working ? t('state.working') : ({speaking:t('state.speaking'), hearing:t('state.hearing'), listening:t('state.listening'), unavailable:t('state.unavailable')}[view.status?.state] ?? t('state.on'))})[view.lifecycle] : t('status.noSession');
    document.getElementById('session').textContent = view ? [t('session.bound', {title: view.sessionTitle ?? t('session.untitled')}), view.selectedSessionId, t('session.sends'), t(view.lifecycle === 'off' ? 'session.changeOff' : 'session.changeOn')].join('\n') : '';
    transcript.select(view?.selectedSessionId);
    transcript.caption(view?.caption);
    renderConversation();
    element('session-title').textContent = view?.sessionTitle ?? t('session.none');
    for (const id of ['devices', 'voice']) element(id).disabled = !view || view.controlPending || view.lifecycle !== 'off';
    element('record').disabled = !view || view.controlPending;
    setLabel('record', t(view?.recordingEnabled ? 'record.on' : 'record.off'));
    element('record').classList.toggle('on', Boolean(view?.recordingEnabled));
    element('record').title = t(view?.recordingEnabled ? 'record.onTitle' : 'record.offTitle');
    if (!view?.controlPending) element('setting-hint').textContent = t(view?.lifecycle !== 'off' ? 'settings.hintOn' : 'settings.hintOff');
    element('notice').classList.toggle('approval', Boolean(view?.approval));
    if (view?.approval) renderApproval(view.approval);
    else element('notice').textContent = view?.historyFailed ? t('history.saveFailed') : view?.status?.reason ?? '';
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
