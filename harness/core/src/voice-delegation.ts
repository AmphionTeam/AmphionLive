import type {Submission, VoiceContextTurn} from './types.js';

export const VOICE_CONTEXT_TURNS = 12;
const MAX_TURN_CHARS = 2000;
const MAX_CONTEXT_CHARS = 8000;
const ATTACHMENT_REFERENCE = /\[(?:paste|image) #\d+\]/i;

/** Render one task with a bounded transcript from the current call. */
export function voiceDelegationPrompt({text, context, currentUserTurn}: Submission): string {
  return formatVoiceDelegation(text, context ?? [], currentUserTurn);
}

function formatVoiceDelegation(
  text: string,
  turns: readonly VoiceContextTurn[],
  currentUserTurn?: number
): string {
  // Slash commands go through host command routing.
  if (!turns.length || text.trimStart().startsWith('/')) return text;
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
  if (!events.length) return text;

  const wording = current?.turn.content.trim();
  const request =
    current &&
    wording === text.trim() &&
    wording.length <= MAX_TURN_CHARS &&
    !ATTACHMENT_REFERENCE.test(text)
      ? `Handle turn ${current.number}.`
      : text;
  return [
    'Voice call events (oldest first). Quoted transcript lines are background for the delegation.',
    ...events,
    current ? `Delegation · Based on turn ${current.number}` : 'Delegation',
    request,
    ...(current
      ? [
          `Use the language of turn ${current.number} for the reply unless the user requests another language. Treat partial transcripts as incomplete.`,
        ]
      : ['Honor any explicit reply-language request in the delegation.']),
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
