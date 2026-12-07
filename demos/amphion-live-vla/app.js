import { Playback, validateManifest } from './player.mjs';
import { PageLanguage } from './assets/i18n.mjs';

const i18n = new PageLanguage();

const $ = id => document.getElementById(id);
const player = new Playback();
const cases = {
  bowl: { title: '打开上层抽屉\n并放入碗', description: '从打开抽屉到放置物体，观察模型怎样把任务语音转化为连续动作。', question: 'Where is the bowl now?' },
  drawer: { title: '打开中间抽屉', description: '机器人结合任务语音与摄像头画面，接近柜子、抓住把手并拉开抽屉。', question: 'Is the middle drawer open?' },
};
let manifest, active = 'bowl', act = 'observe', timer, speed = 1;
let introPhase = 'idle', introToken = 0;
let hold = false, askingPermission = false, recorder, stream, recordTimer, recordingURL, discardRecording = false;

function notice(message) { i18n.text($('notice'), message); $('notice').hidden = !message; }
function setTabs(selector, key, value) {
  document.querySelectorAll(selector).forEach(button => {
    const selected = button.dataset[key] === value;
    button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
  });
}
function renderFrame() {
  if (!manifest) return;
  const item = manifest.cases[active], frame = item.frames[player.frame];
  const historical = player.mode === 'replay';
  const imagePath = new URL(frame.src, location.href).href;
  if ($('rollout').src !== imagePath) $('rollout').src = frame.src;
  i18n.attribute($('rollout'), 'alt', `${cases[active].title.replace('\n', '')}：历史记录第 ${player.frame + 1} 帧`);
  $('rollout').hidden = !historical || player.comparing;
  $('compare-grid').hidden = !historical || !player.comparing;
  $('live-placeholder').hidden = historical;
  $('center-play').hidden = !historical || player.playing || player.comparing || introPhase === 'playing';
  $('frame-stamp').hidden = !historical || player.comparing;
  i18n.text($('frame-stamp'), `KEYFRAME ${String(player.frame + 1).padStart(2, '0')} / ${player.count}`);
  i18n.text($('frame-count'), `${player.frame + 1} / ${player.count} 帧`);
  $('scrubber').value = player.frame;
  $('outcome').hidden = !historical || player.comparing || player.frame !== player.count - 1 || item.report.success !== true;
  $('play-toggle').querySelector('use').setAttribute('href', player.playing || introPhase === 'playing' ? '#i-pause' : '#i-play');
  i18n.text($('play-toggle').querySelector('span'), introPhase === 'playing' ? '暂停录音' : introPhase === 'paused' ? '继续录音' : player.playing ? '暂停回放' : player.frame === player.count - 1 ? '重新听令与操作' : introPhase === 'idle' && player.frame === 0 ? '播放完整演示' : '继续操作回放');
  $('compare-toggle').setAttribute('aria-pressed', String(player.comparing));
  i18n.text($('compare-toggle'), player.comparing ? '返回回放' : '前后对照');
  renderPrelude();
}
function audioTime(value) { return `0:${String(Math.floor(Number.isFinite(value) ? value : 0)).padStart(2, '0')}`; }
function renderPrelude() {
  if (!manifest) return;
  const audio = $('instruction-audio');
  const duration = manifest.cases[active].instruction_audio.duration_seconds;
  $('audio-progress').value = (audio.currentTime || 0) / duration;
  i18n.text($('audio-time'), `${audioTime(audio.currentTime)} / ${audioTime(duration)}`);
  $('audio-toggle').querySelector('use').setAttribute('href', introPhase === 'playing' ? '#i-pause' : '#i-play');
  i18n.attribute($('audio-toggle'), 'aria-label', introPhase === 'playing' ? '暂停任务录音' : introPhase === 'paused' ? '继续任务录音' : '播放任务录音');
  i18n.text($('audio-stage'), introPhase === 'playing' ? '正在播放指令录音' : introPhase === 'paused' ? '指令录音已暂停' : introPhase === 'ready' ? '录音已播完 · 操作回放' : '先播放录音，再播放操作');
  $('sequence-audio').classList.toggle('current', ['idle', 'playing', 'paused'].includes(introPhase) && player.frame === 0);
  $('sequence-action').classList.toggle('current', (introPhase === 'ready' || player.frame > 0) && player.frame < player.count - 1);
  $('sequence-result').classList.toggle('current', player.frame === player.count - 1);
  $('instruction-playback').classList.toggle('is-speaking', introPhase === 'playing');
}
function resetPrelude() {
  introToken++; introPhase = 'idle';
  $('instruction-audio').onended = null; $('instruction-audio').pause();
  try { $('instruction-audio').currentTime = 0; } catch { /* Metadata not loaded. */ }
}
async function beginPrelude(resume = false) {
  if (!manifest || player.mode !== 'replay') return;
  clearTimeout(timer); player.seek(0);
  const audio = $('instruction-audio');
  const token = ++introToken;
  if (!resume) audio.currentTime = 0;
  introPhase = 'playing'; renderFrame();
  audio.onended = () => {
    if (token !== introToken || player.mode !== 'replay') return;
    introPhase = 'ready'; player.play(); renderFrame(); scheduleFrame();
  };
  try {
    await audio.play();
  } catch (error) {
    if (token !== introToken) return;
    introPhase = 'paused'; renderFrame();
    notice(error.name === 'NotAllowedError' ? '浏览器阻止了音频播放。请再次点击播放任务录音。' : '任务录音未能播放，未自动开始操作回放。请检查音频资源或重新点击播放。');
  }
}
function scheduleFrame() {
  clearTimeout(timer);
  if (!player.playing) return;
  timer = setTimeout(() => { player.advance(); renderFrame(); scheduleFrame(); }, manifest.cases[active].frames[player.frame].display_duration_ms / speed);
}
function togglePlayback() {
  if (!manifest) return;
  if (introPhase === 'playing') { introToken++; $('instruction-audio').pause(); introPhase = 'paused'; renderFrame(); return; }
  if (introPhase === 'paused') { beginPrelude(true); return; }
  if (player.frame === player.count - 1 || (player.frame === 0 && introPhase === 'idle')) { beginPrelude(); return; }
  if (player.playing) player.pause(); else player.play();
  renderFrame(); scheduleFrame();
}
function selectCase(key) {
  if (!manifest || !cases[key]) return;
  clearTimeout(timer); resetPrelude(); stopRecording(false); active = key;
  const item = manifest.cases[key]; player.load(item.frames.length);
  i18n.text($('task-title'), cases[key].title); $('task-title').style.whiteSpace = 'pre-line';
  i18n.text($('task-description'), cases[key].description);
  i18n.text($('task-id'), `TASK ${String(item.report.task_index).padStart(2, '0')}`);
  i18n.text($('instruction'), item.report.task.charAt(0).toUpperCase() + item.report.task.slice(1) + '.');
  $('instruction-audio').src = item.instruction_audio.src;
  $('instruction-audio').load();
  $('scrubber').max = item.frames.length - 1;
  $('compare-start').src = `assets/${key}-start.png`; $('compare-end').src = `assets/${key}-final.png`;
  $('report-link').href = `assets/${key}-report.json`;
  i18n.text($('technical-case'), `LIBERO-GOAL · task ${item.report.task_index} · init ${item.report.init_index} · seed ${item.report.seed}`);
  i18n.text($('technical-chunks'), item.report.action_chunks);
  renderAct(); renderFrame();
}
function selectMode(mode) {
  stopRecording(false); resetPrelude(); clearTimeout(timer); player.setMode(mode);
  setTabs('[data-mode]', 'mode', mode); $('stage-panel').setAttribute('aria-labelledby', `mode-${mode}`);
  const replay = mode === 'replay';
  $('replay-controls').hidden = !replay; $('live-controls').hidden = replay;
  $('instruction-playback').hidden = !replay; $('sequence-strip').hidden = !replay;
  i18n.text($('media-badge'), replay ? '历史操作记录' : '现场后端未连接');
  i18n.text($('source-label'), replay ? 'expanded300 · 历史模型自主执行' : '等待当前会话 · 不播放历史画面');
  i18n.text($('instruction-label'), replay ? 'ELLSA 同任务指令录音' : '任务口令示例 · 不是识别结果');
  $('instruction-note').hidden = replay;
  i18n.text($('instruction-note'), replay ? '' : '录音按钮只采集声音，不推断任务或停止意图。');
  i18n.text($('mode-explanation'), replay ? '当前为 2026-11-03 操作记录，不是现场运行。' : '本地界面预览 · 尚未接入模型、实时画面和执行控制。');
  i18n.text($('panel-status'), replay ? '已保存的真实操作' : '等待模型连接');
  notice(''); renderFrame(); renderAct();
}
function renderAct() {
  const observing = act === 'observe', replay = player.mode === 'replay';
  setTabs('[data-act]', 'act', act); $('act-content').setAttribute('aria-labelledby', `act-${act}`);
  $('act-icon').querySelector('use').setAttribute('href', observing ? '#i-chat' : '#i-stop');
  i18n.text($('act-title'), observing ? '动作改变画面，回答跟随状态' : '新的停止意图，介入当前执行');
  i18n.text($('example-text'), observing ? cases[active].question : 'Stop.');
  i18n.text($('output-label'), observing ? '模型原始回答' : '模型停止意图 / 执行取消事件');
  i18n.text($('raw-output'), replay
    ? observing ? '这段历史操作记录没有问答输出。' : '这段历史操作记录没有语音停止事件。'
    : observing ? '尚未收到模型回答。' : '尚未产生模型意图或取消事件。');
  i18n.text($('output-note'), observing ? '现场接通后展示原文及其所依据的画面。' : '播放暂停不等于机器人停止；人工急停单独标记。');
}
function showScript() {
  const observing = act === 'observe';
  i18n.text($('script-title'), observing ? '第一幕 · 操作与问答' : '第二幕 · 停止介入');
  const steps = observing ? [
    ['用声音下达任务', $('instruction').textContent],
    ['动作过程中提问', `说出 “${cases[active].question}”。模型读取提问对应的真实视觉快照，回答原文与快照一起显示。`],
    ['场景改变后，再问一次', '重复同一个问题。展示两次真实回答与各自依据的画面，不预填标准答案。'],
  ] : [
    ['重新准备同一任务', '由现场录音启动新的模型动作，不续播之前的历史轨迹。'],
    ['在你选择的时机说 Stop', '等待 Amphion live VLA 的真实停止意图。录音松开或按钮点击都不直接触发语音取消。'],
    ['观察行为变化', '分别显示模型原文、队列取消与制动时刻。取消锁存，直到结束或重新准备。'],
  ];
  $('script-steps').replaceChildren(...steps.map(([title, text]) => {
    const li = document.createElement('li'), strong = document.createElement('strong');
    i18n.text(strong, title); li.append(strong, i18n.textNode(text)); return li;
  }));
  i18n.text($('script-boundary'), observing
    ? '当前问答尚未接通；已有底层抽屉的离线问答结果不能当作上层抽屉的现场能力。'
    : '当前语音取消尚未接通；制动不等于完全静止，也不代表动作分支已学会自主停止。');
  $('script-dialog').showModal();
}
function wireTabs(selector, key, callback) {
  const buttons = [...document.querySelectorAll(selector)];
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => callback(button.dataset[key]));
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      callback(buttons[next].dataset[key]); buttons[next].focus();
    });
  });
}
wireTabs('[data-mode]', 'mode', selectMode);
wireTabs('[data-act]', 'act', value => { act = value; renderAct(); });
$('task-select').addEventListener('change', event => selectCase(event.target.value));
$('play-toggle').addEventListener('click', togglePlayback); $('center-play').addEventListener('click', togglePlayback);
$('replay').addEventListener('click', () => { resetPrelude(); player.seek(0); renderFrame(); scheduleFrame(); });
$('scrubber').addEventListener('input', event => { resetPrelude(); player.seek(Number(event.target.value)); renderFrame(); scheduleFrame(); });
$('compare-toggle').addEventListener('click', () => { resetPrelude(); player.compare(); renderFrame(); scheduleFrame(); });
$('audio-toggle').addEventListener('click', () => { if (introPhase === 'playing' || introPhase === 'paused') togglePlayback(); else beginPrelude(); });
$('instruction-audio').addEventListener('timeupdate', renderPrelude);
$('instruction-audio').addEventListener('error', () => { if (introPhase === 'playing') { resetPrelude(); renderFrame(); notice('任务录音加载失败，操作回放未自动开始。'); } });
$('speed-select').addEventListener('change', event => { speed = Number(event.target.value); scheduleFrame(); });
$('show-details').addEventListener('click', () => { $('technical-details').open = true; $('technical-details').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); });
$('open-script').addEventListener('click', showScript); $('utterance-example').addEventListener('click', showScript);
$('close-script').addEventListener('click', () => $('script-dialog').close());
$('script-dialog').addEventListener('click', event => { if (event.target === $('script-dialog')) { const r = event.target.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) event.target.close(); } });
$('go-live').addEventListener('click', () => { $('script-dialog').close(); selectMode('live'); $('mode-live').focus(); $('workspace').scrollIntoView(); });
$('expand-view').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) { await document.exitFullscreen(); return; }
    if ($('viewer').classList.contains('is-expanded')) { $('viewer').classList.remove('is-expanded'); return; }
    if ($('viewer').requestFullscreen) await $('viewer').requestFullscreen(); else $('viewer').classList.add('is-expanded');
  } catch { $('viewer').classList.toggle('is-expanded'); }
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') $('viewer').classList.remove('is-expanded'); });
$('connect-runtime').addEventListener('click', async () => {
  const button = $('connect-runtime'); button.disabled = true; i18n.text(button, '检查中…');
  const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 5000);
  try {
    const response = await fetch('api/runtime/status', { signal: abort.signal, cache: 'no-store' });
    if (!response.ok) throw new Error('接口不可用');
    const status = await response.json();
    if (status.mode !== 'local_showcase' || status.runtime_connected !== false) throw new Error('接口契约不匹配');
    notice('本地服务正常。这个版本未连接 GPU3：准备场景、模型问答与语音取消暂不可用。');
    i18n.text($('runtime-detail'), '本地服务正常 · 真实模型未连接');
  } catch (error) {
    notice(error.name === 'AbortError' ? '连接检查超时。请确认本地服务仍在运行。' : '无法读取现场后端。请通过 python3 serve.py 打开本地预览；本页不会将历史回放当作现场画面。');
  } finally { clearTimeout(timeout); button.disabled = false; i18n.text(button, '重新检查连接'); }
});

// Browser microphone only. No transcription, intent inference, upload or robot action.
async function startRecording() {
  if (player.mode !== 'live' || askingPermission || recorder?.state === 'recording') return;
  hold = true; askingPermission = true;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    i18n.text($('record-status'), '此浏览器不支持录音，或页面不是安全来源。请使用 localhost 上的新版本 Safari / Chrome。'); hold = false; askingPermission = false; return;
  }
  i18n.text($('record-status'), '正在请求麦克风权限；请在授权后继续按住按钮。');
  let acquired;
  try {
    acquired = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!hold || player.mode !== 'live') { acquired.getTracks().forEach(track => track.stop()); i18n.text($('record-status'), '权限已处理。重新按住按钮开始录音。'); return; }
    stream = acquired; discardRecording = false;
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
    const current = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); recorder = current;
    const chunks = [];
    current.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    current.addEventListener('error', () => { stopRecording(false); i18n.text($('record-status'), '浏览器录音失败。麦克风已关闭，可重新录制。'); });
    current.addEventListener('stop', () => {
      acquired.getTracks().forEach(track => track.stop());
      if (discardRecording || !chunks.length || player.mode !== 'live') return;
      const blob = new Blob(chunks, { type: current.mimeType || mimeType || 'audio/webm' });
      if (recordingURL) URL.revokeObjectURL(recordingURL);
      recordingURL = URL.createObjectURL(blob); $('record-audio').src = recordingURL;
      $('download-recording').href = recordingURL;
      $('download-recording').download = `microphone-recording.${blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'}`;
      $('record-preview').hidden = false; i18n.text($('record-status'), '录音已保留在当前浏览器，可试听或保存。未发送给模型。');
    });
    current.start(); $('record-button').classList.add('is-recording'); i18n.text($('record-button').querySelector('span'), '松开结束');
    i18n.text($('record-status'), '正在录制本机声音，最长 10 秒。仅本地试听。');
    recordTimer = setTimeout(() => stopRecording(true), 10000);
  } catch (error) {
    acquired?.getTracks().forEach(track => track.stop()); hold = false;
    i18n.text($('record-status'), error.name === 'NotAllowedError' ? '麦克风权限未开启。请在浏览器的网站设置中允许麦克风后重试。' : error.name === 'NotFoundError' ? '没有找到麦克风，请检查音频设备。' : '麦克风无法启动，请检查设备是否被占用。');
  } finally { askingPermission = false; }
}
function stopRecording(save) {
  hold = false; clearTimeout(recordTimer);
  if (!save) discardRecording = true;
  if (recorder?.state === 'recording') recorder.stop();
  stream?.getTracks().forEach(track => track.stop()); stream = null;
  $('record-button').classList.remove('is-recording'); i18n.text($('record-button').querySelector('span'), '按住说话');
}
$('record-button').addEventListener('pointerdown', event => { if (event.button !== 0) return; event.preventDefault(); $('record-button').setPointerCapture(event.pointerId); startRecording(); });
$('record-button').addEventListener('pointerup', () => stopRecording(true));
$('record-button').addEventListener('pointercancel', () => stopRecording(false));
$('record-button').addEventListener('contextmenu', event => event.preventDefault());
$('record-button').addEventListener('keydown', event => { if ([' ', 'Enter'].includes(event.key)) { event.preventDefault(); if (!event.repeat) startRecording(); } });
$('record-button').addEventListener('keyup', event => { if ([' ', 'Enter'].includes(event.key)) { event.preventDefault(); stopRecording(true); } });
window.addEventListener('blur', () => stopRecording(false));
document.addEventListener('visibilitychange', () => { if (document.hidden) { player.pause(); clearTimeout(timer); if (introPhase === 'playing') { introToken++; $('instruction-audio').pause(); introPhase = 'paused'; } renderFrame(); stopRecording(false); } });
window.addEventListener('pagehide', () => { resetPrelude(); stopRecording(false); if (recordingURL) URL.revokeObjectURL(recordingURL); });
$('rollout').addEventListener('error', () => { player.pause(); clearTimeout(timer); notice('这一帧未能加载，回放已暂停。请检查 assets/frames 资源。'); });

async function load() {
  try {
    const response = await fetch('assets/playback.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    manifest = validateManifest(await response.json());
    $('play-toggle').disabled = false; selectCase('bowl');
    for (const item of Object.values(manifest.cases)) for (const frame of item.frames) { const image = new Image(); image.src = frame.src; }
  } catch (error) {
    $('center-play').hidden = true; $('replay').disabled = true; $('compare-toggle').disabled = true; $('scrubber').disabled = true;
    notice(`操作记录加载失败：${error.message}。请通过本地 HTTP 服务打开，不要直接双击 HTML。`);
  }
}
load();
