import {describe, expect, it} from 'vitest';
import {CodexHarnessAdapter} from '@amphionlive/host-codex-cli';
import type {BackendEvent} from '@amphionlive/core';
import {readFileSync} from 'node:fs';
import {VOICE_AGENT_GUIDANCE} from '../harness/hosts/pi/src/adapter.js';

function fixture() {
  const adapter = new CodexHarnessAdapter('thread-a');
  const events: BackendEvent[] = [];
  adapter.onBackendEvent(event => events.push(event));
  return {adapter, events};
}
describe('Codex official-plugin handoff', () => {
  it('delivers a logical task to the existing agent and queues the next one', async () => {
    const {adapter, events} = fixture();
    const first = await adapter.submit({text: 'first', mode: 'new'});
    const second = await adapter.submit({text: 'second', mode: 'new'});
    expect(events).toEqual([]);
    expect(adapter.takeInstructions()).toEqual([{taskId: first, mode: 'new', text: 'first'}]);
    adapter.finishTask(first, 'Done');
    expect(adapter.takeInstructions()).toEqual([{taskId: second, mode: 'new', text: 'second'}]);
    expect(events.map(event => event.type)).toEqual([
      'task.started',
      'task.finished',
      'task.started',
    ]);
    adapter.dispose();
  });
  it('requires the old logical task to stop before delivering a replacement', async () => {
    const {adapter} = fixture();
    const id = await adapter.submit({text: 'first', mode: 'new'});
    adapter.takeInstructions();
    await adapter.submit({text: 'replace', mode: 'interrupt'});
    expect(adapter.takeInstructions()[0].mode).toBe('interrupt');
    expect(() => adapter.finishTask(id, 'not stopped')).toThrow('must wait');
    adapter.finishTask(id, '', true);
    expect(adapter.takeInstructions()).toEqual([{taskId: id, mode: 'new', text: 'replace'}]);
    adapter.dispose();
  });
  it('cancels a pending redirect without submitting new work', async () => {
    const {adapter, events} = fixture();
    const id = await adapter.submit({text: 'first', mode: 'new'});
    await adapter.submit({text: 'replace', mode: 'interrupt'});
    await adapter.cancel(id);
    adapter.takeInstructions();
    adapter.finishTask(id, '', true);
    expect(adapter.takeInstructions()).toEqual([]);
    expect(events.at(-1)).toMatchObject({type: 'task.failed', taskId: id, aborted: true});
    adapter.dispose();
  });
  it('keeps image attachments in the cooperative handoff', async () => {
    const {adapter} = fixture();
    await adapter.submit({
      text: 'inspect',
      mode: 'new',
      images: [{data: 'YWJj', mimeType: 'image/png'}],
    });
    expect(adapter.takeInstructions()[0].images).toEqual([{data: 'YWJj', mimeType: 'image/png'}]);
    adapter.dispose();
  });
  it('rejects duplicate task results and never claims native approval ownership', async () => {
    const {adapter} = fixture();
    const id = await adapter.submit({text: 'work', mode: 'new'});
    adapter.takeInstructions();
    adapter.finishTask(id, 'done');
    expect(() => adapter.finishTask(id, 'duplicate')).toThrow('already resolved');
    await expect(adapter.answerApproval()).rejects.toThrow('native Codex approval dialog');
    expect(adapter.ui.showDraft).toBeUndefined();
    expect('complete' in adapter).toBe(false);
    adapter.dispose();
  });
  it('clears all queued work on an official native interrupt', async () => {
    const {adapter, events} = fixture();
    await adapter.submit({text: 'first', mode: 'new'});
    await adapter.submit({text: 'second', mode: 'new'});
    adapter.abortAll();
    expect(adapter.takeInstructions()).toEqual([]);
    expect(events.filter(event => event.type === 'task.failed')).toHaveLength(2);
    adapter.dispose();
  });
  it('declares a standard MCP/skills/hooks plugin, without a replacement Codex command', () => {
    const root = 'harness/hosts/codex-cli/';
    const manifest = JSON.parse(readFileSync(root + 'package.json', 'utf8'));
    const plugin = JSON.parse(readFileSync(root + 'plugin/.codex-plugin/plugin.json', 'utf8'));
    const mcp = JSON.parse(readFileSync(root + 'plugin/.mcp.json', 'utf8'));
    expect(plugin).toMatchObject({
      name: 'amphionlive-codex',
      skills: './skills',
      hooks: './hooks/hooks.json',
    });
    expect(mcp.mcpServers.amphionlive.command).toBe('amphionlive-codex-host');
    expect(manifest.bin.codex).toBeUndefined();
    expect(manifest.files).toEqual(['dist', 'doctor.mjs', 'plugin']);
  });
  it('carries the voice guidance the other hosts add to the prompt in the live skill', () => {
    const flat = (text: string) => text.replace(/\s+/g, ' ');
    const skill = flat(readFileSync('harness/hosts/codex-cli/plugin/skills/live/SKILL.md', 'utf8'));
    const points = VOICE_AGENT_GUIDANCE.split('\n- ').slice(1).map(flat);
    expect(points).toHaveLength(3);
    expect(skill).toContain(points[0]);
    expect(skill).toContain(points[2]);
    // The final reply point also names task_result, which is what the voice reads out.
    expect(skill).toContain('Open your final reply, and the `task_result` text, with');
    expect(skill).toContain(points[1].replace(/^Open your final reply with /, ''));
  });
});
