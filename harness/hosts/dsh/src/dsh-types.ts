/**
 * Structural types for the DeepSeek Harness (dsh) plugin surface.
 *
 * The published @deepseek-ai/dsh-* packages have an uninstallable peer graph
 * (dsh-type-meta is not on npm), so this adapter compiles against a local
 * structural declaration of exactly the API it uses. At runtime everything is
 * supplied by the dsh host. Keep members minimal and additive.
 */
import type {Context} from '@deepseek-ai/cordis';
import type {Disposable} from '@amphionlive/core';

export type DshSessionId = string;
export type DshAgentStatus = 'idle' | 'running';

export interface DshTextBlock {
  type: 'text';
  text: string;
}

export interface DshContentBlock {
  type: string;
  text?: string;
}

export interface DshUserMessage {
  readonly id: string;
  readonly role: 'user';
  readonly content: readonly DshContentBlock[];
  readonly source: {readonly kind: string; readonly form?: string};
}

export interface DshInbox {
  readonly nextTurn: readonly DshUserMessage[];
  readonly nextStep: readonly DshUserMessage[];
  clear(): void;
}

/** Compact timed assistant stream record (dsh-llm AssistantStreamRecord). */
export type DshAssistantStreamRecord =
  | {
      readonly type: 'text-chunks' | 'reasoning-chunks';
      readonly index: number;
      readonly texts: readonly string[];
    }
  | {readonly type: 'tool-call-chunks'; readonly id: string}
  | {
      readonly type: 'chunk';
      readonly chunk: {readonly type: string; readonly text?: string};
    };

/** Payload map for the durable session events this adapter consumes. */
export interface DshEventDataMap {
  'turn/start': {readonly turn: number};
  'turn/end': {
    readonly turn: number;
    readonly reason?:
      | {readonly kind: 'completed' | 'blocked' | 'max-tokens' | 'interrupted' | 'forked'}
      | {readonly kind: 'aborted'; readonly reason: {readonly kind: string}}
      | {
          readonly kind: 'error';
          readonly error: {readonly message: string; readonly code: string};
        };
  };
  'step/start': {readonly turn: number; readonly step: number};
  'step/end': {readonly turn: number; readonly step: number};
  'user/message': DshUserMessage;
  'assistant/message': {
    readonly turn: number;
    readonly step: number;
    readonly stream: readonly DshAssistantStreamRecord[];
  };
  'assistant/attempt': {
    readonly turn: number;
    readonly step: number;
    readonly stream: readonly DshAssistantStreamRecord[];
  };
  'tool/call': {
    readonly turn: number;
    readonly step: number;
    readonly callId: string;
    readonly name: string;
    readonly arguments: string;
  };
  'tool/result': {
    readonly turn: number;
    readonly step: number;
    readonly message: {
      readonly role: 'tool';
      readonly toolCallId: string;
      readonly isError?: boolean;
    };
    readonly error?: {readonly name: string; readonly code: string; readonly reason?: string};
  };
  'approval/asked': {
    readonly id: string;
    readonly toolName?: string;
    readonly callId?: string;
    readonly reason?: string;
  };
  'approval/decided': {readonly id: string; readonly outcome: string};
  'command/run': {
    readonly commandId: string;
    readonly name?: string;
    readonly args?: string;
    readonly source?: {readonly kind: string};
  };
  'command/done': {
    readonly commandId: string;
    readonly kind: string;
    readonly text?: string;
    readonly sourceEventSeq?: number;
  };
}

export interface DshSessionEvent<K extends keyof DshEventDataMap = keyof DshEventDataMap> {
  readonly type: K;
  readonly seq: number;
  readonly data: DshEventDataMap[K];
}

/** Any session event, including types this adapter does not declare. */
export interface DshAnyEvent {
  readonly type: string;
  readonly seq: number;
  /** Epoch milliseconds the event was appended. */
  readonly time?: number;
  readonly data: unknown;
}

/** Narrows an untyped session event to a declared payload type. */
export function eventData<K extends keyof DshEventDataMap>(
  event: DshAnyEvent,
  type: K
): DshEventDataMap[K] | undefined {
  return event.type === type ? (event.data as DshEventDataMap[K]) : undefined;
}

/** Provider-neutral model inputs exposed by dsh-llm's public stream hook. */
export interface DshModelMessage {
  readonly id?: string;
  readonly role: 'system' | 'developer' | 'user' | 'assistant' | 'tool';
  readonly content: readonly (DshContentBlock & {
    readonly id?: string;
    readonly name?: string;
    readonly arguments?: string;
    readonly attachment?: Readonly<Record<string, unknown>>;
    readonly toolName?: string;
  })[];
  readonly source?: Readonly<Record<string, unknown>>;
  readonly toolCallId?: string;
  readonly isError?: boolean;
}

export interface DshModelTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly deferLoading?: true;
}

export interface DshGenerateOptions {
  readonly provider: string;
  readonly model: string;
  readonly sessionId?: string;
  readonly purpose?: 'compaction' | 'session-title';
  readonly messages: readonly DshModelMessage[];
  readonly system?: string;
  readonly tools?: readonly DshModelTool[];
  readonly toolHistory?: {
    readonly tools: readonly DshModelTool[];
    readonly updates: readonly {
      readonly messageId: string;
      readonly additions: readonly DshModelTool[];
    }[];
  };
  readonly reasoningEffort?: string;
}

export interface DshSession {
  readonly id: DshSessionId;
  /** The durable header (version, createdAt, cwd, ...) dsh's export writes first. */
  readonly header?: Readonly<Record<string, unknown>>;
  /** Synchronous append; throws when data is not losslessly JSON-serializable. */
  append(type: string, data: unknown): DshAnyEvent;
  snapshotEvents(): readonly DshAnyEvent[];
  /** Async event log read introduced in DSH 0.3 (replaces deprecated snapshotEvents). */
  readEvents?(): Promise<readonly DshAnyEvent[]>;
  /** Current model-visible conversation, with native replacements/projections applied. */
  deriveMessages?(): readonly DshModelMessage[];
  deriveEventMessage?(event: DshAnyEvent): DshModelMessage | null;
  readonly surface?: {readonly nodes: readonly number[]};
}

export interface DshSessionRegistry {
  get?(id: DshSessionId): DshSession | undefined;
  list?(): readonly DshSession[];
}

export interface DshSessionObservation extends Disposable {
  readonly header: Readonly<Record<string, unknown>> & {readonly id: string};
  readonly events: readonly DshAnyEvent[];
  /** DSH 0.3 read-only session data backing this observation (avoids deprecated `events`). */
  readonly data?: {
    readonly readEvents?: () => Promise<readonly DshAnyEvent[]>;
  };
}

export interface DshSessionQuery {
  listSessions(signal?: AbortSignal): Promise<
    readonly {
      readonly header: Readonly<Record<string, unknown>> & {readonly id: string};
      readonly live: boolean;
      readonly persisted: boolean;
    }[]
  >;
  observeSession(
    id: string,
    options?: {
      readonly signal?: AbortSignal;
      readonly projectionMode?: 'all' | 'none';
    }
  ): Promise<DshSessionObservation>;
}

export type DshCancelCause =
  | {readonly kind: 'user'}
  | {readonly kind: 'parent'}
  | {readonly kind: 'hook'; readonly reason: string}
  | {readonly kind: 'disposed'};

export interface DshAgent {
  readonly id: DshSessionId;
  readonly session: DshSession;
  readonly inbox: DshInbox;
  readonly status: DshAgentStatus;
  readonly ctx: Context;
  /** First-class model selection surface added in DSH 0.3. */
  readonly model?: {
    current(): DshModelRoute | undefined;
  };
  cancel(cause: DshCancelCause, options?: {keepInbox?: boolean}): void;
  whenIdle(): Promise<void>;
  followup(message: DshUserMessage): void;
  steer(message: DshUserMessage): void;
  inject(message: DshUserMessage): void;
}

export interface DshAgentRegistry {
  get(id: DshSessionId): DshAgent | undefined;
}

export interface DshCommandDescriptor {
  readonly name: string;
  readonly description?: string;
}

export interface DshCommandInvocation {
  readonly commandId: string;
  readonly agent: DshAgent;
  readonly rawInput: string;
  readonly signal: AbortSignal;
}

export type DshCommandResult =
  | {readonly kind: 'success'; readonly text?: string}
  | {readonly kind: 'error'; readonly text: string};

export interface DshCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly input?: {readonly hint: string};
  /** When false, `command/run` omits the invocation's rawInput. */
  readonly recordInput?: boolean;
  readonly handler: (
    invocation: DshCommandInvocation
  ) => DshCommandResult | Promise<DshCommandResult>;
}

export interface DshCommandExecution {
  readonly result: DshCommandResult;
}

export interface DshCommandRuntime {
  register(definition: DshCommandDefinition): () => void;
  list(agent: DshAgent): readonly DshCommandDescriptor[];
  find(agent: DshAgent, name: string): DshCommandDefinition | undefined;
  execute(
    agent: DshAgent,
    line: string,
    attachments: readonly unknown[],
    signal: AbortSignal
  ): Promise<DshCommandExecution | undefined>;
}

export type DshApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

export interface DshApprovalRequestEvent {
  readonly agent: DshAgent;
  readonly toolName: string;
  readonly callId?: string;
  readonly reason?: string;
  readonly displayReason?: {readonly en: string; readonly [locale: string]: string};
  readonly signal?: AbortSignal;
}

export interface DshAskOption {
  readonly label: string;
  readonly description?: string;
}

export interface DshAskQuestion {
  readonly id: string;
  readonly question: string;
  readonly options?: readonly DshAskOption[];
}

export interface DshAskRequest {
  readonly agent?: DshAgent;
  readonly signal?: AbortSignal;
  readonly questions: readonly DshAskQuestion[];
}

export interface DshAskAnswerItem {
  readonly id: string;
  readonly selected: readonly string[];
  readonly custom?: string;
}

export interface DshAskAnswer {
  readonly answers: readonly DshAskAnswerItem[];
}

export interface DshUserQuestions {
  ask(request: DshAskRequest): Promise<DshAskAnswer>;
}

export interface DshStrictCodec {
  readonly mode: 'strict';
  readonly typeSymbol: string;
  create(): {parse(value: unknown): unknown};
}

export interface DshSrcJsonCodec {
  readonly mode: 'src-json';
}

export type DshRemoteCodec = DshStrictCodec | DshSrcJsonCodec;

export interface DshRemoteParameter {
  readonly name: string;
  readonly wire: string;
  readonly source: 'json' | 'lookup';
  readonly lookup?: string;
  readonly acceptsUndefined?: boolean;
  readonly codec: DshRemoteCodec;
}

export interface DshRemoteDescriptor {
  readonly id: string;
  readonly service: string;
  readonly namespace: string;
  readonly method: string;
  readonly implementation?: string;
  readonly mode?: 'stream';
  readonly invocation:
    | {readonly kind: 'direct'}
    | {
        readonly kind: 'context';
        readonly context: string;
        readonly wire: string;
        readonly codec: DshRemoteCodec;
      };
  readonly scope?: {readonly context: string; readonly wire: string};
  readonly parameters: readonly DshRemoteParameter[];
  readonly cancellation?: {readonly parameter: 'signal'};
  readonly uplink?: {readonly codec: DshRemoteCodec};
  readonly result: DshRemoteCodec;
}

export interface DshTypertContribution {
  readonly package: string;
  readonly face: 'host' | 'client';
  readonly schemas: readonly {
    readonly name: string;
    create(): unknown;
  }[];
  readonly invocations: readonly DshRemoteDescriptor[];
  readonly model: unknown;
}

export interface DshTypertRemoteContribution {
  readonly package: string;
  readonly descriptors: readonly DshRemoteDescriptor[];
}

export interface DshTypertRegistry {
  register(contribution: DshTypertContribution): () => void;
}

export interface DshPromptSection {
  readonly name: string;
  readonly order: number;
  readonly text?: string;
}

export interface DshSystemPrompt {
  section(section: DshPromptSection): () => void;
}

export type DshStreamChunk = {
  readonly type: string;
  readonly text?: string;
  readonly index?: number;
  readonly block?: DshContentBlock;
  readonly reason?: {readonly kind: string};
};

interface DshModelRoute {
  readonly provider: string;
  readonly model: string;
}

export type DshAssistantStreamFrame =
  | {readonly type: 'start'; readonly turn: number; readonly step: number}
  | {readonly type: 'chunk'; readonly chunk: DshStreamChunk}
  | {
      readonly type: 'end';
      readonly outcome:
        | {readonly kind: 'committed'; readonly eventType: string}
        | {readonly kind: 'abandoned'};
    };

declare module '@deepseek-ai/cordis' {
  interface Context {
    llm: {
      stream(
        options: DshGenerateOptions & {maxTokens: number; signal: AbortSignal}
      ): AsyncIterable<DshStreamChunk>;
    };
    sessionProjections: {
      stateOf(
        session: DshSession,
        key: 'modelSelection'
      ):
        | {
            next?: DshModelRoute | null;
            pending?: DshModelRoute | null;
            lastUsed: DshModelRoute | null;
          }
        | undefined;
    };
    workingDirectory?: {get(session: DshSession): string};
    agentDefaultModel: {currentSelection(): DshModelRoute};
    agents: DshAgentRegistry;
    sessions: DshSessionRegistry;
    sessionQuery: DshSessionQuery;
    commands: DshCommandRuntime;
    typert: DshTypertRegistry;
  }

  interface Events {
    'llm/stream'(
      options: DshGenerateOptions,
      next: () => AsyncIterable<DshStreamChunk>
    ): AsyncIterable<DshStreamChunk>;
    'session/event'(session: DshSession, event: DshAnyEvent): void;
    'agent/status'(payload: {agent: DshAgent; status: DshAgentStatus}): void;
    'agent/assistant-stream'(payload: {agent: DshAgent; frame: DshAssistantStreamFrame}): void;
    'agent/disposed'(payload: {agent: DshAgent}): void;
    'agent/error'(payload: {agent: DshAgent; turn: number; step: number; error: unknown}): void;
    'approval/request'(
      req: DshApprovalRequestEvent,
      next: () => Promise<DshApprovalOutcome>
    ): Promise<DshApprovalOutcome>;
  }
}

export type {Context, Disposable};
