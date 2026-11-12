import {appendFileSync} from 'node:fs';
import type {
  AudioEngine,
  CodexCredential,
  DiagnosticLogger,
  RealtimeProvider,
} from '@amphionlive/core';

/** Appends timestamped diagnostics to the file named by LIVECODE_LOG, when set. */
export const diagnosticLog: DiagnosticLogger | undefined = process.env.LIVECODE_LOG
  ? message => {
      try {
        appendFileSync(process.env.LIVECODE_LOG!, `${new Date().toISOString()} ${message}\n`);
      } catch {
        // Diagnostics never break a session.
      }
    }
  : undefined;

/** Appended to a failure notice whose details went to the diagnostic log, not the screen. */
export const DETAILS_HINT = process.env.LIVECODE_LOG
  ? ' Details are in LIVECODE_LOG.'
  : ' Set LIVECODE_LOG to keep the details.';

/** The transports a host can inject for hardware- and account-free tests. */
export interface TransportDependencies {
  createAudioEngine?: () => AudioEngine;
  createProvider?: (credential: CodexCredential) => RealtimeProvider;
}

/** The injected audio engine, or the sidecar, loaded on first use. */
export async function createAudioEngine(dependencies: TransportDependencies): Promise<AudioEngine> {
  if (dependencies.createAudioEngine) return dependencies.createAudioEngine();
  const {SidecarAudioEngine} = await import('@amphionlive/audio-io');
  return new SidecarAudioEngine();
}

/** The injected Codex voice provider, or the real one, loaded on first use. */
export async function createCodexProvider(
  dependencies: TransportDependencies,
  credential: CodexCredential,
  log: DiagnosticLogger | undefined = diagnosticLog
): Promise<RealtimeProvider> {
  if (dependencies.createProvider) return dependencies.createProvider(credential);
  const {CodexLiveProvider} = await import('@amphionlive/provider-codex');
  return new CodexLiveProvider({...credential, log});
}
