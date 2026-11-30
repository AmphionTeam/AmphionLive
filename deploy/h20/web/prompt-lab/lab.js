import {AudioIO, audioSupport} from './shared/audio.js';
import {Auth} from './shared/auth.js';
import {buildSocketUrl, defaultServerUrl, VOICES} from './shared/client.js';
import {connect, hash, localModel, readWav, wavBlob} from './protocol.js';

const byId = id => document.getElementById(id);
const form = byId('lab');
const error = byId('error');
const source = byId('source');
const auth = new Auth();
let account;
let savedRule;
let accountPending = false;
let loadedAccount = false;
let editorChanged = false;
let displayedMode;
let promptModes = ['append', 'replace_qa'];
const drafts = {};
const cases = {
  常识: '用一句话解释高铁和地铁的区别。',
  实时: '深圳现在下雨吗？如果查不到，请直接告诉我。',
  委派: '帮我读一下工作区里的 README.md，告诉我第一行是什么。',
  记忆: '我习惯使用哪种编程语言？',
};
const decodeKeys = ['start_pad_bias', 'opening_pad_bias', 'bias_window', 'yield_window',
  'yield_threshold', 'min_user_speech_frames'];
let config;
let active;
let cancelled;
let busy = false;
let current = {};
let results = {};

function showError(message = '') {
  error.textContent = message;
  error.hidden = !message;
}

const panels = Object.fromEntries(['a', 'b'].map(key => {
  const panel = byId('result').content.firstElementChild.cloneNode(true);
  const get = selector => panel.querySelector(selector);
  get('h3').textContent = key === 'a' ? 'A 组 · 默认规则' : 'B 组 · 我的规则';
  get('.reply').dataset.empty = 'true';
  const tools = get('.result-tools');
  const toolText = get('.tool-text');
  const finish = get('.finish-group');
  finish.onclick = () => { if (active?.key === key) active.session.stop(); };
  toolText.placeholder = '结果正文';
  get('.send-tool').onclick = () => {
    const text = toolText.value.trim();
    if (!text) return showError('请输入委派结果正文。');
    if (active?.key !== key || !active.session.text(`result ${get('.tool-state').value}\n${text}`, 'tool')) {
      return showError('该组会话已结束。');
    }
    toolText.value = '';
    showError();
  };
  byId('results').append(panel);
  return [key, {state: get('.result-state'), reply: get('.reply'), metrics: get('.metrics'), sub: get('.result-sub'),
    events: get('.events'), audio: get('audio'), title: get('h3'), tools, finish}];
}));

for (const voice of VOICES) byId('voice').add(new Option(voice.label, voice.id));

/** A row of buttons that mirrors a hidden <select>: same value, same disabled options, same change event. */
function segmented(selectId, boxId) {
  const select = byId(selectId);
  const box = byId(boxId);
  const paint = () => {
    box.replaceChildren(...[...select.options].filter(option => !option.hidden).map(option => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.textContent = option.textContent;
      button.setAttribute('aria-checked', String(option.value === select.value));
      button.disabled = option.disabled || select.disabled;
      button.onclick = () => {
        if (select.value === option.value) return;
        select.value = option.value;
        select.dispatchEvent(new Event('change'));
        paint();
      };
      return button;
    }));
  };
  return paint;
}
const paintPromptMode = segmented('prompt-mode', 'prompt-mode-seg');
const paintInputMode = segmented('input-mode', 'input-mode-seg');

function setState(element, state, text) {
  element.dataset.state = state;
  element.textContent = text;
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function jsonInput(id, fallback) {
  const field = byId(id);
  if (!field.value.trim()) return fallback;
  try { return JSON.parse(field.value); }
  catch { throw new Error(`${field.labels[0].textContent.trim()}的 JSON 无效。`); }
}

function renderPrompt() {
  if (!config) return;
  const {contract} = config;
  const isQA = byId('mode').value === 'qa';
  const mode = byId('prompt-mode');
  mode.querySelector('[value="replace_qa"]').disabled = !isQA;
  const wantedMode = isQA ? mode.value : 'append';
  mode.value = wantedMode;
  const editor = byId('instructions');
  if (displayedMode !== wantedMode) {
    if (displayedMode) drafts[displayedMode] = editor.value;
    displayedMode = wantedMode;
    editor.value = drafts[wantedMode];
  }
  const replace = wantedMode === 'replace_qa';
  const instruction = editor.value.trim();
  const memories = byId('memories').value.split('\n').map(note => note.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const base = isQA ? contract.qa_system_prompt : contract.system_prompt;
  const block = !isQA && memories.length ? `\n\nSaved memories:\n${memories.map(note => '- ' + note).join('\n')}` : '';
  byId('base-prompt').textContent = base;
  byId('rendered').textContent = replace ? instruction : base + block +
    (instruction ? '\n\nConversation guidelines:\n' + instruction : '');
  byId('instructions-label').textContent = replace ? '整段规则（B 组用它替换默认规则）' : '追加的规则';
  editor.dataset.mode = wantedMode;
  byId('mode-help').textContent = replace
    ? '整段替换只用于语音问答：B 组不再使用默认规则，以下面全文为准。'
    : isQA ? '追加的规则接在默认规则后面，默认规则保持不变。' : '委派任务只支持追加规则。';
  byId('prompt-mode-row').hidden = !promptModes.includes('replace_qa');
  byId('prompt-preview').hidden = replace;
  byId('tool-details').hidden = isQA;
  byId('reset-prompt').hidden = !replace;
  byId('reset-prompt').disabled = busy || accountPending || editor.value === base;
  byId('tools').textContent = isQA ? '无会话工具' : JSON.stringify(contract.tool_schemas, null, 2);
  byId('count').textContent = `${[...instruction].length} / 4000 字符`;
  byId('account-handoff').disabled = busy || !instruction || !config.accountApp;
  paintPromptMode();
  if (config.production) {
    const saved = matchesProfile(savedRule, instruction, wantedMode);
    setState(byId('save-state'), accountPending ? 'pending' : saved ? 'saved' : savedRule ? 'changed' : 'draft',
      accountPending ? '处理中…' : saved ? '已保存到账号' : savedRule ? '有未保存的修改' : '未保存');
    byId('account-save').disabled = busy || accountPending || !account || !instruction || saved;
    byId('account-save').textContent = saved ? '已保存' : '保存到我的账号';
    byId('account-save').classList.toggle('btn-primary', !saved);
    byId('account-save').classList.toggle('btn-quiet', saved);
    byId('account-scope').textContent = !account ? '连接 AmphionLive-1.0 账号后才能保存。'
      : saved ? '规则已保存，只在「带规则试用」和这里的 B 组中生效，普通通话不受影响。'
      : '保存后才能测试 B 组。';
    form.querySelector('[value="b"]').disabled = busy || accountPending || !account || !saved;
    form.querySelector('[value="a"]').disabled = busy || accountPending || !account;
    byId('compare').disabled = busy || accountPending || !account || !saved || byId('input-mode').value === 'mic';
    byId('run-hint').textContent = busy ? '' : !account ? '先在右上角连接 AmphionLive-1.0 账号。'
      : !saved ? '先保存规则，才能测试 B 组或对比两组。'
      : byId('input-mode').value === 'mic' ? '麦克风一次只能测一组：先「只测 A 组」，再「只测 B 组」。' : '';
  } else {
    byId('save-state').hidden = true;
    byId('run-hint').textContent = byId('input-mode').value === 'mic' && !busy
      ? '麦克风一次只能测一组：先「只测 A 组」，再「只测 B 组」。' : '';
  }
  byId('memories').disabled = byId('session-tools').disabled = isQA || busy;
}

function matchesProfile(profile, instructions, mode) {
  return profile?.instructions === instructions && (profile.prompt_mode ?? 'append') === mode;
}

function accountHash(instructions, mode) {
  return hash(mode === 'replace_qa' ? 'qa_system\0' + instructions : instructions);
}

function updateControls() {
  const mic = byId('input-mode').value === 'mic';
  byId('text-fields').hidden = byId('input-mode').value !== 'text';
  byId('wav-fields').hidden = byId('input-mode').value !== 'wav';
  byId('mic-text-box').hidden = byId('send-mic').hidden = !mic || config?.production;
  byId('mic-help').hidden = !mic;
  byId('endpoints').hidden = source.value !== 'model';
  if (config) byId('environment').textContent = config.production
    ? '正式语音问答 · 测试通话计入你的账号用量，音频和文字按 AmphionLive-1.0 规则记录'
    : source.value === 'fixture'
      ? '模拟服务 · 只验证界面和协议，回复内容与规则无关'
      : '隔离模型 · 开始后核验服务端实际加载的规则';
  for (const control of form.querySelectorAll('input, select, textarea, button')) control.disabled = busy || !config;
  source.disabled = busy || !config;
  byId('compare').disabled ||= mic;
  byId('stop').disabled = !busy;
  byId('send-mic').disabled = !active;
  byId('mic-text').disabled = !active;
  byId('account-connect').disabled = busy || accountPending;
  paintInputMode();
  renderPrompt();
}

async function connectAccount() {
  if (busy || accountPending) return;
  accountPending = true;
  account = savedRule = undefined;
  setState(byId('account-dot'), 'busy', '');
  byId('account-status').textContent = '正在连接账号…';
  updateControls();
  try {
    await auth.refresh();
    const {profile, modes} = await auth.api('GET', '/auth/prompt-test');
    promptModes = Array.isArray(modes) && modes.length ? modes : ['append'];
    account = auth.user;
    savedRule = profile;
    const editor = byId('instructions');
    if (!loadedAccount && profile && !editorChanged) {
      const mode = profile.prompt_mode ?? 'append';
      byId('prompt-mode').value = mode;
      renderPrompt();
      editor.value = profile.instructions;
    }
    loadedAccount = true;
    byId('account-status').textContent = auth.displayName;
    setState(byId('account-dot'), 'on', '');
  } catch (failure) {
    setState(byId('account-dot'), failure.status === 401 ? 'off' : 'error', '');
    byId('account-status').textContent = failure.status === 401
      ? '未登录：先登录 AmphionLive-1.0，再回来连接' : '读取账号规则失败，请重试';
  } finally {
    byId('account-login').hidden = Boolean(account);
    byId('account-connect').textContent = account ? '重新读取' : '连接已登录账号';
    accountPending = false;
    updateControls();
  }
}

byId('account-connect').onclick = connectAccount;
byId('account-save').onclick = async () => {
  if (!account || busy || accountPending) return;
  const instructions = byId('instructions').value.trim();
  const prompt_mode = byId('prompt-mode').value;
  accountPending = true;
  showError();
  updateControls();
  try {
    const {profile} = await auth.api('POST', '/auth/prompt-test', {instructions, prompt_mode});
    if (!matchesProfile(profile, instructions, prompt_mode) || profile.sha256 !== await accountHash(instructions, prompt_mode)) {
      throw new Error('账号规则没有保存成功，请重试。');
    }
    savedRule = profile;
  } catch (failure) {
    showError(failure.message);
  } finally {
    accountPending = false;
    updateControls();
  }
};

function resultState(status) {
  if (/完整回复|已收到回复|会话已结束|工具调用/.test(status)) return 'done';
  if (/正在|进行中|排队/.test(status)) return 'running';
  return 'error';
}

function renderResult(key, result, delta = '') {
  const panel = panels[key];
  setState(panel.state, resultState(result.status), result.status);
  const text = result.replies.map(reply => reply.text).filter(Boolean);
  if (delta) text.push(delta);
  panel.reply.textContent = text.join('\n\n') || (result.ready ? '等待回复…' : '正在接通…');
  panel.reply.dataset.empty = String(!text.length);
  panel.sub.textContent = [result.source, result.ready?.model].filter(Boolean).join(' · ');
  const metrics = [result.firstAudio === null ? '' : `首音频 ${result.firstAudio} ms`,
    result.yieldAt === null ? '' : `打断 ${result.yieldAt} ms`,
    result.interruptedAt === undefined || result.yieldAt === null ? '' :
      `插话到打断 ${result.yieldAt - result.interruptedAt} ms`,
    result.followupAudioAt === undefined ? '' : `插话到新音频 ${result.followupAudioAt - result.interruptedAt} ms`];
  panel.metrics.replaceChildren(...metrics.filter(Boolean).map(text => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  const delegating = active?.key === key && result.ready && current.mode === 'delegation';
  panel.tools.hidden = !delegating;
  panel.finish.hidden = !delegating;
  if (panel.events.parentElement.open) updateEvents(key, result);
}

function updateEvents(key, result) {
  panels[key].events.textContent = result.events.map(event => JSON.stringify(event)).join('\n');
}

for (const [key, panel] of Object.entries(panels)) {
  panel.events.parentElement.addEventListener('toggle', () => {
    if (results[key]) updateEvents(key, results[key]);
  });
}

function prepare() {
  const mode = byId('mode').value;
  const memories = byId('memories').value.split('\n').map(note => note.trim()).filter(Boolean);
  if (mode === 'delegation' && (memories.length > 30 || memories.some(note => note.length > 500))) {
    throw new Error('记忆最多 30 条，每条最长 500 字符。');
  }
  const decode = jsonInput('decode', {});
  if (!decode || Array.isArray(decode) || typeof decode !== 'object') throw new Error('解码覆盖需要 JSON 对象。');
  for (const [key, value] of Object.entries(decode)) {
    if (!decodeKeys.includes(key)) throw new Error(`当前模型不支持覆盖 ${key}。`);
    const valid = ({
      bias_window: () => Array.isArray(value) && value.length === 2 && value.every(Number.isInteger)
        && value[0] >= 0 && value[0] <= value[1],
      yield_window: () => Number.isInteger(value) && value > 0 && value <= 100,
      yield_threshold: () => typeof value === 'number' && value >= 0 && value <= 1,
      min_user_speech_frames: () => Number.isInteger(value) && value >= 0 && value <= 100,
    })[key];
    if (valid ? !valid() : typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`解码参数 ${key} 的值无效。`);
    }
  }
  const sessionTools = mode === 'qa' ? [] : jsonInput('session-tools', []);
  if (!Array.isArray(sessionTools) || sessionTools.some(tool => !tool ||
      typeof tool.name !== 'string' || typeof tool.description !== 'string' ||
      !tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters))) {
    throw new Error('会话工具需要由 name、description、parameters 组成的 JSON 数组。');
  }
  const names = [...sessionTools, ...config.contract.tool_schemas].map(tool => tool.name);
  if (new Set(names).size !== names.length) throw new Error('会话工具与训练工具不能重名。');
  return {type: 'session.start', mode, voice: byId('voice').value, decode,
    ...(mode === 'delegation' ? {memories, session_tools: sessionTools} : {})};
}

async function run(key, params, player) {
  const panel = panels[key];
  if (panel.audio.src) URL.revokeObjectURL(panel.audio.src);
  panel.audio.removeAttribute('src');
  panel.audio.hidden = true;
  setState(panel.state, 'running', '正在连接');
  panel.events.textContent = '';
  panel.reply.textContent = '正在接通…';
  panel.reply.dataset.empty = 'true';
  panel.metrics.replaceChildren();
  panel.sub.textContent = '';
  const session = connect(params, (result, delta) => {
    result.source = params.expectedHash ? '隔离模型' :
      params.expectedAccountHash !== undefined ? '正式语音服务' : '模拟服务';
    results[key] = result;
    renderResult(key, result, delta);
  }, player ? {flush: () => player.flush(), push: data => player.play(data.slice(0))} : undefined);
  active = {key, session};
  updateControls();
  if (player) player.onPcm = pcm => session.audio(pcm);
  const result = await session.done;
  active = undefined;
  panel.tools.hidden = true;
  panel.finish.hidden = true;
  if (result.chunks.length) {
    panel.audio.src = URL.createObjectURL(wavBlob(result.chunks, 48000));
    panel.audio.hidden = false;
  }
  updateEvents(key, result);
  byId('export').disabled = false;
}

form.onsubmit = async event => {
  event.preventDefault();
  if (busy || accountPending || !config) return;
  const key = event.submitter?.value ?? 'ab';
  const keys = key === 'ab' ? ['a', 'b'] : [key];
  let mic;
  busy = true;
  cancelled = false;
  showError();
  updateControls();
  try {
    const sourceName = source.value;
    const start = config.production ? {type: 'session.start', mode: 'qa', voice: byId('voice').value} : prepare();
    if (sourceName === 'fixture' && start.mode === 'delegation') start.agent_id = 'a_mac_legacy';
    const input = byId('input-mode').value;
    const instructions = byId('instructions').value.trim();
    const promptMode = byId('prompt-mode').value;
    const replace = promptMode === 'replace_qa';
    if (config.production && !account) throw new Error('请先连接 AmphionLive-1.0 账号。');
    if (keys.includes('b') && replace && !instructions) throw new Error('请输入 B 组系统提示词。');
    if (config.production && keys.includes('b') && !matchesProfile(savedRule, instructions, promptMode)) {
      throw new Error('请先保存 B 组提示词。');
    }
    const text = input === 'text' ? byId('test-text').value.trim() : '';
    if (input === 'text' && !text) throw new Error('请输入测试文字。');
    if (input === 'mic') {
      if (keys.length > 1) throw new Error('麦克风每次请选择一组。');
      const problem = audioSupport();
      if (problem) throw new Error(problem);
      mic = new AudioIO();
      await mic.unlock();
      await mic.start();
      mic.onInterrupted = message => { showError(message); active?.session.stop(); };
    }
    const initial = input === 'wav' ? await readWav(byId('wav').files[0]) : undefined;
    const interrupt = input === 'wav' && byId('interrupt').files.length ?
      await readWav(byId('interrupt').files[0]) : undefined;
    const interruptDelay = byId('interrupt-delay').valueAsNumber;
    if (interrupt && (!Number.isFinite(interruptDelay) || interruptDelay < 0 || interruptDelay > 10000)) {
      throw new Error('插话延时需要在 0 到 10000 毫秒之间。');
    }
    const profiles = config.production ? [] : await Promise.all(keys.map(async group => ({
      url: sourceName === 'fixture' ? config.fixture : localModel(byId(`endpoint-${group}`).value.trim() ||
        (replace && group === 'b' ? byId('endpoint-a').value.trim() : '')),
      expectedHash: sourceName === 'model' ? await hash(group === 'a' || replace ? '' : instructions) : undefined,
      expectedAccountHash: sourceName === 'model' && group === 'b' && replace ?
        await accountHash(instructions, promptMode) : undefined,
    })));
    if (sourceName === 'model' && !replace && keys.length > 1 && profiles[0].url === profiles[1].url && instructions) {
      throw new Error('A/B 组需要分别加载基础配置与 B 组指令。');
    }
    if (cancelled) return;
    current = start;
    for (let i = 0; i < keys.length && !cancelled; i++) {
      const group = keys[i];
      let frame = start;
      let profile = profiles[i];
      panels[group].title.textContent = group === 'a' ? 'A 组 · 默认规则' :
        replace ? 'B 组 · 整段替换' : 'B 组 · 默认规则 + 追加';
      if (config.production) {
        const credential = await auth.socketCredential();
        if (cancelled) break;
        const expectedAccountHash = group === 'b' ? savedRule.sha256 : null;
        profile = {url: buildSocketUrl(defaultServerUrl(location), credential), expectedAccountHash};
        if (expectedAccountHash) frame = {...start, prompt_test_sha256: expectedAccountHash};
      } else if (sourceName === 'model' && group === 'b' && replace) {
        frame = {...start, account_qa_system: instructions};
      }
      await run(group, {start: frame, ...profile, input, initial, interrupt, interruptDelay, text}, mic);
      results[group].test = {environment: sourceName, start: frame, text, instructions: group === 'a' ? '' : instructions,
        promptMode: group === 'a' ? 'default' : promptMode,
        input, inputFile: input === 'wav' ? byId('wav').files[0]?.name : undefined, interruptDelay: interrupt ? interruptDelay : undefined};
    }
  } catch (failure) {
    showError(failure.message);
  } finally {
    await mic?.stop();
    busy = false;
    updateControls();
  }
};

byId('stop').onclick = () => {
  cancelled = true;
  active?.session.stop();
};
byId('send-mic').onclick = () => {
  const field = byId('mic-text');
  if (active?.session.text(field.value)) field.value = '';
  else showError('会话就绪后可发送文字。');
};
byId('prompt-file').onclick = () => {
  download('assistant-instructions.txt', new Blob([byId('instructions').value.trim() + '\n'], {type: 'text/plain'}));
};
byId('reset-prompt').onclick = () => {
  editorChanged = true;
  const editor = byId('instructions');
  editor.value = config.contract.qa_system_prompt;
  editor.focus();
  renderPrompt();
};
byId('account-handoff').onclick = () => {
  const url = new URL(config.accountApp, location.href);
  url.hash = new URLSearchParams({'prompt-test': byId('instructions').value.trim(),
    'prompt-mode': byId('prompt-mode').value,
    ...(config.accountInvite ? {invite: config.accountInvite} : {})}).toString();
  window.open(url.href, '_blank', 'noopener');
};
byId('export').onclick = () => {
  const evidence = Object.fromEntries(Object.entries(results).map(([key, {chunks, ...data}]) => [key, {
    ...data, outputAudioBytes: chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0),
  }]));
  download('h20-prompt-lab.json', new Blob([JSON.stringify(evidence, null, 2)], {type: 'application/json'}));
};
form.querySelectorAll('[data-case]').forEach(button => {
  button.onclick = () => {
    byId('test-text').value = cases[button.dataset.case];
    if (['委派', '记忆'].includes(button.dataset.case)) byId('mode').value = 'delegation';
    if (button.dataset.case === '记忆') byId('memories').value ||= '我习惯使用 TypeScript。';
    renderPrompt();
  };
});
for (const id of ['mode', 'source', 'input-mode']) byId(id).addEventListener('change', updateControls);
byId('instructions').oninput = () => { editorChanged = true; renderPrompt(); };
byId('prompt-mode').onchange = () => { editorChanged = true; renderPrompt(); };
byId('memories').oninput = renderPrompt;
try {
  const response = await fetch('./config.json', {cache: 'no-store'});
  if (!response.ok) throw new Error('无法加载训练契约。');
  config = await response.json();
  drafts.append = byId('instructions').defaultValue;
  drafts.replace_qa = config.contract.qa_system_prompt;
  byId('contract').textContent = config.contract.protocol;
  if (config.production) {
    source.value = 'production';
    byId('mode').value = 'qa';
    byId('input-mode').querySelector('[value="text"]').remove();
    byId('input-mode').value = 'mic';
    for (const id of ['source-label', 'mode-field', 'isolated-controls']) byId(id).hidden = true;
    for (const key of ['委派', '记忆']) form.querySelector(`[data-case="${key}"]`).hidden = true;
    byId('account-save').hidden = false;
    promptModes = ['append'];
    byId('prompt-mode').value = 'append';
    byId('account-handoff').textContent = '前往 AmphionLive-1.0 用语音试';
    byId('account-bar').hidden = false;
    void connectAccount();
  } else {
    byId('account-scope').textContent = config.accountInvite ? '本地测试账号 · 隔离环境' : '保存到登录账号后，可单独发起试用通话。';
    byId('account-handoff').textContent = '用账号试用';
  }
} catch (failure) {
  showError(failure.message);
}
updateControls();
