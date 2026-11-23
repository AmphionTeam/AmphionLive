import {expect, it, vi} from 'vitest';
import type {BackendEvent} from '@amphionlive/core';
import {PiHarnessAdapter} from '../harness/hosts/pi/src/adapter.js';

it('delivers a final streamed answer once and still announces work before a tool call', () => {
  const handlers = new Map<string, (event: unknown, context: unknown) => void>();
  const adapter = new PiHarnessAdapter({
    on: (name: string, fn: (event: unknown, context: unknown) => void) => handlers.set(name, fn),
    events: {on: vi.fn()},
    registerEntryRenderer: vi.fn(),
  } as unknown as ConstructorParameters<typeof PiHarnessAdapter>[0]);
  const emit = (name: string, event: unknown) => handlers.get(name)!(event, {});
  const update = (type: string, delta?: string) =>
    emit('message_update', {assistantMessageEvent: {type, delta}});
  const end = (stopReason: string, text: string) =>
    emit('message_end', {message: {role: 'assistant', stopReason, content: [{type: 'text', text}]}});
  const events: BackendEvent[] = [];
  const listener = adapter.onBackendEvent(event => events.push(event));
  const progress = 'I found the file. I will check the implementation. Then I will test it.';
  const opening = "It's a terminal game, not a web game. It uses curses. ";
  const result = opening + 'You can run it in a terminal.';
  try {
    emit('agent_start', {});
    update('start');
    update('text_delta', progress);
    update('toolcall_start');
    end('toolUse', progress);
    update('start');
    update('text_delta', opening);
    update('text_delta', 'You can run it ');
    update('thinking_start');
    update('text_delta', 'in a terminal.');
    end('stop', result);
    emit('agent_settled', {aborted: false});
    expect(events.filter(e => e.type === 'update').map(e => e.text)).toEqual([progress]);
    expect(events.filter(e => e.type === 'task.finished').map(e => e.result)).toEqual([result]);
  } finally {
    listener.dispose();
  }
});

it('accepts a new delegated task after the last listener disconnects during an abort', async () => {
  const handlers = new Map<string, (event: unknown, context: unknown) => void>();
  const sendUserMessage = vi.fn();
  const abort = vi.fn();
  const adapter = new PiHarnessAdapter({
    on: (name: string, fn: (event: unknown, context: unknown) => void) => handlers.set(name, fn),
    events: {on: vi.fn()},
    getCommands: () => [],
    registerEntryRenderer: vi.fn(),
    sendUserMessage,
  } as unknown as ConstructorParameters<typeof PiHarnessAdapter>[0]);
  const firstSession = adapter.onBackendEvent(vi.fn());
  const first = await adapter.submit({text: 'first request', mode: 'new'});
  handlers.get('agent_start')!({}, {abort});
  await adapter.cancel(first);
  expect(abort).toHaveBeenCalledOnce();
  firstSession.dispose();
  handlers.get('agent_settled')!({aborted: true}, {abort});

  const secondSession = adapter.onBackendEvent(vi.fn());
  try {
    await adapter.submit({text: 'next request', mode: 'new'});
    expect(sendUserMessage).toHaveBeenLastCalledWith('next request', undefined);
  } finally {
    secondSession.dispose();
  }
});
