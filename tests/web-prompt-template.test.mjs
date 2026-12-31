// The page's copy of the serving prompt (harness/hosts/web/prompt-template.js) against what model_serving builds:
// tests/fixtures/web-prompt-cases.json, written by model_serving/tests/test_web_prompt_template.py.
import {docsTool} from '../harness/hosts/web/help-docs.js';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {typedReplyLanguage, toneById} from '../harness/hosts/web/tone-modes.js';
import {expect, it} from 'vitest';
import {SUBMITTED_TEXT_RULE, assemblePrompt, usesTrainedSchema} from '../harness/hosts/web/prompt-template.js';
import {servingPrompts} from '../harness/hosts/web/serving-prompts.mjs';

it('keeps short cross-language messages intact and leaves other inputs alone', () => {
  const plain = {target: {kind: 'plain'}, tone: {id: 'storyteller'}, promptLanguage: 'en'};
  const en = {...plain, promptLanguage: 'zh'};
  const q = '讲个睡前故事，主角是一朵第一次看见雪的云。请一直讲到故事结尾。';
  const a = 'Tell me how we fell in love.';
  const zhCue = typedReplyLanguage(plain, q);
  const enCue = typedReplyLanguage(en, a);
  if (!zhCue.includes('中文') || !enCue.includes('English') || zhCue.includes(q) || enCue.includes(a))
    throw new Error('Missing or duplicated language hint');
  for (const [p, m] of [
    [plain, a], [en, q], [plain, 'Какой сегодня день?'], [en, 'Расскажи мне сказку.'],
    [en, 'Quelle heure est-il ?'], [en, 'Hola, quiero saber más.'], [en, 'OK'],
    [plain, '今日は雪が降っています'], [en, 'Translate this into French.'], [plain, '请用英文给我讲个故事。'],
    [plain, '讲故事啊'.repeat(99)], [plain, '第二行\n第三行'], [en, 'if (your_id == 123) { return }'],
    [{...plain, tone: {id: 'custom'}}, q], [{...plain, target: {kind:'plain', help:true}}, q],
    [{...plain, target: {kind:'service'}}, q], [{...plain, target: {kind:'workspace'}}, q],
  ]) if (typedReplyLanguage(p, m)) throw new Error('Unexpected hint for ' + m);
});

const app = readFileSync(resolve(__dirname, '../harness/hosts/web/app.js'), 'utf8');
const trainedProfiles = ['training', '9b_reproduction', '9b_deployment', '9b_override'];
const cases = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/web-prompt-cases.json'), 'utf8'));

it.each(cases.map((entry, index) => [`${index} ${entry.case.contract} ${entry.case.mode} ${entry.case.language}`, entry]))(
  'case %s matches the server', async (_, {case: given, expected}) => {
    const profile = given.prompt_profile ?? (given.training_prompts ? 'reproduction' : '9b_override');
    const served = await servingPrompts(given.contract, profile);
    const got = assemblePrompt(served, {
      contract: given.contract, mode: given.mode, language: given.language, memories: given.memories,
      sessionTools: given.session_tools, withoutTools: given.without_tools, instructions: given.instructions,
      basePrompt: given.base_prompt, assistantInstructions: given.assistant_instructions,
      accountInstructions: given.account_instructions, memoryTool: given.memory_tool,
      qaAssistantPrompt: given.qa_assistant_prompt, sceneInstructions: given.scene_instructions,
    });
    expect(got.systemPrompt).toBe(expected.system_prompt);
    // The tools block is rendered as JSON, so the order of keys is part of the prompt too.
    expect(JSON.stringify(got.tools)).toBe(JSON.stringify(expected.tools));
  });

it.each(trainedProfiles)('previews trained definitions separately from saved notes for %s', async profile => {
  const served = await servingPrompts('frontend_contract_v5_1.json', profile);
  const [delegate, memory] = served.contracts[served.default].tool_schemas;
  const order = {name: 'order', description: 'Order', parameters: {}};
  const plan = {mode: 'delegation', memories: ['Personal note']};
  const preview = extra => assemblePrompt(served, {...plan, ...extra});
  expect(preview().tools).toEqual([delegate, memory]);
  expect(preview({instructions: '  '}).tools).toEqual([delegate, memory]);
  expect(preview({instructions: 'Take orders.'}).tools).toEqual([delegate]);
  expect(preview({instructions: 'Take orders.', memoryTool: true}).tools).toEqual([delegate, memory]);
  expect(preview({memoryTool: false}).tools).toEqual([delegate]);
  expect(preview({memoryTool: true}).tools).toEqual([delegate, memory]);
  expect(preview({mode: 'qa'}).tools).toEqual([]);
  expect(preview({mode: 'qa', qaAssistantPrompt: true}).tools).toEqual([]);
  expect(preview({sessionTools: [order]}).tools).toEqual([delegate, memory, order]);
  expect(preview({sessionTools: [order], withoutTools: ['delegate']}).tools).toEqual([memory, order]);
  expect(preview({sessionTools: [order], withoutTools: ['memory']}).tools).toEqual([delegate, order]);
});

it.each(['auto', 'reproduction'])('preserves the legacy %s prompt preview', async profile => {
  const served = await servingPrompts('frontend_contract_v5_1.json', profile);
  const {tools, systemPrompt} = assemblePrompt(served, {mode: 'delegation', memories: ['Personal note']});
  expect(tools.map(t => t.name)).toEqual(['delegate']);
  expect(tools[0].parameters.required).toEqual(['text']);
  expect(systemPrompt).toContain('Saved memories:\n- Personal note');
});

it('uses the Chinese training text only for canonical training prompts', async () => {
  const served = await servingPrompts('frontend_contract_v5_1.json', 'training');
  const contract = served.contracts[served.default];
  const plan = {language: 'zh', mode: 'delegation'};
  const prompt = extra => assemblePrompt(served, {...plan, ...extra}).systemPrompt;
  expect(prompt({})).toBe(served.trainingZh[contract.system_prompt]);
  expect(prompt({mode: 'qa'})).toBe(served.trainingZh[contract.qa_system_prompt]);
  expect(prompt({sessionTools: [{name: 'order', description: 'Order', parameters: {}}], withoutTools: ['delegate']}))
    .toBe(served.trainingZh[contract.qa_unified_system_prompt]);
  expect(prompt({instructions: 'Take orders.'})).toBe(contract.system_prompt + '\n\nTake orders.');
  const older = await servingPrompts(served.default, 'reproduction');
  expect(assemblePrompt(older, plan).systemPrompt).toBe(contract.system_prompt);
});

it.each(trainedProfiles)('keeps hook notes out of scene guidance for %s', async profile => {
  const sessionPlan = runInNewContext(app.slice(app.indexOf('function sessionPlan('), app.indexOf('function localAgentLine('))
    + '\nsessionPlan', {
    toneById, toneMode: 'default', activeToneLang: () => 'en', modelOpensFirst: false,
    promptLanguageChoice: () => 'en', publicDemo: false, mode: 'delegation', methods: {local: true},
    selectedAgent: () => ({kind: 'local'}), appToolChoices: () => ({}), appSessionTools: () => [{name: 'read_help'}],
    docsTool, appToolsOn: true, helpContext: () => 'Call read_help.', SUBMITTED_TEXT_RULE,
    sessionHooks: [() => ({memories: ['Personal note']})],
  });
  const {memories, sceneInstructions} = sessionPlan({kind: 'plain', help: true});
  expect(memories).toEqual(['Call read_help.', SUBMITTED_TEXT_RULE.en, 'Personal note', expect.stringContaining('local agent')]);
  expect(sceneInstructions).toBe([memories[0], memories[1], memories[3]].join('\n\n'));
  const served = await servingPrompts('frontend_contract_v5_1.json', profile);
  const plan = {mode: 'delegation', memories, sceneInstructions, assistantInstructions: 'Brief.', accountInstructions: 'English.'};
  for (const memoryTool of [undefined, false]) {
    const {systemPrompt} = assemblePrompt(served, {...plan, memoryTool});
    expect(systemPrompt).not.toContain('Personal note');
    expect(systemPrompt).toContain('Conversation guidelines:\nBrief.\n\nEnglish.\n\n' + sceneInstructions);
  }
  const optedIn = assemblePrompt(served, {...plan, memoryTool: true});
  expect(optedIn.systemPrompt).toContain('Personal note');
  expect(optedIn.systemPrompt.split('Call read_help.')).toHaveLength(2);
  expect(assemblePrompt(served, {...plan, mode: 'qa'}).systemPrompt).not.toContain(sceneInstructions);
  expect(assemblePrompt(served, {...plan, instructions: 'Serve food.'}).systemPrompt).not.toContain(sceneInstructions);
});

it('previews the right 9B tool count without reusing saved notes from a different profile or opt-in', async () => {
  const plan = {target: {kind: 'plain'}, sessionMode: 'delegation', tools: [], memories: ['Personal note']};
  const tab = app.slice(app.indexOf('function toolOrigin('), app.indexOf('function textInput('));
  let served = await servingPrompts('frontend_contract_v5_1.json', 'reproduction');
  const counts = [];
  const prompts = [];
  const {planKey, keepServerPrompt, renderConfiguration} = runInNewContext(
    tab + '\n({planKey, keepServerPrompt, renderConfiguration})', {
      sessionPlan: () => plan, promptTemplate: () => served, assemblePrompt, usesTrainedSchema, pref: new Map(), PREFS: {prompts: 'prompts'},
      node: () => ({append() {}}), tr: (key, data) => { if (key === 'config.tools') counts.push(data.count); },
      renderPromptView: (_, prompt) => prompts.push(prompt),
    });
  const old = assemblePrompt(served, {mode: plan.sessionMode, memories: plan.memories});
  keepServerPrompt(planKey(plan), old);
  served = await servingPrompts('frontend_contract_v5_1.json', '9b_deployment');
  const container = {replaceChildren() {}};
  renderConfiguration(container, plan.target);
  expect(prompts[0].systemPrompt).not.toContain('Personal note');
  expect(prompts[0].tools.map(tool => tool.name)).toEqual(['delegate', 'memory']);
  renderConfiguration(container, plan.target, old);
  expect(prompts[1]).toEqual({systemPrompt: old.systemPrompt, tools: old.tools});
  const optedIn = assemblePrompt(served, {mode: plan.sessionMode, memories: plan.memories, memoryTool: true});
  keepServerPrompt(planKey(plan), optedIn);
  renderConfiguration(container, plan.target);
  expect(prompts[2]).toEqual(prompts[0]);
  keepServerPrompt(planKey(plan), {systemPrompt: 'Server rules', tools: []}, false);
  renderConfiguration(container, plan.target);
  expect(prompts[3].systemPrompt).toBe('Server rules');
  expect(counts).toEqual([2, 1, 2, 0]);
});

it('refuses what the server refuses', async () => {
  const served = await servingPrompts();
  expect(() => assemblePrompt(served, {mode: 'delegation', sessionTools: [{name: 'delegate', description: 'x', parameters: {}}]}))
    .toThrow(/unique/);
  expect(() => assemblePrompt(served, {mode: 'delegation', basePrompt: false})).toThrow(/needs instructions/);
  const training = await servingPrompts(served.default, 'training');
  for (const sceneInstructions of [null, [], 'x'.repeat(12001)]) {
    expect(() => assemblePrompt(training, {mode: 'delegation', sceneInstructions})).toThrow(/scene_instructions/);
  }
});

it('previews only the selected 1.1 tool instructions and keeps a caller override intact', async () => {
  const config = JSON.parse(readFileSync('model_serving/config/prompts/1.1.json', 'utf8'));
  for (const size of ['0.6b', '1.7b', '4b', '9b']) {
    const served = await servingPrompts(undefined, '1.1-' + size);
    const release = await servingPrompts(undefined, size === '9b' ? '9b_reproduction' : 'training');
    expect(usesTrainedSchema(served.profile)).toBe(true);
    const prompts = config.profiles[config.sizes[size]];
    for (const language of ['en', 'zh']) {
      const plan = {mode: 'delegation', language};
      const initial = assemblePrompt(served, plan);
      expect(initial.systemPrompt).toBe(prompts.delegation[language]);
      expect(initial.tools).toEqual(assemblePrompt(release, plan).tools);
      const scene = {...plan, sessionTools: [{name: 'dial', description: 'Call', parameters: {type: 'object'}}],
        withoutTools: ['delegate']};
      expect(assemblePrompt(served, scene).systemPrompt).toBe(prompts.tool_call[language]);
      expect(assemblePrompt(served, {...scene, instructions: 'New rule.'}).systemPrompt)
        .toBe(prompts.tool_call[language] + '\n\nNew rule.');
      expect(assemblePrompt(served, {...plan, instructions: 'Story', basePrompt: false}).systemPrompt).toBe('Story');
      const qa = {mode: 'qa', language};
      expect(assemblePrompt(served, qa)).toEqual(assemblePrompt(release, qa));
    }
  }
  expect(await servingPrompts('frontend_contract_v3.json', '1.1-4b')).toBeUndefined();
  expect(await servingPrompts(undefined, '1.1-8b')).toBeUndefined();
});
