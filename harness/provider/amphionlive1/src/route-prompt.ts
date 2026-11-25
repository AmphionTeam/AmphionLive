import type {DeciderChoice} from './delegation-route.js';

/** What each answer means, shared by every decider so they are asked the same question. */
export const ROUTE_CHOICES: Record<DeciderChoice, string> = {
  task:
    'These words ask for work and no task is running. When a task is listed as running, do not choose task.',
  steer:
    'The new words add a detail, change one detail, or ask about the running task, such as a count, a time, a place, an extra item, or "is it done yet?". It stays the same task. Changing a booking from two people to four is steer.',
  interrupt:
    'Different work that should replace the running task. When a task is already running and the new words are new, unrelated work, choose interrupt, not task. A change to a detail of the running task is steer. A sentence that asks the assistant for nothing is drop, not interrupt.',
  cancel: 'The user only wants the running task stopped, and names no replacement work.',
  drop:
    'Not a request to the assistant: a greeting, thanks, small talk, or a sentence spoken to someone else in the room, such as where to put an object. A question asked of the assistant is a request, not drop. A repeat of an instruction the running task already has is also drop. A request to do finished work again is task, not drop.',
};

/** The situation a decider sees: the task that just ended, the running one, the new words. */
export function routeState(text: string, running: readonly string[], previous?: string): string {
  const lines = running.length ? running.map(item => `- ${item}`).join('\n') : '- (none)';
  const prior = previous?.trim() ? `Previous task:\n- ${previous.trim()}\n` : '';
  return `${prior}Running task:\n${lines}\nNew delegation:\n${text.trim()}`;
}
