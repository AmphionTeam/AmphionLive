/**
 * AmphionLive's research side, kept apart from the product plugins: recording a
 * voice session as a dataset, the session export and fine-tuning formats, and the
 * voice model's log. The plugins load it only for `/live record` and `/live export`.
 */
export {
  DATASET_SAMPLE_RATE,
  buildSession,
  seededRandom,
  sessionDuration,
  splicePcm,
} from './dataset.js';
export type {
  DatasetEvent,
  DatasetSession,
  HarnessLogRef,
  HarnessName,
  RecordedContext,
  RecordedDelegation,
  RecordedTurn,
  RecordingRef,
  SessionMode,
  SessionOptions,
  SourceRef,
  Span,
} from './dataset.js';
export {buildLiveTurns, buildVoiceMessages, detectSpeech, groupTurns} from './live-dataset.js';
export type {LiveTimeline, SpeechOptions, VoiceMessage} from './live-dataset.js';
export {writeDatasetSession, writeRecordingTracks} from './writer.js';
export type {RecordingTracks} from './writer.js';
export {LiveRecording} from './live-recording.js';
export type {
  RecordedNotice,
  RecordedToolCall,
  RecordingAudio,
  RecordingSession,
} from './live-recording.js';
export {DelegationTracker} from './delegation-tracker.js';
export type {SubmittedEvent} from './delegation-tracker.js';
export * from './export-format.js';
export {withVoiceLog} from './voice-log.js';
export type {VoiceLogItem} from './voice-log.js';
