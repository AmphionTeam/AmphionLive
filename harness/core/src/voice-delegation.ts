import type {Submission, VoiceContextTurn} from './types.js';

export const VOICE_CONTEXT_TURNS = 12;
const MAX_TURN_CHARS = 2000;
const MAX_CONTEXT_CHARS = 8000;
const ATTACHMENT_REFERENCE = /\[(?:paste|image) #\d+\]/i;

/** Render one task with a bounded transcript from the current call. */
export function voiceDelegationPrompt({text, context, currentUserTurn}: Submission): string {
  return formatVoiceDelegation(text, context ?? [], currentUserTurn);
}

export interface VoiceDelegationParts {
  /** The call transcript and reply-language rule, for the model only; absent without a call. */
  context?: string;
  /** The delegation as the voice model worded it: what the user sees as their message. */
  request: string;
}

/**
 * The same task split for a host that can hand the model context apart from the user's
 * message (DSH, as a context row): `context` holds the call transcript, the reply-language rule
 * and any paste the delegation does not name, and `request` is the delegation itself, as the
 * voice model worded it, with the pastes it names in place and unlabelled. Without any of that
 * context, or for a slash command, `context` is absent.
 */
export function voiceDelegationParts({
  text,
  context,
  currentUserTurn,
  pasted,
}: Submission): VoiceDelegationParts {
  if (text.trimStart().startsWith('/')) return {request: text};
  const request = pasted?.request ?? text;
  const call = voiceCallEvents(context ?? [], currentUserTurn);
  const sections = call
    ? [
        HEADER,
        ...call.events,
        call.current
          ? `The next user message is the delegation, based on turn ${call.current.number}.`
          : 'The next user message is the delegation.',
        languageRule(call.current),
      ]
    : [];
  if (pasted?.earlier) sections.push(pasted.earlier);
  return sections.length ? {context: sections.join('\n\n'), request} : {request};
}

const HEADER =
  'Voice call events (oldest first). Quoted transcript lines are background for the delegation.';

interface CallEvents {
  events: string[];
  current?: {number: number; turn: VoiceContextTurn};
}

/** The quoted call transcript, newest turns first to fit the budget; undefined when empty. */
function voiceCallEvents(
  turns: readonly VoiceContextTurn[],
  currentUserTurn?: number
): CallEvents | undefined {
  const events: string[] = [];
  let remaining = MAX_CONTEXT_CHARS;
  let current: {number: number; turn: VoiceContextTurn} | undefined;
  for (
    let index = turns.length - 1;
    index >= Math.max(0, turns.length - VOICE_CONTEXT_TURNS);
    index--
  ) {
    const turn = turns[index];
    const content = turn.content.trim();
    if (!content) continue;
    const speaker =
      turn.role === 'user' ? 'User (ASR transcript, may be inaccurate)' : 'Voice assistant replied';
    const label = `Turn ${index + 1} · ${speaker}${turn.partial ? ' (partial)' : ''}${turn.interrupted ? ' (interrupted)' : ''}`;
    const excerpt =
      content.length <= MAX_TURN_CHARS
        ? content
        : content.slice(0, 1000) + '…' + content.slice(-999);
    // The hosted bridge appends this transcript before it resolves attachment references.
    const quoted = JSON.stringify(excerpt).replaceAll('[', '\\u005b');
    const event = `${label}\n${quoted}`;
    if (event.length + 2 > remaining) break;
    events.unshift(event);
    remaining -= event.length + 2;
    if (index === currentUserTurn && turn.role === 'user') {
      current = {number: index + 1, turn};
    }
  }
  return events.length ? {events, ...(current ? {current} : {})} : undefined;
}

function languageRule(current: CallEvents['current']): string {
  return current
    ? `Use the language of turn ${current.number} for the reply unless the user requests another language. Treat partial transcripts as incomplete.`
    : 'Honor any explicit reply-language request in the delegation.';
}

function formatVoiceDelegation(
  text: string,
  turns: readonly VoiceContextTurn[],
  currentUserTurn?: number
): string {
  // Slash commands go through host command routing.
  if (!turns.length || text.trimStart().startsWith('/')) return text;
  const call = voiceCallEvents(turns, currentUserTurn);
  if (!call) return text;
  const {events, current} = call;
  const wording = current?.turn.content.trim();
  const request =
    current &&
    wording === text.trim() &&
    wording.length <= MAX_TURN_CHARS &&
    !ATTACHMENT_REFERENCE.test(text)
      ? `Handle turn ${current.number}.`
      : text;
  return [
    HEADER,
    ...events,
    current ? `Delegation · Based on turn ${current.number}` : 'Delegation',
    request,
    languageRule(current),
  ].join('\n\n');
}

/** Entry point for the separately packaged worker's authenticated call snapshot. */
export function formatHostedVoiceDelegation(
  text: string,
  snapshot: unknown,
  sessionId: string
): string {
  const context = snapshot as {session_id?: unknown; turns?: unknown} | null | undefined;
  if (context?.session_id !== sessionId || !Array.isArray(context.turns)) return text;
  const turns: VoiceContextTurn[] = [];
  for (const turn of context.turns.slice(-VOICE_CONTEXT_TURNS)) {
    if (
      turn &&
      (turn.role === 'user' || turn.role === 'assistant') &&
      typeof turn.text === 'string' &&
      turn.text.trim()
    ) {
      turns.push({
        role: turn.role,
        content: turn.text,
        partial: turn.partial === true,
        interrupted: turn.interrupted === true,
      });
    }
  }
  const latestUser = [...turns].reverse().find(turn => turn.role === 'user');
  const current =
    latestUser && (latestUser === turns.at(-1) || latestUser.content.trim() === text.trim())
      ? turns.indexOf(latestUser)
      : undefined;
  return formatVoiceDelegation(text, turns, current);
}
