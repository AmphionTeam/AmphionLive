// Inactive vertical homepage experiment. Enable together with home-showcase-vertical.css.
import {getLocale} from './i18n.js';
import {productFor,productHref,productIcon} from './product-catalog.js';
import {homeScene} from './home-scenes.js';
import {mountPlayground} from './playground-ui.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const text=pair=>L(...pair);
// Four stories in reading order. These are illustrations, not inference results.
export const homeStories=[
 {id:'standard',label:'Live transcription',title:[['听见声音','Hear the voice.'],['关注重点','Keep the thought.']],copy:['从一个简单的想法开始，边说边成文。\n随时编辑、复制，让灵感自然留下。','Start with a simple idea. Watch it become words.\nEdit, copy and keep the thought.'],note:['开口即成文，无需提前准备音频。','Start with your voice. No audio file needed.']},
 {id:'target',label:'4Hz Focus',title:[['人声纷繁','Many voices.'],['只关注你','One in focus.']],copy:['让重要的声音，从对话中浮现。\n选择一个声纹，留下你关注的表达。','Bring one voice into focus.\nChoose a voiceprint. Keep the words that matter.'],note:['先选择或录制声纹，再开始对话。','Choose or record a voiceprint, then begin.']},
 {id:'diarization',label:'Speaker diarization',title:[['一场对话','One conversation.'],['每个声音都清晰','Every voice clear.']],copy:['分清谁说了什么，留下对话的来回。\n从双人访谈，到一场多人讨论。','See who said what, and follow each exchange.\nFrom an interview to a lively discussion.'],note:['无需预先录入声纹，即可分角色转写。','Separate speakers without enrolling voices first.']},
 {id:'emotion',label:'Voice emotion',title:[['听见话语','Hear the words.'],['也听见情绪','Notice the feeling.']],copy:['用情绪标签，了解声音里的感受。\n用语气描述，读懂表达中的细节。','Explore the feeling through emotion labels.\nRead the nuances in a description of tone.'],note:['录一段声音，停止后自动分析。','Record a short clip. Stop to analyze.']},
];
export function homeShowcase(){
 const stories=homeStories.map((story,i)=>{
  const product=productFor(story.id),number=String(i+1).padStart(2,'0'),heading=i===0?'h1':'h2';
  return `<article class="hc-slide${i===0?' hc-slide-primary':''}" id="hc-panel-${i}" aria-labelledby="hc-title-${i}" data-home-slide="${i}">
   <div class="hc-copy">
    <p class="hc-eyebrow">${i===0?L('语音 AI · 自然表达，清晰理解','Speech AI · Expression, understood'):`<span class="hc-number">${number}</span><span>${text(product.title)}</span>${story.id==='target'?`<span class="fh-recommendation">${L('最受欢迎','Most Popular')}</span>`:''}`}</p>
    <${heading} id="hc-title-${i}">${text(story.title[0])}<br><em>${text(story.title[1])}</em></${heading}>
    <p class="hc-description">${text(story.copy)}</p>
    <div class="hc-actions"><button type="button" class="fh-button blue hc-try" data-home-try="${i}" aria-label="${L('开始体验','Try it now')} · ${text(product.title)}">${productIcon('mic')}<span>${L('开始体验','Try it now')}</span></button><a class="hc-about" href="${productHref(product)}" aria-label="${L('了解','Explore ')}${text(product.title)}">${L('了解产品','Explore product')}</a></div>
    <p class="hc-note">${text(story.note)}</p>
   </div>
   <div class="hc-art"><div data-home-example="${i}">${homeScene(story.id,`${number} / ${story.label}`)}</div><div class="hc-live-panel" data-home-live-panel="${i}" hidden><div class="hc-live-head"><span>${text(product.title)}</span><button type="button" class="hc-close" data-home-close="${i}" aria-label="${L('关闭体验','Close experience')}" title="${L('关闭体验','Close experience')}"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button></div><div class="hc-live-root" data-home-experience="${i}"></div></div></div>
  </article>`;
 }).join('');
 return `<section class="hc-showcase hc-vertical" data-home-showcase aria-label="${L('探索语音能力','Explore speech capabilities')}"><div class="hc-stories">${stories}</div></section>`;
}

export function mountHomeShowcase(root,{mountExperience=mountPlayground}={}){
 const slides=[...root.querySelectorAll('[data-home-slide]')];
 const events=new AbortController(),signal=events.signal;
 const controllers=new Map(),states=new Map(),opened=new Set();
 let disposed=false;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 const working=()=>[...states.values()].some(state=>state.working);
 function syncExperience(index,state){
  if(disposed)return;
  states.set(index,state);
  const slide=slides[index],button=slide.querySelector('[data-home-try]'),open=opened.has(index);
  slide.classList.toggle('is-experiencing',open);
  slide.classList.toggle('has-live-connection',open);
  slide.querySelector('[data-home-example]').hidden=open;
  slide.querySelector('[data-home-live-panel]').hidden=!open;
  const manual=homeStories[index].id==='target';
  const label=open?(manual?L('体验已展开','Experience open'):state.label):L('开始体验','Try it now');
  button.innerHTML=`${open&&!manual&&state.active?'<span class="trial-stop-mark" aria-hidden="true"></span>':productIcon('mic')}<span>${label}</span>`;
  button.setAttribute('aria-label',`${label} · ${text(productFor(homeStories[index].id).title)}`);
  slide.querySelector('[data-home-close]').disabled=!state.canClose;
  const locked=working();
  slides.forEach((item,i)=>{
   const ownState=states.get(i),blocked=locked&&!ownState?.working;
   item.querySelector('[data-home-try]').disabled=blocked||Boolean(opened.has(i)&&(homeStories[i].id==='target'||ownState?.disabled));
   // Also guard upload and enrollment controls inside other open experiences.
   item.querySelector('[data-home-live-panel]').inert=blocked;
  });
  const language=document.querySelector('#interface-language');if(language)language.disabled=locked;
 }
 function openExperience(index){
  if(disposed||!slides[index]||working()&&!states.get(index)?.working)return;
  if(opened.has(index)){if(homeStories[index].id!=='target')controllers.get(index)?.triggerPrimary();return;}
  if(working())return;
  opened.add(index);
  const existing=controllers.get(index);
  if(existing){syncExperience(index,existing.primaryState());if(homeStories[index].id!=='target')existing.requestPrimary?.();return;}
  const experienceRoot=slides[index].querySelector('[data-home-experience]');
  const controller=mountExperience(experienceRoot,{initialCapability:homeStories[index].id,embedded:true,onStateChange:state=>syncExperience(index,state)});
  controllers.set(index,controller);
  if(controller.triggerPrimary&&controller.primaryState){if(homeStories[index].id!=='target')experienceRoot.classList.add('has-external-controls');syncExperience(index,controller.primaryState());if(homeStories[index].id!=='target')controller.requestPrimary?.();}
 }
 function closeExperience(index){
  const state=states.get(index);if(!state?.canClose||working()&&!state.working)return;
  controllers.get(index)?.cancelPrimary?.();
  opened.delete(index);
  if(state.working||state.connecting){controllers.get(index)?.();controllers.delete(index);states.delete(index);syncExperience(index,{...state,working:false,connecting:false,disabled:false,error:''});states.delete(index);}
  else syncExperience(index,state);
  slides[index].querySelector('[data-home-try]').focus({preventScroll:true});
 }
 root.addEventListener('click',event=>{
  const target=event.target;
  const start=target.closest('[data-home-try]');if(start){openExperience(Number(start.dataset.homeTry));return;}
  const close=target.closest('[data-home-close]');if(close){closeExperience(Number(close.dataset.homeClose));return;}
  if(target.closest('.hc-about')&&working())event.preventDefault();
 },{signal});
 // The global action opens transcription, or returns to an ongoing experience.
 document.querySelectorAll('.fh-header-actions>.fh-button,.fh-home-closing>.fh-button').forEach(link=>{
  link.href='#/home';
  link.addEventListener('click',event=>{
   event.preventDefault();
   const active=[...states].find(([,state])=>state.working);
   const index=active?active[0]:0;
   slides[index].scrollIntoView({block:'start',behavior:reduced?'instant':'smooth'});
   if(!active)openExperience(index);
  },{signal});
 });
 return ()=>{disposed=true;events.abort();for(const dispose of controllers.values())dispose();};
}
