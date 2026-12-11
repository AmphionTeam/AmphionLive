import {amphionLiveEnv} from '@amphionlive/core/local-config';
import {frontendEnvironment} from '@amphionlive/provider-realtime';
import type {RouteDecider} from './delegation-route.js';
import {jevDeciderFromEnv} from './jev-decider.js';
import {DEFAULT_TIMEOUT_MS, OpenAiRouteDecider} from './openai-decider.js';

/**
 * The decider `AMPHIONLIVE_DECISION_TRANSPORT` selects, or none:
 * - `openai`: any OpenAI-compatible chat endpoint, such as a self-hosted open model on
 *   vLLM. Needs `AMPHIONLIVE_DECISION_URL` (the `/v1` base) and `AMPHIONLIVE_DECISION_MODEL`;
 *   `AMPHIONLIVE_DECISION_API_KEY` is sent when set.
 * - `jev`: OpenRouter System One (`jev-decider.ts`).
 * Anything else, a missing setting included, leaves the rules alone.
 */
export function deciderFromEnv(
  env: NodeJS.ProcessEnv = frontendEnvironment()
): RouteDecider | undefined {
  const transport = amphionLiveEnv('AMPHIONLIVE_DECISION_TRANSPORT', env)?.trim().toLowerCase();
  if (transport === 'jev') return jevDeciderFromEnv(env);
  if (transport !== 'openai') return undefined;
  const url = amphionLiveEnv('AMPHIONLIVE_DECISION_URL', env)?.trim();
  const model = amphionLiveEnv('AMPHIONLIVE_DECISION_MODEL', env)?.trim();
  if (!url || !model) return undefined;
  const timeout = Number(amphionLiveEnv('AMPHIONLIVE_DECISION_TIMEOUT_MS', env));
  return new OpenAiRouteDecider(
    url,
    model,
    amphionLiveEnv('AMPHIONLIVE_DECISION_API_KEY', env)?.trim() || undefined,
    Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS
  );
}
