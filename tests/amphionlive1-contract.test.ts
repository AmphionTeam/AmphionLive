// The harness and the model server each carry half of the AmphionLive-V1 contract: the server builds the prompt
// and tools from model_serving/config/frontend_contract*.json, the harness sends events in the wording the model was trained
// on (harness/provider/amphionlive1/src/flexislm-contract.ts). These tests keep the two halves in step.
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {describe, expect, it} from 'vitest';
import {
  DELEGATE_KINDS,
  MEMORY_OPS,
  MEMORY_TOOL,
  savedMemoriesBlock,
} from '../harness/provider/amphionlive1/src/flexislm-contract.js';

const MODEL = resolve(__dirname, '../model_serving');
const CONFIG = join(MODEL, 'config');

interface ToolSchema {
  name: string;
  description: string;
  parameters: {properties: Record<string, {enum?: string[]}>};
}

const contracts = readdirSync(CONFIG)
  .filter(name => /^frontend_contract.*\.json$/.test(name))
  .map(name => ({
    name,
    tools: JSON.parse(readFileSync(join(CONFIG, name), 'utf8')).tool_schemas as ToolSchema[],
  }));

describe.each(contracts)('$name', ({tools}) => {
  const tool = (name: string) => tools.find(t => t.name === name);

  it('offers the delegate kinds the harness sends', () => {
    expect(tool('delegate')?.parameters.properties.kind.enum).toEqual([...DELEGATE_KINDS]);
  });

  it('takes the memory calls the harness exports', () => {
    expect(tool('memory')?.parameters.properties.op.enum).toEqual([...MEMORY_OPS]);
    expect(tool('memory')?.parameters).toEqual(MEMORY_TOOL.parameters);
  });
});

// The export describes memory calls with the first contract's wording; v3 and v5 reworded the description only.
it('exports the memory tool exactly as frontend_contract.json has it', () => {
  const base = contracts.find(c => c.name === 'frontend_contract.json');
  expect(base?.tools.find(t => t.name === 'memory')).toEqual(MEMORY_TOOL);
});

describe('saved memories', () => {
  const python = (notes: string[]) =>
    execFileSync(
      'python3',
      [
        '-c',
        'import json, sys; from amphionlive1.layout import saved_memories_block as b; ' +
          'sys.stdout.write(b(json.loads(sys.argv[1])))',
        JSON.stringify(notes),
      ],
      {cwd: MODEL, env: {...process.env, PYTHONPATH: MODEL}, encoding: 'utf8'}
    );

  it.each([[[]], [['prefers pnpm']], [['answers in Chinese', 'the repo is AmphionLive']]])(
    'renders %j as the server does',
    notes => {
      expect(savedMemoriesBlock(notes)).toBe(python(notes));
    }
  );
});
