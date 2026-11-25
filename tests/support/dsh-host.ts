import type {
  DshAgent,
  DshAnyEvent,
  DshApprovalOutcome,
  DshApprovalRequestEvent,
  DshCommandDefinition,
  DshCommandRuntime,
  DshUserMessage,
} from '@amphionlive/host-dsh';

export type Listener = (...args: never[]) => unknown;

/** Minimal Cordis surface: named listeners plus a service store. */
export class FakeContext {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly services = new Map<string, unknown>();

  on(event: string, listener: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  get(name: string): unknown {
    return this.services.get(name);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      void (listener as (...a: unknown[]) => unknown)(...args);
    }
  }

  /** Directly invoke the waterfall handler for one request. */
  approvalOutcome(
    request: DshApprovalRequestEvent,
    next: () => Promise<DshApprovalOutcome>
  ): Promise<DshApprovalOutcome> {
    const handler = [...(this.listeners.get('approval/request') ?? [])][0] as (
      request: DshApprovalRequestEvent,
      next: () => Promise<DshApprovalOutcome>
    ) => Promise<DshApprovalOutcome>;
    return handler(request, next);
  }
}

export class FakeSession {
  readonly id = 'session-1';
  readonly events: DshAnyEvent[] = [];

  async append(type: string, data: unknown): Promise<DshAnyEvent> {
    const event = {seq: this.events.length + 1, ts: Date.now(), type, data} as DshAnyEvent;
    this.events.push(event);
    return event;
  }

  snapshotEvents(): readonly DshAnyEvent[] {
    return this.events;
  }
}

export class FakeAgent {
  readonly id = 'agent-1';
  readonly session = new FakeSession();
  readonly ctx = new FakeContext();
  readonly followups: DshUserMessage[] = [];
  readonly steers: DshUserMessage[] = [];
  readonly injected: DshUserMessage[] = [];
  readonly cancels: unknown[] = [];
  status: 'idle' | 'running' = 'idle';

  followup(message: DshUserMessage) {
    this.followups.push(message);
    return {id: 'inbox-1'};
  }

  steer(message: DshUserMessage) {
    this.steers.push(message);
    return {id: 'steer-1'};
  }

  inject(message: DshUserMessage) {
    this.injected.push(message);
  }

  async cancel(request?: unknown) {
    this.cancels.push(request);
  }

  async whenIdle() {}
}

export class FakeCommands implements DshCommandRuntime {
  readonly definitions = new Map<string, DshCommandDefinition>();
  readonly executed: string[] = [];
  private seq = 0;

  list(): readonly {name: string; description?: string}[] {
    return [...this.definitions.keys()].map(name => ({
      name,
      description: this.definitions.get(name)?.description,
    }));
  }

  find(_agent: never, name: string) {
    return this.definitions.get(name);
  }

  async execute(
    agent: DshAgent,
    line: string,
    _attachments: readonly unknown[],
    signal: AbortSignal
  ) {
    const match = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u.exec(line);
    const name = match?.[1];
    const definition = name === undefined ? undefined : this.definitions.get(name);
    if (match === null || name === undefined || definition === undefined) return undefined;
    this.executed.push(line);
    const commandId = `cmd-${++this.seq}`;
    const rawInput = line.slice(match[0].length);
    const session = agent.session as unknown as FakeSession;
    session.events.push(
      makeEvent(session.events.length + 1, 'command/run', {
        commandId,
        name,
        ...(definition.recordInput === false ? {} : {args: rawInput}),
        source: {kind: 'user'},
      })
    );
    const result = await definition.handler({
      commandId,
      agent,
      rawInput,
      signal,
    });
    session.events.push(
      makeEvent(session.events.length + 1, 'command/done', {
        commandId,
        kind: result.kind,
        ...(result.text === undefined ? {} : {text: result.text}),
      })
    );
    return {commandId, result};
  }

  register(definition: DshCommandDefinition) {
    this.definitions.set(definition.name, definition);
    return () => this.definitions.delete(definition.name);
  }
}

export function makeEvent(seq: number, type: string, data: unknown): DshAnyEvent {
  return {seq, ts: seq, type, data} as DshAnyEvent;
}

export function textStream(text: string) {
  return [{type: 'text-chunks' as const, texts: [text]}];
}
