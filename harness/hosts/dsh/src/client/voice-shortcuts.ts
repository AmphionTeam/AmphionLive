import type {AmphionLiveClientVoice} from './data.js';

/** Whether Ctrl+C copies here: not on macOS (Cmd+C), and only with text selected in the page or a field. */
function copies(doc: Document): boolean {
  if (/Mac/i.test(doc.defaultView?.navigator.platform ?? '')) return false;
  const field = doc.activeElement as {selectionStart?: unknown; selectionEnd?: unknown} | null;
  if (typeof field?.selectionStart === 'number' && field.selectionStart !== field.selectionEnd)
    return true;
  return (doc.getSelection()?.toString() ?? '') !== '';
}

export function installVoiceShortcuts(voice: AmphionLiveClientVoice, doc: Document): () => void {
  const keydown = (event: KeyboardEvent) => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    const {session, sessionId} = voice.source.getSnapshot();
    const view = session?.view;
    if (session?.phase !== 'ready' || !view || view.activeSessionId !== sessionId) return;

    const hangup = !event.shiftKey && event.key.toLowerCase() === 'c';
    const mute = event.shiftKey && event.code === 'KeyM';
    // Outside macOS, Ctrl+C with text selected is DSH's Copy; it copies, voice stays on.
    if (hangup && copies(doc)) return;
    if (
      !(hangup && (view.lifecycle === 'on' || view.lifecycle === 'connecting')) &&
      !(mute && view.lifecycle === 'on')
    )
      return;

    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (hangup) void voice.controls.stop();
    else void voice.controls.setMuted(!view.status?.muted);
  };
  doc.addEventListener('keydown', keydown, true);
  return () => doc.removeEventListener('keydown', keydown, true);
}
