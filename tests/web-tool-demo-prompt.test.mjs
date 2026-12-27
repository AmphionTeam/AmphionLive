import {docsTool} from '../harness/hosts/web/help-docs.js';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {toneById} from '../harness/hosts/web/tone-modes.js';
import {expect, it} from 'vitest';
import {SERVING_NAME_RULE, SUBMITTED_TEXT_RULE, assemblePrompt} from '../harness/hosts/web/prompt-template.js';
import {servingPrompts} from '../harness/hosts/web/serving-prompts.mjs';
import {appSessionTools, runAppTool} from '../harness/hosts/web/app-tools.js';
import {SERVICE_WITHOUT_TOOLS} from '../harness/hosts/web/service-calls.js';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const implementation = app.slice(app.indexOf('function publicNeedsAgent('), app.indexOf('function preparePublicAgent('))
  + app.slice(app.indexOf('function sessionPlan('), app.indexOf('function localAgentLine('));
const tool = name => ({name, description: name, parameters: {type: 'object', properties: {}}});
const agent = {kind: 'server', online: true, agent_id: 'demo-server'};
const game = name => ['robot-yard', 'snake'].includes(name);
const sceneTool = name => ({'robot-yard': 'move_robot', snake: 'snake_turn', fourhz: 'read_page'}[name]);

function planFor(target, mode, language, appToolsOn = true, methods = {}, publicDemo = false) {
  const build = runInNewContext(implementation + '\nsessionPlan', {
    toneById, toneMode: 'default', activeToneLang: () => language, modelOpensFirst: false,
    mode, appToolsOn, methods, publicDemo, promptLanguageChoice: () => language,
    demoReadOnly: () => true, selectedAgent: () => agent, sessionHooks: [],
    demoIsGame: scene => game(scene?.workspace), demoHasPageTools: () => true,
    workspaceRunsTools: scene => game(scene?.workspace),
    demoSessionTools: scene => sceneTool(scene.workspace) ? [tool(sceneTool(scene.workspace))] : [],
    demoVoiceInstructions: scene => ['Scene ' + scene.workspace],
    docsTool, appSessionTools, appToolChoices: () => ({voices: ['default'], scenes: ['plain'], settingsLocked: publicDemo}),
    helpContext: () => 'Use read_help for app questions.', SERVICE_WITHOUT_TOOLS, SERVING_NAME_RULE, SUBMITTED_TEXT_RULE,
  });
  return build(target);
}

const served = await servingPrompts('frontend_contract_v5_1.json');
const nineBOverride = await servingPrompts('frontend_contract_v5_1.json', '9b_override');
const render = (p, template = served) => assemblePrompt(template, {mode: p.sessionMode, language: p.promptLanguage, memories: p.memories,
  sceneInstructions: p.sceneInstructions, instructions: p.instructions, basePrompt: p.basePrompt,
  sessionTools: p.tools, withoutTools: p.withoutTools});

it.each(['en', 'zh'])('uses the delegation prompt with either route, without delegate when no computer, in %s', language => {
  for (const name of ['robot-yard', 'snake', 'fourhz', 'plain', 'help']) {
    const target = ['plain', 'help'].includes(name) ? {kind: 'plain', help: name === 'help'}
      : {kind: 'demo', agent: {workspace: name}, workspace: {name, live: true}};
    const off = planFor(target, 'qa', language);
    const on = planFor(target, 'delegation', language);
    expect(off.computer).toBeUndefined();
    expect(on.computer.agent_id).toBe(agent.agent_id);
    expect(off.instructions).toBe('');
    expect(off.basePrompt).toBe(true);
    expect(off.sessionMode).toBe('delegation');
    expect(off.withoutTools).toEqual(['delegate']);
    expect(on.withoutTools).toEqual([]);
    expect(off.memories[0]).toBe(SERVING_NAME_RULE[language]);
    expect(off.memories.slice(1)).toEqual(on.memories);
    const system = render(off).systemPrompt;
    expect(system.split('Saved memories:')[0]).not.toContain('delegate');
    const names = render(off).tools.map(schema => schema.name);
    expect(names).not.toContain('delegate');
    expect(names.includes('grep_docs')).toBe(Boolean(target.help));
    expect(render(on).tools.map(schema => schema.name)).toContain('delegate');
    if (target.kind === 'demo') expect(names).toContain(sceneTool(name));
    if (target.help) expect(off.memories).toContain('Use read_help for app questions.');
  }
});

it('hides delegate on a local-capable host when the call has no computer attached', () => {
  const p = planFor({kind: 'plain'}, 'qa', 'en', true, {local: true});
  expect(p.computer).toBeUndefined();
  expect(render(p).tools.map(tool => tool.name)).not.toContain('delegate');
  expect(p.memories[0]).toBe(SERVING_NAME_RULE.en);
});

it('keeps the original store prompt', () => {
  const target = {kind: 'service', store: {instructions: 'You take store orders.', tools: [tool('order')]}};
  for (const mode of ['qa', 'delegation']) {
    const store = planFor(target, mode, 'en');
    expect(store.instructions).toBe(target.store.instructions);
    expect(store.basePrompt).toBe(false);
    expect(render(store).tools.map(s => s.name)).not.toContain('delegate');
  }
});

it.each(['en', 'zh'])('uses the training prompt by default and keeps plain Q&A tool-free in %s', language => {
  const target = {kind: 'plain'};
  const plain = planFor(target, 'qa', language, false);
  const page = planFor(target, 'qa', language);
  expect(plain.sessionMode).toBe('qa');
  const {tools, systemPrompt} = render(plain);
  expect(tools).toEqual([]);
  expect(systemPrompt).toBe(served.contracts[served.default].qa_system_prompt);
  const overridden = render(plain, nineBOverride);
  expect(overridden.tools).toEqual([]);
  const [body, notes] = overridden.systemPrompt.split('\n\nSaved memories:\n');
  const preview = render(page, nineBOverride);
  expect(preview.tools.map(tool => tool.name)).toEqual(['memory', ...page.tools.map(tool => tool.name)]);
  expect(preview.systemPrompt).toBe(body + '\n\nConversation guidelines:\n' + page.sceneInstructions);
  expect(notes).toBe(`- ${SERVING_NAME_RULE[language]}\n- ${SUBMITTED_TEXT_RULE[language]}`);
});

it('keeps the FourHz server agent for delegated scenes and leaves service calls independent', () => {
  for (const target of [
    {kind: 'plain'},
    ...['fourhz', 'voice-cloning', 'blank'].map(name =>
      ({kind: 'demo', agent: {workspace: name}, workspace: {name, live: true}})),
  ]) {
    const plan = planFor(target, 'qa', 'en', true, {local: true}, true);
    expect(plan.computer.agent_id).toBe(agent.agent_id);
    expect(render(plan).tools.map(schema => schema.name)).toContain('delegate');
  }
  const store = planFor({kind: 'service', store: {instructions: 'Take store orders.', tools: [tool('order')]}},
    'delegation', 'en', true, {local: true}, true);
  expect(store.computer).toBeUndefined();
  expect(store.greeting).toBe(false);
  expect(store.instructions).toBe('Take store orders.');
  expect(render(store).tools.map(schema => schema.name)).not.toContain('delegate');
});

it.each(['en', 'zh'])('starts the FourHz About scene with help tools and a connection greeting in %s', language => {
  const target = {kind: 'plain', help: true, voiceOnly: true};
  const plan = planFor(target, 'delegation', language, false, {local: true}, true);
  expect(plan.computer).toBeUndefined();
  expect(plan.greeting).toBe(true);
  expect(plan.memories).toContain('Use read_help for app questions.');
  expect(render(plan).tools.map(schema => schema.name)).toEqual(['grep_docs', 'read_help']);
});

it('selects the About preview before opening a call on the About page', () => {
  const aboutScene = app.match(/^const ABOUT_SCENE = .+$/m)[0];
  const selection = app.slice(app.indexOf('function selectedTarget('), app.indexOf('function selectWorkspace('));
  const start = app.slice(app.indexOf('function startCall('), app.indexOf('function sessionPlan('));
  const screens = [];
  const prefs = new Map();
  const folder = {name: 'about', source: 'local'};
  const {pickScene, selectAbout, selectedTarget, startCall} = runInNewContext(
    `${aboutScene}\nlet bundledScene;\n${selection}\n${start}\n({pickScene, selectAbout, selectedTarget, startCall})`, {
      voice: 'default', call: undefined, publicDemo: false, serviceSelected: () => false,
      demoWorkspace: agent => agent?.workspace === folder.name ? folder : undefined,
      pref: prefs, PREFS: {scene: 'scene', serviceTab: 'serviceTab'}, readyNotice: () => {},
      renderWorkspacePage: () => screens.push('preview'), openHelp: () => screens.push('about'),
      sessionPlan: target => ({target, callMode: 'qa'}),
      startCallWith: (plan, {stay}) => screens.push({target: plan.target, stay}),
    });
  selectAbout();
  const target = {kind: 'plain', voiceOnly: true, help: true};
  expect(prefs.get('scene')).toBe('scene:about');
  expect(selectedTarget()).toEqual(target);
  expect(screens).toEqual(['preview']);

  startCall();
  expect(screens).toEqual(['preview', 'about', {target, stay: true}]);

  pickScene(folder.name);
  expect(selectedTarget()).toMatchObject({kind: 'local', workspace: folder});
});

it.each(['en', 'zh'])('uses the P5B page-tool prompt for FourHz Robot Yard in %s', language => {
  const target = {kind: 'demo', agent: {workspace: 'robot-yard'}, workspace: {name: 'robot-yard', live: true}};
  const plan = planFor(target, 'delegation', language, true, {local: true}, true);
  expect(plan.callMode).toBe('qa');
  expect(plan.sessionMode).toBe('delegation');
  expect(plan.computer).toBeUndefined();
  expect(plan.pageToolsOnly).toBe(true);
  expect(plan.withoutTools).toEqual(['delegate']);
  expect(plan.memories[0]).toBe(SERVING_NAME_RULE[language]);
  const {tools, systemPrompt} = render(plan);
  expect(systemPrompt.split('Saved memories:')[0]).not.toContain('delegate');
  expect(tools.map(schema => schema.name)).toEqual(expect.arrayContaining(['move_robot', 'change_setting']));
  expect(tools.map(schema => schema.name)).not.toContain('delegate');
  expect(tools.find(schema => schema.name === 'change_setting').description).not.toContain('delegate');
});

it('limits the FourHz page tools to navigation and scene changes', () => {
  const tools = appSessionTools({voices: ['default'], scenes: ['plain'], settingsLocked: true});
  expect(tools.find(tool => tool.name === 'open_view').parameters.properties.view.enum).not.toContain('settings');
  expect(tools.find(tool => tool.name === 'change_setting').parameters.properties.name.enum).toEqual(['scene']);
  expect(tools.map(tool => tool.name)).not.toContain('get_settings');
  for (const frame of [
    {name: 'open_view', arguments: {view: 'settings'}},
    {name: 'get_settings'},
    {name: 'change_setting', arguments: {name: 'voice', value: 'clone'}},
  ]) expect(runAppTool(frame, {}, {settingsLocked: true}).ok).toBe(false);
});
