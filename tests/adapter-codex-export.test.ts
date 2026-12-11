import {afterEach, expect, it} from 'vitest';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {writeAmphionLiveExport} from '../harness/hosts/codex-cli/src/export.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'amphionlive-codex-export-'));
  roots.push(root);
  const log = join(root, 'session.jsonl'),
    native = join(root, 'rollout.jsonl');
  const rows = [
    {
      timestamp: new Date(1000).toISOString(),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [
          {type: 'input_text', text: 'Inspect'},
          {type: 'input_image', image_url: 'data:image/png;base64,YQ=='},
        ],
      },
    },
    {
      timestamp: new Date(1100).toISOString(),
      type: 'response_item',
      payload: {type: 'function_call', call_id: 'c1', name: 'exec', arguments: '{"cmd":"pwd"}'},
    },
    {
      timestamp: new Date(1200).toISOString(),
      type: 'response_item',
      payload: {type: 'function_call_output', call_id: 'c1', output: '/work'},
    },
    {
      timestamp: new Date(1300).toISOString(),
      type: 'response_item',
      payload: {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Done'}]},
    },
  ];
  writeFileSync(native, rows.map(row => JSON.stringify(row)).join('\n'));
  writeFileSync(
    log,
    [
      {type: 'header', at: 500, threadId: 'thread-a', cwd: '/work'},
      {type: 'native-path', at: 500, path: native},
      {
        type: 'voice',
        at: 600,
        item: {
          kind: 'session',
          at: 600,
          model: 'voice-model',
          voice: 'test',
          instructions: 'Voice instructions',
          initialItems: [],
        },
      },
      {type: 'voice', at: 1250, item: {kind: 'speech', at: 1250, role: 'user', text: 'Hello'}},
      {type: 'voice', at: 1350, item: {kind: 'speech', at: 1350, role: 'assistant', text: 'Hi'}},
    ]
      .map(row => JSON.stringify(row))
      .join('\n')
  );
  return {root, log, native};
}
it('exports native images and paired tools without changing the source rollout', async () => {
  const f = fixture(),
    before = readFileSync(f.native, 'utf8');
  const path = await writeAmphionLiveExport(f.log, join(f.root, 'exports'));
  const exported = JSON.parse(readFileSync(path, 'utf8'));
  const sample = JSON.parse(readFileSync(path.replace(/\.json$/, '.agent.jsonl'), 'utf8'));
  expect(exported.session).toMatchObject({harness: 'codex', id: 'thread-a'});
  expect(sample.messages[0].content[1]).toEqual({
    type: 'image_url',
    image_url: {url: 'data:image/png;base64,YQ=='},
  });
  expect(sample.messages[1].tool_calls[0].id).toBe('c1');
  expect(sample.messages[2]).toMatchObject({role: 'tool', tool_call_id: 'c1', content: '/work'});
  expect(readFileSync(f.native, 'utf8')).toBe(before);
});
it('retains voice setup before a recording window and excludes orphan tool results', async () => {
  const f = fixture();
  const path = await writeAmphionLiveExport(f.log, join(f.root, 'exports'), {
    window: {from: 1150, to: 1400},
  });
  const voice = JSON.parse(readFileSync(path.replace(/\.json$/, '.voice.jsonl'), 'utf8'));
  const agent = JSON.parse(readFileSync(path.replace(/\.json$/, '.agent.jsonl'), 'utf8'));
  expect(voice.messages[0]).toMatchObject({role: 'system', content: 'Voice instructions'});
  expect(voice.messages.some((m: {content: unknown}) => m.content === 'Hello')).toBe(true);
  expect(agent.messages).toEqual([{role: 'assistant', content: 'Done'}]);
});
it('fails clearly when the native rollout is unavailable', async () => {
  const f = fixture();
  rmSync(f.native);
  await expect(writeAmphionLiveExport(f.log, join(f.root, 'exports'))).rejects.toThrow(
    'rollout is unavailable'
  );
});
it('keeps malformed tool-call arguments as raw text instead of failing the export', async () => {
  const f = fixture();
  const rows = readFileSync(f.native, 'utf8').replace(
    '"arguments":"{\\"cmd\\":\\"pwd\\"}"',
    '"arguments":"{\\"cmd\\":"'
  );
  writeFileSync(f.native, rows);
  const path = await writeAmphionLiveExport(f.log, join(f.root, 'exports'));
  const exported = JSON.parse(readFileSync(path, 'utf8'));
  expect(
    exported.events.find((e: {type: string; toolCalls?: unknown[]}) => e.toolCalls?.length)
      .toolCalls[0].arguments
  ).toBe('{"cmd":');
  expect(exported.warnings).toContain(
    'Some tool-call arguments were not valid JSON and are kept as raw text.'
  );
});
