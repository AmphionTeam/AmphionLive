// Maps the delegation lifecycle onto recorded delegations, shared by the live
// session recorders and the synthetic dataset drivers.

import type {RecordedDelegation} from './dataset.js';

/** The shape `task.submitted` backend events carry. */
export interface SubmittedEvent {
  taskId: string;
  delegationId: string;
  mode?: string;
  text?: string;
}

/** One backend task's accepted delegations, oldest first. */
interface TaskLink {
  /** Members not yet settled; the newest is the work's current owner. */
  pending: string[];
  /** The backend reported the task running; its work owns tool calls. */
  started: boolean;
  /** The task reported a final outcome; later events for it are ignored. */
  closed: boolean;
}

/**
 * Delegations arrive from the voice model in order; `task.submitted` backend
 * events attach them to the task that accepted them, so every delegation a
 * task carries settles when that task reports — not just the newest. Control
 * delegations (cancel, approval answers, commands, dropped repeats) never
 * reach submit; they settle on the acknowledgement the orchestrator appends
 * to their delegation channel, and never receive a task's result.
 */
export class DelegationTracker {
  readonly records: RecordedDelegation[] = [];
  private readonly byId = new Map<string, RecordedDelegation>();
  private readonly tasks = new Map<string, TaskLink>();
  private readonly order: string[] = [];
  private sawStarted = false;
  private rawOf: (delegationId: string) => unknown = () => null;

  /** `rawOf` supplies the raw delegation item the transport captured, when there is one. */
  constructor(rawOf?: (delegationId: string) => unknown) {
    if (rawOf) this.rawOf = rawOf;
  }

  /** Supplies the raw delegation item the transport captured, when there is one. */
  useRaw(rawOf: (delegationId: string) => unknown): void {
    this.rawOf = rawOf;
  }

  /** The voice model delegated; null `at` means recording has not started. */
  created(delegationId: string, text: string, at: number | undefined): void {
    if (at === undefined) return;
    const record = this.byId.get(delegationId);
    if (record) {
      // A record the submission already made gets its voice-model text and raw.
      record.text = text;
      const raw = this.rawOf(delegationId);
      if (raw !== undefined && raw !== null) record.raw = raw;
      return;
    }
    this.add({id: delegationId, at, text, raw: this.rawOf(delegationId) ?? null});
  }

  /**
   * The backend accepted the delegation as part of a task. An unknown
   * delegation is recorded now — transcript-origin submissions (a redirected
   * user turn the host recovered) have no `delegation.created` and no raw
   * wire item. An `interrupt` submission supersedes the task's unresolved
   * members: they finish without a reply and the task continues as a fresh
   * phase under the same taskId.
   */
  submitted(event: SubmittedEvent, at: number | undefined): void {
    if (at === undefined) return;
    const existing = this.byId.get(event.delegationId);
    if (existing?.finishedAt !== null && existing !== undefined) return;
    if (this.taskOf(event.delegationId)) return;
    const task = this.taskLink(event.taskId);
    if (event.mode === 'interrupt' && !task.closed) {
      for (const member of task.pending) this.settle(member, null, at);
      task.pending = [];
    }
    // A task that accepted work is alive again, whatever it last reported.
    task.closed = false;
    const record =
      this.byId.get(event.delegationId) ??
      this.add({id: event.delegationId, at, text: event.text ?? '', raw: null});
    // A delegation belongs to one task, and a settled one is done: a duplicate
    // or late submission changes nothing.
    if (record.finishedAt !== null || this.taskOf(event.delegationId)) return;
    task.pending.push(event.delegationId);
  }

  /** The task actually started running; tool calls belong to it, not to queued work. */
  started(taskId: string): void {
    const task = this.taskLink(taskId);
    task.started = true;
    // A task demonstrably running is alive again, whatever it last reported.
    task.closed = false;
    this.sawStarted = true;
  }

  /**
   * `finished` and `failed` close the task: every unresolved member settles
   * (reply for `finished`, none for `failed`), and events arriving later for
   * the task — a stale result after a replacement started — are ignored.
   * `replied` settles the admitted instructions the reply answers: the exact
   * `delegationIds` the event names when it carries them, else every member
   * but the newest — the newest submitted instruction is what the task
   * continues with, so it stays open to own the coming calls and result.
   */
  outcome(
    taskId: string,
    kind: 'finished' | 'replied' | 'failed',
    result: string | null,
    at: number | undefined,
    delegationIds?: readonly string[]
  ): void {
    if (at === undefined) return;
    const task = this.tasks.get(taskId);
    if (task?.closed) return;
    if (!task) {
      // An outcome for a task nobody submitted settles the latest pending
      // record only when no task was ever reported; once submissions exist,
      // stray task events belong to work outside the voice session.
      if (this.tasks.size > 0) return;
      const latest = this.latestPending();
      if (!latest) return;
      this.settle(latest.id, kind === 'failed' ? null : result, at);
      return;
    }
    if (kind === 'replied') {
      let answered: string[];
      if (delegationIds !== undefined) {
        // The event names the exact instructions its reply settled.
        const admitted = new Set(delegationIds);
        answered = task.pending.filter(member => admitted.has(member));
        task.pending = task.pending.filter(member => !admitted.has(member));
      } else {
        answered = task.pending.slice(0, -1);
        task.pending = task.pending.slice(-1);
      }
      for (const member of answered) this.settle(member, result, at);
      return;
    }
    for (const member of task.pending.splice(0)) {
      this.settle(member, kind === 'failed' ? null : result, at);
    }
    task.closed = true;
  }

  /**
   * The orchestrator answered a delegation that no task accepted: a control
   * word, a command, a dropped repeat, an undeliverable request. The
   * acknowledgement is its whole result — a speakable one counts as a reply,
   * a commentary one means it was dropped. Task members ignore acks: their
   * result arrives with the task.
   */
  ack(
    delegationId: string,
    channel: 'speakable' | 'commentary',
    text: string,
    at: number | undefined
  ): void {
    if (at === undefined) return;
    const record = this.byId.get(delegationId);
    if (!record || record.finishedAt !== null || this.taskOf(delegationId)) return;
    this.settle(delegationId, channel === 'speakable' ? text : null, at);
  }

  /**
   * The delegation a tool call belongs to: the newest unsettled member of the
   * task actually running. A task only submitted — queued behind a task still
   * winding down — owns no calls yet, and once a real task has started,
   * unattributed work lands nowhere rather than on a control delegate. With
   * no submissions at all, the newest unsettled record is the running task's
   * delegation, as before.
   */
  toolTarget(): RecordedDelegation | undefined {
    const owner = this.ownerTask();
    if (owner) {
      const member = owner.pending.at(-1);
      const record = member ? this.byId.get(member) : undefined;
      return record && record.finishedAt === null ? record : undefined;
    }
    if (this.sawStarted) {
      // A started task finished or is winding down while the next only queued:
      // pending work owns no tool calls yet.
      return undefined;
    }
    // Nobody reported a task start — adapters that emit none, or work that
    // arrived before the first one. The newest open task's newest member owns
    // the calls; with no tasks at all, the newest unsettled record does, as
    // before.
    const open = [...this.order]
      .reverse()
      .map(taskId => this.tasks.get(taskId)!)
      .find(task => !task.closed);
    const member = open?.pending.at(-1);
    return member
      ? this.byId.get(member)
      : this.tasks.size === 0
        ? this.latestPending()
        : undefined;
  }

  private taskLink(taskId: string): TaskLink {
    let task = this.tasks.get(taskId);
    if (!task) {
      task = {pending: [], started: false, closed: false};
      this.tasks.set(taskId, task);
      this.order.push(taskId);
    }
    return task;
  }

  private add(record: {id: string; at: number; text: string; raw: unknown}): RecordedDelegation {
    const delegation: RecordedDelegation = {
      ...record,
      toolCalls: [],
      reply: null,
      finishedAt: null,
    };
    this.byId.set(record.id, delegation);
    this.records.push(delegation);
    return delegation;
  }

  private settle(delegationId: string, reply: string | null, at: number): void {
    const record = this.byId.get(delegationId);
    if (!record || record.finishedAt !== null) return;
    record.reply = reply;
    record.finishedAt = at;
  }

  /** The task the backend reported running, still open; undefined once it reports. */
  private ownerTask(): TaskLink | undefined {
    for (const taskId of [...this.order].reverse()) {
      const task = this.tasks.get(taskId);
      if (task?.started && !task.closed) return task;
    }
    return undefined;
  }

  private taskOf(delegationId: string): TaskLink | undefined {
    for (const task of this.tasks.values()) {
      if (task.pending.includes(delegationId)) return task;
    }
    return undefined;
  }

  private latestPending(): RecordedDelegation | undefined {
    for (const record of [...this.records].reverse()) {
      if (record.finishedAt === null) return record;
    }
    return undefined;
  }
}
