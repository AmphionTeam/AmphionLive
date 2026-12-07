import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';
import {assemblePrompt} from '../harness/hosts/web/prompt-template.js';
import {servingPrompts} from '../harness/hosts/web/serving-prompts.mjs';
import {appSessionTools} from '../harness/hosts/web/app-tools.js';
import {SERVICE_NO_COMPUTER, SERVICE_WITHOUT_TOOLS, serviceInstructions} from '../harness/hosts/web/service-calls.js';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const implementation = app.slice(app.indexOf('function sessionPlan('), app.indexOf('function localAgentLine('));
const tool = name => ({name, description: name, parameters: {type: 'object', properties: {}}});
const agent = {kind: 'server', online: true, agent_id: 'demo-server'};
const game = name => ['robot-yard', 'snake'].includes(name);
const sceneTool = name => ({'robot-yard': 'move_robot', snake: 'snake_turn', fourhz: 'read_page'}[name]);

function planFor(target, mode, language, appToolsOn = true) {
  const build = runInNewContext(implementation + '\nsessionPlan', {
    mode, appToolsOn, methods: {}, promptLanguageChoice: () => language,
    demoReadOnly: () => true, selectedAgent: () => agent, sessionHooks: [],
    demoIsGame: scene => game(scene?.workspace), demoHasPageTools: () => true,
    workspaceRunsTools: scene => game(scene?.workspace),
    demoSessionTools: scene => [tool(sceneTool(scene.workspace))],
    demoVoiceInstructions: scene => ['Scene ' + scene.workspace],
    appSessionTools, appToolChoices: () => ({voices: ['default'], scenes: ['plain']}),
    helpContext: () => 'Use read_help for app questions.', SERVICE_WITHOUT_TOOLS, serviceInstructions,
  });
  return build(target);
}

const served = await servingPrompts('frontend_contract_v5_1.json');
const render = p => assemblePrompt(served, {mode: p.sessionMode, language: p.promptLanguage, memories: p.memories,
  instructions: p.instructions, basePrompt: p.basePrompt, sessionTools: p.tools, withoutTools: p.withoutTools});

it.each(['en', 'zh'])('uses the same delegation prompt and schemas with either route in %s', language => {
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
    expect(render(off)).toEqual(render(on));
    const names = render(off).tools.map(schema => schema.name);
    expect(names).toContain('delegate');
    if (target.kind === 'demo') expect(names).toContain(sceneTool(name));
    if (target.help) expect(off.memories).toContain('Use read_help for app questions.');
  }
});

it('keeps the store prompt, with delegate in its tools and the no-computer line, and tool-free Q&A mode', () => {
  for (const lang of ['en', 'zh']) {
    const target = {kind: 'service', store: {lang, instructions: 'You take store orders.', tools: [tool('order')]}};
    for (const mode of ['qa', 'delegation']) {
      const store = planFor(target, mode, 'en');
      expect(store.instructions).toBe(`You take store orders.\n\n${SERVICE_NO_COMPUTER[lang]}`);
      expect(store.basePrompt).toBe(false);
      expect(store.withoutTools).toEqual(['memory']);
      expect(render(store).tools.map(s => s.name)).toEqual(['delegate', 'order', 'change_setting']);
    }
  }
  expect(planFor({kind: 'plain'}, 'qa', 'en', false).sessionMode).toBe('qa');
});

it('keeps delegate even when a plan still asks to leave it out, as the server does', () => {
  const plan = {sessionMode: 'delegation', instructions: 'You take store orders.', basePrompt: false,
    tools: [tool('order')], withoutTools: ['delegate', 'memory']};
  expect(render(plan).tools.map(s => s.name)).toEqual(['delegate', 'order']);
});
