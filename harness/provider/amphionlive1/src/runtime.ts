import type {Delivery, FrontendNotice} from '@amphionlive/core';
import {
  PROGRESS_GAP_MS,
  RESULT_FAILED_EVENT,
  RESULT_STOPPED_EVENT,
  UNIT_MS,
  USER_TYPING_MESSAGE,
  activityText,
  progressEvent,
  resultDoneEvent,
  userImageMessage,
  userTextMessage,
  userTextSummaryMessage,
} from './contract.js';

/** The model hears 16 kHz mono 16-bit PCM. */
export const INPUT_SAMPLE_RATE = 16_000;
const UNIT_BYTES = (INPUT_SAMPLE_RATE * 2 * UNIT_MS) / 1000;
const VAD_FRAME_BYTES = (INPUT_SAMPLE_RATE * 2) / 50;
/** Speech louder than this (RMS of full scale) counts as the user talking. */
const VAD_THRESHOLD = 0.02;
/** The user is still talking this long after the last loud frame. */
const VAD_HANGOVER_MS = 800;

// A final result followed commentary by up to 3.1 s in #158. Give ordinary
// progress that chance to settle, even across one-second input boundaries.
const PROGRESS_SETTLE_MS = 3200;
// Limit how long an already audible progress reply can hold a successful
// result if playback feedback is slow or missing. Microphone input never waits.
const RESULT_WAIT_MS = 3000;

/**
 * Not in the training data yet: the runtime's only message while an approval
 * waits on screen, so the model knows why the work paused.
 */
export const APPROVAL_PENDING_TEXT = 'Waiting for you to confirm on screen:';

/** What may reach the model with one second of microphone audio, in the order it reads it. */
export interface InputUnit {
  /** What the user typed or sent this second, as the model reads it. */
  userText: string[];
  /** Backend events, each sent as a `tool` message. */
  events: string[];
}

export interface AmphionLiveRuntimeOptions {
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * What the AmphionLive-1.0 model hears besides the microphone, and when. It words notices in the
 * trained event format, releases them with the second of audio they fall in, holds backend
 * events while the user talks, and paces progress, as the training data does. It opens no
 * connection.
 */
export class AmphionLiveRuntime {
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private pcm = Buffer.alloc(0);
  private userText: string[] = [];
  /** Events that wait on nothing, such as a paste summary. */
  private immediate: string[] = [];
  /** At most one progress event waits; a newer one replaces it. */
  private pendingProgress?: {event: string; readyAt?: number};
  private sentProgress?: {
    at: number;
    started: boolean;
    audibleAt?: number;
    resultDeadline?: number;
  };
  private lastUpdate?: string;
  private replyOpen = false;
  private pendingResults: string[] = [];
  private lastProgressAt = -Infinity;
  private lastVoiceAt = -Infinity;
  private vadCarry = Buffer.alloc(0);

  constructor(options: AmphionLiveRuntimeOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  /** Words a notice for the model and queues it for the next unit that may carry it. */
  deliver(notice: FrontendNotice): Delivery {
    const queued = (text: string, spoken = true): Delivery => ({
      spoken,
      context: [{channel: spoken ? 'speakable' : 'commentary', text}],
    });
    if (notice.type === 'user.text' || notice.type === 'user.image') this.newRequest();
    switch (notice.type) {
      case 'user.text': {
        const text = userTextMessage(notice.n, notice.text);
        this.userText.push(text);
        return queued(text, false);
      }
      case 'user.image': {
        // The model reads the reference; the picture itself does not reach it.
        const text = userImageMessage(notice.n);
        this.userText.push(text);
        return queued(text, false);
      }
      case 'user.typing':
        this.userText.push(USER_TYPING_MESSAGE);
        return queued(USER_TYPING_MESSAGE, false);
      case 'user.text.summary': {
        const event = userTextSummaryMessage(notice.n, notice.summary);
        this.immediate.push(event);
        return queued(event, false);
      }
      case 'progress': {
        // A quiet step is described once; the data has no repeats.
        if (notice.activity?.repeat) return dropped();
        const text = notice.activity
          ? activityText(notice.activity.tool, notice.activity.seconds)
          : notice.text;
        const event = progressEvent(text);
        // Repeating a note must not postpone it indefinitely.
        if (event === this.pendingProgress?.event) return dropped();
        if (event === this.lastUpdate) {
          if (this.pendingProgress?.readyAt !== undefined) this.pendingProgress = undefined;
          return dropped();
        }
        return this.progress(event, this.now() + PROGRESS_SETTLE_MS);
      }
      case 'agent.message':
        // The data has no agent-initiated event: every result follows the model's own
        // delegate and progress runs inside one. Until it does, the host shows these.
        return dropped();
      case 'replied':
        // An earlier request was answered and work goes on: progress, as the data has it.
        return this.progress(progressEvent(notice.text));
      case 'approval':
        return notice.approval
          ? this.progress(progressEvent(`${APPROVAL_PENDING_TEXT} ${notice.approval.title}`))
          : dropped();
      case 'result':
        return this.result(
          notice.outcome === 'done'
            ? resultDoneEvent(notice.text)
            : notice.outcome === 'failed'
              ? RESULT_FAILED_EVENT
              : RESULT_STOPPED_EVENT,
          notice.outcome === 'done'
        );
      case 'rejected':
        // Nothing reached the agent, so the request failed; the rest is the runtime's own business.
        return notice.reason === 'empty' || notice.reason === 'undeliverable'
          ? this.result(RESULT_FAILED_EVENT)
          : dropped();
      default:
        // Receipts, tool narration, commands and voice approvals are not inputs it trained on.
        return dropped();
    }
  }

  /**
   * Captured microphone audio (16 kHz mono PCM16). Returns one unit for each second it
   * completes, carrying whatever input may go out with it.
   */
  addAudio(pcm: Buffer): InputUnit[] {
    this.observeVoice(pcm);
    this.pcm = Buffer.concat([this.pcm, pcm]);
    const units: InputUnit[] = [];
    while (this.pcm.length >= UNIT_BYTES) {
      units.push(this.unit());
      this.pcm = this.pcm.subarray(UNIT_BYTES);
    }
    return units;
  }

  /** The user is heard talking; backend events wait until they stop. */
  get userSpeaking(): boolean {
    return this.now() - this.lastVoiceAt < VAD_HANGOVER_MS;
  }

  /** A new request or steer invalidates commentary about the previous instruction. */
  newRequest(): void {
    if (this.pendingProgress?.readyAt !== undefined) this.pendingProgress = undefined;
    this.endProgress();
  }

  /** Only the next reply after a dispatched update can be its spoken progress. */
  replyStarted(): void {
    this.replyOpen = true;
    const progress = this.sentProgress;
    if (!progress) return;
    if (progress.started || this.now() - progress.at >= PROGRESS_GAP_MS) this.endProgress();
    else progress.started = true;
  }

  /** The sidecar may still be playing a greeting or an earlier protected ending. */
  replyAudio(pcm: Buffer, delayMs: number, rate: number): void {
    const progress = this.sentProgress;
    if (!progress?.started || progress.audibleAt !== undefined) return;
    const first = pcm.findIndex(byte => byte !== 0);
    if (first >= 0)
      progress.audibleAt = this.now() + delayMs + (Math.floor(first / 2) * 1000) / rate;
  }

  replyEnded(completed: boolean): void {
    this.replyOpen = false;
    const played = this.sentProgress?.audibleAt;
    if (completed && played !== undefined && played <= this.now()) this.sentProgress = undefined;
    else this.endProgress();
  }

  private endProgress(): void {
    this.sentProgress = undefined;
    this.lastUpdate = undefined;
  }

  private progress(event: string, readyAt?: number): Delivery {
    this.pendingProgress = {event, readyAt};
    return {spoken: true, context: [{channel: 'speakable', text: event}]};
  }

  /** Always retain the final outcome, even if an earlier update looked identical. */
  private result(event: string, success = false): Delivery {
    this.pendingProgress = undefined;
    if (success && this.sentProgress && !this.pendingResults.length) {
      this.sentProgress.resultDeadline = this.now() + RESULT_WAIT_MS;
    } else {
      this.endProgress();
    }
    this.pendingResults.push(event);
    return {spoken: true, context: [{channel: 'speakable', text: event}]};
  }

  private unit(): InputUnit {
    const events = [...this.immediate];
    this.immediate = [];
    // Progress and results wait while the user talks, as in every training session.
    if (!this.userSpeaking) {
      const now = this.now();
      // Speech can start after a result arrives but before this batch goes out.
      const {audibleAt, resultDeadline} = this.sentProgress ?? {};
      const playing = audibleAt !== undefined && audibleAt <= now;
      if (
        this.pendingResults.length &&
        (!playing || resultDeadline === undefined || now >= resultDeadline)
      ) {
        events.push(...this.pendingResults);
        this.pendingResults = [];
        this.endProgress();
      }
      const note = this.pendingProgress;
      if (
        note &&
        now - this.lastProgressAt >= PROGRESS_GAP_MS &&
        (note.readyAt === undefined ||
          (!this.replyOpen && events.length === 0 && now >= note.readyAt))
      ) {
        events.push(note.event);
        this.pendingProgress = undefined;
        this.lastProgressAt = now;
        if (note.readyAt !== undefined) {
          this.sentProgress = {at: now, started: false};
          this.lastUpdate = note.event;
        }
      }
    }
    const unit: InputUnit = {userText: this.userText, events};
    this.userText = [];
    return unit;
  }

  /** A plain energy detector over 20 ms frames; enough to know when to hold events. */
  private observeVoice(pcm: Buffer): void {
    let data = Buffer.concat([this.vadCarry, pcm]);
    while (data.length >= VAD_FRAME_BYTES) {
      const frame = data.subarray(0, VAD_FRAME_BYTES);
      data = data.subarray(VAD_FRAME_BYTES);
      let sum = 0;
      for (let offset = 0; offset < frame.length; offset += 2) {
        const sample = frame.readInt16LE(offset) / 32768;
        sum += sample * sample;
      }
      if (Math.sqrt(sum / (frame.length / 2)) >= VAD_THRESHOLD) {
        this.lastVoiceAt = this.now();
        this.endProgress();
      }
    }
    this.vadCarry = Buffer.from(data);
  }
}

function dropped(): Delivery {
  return {spoken: false, context: []};
}
