/**
 * livecodeVoice wire facts: the strict Zod codecs, invocation descriptors, and
 * Host/Client contribution envelopes for the voice Remote namespace.
 * Host and Client halves share this single descriptor set so the Gateway and
 * the Client Remote mount cannot drift.
 */
import {z} from 'zod';
import type {ApprovalView, LiveStatus} from '@amphionlive/core';
import type {LivecodeNote} from './notes.js';
import type {DshTypertContribution, DshTypertRemoteContribution} from './dsh-types.js';

export const LIVECODE_VOICE_PACKAGE = 'amphionlive-dsh';
export const LIVECODE_VOICE_SERVICE = 'livecodeVoice';
export const LIVECODE_VOICE_SCHEMA_VERSION = 1;
export const LIVECODE_HISTORY_DEFAULT_LIMIT = 50;
export const LIVECODE_HISTORY_MAX_LIMIT = 100;
export const LIVECODE_PAGE_MAX_BYTES = 256 * 1024;
export const LIVECODE_RECORD_MAX_BYTES = 64 * 1024;

export type LivecodeVoiceLifecycle = 'off' | 'connecting' | 'on' | 'stopping';
export type LivecodeUiMode = 'pet' | 'plain';

export interface LivecodeVoiceView {
  readonly selectedSessionId: string;
  readonly activeSessionId: string | null;
  readonly voiceSessionId: string | null;
  readonly lifecycle: LivecodeVoiceLifecycle;
  readonly status: LiveStatus | null;
  /** True while this conversation routes plain composer text to voice. */
  readonly acceptsText?: boolean;
  readonly talkMode: 'open' | 'push';
  readonly pttKey: string;
  readonly controlGeneration: number;
  readonly working: boolean;
  readonly caption: {
    readonly role: 'user' | 'assistant';
    readonly text: string;
    readonly truncated?: boolean;
  } | null;
  readonly approval: ApprovalView | null;
  /** A durable /live-note publish failed since the current voice session started. */
  readonly historyFailed: boolean;
  /** Presentation mode: direct pet conversation ('pet') or character-free window ('plain'). */
  readonly uiMode?: LivecodeUiMode;
  readonly desktopConnected?: boolean;
  /** Explicit user choice to delegate presentation to an external pet. */
  readonly externalSurface?: boolean;
  /** The pet is hidden from its menu or the tray; it shows again when voice starts. */
  readonly petHidden?: boolean;
}

export type LivecodeNoteWarning = 'unreadable' | 'oversize' | 'failed';

export interface LivecodeNoteRecord {
  readonly commandId: string;
  readonly seq: number;
  readonly time: number;
  readonly note?: LivecodeNote;
  readonly warning?: LivecodeNoteWarning;
  readonly bytes?: number;
}

export interface LivecodeHistoryPage {
  readonly records: readonly LivecodeNoteRecord[];
  readonly throughSeq: number;
  readonly beforeSeq?: number;
  readonly complete: boolean;
}

export interface LivecodeVoiceFrameBase {
  readonly schemaVersion: typeof LIVECODE_VOICE_SCHEMA_VERSION;
  readonly hostEpoch: string;
}

export interface LivecodeSnapshotFrame extends LivecodeVoiceFrameBase {
  readonly type: 'snapshot';
  readonly revision: number;
  readonly view: LivecodeVoiceView;
  readonly throughSeq: number;
  readonly history: LivecodeHistoryPage;
}

export interface LivecodeLiveFrame extends LivecodeVoiceFrameBase {
  readonly type: 'live';
  readonly revision: number;
  readonly view: LivecodeVoiceView;
}

export interface LivecodeNoteFrame extends LivecodeVoiceFrameBase {
  readonly type: 'note';
  readonly record: LivecodeNoteRecord;
}

export interface LivecodeResyncFrame extends LivecodeVoiceFrameBase {
  readonly type: 'resync';
}

export type LivecodeVoiceFrame =
  | LivecodeSnapshotFrame
  | LivecodeLiveFrame
  | LivecodeNoteFrame
  | LivecodeResyncFrame;

export interface LivecodeTextInput {
  readonly voiceSessionId: string;
  readonly text: string;
}

export interface LivecodeHistoryRequest {
  readonly beforeSeq?: number;
  readonly throughSeq?: number;
  readonly limit: number;
}

const safeSeq = z
  .number()
  .int()
  .refine(value => Number.isSafeInteger(value));
const liveStateSchema = z.enum([
  'connecting',
  'listening',
  'hearing',
  'speaking',
  'approval',
  'stopping',
  'devices',
  'ended',
  'unavailable',
]);
const roleSchema = z.enum(['user', 'assistant']);

const liveStatusSchema = z
  .strictObject({
    state: liveStateSchema,
    working: z.boolean().optional(),
    reason: z.string().max(1024).optional(),
    muted: z.boolean().optional(),
    talk: z.enum(['idle', 'held', 'turn']).optional(),
  })
  .readonly();

const captionSchema = z
  .strictObject({
    role: roleSchema,
    text: z.string().max(16 * 1024),
    truncated: z.boolean().optional(),
  })
  .readonly();

const approvalViewSchema = z
  .strictObject({
    title: z.string(),
    summary: z.string(),
    riskCategory: z.string(),
    expiresAt: z.number().optional(),
    approveWord: z.string(),
    denyWord: z.string(),
  })
  .readonly();

const exchangeLineSchema = z
  .strictObject({
    role: roleSchema,
    text: z.string(),
    echo: z.enum(['request', 'result', 'filler']).optional(),
  })
  .readonly();

const exchangeTimingSchema = z
  .strictObject({startedAt: z.number(), endedAt: z.number()})
  .readonly();

const transcriptEntrySchema = z
  .strictObject({role: roleSchema, text: z.string(), timestamp: z.number()})
  .readonly();

const markDataSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('started'), at: z.number(), model: z.string().optional()}),
  z.strictObject({
    kind: z.literal('ended'),
    at: z.number(),
    exchanges: z.number(),
    durationMs: z.number(),
    reason: z.string().optional(),
  }),
]);

const approvalDataSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pending'),
    title: z.string().optional(),
    summary: z.string().optional(),
    riskCategory: z.string().optional(),
  }),
  z.strictObject({kind: z.enum(['cancelled', 'allowed-once', 'rejected', 'handed-off'])}),
]);

const noteSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('status'), data: liveStatusSchema}),
  z.strictObject({
    kind: z.literal('exchange'),
    data: z.strictObject({
      lines: z.array(exchangeLineSchema),
      timing: exchangeTimingSchema.optional(),
    }),
  }),
  z.strictObject({
    kind: z.literal('transcript'),
    data: z.strictObject({entries: z.array(transcriptEntrySchema)}),
  }),
  z.strictObject({kind: z.literal('mark'), data: markDataSchema}),
  z.strictObject({
    kind: z.literal('notice'),
    data: z.strictObject({
      message: z.string().max(16 * 1024),
      level: z.enum(['info', 'warning', 'error']),
    }),
  }),
  z.strictObject({kind: z.literal('approval'), data: approvalDataSchema}),
]);

/** Boundary validation for one note payload, from either the wire or the log. */
export function parseLivecodeNote(value: unknown): LivecodeNote | undefined {
  const parsed = noteSchema.safeParse(value);
  return parsed.success ? (parsed.data as LivecodeNote) : undefined;
}

const uiModeSchema = z.enum(['pet', 'plain']);

const voiceViewSchema = z
  .strictObject({
    selectedSessionId: z.string().min(1),
    activeSessionId: z.string().min(1).nullable(),
    voiceSessionId: z.string().min(1).nullable(),
    lifecycle: z.enum(['off', 'connecting', 'on', 'stopping']),
    status: liveStatusSchema.nullable(),
    acceptsText: z.boolean().optional(),
    talkMode: z.enum(['open', 'push']),
    pttKey: z.string().regex(/^F(?:[1-9]|1[0-2])$/),
    controlGeneration: safeSeq.min(0),
    working: z.boolean(),
    caption: captionSchema.nullable(),
    approval: approvalViewSchema.nullable(),
    historyFailed: z.boolean(),
    uiMode: uiModeSchema.optional(),
    desktopConnected: z.boolean().optional(),
    externalSurface: z.boolean().optional(),
    petHidden: z.boolean().optional(),
  })
  .readonly();

const noteRecordSchema = z
  .strictObject({
    commandId: z.string().min(1),
    seq: safeSeq.min(0),
    time: z.number(),
    note: noteSchema.optional(),
    warning: z.enum(['unreadable', 'oversize', 'failed']).optional(),
    bytes: safeSeq.min(0).optional(),
  })
  .readonly();

const historyPageSchema = z
  .strictObject({
    records: z.array(noteRecordSchema),
    throughSeq: safeSeq.min(-1),
    beforeSeq: safeSeq.min(0).optional(),
    complete: z.boolean(),
  })
  .readonly();

const historyRequestSchema = z
  .strictObject({
    beforeSeq: safeSeq.min(0).optional(),
    throughSeq: safeSeq.min(-1).optional(),
    limit: z.number().int().min(1).max(LIVECODE_HISTORY_MAX_LIMIT),
  })
  .readonly();

const frameBase = {
  schemaVersion: z.literal(LIVECODE_VOICE_SCHEMA_VERSION),
  hostEpoch: z.string().min(1),
};

const voiceFrameSchema = z.discriminatedUnion('type', [
  z
    .strictObject({
      type: z.literal('snapshot'),
      ...frameBase,
      revision: safeSeq.min(0),
      view: voiceViewSchema,
      throughSeq: safeSeq.min(-1),
      history: historyPageSchema,
    })
    .readonly(),
  z
    .strictObject({
      type: z.literal('live'),
      ...frameBase,
      revision: safeSeq.min(0),
      view: voiceViewSchema,
    })
    .readonly(),
  z
    .strictObject({
      type: z.literal('note'),
      ...frameBase,
      record: noteRecordSchema,
    })
    .readonly(),
  z.strictObject({type: z.literal('resync'), ...frameBase}).readonly(),
]);

const sessionIdSchema = () => z.intersection(z.string(), z.unknown());

function strictCodec(typeSymbol: string, create: () => z.ZodType) {
  return {
    mode: 'strict' as const,
    typeSymbol,
    create,
  };
}

const agentParameter = {
  name: 'agent',
  wire: 'agentId',
  source: 'lookup' as const,
  lookup: 'agent',
  codec: strictCodec('@deepseek-ai/dsh-session/types#SessionId', sessionIdSchema),
};

const watchDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/watch',
  service: LIVECODE_VOICE_SERVICE,
  namespace: LIVECODE_VOICE_SERVICE,
  method: 'watch',
  mode: 'stream' as const,
  invocation: {kind: 'direct' as const},
  scope: {context: 'agent', wire: 'agentId'},
  parameters: [agentParameter],
  cancellation: {parameter: 'signal' as const},
  result: strictCodec('amphionlive-dsh#LivecodeVoiceFrame', () => voiceFrameSchema),
};

const historyDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/history',
  service: LIVECODE_VOICE_SERVICE,
  namespace: LIVECODE_VOICE_SERVICE,
  method: 'history',
  invocation: {kind: 'direct' as const},
  scope: {context: 'agent', wire: 'agentId'},
  parameters: [
    agentParameter,
    {
      name: 'request',
      wire: 'request',
      source: 'json' as const,
      codec: strictCodec('amphionlive-dsh#LivecodeHistoryRequest', () => historyRequestSchema),
    },
  ],
  result: strictCodec('amphionlive-dsh#LivecodeHistoryPage', () => historyPageSchema),
};

const inputDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/input',
  service: LIVECODE_VOICE_SERVICE,
  namespace: LIVECODE_VOICE_SERVICE,
  method: 'input',
  invocation: {kind: 'direct' as const},
  scope: {context: 'agent', wire: 'agentId'},
  parameters: [
    agentParameter,
    {
      name: 'input',
      wire: 'input',
      source: 'json' as const,
      codec: strictCodec('amphionlive-dsh#LivecodeTextInput', () =>
        z.strictObject({voiceSessionId: z.string(), text: z.string()})
      ),
    },
  ],
  result: strictCodec('boolean', () => z.boolean()),
};

export const livecodeVoiceHostContribution: DshTypertContribution = {
  package: LIVECODE_VOICE_PACKAGE,
  face: 'host',
  schemas: [],
  invocations: [watchDescriptor, historyDescriptor, inputDescriptor],
  model: {
    services: [
      {
        description: 'AmphionLive voice input, state and history.',
        summary: 'AmphionLive voice input, state and history.',
        tags: [],
        key: LIVECODE_VOICE_SERVICE,
        exportName: 'LivecodeVoiceService',
        members: [
          {
            kind: 'method',
            name: 'watch',
            signature: '(agent, signal) => AsyncIterable<LivecodeVoiceFrame>',
          },
          {kind: 'method', name: 'input', signature: '(agent, input) => boolean'},
          {kind: 'method', name: 'history', signature: '(agent, request) => LivecodeHistoryPage'},
        ],
        types: [],
      },
    ],
    events: [],
    objects: [],
  },
};

export const livecodeVoiceClientContribution: DshTypertRemoteContribution = {
  package: LIVECODE_VOICE_PACKAGE,
  descriptors: [watchDescriptor, historyDescriptor, inputDescriptor],
};
