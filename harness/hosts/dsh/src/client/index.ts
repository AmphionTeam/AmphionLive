/** DSH composer voice entry, keyboard controls and trajectory integration.
 * Desktop presentation is owned exclusively by desktop/.
 */
import type {ReactElement} from 'react';
import {en, NS, zh} from './locales.js';
import {MicButton} from './MicButton.js';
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

  client.slots.inject('conversation.input.activity', () =>
    client.slots.register(
      {
        name: 'conversation.input.activity',
        id: 'amphionlive-mic',
        locale: NS,
        inject: (sessionId: string) => ({
          sessionId,
          hooks: {voice: voice.source},
          controls: voice.controls,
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
}
