import {voiceWorld} from './voice-world.js';
import {voiceGeometry} from './voice-geometry.js';
import {getLocale} from './i18n.js';
import {productIcon} from './product-catalog.js';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
export function homeClosing(){
 const steps=[L('选择能力','Choose your API'),L('获取 API Key','Get an API key'),L('运行示例','Run an example')];
 return `<section class="fh-build fh-developer-entry home-developer" id="home-build" data-home-closing>${voiceWorld('robot')}${voiceWorld('glasses')}
  <div class="home-developer-copy"><p class="fh-kicker">${L('开发者','For developers')}</p><h2>${L('从第一次请求，<br>到你的产品。','From first request<br>to your product.')}</h2><p>${L('选择 API，获取密钥，运行示例。','Choose an API, get your key, and run your first request.')}</p><div class="fh-actions"><a class="fh-button blue" href="#/docs/start">${L('开始接入','Start building')}</a><a class="fh-text-link" href="#/docs">${L('API 文档','API reference')}</a></div></div>
  <div class="home-integration"><div class="home-integration-tabs" role="tablist" aria-label="${L('查看接入步骤','Explore integration steps')}">${steps.map((step,i)=>`<button type="button" role="tab" id="home-step-${i}" aria-controls="home-step-panel-${i}" aria-selected="${i===0}" tabindex="${i===0?0:-1}" data-home-step="${i}"><span>0${i+1}</span>${step}</button>`).join('')}</div>
   <div class="home-integration-panel home-code-panel" id="home-step-panel-0" role="tabpanel" aria-labelledby="home-step-0" data-home-step-panel="0"><p class="home-panel-label">${L('从你的任务开始','START WITH YOUR TASK')}</p><div class="home-api-choices">${[['focus','asr_target_realtime',L('指定说话人语音识别','Target Speech Recognition'),L('专注一个声音','Focus on one voice')],['emotion','e2v',L('情绪分析','Sentiment Analysis'),L('理解语气与情绪','Understand tone and emotion')],['shield','deepfake',L('AI 生成语音检测','Audio Deepfake Detection'),L('检测音频中是否有 AI 生成的语音','Check audio for AI generated speech')]].map(([icon,doc,title,copy],i)=>`<a href="#/docs/${doc}" data-api-accent="${i}">${productIcon(icon)}<span><strong>${title}</strong><small>${copy}</small></span><span class="home-api-doc">${L('文档','Docs')}</span></a>`).join('')}</div></div>
   <div class="home-integration-panel home-code-panel" id="home-step-panel-1" role="tabpanel" aria-labelledby="home-step-1" data-home-step-panel="1" hidden><div class="home-panel-meta"><span>${L('请求示例 · AI 语音检测','EXAMPLE REQUEST · AUDIO DEEPFAKE')}</span><span>cURL</span></div><pre><code>curl https://api.fourhz.ai/v1/detect/sync \\
  -H "Authorization: $FOURHZ_API_KEY" \\
  -F "audio=@sample.wav"</code></pre><p class="home-code-note">${L('将密钥保存在服务端，使用你自己的音频文件。','Keep your key on the server. Use your own audio file.')}</p><a class="home-code-link" href="#/console/keys">${L('获取 API Key','Get an API key')}</a></div>
   <div class="home-integration-panel home-code-panel" id="home-step-panel-2" role="tabpanel" aria-labelledby="home-step-2" data-home-step-panel="2" hidden><div class="home-panel-meta"><span>${L('文档中的响应示例','DOCUMENTED RESPONSE EXAMPLE')}</span><span>JSON</span></div><pre class="home-response"><code>{
  "request_id": "example-request-id",
  "label": "synthetic",
  "synthetic_score": 0.91,
  "processing_ms": 1200
}</code></pre><p class="home-code-note">${L('仅示意格式，非实时检测结果。分数不代表伪造概率。','Illustrative values, not a live result. The score is not a forgery probability.')}</p><a class="home-code-link" href="#/docs/deepfake">${L('查看完整接口文档','Read the full API reference')}</a></div>
  </div>
 </section>
 <section class="home-rhythm" aria-labelledby="home-philosophy-title" data-home-rhythm>${voiceWorld('vr')}${voiceWorld('car')}<div class="home-rhythm-copy"><p class="fh-kicker">${L('为什么是 4Hz？','Why 4Hz?')}</p><h2 id="home-philosophy-title">${L('源于语音的节律，<br>服务真实的对话。','Inspired by the rhythm of speech.<br>Built for real conversations.')}</h2><p>${L('每一段对话都有自己的节律。我们停顿思考，轮流开口，语气也随着情绪而变化。文字只讲了故事的一部分，说话的方式还传递着更多。','Every conversation has a rhythm. We pause to think, take turns to speak, and change our tone as feelings shift. Words tell part of the story. How we say them carries more.')}</p><p>${L('四赫兹意味着每秒四个周期。想象在一秒内说出“Can you hear me?”——四个音节，一秒钟。4Hz 的名字正是从这种口语节律中获得灵感。我们打造语音 AI 模型，帮助你理解文字，也理解文字背后的声音。','Four hertz means four cycles per second. Imagine saying “Can you hear me?” in one second—four syllables, one second. Our name takes inspiration from this rhythm of spoken language. We build voice AI models to help you understand both the words and the voices behind them.')}</p><div class="fh-actions"><a class="fh-button blue" href="#/transcribe">${L('开始体验','Try it now')}</a><a class="fh-text-link" href="#/docs">${L('查看 API 文档','View API docs')}</a></div></div><div class="home-rhythm-art"><p class="home-panel-label">${L('四个音节，一秒钟','FOUR SYLLABLES. ONE SECOND.')}</p>${voiceGeometry('rhythm')}<div class="home-rhythm-words" aria-label="Can you hear me?">${['Can','you','hear','me?'].map((word,i)=>`<span data-rhythm-word="${i}" style="--beat:${i}"><small>0${i+1}</small><b>${word}</b><i></i></span>`).join('')}</div><div class="home-rhythm-caption"><span>${L('4Hz · 每秒四个周期','4Hz · Four cycles per second')}</span></div></div></section>`;
}

export function mountHomeClosing(root){
 const section=root?.querySelector('[data-home-closing]');if(!section)return ()=>{};
 const events=new AbortController(),{signal}=events;
 const tabs=[...section.querySelectorAll('[data-home-step]')],panels=[...section.querySelectorAll('[data-home-step-panel]')];
 const choose=index=>{tabs.forEach((tab,i)=>{tab.setAttribute('aria-selected',String(i===index));tab.tabIndex=i===index?0:-1;panels[i].hidden=i!==index;});};
 tabs.forEach((tab,index)=>{
  tab.addEventListener('click',()=>choose(index),{signal});
  tab.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;choose(next);tabs[next].focus({preventScroll:true});},{signal});
 });
 const rhythm=root.querySelector('[data-home-rhythm]');
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let observer,frame=0,origin=null,disposed=false;
 // Four quarter-second beats, followed by a three-second reading pause.
 // The word and its signal point always share the same clock.
 const tick=now=>{
  if(disposed||rhythm?.dataset.play!=='loop')return;
  if(origin===null)origin=now;
  const phase=(now-origin)%4000;
  const beat=phase<1000?String(Math.floor(phase/250)):'rest';
  if(rhythm.dataset.beat!==beat)rhythm.dataset.beat=beat;
  frame=requestAnimationFrame(tick);
 };
 const update=()=>{
  if(!rhythm||disposed)return;
  const playing=!reduced.matches&&!document.hidden&&rhythm.dataset.visible==='true';
  if(playing&&rhythm.dataset.play!=='loop'){
   rhythm.dataset.play='loop';rhythm.dataset.beat='0';origin=null;frame=requestAnimationFrame(tick);
  }else if(!playing){
   cancelAnimationFrame(frame);frame=0;origin=null;rhythm.dataset.play='off';delete rhythm.dataset.beat;
  }
 };
 if(rhythm&&typeof IntersectionObserver==='function'){
  observer=new IntersectionObserver(entries=>{rhythm.dataset.visible=String(entries.some(entry=>entry.isIntersecting));update();},{threshold:.15});observer.observe(rhythm);
 }
 document.addEventListener?.('visibilitychange',update,{signal});
 reduced.addEventListener?.('change',update,{signal});
 return ()=>{disposed=true;events.abort();observer?.disconnect();cancelAnimationFrame(frame);if(rhythm){rhythm.dataset.play='off';delete rhythm.dataset.beat;}};
}
