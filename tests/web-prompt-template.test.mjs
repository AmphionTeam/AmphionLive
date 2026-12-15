// The page's copy of the serving prompt (harness/hosts/web/prompt-template.js) against what model_serving builds:
// tests/fixtures/web-prompt-cases.json, written by model_serving/tests/test_web_prompt_template.py.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';
import {SUBMITTED_TEXT_RULE, assemblePrompt} from '../harness/hosts/web/prompt-template.js';
import {servingPrompts} from '../harness/hosts/web/serving-prompts.mjs';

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

it('previews the training tools without changing the size-agnostic auto preview', async () => {
  const served = await servingPrompts('frontend_contract_v5_1.json', 'training');
  const plan = {mode: 'delegation'};
  const names = extra => assemblePrompt(served, {...plan, ...extra}).tools.map(t => t.name);
  expect(assemblePrompt(served, plan).tools).toEqual(served.contracts[served.default].tool_schemas);
  expect(names({instructions: '  '})).toEqual(['delegate', 'memory']);
  expect(names({instructions: 'Take orders.', memoryTool: true})).toEqual(['delegate', 'memory']);
  expect(names({sessionTools: [{name: 'order', description: 'Order', parameters: {}}], withoutTools: ['memory']}))
    .toEqual(['delegate', 'order']);
  expect(names({mode: 'qa', qaAssistantPrompt: true})).toEqual([]);
  const original = assemblePrompt(await servingPrompts(), plan);
  expect(original.tools.map(t => t.name)).toEqual(['delegate']);
  expect(original.tools[0].parameters.required).toEqual(['text']);
});

it.each(['9b_reproduction', '9b_deployment', '9b_override'])('previews the original delegate schema for %s', async profile => {
  const served = await servingPrompts('frontend_contract_v5_1.json', profile);
  const [delegate, memory] = served.contracts[served.default].tool_schemas;
  const plan = {mode: 'delegation', memories: ['Note']};
  expect(assemblePrompt(served, plan).tools).toEqual([delegate]);
  expect(assemblePrompt(served, plan).systemPrompt).toContain('Saved memories:\n- Note');
  expect(assemblePrompt(served, {...plan, memoryTool: true}).tools).toEqual([delegate, memory]);
  expect(assemblePrompt(served, {mode: 'qa'}).tools).toEqual([]);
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

it('keeps hook notes out of scene guidance while preserving legacy notes', async () => {
  const app = readFileSync(resolve(__dirname, '../harness/hosts/web/app.js'), 'utf8');
  const sessionPlan = runInNewContext(app.slice(app.indexOf('function sessionPlan('), app.indexOf('function localAgentLine('))
    + '\nsessionPlan', {
    promptLanguageChoice: () => 'en', publicDemo: false, mode: 'delegation', methods: {local: true},
    selectedAgent: () => ({kind: 'local'}), appToolChoices: () => ({}), appSessionTools: () => [{name: 'read_help'}],
    appToolsOn: true, helpContext: () => 'Call read_help.', SUBMITTED_TEXT_RULE,
    sessionHooks: [() => ({memories: ['Personal note']})],
  });
  const {memories, sceneInstructions} = sessionPlan({kind: 'plain', help: true});
  expect(memories).toEqual(['Call read_help.', SUBMITTED_TEXT_RULE.en, 'Personal note', expect.stringContaining('local agent')]);
  expect(sceneInstructions).toBe([memories[0], memories[1], memories[3]].join('\n\n'));
  const training = await servingPrompts('frontend_contract_v5_1.json', 'training');
  const plan = {mode: 'delegation', memories, sceneInstructions, assistantInstructions: 'Brief.', accountInstructions: 'English.'};
  for (const memoryTool of [undefined, false]) {
    const {systemPrompt} = assemblePrompt(training, {...plan, memoryTool});
    expect(systemPrompt).not.toContain('Personal note');
    expect(systemPrompt).toContain('Conversation guidelines:\nBrief.\n\nEnglish.\n\n' + sceneInstructions);
  }
  for (const [profile, memoryTool] of [['training', true], ['9b_reproduction'], ['reproduction']]) {
    const served = await servingPrompts('frontend_contract_v5_1.json', profile);
    const {systemPrompt} = assemblePrompt(served, {...plan, memoryTool});
    expect(systemPrompt).toContain('Personal note');
    expect(systemPrompt.split('Call read_help.')).toHaveLength(2);
  }
  expect(assemblePrompt(training, {...plan, mode: 'qa'}).systemPrompt).not.toContain(sceneInstructions);
  expect(assemblePrompt(training, {...plan, instructions: 'Serve food.'}).systemPrompt).not.toContain(sceneInstructions);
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
