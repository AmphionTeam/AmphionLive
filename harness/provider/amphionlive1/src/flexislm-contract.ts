import {LONG_PASTE_CHARS} from '@amphionlive/core/user-input';

/**
 * The delegation contract the FlexiSLM model was trained on (Duplex's training protocol
 * `livecode_v1`): the two tools, the wording of every input event, and the pacing the training
 * data follows. The model learned behaviour from data, not from rules, so the runtime has to
 * send these byte for byte. The server builds the prompt and renders the tools itself.
 *
 * Copied from Duplex; `tests/fixtures/flexislm-contract.json` is generated from the Duplex
 * sources by `tools/flexislm/contract_fixture.py`, and `tests/flexislm-contract.test.ts`
 * fails when this file drifts from it. Change Duplex first, regenerate, then change this file.
 */

export const DELEGATE_KINDS = ['task', 'interrupt', 'cancel'] as const;
export type DelegateKind = (typeof DELEGATE_KINDS)[number];
export const MEMORY_OPS = ['add', 'remove'] as const;
export type MemoryOp = (typeof MEMORY_OPS)[number];

/** Duplex `AMPHIONLIVE_V1_MEMORY_SCHEMA`; the export describes memory calls with it. */
export const MEMORY_TOOL = {
  name: 'memory',
  description:
    "Add a note to the user's saved memories, or remove one, when the user asks. For remove, text " +
    'is the saved note exactly as listed.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['op', 'text'],
    properties: {
      op: {type: 'string', enum: [...MEMORY_OPS]},
      text: {type: 'string', minLength: 1},
    },
  },
} as const;

// ---- backend events: the first line is the type, the body follows (Duplex common.py) ----

export const EVENT_HEAD =
  /^(?:progress|result (?:done|failed|stopped)|\[USER TEXT #\d+ SUMMARY\])$/;
export const RESULT_LIMIT_CHARS = 4000;

export function progressEvent(text: string): string {
  return `progress\n${text}`;
}

/** Duplex s4 `clip_result`: the middle of a long result is cut, both ends kept. */
export function clipResult(text: string): string {
  if (text.length <= RESULT_LIMIT_CHARS) return text;
  const half = Math.floor(RESULT_LIMIT_CHARS / 2) - 20;
  return `${text.slice(0, half)}\n...[middle omitted]...\n${text.slice(-half)}`;
}

export function resultDoneEvent(text: string): string {
  return `result done\n${clipResult(text)}`;
}

/** `result failed` and `result stopped` are one line: the user hears that it failed or stopped. */
export const RESULT_FAILED_EVENT = 'result failed';
export const RESULT_STOPPED_EVENT = 'result stopped';

/** A step that went quiet: `Thinking` or `Running <tool>`, then how long it has run. */
export function activityText(tool: string | undefined, seconds: number): string {
  const label = tool ? `Running ${tool}` : 'Thinking';
  return `${label} (${Math.floor(seconds)}s on this step)`;
}

// ---- user-side inputs --------------------------------------------------------------------

export const USER_TYPING_MESSAGE = '[USER TYPING]';
// The paste rules themselves are the runtime's, in @amphionlive/core/user-input.
export {
  LONG_PASTE_CHARS,
  SUMMARY_MAX_CHARS,
  TYPING_NOTICE_MS,
  expandPastes,
  imageRefs,
  pasteRefs,
} from '@amphionlive/core/user-input';

export function userTextMessage(n: number, text: string): string {
  if (text.length <= LONG_PASTE_CHARS) return `[USER TEXT #${n}]\n${text}`;
  return `[USER TEXT #${n}] long paste: ${text.split('\n').length} lines, ${text.length} characters`;
}

export function userTextSummaryMessage(n: number, summary: string): string {
  return `[USER TEXT #${n} SUMMARY]\n${summary.trim()}`;
}

export function userImageMessage(n: number): string {
  return `[USER IMAGE #${n}]`;
}

/** The saved memories as the data renders them after the prompt; empty when there are none. */
export function savedMemoriesBlock(memories: readonly string[]): string {
  return memories.length
    ? `Saved memories:\n${memories.map(memory => `- ${memory}`).join('\n')}`
    : '';
}

// ---- pacing (Duplex s4 Timing) ----------------------------------------------------------

export const PROGRESS_GAP_MS = 8000;
export const ACTIVITY_AFTER_MS = 12_000;
/** Events go out with the second of audio they fall in, as the data places them. */
export const UNIT_MS = 1000;
