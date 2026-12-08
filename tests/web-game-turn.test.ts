import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const start = app.indexOf('const GAME_LOOKS_PER_REQUEST');
const end = app.indexOf('async function useClipVoice(', start);

function game(workspace: string) {
  const session = {sendToolResult: vi.fn()};
  const current = {agent: {workspace}, session, lastRequestAt: 1000};
  const runDemoTool = vi.fn(async (_agent: unknown, frame: {name: string}) => ({ok: true, tool: frame.name}));
  const toolCaption = vi.fn();
  const runGameTool = runInNewContext(app.slice(start, end) + '\nrunGameTool', {
    call: current, runDemoTool, toolCaption, tr: (key: string) => key, preview: {frame: null}, performance, Blob,
  });
  return {runDemoTool, session, toolCaption, tool: (name: string, args?: object) =>
    runGameTool(current, session, {name, arguments: args})};
}

it('runs a Robot Yard move, then a level change without waiting for another long utterance', async () => {
  const p = game('robot-yard');
  await p.tool('move_robot', {moves: 'left 1'});
  await p.tool('choose_level', {level: 2});
  for (let i = 0; i < 4; i++) await p.tool('look');
  expect(p.runDemoTool.mock.calls.map(([, frame]) => frame.name))
    .toEqual(['move_robot', 'choose_level', 'look', 'look', 'look', 'look']);
  expect(p.session.sendToolResult).toHaveBeenNthCalledWith(2, '{"ok":true,"tool":"choose_level"}');
  expect(p.toolCaption).toHaveBeenCalledWith(expect.objectContaining({name: 'choose_level'}),
    expect.objectContaining({state: 'done'}));
});

it('runs a second Voice Cloning selection without another long utterance', async () => {
  const p = game('voice-cloning');
  await p.tool('use_voice', {name: 'the first voice'});
  await p.tool('use_voice', {name: 'the second voice'});
  expect(p.runDemoTool).toHaveBeenCalledTimes(2);
  expect(p.toolCaption).toHaveBeenLastCalledWith(
    expect.objectContaining({name: 'use_voice', arguments: {name: 'the second voice'}}),
    expect.objectContaining({state: 'done'}),
  );
});

it('keeps the action limit for other game scenes', async () => {
  const p = game('custom-game');
  await p.tool('move');
  await p.tool('move');
  expect(p.runDemoTool).toHaveBeenCalledTimes(1);
  expect(p.toolCaption).toHaveBeenLastCalledWith(expect.objectContaining({name: 'move'}),
    {state: 'skipped', note: 'tool.gameActed'});
});
