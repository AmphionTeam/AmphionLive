/**
 * livecodeVoice wire facts: the strict Zod codecs, invocation descriptors, and
 * Host/Client contribution envelopes for the voice Remote namespace.
 * Host and Client halves share this single descriptor set so the Gateway and
 * the Client Remote mount cannot drift.
 */
import {z} from 'zod';
import type {ApprovalView, LiveStatus} from '@amphionlive/core';
import type {AmphionLiveNote} from './notes.js';
import type {DshTypertContribution, DshTypertRemoteContribution} from './dsh-types.js';

export const AMPHIONLIVE_VOICE_PACKAGE = 'amphionlive-dsh';
export const AMPHIONLIVE_VOICE_SERVICE = 'livecodeVoice';
export const AMPHIONLIVE_VOICE_SCHEMA_VERSION = 1;
export const AMPHIONLIVE_HISTORY_DEFAULT_LIMIT = 50;
export const AMPHIONLIVE_HISTORY_MAX_LIMIT = 100;
export const AMPHIONLIVE_PAGE_MAX_BYTES = 256 * 1024;
export const AMPHIONLIVE_RECORD_MAX_BYTES = 64 * 1024;

export type AmphionLiveVoiceLifecycle = 'off' | 'connecting' | 'on' | 'stopping';
export type AmphionLiveUiMode = 'pet' | 'plain';

export interface AmphionLiveVoiceView {
  readonly selectedSessionId: string;
  readonly activeSessionId: string | null;
  readonly voiceSessionId: string | null;
  readonly lifecycle: AmphionLiveVoiceLifecycle;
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
  readonly uiMode?: AmphionLiveUiMode;
  readonly desktopConnected?: boolean;
  /** Explicit user choice to delegate presentation to an external pet. */
  readonly externalSurface?: boolean;
  /** The pet is hidden from its menu or the tray; it shows again when voice starts. */
  readonly petHidden?: boolean;
}

export type AmphionLiveNoteWarning = 'unreadable' | 'oversize' | 'failed';

export interface AmphionLiveNoteRecord {
  readonly commandId: string;
  readonly seq: number;
  readonly time: number;
  readonly note?: AmphionLiveNote;
  readonly warning?: AmphionLiveNoteWarning;
  readonly bytes?: number;
}

export interface AmphionLiveHistoryPage {
  readonly records: readonly AmphionLiveNoteRecord[];
  readonly throughSeq: number;
  readonly beforeSeq?: number;
  readonly complete: boolean;
}

export interface AmphionLiveVoiceFrameBase {
  readonly schemaVersion: typeof AMPHIONLIVE_VOICE_SCHEMA_VERSION;
  readonly hostEpoch: string;
}

export interface AmphionLiveSnapshotFrame extends AmphionLiveVoiceFrameBase {
  readonly type: 'snapshot';
  readonly revision: number;
  readonly view: AmphionLiveVoiceView;
  readonly throughSeq: number;
  readonly history: AmphionLiveHistoryPage;
}

export interface AmphionLiveLiveFrame extends AmphionLiveVoiceFrameBase {
  readonly type: 'live';
  readonly revision: number;
  readonly view: AmphionLiveVoiceView;
}

export interface AmphionLiveNoteFrame extends AmphionLiveVoiceFrameBase {
  readonly type: 'note';
  readonly record: AmphionLiveNoteRecord;
}

export interface AmphionLiveResyncFrame extends AmphionLiveVoiceFrameBase {
  readonly type: 'resync';
}

export type AmphionLiveVoiceFrame =
  | AmphionLiveSnapshotFrame
  | AmphionLiveLiveFrame
  | AmphionLiveNoteFrame
  | AmphionLiveResyncFrame;

export interface AmphionLiveTextInput {
  readonly voiceSessionId: string;
  readonly text: string;
}

export interface AmphionLiveHistoryRequest {
  readonly beforeSeq?: number;
  readonly throughSeq?: number;
  readonly limit: number;
}

export type AmphionLiveVoicePresetId =
  | 'amphionlive'
  | 'codex'
  | 'amphionlive-local'
  | 'openai'
  | 'qwen'
  | 'azure'
  | 'custom';

export interface AmphionLiveConfigSnapshot {
  readonly preset: AmphionLiveVoicePresetId;
  readonly configPath: string;
  readonly voiceActive: boolean;
  readonly provider: string;
  readonly model?: string;
  readonly voice?: string;
  readonly protocol?: string;
  readonly transport?: string;
  readonly websocketUrl?: string;
  readonly baseUrl?: string;
  readonly promptLanguage?: string;
  readonly apiKeyEnv: string;
  readonly authHeader?: string;
  readonly hasApiKey: boolean;
  readonly account: {readonly server: string; readonly displayName: string | null} | null;
  readonly loginPending: {readonly code: string; readonly url: string} | null;
  readonly voices: readonly string[];
  readonly hostedAppUrl: string;
  readonly hostedWebsocketUrl: string;
  /** Why the saved voice model can no longer be used; choosing and saving a model replaces it. */
  readonly configError?: string;
}

export interface AmphionLiveConfigPatch {
  readonly preset?: AmphionLiveVoicePresetId;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly voice?: string | null;
  readonly protocol?: string | null;
  readonly transport?: string | null;
  readonly websocketUrl?: string | null;
  readonly baseUrl?: string | null;
  readonly promptLanguage?: string | null;
  readonly apiKeyEnv?: string | null;
  readonly authHeader?: string | null;
  readonly apiKey?: string | null;
}

export interface AmphionLiveInviteRequest {
  readonly code: string;
  readonly displayName?: string;
  readonly websocketUrl?: string;
}

export interface AmphionLiveInviteResult {
  readonly server: string;
  readonly displayName: string;
  readonly credentialKind: 'account' | 'key';
  readonly config: AmphionLiveConfigSnapshot;
}

export interface AmphionLiveLoginStartResult {
  readonly server: string;
  readonly code: string;
  readonly url: string;
}

export interface AmphionLiveProbeResult {
  readonly status: 'ready' | 'unauthorized' | 'unavailable' | 'unconfigured';
  readonly latencyMs: number;
  readonly detail: string;
  readonly models?: readonly string[];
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
export function parseAmphionLiveNote(value: unknown): AmphionLiveNote | undefined {
  const parsed = noteSchema.safeParse(value);
  return parsed.success ? (parsed.data as AmphionLiveNote) : undefined;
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
    limit: z.number().int().min(1).max(AMPHIONLIVE_HISTORY_MAX_LIMIT),
  })
  .readonly();

const frameBase = {
  schemaVersion: z.literal(AMPHIONLIVE_VOICE_SCHEMA_VERSION),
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
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'watch',
  mode: 'stream' as const,
  invocation: {kind: 'direct' as const},
  scope: {context: 'agent', wire: 'agentId'},
  parameters: [agentParameter],
  cancellation: {parameter: 'signal' as const},
  result: strictCodec('amphionlive-dsh#AmphionLiveVoiceFrame', () => voiceFrameSchema),
};

const historyDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/history',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'history',
  invocation: {kind: 'direct' as const},
  scope: {context: 'agent', wire: 'agentId'},
  parameters: [
    agentParameter,
    {
      name: 'request',
      wire: 'request',
      source: 'json' as const,
      codec: strictCodec('amphionlive-dsh#AmphionLiveHistoryRequest', () => historyRequestSchema),
    },
  ],
  result: strictCodec('amphionlive-dsh#AmphionLiveHistoryPage', () => historyPageSchema),
};

const inputDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/input',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'input',
  invocation: {kind: 'direct' as const},
  scope: {context: 'agent', wire: 'agentId'},
  parameters: [
    agentParameter,
    {
      name: 'input',
      wire: 'input',
      source: 'json' as const,
      codec: strictCodec('amphionlive-dsh#AmphionLiveTextInput', () =>
        z.strictObject({voiceSessionId: z.string(), text: z.string()})
      ),
    },
  ],
  result: strictCodec('boolean', () => z.boolean()),
};

const voicePresetSchema = z.enum([
  'amphionlive',
  'codex',
  'amphionlive-local',
  'openai',
  'qwen',
  'azure',
  'custom',
]);

const configSnapshotSchema = z
  .strictObject({
    preset: voicePresetSchema,
    configPath: z.string(),
    voiceActive: z.boolean(),
    provider: z.string(),
    model: z.string().optional(),
    voice: z.string().optional(),
    protocol: z.string().optional(),
    transport: z.string().optional(),
    websocketUrl: z.string().optional(),
    baseUrl: z.string().optional(),
    promptLanguage: z.string().optional(),
    apiKeyEnv: z.string(),
    authHeader: z.string().optional(),
    hasApiKey: z.boolean(),
    account: z
      .strictObject({
        server: z.string(),
        displayName: z.string().nullable(),
      })
      .nullable(),
    loginPending: z
      .strictObject({
        code: z.string(),
        url: z.string(),
      })
      .nullable(),
    voices: z.array(z.string()).readonly(),
    hostedAppUrl: z.string(),
    hostedWebsocketUrl: z.string(),
    configError: z.string().optional(),
  })
  .readonly();

const optionalNullableString = z.string().nullable().optional();

const configPatchSchema = z
  .strictObject({
    preset: voicePresetSchema.optional(),
    provider: optionalNullableString,
    model: optionalNullableString,
    voice: optionalNullableString,
    protocol: optionalNullableString,
    transport: optionalNullableString,
    websocketUrl: optionalNullableString,
    baseUrl: optionalNullableString,
    promptLanguage: optionalNullableString,
    apiKeyEnv: optionalNullableString,
    authHeader: optionalNullableString,
    apiKey: optionalNullableString,
  })
  .readonly();

const inviteRequestSchema = z
  .strictObject({
    code: z.string(),
    displayName: z.string().optional(),
    websocketUrl: z.string().optional(),
  })
  .readonly();

const inviteResultSchema = z
  .strictObject({
    server: z.string(),
    displayName: z.string(),
    credentialKind: z.enum(['account', 'key']),
    config: configSnapshotSchema,
  })
  .readonly();

const loginStartResultSchema = z
  .strictObject({
    server: z.string(),
    code: z.string(),
    url: z.string(),
  })
  .readonly();

const probeResultSchema = z
  .strictObject({
    status: z.enum(['ready', 'unauthorized', 'unavailable', 'unconfigured']),
    latencyMs: z.number(),
    detail: z.string(),
    models: z.array(z.string()).readonly().optional(),
  })
  .readonly();

const getConfigDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/getConfig',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'getConfig',
  invocation: {kind: 'direct' as const},
  parameters: [],
  result: strictCodec('amphionlive-dsh#AmphionLiveConfigSnapshot', () => configSnapshotSchema),
};

const saveConfigDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/saveConfig',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'saveConfig',
  invocation: {kind: 'direct' as const},
  parameters: [
    {
      name: 'patch',
      wire: 'patch',
      source: 'json' as const,
      codec: strictCodec('amphionlive-dsh#AmphionLiveConfigPatch', () => configPatchSchema),
    },
  ],
  result: strictCodec('amphionlive-dsh#AmphionLiveConfigSnapshot', () => configSnapshotSchema),
};

const redeemInviteDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/redeemInvite',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'redeemInvite',
  invocation: {kind: 'direct' as const},
  parameters: [
    {
      name: 'request',
      wire: 'request',
      source: 'json' as const,
      codec: strictCodec('amphionlive-dsh#AmphionLiveInviteRequest', () => inviteRequestSchema),
    },
  ],
  result: strictCodec('amphionlive-dsh#AmphionLiveInviteResult', () => inviteResultSchema),
};

const startLoginDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/startLogin',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'startLogin',
  invocation: {kind: 'direct' as const},
  parameters: [],
  result: strictCodec('amphionlive-dsh#AmphionLiveLoginStartResult', () => loginStartResultSchema),
};

const logoutDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/logout',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'logout',
  invocation: {kind: 'direct' as const},
  parameters: [],
  result: strictCodec('amphionlive-dsh#AmphionLiveConfigSnapshot', () => configSnapshotSchema),
};

const probeServerDescriptor = {
  id: 'amphionlive-dsh#livecodeVoice/probeServer',
  service: AMPHIONLIVE_VOICE_SERVICE,
  namespace: AMPHIONLIVE_VOICE_SERVICE,
  method: 'probeServer',
  invocation: {kind: 'direct' as const},
  parameters: [],
  result: strictCodec('amphionlive-dsh#AmphionLiveProbeResult', () => probeResultSchema),
};

const allDescriptors = [
  watchDescriptor,
  historyDescriptor,
  inputDescriptor,
  getConfigDescriptor,
  saveConfigDescriptor,
  redeemInviteDescriptor,
  startLoginDescriptor,
  logoutDescriptor,
  probeServerDescriptor,
];

export const amphionLiveVoiceHostContribution: DshTypertContribution = {
  package: AMPHIONLIVE_VOICE_PACKAGE,
  face: 'host',
  schemas: [],
  invocations: allDescriptors,
  model: {
    services: [
      {
        description: 'AmphionLive voice input, state, history and frontend configuration.',
        summary: 'AmphionLive voice input, state, history and frontend configuration.',
        tags: [],
        key: AMPHIONLIVE_VOICE_SERVICE,
        exportName: 'AmphionLiveVoiceService',
        members: [
          {
            kind: 'method',
            name: 'watch',
            signature: '(agent, signal) => AsyncIterable<AmphionLiveVoiceFrame>',
          },
          {kind: 'method', name: 'input', signature: '(agent, input) => boolean'},
          {
            kind: 'method',
            name: 'history',
            signature: '(agent, request) => Promise<AmphionLiveHistoryPage>',
          },
          {
            kind: 'method',
            name: 'getConfig',
            signature: '() => Promise<AmphionLiveConfigSnapshot>',
          },
          {
            kind: 'method',
            name: 'saveConfig',
            signature: '(patch) => Promise<AmphionLiveConfigSnapshot>',
          },
          {
            kind: 'method',
            name: 'redeemInvite',
            signature: '(request) => Promise<AmphionLiveInviteResult>',
          },
          {
            kind: 'method',
            name: 'startLogin',
            signature: '() => Promise<AmphionLiveLoginStartResult>',
          },
          {kind: 'method', name: 'logout', signature: '() => Promise<AmphionLiveConfigSnapshot>'},
          {kind: 'method', name: 'probeServer', signature: '() => Promise<AmphionLiveProbeResult>'},
        ],
        types: [],
      },
    ],
    events: [],
    objects: [],
  },
};

export const amphionLiveVoiceClientContribution: DshTypertRemoteContribution = {
  package: AMPHIONLIVE_VOICE_PACKAGE,
  descriptors: allDescriptors,
};
