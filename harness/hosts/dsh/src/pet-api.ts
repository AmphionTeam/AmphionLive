/** Public, framework-free API for a pet inside the DSH client service scope. */
import type {AmphionLiveVoiceFrame, AmphionLiveVoiceView} from './voice-protocol.js';

export type {AmphionLiveVoiceView} from './voice-protocol.js';
export const PET_API_VERSION = 1;

export interface PetVoice {
  readonly version: 1;
  readonly sessionId: string;
  start(): Promise<string | undefined>;
  stop(): Promise<string | undefined>;
  setTalkMode(mode: 'open' | 'push'): Promise<string | undefined>;
  setSurface(surface: 'builtin' | 'external'): Promise<string | undefined>;
  watch(): AsyncGenerator<AmphionLiveVoiceView>;
  dispose(): void;
}

export interface PetRemote {
  livecodeVoice: {
    watch(sessionId: string, signal: AbortSignal): AsyncIterable<AmphionLiveVoiceFrame>;
  };
  commands: {
    execute(
      sessionId: string,
      line: string,
      attachments: unknown[]
    ): Promise<{
      ok: boolean;
      value?: {result?: {kind: 'success' | 'error'; text?: string}};
      error?: {message?: string};
    }>;
  };
}

/**
 * Bind explicitly to one DSH session. No microphone, UI or pet mutation on creation.
 * Remote inputs have already passed the gateway's versioned wire schema validation.
 * An ended/resync stream is an error: reconnect explicitly, do not display stale state.
 */
export function createPetVoice(remote: PetRemote, sessionId: string): PetVoice {
  if (!sessionId.trim()) throw new Error('A DSH session ID is required');
  let disposed = false;
  let watching = false;
  const lifetime = new AbortController();
  function assertActive(): void {
    if (disposed) throw new Error('Pet voice binding is disposed');
  }
  async function command(line: string): Promise<string | undefined> {
    assertActive();
    const response = await remote.commands.execute(sessionId, line, []);
    if (!response.ok)
      throw new Error(response.error?.message ?? 'AmphionLive command transport failed');
    const result = response.value?.result;
    if (!result) throw new Error('Missing AmphionLive command result');
    if (result.kind !== 'success') throw new Error(result.text ?? 'AmphionLive command failed');
    return result.text;
  }
  return {
    version: PET_API_VERSION,
    sessionId,
    start: () => command('/live start-owned'),
    /** Stops/cancels only this binding's voice session; never another session's voice. */
    stop: () => command('/live stop-owned'),
    setTalkMode: (mode: 'open' | 'push') => {
      if (mode !== 'open' && mode !== 'push') throw new Error('Invalid talk mode');
      return command(mode === 'push' ? '/live ptt on' : '/live ptt off');
    },
    /** User-controlled presentation preference, independent of binding disposal. */
    setSurface: (surface: 'builtin' | 'external') => {
      if (surface !== 'builtin' && surface !== 'external') throw new Error('Invalid pet surface');
      return command(`/live surface ${surface}`);
    },
    async *watch(): AsyncGenerator<AmphionLiveVoiceView> {
      assertActive();
      if (watching) throw new Error('Pet voice binding already has a watcher');
      watching = true;
      const subscription = new AbortController();
      const abort = () => subscription.abort();
      lifetime.signal.addEventListener('abort', abort, {once: true});
      let epoch: string | undefined;
      let revision = -1;
      try {
        for await (const frame of remote.livecodeVoice.watch(sessionId, subscription.signal)) {
          if (disposed) return;
          if (frame.schemaVersion !== PET_API_VERSION)
            throw new Error('Unsupported AmphionLive wire version');
          if (frame.type === 'resync')
            throw new Error('AmphionLive resync required; reconnect the pet binding');
          if (frame.type === 'snapshot') {
            epoch = frame.hostEpoch;
            revision = frame.revision;
          } else if (frame.type === 'live') {
            if (epoch !== frame.hostEpoch || frame.revision <= revision)
              throw new Error('Invalid AmphionLive stream ordering; reconnect the pet binding');
            revision = frame.revision;
          } else continue;
          if (frame.view.selectedSessionId !== sessionId)
            throw new Error('AmphionLive session mismatch');
          yield frame.view;
        }
        if (!disposed) throw new Error('AmphionLive voice stream ended; reconnect the pet binding');
      } finally {
        subscription.abort();
        lifetime.signal.removeEventListener('abort', abort);
        watching = false;
      }
    },
    /** Releases subscriptions only. It does not stop voice, tasks or another pet. */
    dispose(): void {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
    },
  };
}
