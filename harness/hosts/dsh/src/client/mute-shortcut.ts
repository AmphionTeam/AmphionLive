import type {LivecodeClientVoice} from './data.js';

/**
 * **Ctrl+Shift+M** mutes or unmutes the microphone, as in Pi, while the DSH window has
 * focus and voice runs in the conversation on screen.
 */
export function installMuteShortcut(voice: LivecodeClientVoice, doc: Document): () => void {
  const keydown = (event: KeyboardEvent) => {
    if (
      event.code !== 'KeyM' ||
      !event.ctrlKey ||
      !event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.repeat ||
      event.isComposing
    )
      return;
    const snapshot = voice.source.getSnapshot();
    const view = snapshot.session?.view;
    if (view?.lifecycle !== 'on' || view.activeSessionId !== snapshot.sessionId) return;
    event.preventDefault();
    event.stopPropagation();
    void voice.controls.setMuted(!view.status?.muted);
  };
  doc.addEventListener('keydown', keydown, true);
  return () => doc.removeEventListener('keydown', keydown, true);
}
