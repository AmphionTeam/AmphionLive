const verdicts = {
  synthetic: ['疑似 AI 生成语音', 'Likely AI-generated speech'],
  bonafide: ['疑似真人语音', 'Likely human speech'],
};
const compactVerdicts = {
  synthetic: 'Likely AI speech',
  bonafide: 'Likely human',
};

export function formatSyntheticScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) return null;
  const percent = score * 100;
  if (percent > 0 && percent < 0.001) return '<0.001%';
  return `${percent.toFixed(3)}%`;
}

export function deepfakeResultSummary(payload, locale = 'en') {
  const zh = locale === 'zh-CN';
  const label = Object.hasOwn(verdicts, payload?.label) ? verdicts[payload.label] : null;
  const verdict = label ? label[zh ? 0 : 1] : zh ? '暂时无法判断' : 'Unable to determine';
  const score = formatSyntheticScore(payload?.synthetic_score);
  const scoreLabel = zh ? 'AI 生成倾向' : 'AI-generation score';
  const note = zh ? '模型估计分数，并非真实概率；结果仅供参考。' : 'A model score, not a real-world probability. For reference only.';
  return {
    verdict,
    compactVerdict: zh ? verdict : Object.hasOwn(compactVerdicts, payload?.label) ? compactVerdicts[payload.label] : 'Inconclusive',
    score,
    scoreLabel,
    note,
    copyText: [verdict, score && `${scoreLabel}：${score}`, score && note].filter(Boolean).join('\n'),
  };
}
