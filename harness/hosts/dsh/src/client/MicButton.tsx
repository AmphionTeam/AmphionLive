/**
 * The conversation composer microphone button. It reads the shared voice
 * channel (one stream for composer and window) through the `voice` hook and
 * runs explicit /live commands: a tap starts voice with an open microphone and the
 * next tap stops it (push-to-talk is only for /live ptt on). A command is only
 * treated as accepted when the invocation envelope and the result kind both say
 * success. There is no toggle fallback; a failed attempt keeps its action so the
 * button stays retryable.
 */
import {useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement} from 'react';
import {showComposerPlaceholder} from './composer-placeholder.js';
import type {AmphionLiveClientVoice, VoiceClientSnapshot} from './data.js';
import {pushToTalkHint} from './push-to-talk.js';

export type VoiceControls = Pick<
  AmphionLiveClientVoice['controls'],
  'start' | 'stop' | 'setTalkMode' | 'returnToOwner'
>;

export interface NativePlaceholderState {
  getSnapshot(): boolean;
  subscribe(listener: () => void): () => void;
}

const NO_NATIVE_PLACEHOLDER: NativePlaceholderState = {
  getSnapshot: () => false,
  subscribe: () => () => {},
};

export interface MicButtonProps {
  /** Composer's session, injected by the session-scoped slot. */
  sessionId?: string;
  /** Owner prop from the input bar: composer is locked while submitting. */
  locked?: boolean;
  /**
   * DSH 0.3 activity expansion callback: setting true hides toolbar controls and the context meter.
   * MicButton stays compact (the voice window/pet owns its own surface), so it never expands.
   */
  onActiveChange?: (active: boolean) => void;
  /** Signals that DSH 0.3's native `conversation.input.placeholder` slot is active. */
  nativePlaceholderSlot?: NativePlaceholderState;
  useVoice?: <T>(selector: (snapshot: VoiceClientSnapshot) => T) => T;
  controls?: VoiceControls;
  t: (key: string, params?: Record<string, unknown>) => string;
}

export function MicButton({
  sessionId,
  locked,
  nativePlaceholderSlot,
  useVoice,
  controls,
  t,
}: MicButtonProps): ReactElement | null {
  const [busy, setBusy] = useState(false);
  // The failure is shown until voice changes state, with its reason in the tooltip.
  const [failure, setFailure] = useState<{reason: string; lifecycle: string} | null>(null);
  const snapshot = useVoice?.(current => current);
  const placeholderSource = nativePlaceholderSlot ?? NO_NATIVE_PLACEHOLDER;
  const usesNativePlaceholder = useSyncExternalStore(
    placeholderSource.subscribe,
    placeholderSource.getSnapshot,
    placeholderSource.getSnapshot
  );
  const button = useRef<HTMLButtonElement>(null);
  const view = snapshot?.session?.view ?? null;
  const stateKnown = snapshot?.session?.phase === 'ready';
  const placeholder =
    !usesNativePlaceholder &&
    snapshot?.available &&
    controls &&
    !locked &&
    stateKnown &&
    view?.lifecycle === 'on' &&
    view.activeSessionId === sessionId
      ? t('composer.voicePlaceholder')
      : undefined;
  useLayoutEffect(() => {
    if (!button.current || !placeholder) return undefined;
    return showComposerPlaceholder(button.current, placeholder);
  }, [placeholder, sessionId]);

  if (snapshot === undefined || controls === undefined || !snapshot.available) return null;

  const lifecycle = view?.lifecycle ?? 'off';
  const live = lifecycle === 'on' || lifecycle === 'connecting' || lifecycle === 'stopping';
  const elsewhere =
    view !== null &&
    view.activeSessionId !== null &&
    sessionId !== undefined &&
    view.activeSessionId !== sessionId;
  const pushMode = stateKnown && view?.talkMode === 'push';

  const run = (work: () => Promise<string | null>) => {
    setBusy(true);
    setFailure(null);
    const failed = (reason: string) => setFailure({reason, lifecycle});
    void work()
      .then(error => {
        if (error !== null) failed(error);
      })
      .catch(error => failed(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  };

  let title: string;
  let tone: 'off' | 'on' | 'push' | 'error' | 'elsewhere' | 'busy';
  let action: (() => void) | null;
  if (elsewhere) {
    title = t('mic.elsewhere');
    tone = 'elsewhere';
    action = () => controls.returnToOwner();
  } else if (!stateKnown) {
    title = t('mic.syncing');
    tone = 'busy';
    action = null;
  } else if (lifecycle === 'off') {
    title = t('mic.start');
    tone = 'off';
    // A tap means an open microphone, even after /live ptt on.
    action = () =>
      run(async () => (pushMode ? await controls.setTalkMode('open') : null) ?? controls.start());
  } else if (lifecycle === 'connecting') {
    title = t('mic.cancelStart');
    tone = 'on';
    action = () => run(controls.stop);
  } else if (lifecycle === 'stopping') {
    title = t('mic.stopping');
    tone = 'on';
    action = null;
  } else {
    title = t('mic.stop');
    tone = pushMode ? 'push' : 'on';
    action = () => run(controls.stop);
  }

  const reason =
    failure !== null && failure.lifecycle === lifecycle
      ? failure.reason
      : snapshot.controlError ?? null;
  if (reason !== null && !elsewhere) {
    title = `${t('mic.error')}: ${reason}`;
    tone = 'error';
  }
  // A slow connection stays cancellable while its start command is still running.
  const cancellable = stateKnown && lifecycle === 'connecting';
  const muted = !elsewhere && lifecycle === 'on' && view?.status?.muted === true;
  if (muted) title = `${title} · ${t('status.muted')}`;
  const hint = pushToTalkHint(snapshot, t);

  return (
    <button
      ref={button}
      type="button"
      className={`amphionlive-mic amphionlive-mic-${tone}`}
      data-live={live || undefined}
      disabled={
        locked === true || action === null || (!cancellable && (busy || snapshot.controlPending))
      }
      title={hint === null ? title : `${title} · ${hint}`}
      aria-label={title}
      onClick={action ?? undefined}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect
          x="9"
          y="2"
          width="6"
          height="12"
          rx="3"
          stroke="currentColor"
          strokeWidth="2"
          fill={
            live &&
            !muted &&
            (!pushMode || view?.status?.talk === 'held' || view?.status?.talk === 'turn')
              ? 'currentColor'
              : 'none'
          }
        />
        <path
          d="M5 10a7 7 0 0 0 14 0M12 17v4"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {muted && (
          <line
            x1="4"
            y1="3"
            x2="20"
            y2="21"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        )}
      </svg>
    </button>
  );
}
