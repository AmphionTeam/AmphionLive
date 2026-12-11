import type {AmphionLiveClientVoice, VoiceClientSnapshot} from './data.js';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** One host-configured key and status hint shared by all three entry points. */
export function pushToTalkHint(snapshot: VoiceClientSnapshot, t: Translate): string | null {
  const session = snapshot.session;
  const view = session?.view;
  if (
    session?.phase !== 'ready' ||
    view === null ||
    view === undefined ||
    view.talkMode !== 'push' ||
    view.lifecycle === 'stopping' ||
    (view.activeSessionId !== null && view.activeSessionId !== snapshot.sessionId)
  ) {
    return null;
  }
  const key = snapshot.pushToTalkHeld
    ? view.lifecycle === 'on'
      ? 'ptt.held'
      : 'ptt.opening'
    : view.status?.talk === 'turn'
      ? 'ptt.turn'
      : 'ptt.hint';
  return t(key, {key: view.pttKey});
}

/** Captures only the configured function key; ordinary typing and IME stay intact. */
export function installPushToTalk(
  voice: AmphionLiveClientVoice,
  doc: Document,
  win: Window
): () => void {
  let heldKey: string | null = null;
  const cancel = () => {
    heldKey = null;
    void voice.cancelPushToTalk();
  };
  // Selection/connection changes can cancel the data-layer operation without a
  // DOM event. Do not leave a stale physical-key latch that swallows a new key.
  const unsubscribe = voice.source.subscribe(() => {
    if (!voice.source.getSnapshot().pushToTalkHeld) heldKey = null;
  });
  const keydown = (event: KeyboardEvent) => {
    const key = voice.source.getSnapshot().session?.view?.pttKey;
    if (
      event.code !== key ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.isComposing ||
      doc.hidden
    )
      return;
    if (heldKey === null && !event.repeat && voice.beginPushToTalk()) heldKey = event.code;
    if (heldKey === event.code) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const keyup = (event: KeyboardEvent) => {
    if (heldKey !== null && event.code === heldKey) {
      event.preventDefault();
      event.stopPropagation();
      heldKey = null;
      void voice.endPushToTalk();
    }
  };
  // Leaving the window cancels only a key still held down: a tapped turn keeps
  // listening, since the user is no longer holding anything.
  const release = () => {
    if (heldKey !== null) cancel();
  };
  const visibility = () => {
    if (doc.hidden) release();
  };
  doc.addEventListener('keydown', keydown, true);
  doc.addEventListener('keyup', keyup, true);
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('blur', release);
  win.addEventListener('pagehide', release);
  return () => {
    doc.removeEventListener('keydown', keydown, true);
    doc.removeEventListener('keyup', keyup, true);
    doc.removeEventListener('visibilitychange', visibility);
    win.removeEventListener('blur', release);
    win.removeEventListener('pagehide', release);
    unsubscribe();
    cancel();
  };
}
