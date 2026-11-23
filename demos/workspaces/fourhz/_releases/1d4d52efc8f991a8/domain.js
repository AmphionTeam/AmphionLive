function domainError(code, message, values = {}) { return Object.assign(new Error(message), { code, values }); }
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const OWNER_MIN_MS = 80;
export const OWNER_MAX_MS = 120000;
export function validateAudio(file, { wavOnly = false, maxBytes = MAX_AUDIO_BYTES } = {}) {
  if (!file || !file.size) throw domainError('audio_required', '请选择一个非空音频文件。');
  if (file.size > maxBytes) throw domainError('audio_size', `文件不能超过 ${Math.round(maxBytes / 1024 / 1024)} MB。`, {max:Math.round(maxBytes / 1024 / 1024)});
  const ext = file.name?.split('.').at(-1)?.toLowerCase();
  if (!(wavOnly ? ['wav'] : ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'webm']).includes(ext))
    throw domainError(wavOnly ? 'wav_required' : 'audio_format', wavOnly ? '机主识别当前接入 WAV 格式，请先转换音频。' : '请选择 WAV、MP3、M4A、FLAC、OGG 或 WebM 音频。');
}
export function validateOwnerRequest({ enrollmentId, language = 'auto', durationMs }) {
  if (!enrollmentId || !/^[a-zA-Z0-9_-]{1,128}$/.test(enrollmentId)) throw domainError('owner_required', '请先选择已注册的机主声纹。');
  if (!['auto', 'zh', 'en'].includes(language)) throw domainError('owner_language', '当前机主识别支持中文或英文。');
  if (Number.isFinite(durationMs) && (durationMs < OWNER_MIN_MS || durationMs > OWNER_MAX_MS))
    throw domainError('owner_duration', '机主识别短音频需在 0.08 秒至 120 秒之间。');
  return { model: 'fourhz-focus', fourhz_enrollment_id: enrollmentId, speaker_vad: true,
    ...(language === 'auto' ? {} : { language_codes: [language] }) };
}
export function normalizeOwnerResult(raw, expectedEnrollmentId) {
  if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string') throw domainError('owner_response', '机主识别返回格式不完整。');
  const evidence = raw.fourhz_target_speaker;
  const fallback = raw.fallback_reason || evidence?.fallback_reason;
  const used = evidence?.enrollment_used;
  const gateApplied = evidence?.speaker_vad_applied;
  const matchingEvidence = used === true || used === expectedEnrollmentId || (evidence?.applied === true && gateApplied === true);
  const gateRejected = gateApplied === false || evidence?.applied === false;
  const returnedId = evidence?.enrollment_id || evidence?.fourhz_enrollment_id;
  const ownerVerified = !fallback && !gateRejected && matchingEvidence && (!returnedId || returnedId === expectedEnrollmentId);
  const status = fallback || gateRejected ? 'degraded' : ownerVerified ? (raw.text.trim() ? 'verified' : 'no_match') : 'unverified';
  return { text: raw.text, status, ownerVerified, fallbackReason: fallback ? String(fallback) : gateRejected ? 'speaker_gate_not_applied' : null,
    requestId: raw.session_id || raw.task_id || null,
    durationMs: Number.isFinite(raw.audio_duration_ms) ? raw.audio_duration_ms : null,
    requestTimeMs: Number.isFinite(raw.request_time_ms) ? raw.request_time_ms : null,
    evidence: evidence || null };
}
export function normalizeDetection(raw) {
  const allowed = ['suspected_synthetic', 'no_obvious_evidence', 'inconclusive'];
  if (!raw || !allowed.includes(raw.verdict)) throw domainError('detection_response', '检测服务需返回标准 verdict；不能从未知字段推断结论。');
  if (raw.score != null && (!Number.isFinite(raw.score) || raw.score < 0 || raw.score > 1)) throw domainError('detection_score', '检测分数格式错误。');
  const durationMs = Number.isFinite(raw.audio_duration_ms) && raw.audio_duration_ms > 0 ? raw.audio_duration_ms : null;
  const segments = Array.isArray(raw.segments) ? raw.segments.filter(x => x && Number.isFinite(x.start_ms) && Number.isFinite(x.end_ms) && x.start_ms >= 0 && x.end_ms > x.start_ms && (durationMs == null || x.end_ms <= durationMs)).map(x => ({ startMs: x.start_ms, endMs: x.end_ms, note: String(x.note || '') })).sort((a,b) => a.startMs - b.startMs) : [];
  return { verdict: raw.verdict, score: raw.score ?? null, summary: String(raw.summary || ''), modelVersion: String(raw.model_version || '未提供'),
    durationMs, segments,
    limitations: Array.isArray(raw.limitations) ? raw.limitations.map(String) : [], requestId: raw.request_id || null };
}
export function ownerExportAllowed(result) { return result?.ownerVerified === true && result.status === 'verified'; }
export function normalizeEnrollment(raw) {
  if (!raw?.enrollment_id) throw domainError('enrollment_response', '声纹注册未返回资源 ID。');
  return { id: raw.enrollment_id, name: raw.name || '未命名机主', scope: raw.scope || 'user', status: raw.status || '待查询', demo: false };
}
