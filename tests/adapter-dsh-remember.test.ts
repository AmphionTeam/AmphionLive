import {Context} from '@deepseek-ai/cordis';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {FakeAgent, FakeCommands} from './support/dsh-host.js';
import {liveCommand} from '../harness/hosts/dsh/src/commands.js';
import {AmphionLiveController} from '../harness/hosts/dsh/src/controller.js';
import {AmphionLiveVoiceRuntime} from '../harness/hosts/dsh/src/voice-runtime.js';
import type {DshAgent} from '../harness/hosts/dsh/src/dsh-types.js';

let directory: string;
let configPath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'amphionlive-dsh-remember-'));
  configPath = join(directory, 'config.json');
  // English notices, whatever the machine's locale.
  writeFileSync(configPath, '{"language": "en"}');
});

afterEach(() => {
  rmSync(directory, {recursive: true, force: true});
});

/** One DSH process: a fresh controller and runtime over the same config file, as after a restart. */
function launch() {
  const ctx = new Context();
  const commands = new FakeCommands();
  ctx.provide('commands', commands);
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller = new AmphionLiveController(ctx, {configPath}, runtime);
  commands.register(liveCommand(controller));
  const agent = new FakeAgent() as unknown as DshAgent;
  const run = async (line: string) =>
    (await commands.execute(agent, line, [], new AbortController().signal))!.result;
  const close = async () => {
    await controller.dispose();
    runtime.dispose();
  };
  return {controller, runtime, run, close};
}

function switches(): unknown {
  return (JSON.parse(readFileSync(configPath, 'utf8')) as {switches?: unknown}).switches;
}

it('keeps ptt, text, record and the mode across a restart once remember is on', async () => {
  const first = launch();
  try {
    expect((await first.run('/live remember')).text).toContain('/live remember on');
    expect((await first.run('/live remember on')).text).toContain(configPath);
    await first.run('/live ptt on');
    await first.run('/live text off');
    await first.run('/live record on');
    await first.run('/live mode plain');
    expect(switches()).toEqual({remember: true, ptt: true, text: false, record: true, plain: true});
  } finally {
    await first.close();
  }

  const second = launch();
  try {
    expect(second.runtime.viewFor('agent-1').talkMode).toBe('push');
    expect(second.runtime.typedInput).toBe(false);
    expect(second.runtime.getUiMode()).toBe('plain');
    expect((await second.run('/live record')).text).toContain('recording is on');
    expect((await second.run('/live ptt')).text).toContain('PTT is on');
    expect((await second.run('/live remember')).text).toContain('/live remember off');
  } finally {
    await second.close();
  }
});

it('stops persisting with remember off, and the next start is back at the defaults', async () => {
  const first = launch();
  try {
    await first.run('/live remember on');
    await first.run('/live ptt on');
    expect((await first.run('/live remember off')).text).toContain('reset');
    expect(switches()).toBeUndefined();
    await first.run('/live record on');
    await first.run('/live mode plain');
    expect(switches()).toBeUndefined();
  } finally {
    await first.close();
  }

  const second = launch();
  try {
    expect(second.runtime.viewFor('agent-1').talkMode).toBe('open');
    expect(second.runtime.typedInput).toBe(true);
    expect(second.runtime.getUiMode()).toBe('pet');
    expect((await second.run('/live record')).text).toContain('recording is off');
    expect((await second.run('/live remember')).text).toContain('/live remember on');
  } finally {
    await second.close();
  }
});

it('shares the switches section with the other hosts and keeps the keys DSH lacks', async () => {
  writeFileSync(
    configPath,
    JSON.stringify({
      language: 'en',
      switches: {remember: true, notify: true, draft: true, ondemand: true, ptt: true},
    })
  );
  const dsh = launch();
  try {
    expect(dsh.runtime.viewFor('agent-1').talkMode).toBe('push');
    await dsh.run('/live ptt off');
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({
      language: 'en',
      switches: {
        remember: true,
        notify: true,
        draft: true,
        ondemand: true,
        ptt: false,
        text: true,
        record: false,
        plain: false,
      },
    });
  } finally {
    await dsh.close();
  }
});

it('starts at the defaults when the remembered config cannot be read', async () => {
  writeFileSync(configPath, '{"switches": {"remember": true, "ptt": "yes"}}');
  const dsh = launch();
  try {
    expect(dsh.runtime.viewFor('agent-1').talkMode).toBe('open');
    expect((await dsh.run('/live remember')).text).toContain('/live remember on');
  } finally {
    await dsh.close();
  }
});

it('lists remember in the input hint and the unknown-action message', async () => {
  const dsh = launch();
  try {
    const definition = liveCommand(dsh.controller);
    expect(definition.input?.hint).toContain('remember [on|off]');
    expect((await dsh.run('/live nonsense')).text).toContain('remember [on|off]');
  } finally {
    await dsh.close();
  }
});

it('answers in English with a Chinese interface, like the rest of the session log', async () => {
  writeFileSync(configPath, '{"language": "zh-CN"}');
  const dsh = launch();
  try {
    expect((await dsh.run('/live remember')).text).toContain('AmphionLive switches reset');
    expect((await dsh.run('/live remember on')).text).toContain('AmphionLive keeps its switches');
  } finally {
    await dsh.close();
  }
});
