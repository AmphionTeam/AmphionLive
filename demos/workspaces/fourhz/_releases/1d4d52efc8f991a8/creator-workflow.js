// Keep generated input snapshots and authored edits distinct from provider output.
export function voiceoverMatchesInput(version, draft) {
  if (!version || version.text !== draft.text || String(version.speed) !== String(draft.speed)) return false;
  return version.demo ? version.voice === draft.voice : version.voiceId === draft.voiceId;
}
export function voiceoverExportAvailable(version) {
  return !!version?.url && version.demo !== true;
}
export function voiceoverTaskConfiguration(task, localize = value => value) {
  const source = task.result?.configuration || task.input || {};
  const text = task.result?.text ?? source.text ?? '';
  return { text: task.demo ? localize(text) : text,
    title: task.demo ? localize(source.title || task.title || '') : source.title || task.title || '',
    voice: source.voice || 'qinghe', voiceId: source.voiceId || '', speed: String(source.speed || '1') };
}
export function transcriptReviewText(result, localize = value => value) {
  // Empty authored text is intentional. Never replace it with the original.
  if (result?.review && typeof result.review.text === 'string') return result.review.text;
  return result?.demo ? localize(result.text || '') : result?.text || '';
}
export function updateTranscriptReview(result, text) {
  if (!result || typeof text !== 'string') return false;
  result.review = { text, updatedAt: new Date().toISOString() };
  return true;
}
export function resetTranscriptReview(result) {
  if (!result?.review) return false;
  result.reviewUndo = result.review;
  delete result.review;
  return true;
}
export function undoTranscriptReset(result) {
  if (!result?.reviewUndo) return false;
  result.review = result.reviewUndo;
  delete result.reviewUndo;
  return true;
}

export function voiceoverScriptValid(text) {
  return typeof text === 'string' && !!text.trim() && [...text].length <= 2000;
}
