/**
 * Draft mode: a spoken request is shown in the host's composer for the user to
 * check and send, instead of going to the coding agent at once. A quick model
 * cleans the transcription up meanwhile, with the conversation for context, so
 * the names and terms speech recognition mangles come out right before the
 * agent spends a turn on them.
 */
import type {CompletionRequest, ContextItem} from './types.js';

/** The newest conversation with the coding agent the refiner sees, in characters. */
const SESSION_CONTEXT_CHARS = 6000;
/** How many of the latest voice turns the refiner sees. */
const VOICE_TAIL_TURNS = 8;
/** One voice turn is cut to this many characters in the refiner's context. */
const VOICE_TURN_CHARS = 400;
/** The refiner may use at least this many output tokens, however short the request. */
const MIN_REPLY_TOKENS = 200;
const MAX_REPLY_TOKENS = 1200;
/** A rewrite this many times longer than what was said is not a cleanup. */
const MAX_GROWTH = 3;

/** What the refiner is told; shared by every host so drafts come out alike. */
export const DRAFT_REFINE_PROMPT = `You clean up one voice transcription for a coding agent. The user said it to a voice assistant while working in a code repository. Speech recognition may have mangled identifiers, file names, commands, numbers and technical terms, split or merged words, or dropped punctuation.

Rewrite the transcription as the instruction the user meant:
- Fix recognition errors. Prefer names and terms that appear in the conversation.
- Remove filler words, false starts and repetitions.
- Keep the user's language, wording, intent and scope. Do not add steps, explanations, questions or formatting.
- Do not answer or carry out the instruction. Do not address the user.
- If the transcription is already clear, return it unchanged.

Reply with the instruction only.`;

/**
 * The completion that cleans up `text`: the latest conversation with the
 * coding agent, the latest voice turns, then the transcription.
 */
export function draftCompletion(
  text: string,
  voiceTurns: readonly ContextItem[],
  sessionContext: readonly ContextItem[]
): CompletionRequest {
  const sections = [
    `Recent conversation with the coding agent, oldest first:\n${renderContext(fitContext(sessionContext, SESSION_CONTEXT_CHARS)) || '(none)'}`,
    `Recent voice conversation, oldest first:\n${
      renderContext(
        voiceTurns.slice(-VOICE_TAIL_TURNS).map(turn => ({
          role: turn.role,
          content: clip(turn.content, VOICE_TURN_CHARS),
        }))
      ) || '(none)'
    }`,
    `Transcription:\n${text}`,
  ];
  return {
    system: DRAFT_REFINE_PROMPT,
    prompt: sections.join('\n\n'),
    maxTokens: Math.min(MAX_REPLY_TOKENS, Math.max(MIN_REPLY_TOKENS, text.length)),
    fast: true,
  };
}

// A reply that talks to the user instead of cleaning the transcription up.
const PROSE_REPLY = /^(i |i'm|i’m|i can|i cannot|i can't|sorry|unfortunately|sure|here is|here's)/i;
const LABEL = /^(instruction|transcription|cleaned up|cleaned-up|output|result)\s*:\s*/i;

/**
 * The refiner's reply as a draft, or undefined when it is no cleanup of `raw`:
 * empty, a refusal-sized rewrite, prose aimed at the user (a question or an
 * apology the transcription did not have), or wrapped in quotes or a code
 * fence that the user would have to remove.
 */
export function refinedDraft(raw: string, reply: string): string | undefined {
  let text = reply.trim();
  const fenced = /^```(?:[\w-]*\n)?([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  text = text.replace(LABEL, '').trim();
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")) ||
      (text.startsWith('“') && text.endsWith('”')))
  ) {
    text = text.slice(1, -1).trim();
  }
  const original = raw.trim();
  if (!text || text === original) return undefined;
  if (text.length > Math.max(original.length, 20) * MAX_GROWTH) return undefined;
  if (PROSE_REPLY.test(text) && !PROSE_REPLY.test(original)) return undefined;
  if (/[?？]/.test(text) && !/[?？]/.test(original)) return undefined;
  if (text.includes('\n') && !original.includes('\n')) return undefined;
  return text;
}

/** The newest items that fit `chars`, oldest first. */
function fitContext(items: readonly ContextItem[], chars: number): ContextItem[] {
  const kept: ContextItem[] = [];
  let used = 0;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    const room = chars - used;
    if (room <= 0) break;
    const content = item.content.length > room ? `…${item.content.slice(-room)}` : item.content;
    kept.unshift({role: item.role, content});
    used += content.length;
  }
  return kept;
}

function renderContext(items: readonly ContextItem[]): string {
  return items
    .filter(item => item.content.trim())
    .map(item => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content.trim()}`)
    .join('\n');
}

function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
