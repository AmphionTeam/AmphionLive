const invalid = (code) => Object.assign(new Error(code), { code });

// All coordinates refer to locally decoded, mono 16 kHz samples.
export function selectPcm(pcm, startSeconds, endSeconds, { minSeconds = 1, maxSeconds = 8 } = {}) {
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds)
    throw invalid('selection_bounds');
  const start = Math.round(startSeconds * 16000), end = Math.round(endSeconds * 16000);
  if (end > pcm.length || start >= pcm.length) throw invalid('selection_bounds');
  const seconds = (end - start) / 16000;
  if (seconds < minSeconds || seconds > maxSeconds) throw invalid(maxSeconds === 8 ? 'reference_duration' : 'selection_duration');
  return { pcm: pcm.slice(start, end), startSeconds: start / 16000, endSeconds: end / 16000, durationMs: (end - start) / 16 };
}

export function waveformPeaks(pcm, bins = 160) {
  return Array.from({ length: bins }, (_, i) => {
    const start = Math.floor(i * pcm.length / bins), end = Math.floor((i + 1) * pcm.length / bins);
    let peak = 0;
    for (let j = start; j < end; j++) peak = Math.max(peak, Math.abs(pcm[j]) / 32768);
    return peak;
  });
}
