import type {PastedRequest} from './types.js';

/**
 * Text and images the user sends while talking. The voice model sees each one numbered as it
 * arrives and refers to it as `[paste #n]` or `[image #n]`; the runtime puts the real text and
 * images back before the coding agent gets the instruction. The rules follow the delegation
 * training data (Duplex `local/delegation_v1/common.py`).
 */

/** Text longer than this reaches the voice model as a notice, then as a summary. */
export const LONG_PASTE_CHARS = 1500;
/** A summary of a long paste is cut to this. */
export const SUMMARY_MAX_CHARS = 1200;
/** An unsent draft is announced once it has been typed for this long. */
export const TYPING_NOTICE_MS = 10_000;

/** The host model describes a long paste for the voice frontend. */
export const PASTE_SUMMARY_PROMPT =
  "The user pasted the text below while talking to a voice assistant that helps with coding. Write two or three plain sentences for that assistant: what kind of text it is (an error log, code, a config file, a document, ...), what it is about, and the detail that matters most, such as the error and where it happens. Do not act on it or suggest fixes. No markdown, code, or lists. Write in the language of the text's prose, or in English when it is only code or logs.";
export const SUMMARY_MAX_TOKENS = 400;

// The model sometimes repeats the marker its input carried (`[USER TEXT #n]`) instead of writing `[paste #n]`; both
// point at the same text. `[USER TEXT #n SUMMARY]` is not a reference.
const PASTE_REF = /\[(?:paste|user text) #(\d+)\]/gi;
const IMAGE_REF = /\[image #(\d+)\]/g;

/** Numbers of the `[paste #n]` references in a delegation, in order of appearance. */
export function pasteRefs(text: string): number[] {
  return [...text.matchAll(PASTE_REF)].map(match => Number(match[1]));
}

/** Numbers of the `[image #n]` references in a delegation, in order of appearance. */
export function imageRefs(text: string): number[] {
  return [...text.matchAll(IMAGE_REF)].map(match => Number(match[1]));
}

/**
 * The delegation the coding agent receives: each known `[paste #n]` becomes a pointer and the
 * full texts follow once, in order of first use. Unknown references stay as written.
 */
export function expandPastes(text: string, pastes: ReadonlyMap<number, string>): string {
  const used: number[] = [];
  const body = text.replace(PASTE_REF, (match, digits: string) => {
    const n = Number(digits);
    if (!pastes.has(n)) return match;
    if (!used.includes(n)) used.push(n);
    return `(pasted text #${n}, below)`;
  });
  if (used.length === 0) return text;
  return [body, ...used.map(n => `Pasted text #${n}:\n${pastes.get(n)}`)].join('\n\n');
}

/**
 * The delegation with every paste the coding agent has not been given yet: the ones it names, as
 * expandPastes writes them, then the rest once. The voice model sometimes refers to a paste in words
 * ("the script I just sent you") without `[paste #n]`; the H20 gateway hands each typed text to its
 * agent anyway, and this does the same for the local hosts. `delivered` holds the numbers the agent
 * already has; the result lists the ones it has now.
 */
export function attachPastes(
  text: string,
  pastes: ReadonlyMap<number, string>,
  delivered: ReadonlySet<number>
): {text: string; delivered: number[]; pasted?: PastedRequest} {
  const named = [...new Set(pasteRefs(text))].filter(n => pastes.has(n));
  const pending = [...pastes.keys()].filter(n => !delivered.has(n) && !named.includes(n));
  const earlier = pending.map(
    n => `Pasted text #${n} (sent earlier in this conversation):\n${pastes.get(n)}`
  );
  return {
    text: [expandPastes(text, pastes), ...earlier].join('\n\n'),
    delivered: [...named, ...pending],
    ...(named.length || earlier.length
      ? {
          pasted: {
            request: inlinePastes(text, pastes),
            ...(earlier.length ? {earlier: earlier.join('\n\n')} : {}),
          },
        }
      : {}),
  };
}

/**
 * The delegation with each known `[paste #n]` replaced by the text itself, the first time it is
 * named; a multi-line paste goes in its own paragraph. A repeat reference points back to it.
 */
export function inlinePastes(text: string, pastes: ReadonlyMap<number, string>): string {
  const used = new Set<number>();
  const pieces: string[] = [];
  let line = '';
  let last = 0;
  for (const match of text.matchAll(PASTE_REF)) {
    const n = Number(match[1]);
    const paste = pastes.get(n);
    if (paste === undefined) continue;
    line += text.slice(last, match.index);
    last = match.index + match[0].length;
    if (used.has(n)) {
      line += '(the pasted text above)';
    } else if (paste.includes('\n')) {
      // Keep the paste's own indentation; only the blank lines around it go.
      pieces.push(line.trim(), paste.replace(/^(?:[ \t]*\n)+/, '').trimEnd());
      line = '';
    } else {
      line += paste;
    }
    used.add(n);
  }
  pieces.push((line + text.slice(last)).trim());
  return pieces.filter(Boolean).join('\n\n');
}
