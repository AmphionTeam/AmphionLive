// Changing a call without hanging up (harness/hosts/web/client.js update(), session.update): sent only where
// session.ready says the server can, a refused update leaves the call on, and the stand-in gateway answers as the model
// server does. Also a built page's tools.json read as its tools (workspace-preview.js pageTools).
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
// @ts-expect-error a plain browser module without types
import {DuplexSession} from '../harness/hosts/web/client.js';
// @ts-expect-error a plain browser module without types
import {pageTools} from '../harness/hosts/web/workspace-preview.js';
// @ts-expect-error the mock gateway is plain JavaScript
import {startMockServer} from '../harness/hosts/web/mock_server.mjs';

const move = {name: 'move', description: 'Move the robot: a direction and a number of cells.',
  parameters: {type: 'object', properties: {direction: {type: 'string', enum: ['up', 'down', 'left', 'right']}}}};

/** A session on a stand-in socket, already past session.ready with `ready`'s fields. */
function live(ready: Record<string, unknown>, mode = 'delegation', inlineReadHelp = false) {
  class Socket {
    protocol = '';
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
  }
  const session = new DuplexSession({url: 'ws://localhost', mode, WebSocketImpl: Socket, inlineReadHelp});
  session.start();
  session.socket.onopen();
  session.handleMessage(JSON.stringify({type: 'session.ready', ...ready}));
  const sent = () => session.socket.send.mock.calls.map(([data]: [string]) => JSON.parse(data))
    .filter((frame: {type: string}) => frame.type === 'session.update');
  return {session, sent};
}

describe('inline About tool results', () => {
  it('negotiates the feature and correlates only the About receipt', () => {
    const {session} = live({inline_read_help: true}, 'delegation', true);
    session.sendToolResult('lookup', {readHelpFrame: 96});
    session.sendToolResult('backend result');
    const [start, lookup, backend] = session.socket.send.mock.calls.map(([data]: [string]) => JSON.parse(data));
    expect(start).toMatchObject({type: 'session.start', inline_read_help: true});
    expect(lookup).toEqual({type: 'input.text', role: 'tool', text: 'lookup', inline_read_help: true, tool_call_frame: 96});
    expect(backend).toEqual({type: 'input.text', role: 'tool', text: 'backend result'});
  });

  it('uses the legacy receipt when the server does not advertise inline lookup', () => {
    const {session} = live({}, 'delegation', true);
    session.sendToolResult('lookup', {readHelpFrame: 0});
    expect(JSON.parse(session.socket.send.mock.calls[1][0])).toEqual({type: 'input.text', role: 'tool', text: 'lookup'});
  });
});

describe('session.update from the client', () => {
  it('sends new tools and a voice where the server says it can', () => {
    const {session, sent} = live({session_update: ['session_tools', 'voice']});
    expect(session.update({tools: [move]})).toBe(true);
    expect(session.update({voiceSample: 'AAAA'})).toBe(true);
    expect(session.update({voice: 'default'})).toBe(true);
    expect(sent()).toEqual([
      {type: 'session.update', session_tools: [move]},
      {type: 'session.update', voice_sample: 'AAAA'},
      {type: 'session.update', voice: 'default'},
    ]);
    expect(session.tools).toEqual([move]);
    expect([session.voice, session.voiceSample]).toEqual(['default', '']);
  });

  it('sends nothing to a server that cannot, and no tools on a Q&A call', () => {
    const before = live({});
    expect(before.session.update({tools: [move]})).toBe(false);
    expect(before.session.update({voice: 'default'})).toBe(false);
    expect(before.sent()).toEqual([]);
    const qa = live({session_update: ['session_tools', 'voice']}, 'qa');
    expect(qa.session.update({tools: [move]})).toBe(false);
    expect(qa.session.update({voice: 'default'})).toBe(true);
  });

  it('reports a refused update and stays on the call; confirmations come through', () => {
    const {session} = live({session_update: ['session_tools', 'voice']});
    const failed = vi.fn();
    const updated = vi.fn();
    const continued = vi.fn();
    session.on('update.failed', failed);
    session.on('session.updated', updated);
    session.on('session.continued', continued);
    session.handleMessage(JSON.stringify({type: 'error', code: 'session_update_invalid', message: 'names must be unique'}));
    expect(failed).toHaveBeenCalledWith({code: 'session_update_invalid', message: 'names must be unique'});
    expect(session.state).toBe('live');
    session.handleMessage(JSON.stringify({type: 'session.continued', reason: 'tools_changed', frame: 3}));
    session.handleMessage(JSON.stringify({type: 'session.updated', session_tools: ['move'], frame: 3}));
    session.handleMessage(JSON.stringify({type: 'session.updated', voice: 'clone', frame: 4}));
    expect(continued).toHaveBeenCalledWith({reason: 'tools_changed'});
    expect(updated.mock.calls).toEqual([[{tools: ['move'], voice: undefined}], [{tools: undefined, voice: 'clone'}]]);
  });
});

describe('session.update on the stand-in gateway', () => {
  let mock: {url: string; close: () => Promise<void>};
  beforeAll(async () => {
    mock = await startMockServer({port: 0, anonymousWs: true, readyDelayMs: 0});
  });
  afterAll(async () => {
    await mock.close();
  });

  /** Opens a call on the mock and collects what it sends back. */
  async function call(mode: string) {
    const socket = new WebSocket(mock.url.replace(/^http/, 'ws'));
    const frames: Array<Record<string, unknown>> = [];
    socket.addEventListener('message', event => typeof event.data === 'string' && frames.push(JSON.parse(event.data)));
    await new Promise(resolve => socket.addEventListener('open', resolve));
    // A delegation call without a computer is one with page tools (the mock refuses it otherwise).
    const look = {name: 'look', description: 'Describe the board.', parameters: {type: 'object', properties: {}}};
    socket.send(JSON.stringify({type: 'session.start', mode, voice: 'default', session_tools: [look]}));
    await vi.waitFor(() => expect(frames.some(frame => frame.type === 'session.ready')).toBe(true));
    return {socket, frames};
  }

  it('swaps the page tools and the voice, and refuses what it cannot do', async () => {
    const {socket, frames} = await call('delegation');
    expect(frames.find(frame => frame.type === 'session.ready')?.session_update).toEqual(['session_tools', 'voice']);
    socket.send(JSON.stringify({type: 'session.update', session_tools: [move]}));
    socket.send(JSON.stringify({type: 'session.update', voice_sample: 'AAAA'}));
    socket.send(JSON.stringify({type: 'session.update'}));
    await vi.waitFor(() => expect(frames.filter(frame => /^session\.(updated|continued)$|^error$/.test(String(frame.type)))).toHaveLength(4));
    const answers = frames.filter(frame => /^session\.(updated|continued)$|^error$/.test(String(frame.type)));
    expect(answers.map(({type, reason, session_tools, voice, code}) => ({type, reason, session_tools, voice, code}))).toEqual([
      {type: 'session.continued', reason: 'tools_changed', session_tools: undefined, voice: undefined, code: undefined},
      {type: 'session.updated', reason: undefined, session_tools: ['move'], voice: undefined, code: undefined},
      {type: 'session.updated', reason: undefined, session_tools: undefined, voice: 'clone', code: undefined},
      {type: 'error', reason: undefined, session_tools: undefined, voice: undefined, code: 'session_update_invalid'},
    ]);
    socket.close();
  });
});

describe("a page's tools.json", () => {
  it('keeps the usable entries', () => {
    expect(pageTools([move, {name: 'x'}, {description: 'no name', parameters: {}}, null])).toEqual([move]);
    expect(pageTools({not: 'a list'})).toEqual([]);
  });
});
