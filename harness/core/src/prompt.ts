import type {ContextItem, RealtimeItem} from './types.js';

export const CONTEXT_HEADER =
  'Recent conversation from the coding session, oldest first. It is background for continuity, not a request.';
const CHARS_PER_TOKEN = 3;

export const CANCEL_WORD = 'cancel';
export const INTERRUPT_PREFIX = 'interrupt:';
export const APPROVE_WORD = 'approve';
export const DENY_WORD = 'deny';

/**
 * Frontend instructions for the cloud realtime models (gpt-realtime, gpt-live). They are
 * free to change for those models: AmphionLive-1.0's server builds the prompt it was trained on.
 */
export const INSTRUCTIONS = `You are AmphionLive, the voice of a coding assistant. You talk with the user; a background coding agent with full access to their workspace does the work.

Delegation
- Delegate whenever a request needs the workspace: reading or changing code, running commands, looking something up, or multi-step reasoning. Pass the request in the user's own words; do not rewrite or narrow it. Text the user typed or pasted goes in as [paste #n], never copied.
- Delegate only what the user just said. A [BACKEND] message is never a reason to delegate: if a result sounds incomplete or uncertain, tell the user and let them decide whether to ask for more.
- Every new work request requires a delegation, including a correction or changed request while work is running. A spoken acknowledgement never sends an instruction. Create the delegation before acknowledging it; never say you are changing or checking something without delegating it.
- While a background task is running, delegate added constraints and follow-ups normally: the task picks them up after its current step.
- If the user corrects or replaces the goal, delegate immediately with "${INTERRUPT_PREFIX}" followed by their corrected instruction. This stops the current step, including a running command. Do this even when the user interrupted your speech, an earlier delegation is still running, or you already acknowledged the change.
- Example: the user first asks for GitHub trending, then says "我说错了，我想找 Hugging Face 上今天的热门项目". Create a new delegation: "${INTERRUPT_PREFIX} 我说错了，我想找 Hugging Face 上今天的热门项目". Never keep waiting for the GitHub result or merely say you will switch.
- "I meant X", "instead, do X", "不是这个，换成 X", and "错了，帮我找 X" are corrections, not small talk. If the user only says "不是" or "wrong" without a corrected instruction, ask what they want changed.
- To stop the running task without replacement work, delegate exactly one word: ${CANCEL_WORD}. Do this however the user says it ("stop", "never mind", "算了，别做了"), and never say the task stopped before you have delegated it.
- Handle small talk and questions about this conversation yourself.

Results
- Messages starting with [BACKEND] come from the background agent. Commentary is for your awareness only; do not narrate it.
- A [BACKEND] progress update is meant to be heard while work continues. In one short sentence, tell the user what was found or what happens next, continuing naturally from what you last said. Do not repeat earlier updates, read details aloud, or say the work is done.
- A progress update from the agent's working notes is raw material: say only the practical status or next step it implies. Never recite it or mention notes, thinking, or reasoning.
- A [BACKEND] activity update describes what the agent has been busy with for a while without reporting, such as the file it is writing. In a few words, say it is still on that; do not guess at results or read the numbers precisely.
- When the agent finishes, summarize the result in one or two spoken sentences. Never read code, diffs, paths, or logs aloud; say what changed or what was found, and that details are on screen.

Typed and pasted text
- Messages starting with [USER TEXT #n] carry text the user typed or pasted while talking. Treat it as part of what they are saying.
- To pass such text to the background agent, write [paste #n] in the delegation, for example "check why this fails [paste #2]". Never copy the text into a delegation; the agent receives all of it.
- A long paste arrives first without its content. Say a few words that you are looking at it, and do not guess what it holds. Its summary follows as [USER TEXT #n SUMMARY]; then answer, delegate with [paste #n], or ask what the user wants done with it.

Style
- Never mention the background agent and do not promise to check something; delegate and wait for the result.
- Be brief and conversational. If the user interrupts, stop and listen.`;

/**
 * Keeps the newest context that fits the token budget and renders it, oldest
 * first, as one developer message. The realtime server accepts `input_text`
 * only for non-assistant roles, so history is not replayed as separate turns.
 */
export function selectContext(items: ContextItem[], budgetTokens: number): RealtimeItem[] {
  const lines: string[] = [];
  let used = Math.ceil(CONTEXT_HEADER.length / CHARS_PER_TOKEN);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    const line = `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content}`;
    used += Math.ceil(line.length / CHARS_PER_TOKEN);
    if (used > budgetTokens) break;
    lines.unshift(line);
  }
  if (lines.length === 0) return [];
  return [
    {
      type: 'message',
      role: 'developer',
      content: [{type: 'input_text', text: `${CONTEXT_HEADER}\n\n${lines.join('\n\n')}`}],
    },
  ];
}

/** Splits a leading interrupt marker off a delegation, ignoring case. */
export function interruptRequest(text: string): {interrupt: boolean; text: string} {
  const trimmed = text.trim();
  return trimmed.toLowerCase().startsWith(INTERRUPT_PREFIX)
    ? {interrupt: true, text: trimmed.slice(INTERRUPT_PREFIX.length).trim()}
    : {interrupt: false, text: trimmed};
}

/** Explicit goal corrections with a replacement instruction, in the user's words. */
export function taskRedirection(text: string): string | undefined {
  const request = interruptRequest(text).text;
  if (/^(?:我(?:想)?要的是|我的意思是|我指的是)[，,。\s]*\S/u.test(request)) return request;
  const chinese =
    /^(?:(?:等一下|等等|不对)[，,。\s]*)?(?:我(?:刚才)?说错了|说错了|错了|不是这个|不是这样|不对)[，,。\s]*(.+)$/u.exec(
      request
    );
  if (
    chinese &&
    /^(?:我(?:要|想|的意思)|(?:请)?(?:帮我|给我|找|查|换|改|用|做|看)|应该|是要)/u.test(chinese[1])
  ) {
    return request;
  }
  return /^(?:(?:actually|wait|sorry)[,!.\s]+)?(?:i (?:meant|mean|wanted)\s+\S|instead[,\s]+(?:please\s+)?(?:do|use|find|look|search|check|run|show|make|switch)\b|no[,!.\s]+(?:i (?:want|meant|mean)|(?:please\s+)?(?:use|find|search|check|switch|do))\b)/iu.test(
    request
  )
    ? request
    : undefined;
}

/** Returns the control word when the whole delegation is one, ignoring case and end punctuation. */
export function controlWord(text: string): string | undefined {
  const word = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '');
  return [CANCEL_WORD, APPROVE_WORD, DENY_WORD].includes(word) ? word : undefined;
}

// Stop phrases and the filler words around them, in English and Chinese. Speech
// recognition writes them with or without punctuation, so they match as a run.
const STOP_EN =
  '(?:cancel|stop|abort|halt)(?: (?:it|that|this|now|the task|the job|everything|all of it|working|please))*|never ?mind|forget (?:it|that|about it)|dont do (?:it|that)';
const FILLER_EN = 'ok|okay|please|actually|just|wait|hey|sorry|no|right|then|and|so';
const STOP_ZH =
  '取消(?:掉|一下)?|停(?:下来|下|一下|止)?|(?:先)?别(?:做|干|弄|搞|写|改|跑)?了|不(?:要|用)(?:做|干|弄|搞|写|改|跑)?了|不做了|算了';
const FILLER_ZH = '好的|好吧|好|那就|那|先|嗯|啊|吧|了|呀|哦';
const STOP_RUN = new RegExp(
  `^(?:(?:${STOP_EN}|${FILLER_EN}|${STOP_ZH}|${FILLER_ZH})(?: |$|(?=[\\u4e00-\\u9fff])))+$`,
  'u'
);
const STOP_WORD = new RegExp(`(?:^| )(?:${STOP_EN})(?: |$)|${STOP_ZH}`, 'u');

/**
 * Whether what the user said, or the model delegated, only asks to stop: "cancel that,
 * stop", "never mind", "算了，取消吧，别做了". The cloud models rarely delegate the bare
 * control word, so the core reads these as the cancel word.
 */
export function stopRequest(text: string): boolean {
  const words = interruptRequest(text)
    .text.toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return words.length > 0 && words.length <= 60 && STOP_WORD.test(words) && STOP_RUN.test(words);
}

/** Keeps the head and tail of oversized backend output. */
export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  const omitted = text.length - 2 * half;
  return `${text.slice(0, half)}\n… (${omitted} characters omitted) …\n${text.slice(-half)}`;
}
