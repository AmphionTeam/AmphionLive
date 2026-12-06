import {messages} from './i18n.js';
import APP_TEXT from './locales/app.js';
import {loadDemoWorkspaces, demoWorkspaces} from './workspace-preview.js';
import {assemblePrompt} from './prompt-template.js';
import {planCall, sceneToolChoices} from './scene-plan.js';
import {loadServiceCalls, serviceStores} from './service-calls.js';
import {workspaceHint} from './workspace-hint.js';

const locale = document.documentElement.lang;
const zh = locale === 'zh-CN';
const tr = messages(APP_TEXT, locale);
const label = (en, cn) => zh ? cn : en;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

// Build the long prompt and schema blocks only when a reader opens that case.
function fold(title, fill) {
  const details = element('details');
  details.append(element('summary', title));
  const expand = () => {
    if (!details.open) return;
    details.removeEventListener('toggle', expand);
    fill(details);
  };
  details.addEventListener('toggle', expand);
  return details;
}

function copyBlock(value) {
  const box = element('div');
  box.className = 'guide-code';
  const pre = element('pre');
  pre.append(element('code', value));
  const button = element('button', label('Copy', '复制'));
  button.type = 'button';
  button.dataset.copy = '';
  button.setAttribute('aria-label', label('Copy code', '复制代码'));
  box.append(pre, button);
  return box;
}

async function catalog(path) {
  const response = await fetch(path, {cache: 'no-cache'});
  if (!response.ok) throw Error(String(response.status));
  return response.json();
}

async function showCases() {
  const [seed, template, service] = await Promise.all([
    catalog('/demo/workspaces'), catalog('/demo/prompt-template'), loadServiceCalls(),
  ]);
  if (!service) throw Error('service catalog unavailable');
  await loadDemoWorkspaces({publicCatalog: seed, locale});
  const workspaces = demoWorkspaces();
  if (!workspaces.length) throw Error('workspace catalog unavailable');
  const choices = sceneToolChoices({local: false, storesAvailable: service.stores.length, tr});
  const root = document.getElementById('demo-cases');
  const list = document.createDocumentFragment();

  function showPlan(parent, target, backend) {
    const name = target.workspace?.name;
    const server = {kind: 'server', online: true, agent_id: '<YOUR_AGENT_ID>'};
    const plan = planCall(target, {promptLanguage: zh ? 'zh' : 'en', appToolsOn: true,
      appToolChoices: () => choices, mode: backend ? 'delegation' : 'qa', methods: {local: false},
      selectedAgent: () => backend ? server : undefined, demoDelegating: () => backend,
      sessionHooks: [p => name && p.computer ? {memories: [workspaceHint(name)]} : {}]});
    const rendered = assemblePrompt(template, {mode: plan.sessionMode, language: plan.promptLanguage,
      instructions: plan.instructions, basePrompt: plan.basePrompt, memories: plan.memories,
      sessionTools: plan.tools, withoutTools: plan.withoutTools});
    const start = {type: 'session.start', mode: plan.sessionMode, greeting: plan.greeting, show_prompt: true};
    if (plan.promptLanguage) start.prompt_language = plan.promptLanguage;
    if (plan.instructions) start.instructions = plan.instructions;
    if (!plan.basePrompt) start.base_prompt = false;
    if (plan.memories.length) start.memories = plan.memories;
    if (plan.tools.length) start.session_tools = plan.tools;
    if (plan.withoutTools.length) start.without_tools = plan.withoutTools;
    if (plan.computer) {
      start.agent_id = server.agent_id;
      if (name) start.demo_workspace = name;
      parent.append(element('p', label('This version needs a connected executor. Replace <YOUR_AGENT_ID> with its ID.',
        '此配置需要连接执行器，将 <YOUR_AGENT_ID> 替换为该执行器的 ID。')));
    }
    if (target.kind === 'service') parent.append(element('p', label(
      'Use /v1/realtime?call=service and implement the store tools in your client.',
      '连接 /v1/realtime?call=service，并在客户端实现门店工具。')));
    parent.append(element('h4', label('System prompt', '系统提示词')), copyBlock(rendered.systemPrompt));
    parent.append(element('p', label('Available tools', '可用工具') + ' · ' + rendered.tools.map(t => t.name).join(', ')));
    parent.append(fold(label('Tool definitions received by the model', '模型收到的工具定义'), el =>
      el.append(copyBlock(JSON.stringify(rendered.tools, null, 2)))));
    parent.append(fold(label('Copyable session.start', '可复制的 session.start'), el =>
      el.append(copyBlock(JSON.stringify(start, null, 2)))));
  }

  function workspaceCase(title, target, backend) {
    return fold(title, panel => {
      showPlan(panel, target, backend);
      panel.append(fold(backend ? label('Without an executor', '不连接执行器') : label('With a server executor', '连接服务端执行器'),
        section => showPlan(section, target, !backend)));
    });
  }

  list.append(workspaceCase(tr('demo.plainCall'), {kind: 'plain'}, false));
  for (const w of workspaces) {
    list.append(workspaceCase(w.title, {kind: 'demo', workspace: w, agent: {workspace: w.name}}, w.kind === 'build' && w.live));
  }
  list.append(fold(tr('ws.serviceTitle'), panel => {
    for (const [lang, title] of [['en', 'English'], ['zh', '中文']]) {
      const stores = serviceStores(lang);
      panel.append(fold(title + ' (' + stores.length + ')', section => {
        for (const store of stores) section.append(fold(store.name, el => showPlan(el, {kind: 'service', store}, false)));
      }));
    }
  }));
  root.replaceChildren(list);
}

showCases().catch(() => {
  document.getElementById('demo-cases').textContent = label('The demo catalog could not load. Reload the guide to retry.',
    '演示目录加载失败，请刷新本页重试。');
});
