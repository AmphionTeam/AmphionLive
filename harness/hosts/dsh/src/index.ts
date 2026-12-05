/**
 * amphionlive-dsh — DeepSeek Harness host plugin.
 *
 * Mounts AmphionLive voice into a dsh profile: a /live command controls the
 * session, agent work is driven through the public Agent handle, and voice
 * rows and status travel as /live-note command results — known log-only
 * session events that survive replay.
 */
import type {Context} from '@deepseek-ai/cordis';
import {LiveCodeController, type LiveCodeDshDependencies} from './controller.js';
import {liveCommand, liveNoteCommand} from './commands.js';
import {livecodeVoiceHostContribution} from './voice-protocol.js';
import {LivecodeVoiceRuntime} from './voice-runtime.js';
import {LivecodeVoiceService} from './voice-service.js';
import {liveExportLogCommand} from './export-log.js';

export const name = 'amphionlive-dsh';

export const inject = ['agents', 'sessions', 'commands', 'typert'];

/** Reserved for future voice/model overrides. */
export type Config = Record<string, never>;

export interface LiveCodePluginDependencies extends LiveCodeDshDependencies {
  createController?: (
    ctx: Context,
    dependencies: LiveCodeDshDependencies,
    runtime: LivecodeVoiceRuntime
  ) => LiveCodeController;
}

export function apply(ctx: Context): void {
  applyWith(ctx, {});
}

/** The plugin body with injectable transports for tests. */
export function applyWith(ctx: Context, dependencies: LiveCodePluginDependencies): void {
  const runtime = new LivecodeVoiceRuntime(ctx);
  const controller =
    dependencies.createController?.(ctx, dependencies, runtime) ??
    new LiveCodeController(ctx, dependencies, runtime);

  ctx.effect(() => {
    new LivecodeVoiceService(
      ctx,
      runtime,
      agent => controller.followConversation(agent),
      (agent, input) => controller.receiveInput(agent, input)
    );
    const unregisters = [
      ctx.commands.register(liveCommand(controller)),
      ctx.commands.register(liveNoteCommand()),
      ctx.commands.register(liveExportLogCommand()),
      ctx.typert.register(livecodeVoiceHostContribution),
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
  LivecodeHistoryPage,
  LivecodeHistoryRequest,
  LivecodeLiveFrame,
  LivecodeNoteFrame,
  LivecodeNoteRecord,
  LivecodeNoteWarning,
  LivecodeResyncFrame,
  LivecodeSnapshotFrame,
  LivecodeUiMode,
  LivecodeVoiceFrame,
  LivecodeVoiceFrameBase,
  LivecodeVoiceLifecycle,
  LivecodeVoiceView,
} from './voice-protocol.js';
export {readCodexCliCredential, extractAccountId} from '@amphionlive/core/codex-auth';
export {LiveCodeController} from './controller.js';
export type {LiveCodeDshDependencies} from './controller.js';
export {selectDevices} from './devices.js';
export {liveCommand, liveNoteCommand} from './commands.js';
export {
  LIVE_NOTE_COMMAND,
  LIVE_NOTE_LINE,
  approvalNote,
  decodeLivecodeNote,
  encodeLivecodeNote,
  exchangeNote,
  markNote,
  noticeNote,
  publishLivecodeNote,
  statusNote,
  transcriptNote,
} from './notes.js';
export type {
  LivecodeApprovalNote,
  LivecodeExchangeNote,
  LivecodeMarkNote,
  LivecodeNote,
  LivecodeNoticeNote,
  LivecodeStatusNote,
  LivecodeTranscriptNote,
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
