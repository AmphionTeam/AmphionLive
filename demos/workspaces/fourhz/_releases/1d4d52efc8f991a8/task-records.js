// A report is bound to a selection in this session, never to its filename alone.
export function snapshotInput(input) {
  return input ? { id: input.id || null, name: input.name || '', size: input.file?.size ?? null,
    durationMs: input.durationMs ?? null, demo: !!input.demo } : null;
}
export function reportMatchesInput(report, input) {
  return !!(report?.input?.id && input?.id && report.input.id === input.id &&
    !!report.demo === !!input.demo);
}
export function createTaskRecord({ kind, title, demo = false, input = null }) {
  return { id: crypto.randomUUID(), kind, title, demo, input, sourceName: input?.name || '',
    createdAt: new Date().toISOString(), status: 'processing', phase: 'preparing', result: null, error: null };
}
export function markTaskSubmitted(task) {
  if (task.status !== 'processing') return false;
  task.phase = 'submitted';
  return true;
}
export function settleTask(task, { result = null, error = null, status = error ? 'failed' : 'completed' } = {}) {
  // Cancellation must not turn into success when an older response arrives late.
  if (task.status !== 'processing') return false;
  task.status = status;
  task.result = result;
  task.error = error ? { code: error.code || null, message: error.message || '',
    httpStatus: error.httpStatus || null, requestId: error.requestId || null,
    retryAfter: error.retryAfter || null, values: error.values || {} } : null;
  task.finishedAt = new Date().toISOString();
  return true;
}
export function cancelTask(task) {
  return settleTask(task, { status: !task.demo && task.phase === 'submitted' ? 'outcome_unknown' : 'canceled',
    error: { code: 'waiting_canceled' } });
}
export function restoreTaskRecords(records) {
  return (Array.isArray(records) ? records : []).filter(x => x && typeof x === 'object' && x.id && x.kind).slice(0, 30).map(task => {
    if (task.status !== 'processing') return task;
    return { ...task, status: !task.demo && task.phase === 'submitted' ? 'outcome_unknown' : 'canceled',
      error: { code: 'page_interrupted', message: '' } };
  });
}
