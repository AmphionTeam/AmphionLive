import { validateAudio, MAX_AUDIO_BYTES } from './domain.js';

const errorWith = (code, values = {}) => Object.assign(new Error(code), { code, values });
export function validateReferenceFile(file) {
  validateAudio(file);
  if (!['wav','mp3','m4a','flac','ogg'].includes(file.name.split('.').at(-1)?.toLowerCase()))
    throw errorWith('reference_format');
}
// Local sample measurements provide recording advice, not speaker or speech detection.
export function analyzeReferencePcm(pcm) {
  const durationMs = pcm.length / 16;
  if (durationMs < 1000 || durationMs > 8000) throw errorWith('reference_duration');
  let peak = 0, sum = 0, clipped = 0;
  for (const value of pcm) {
    const sample = value / 32768;
    peak = Math.max(peak, Math.abs(sample));
    sum += sample * sample;
    if (Math.abs(value) >= 32760) clipped++;
  }
  if (peak === 0) throw errorWith('reference_silent');
  const rms = Math.sqrt(sum / pcm.length);
  return { durationMs, warnings: [...(rms < 0.008 ? ['quiet'] : []), ...(clipped / pcm.length > 0.005 ? ['clipping'] : [])] };
}
export function newEnrollmentDraft() {
  return { name: '', consent: false, busy: false, error: null, slots: Array(1).fill(null) };
}
export function enrollmentReadiness(draft) {
  const readyCount = draft.slots.filter(x => x?.status === 'ready').length;
  const totalBytes = draft.slots.reduce((sum, x) => sum + (x?.preparedFile?.size || x?.file?.size || 0), 0);
  const validName = [...draft.name.trim()].length > 0 && [...draft.name.trim()].length <= 64;
  const hashes = draft.slots.filter(x => x?.status === 'ready' && x.hash).map(x => x.hash);
  const duplicateCount = hashes.length - new Set(hashes).size;
  return { readyCount, totalBytes, duplicateCount, overLimit: totalBytes > MAX_AUDIO_BYTES,
    canSubmit: !draft.busy && validName && draft.consent && [1,3].includes(draft.slots.length) && readyCount === draft.slots.length && totalBytes <= MAX_AUDIO_BYTES && !duplicateCount };
}
export function referenceIsCurrent(draft, index, token) {
  return draft.slots[index]?.token === token;
}
export function validateEnrollmentDraft(draft) {
  const status = enrollmentReadiness(draft);
  if (!draft.name.trim() || [...draft.name.trim()].length > 64) throw errorWith('reference_name');
  if (!draft.consent) throw errorWith('reference_consent');
  if (status.overLimit) throw errorWith('reference_total_size');
  if (status.duplicateCount) throw errorWith('reference_duplicate');
  if (![1,3].includes(draft.slots.length) || status.readyCount !== draft.slots.length || draft.slots.some(x => !x?.preparedFile)) throw errorWith('reference_clips');
  return draft.slots.map(x => x.preparedFile);
}
