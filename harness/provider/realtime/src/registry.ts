import type {RealtimeProvider} from '@amphionlive/core';
import {DEFAULT_FRONTEND} from './protocols.js';
import type {AudioTransportMode} from './protocols.js';
import type {RealtimeApiOptions} from './options.js';

export interface FrontendMetadata {
  /** Value used in `frontend.provider` and in the registry. */
  name: string;
  /** One line for diagnostics and status output. */
  summary: string;
  /** `false` while the frontend is a placeholder that cannot serve a session. */
  implemented: boolean;
}

export interface FrontendSetup {
  transportMode: AudioTransportMode;
  /**
   * Capture sample rate for raw PCM transports, in Hz. The engine resamples
   * from the device rate, so a duplex model can ask for 16 kHz mono.
   */
  inputSampleRate?: number;
  /**
   * Rate the frontend sends its own audio at, in Hz. Omitted, the engine uses
   * 24 kHz, which is what both OpenAI's and Qwen's realtime APIs return.
   */
  outputSampleRate?: number;
}

/**
 * A realtime voice frontend, plus what a host must know to wire it up.
 *
 * Register a factory with {@link registerFrontend} to make a new frontend
 * selectable through `frontend.provider`. A full-duplex model such as AmphionLive-1.0
 * implements this same interface, with the raw PCM path of {@link AudioTransportMode}.
 */
export interface RealtimeFrontend extends RealtimeProvider {
  readonly frontend: FrontendMetadata;
  /** Read before the session opens devices. */
  configure?(): FrontendSetup;
}

export type FrontendFactory = (options: RealtimeApiOptions) => RealtimeFrontend;

const factories = new Map<string, FrontendFactory>();

/** Makes a frontend selectable by name; a later registration replaces an earlier one. */
export function registerFrontend(name: string, factory: FrontendFactory): void {
  factories.set(name, factory);
}

/** Frontend names a configuration may select, in registration order. */
export function listFrontends(): string[] {
  return [...factories.keys()];
}

/** Builds the frontend named by `frontend.provider`, defaulting to OpenAI Realtime. */
export function createFrontend(
  name: string | undefined,
  options: RealtimeApiOptions
): RealtimeFrontend {
  const key = name ?? DEFAULT_FRONTEND;
  const factory = factories.get(key);
  if (!factory)
    throw new Error(
      `Unknown frontend provider "${key}". Registered: ${listFrontends().join(', ') || 'none'}.`
    );
  return factory(options);
}
