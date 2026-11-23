import {expect, it, vi} from 'vitest';
import {PiHarnessAdapter} from '../harness/hosts/pi/src/adapter.js';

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
