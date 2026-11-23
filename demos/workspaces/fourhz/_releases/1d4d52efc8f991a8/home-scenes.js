import {getLocale} from './i18n.js';

const L = (zh, en) => getLocale() === 'zh-CN' ? zh : en;

// Every scene is an editorial example. Actual microphone input and results live
// in the experience, and are never mixed with these illustrative values.
const sceneNames = {
 standard: ['语音转文字 API', 'Speech-to-Text API'],
 target: ['指定说话人语音识别', 'Target Speech Recognition'],
 diarization: ['说话人分离', 'Speaker diarization'],
 emotion: ['情绪分析', 'Sentiment Analysis'],
 e2v: ['情绪标签', 'Emotion labels'],
 emotion_stream: ['情感描述', 'Emotion description'],
 voices: ['声纹管理', 'Voice library'],
 detect: ['AI 生成语音检测', 'Audio Deepfake Detection'],
};

function curve(row, amplitude = 18, width = 500) {
 return Array.from({length:181}, (_, i) => {
  const t = i / 180;
  const envelope = Math.sin(t * Math.PI) ** 2;
  const y = row + envelope * amplitude * (Math.sin(t * 83) * .62 + Math.sin(t * 47 + .6) * .38);
  return `${(10 + t * (width - 20)).toFixed(1)},${y.toFixed(1)}`;
 }).join(' ');
}

function waveStrip(seed = 0) {
 return `<span class="hs-voice-wave" aria-hidden="true">${Array.from({length:38}, (_, i) => {
  const envelope = Math.sin((i + 1) / 40 * Math.PI);
  const height = 3 + envelope * (8 + Math.abs(Math.sin(i * 1.8 + seed) * Math.cos(i * .43)) * 25);
  return `<i style="--hs-height:${height.toFixed(1)}px"></i>`;
 }).join('')}</span>`;
}

function transcription() {
 return `<div class="hs-transcription">
  <div class="hs-rhythm" aria-hidden="true"><svg viewBox="0 0 500 168" fill="none"><ellipse cx="259" cy="84" rx="108" ry="76"/><polyline points="${curve(29, 10)}"/><polyline class="hs-rhythm-main" points="${curve(72, 24)}"/><polyline points="${curve(116, 9)}"/><polyline points="${curve(151, 6)}"/></svg></div>
 </div>`;
}

function targetSpeaker() {
 return `<div class="hs-focus">
  <div class="hs-focus-track hs-focus-background"><span class="hs-person">${L('陈', 'C')}</span>${waveStrip(2)}<span class="hs-track-note">${L('其他声音', 'Other voice')}</span></div>
  <div class="hs-focus-track hs-focus-selected"><span class="hs-person">${L('林', 'L')}</span>${waveStrip(0)}<span class="hs-track-note">${L('目标声音', 'In focus')}</span></div>
  <div class="hs-focus-quote"><span class="hs-eyebrow">${L('林的表达', 'Lin’s words')}</span><p>${L('“我们把注意力，<br>留给重要的声音。”', '“Give the voice that matters<br>room to be heard.”')}</p></div>
  <div class="hs-focus-track hs-focus-background"><span class="hs-person">${L('周', 'Z')}</span>${waveStrip(4)}<span class="hs-track-note">${L('其他声音', 'Other voice')}</span></div>
 </div>`;
}

function diarization() {
 // One shared time scale; each speaker keeps a fixed lane and color.
 const lanes = [
  {speaker:'A',segments:[{start:3,length:20},{start:79,length:19}]},
  {speaker:'B',segments:[{start:28,length:24}]},
  {speaker:'C',segments:[{start:57,length:17}]},
 ];
 return `<div class="hs-diarization" role="img" aria-label="${L('12 秒对话示意：说话人 A、B、C 依次发言，随后 A 再次发言。同一说话人的片段位于同一轨道。','A 12-second conversation: speakers A, B and C take turns, then A speaks again. Each speaker’s turns stay on the same lane.')}">
  <div class="hs-diarization-ruler" aria-hidden="true"><div class="hs-diarization-times"><span>00:00</span><span>00:12</span></div><div class="hs-diarization-ticks">${Array.from({length:13},(_,i)=>`<i${i%3===0?' class="hs-diarization-major"':''}></i>`).join('')}</div></div>
  <div class="hs-diarization-lanes" aria-hidden="true">${lanes.map(lane=>`<div class="hs-diarization-lane hs-diarization-${lane.speaker.toLowerCase()}"><span class="hs-diarization-speaker">${L('说话人','Speaker')} <b>${lane.speaker}</b></span><div class="hs-diarization-segments">${lane.segments.map(segment=>`<i style="--hs-start:${segment.start}%;--hs-length:${segment.length}%"></i>`).join('')}</div></div>`).join('')}</div>
 </div>`;
}

function emotion() {
 const labels = [L('愉悦', 'Joy'), L('平静', 'Calm'), L('惊喜', 'Surprise'), L('低落', 'Sadness')];
 return `<div class="hs-emotion"><p class="hs-emotion-quote">${L('“这个想法，我很喜欢。”', '“I really like this idea.”')}</p><div class="hs-emotion-main"><span class="hs-eyebrow">${L('声音中的情绪倾向', 'The feeling in a voice')}</span><strong>${labels[0]}</strong><span class="hs-emotion-subtitle">${L('藏在语气里的积极回应', 'A positive note in the response')}</span></div><div class="hs-emotion-distribution" aria-label="${L('示意情绪分布，不代表实测数值', 'Illustrative emotion distribution, not measured values')}">${labels.map((label, i) => `<div class="${i===0?'hs-emotion-dominant':''}"><div><i style="--hs-fill:${[81, 38, 22, 9][i]}%"></i></div><span>${label}</span></div>`).join('')}</div></div>`;
}

function emotionAnalysis() {
 return `<div class="hs-feeling"><div class="hs-feeling-source"><span class="hs-eyebrow">${L('一句话，不止一种信息','One voice, more to understand')}</span><p>${L('“这个想法，我很喜欢。”','“I really like this idea.”')}</p><div class="hs-feeling-signal" aria-hidden="true">${waveStrip(3)}</div></div><div class="hs-feeling-result"><div class="hs-feeling-label"><span class="hs-eyebrow">${L('情绪标签','Emotion')}</span><strong>${L('愉悦','Joy')}</strong></div><div class="hs-feeling-tone"><span class="hs-eyebrow">${L('语气描述','Tone')}</span><p>${L('语气轻快而笃定，<br>带着自然的笑意。','Bright and assured,<br>with a smile in the voice.')}</p></div></div></div>`;
}

function description() {
 return `<div class="hs-description"><div class="hs-audio-fragment"><span class="hs-eyebrow">${L('一段声音的注解', 'A note on the voice')}</span><span class="hs-audio-mark" aria-hidden="true">${waveStrip(3)}</span><span>00:08</span></div><div class="hs-description-text"><span class="hs-quote-mark" aria-hidden="true">“</span><p>${L('语气<span>轻快而笃定</span>，<br>说到期待的事情时，<br>声音里带着自然的笑意。', 'The voice feels <span>bright and assured</span>, with a natural smile as the speaker looks ahead.')}</p></div><div class="hs-description-details"><span>${L('节奏舒展', 'Unhurried pace')}</span><span>${L('句尾轻扬', 'A gentle upward inflection')}</span></div></div>`;
}

function voiceprint() {
 const rings = Array.from({length:13}, (_, i) => {
  const rx = 22 + i * 5.3;
  const ry = 28 + i * 6.1;
  return `<ellipse cx="118" cy="117" rx="${rx}" ry="${ry}" stroke-dasharray="${80+i*18} ${15+i*2} ${25+i*6} ${20+i*3}" transform="rotate(${i*4-24} 118 117)"/>`;
 }).join('');
 return `<div class="hs-voice-library"><div class="hs-voice-identity"><svg class="hs-fingerprint" viewBox="0 0 236 236" fill="none" aria-hidden="true"><path class="hs-fingerprint-cross" d="M118 6v10M118 220v10M6 118h10M220 118h10"/>${rings}</svg><span class="hs-identity-initial">${L('林', 'L')}</span><span class="hs-identity-caption">${L('一个声音，一份专属档案', 'A voice. A familiar identity.')}</span></div><div class="hs-voice-records"><span class="hs-eyebrow">${L('我的声纹', 'My voices')}</span>${[[L('林', 'Lin'), '01'], [L('陈', 'Chen'), '02'], [L('周', 'Zhou'), '03']].map(([name, number], i) => `<div class="hs-voice-record ${i===0?'hs-voice-record-active':''}"><span class="hs-record-name">${name}<small>${L('声纹档案', 'Voice profile')} ${number}</small></span><span class="hs-record-bars" aria-hidden="true">${Array.from({length:9}, (_, j) => `<i style="--hs-height:${7+Math.abs(Math.sin(j*1.7+i))*18}px"></i>`).join('')}</span></div>`).join('')}</div></div>`;
}

function authenticity() {
 return `<div class="hs-authenticity" role="img" aria-label="${L('功能示意：同一句话可以来自真人录音，也可以由 AI 生成。FourHz 分析音频中的 AI 合成迹象，辅助核验来源，并非真实检测结果。','Concept illustration: the same words can come from a human recording or an AI-generated voice. FourHz looks for AI synthesis cues to support source review. This is not an actual detection result.')}">
  <p class="hs-authenticity-question">${L('同一句话，可能有不同的来源。','The same words. Two possible sources.')}</p>
  <div class="hs-authenticity-sources">
   <div class="hs-authenticity-source"><div class="hs-authenticity-source-label"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20v-1a6.5 6.5 0 0 1 13 0v1"/></svg><span>${L('真人录音','Human recording')}</span></div><p class="hs-authenticity-quote">${L('“很高兴认识你。”','“Nice to meet you.”')}</p><span class="hs-authenticity-origin">${L('真人说出的声音','Spoken by a person')}</span></div>
   <div class="hs-authenticity-source hs-authenticity-source-ai"><div class="hs-authenticity-source-label"><span class="hs-authenticity-ai-mark" aria-hidden="true">AI</span><span>${L('AI 生成','AI-generated')}</span></div><p class="hs-authenticity-quote">${L('“很高兴认识你。”','“Nice to meet you.”')}</p><span class="hs-authenticity-origin">${L('模型合成的声音','Synthesized by a model')}</span></div>
  </div>
  <div class="hs-authenticity-connector" aria-hidden="true"></div>
  <div class="hs-authenticity-purpose"><span class="hs-eyebrow">${L('4Hz AI 生成语音检测','4Hz Audio Deepfake Detection')}</span><p>${L('分析 AI 合成迹象','Look for AI synthesis cues')}</p><span>${L('辅助核验声音来源','Support a closer review of the source')}</span></div>
 </div>`;
}

const scenes = {standard:transcription, target:targetSpeaker, diarization, emotion:emotionAnalysis, e2v:emotion, emotion_stream:description, voices:voiceprint, detect:authenticity};

export function homeScene(id, caption) {
 const key = Object.hasOwn(scenes, id) ? id : 'standard';
 const label = L(...sceneNames[key]);
 const illustration=key==='detect'?L('功能示意','Concept illustration'):L('效果示意','Illustrative example');
 return `<figure class="hs-scene hs-scene-${key}" aria-label="${label} · ${illustration}"><div class="hs-scene-canvas">${scenes[key]()}</div><figcaption class="hs-scene-caption"><span>${caption||`4Hz / ${key==='standard'?'Rhythm':key==='target'?'Focus':key==='diarization'?'Dialogue':['emotion','e2v'].includes(key)?'Feeling':key==='emotion_stream'?'Expression':key==='detect'?'Authenticity':'Identity'}`}</span>${key==='standard'?'':`<span>${illustration}</span>`}</figcaption></figure>`;
}

// Hover motion is CSS-only; the host owns navigation and live experiences.
export function bindHomeScenes() {}
