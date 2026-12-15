/** The plugin-owned Remote for voice state, history and composer input. */
import {Service, type Context} from '@deepseek-ai/cordis';
import {bindTypertRemote} from '@deepseek-ai/dsh-typert-protocol';
import type {DshAgent} from './dsh-types.js';
import {foldAmphionLiveHistory} from './voice-history.js';
import {readSessionEvents} from './session-log.js';
import type {AmphionLiveVoiceRuntime} from './voice-runtime.js';
import {
  AMPHIONLIVE_VOICE_SERVICE,
  type AmphionLiveHistoryPage,
  type AmphionLiveHistoryRequest,
  type AmphionLiveVoiceFrame,
  type AmphionLiveTextInput,
} from './voice-protocol.js';

export class AmphionLiveVoiceService extends Service {
  readonly typertRemote;
  private readonly runtime: AmphionLiveVoiceRuntime;

  constructor(
    ctx: Context,
    runtime: AmphionLiveVoiceRuntime,
    private readonly opened?: (agent: DshAgent) => void,
    private readonly receiveInput?: (agent: DshAgent, input: AmphionLiveTextInput) => boolean
  ) {
    super(ctx, AMPHIONLIVE_VOICE_SERVICE);
    this.runtime = runtime;
    this.typertRemote = bindTypertRemote(this, AMPHIONLIVE_VOICE_SERVICE);
  }

  input(agent: DshAgent, input: AmphionLiveTextInput): boolean {
    return this.receiveInput?.(agent, input) ?? false;
  }

  async history(
    agent: DshAgent,
    request: AmphionLiveHistoryRequest
  ): Promise<AmphionLiveHistoryPage> {
    return foldAmphionLiveHistory(await readSessionEvents(agent.session), request);
  }

  async *watch(agent: DshAgent, signal: AbortSignal): AsyncIterable<AmphionLiveVoiceFrame> {
    // Watching is how the client opens a conversation: voice and the pet follow it. Neither
    // the pet's download nor a voice restart delays this stream.
    this.opened?.(agent);
    if (!signal.aborted) yield* this.runtime.watch(agent.session, signal);
  }
}
