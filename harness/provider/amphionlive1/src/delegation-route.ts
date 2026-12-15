/** Model calls steer by default. Only a configured decider can replace or stop a task. */
export type DelegationRoute = 'steer' | 'interrupt' | 'cancel' | 'drop';

/** A decider may also answer `task`: new work, which is a steer when nothing runs. */
export type DeciderChoice = DelegationRoute | 'task';

export interface RouteOpinion {
  choice: DeciderChoice;
  confidence: number;
}

/** Receives the running instructions and a summary of the last completed or replaced task. */
export interface RouteDecider {
  readonly name: string;
  decide(
    text: string,
    running: readonly string[],
    previous?: string
  ): Promise<RouteOpinion | undefined>;
}

/**
 * How sure a decider must be before it changes a steer. Replacing or stopping work the user
 * still wants is worse than appending a sentence the agent can ignore, so those need more.
 */
export const MIN_CONFIDENCE: Record<DeciderChoice, number> = {
  steer: 0,
  task: 0,
  drop: 0.7,
  interrupt: 0.75,
  cancel: 0.75,
};

/** Keep the default path synchronous, including spoken stop requests. */
export function routeDelegation(
  text: string,
  running: readonly string[],
  decider?: RouteDecider,
  previous?: string,
  log?: (message: string) => void
): DelegationRoute | Promise<DelegationRoute> {
  if (!text.trim()) return 'drop';
  if (!decider || running.length === 0) return 'steer';
  return decide(decider, text, running, previous, log);
}

async function decide(
  decider: RouteDecider,
  text: string,
  running: readonly string[],
  previous?: string,
  log?: (message: string) => void
): Promise<DelegationRoute> {
  let opinion: RouteOpinion | undefined;
  try {
    opinion = await decider.decide(text, running, previous);
  } catch {
    opinion = undefined;
  }
  if (!opinion) {
    log?.(`${decider.name}: no answer, kept steer`);
    return 'steer';
  }
  if (opinion.confidence < MIN_CONFIDENCE[opinion.choice]) {
    log?.(
      `${decider.name}: ${opinion.choice} at ${opinion.confidence.toFixed(2)} is below the bar, kept steer`
    );
    return 'steer';
  }
  const route = opinion.choice === 'task' ? 'interrupt' : opinion.choice;
  log?.(`${decider.name}: ${opinion.choice} at ${opinion.confidence.toFixed(2)} -> ${route}`);
  return route;
}

/** What a delegation names of the user's typed, pasted or image input, which speech never contains. */
const ATTACHMENT_REF = /\[(?:paste|image|user text) #\d+\]/gi;

/**
 * The model sometimes rewrites an identifier (`W4082` heard, `W4802` delegated).
 * When its text introduces a digit code the transcript does not contain, keep
 * the transcript. Otherwise keep the model's wording. The number in a `[paste #n]`
 * or `[image #n]` reference is not a code, and a kept transcript keeps the
 * references after it, or the agent would never get what the user pasted.
 */
export function delegationText(modelText: string, heard: readonly string[]): string {
  const transcript = heard
    .map(item => item.trim())
    .filter(Boolean)
    .join(' ')
    .trim();
  if (transcript.length < 8) return modelText;
  const heardCodes = codes(transcript);
  const invented = [...codes(modelText.replace(ATTACHMENT_REF, ' '))].filter(
    code => !heardCodes.has(code)
  );
  if (invented.length === 0) return modelText;
  const refs = [...new Set(modelText.match(ATTACHMENT_REF) ?? [])];
  return refs.length ? `${transcript}\n\n${refs.join(' ')}` : transcript;
}

function codes(text: string): Set<string> {
  return new Set((text.match(/[a-z]*\d[\w-]*/gi) ?? []).map(code => code.toLowerCase()));
}
