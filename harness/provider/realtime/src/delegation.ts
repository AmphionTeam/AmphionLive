import type {DelegationMode, DelegationRequest} from '@amphionlive/core';

const MODES: readonly DelegationMode[] = ['new', 'steer', 'interrupt', 'control'];

/** The delegate tool of the cloud realtime frontends. AmphionLive-1.0's server renders the one it trained on. */
export const DELEGATE_TOOL = {
  type: 'function',
  name: 'delegate',
  description:
    "Hand the user's request to the background coding agent. text is the AmphionLive " +
    "delegation body: the user's own words, an 'interrupt:' correction, or exactly " +
    'one control word (cancel, approve, deny). Typed or pasted text is written as ' +
    '[paste #n], never copied. mode is new when no task is running, ' +
    "steer for a follow-up to the running task, interrupt for an 'interrupt:' " +
    'correction, and control for a control word.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['text', 'mode'],
    properties: {
      text: {type: 'string', minLength: 1},
      mode: {type: 'string', enum: [...MODES]},
    },
  },
};

export function parseDelegation(value: unknown): Required<DelegationRequest> | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const args = asRecord(JSON.parse(value));
    if (!args || typeof args.text !== 'string' || !args.text.trim()) return undefined;
    if (!MODES.includes(args.mode as DelegationMode)) return undefined;
    return {text: args.text, mode: args.mode as DelegationMode};
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
