import type {FrontendChoice, RealtimeProvider} from '@amphionlive/core';
import {frontendConfigured, resolveRealtimeOptions} from './config.js';
import type {RealtimeApiOptions} from './options.js';
import {createFrontend} from './registry.js';
import type {RealtimeFrontend} from './registry.js';

export {frontendConfigured, frontendEnvironment, resolveRealtimeOptions} from './config.js';
export type {ResolvedFrontendOptions} from './config.js';

export interface SelectFrontendOptions {
  /** Settings that win over the configuration file. */
  realtime?: Partial<RealtimeApiOptions>;
  /** The configuration file; defaults to the usual search. */
  configPath?: string;
  /**
   * Builds the configured frontend instead of the registry: for tests, and for
   * a host that wraps the registry's frontend (Full-Duplex-Coding-Bench's voice
   * session). What it returns is set up like the registry's own.
   */
  createFrontendProvider?: (config: RealtimeApiOptions) => RealtimeProvider;
  /** The frontend without a `frontend` section: the Codex voice login. */
  codex(): Promise<RealtimeProvider>;
}

/**
 * The voice frontend for a session, the same for every host: the one named in
 * the configuration, or the Codex voice login when none is. Every host here is a
 * coding harness, so it always delegates: AmphionLive's Q&A frontend (voice Q&A)
 * runs as its delegation one; Q&A is the web page's.
 */
export async function selectFrontend(options: SelectFrontendOptions): Promise<FrontendChoice> {
  if (!frontendConfigured(options)) return {provider: await options.codex()};
  const resolved = resolveRealtimeOptions(
    options.realtime,
    !options.createFrontendProvider,
    options.configPath
  );
  const realtime =
    resolved.provider === 'amphionlive-1-qa' ? {...resolved, provider: 'amphionlive-1'} : resolved;
  const frontend: RealtimeProvider & Partial<Pick<RealtimeFrontend, 'configure'>> =
    options.createFrontendProvider
      ? options.createFrontendProvider(realtime)
      : createFrontend(realtime.provider, realtime);
  const setup = frontend.configure?.();
  return {
    provider: frontend,
    model: realtime.model,
    voice: realtime.voice,
    ...(setup
      ? {
          transport: {
            mode: setup.transportMode,
            outputSampleRate: realtime.outputSampleRate ?? setup.outputSampleRate,
          },
        }
      : {}),
  };
}
