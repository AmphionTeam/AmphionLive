// The page's copy of the serving prompt (harness/hosts/web/prompt-template.js) against what model_serving builds:
// tests/fixtures/web-prompt-cases.json, written by model_serving/tests/test_web_prompt_template.py.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {expect, it} from 'vitest';
import {assemblePrompt} from '../harness/hosts/web/prompt-template.js';
import {servingPrompts} from '../harness/hosts/web/serving-prompts.mjs';

const cases = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/web-prompt-cases.json'), 'utf8'));

it.each(cases.map((entry, index) => [`${index} ${entry.case.contract} ${entry.case.mode} ${entry.case.language}`, entry]))(
  'case %s matches the server', async (_, {case: given, expected}) => {
    const served = await servingPrompts(given.contract);
    const got = assemblePrompt(served, {
      contract: given.contract, mode: given.mode, language: given.language, memories: given.memories,
      sessionTools: given.session_tools, withoutTools: given.without_tools, instructions: given.instructions,
      basePrompt: given.base_prompt, assistantInstructions: given.assistant_instructions,
      accountInstructions: given.account_instructions, memoryTool: given.memory_tool,
      qaAssistantPrompt: given.qa_assistant_prompt,
    });
    expect(got.systemPrompt).toBe(expected.system_prompt);
    // The tools block is rendered as JSON, so the order of keys is part of the prompt too.
    expect(JSON.stringify(got.tools)).toBe(JSON.stringify(expected.tools));
  });

it('refuses what the server refuses', async () => {
  const served = await servingPrompts();
  expect(() => assemblePrompt(served, {mode: 'delegation', sessionTools: [{name: 'delegate', description: 'x', parameters: {}}]}))
    .toThrow(/unique/);
  expect(() => assemblePrompt(served, {mode: 'delegation', withoutTools: ['delegate']})).toThrow(/accompany session_tools/);
  expect(() => assemblePrompt(served, {mode: 'delegation', basePrompt: false})).toThrow(/needs instructions/);
});
