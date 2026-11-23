import type {BackendEvent, TaskId} from './types.js';

/** A step that has said nothing this long is described aloud. */
export const ACTIVITY_FIRST_MS = 12_000;
/** ...and described again this often while it stays quiet. */
export const ACTIVITY_REPEAT_MS = 30_000;

const MAX_TARGET_CHARS = 80;
const TARGET_KEYS = [
  'path',
  'file_path',
  'filePath',
  'file',
  'command',
  'cmd',
  'pattern',
  'query',
  'url',
];
// Ends of sentences in Latin and CJK text.
const SENTENCE_END = /[.!?](?:["')\]]+)?(?=\s|$)|[。！？]/g;

export interface TaskReporterOptions {
  /** The task progress belongs to; undefined while none should be reported, such as during an interrupt. */
  task(): TaskId | undefined;
  /** Whether anyone listens; a quiet step is not described to nobody. */
  live(): boolean;
  emit(event: BackendEvent): void;
}

interface Step {
  describe: () => string;
  since: number;
  /** The tool running in this step; absent while the model itself is working. */
  tool?: string;
  toolCallId?: string;
  /** How many times this step was described already. */
  described: number;
}

/**
 * Turns what a host's agent is doing into the progress the core speaks: the
 * opening of streaming text, text written before a tool call or thinking, tool
 * activity, and a description of a step that runs quietly for a while. Every
 * host adapter feeds it its own events; the wording and pacing are the same
 * for all of them.
 */
export class TaskReporter {
  // Progress text of the streaming message that has not been sent yet.
  private pending = '';
  // The streaming message already sent a progress update.
  private sent = false;
  // The streaming message already sent its opening sentences.
  private openingSent = false;
  private step: Step | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: TaskReporterOptions) {}

  /** Whether the current message has been heard in part already. */
  get progressSent(): boolean {
    return this.sent;
  }

  /** A new message starts streaming; the model works until it says something. */
  messageStarted(describe: () => string = () => 'Waiting for the model'): void {
    this.reset();
    this.watch(describe);
  }

  /** Keep text until the host knows it belongs to a progress update. */
  bufferText(delta: string): void {
    this.pending += delta;
  }

  /** Streamed text; the opening two sentences are spoken once more text follows them. */
  textDelta(delta: string): void {
    this.bufferText(delta);
    if (this.openingSent) return;
    const boundary = openingBoundary(this.pending);
    if (boundary === undefined) return;
    this.openingSent = true;
    const opening = this.pending.slice(0, boundary).trim();
    this.pending = this.pending.slice(boundary);
    this.update(opening);
  }

  /**
   * Sends whatever text streaming has not sent, such as when thinking or a tool
   * call follows it. Without text, `summary` stands in: the provider's summary
   * of the model's thinking, spoken as such.
   */
  flush(summary?: () => string | undefined): void {
    if (!this.options.task()) return;
    const text = this.pending.trim();
    this.pending = '';
    if (text) {
      this.update(text);
      return;
    }
    if (this.sent || !summary) return;
    const reasoning = summary();
    if (reasoning) this.update(reasoning, 'reasoning');
  }

  /**
   * A whole message arrived. Unless streaming already spoke from it, its text
   * is spoken now; the message is over either way.
   */
  messageEnded(text: string, summary?: () => string | undefined): void {
    if (!this.sent) this.pending = text;
    this.flush(summary);
    this.unwatch();
    this.reset();
  }

  /** A tool starts: the voice model learns it, and a quiet run is described. */
  toolStarted(name: string, args: unknown, toolCallId?: string): void {
    this.progress(`Using tool: ${name}`);
    this.watch(() => describeTool(name, args), {tool: name, toolCallId});
  }

  toolEnded(name: string, failed: boolean, toolCallId?: string): void {
    this.progress(`Tool ${name} ${failed ? 'failed' : 'finished'}`);
    if (this.step?.toolCallId === toolCallId) this.unwatch();
  }

  /** Something the voice model should know about but not say. */
  progress(text: string): void {
    const taskId = this.options.task();
    if (taskId) this.options.emit({type: 'progress', taskId, text});
  }

  /** Describes the step aloud if it goes on without any other progress. */
  watch(describe: () => string, step: {tool?: string; toolCallId?: string} = {}): void {
    this.step = {
      describe,
      since: Date.now(),
      described: 0,
      ...(step.tool ? {tool: step.tool} : {}),
      ...(step.toolCallId ? {toolCallId: step.toolCallId} : {}),
    };
    this.schedule(ACTIVITY_FIRST_MS);
  }

  unwatch(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.step = undefined;
  }

  /** Forgets the message being streamed. */
  reset(): void {
    this.pending = '';
    this.sent = false;
    this.openingSent = false;
  }

  dispose(): void {
    this.unwatch();
    this.reset();
  }

  private update(text: string, source?: 'reasoning'): void {
    const taskId = this.options.task();
    if (!taskId || !text) return;
    this.sent = true;
    this.options.emit({type: 'update', taskId, text, ...(source ? {source} : {})});
    // Real progress makes a description of the same step redundant for a while.
    if (this.step) this.schedule(ACTIVITY_FIRST_MS);
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try {
        this.describe();
      } catch {
        // A listener cannot stop the next description.
      }
    }, delay);
    this.timer.unref?.();
  }

  private describe(): void {
    const step = this.step;
    const taskId = this.options.task();
    if (!step || !taskId || !this.options.live()) return;
    const seconds = Math.round((Date.now() - step.since) / 1000);
    const repeat = step.described > 0;
    step.described += 1;
    this.options.emit({
      type: 'update',
      taskId,
      text: `${step.describe()} (${seconds}s on this step)`,
      source: 'activity',
      activity: {seconds, repeat, ...(step.tool ? {tool: step.tool} : {})},
    });
    this.schedule(ACTIVITY_REPEAT_MS);
  }
}

/**
 * Where the opening two sentences of streaming text end, once more text follows
 * them. The tail after it is not yet complete and stays unsent.
 */
export function openingBoundary(text: string): number | undefined {
  const second = [...text.matchAll(SENTENCE_END)][1];
  if (second?.index === undefined) return undefined;
  const boundary = second.index + second[0].length;
  return /[\p{L}\p{N}]/u.test(text.slice(boundary)) ? boundary : undefined;
}

/** What a running tool is doing. */
export function describeTool(toolName: unknown, args: unknown): string {
  const name = typeof toolName === 'string' ? toolName : 'a tool';
  const target = targetOf(args);
  return `Running ${name}${target ? `: ${target}` : ''}`;
}

/** The file, command or query a tool call works on, on one short line. */
export function targetOf(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const record = args as Record<string, unknown>;
  for (const key of TARGET_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      const oneLine = value.replace(/\s+/g, ' ').trim();
      return oneLine.length > MAX_TARGET_CHARS
        ? `${oneLine.slice(0, MAX_TARGET_CHARS - 1)}…`
        : oneLine;
    }
  }
  return undefined;
}
