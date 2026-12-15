/** DSH composer voice entry, keyboard controls and trajectory integration.
 * Desktop presentation is owned exclusively by desktop/.
 */
import {createElement, type ReactElement} from 'react';
import {en, NS, zh} from './locales.js';
import {MicButton, type NativePlaceholderState} from './MicButton.js';
import {AmphionLiveSettingsSection} from './SettingsSection.js';
import {AmphionLiveClientVoice} from './data.js';
import {amphionLiveTrajectoryDefinition} from './trajectory.js';
import {installVoiceStyles} from './styles.js';
import {installPushToTalk} from './push-to-talk.js';
import {installComposerInput, type ComposerService} from './composer-input.js';
import {installVoiceShortcuts} from './voice-shortcuts.js';
import {LIVE_NOTE_COMMAND} from '../notes.js';
import {LIVE_EXPORT_COMMAND} from '../export-log-protocol.js';
import {amphionLiveVoiceClientContribution} from '../voice-protocol.js';
import type {SessionsService, VoiceClientDeps} from './contracts.js';

export const name = 'amphionlive-dsh';

export const inject = [
  'slots',
  'locale',
  'remote',
  'remote.commands',
  'typert',
  'sessions',
  'uiWorkspace',
  'uiConversation',
  'conversation',
];

interface ClientContext {
  effect(dispose: () => unknown, name?: string): void;
  get(name: string): unknown;
  locale: {register(ns: string, dicts: {en: unknown; zh: unknown}): () => void};
  slots: {
    inject(name: string, register: () => (() => void) | Iterable<() => void>): void;
    register(spec: Record<string, unknown>, component: unknown): () => void;
  };
  sessions?: SessionsService;
  conversation: ComposerService;
  uiConversation: {
    events: {register(definition: typeof amphionLiveTrajectoryDefinition): () => void};
  };
  remote: {
    $mount(contribution: unknown): Promise<() => Promise<void>>;
  } & VoiceClientDeps['remote'];
}

/** Renders nothing: /live and /live-note rows stay out of the main conversation. */
function AmphionLiveHiddenCommand(): ReactElement | null {
  return null;
}

/** 16px microphone glyph for DSH Settings navigation (`settings.section.icon`). */
function AmphionLiveSettingsIcon(): ReactElement {
  return createElement(
    'svg',
    {
      width: 16,
      height: 16,
      viewBox: '0 0 24 24',
      fill: 'none',
      'aria-hidden': true,
    },
    createElement('rect', {
      x: 9,
      y: 2,
      width: 6,
      height: 12,
      rx: 3,
      stroke: 'currentColor',
      strokeWidth: 2,
    }),
    createElement('path', {
      d: 'M5 10a7 7 0 0 0 14 0M12 17v4',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
    })
  );
}

/** Inline noninteractive placeholder for DSH 0.3's `conversation.input.placeholder` chain slot. */
function VoiceComposerPlaceholder({
  t,
}: {
  t: (key: string, params?: Record<string, unknown>) => string;
}): string {
  return t('composer.voicePlaceholder');
}

function createNativePlaceholderSlot(): NativePlaceholderState & {set(active: boolean): void} {
  let active = false;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => active,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: boolean) {
      if (active === next) return;
      active = next;
      for (const listener of listeners) listener();
    },
  };
}

export async function apply(ctx: unknown): Promise<void> {
  const client = ctx as ClientContext;
  client.effect(() => client.locale.register(NS, {en, zh}), 'amphionlive: dictionaries');

  const unmount = await client.remote.$mount(amphionLiveVoiceClientContribution);
  client.effect(() => unmount, 'amphionlive: remote.livecodeVoice');

  const commands = client.get('remote.commands') as VoiceClientDeps['remote']['commands'];
  const livecodeVoice = client.get(
    'remote.livecodeVoice'
  ) as VoiceClientDeps['remote']['livecodeVoice'];
  const voice = new AmphionLiveClientVoice({
    sessions: client.get('sessions') as SessionsService | undefined,
    uiWorkspace: client.get('uiWorkspace') as {openSession(target: string): void} | undefined,
    remote: {
      commands,
      livecodeVoice,
      $stream: options => client.remote.$stream(options),
    },
  });
  client.effect(
    () => () => {
      void voice.dispose();
    },
    'amphionlive: voice data'
  );

  if (livecodeVoice) {
    client.effect(
      () => installComposerInput(client.conversation, voice, livecodeVoice),
      'amphionlive: composer text'
    );
  }

  client.effect(
    () => client.uiConversation.events.register(amphionLiveTrajectoryDefinition),
    'amphionlive: trajectory notes'
  );

  if (typeof document !== 'undefined') {
    client.effect(() => installVoiceStyles(document), 'amphionlive: styles');
    client.effect(() => installPushToTalk(voice, document, window), 'amphionlive: push to talk');
    client.effect(() => installVoiceShortcuts(voice, document), 'amphionlive: voice shortcuts');
  }

  const nativePlaceholderSlot = createNativePlaceholderSlot();

  // DSH 0.3 declares `conversation.input.placeholder` as a session-scoped inline chain slot.
  // Chain selectors are pure and only re-run on registration changes, so we sync registration
  // with the active voice session and disable the legacy DOM fallback while this slot exists.
  client.slots.inject('conversation.input.placeholder', () => {
    nativePlaceholderSlot.set(true);
    let activeSessionId: string | null = null;
    let disposeEntry: (() => void) | null = null;
    const sync = () => {
      const snap = voice.source.getSnapshot();
      const state = snap.session;
      const view = state?.view;
      const nextSessionId =
        snap.available &&
        state?.phase === 'ready' &&
        view?.lifecycle === 'on' &&
        view.activeSessionId
          ? view.activeSessionId
          : null;
      if (nextSessionId === activeSessionId) return;
      disposeEntry?.();
      disposeEntry = null;
      activeSessionId = nextSessionId;
      if (nextSessionId !== null) {
        const targetSessionId = nextSessionId;
        disposeEntry = client.slots.register(
          {
            name: 'conversation.input.placeholder',
            locale: NS,
            select: (owner: {sessionId?: string}) =>
              owner?.sessionId === targetSessionId ? targetSessionId : null,
          },
          VoiceComposerPlaceholder
        );
      }
    };
    sync();
    const unsubscribe = voice.source.subscribe(sync);
    return () => {
      unsubscribe();
      disposeEntry?.();
      disposeEntry = null;
      activeSessionId = null;
      nativePlaceholderSlot.set(false);
    };
  });

  client.slots.inject('conversation.input.activity', () =>
    client.slots.register(
      {
        name: 'conversation.input.activity',
        // Retained for DSH 0.2 where this slot was `kind: 'list'`; DSH 0.3 changed it to
        // `kind: 'single'`, where `priority: -10` cleanly shadows the official voice-input
        // bundle (priority 0) instead of throwing on a same-priority collision.
        id: 'amphionlive-mic',
        priority: -10,
        locale: NS,
        inject: (sessionId: string) => ({
          sessionId,
          hooks: {voice: voice.source},
          controls: voice.controls,
          nativePlaceholderSlot,
        }),
      },
      MicButton
    )
  );

  client.slots.inject('conversation.chat.commandview', function* () {
    yield client.slots.register(
      {name: 'conversation.chat.commandview', key: 'live', locale: NS},
      AmphionLiveHiddenCommand
    );
    yield client.slots.register(
      {name: 'conversation.chat.commandview', key: LIVE_NOTE_COMMAND, locale: NS},
      AmphionLiveHiddenCommand
    );
    yield client.slots.register(
      {name: 'conversation.chat.commandview', key: LIVE_EXPORT_COMMAND, locale: NS},
      AmphionLiveHiddenCommand
    );
  });

  if (livecodeVoice) {
    client.slots.inject('settings.section', () =>
      client.slots.register(
        {
          name: 'settings.section',
          id: 'amphionlive',
          order: 65,
          label: 'AmphionLive',
          locale: NS,
          inject: () => ({remote: livecodeVoice}),
        },
        AmphionLiveSettingsSection
      )
    );
    client.slots.inject('settings.section.icon', () =>
      client.slots.register(
        {
          name: 'settings.section.icon',
          id: 'amphionlive',
          locale: NS,
        },
        AmphionLiveSettingsIcon
      )
    );
  }
}
