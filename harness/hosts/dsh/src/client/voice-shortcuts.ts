import type {LivecodeClientVoice} from './data.js';

export function installVoiceShortcuts(voice: LivecodeClientVoice, doc: Document): () => void {
  const keydown = (event: KeyboardEvent) => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    const {session, sessionId} = voice.source.getSnapshot();
    const view = session?.view;
    if (session?.phase !== 'ready' || !view || view.activeSessionId !== sessionId) return;

    const hangup = !event.shiftKey && event.key.toLowerCase() === 'c';
    const mute = event.shiftKey && event.code === 'KeyM';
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
