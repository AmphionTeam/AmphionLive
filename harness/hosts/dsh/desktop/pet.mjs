import {Transcript} from './transcript.mjs';
const bubbleMode = new URLSearchParams(location.search).has('bubble');
const detailsMode = new URLSearchParams(location.search).has('details');
// Only the visible surface plays the clip: the pet, or the voice window's avatar.
const video = bubbleMode ? null : document.querySelector(detailsMode ? '.avatar video' : '#pet video');
document.getElementById('pet').hidden = detailsMode || bubbleMode;
document.getElementById('speech').hidden = !bubbleMode;
document.getElementById('details').hidden = !detailsMode;
let clip;
let currentView;
const STATUS = {hearing:'在听你说', speaking:'正在说', working:'工作中', waiting:'等你确认'};
/** The pet's one-line status; with voice off it only shows on hover. */
function petStatus(view) {
  if (!view) return '尚未连接会话';
  if (view.controlPending) return '处理中…';
  if (view.lifecycle === 'off') return '点我开始语音 · 右键更多';
  if (view.lifecycle === 'connecting') return '连接中…';
  if (view.lifecycle === 'stopping') return '停止中…';
  if (view.status?.state === 'unavailable') return '语音暂不可用';
  if (view.status?.muted && clip !== 'speaking') return '麦克风已静音 · Ctrl+Shift+M';
  return STATUS[clip] ?? (view.talkMode === 'push' ? `按住 ${view.pttKey ?? 'F8'} 说话` : '聆听中');
}
function modeHint(view) {
  if (!view) return '在 DSH 中打开一个会话';
  if (view.lifecycle === 'off') return '点击下方按钮开始，对话会发送到这个会话';
  if (view.lifecycle === 'connecting') return '正在建立语音连接';
  if (view.lifecycle === 'stopping') return '正在收尾';
  if (view.status?.muted) return '麦克风已静音，按 Ctrl+Shift+M 或右键菜单取消';
  return view.talkMode === 'push'
    ? `按住 ${view.pttKey ?? 'F8'} 说话，轻按说一句`
    : '直接说话即可，随时可以打断';
}
function renderApproval(approval) {
  const notice = element('notice');
  const part = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  const words = part('div', 'approval-words', '请说 ');
  words.append(part('b', '', approval.approveWord), ' 或 ', part('b', '', approval.denyWord));
  notice.replaceChildren(
    part('div', 'approval-title', '等待你的确认'),
    part('div', 'approval-tool', approval.title),
    ...(approval.summary ? [part('div', 'approval-summary', approval.summary)] : []),
    words
  );
}
const setLabel = (id, text) => { element(id).querySelector('.label').textContent = text; };
document.getElementById('voice-control').onclick = () => window.livecodePet.command(currentView?.lifecycle === 'off' ? 'start' : 'stop');
document.getElementById('pet-mode').onclick = () => window.livecodePet.command('mode-pet');
const transcript = new Transcript();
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
      label.textContent = line.role === 'user' ? '你' : line.role === 'assistant' ? 'LiveCode' : '提示';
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
element('earlier').onclick = () => window.livecodePet.loadHistory(transcript.beforeSeq);
for (const action of ['devices', 'voice']) element(action).onclick = () => {
  element('setting-hint').textContent = '请在 DSH 中完成选择。';
  window.livecodePet.command(action);
};
element('record').onclick = () => window.livecodePet.command(currentView.recordingEnabled ? 'record-off' : 'record-on');
window.livecodePet.history(value => {
  if (!transcript.merge(value)) return;
  element('history-error').textContent = '';
  renderConversation(value.older);
});
window.livecodePet.historyError(message => { element('history-error').textContent = `对话加载失败：${message}`; });
window.livecodePet.subscribe(view => {
  if (bubbleMode) {
    element('speech-text').textContent = view.bubbleText;
    element('speech').classList.toggle('below', view.below);
    element('speech').style.setProperty('--tail', `${view.tail - 10}px`);
    return;
  }
  currentView = view;
  const label = view?.primaryLabel ?? '尚未连接会话';
  talk.setAttribute('aria-label', label);
  talk.setAttribute('aria-disabled', String(!view?.primaryEnabled));
  talk.title = `${label}；拖动可移动，右键打开菜单`;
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
    document.getElementById('state').textContent = view ? view.controlPending ? '正在处理语音操作…' : ({off:'语音未开启', connecting:'正在连接语音…', stopping:'正在停止语音…', on: view.working ? '后台任务执行中' : ({speaking:'正在播报', hearing:'正在听你说话', listening:'正在聆听', unavailable:'语音暂不可用'}[view.status?.state] ?? '语音已连接')})[view.lifecycle] : '尚未连接会话';
    document.getElementById('session').textContent = view ? `绑定会话：${view.sessionTitle ?? '未命名会话'}\n${view.selectedSessionId}\n语音任务会发送到此会话。\n${view.lifecycle === 'off' ? '如需换会话，请先在 DSH 中选择目标会话。' : '语音期间切换 DSH 会话不会改变此绑定；请先停止语音，再选择目标会话。'}` : '';
    transcript.select(view?.selectedSessionId);
    transcript.caption(view?.caption);
    renderConversation();
    element('session-title').textContent = view?.sessionTitle ?? '尚未绑定会话';
    for (const id of ['devices', 'voice']) element(id).disabled = !view || view.controlPending || view.lifecycle !== 'off';
    element('record').disabled = !view || view.controlPending;
    setLabel('record', view?.recordingEnabled ? '录制中' : '开启录制');
    element('record').classList.toggle('on', Boolean(view?.recordingEnabled));
    element('record').title = view?.recordingEnabled ? '点击关闭录制' : '把下次语音会话录制为数据集';
    if (!view?.controlPending) element('setting-hint').textContent = view?.lifecycle !== 'off' ? '设备和音色请在停止语音后选择；录制设置在下次启动时生效。' : '录制设置在下次启动语音时生效。';
    element('notice').classList.toggle('approval', Boolean(view?.approval));
    if (view?.approval) renderApproval(view.approval);
    else element('notice').textContent = view?.historyFailed ? '语音记录保存失败，请留意当前转录，历史中可能缺失这一段。' : view?.status?.reason ?? '';
  }
});
const talk = document.getElementById('talk');
let pointer = null;
talk.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.isPrimary === false) return;
  pointer = event.pointerId;
  talk.setPointerCapture(pointer);
  window.livecodePet.pointer('down', {x:event.screenX, y:event.screenY});
});
talk.addEventListener('pointermove', event => {
  if (event.pointerId === pointer) window.livecodePet.pointer('move', {x:event.screenX, y:event.screenY});
});
talk.addEventListener('pointerup', event => {
  if (event.pointerId !== pointer) return;
  pointer = null;
  window.livecodePet.pointer('up', {x:event.screenX, y:event.screenY});
});
for (const type of ['pointercancel', 'lostpointercapture']) talk.addEventListener(type, () => {
  if (pointer === null) return;
  pointer = null;
  window.livecodePet.pointer('cancel');
});
window.addEventListener('blur', () => {
  pointer = null;
  window.livecodePet.pointer('cancel');
});
// Keyboard activation is explicit; pointer clicks are classified by the main process.
talk.addEventListener('click', event => { if (event.detail === 0) window.livecodePet.talk(); });
document.addEventListener('contextmenu', event => { event.preventDefault(); window.livecodePet.menu(); });
