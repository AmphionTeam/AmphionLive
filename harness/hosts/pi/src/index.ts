import {createLiveCodeExtension} from './extension.js';

export {PiHarnessAdapter} from './adapter.js';
export {extractAccountId} from '@amphionlive/core/codex-auth';
export {
  CONFIRMATION_ACKNOWLEDGED_PREFIX,
  CONFIRMATION_CANCELLED_EVENT,
  CONFIRMATION_RELEASED_PREFIX,
  CONFIRMATION_REQUESTED_EVENT,
  CONFIRMATION_RESOLVED_PREFIX,
  confirmationReply,
  parseConfirmationRequest,
  sameConfirmation,
} from './confirmation.js';
export type {
  ConfirmationDecision,
  ConfirmationRequest,
  ConfirmationResolution,
} from './confirmation.js';
export {listLiveCodeSessions, writeLiveCodeExport} from './export.js';
export type {
  FineTuneExport,
  FineTuneMessage,
  FineTuneSample,
  FineTuneTool,
  ListedLiveCodeSession,
  LiveCodeExport,
  RecordingInfo,
  TrainingAgentMessage,
  TrainingVoiceMessage,
} from './export.js';
export {createLiveCodeExtension, liveCompletions} from './extension.js';
export {TalkKey, pressedKey, talkKeyEvent, type KeyEvent} from './push-to-talk.js';
export {withVoiceLog, type VoiceLogItem} from './voice-log.js';
export type {LiveCodeExtensionDependencies} from './extension.js';

export default createLiveCodeExtension();
