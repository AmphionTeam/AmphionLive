import type {ExchangeLine, LineEcho} from './types.js';

// Thresholds for deciding a spoken line only repeats text the harness shows.
const REQUEST_SIMILARITY = 0.7;
const RESULT_CONTAINMENT = 0.6;
// Sentences up to this many tokens are acknowledgements, not content.
const FILLER_MAX_TOKENS = 10;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const SENTENCE_END = /[。！？!?.…\n]+/u;

/** What the harness transcript already shows, for comparison with speech. */
export interface EchoContext {
  /** Instructions the harness shows as user messages. */
  requests: readonly string[];
  /** Agent replies and progress notes the harness shows. */
  results: readonly string[];
  /** A background task was running when the line settled. */
  working: boolean;
}

/** Says whether a settled line repeats the harness transcript, and how. */
export function classifyLine(
  line: Pick<ExchangeLine, 'role' | 'text'>,
  context: EchoContext
): LineEcho | undefined {
  if (line.role === 'user') {
    return context.requests.some(request => similarity(line.text, request) >= REQUEST_SIMILARITY)
      ? 'request'
      : undefined;
  }

  let readout = false;
  for (const sentence of line.text.split(SENTENCE_END)) {
    const sentenceTokens = tokens(sentence);
    if (sentenceTokens.length === 0) continue;
    if (
      context.results.some(
        result => containment(sentenceTokens, tokens(result)) >= RESULT_CONTAINMENT
      )
    ) {
      readout = true;
    } else if (sentenceTokens.length > FILLER_MAX_TOKENS) {
      return undefined;
    }
  }
  if (readout) return 'result';
  return context.working ? 'filler' : undefined;
}

/** Dice coefficient over token pairs; 1 for texts that match after normalization. */
export function similarity(a: string, b: string): number {
  const left = shingles(tokens(a));
  const right = shingles(tokens(b));
  if (left.size === 0 || right.size === 0) return 0;
  return (2 * overlap(left, right)) / (left.size + right.size);
}

/** The share of `part`'s token pairs that also occur in `whole`. */
function containment(part: string[], whole: string[]): number {
  const left = shingles(part);
  return left.size === 0 ? 0 : overlap(left, shingles(whole)) / left.size;
}

/** Each CJK character, or each latin word, lowercased; punctuation dropped. */
function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(CJK, ' $& ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function shingles(items: string[]): Set<string> {
  if (items.length === 1) return new Set(items);
  const pairs = new Set<string>();
  for (let index = 1; index < items.length; index += 1) {
    pairs.add(`${items[index - 1]} ${items[index]}`);
  }
  return pairs;
}

function overlap(left: Set<string>, right: Set<string>): number {
  let shared = 0;
  for (const item of left) if (right.has(item)) shared += 1;
  return shared;
}
