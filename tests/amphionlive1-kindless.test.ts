import {expect, it} from 'vitest';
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

it('keeps an explicit delegate kind and drops the same call repeated inside the window', async () => {
  const {events, frame, connected} = harness();
  await connected;
  const call = {type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Find the bug in main.ts', kind: 'task'}};
  frame(call);
  frame({...call, frame: 2});
  expect(delegations(events)).toMatchObject([{text: 'Find the bug in main.ts', mode: 'task'}]);
});

it('routes a training-profile interrupt directly and handles a memory call once', async () => {
  const {events, frame, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Review the code.', kind: 'task'}});
  frame({type: 'tool_call', frame: 2, name: 'delegate', arguments: {text: 'Fix it instead.', kind: 'interrupt'}});
  expect(delegations(events).map(event => event.mode)).toEqual(['task', 'interrupt']);
  const note = {type: 'tool_call', name: 'memory', arguments: {op: 'add', text: 'I use pnpm.'}};
  frame({...note, frame: 3});
  frame({...note, frame: 4});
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

it('does not speak the result of a task that was replaced, and speaks the current one once', async () => {
  const {frontend, frame, connected} = harness();
  await connected;
  frame({type: 'tool_call', frame: 1, name: 'delegate', arguments: {text: 'Book a table for two.', kind: 'task'}});
  frame({type: 'tool_call', frame: 2, name: 'delegate', arguments: {text: "What is Nvidia's stock price?", kind: 'interrupt'}});
  const result = (delegationId: string, text: string) =>
    frontend.deliver({type: 'result', outcome: 'done', delegationId, text, openingHeard: false});
  expect(result('amphionlive-delegation-1', 'Table at 7.').spoken).toBe(false);
  const current = result('amphionlive-delegation-2', 'The price is 140.');
  expect(current.context[0]?.text).toContain("What is Nvidia's stock price?");
  expect(current.context[0]?.text).toContain('The price is 140.');
  expect(result('amphionlive-delegation-2', 'The price is 140.').spoken).toBe(false);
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
