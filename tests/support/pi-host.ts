import {vi} from 'vitest';

/** A JWT whose payload names a ChatGPT account, as Pi's OpenAI login stores it. */
export function jwt(accountId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      'https://api.openai.com/auth': {chatgpt_account_id: accountId},
    })
  ).toString('base64url');
  return `header.${payload}.signature`;
}

/** The parts of Pi's extension API and context that AmphionLive uses, recording what it does. */
export function createPiFake(accessToken = jwt('account-1')) {
  const handlers = new Map<string, Array<(event: any, context: any) => any>>();
  const busHandlers = new Map<string, Array<(value: unknown) => void>>();
  const busEvents: Array<{channel: string; value: unknown}> = [];
  const commands = new Map<string, any>();
  const shortcuts = new Map<string, any>();
  const sentUserMessages: Array<{text: string; options: unknown}> = [];
  const sentMessages: Array<{message: unknown; options: unknown}> = [];
  const entries: Array<{customType: string; data: unknown}> = [];
  const entryRenderers = new Map<string, (...args: any[]) => any>();
  const tools = new Map<string, any>();
  let activeTools = ['read'];
  const registeredCommands: Array<{
    name: string;
    description?: string;
    source: string;
  }> = [];

  const pi = {
    on(name: string, handler: (event: any, context: any) => any) {
      const eventHandlers = handlers.get(name) ?? [];
      eventHandlers.push(handler);
      handlers.set(name, eventHandlers);
      return () => undefined;
    },
    events: {
      on(channel: string, handler: (value: unknown) => void) {
        const channelHandlers = busHandlers.get(channel) ?? [];
        channelHandlers.push(handler);
        busHandlers.set(channel, channelHandlers);
        return () => {
          busHandlers.set(
            channel,
            (busHandlers.get(channel) ?? []).filter(item => item !== handler)
          );
        };
      },
      emit(channel: string, value: unknown) {
        busEvents.push({channel, value});
        for (const handler of busHandlers.get(channel) ?? []) handler(value);
      },
    },
    registerCommand(name: string, options: any) {
      commands.set(name, options);
      registeredCommands.push({
        name,
        description: options.description,
        source: 'extension',
      });
    },
    registerTool(tool: any) {
      tools.set(tool.name, tool);
    },
    getCommands() {
      return registeredCommands;
    },
    registerShortcut(name: string, options: any) {
      shortcuts.set(name, options);
    },
    sendUserMessage(text: string, options?: unknown) {
      sentUserMessages.push({text, options});
    },
    sendMessage(message: unknown, options?: unknown) {
      sentMessages.push({message, options});
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push({customType, data});
    },
    registerEntryRenderer(customType: string, renderer: (...args: any[]) => any) {
      entryRenderers.set(customType, renderer);
    },
    getActiveTools: vi.fn(() => [...activeTools]),
    setActiveTools: vi.fn((names: string[]) => {
      activeTools = [...names];
    }),
    getAllTools: vi.fn(() => [
      {
        name: 'read',
        description: 'Read a file',
        parameters: {
          '~kind': 'Object',
          type: 'object',
          properties: {path: {'~kind': 'String', type: 'string'}},
        },
      },
      {name: 'write', description: 'Write a file', parameters: {type: 'object'}},
    ]),
  };

  let editorText = '';
  const ui = {
    setStatus: vi.fn(),
    setWidget: vi.fn(),
    notify: vi.fn(),
    select: vi.fn(),
    input: vi.fn(),
    confirm: vi.fn(),
    onTerminalInput: vi.fn((_listener: (data: string) => unknown) => () => undefined),
    custom: vi.fn(),
    setEditorText: vi.fn((text: string) => {
      editorText = text;
    }),
    getEditorText: vi.fn(() => editorText),
  };
  const context = {
    mode: 'tui',
    hasUI: true,
    ui,
    abort: vi.fn(),
    isIdle: vi.fn(() => true),
    getSystemPrompt: vi.fn(() => 'AGENT PROMPT'),
    modelRegistry: {
      getProviderAuth: vi.fn(async () => ({auth: {apiKey: accessToken}})),
    },
    sessionManager: {
      getSessionId: () => 'session-1',
      getSessionFile: () => '/tmp/session-1.jsonl',
      buildSessionProjection: () => ({
        messages: [
          {role: 'user', content: 'older request', timestamp: 1},
          {
            role: 'assistant',
            content: [{type: 'text', text: 'recent answer'}],
            timestamp: 2,
          },
        ],
      }),
    },
  };

  return {
    pi,
    context,
    commands,
    shortcuts,
    sentUserMessages,
    sentMessages,
    entries,
    entryRenderers,
    tools,
    registeredCommands,
    busEvents,
    emitBus(channel: string, value: unknown) {
      pi.events.emit(channel, value);
    },
    ui,
    async emit(name: string, event: any = {}) {
      const results: unknown[] = [];
      for (const handler of handlers.get(name) ?? []) {
        results.push(await handler(event, context));
      }
      return results;
    },
  };
}
