/**
 * amphionlive-dsh — DeepSeek Harness host plugin.
 *
 * Mounts AmphionLive voice into a dsh profile: a /live command controls the
 * session, agent work is driven through the public Agent handle, and voice
 * rows and status travel as /live-note command results — known log-only
 * session events that survive replay.
 */
import type {Context} from '@deepseek-ai/cordis';
import {AmphionLiveController, type AmphionLiveDshDependencies} from './controller.js';
import {liveCommand, liveNoteCommand} from './commands.js';
import {amphionLiveVoiceHostContribution} from './voice-protocol.js';
import {AmphionLiveVoiceRuntime} from './voice-runtime.js';
import {AmphionLiveVoiceService} from './voice-service.js';
import {liveExportLogCommand} from './export-log.js';

export const name = 'amphionlive-dsh';

export const inject = ['agents', 'sessions', 'commands', 'typert'];

/** Reserved for future voice/model overrides. */
export type Config = Record<string, never>;

export interface AmphionLivePluginDependencies extends AmphionLiveDshDependencies {
  createController?: (
    ctx: Context,
    dependencies: AmphionLiveDshDependencies,
    runtime: AmphionLiveVoiceRuntime
  ) => AmphionLiveController;
}

export function apply(ctx: Context): void {
  applyWith(ctx, {});
}

/** The plugin body with injectable transports for tests. */
export function applyWith(ctx: Context, dependencies: AmphionLivePluginDependencies): void {
  const runtime = new AmphionLiveVoiceRuntime(ctx);
  const controller =
    dependencies.createController?.(ctx, dependencies, runtime) ??
    new AmphionLiveController(ctx, dependencies, runtime);

  ctx.effect(() => {
    new AmphionLiveVoiceService(
      ctx,
      runtime,
      agent => controller.followConversation(agent),
      (agent, input) => controller.receiveInput(agent, input)
    );
    const unregisters = [
      ctx.commands.register(liveCommand(controller)),
      ctx.commands.register(liveNoteCommand()),
      ctx.commands.register(liveExportLogCommand()),
      ctx.typert.register(amphionLiveVoiceHostContribution),
    ];
    controller.installExportLogging();
    return async () => {
      await controller.dispose().catch(() => undefined);
      runtime.dispose();
      for (const unregister of unregisters) unregister();
    };
  });
}

export {DshHarnessAdapter, VOICE_AGENT_GUIDANCE} from './adapter.js';
export type {
  AmphionLiveHistoryPage,
  AmphionLiveHistoryRequest,
  AmphionLiveLiveFrame,
  AmphionLiveNoteFrame,
  AmphionLiveNoteRecord,
  AmphionLiveNoteWarning,
  AmphionLiveResyncFrame,
  AmphionLiveSnapshotFrame,
  AmphionLiveUiMode,
  AmphionLiveVoiceFrame,
  AmphionLiveVoiceFrameBase,
  AmphionLiveVoiceLifecycle,
  AmphionLiveVoiceView,
} from './voice-protocol.js';
export {readCodexCliCredential, extractAccountId} from '@amphionlive/core/codex-auth';
export {AmphionLiveController} from './controller.js';
export type {AmphionLiveDshDependencies} from './controller.js';
export {selectDevices} from './devices.js';
export {liveCommand, liveNoteCommand} from './commands.js';
export {
  LIVE_NOTE_COMMAND,
  LIVE_NOTE_LINE,
  approvalNote,
  decodeAmphionLiveNote,
  encodeAmphionLiveNote,
  exchangeNote,
  markNote,
  noticeNote,
  publishAmphionLiveNote,
  statusNote,
  transcriptNote,
} from './notes.js';
export type {
  AmphionLiveApprovalNote,
  AmphionLiveExchangeNote,
  AmphionLiveMarkNote,
  AmphionLiveNote,
  AmphionLiveNoticeNote,
  AmphionLiveStatusNote,
  AmphionLiveTranscriptNote,
} from './notes.js';
export type {
  DshAgent,
  DshAgentRegistry,
  DshAgentStatus,
  DshAnyEvent,
  DshApprovalOutcome,
  DshApprovalRequestEvent,
  DshAskAnswer,
  DshAskOption,
  DshAskQuestion,
  DshAskRequest,
  DshAssistantStreamFrame,
  DshAssistantStreamRecord,
  DshCommandDefinition,
  DshCommandDescriptor,
  DshCommandExecution,
  DshCommandInvocation,
  DshCommandResult,
  DshCommandRuntime,
  DshEventDataMap,
  DshInbox,
  DshSession,
  DshSessionEvent,
  DshSessionId,
  DshUserMessage,
  DshUserQuestions,
} from './dsh-types.js';
