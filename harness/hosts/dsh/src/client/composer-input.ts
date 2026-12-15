import type {VoiceRemote} from './contracts.js';
import type {AmphionLiveClientVoice} from './data.js';

export interface ComposerService {
  sendSession(
    session: {sessionId: string},
    text: string,
    attachments: readonly string[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    accept?: () => void
  ): Promise<{kind: 'success' | 'error'; text?: string}>;
}

/** DSH 0.2/0.3 sends both Enter and the send button through this method, after resolving editor references. */
export function installComposerInput(
  composer: ComposerService,
  voice: AmphionLiveClientVoice,
  remote: VoiceRemote
): () => void {
  const previous = Object.getOwnPropertyDescriptor(composer, 'sendSession');
  const send = composer.sendSession;
  let installed = true;
  const route: ComposerService['sendSession'] = async function (
    this: ComposerService,
    session,
    text,
    attachments,
    mode,
    signal,
    accept
  ) {
    const state = voice.source.getSnapshot().session;
    const view = state?.view;
    if (
      installed &&
      state?.phase === 'ready' &&
      view?.acceptsText &&
      view.lifecycle === 'on' &&
      view.activeSessionId === session.sessionId &&
      view.voiceSessionId &&
      attachments.length === 0 &&
      text.trim() &&
      !text.trimStart().startsWith('/')
    ) {
      signal?.throwIfAborted();
      const reply = await remote.input(session.sessionId, {
        voiceSessionId: view.voiceSessionId,
        text,
      });
      // An unknown delivery outcome must not start a second run. DSH restores a failed draft.
      if (!reply.ok) throw new Error(reply.error.message);
      if (reply.value) {
        // DSH 0.3 settles the composer draft inside acceptance before echo renders.
        accept?.();
        return {kind: 'success'};
      }
      signal?.throwIfAborted();
    }
    return accept === undefined
      ? send.call(this, session, text, attachments, mode, signal)
      : send.call(this, session, text, attachments, mode, signal, accept);
  };
  composer.sendSession = route;
  return () => {
    installed = false;
    // Cordis wraps methods on read. Inspect the installed value for ownership on teardown.
    if (Object.getOwnPropertyDescriptor(composer, 'sendSession')?.value !== route) return;
    if (previous) Object.defineProperty(composer, 'sendSession', previous);
    else Reflect.deleteProperty(composer, 'sendSession');
  };
}
