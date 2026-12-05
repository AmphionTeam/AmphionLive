/** DSH composer voice entry, keyboard controls and trajectory integration.
 * Desktop presentation is owned exclusively by desktop/.
 */
import type {ReactElement} from 'react';
import {en, NS, zh} from './locales.js';
import {MicButton} from './MicButton.js';
import {LivecodeClientVoice} from './data.js';
import {livecodeTrajectoryDefinition} from './trajectory.js';
import {installVoiceStyles} from './styles.js';
import {installPushToTalk} from './push-to-talk.js';
import {installComposerInput, type ComposerService} from './composer-input.js';
import {installVoiceShortcuts} from './voice-shortcuts.js';
import {LIVE_NOTE_COMMAND} from '../notes.js';
import {LIVE_EXPORT_COMMAND} from '../export-log-protocol.js';
import {livecodeVoiceClientContribution} from '../voice-protocol.js';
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
    events: {register(definition: typeof livecodeTrajectoryDefinition): () => void};
  };
  remote: {
    $mount(contribution: unknown): Promise<() => Promise<void>>;
  } & VoiceClientDeps['remote'];
}

/** Renders nothing: /live and /live-note rows stay out of the main conversation. */
function LivecodeHiddenCommand(): ReactElement | null {
  return null;
}

export async function apply(ctx: unknown): Promise<void> {
  const client = ctx as ClientContext;
  client.effect(() => client.locale.register(NS, {en, zh}), 'livecode: dictionaries');

  const unmount = await client.remote.$mount(livecodeVoiceClientContribution);
  client.effect(() => unmount, 'livecode: remote.livecodeVoice');

  const commands = client.get('remote.commands') as VoiceClientDeps['remote']['commands'];
  const livecodeVoice = client.get(
    'remote.livecodeVoice'
  ) as VoiceClientDeps['remote']['livecodeVoice'];
  const voice = new LivecodeClientVoice({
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
    'livecode: voice data'
  );

  if (livecodeVoice) {
    client.effect(
      () => installComposerInput(client.conversation, voice, livecodeVoice),
      'livecode: composer text'
    );
  }

  client.effect(
    () => client.uiConversation.events.register(livecodeTrajectoryDefinition),
    'livecode: trajectory notes'
  );

  if (typeof document !== 'undefined') {
    client.effect(() => installVoiceStyles(document), 'livecode: styles');
    client.effect(() => installPushToTalk(voice, document, window), 'livecode: push to talk');
    client.effect(() => installVoiceShortcuts(voice, document), 'livecode: voice shortcuts');
  }

  client.slots.inject('conversation.input.activity', () =>
    client.slots.register(
      {
        name: 'conversation.input.activity',
        id: 'livecode-mic',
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
      LivecodeHiddenCommand
    );
    yield client.slots.register(
      {name: 'conversation.chat.commandview', key: LIVE_NOTE_COMMAND, locale: NS},
      LivecodeHiddenCommand
    );
    yield client.slots.register(
      {name: 'conversation.chat.commandview', key: LIVE_EXPORT_COMMAND, locale: NS},
      LivecodeHiddenCommand
    );
  });
}
