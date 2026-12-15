import {expect, it, vi} from 'vitest';
import * as routing from '../harness/provider/amphionlive1/src/route-decider.js';
import type {AudioEngine, RealtimeEvent} from '../harness/core/src/types.js';
import {AmphionLiveDuplexFrontend} from '../harness/provider/amphionlive1/src/frontend.js';

function harness() {
  const handlers = new Map<string, (event: {data?: unknown}) => void>();
  const socket = {
    send: () => {},
    close: () => {},
    addEventListener: (type: string, cb: (event: {data?: unknown}) => void) => handlers.set(type, cb),
  };
  const audio = {
    sendData: () => {},
    setSpeakerSuppressed: async () => {},
    onTransportEvent: () => ({dispose() {}}),
  };
  const events: RealtimeEvent[] = [];
  const frontend = new AmphionLiveDuplexFrontend(
    {websocketUrl: 'ws://localhost'} as ConstructorParameters<typeof AmphionLiveDuplexFrontend>[0],
    'delegation',
    () => socket
  );
  frontend.onEvent(event => events.push(event));
  const connected = frontend.connect(
    {model: 'amphionlive-1', voice: 'serena', instructions: '', initialItems: []},
    audio as unknown as AudioEngine
  );
  handlers.get('open')?.({});
  handlers.get('message')?.({data: JSON.stringify({type: 'session.ready'})});
  const frame = (data: unknown) => handlers.get('message')?.({data: JSON.stringify(data)});
  return {frontend, events, frame, connected};
}

const delegations = (events: RealtimeEvent[]) =>
  events.filter(event => event.type === 'delegation.created');

it('steers a typed call and drops its echo inside the repeat window', async () => {
  const {events, frame, connected} = harness();
  await connected;
  const call = {type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Find the bug in main.ts', kind: 'task'}};
  frame(call);
  frame({...call, frame: 2});
  expect(delegations(events)).toMatchObject([{text: 'Find the bug in main.ts', mode: 'steer'}]);
});

it('ignores generated controls, rejects invalid kinds and handles memory once', async () => {
  const {events, frame, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Review the code.', kind: 'task'}});
  frame({type: 'tool_call', frame: 2, name: 'delegate', arguments: {text: 'Fix it instead.', kind: 'interrupt'}});
  frame({type: 'tool_call', frame: 3, name: 'delegate', arguments: {text: 'Stop.', kind: 'cancel'}});
  frame({type: 'tool_call', frame: 4, name: 'delegate', arguments: {text: 'Run it.', kind: 'run'}});
  expect(delegations(events).map(event => event.mode)).toEqual(['steer', 'steer', 'steer']);
  const note = {type: 'tool_call', name: 'memory', arguments: {op: 'add', text: 'I use pnpm.'}};
  frame({...note, frame: 5});
  frame({...note, frame: 6});
  expect(events.filter(e => e.type === 'memory.requested')).toEqual([
    {type: 'memory.requested', op: 'add', text: 'I use pnpm.'},
  ]);
});

it('sends a delegation marked as a steer at once, without waiting for anything (#26)', async () => {
  const {events, frame, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 3, name: 'delegate', arguments: {text: 'Book a table for two.'}, delegate_mode: 'steer'});
  // Synchronous: no tick passes before it is out.
  expect(delegations(events)).toMatchObject([{text: 'Book a table for two.', mode: 'steer'}]);
  frame({type: 'tool_call', frame: 4, name: 'delegate', arguments: {text: 'Cancel that, please.'}, delegate_mode: 'steer'});
  expect(delegations(events).at(-1)).toMatchObject({text: 'Cancel that, please.', mode: 'steer'});
});

it('keeps calls in order when an optional decider overrides the default steer', async () => {
  const decide = vi.fn(async () => ({choice: 'cancel' as const, confidence: 1}));
  const config = vi.spyOn(routing, 'deciderFromEnv').mockReturnValue({name: 'test', decide});
  const {events, frame, connected} = harness();
  config.mockRestore();
  await connected;
  const send = (text: string, kind: string) => frame({type: 'tool_call', name: 'delegate', arguments: {text, kind}});
  send('Book a table.', 'interrupt');
  frame({type: 'user.text', final: true, text: 'Cancel reservation A100.'});
  send('Never mind.', 'task');
  frame({type: 'user.text', final: true, text: 'Track order A200.'});
  send('Track order A201.', 'cancel');
  expect(delegations(events).map(event => event.mode)).toEqual(['steer']);
  await vi.waitFor(() => expect(delegations(events).map(event => event.mode)).toEqual(['steer', 'cancel', 'steer']));
  expect(delegations(events).at(-1)?.text).toBe('Track order A200.');
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide).toHaveBeenCalledWith('Never mind.', ['Book a table.'], undefined);
});

it('passes the heard order number when the model rewrites it', async () => {
  const {events, frame, connected} = harness();
  await connected;
  frame({type: 'user.text', delta: '', final: true, text: 'My order number is W4082. Can you tell me where it is'});
  // The caption is still a user turn for the voice context (#34).
  expect(events).toContainEqual({
    type: 'turn.done',
    role: 'user',
    transcript: 'My order number is W4082. Can you tell me where it is',
  });
  frame({
    type: 'tool_call',
    frame: 4,
    name: 'delegate',
    arguments: {text: 'My order number is W4802, can you tell me where it is?'},
    delegate_mode: 'steer',
  });
  expect(delegations(events)).toMatchObject([
    {mode: 'steer', text: 'My order number is W4082. Can you tell me where it is'},
  ]);
});

it.each([
  {shape: 'kindless', extra: {}, args: {}},
  {shape: 'legacy', extra: {}, args: {kind: 'interrupt'}},
  {shape: 'steer', extra: {delegate_mode: 'steer'}, args: {kind: 'task'}},
])('keeps the Qwen transcript for a $shape call with a conflicting caption', async ({extra, args}) => {
  const {events, frame, connected} = harness();
  await connected;
  const caption = 'Track my order W4802.';
  const text = 'Track my order W4082.';
  frame({type: 'user.text', delta: '', final: true, text: caption});
  const call = {
    type: 'tool_call',
    name: 'delegate',
    delegate_text_source: 'qwen_asr',
    arguments: {...args, text},
    ...extra,
  };
  frame({...call, frame: 1});
  frame({...call, frame: 2});
  expect(events).toContainEqual({type: 'turn.done', role: 'user', transcript: caption});
  expect(delegations(events)).toMatchObject([{mode: 'steer', text}]);

  // The source marker applies only to this delegation. An unmarked follow-up keeps the old guard.
  frame({type: 'user.text', delta: '', final: true, text: 'Also track order A110.'});
  frame({type: 'tool_call', frame: 3, name: 'delegate', arguments: {text: 'Also track order A101.'}});
  expect(delegations(events).at(-1)).toMatchObject({mode: 'steer', text: 'Also track order A110.'});
});

it('keeps a running task open after a generated interrupt and delivers its result once', async () => {
  const {frontend, frame, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Book a table for two.', kind: 'task'}});
  frame({type: 'tool_call', frame: 2, name: 'delegate', arguments: {text: 'Make it four.', kind: 'interrupt'}});
  const result = (delegationId: string) =>
    frontend.deliver({type: 'result', outcome: 'done', delegationId, text: 'Table for four at 7.', openingHeard: false});
  const first = result('amphionlive-delegation-1');
  expect(first.context[0]?.text).toContain('Table for four at 7.');
  expect(result('amphionlive-delegation-2').spoken).toBe(false);
});

it('accepts the same request again once its result has been delivered', async () => {
  const {events, frame, frontend, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Book a table for two.'}, delegate_mode: 'steer'});
  frontend.deliver({type: 'result', outcome: 'done', delegationId: 'amphionlive-delegation-1', text: 'Table at 7.', openingHeard: false});
  frame({type: 'tool_call', frame: 2, name: 'delegate', arguments: {text: 'Book a table for two.'}, delegate_mode: 'steer'});
  expect(delegations(events)).toHaveLength(2);
});

it('leaves the answer of a single task worded as the agent wrote it', async () => {
  const {frontend, frame, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Book a table for two.'}});
  await new Promise(resolve => setImmediate(resolve));
  const delivery = frontend.deliver({
    type: 'result',
    outcome: 'done',
    delegationId: 'amphionlive-delegation-1',
    text: 'Table at 7.',
    openingHeard: false,
  });
  expect(delivery.context[0]?.text).toBe('result done\nTable at 7.');
});
