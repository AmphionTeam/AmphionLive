import {fetch as undiciFetch} from 'undici';
import type {DeciderChoice, RouteDecider, RouteOpinion} from './delegation-route.js';
import {ROUTE_CHOICES, routeState} from './route-prompt.js';

/** Most of a voice turn's patience: past this the steer goes out unchanged. */
export const DEFAULT_TIMEOUT_MS = 1_500;

type ChatFetch = (
  url: string,
  init: {method: string; headers: Record<string, string>; body: string; signal: AbortSignal}
) => Promise<Response>;

function defaultFetch(url: string, init: Parameters<ChatFetch>[1]): Promise<Response> {
  return undiciFetch(url, init) as unknown as Promise<Response>;
}

const SYSTEM = [
  'You route what a voice assistant heard to its coding agent.',
  "The voice model passed on the user's words without saying what they mean for the agent's work.",
  'Choose exactly one route:',
  ...Object.entries(ROUTE_CHOICES).map(([choice, meaning]) => `- ${choice}: ${meaning}`),
  'Answer with JSON only: {"choice": "<route>", "confidence": <0..1>}.',
].join('\n');

/**
 * A decider on any OpenAI-compatible chat endpoint: vLLM, SGLang, llama.cpp's server,
 * Ollama, or a hosted API. The answer is constrained to the JSON schema where the server
 * supports `response_format`, and parsed leniently where it does not.
 */
export class OpenAiRouteDecider implements RouteDecider {
  readonly name: string;

  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly apiKey: string | undefined,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
    private readonly fetchImpl: ChatFetch = defaultFetch
  ) {
    this.name = `decider ${model}`;
  }

  async decide(
    text: string,
    running: readonly string[],
    previous?: string
  ): Promise<RouteOpinion | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(
        `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.apiKey ? {authorization: `Bearer ${this.apiKey}`} : {}),
          },
          body: JSON.stringify({
            model: this.model,
            temperature: 0,
            max_tokens: 40,
            messages: [
              {role: 'system', content: SYSTEM},
              {role: 'user', content: routeState(text, running, previous)},
            ],
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'route',
                strict: true,
                schema: {
                  type: 'object',
                  properties: {
                    choice: {type: 'string', enum: Object.keys(ROUTE_CHOICES)},
                    confidence: {type: 'number', minimum: 0, maximum: 1},
                  },
                  required: ['choice', 'confidence'],
                  additionalProperties: false,
                },
              },
            },
          }),
          signal: controller.signal,
        }
      );
      if (!response.ok) return undefined;
      const payload = (await response.json()) as {choices?: {message?: {content?: unknown}}[]};
      return parseOpinion(payload.choices?.[0]?.message?.content);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The JSON object in a reply, also when a model wraps it in prose or a code fence. */
export function parseOpinion(content: unknown): RouteOpinion | undefined {
  if (typeof content !== 'string') return undefined;
  const match = /\{[\s\S]*\}/.exec(content);
  if (!match) return undefined;
  try {
    const value = JSON.parse(match[0]) as {choice?: unknown; confidence?: unknown};
    if (typeof value.choice !== 'string' || !Object.hasOwn(ROUTE_CHOICES, value.choice))
      return undefined;
    const confidence =
      typeof value.confidence === 'number' ? value.confidence : Number(value.confidence);
    if (!Number.isFinite(confidence)) return undefined;
    return {
      choice: value.choice as DeciderChoice,
      confidence: Math.min(1, Math.max(0, confidence)),
    };
  } catch {
    return undefined;
  }
}
