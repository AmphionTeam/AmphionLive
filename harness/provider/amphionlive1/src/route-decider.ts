import {frontendEnvironment} from '@amphionlive/provider-realtime';
import type {RouteDecider} from './delegation-route.js';
import {jevDeciderFromEnv} from './jev-decider.js';
import {DEFAULT_TIMEOUT_MS, OpenAiRouteDecider} from './openai-decider.js';

/**
 * The decider `LIVECODE_DECISION_TRANSPORT` selects, or none:
 * - `openai`: any OpenAI-compatible chat endpoint, such as a self-hosted open model on
 *   vLLM. Needs `LIVECODE_DECISION_URL` (the `/v1` base) and `LIVECODE_DECISION_MODEL`;
 *   `LIVECODE_DECISION_API_KEY` is sent when set.
 * - `jev`: OpenRouter System One (`jev-decider.ts`).
 * Anything else, a missing setting included, leaves the rules alone.
 */
export function deciderFromEnv(
  env: NodeJS.ProcessEnv = frontendEnvironment()
): RouteDecider | undefined {
  const transport = env.LIVECODE_DECISION_TRANSPORT?.trim().toLowerCase();
  if (transport === 'jev') return jevDeciderFromEnv(env);
  if (transport !== 'openai') return undefined;
  const url = env.LIVECODE_DECISION_URL?.trim();
  const model = env.LIVECODE_DECISION_MODEL?.trim();
  if (!url || !model) return undefined;
  const timeout = Number(env.LIVECODE_DECISION_TIMEOUT_MS);
  return new OpenAiRouteDecider(
    url,
    model,
    env.LIVECODE_DECISION_API_KEY?.trim() || undefined,
    Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS
  );
}
