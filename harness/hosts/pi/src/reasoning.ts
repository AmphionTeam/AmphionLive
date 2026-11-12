/** The parts of a Pi assistant message that tell whether its thinking may be spoken. */
export interface ReasoningMessage {
  api?: unknown;
  model?: unknown;
  responseModel?: unknown;
  content?: unknown;
}

const RESPONSES_APIS = new Set([
  'openai-responses',
  'openai-codex-responses',
  'azure-openai-responses',
]);
const CLAUDE_APIS = new Set(['anthropic-messages', 'bedrock-converse-stream']);
const GEMINI_APIS = new Set(['google-generative-ai', 'google-vertex']);
const CLAUDE_SUMMARIZED = /(?:^|[/.:])claude-(?:opus|sonnet|haiku|fable|mythos)-(?:4|5)(?:[.-]|$)/;
const GEMINI_SUMMARIZED = /(?:^|[/.:])gemini-3(?:\.\d+)?(?:[.-]|$)/;

/**
 * The provider-written summary of a message's thinking, when the API guarantees
 * one. Raw chain of thought is never returned: other APIs and unknown adapters
 * give no such guarantee, so they yield nothing.
 */
export function reasoningSummary(message: ReasoningMessage): string | undefined {
  if (!Array.isArray(message.content)) return undefined;
  const api = typeof message.api === 'string' ? message.api : '';
  const model = String(message.responseModel ?? message.model ?? '')
    .trim()
    .toLowerCase();
  const responses = RESPONSES_APIS.has(api);
  const nativeSummary =
    (CLAUDE_APIS.has(api) && CLAUDE_SUMMARIZED.test(model)) ||
    (GEMINI_APIS.has(api) && GEMINI_SUMMARIZED.test(model));
  if (!responses && !nativeSummary) return undefined;

  const summaries: string[] = [];
  for (const part of message.content as unknown[]) {
    if (!part || typeof part !== 'object') continue;
    const block = part as {
      type?: unknown;
      thinking?: unknown;
      thinkingSignature?: unknown;
      redacted?: unknown;
    };
    if (block.type !== 'thinking' || block.redacted) continue;
    // Responses thinking may hold raw content; only the wire summary is speakable.
    const summary = responses
      ? responsesSummary(block.thinkingSignature)
      : typeof block.thinking === 'string'
        ? block.thinking
        : undefined;
    if (summary?.trim()) summaries.push(summary.trim());
  }
  return summaries.length > 0 ? summaries.join('\n\n') : undefined;
}

/** Reads the summary parts of a serialized Responses reasoning item. */
function responsesSummary(signature: unknown): string | undefined {
  if (typeof signature !== 'string' || !signature) return undefined;
  try {
    const item = JSON.parse(signature) as {type?: unknown; id?: unknown; summary?: unknown};
    if (item?.type !== 'reasoning' || typeof item.id !== 'string' || !Array.isArray(item.summary)) {
      return undefined;
    }
    const texts: string[] = [];
    for (const part of item.summary as unknown[]) {
      const summaryPart = part as {type?: unknown; text?: unknown} | null;
      if (summaryPart?.type !== 'summary_text' || typeof summaryPart.text !== 'string')
        return undefined;
      if (summaryPart.text.trim()) texts.push(summaryPart.text);
    }
    return texts.length > 0 ? texts.join('\n\n') : undefined;
  } catch {
    // A missing or malformed signature is not permission to speak raw reasoning.
    return undefined;
  }
}
