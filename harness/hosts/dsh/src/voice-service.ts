/** The plugin-owned readonly voice Remote service: watch streams realtime frames; history pages durable /live-note records. */
import {Service, type Context} from '@deepseek-ai/cordis';
import {bindTypertRemote} from '@deepseek-ai/dsh-typert-protocol';
import type {DshAgent} from './dsh-types.js';
import {foldLivecodeHistory} from './voice-history.js';
import type {LivecodeVoiceRuntime} from './voice-runtime.js';
import {
  LIVECODE_VOICE_SERVICE,
  type LivecodeHistoryPage,
  type LivecodeHistoryRequest,
  type LivecodeVoiceFrame,
} from './voice-protocol.js';

export class LivecodeVoiceService extends Service {
  readonly typertRemote;
  private readonly runtime: LivecodeVoiceRuntime;

  constructor(
    ctx: Context,
    runtime: LivecodeVoiceRuntime,
    private readonly opened?: (agent: DshAgent) => void
  ) {
    super(ctx, LIVECODE_VOICE_SERVICE);
    this.runtime = runtime;
    this.typertRemote = bindTypertRemote(this, LIVECODE_VOICE_SERVICE);
  }

  history(agent: DshAgent, request: LivecodeHistoryRequest): LivecodeHistoryPage {
    return foldLivecodeHistory(agent.session.snapshotEvents(), request);
  }

  async *watch(agent: DshAgent, signal: AbortSignal): AsyncIterable<LivecodeVoiceFrame> {
    // Watching is how the client opens a conversation: voice and the pet follow it. Neither
    // the pet's download nor a voice restart delays this stream.
    this.opened?.(agent);
    if (!signal.aborted) yield* this.runtime.watch(agent.session, signal);
  }
}
