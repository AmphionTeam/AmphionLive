/**
 * The text this page's local agent (Pi or Codex on this computer) gets for a delegation. The voice model numbers the
 * user's typed or pasted texts as they arrive and refers to them as `[paste #n]` (sometimes `[USER TEXT #n]`), or in
 * words ("the script I just sent you"). The agent cannot see the call, so each named text is filled in and any text it
 * has not been given yet follows once. Same rule as core's attachPastes (DSH and the other hosts); the H20 gateway
 * hands every typed text to its agent as it arrives.
 */
const REF = /\[(?:paste|user text) #(\d+)\]/gi;

/**
 * `texts`: the call's user texts in the order the server numbered them ({text, note}; a note is a page notice the
 * model only reads, never attached unless named). `delivered`: a Set of the numbers the agent has, updated here.
 */
export function withUserTexts(request, texts, delivered) {
  const named = [];
  const body = request.replace(REF, (match, digits) => {
    const n = Number(digits);
    if (!texts[n - 1]) return match;
    if (!named.includes(n)) named.push(n);
    return `(pasted text #${n}, below)`;
  });
  const pending = texts.map((_, i) => i + 1)
    .filter(n => !texts[n - 1].note && !delivered.has(n) && !named.includes(n));
  for (const n of [...named, ...pending]) delivered.add(n);
  // The model may copy a short paste verbatim into the task. It is already being
  // delivered in that request. Do not add another copy in a "sent earlier" block.
  const missing = pending.filter(n => {
    const text = texts[n - 1].text?.trim();
    return text && text !== request.trim() && (text.length < 24 || !request.includes(text));
  });
  const blocks = [
    ...named.map(n => `Pasted text #${n}:\n${texts[n - 1].text}`),
    ...missing.map(n => `Pasted text #${n} (sent earlier in this call):\n${texts[n - 1].text}`),
  ];
  return blocks.length ? [body, ...blocks].join('\n\n') : request;
}
