import {getLocale} from './i18n.js';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;

// Each 16:9 media surface can be replaced by a video without changing the card.
function scenarioPoster(kind){
 if(kind==='interview')return `<div class="hu-interview-scene" aria-hidden="true"><div class="hu-conversation"><span class="hu-avatar hu-host">A</span><span class="hu-voice-line"></span><span class="hu-avatar hu-guest">B</span></div><div class="hu-speaker-pill">${L('聚焦受访者 B','Guest B in focus')}</div><div class="hu-quote">“${L('我想分享的，是这个故事背后的声音。','There’s a story behind every voice.')}”</div></div>`;
 if(kind==='emotion')return `<div class="hu-emotion-scene" aria-hidden="true"><div class="hu-timecodes"><span>00:12</span><span>00:28</span><span>00:46</span></div><div class="hu-segments"><span></span><span class="hu-highlight"></span><span></span></div><div class="hu-tone-labels"><span>${L('平静','Calm')}</span><strong>${L('喜悦','Joy')}</strong><span>${L('平静','Calm')}</span></div><div class="hu-moment">${L('值得回听的那一刻','A moment worth hearing again')}</div></div>`;
 return `<div class="hu-review-scene" aria-hidden="true"><div class="hu-audio-file"><span class="hu-file-icon">♪</span><div><strong>voice_clip.wav</strong><span>${L('收到一段语音素材','An incoming voice clip')}</span></div></div><div class="hu-review-line"></div><div class="hu-review-note"><span class="hu-review-dot"></span>${L('合成迹象 · 来源复核','Synthesis cues · Source review')}</div></div>`;
}
export function homeUseCases(){
 const cases=[
  {kind:'interview',category:['访谈与会议','Interviews & meetings'],title:['多人对话，只关注你要的声音。','Many voices. One in focus.'],body:['录入目标声音，在访谈、会议与交叠发言中，聚焦指定说话人的文字。','Set up a target voice to focus on one speaker’s words in interviews, meetings and overlapping conversations.'],use:['体验指定说话人语音识别','Try target speech recognition'],url:'#/transcribe?capability=target&transport=realtime'},
  {kind:'emotion',category:['内容回听','Content review'],title:['听见文字之外的情绪。','Hear more than the words.'],body:['结合情绪标签和语气描述，找到值得回听的片段，再回到原声理解上下文。','Use emotion labels and tone descriptions to find moments worth replaying, then listen in context.'],use:['体验情绪分析','Try sentiment analysis'],url:'#/transcribe?capability=e2v&transport=sync'},
  {kind:'review',category:['素材核验','Audio verification'],title:['多一层判断，再决定是否采用。','Check the voice. Review the source.'],body:['检测语音中的 AI 合成迹象，为素材来源复核提供线索，辅助人工判断。','Look for AI synthesis cues to inform source review and support human judgment.'],use:['体验 AI 生成语音检测','Try audio deepfake detection'],url:'#/transcribe?capability=deepfake&transport=sync'}
 ];
 return `<section class="home-use-cases" aria-labelledby="home-use-title"><div class="home-use-heading"><div><p class="fh-kicker">${L('应用场景','Use cases')}</p><h2 id="home-use-title">${L('把语音能力，放进真实工作。','Speech AI, at work.')}</h2></div><p class="home-use-intro">${L('从一段对话，到一次判断。','From a conversation to a decision.')}</p></div><div class="home-use-grid">${cases.map((item,i)=>`<article class="home-use-card hu-${item.kind}"><div class="home-use-media"><div class="home-use-media-top"><span>0${i+1} / ${L(...item.category)}</span><span class="home-use-poster-label">${L('场景示意','Illustration')}</span></div>${scenarioPoster(item.kind)}</div><div class="home-use-copy"><h3>${L(...item.title)}</h3><p>${L(...item.body)}</p><a href="${item.url}">${L(...item.use)}</a></div></article>`).join('')}</div></section>`;
}
