import {interruptRequest} from '@amphionlive/core';

/**
 * What an AmphionLive-1.0 `delegate` call means when the model did not say: V5.1 checkpoints
 * write `delegate` with text only (the server marks it `delegate_mode: steer`), and an
 * explicit `kind` from an older checkpoint never comes through here.
 *
 * `steer` is the trained contract (#26): the words go to the agent as they are, continuing
 * the running task or opening one when nothing runs. `interrupt` replaces the running
 * task's goal, `cancel` stops it, and `drop` sends nothing.
 */
export type KindlessRoute = 'steer' | 'interrupt' | 'cancel' | 'drop';

/** A decider may also answer `task`: new work, which is a steer when nothing runs. */
export type DeciderChoice = KindlessRoute | 'task';

export interface RouteOpinion {
  choice: DeciderChoice;
  confidence: number;
}

/**
 * Asked for each kindless delegation the rules leave as a steer. `running` holds the
 * running task's instructions; `previous` is the task that just finished or was replaced.
 */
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

/**
 * With no decider every kindless delegation is the literal steer #26 trained for, stop
 * phrases included: the agent reads the words, and the orchestrator already drops a steer
 * that repeats a running instruction. Only an empty body is dropped here.
 */
export function fallbackRoute(text: string, _running: readonly string[]): KindlessRoute {
  return interruptRequest(text).text.trim() ? 'steer' : 'drop';
}

/**
 * A decider is asked while a task runs, about every non-empty kindless delegation, and its
 * answer counts only above {@link MIN_CONFIDENCE}; otherwise the steer stands. With nothing
 * running the delegation opens work as #26 does, so no decider is asked. With nothing running, `interrupt` means new
 * work and `cancel` has nothing to stop.
 */
export async function routeKindless(
  text: string,
  running: readonly string[],
  decider?: RouteDecider,
  previous?: string,
  log?: (message: string) => void
): Promise<KindlessRoute> {
  const fallback = fallbackRoute(text, running);
  if (fallback !== 'steer' || !decider || running.length === 0) return fallback;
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
  const route = settle(opinion.choice, running);
  log?.(`${decider.name}: ${opinion.choice} at ${opinion.confidence.toFixed(2)} -> ${route}`);
  return route;
}

function settle(choice: DeciderChoice, running: readonly string[]): KindlessRoute {
  if (choice === 'task') return running.length ? 'interrupt' : 'steer';
  // With nothing running there is nothing to stop or replace, and a sentence the model chose
  // to delegate costs little to send: dropping it is the one way the user would get nothing.
  if (running.length === 0) return 'steer';
  return choice;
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

/** Folds case and closing punctuation the way the orchestrator compares instructions. */
export function sameInstruction(left: string, right: string): boolean {
  const a = normalize(interruptRequest(left).text);
  const b = normalize(interruptRequest(right).text);
  return a === b || (Math.min(a.length, b.length) >= 6 && (a.endsWith(b) || b.endsWith(a)));
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?,;:。！？，；：、]+$/u, '')
    .trim();
}

function codes(text: string): Set<string> {
  return new Set((text.match(/[a-z]*\d[\w-]*/gi) ?? []).map(code => code.toLowerCase()));
}
