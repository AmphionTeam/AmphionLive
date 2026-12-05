#!/usr/bin/env node
/** Official MCP stdio server. No Codex binary, app-server client or TUI patch. */
import {createInterface} from 'node:readline';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MAX_RPC_BYTES, number, object, sessionId, string} from './bridge.js';
import {contextFile, PluginSession, type HookInput} from './runtime.js';

/** The version of the package this host ships in, for the MCP `serverInfo`. */
function packageVersion(): string {
  let root = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(root, 'package.json'))) {
    const parent = dirname(root);
    if (root === parent) return '0.0.0';
    root = parent;
  }
  return string(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version);
}

const output = process.stdout.write.bind(process.stdout);
console.log = console.error;
console.info = console.error;
const sessions = new Map<string, Promise<PluginSession>>();
const requests = new Map<string, AbortController>();
const clientReplies = new Map<
  string,
  {resolve(value: unknown): void; reject(error: Error): void}
>();
let capabilities: Record<string, unknown> = {};
let nextClientRequest = 0;
let closing = false;
const write = (value: unknown) => output(JSON.stringify(value) + '\n');
const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties: {
    sessionId: {
      type: 'string',
      description: 'Exact session_id supplied by a AmphionLive hook in this Codex session',
    },
    ...properties,
  },
  required: ['sessionId', ...required],
  additionalProperties: false,
});
export const TOOLS = [
  {
    name: 'live',
    description:
      'Control AmphionLive voice in this official Codex session. Use toggle (the default), start, stop, status, talk, mute, unmute, ptt on/off, text on/off, notify on/off, remember on/off, config, voice, devices, setup, login or logout; the lab adds record on/off, export, mode and delegation. Starting voice is user initiated. Composer drafts and native keybindings are not plugin capabilities.',
    inputSchema: schema(
      {
        action: {
          type: 'string',
          description: 'Control action, or input to send text/images to the voice frontend',
        },
        text: {type: 'string'},
        images: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              data: {type: 'string', description: 'Base64 image'},
              mimeType: {type: 'string'},
            },
            required: ['data', 'mimeType'],
            additionalProperties: false,
          },
        },
      },
      []
    ),
  },
  {
    name: 'listen',
    description:
      'Wait for a spoken instruction, transcript or voice state change. Does not start voice; call live start first when the user asks for voice. Deliver returned instructions to the current coding agent using normal Codex tools. No second coding session is started. Repeat while the user wants a voice conversation.',
    inputSchema: schema(
      {timeoutSeconds: {type: 'integer', minimum: 1, maximum: 30, default: 25}},
      []
    ),
  },
  {
    name: 'task_result',
    description:
      'Report the outcome of a task obtained from AmphionLive. Put the substantive result in normal Codex assistant output first: this tool delivers the spoken result but does not render a terminal result card. For an interrupt/cancel, stop that logical task at a safe boundary and report aborted=true before replacement work. This does not bypass native approvals.',
    inputSchema: schema(
      {
        taskId: {type: 'string'},
        text: {type: 'string'},
        aborted: {type: 'boolean'},
        error: {type: 'string'},
      },
      ['taskId', 'text']
    ),
  },
  {
    name: 'say',
    description:
      'Speak a short progress report, reminder or result through AmphionLive when notifications are enabled.',
    inputSchema: schema(
      {kind: {type: 'string', enum: ['report', 'remind', 'result']}, text: {type: 'string'}},
      ['kind', 'text']
    ),
  },
];

async function elicit(
  title: string,
  requestedSchema: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  if (!('elicitation' in capabilities))
    throw new Error(
      'this Codex client cannot open MCP setting dialogs. Name what you want instead, such as "ptt on" or "config voice marin"; devices stay the system default.'
    );
  const id = `livecode-setting-${++nextClientRequest}`;
  const result = await new Promise<unknown>((resolve, reject) => {
    clientReplies.set(id, {resolve, reject});
    write({
      jsonrpc: '2.0',
      id,
      method: 'elicitation/create',
      params: {mode: 'form', message: title, requestedSchema},
    });
  });
  const response = object(result);
  return response.action === 'accept' ? object(response.content) : null;
}
function session(id: string): Promise<PluginSession> {
  let ready = sessions.get(id);
  if (!ready) {
    const file = contextFile(id);
    if (!existsSync(file))
      throw new Error(
        'In this Codex session, type $live status to request its AmphionLive session ID. If the ID is still missing, run amphionlive-codex doctor in your project terminal and follow the hook review steps it lists.'
      );
    const context = object(JSON.parse(readFileSync(file, 'utf8'))) as unknown as HookInput;
    if (sessionId(context.session_id) !== id) throw new Error('Mismatched session context');
    const runtime = new PluginSession(id, context, elicit);
    ready = runtime.open().then(() => runtime);
    const current = ready;
    sessions.set(id, current);
    const forget = () => {
      if (sessions.get(id) === current) sessions.delete(id);
    };
    runtime.onClose = forget;
    void current.catch(forget);
  }
  return ready;
}
async function callTool(params: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const name = string(params.name),
    args = object(params.arguments);
  const runtime = await session(sessionId(args.sessionId));
  if (name === 'live') {
    const action = args.action === undefined ? 'toggle' : string(args.action).trim() || 'toggle';
    if (action === 'input') {
      if (args.images !== undefined && !Array.isArray(args.images))
        throw new Error('images must be an array');
      const images = (args.images as unknown[] | undefined)?.map(value => {
        const image = object(value);
        return {data: string(image.data), mimeType: string(image.mimeType)};
      });
      if (
        !runtime.controller.receiveInput(args.text === undefined ? '' : string(args.text), images)
      )
        throw new Error(
          'The running voice frontend did not accept this input. Check voice status, text mode and frontend capabilities.'
        );
    } else {
      await runtime.control(action);
      if (action === 'status') runtime.recordSetup('status');
      if (['toggle', 'start'].includes(action) && runtime.controller.running)
        runtime.recordSetup('call');
    }
  } else if (name === 'listen')
    return runtime.listen(
      args.timeoutSeconds === undefined ? 25 : number(args.timeoutSeconds),
      signal
    );
  else if (name === 'task_result') {
    if (args.aborted !== undefined && typeof args.aborted !== 'boolean')
      throw new Error('aborted must be boolean');
    runtime.finishTask(
      string(args.taskId),
      string(args.text),
      args.aborted === true,
      args.error === undefined ? undefined : string(args.error)
    );
  } else if (name === 'say') {
    const kind = string(args.kind);
    if (!['report', 'remind', 'result'].includes(kind))
      throw new Error('Invalid voice notice kind');
    if (!runtime.adapter.noticesEnabled)
      throw new Error(
        'AmphionLive notifications are off. Enable notify on before speaking agent notices.'
      );
    if (!runtime.adapter.sayToUser(kind as 'report' | 'remind' | 'result', string(args.text)))
      throw new Error('Voice delivery is unavailable');
  } else throw new Error(`Unknown AmphionLive tool ${name}`);
  return runtime.snapshot();
}
async function receive(message: Record<string, unknown>): Promise<void> {
  const id = message.id;
  if (!message.method) {
    const reply = clientReplies.get(String(id));
    // A late or duplicate reply has no waiter; dropping it keeps the other sessions alive.
    if (!reply) return;
    clientReplies.delete(String(id));
    if (message.error) reply.reject(new Error(JSON.stringify(message.error)));
    else reply.resolve(message.result);
    return;
  }
  if (message.method === 'notifications/cancelled') {
    requests.get(String(object(message.params).requestId))?.abort();
    return;
  }
  if (id === undefined) return;
  const abort = new AbortController();
  requests.set(String(id), abort);
  try {
    let result: unknown;
    if (message.method === 'initialize') {
      const params = object(message.params);
      capabilities = object(params.capabilities);
      result = {
        protocolVersion: string(params.protocolVersion),
        capabilities: {tools: {}},
        serverInfo: {name: 'amphionlive', version: packageVersion()},
      };
    } else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list') result = {tools: TOOLS};
    else if (message.method === 'tools/call') {
      try {
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify(await callTool(object(message.params), abort.signal)),
            },
          ],
        };
      } catch (error) {
        result = {
          isError: true,
          content: [{type: 'text', text: error instanceof Error ? error.message : String(error)}],
        };
      }
    } else {
      write({jsonrpc: '2.0', id, error: {code: -32601, message: 'Method not found'}});
      return;
    }
    write({jsonrpc: '2.0', id, result});
  } catch (error) {
    write({
      jsonrpc: '2.0',
      id,
      error: {code: -32602, message: error instanceof Error ? error.message : String(error)},
    });
  } finally {
    requests.delete(String(id));
  }
}
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  for (const pending of requests.values()) pending.abort();
  for (const pending of clientReplies.values()) pending.reject(new Error('Codex disconnected'));
  clientReplies.clear();
  const outcomes = await Promise.allSettled(
    [...sessions.values()].map(async ready => (await ready).close())
  );
  for (const outcome of outcomes)
    if (outcome.status === 'rejected') {
      console.error(outcome.reason);
      process.exitCode = 1;
    }
  input.close();
  process.stdin.destroy();
}
const input = createInterface({input: process.stdin});
input.on('line', line => {
  if (Buffer.byteLength(line) > MAX_RPC_BYTES) {
    console.error('MCP message exceeds 32 MiB');
    void shutdown();
    return;
  }
  try {
    void receive(object(JSON.parse(line))).catch(error => {
      console.error(error);
      void shutdown();
    });
  } catch (error) {
    write({jsonrpc: '2.0', id: null, error: {code: -32700, message: String(error)}});
  }
});
input.on('close', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
process.on('SIGINT', () => {
  void shutdown();
});
