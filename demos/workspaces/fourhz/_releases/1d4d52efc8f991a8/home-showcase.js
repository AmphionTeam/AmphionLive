import {mountHeroSwipe} from './home-hero-swipe.js';
import {mountHomeFilm} from './home-film.js';
import {getLocale} from './i18n.js';
import {productFor,productHref,productIcon} from './product-catalog.js';
import {introductionFor} from './product-introductions.js';
import {mountPlayground} from './playground-ui.js';
import {audioUploadAccept} from './reused/audio.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const text=pair=>L(...pair);
const detectProduct=introductionFor('detect');
const homeProduct=story=>story.id==='detect'?detectProduct:productFor(story.id);
// One restrained story at a time. These are illustrations, not inference results.
const allHomeStories=[
 {id:'standard',label:'Speech-to-Text API',title:[['实时语音转写','Transcribe speech'],['边说边出文字','in real time']],copy:['将语音精准转化为文字，赋能从语音分析到实时语音 AI 的多种应用。所听即所见。','Turn speech into accurate text, powering everything from analytics to real-time voice AI. Every conversation transcribed as it was heard.'],note:['开口即成文，无需提前准备音频。','Start with your voice. No audio file needed.']},
 {id:'target',label:'Target Speech Recognition',tabTitle:['指定说话人语音识别','Target Speech Recognition'],title:[['精准转写','Transcribe the speech'],['指定说话人的语音','of your chosen speaker']],copy:['聚焦指定说话人的语音，减少背景噪声、其他人声和重叠发言的干扰。','Transcribe the voice of a single designated speaker while ignoring background noise, interfering voices, and overlapping speech from other people.'],note:['先选择已有声纹，或录音创建声纹，再开始转写。','Select a saved voiceprint or record audio to create one, then start transcribing.']},
 {id:'diarization',label:'Speaker diarization',title:[['分清谁说了什么','See who said what'],['按说话人查看文字','in a speaker-labeled transcript']],copy:['分清谁说了什么，留下对话的来回。\n从双人访谈，到一场多人讨论。','See who said what, and follow each exchange.\nFrom an interview to a lively discussion.'],note:['无需预先录入声纹，即可分角色转写。','Get speaker-labeled transcripts without enrolling voices first.']},
 {id:'emotion',label:'Sentiment Analysis',tabTitle:['情绪分析','Sentiment Analysis'],title:[['识别声音中的','Recognize happiness, sadness'],['开心、伤心等情绪信息','and other emotions in speech']],copy:['从声音中识别情绪，并以标签和文字描述呈现。','Recognize emotions in speech with labels and descriptions.'],note:['录一段声音，停止后自动分析。','Record a short clip. Stop to analyze.']},
 {id:'detect',label:detectProduct.title[1],tabTitle:detectProduct.title,title:[['检测是否为 AI 生成的音频','Detect AI-generated audio'],['','']],copy:['识别合成线索，辅助核验声音来源。','Find synthetic speech cues to review a recording’s origin.'],note:['为声音来源核验提供参考，不单凭结果判断真假。','Findings support source review, not proof of authenticity.']},
];
export const homeStories=['target','emotion','detect'].map(id=>allHomeStories.find(story=>story.id===id));
let remembered=0;

export function homeShowcase({introMarkup=''}={}){
 remembered=Math.min(remembered,homeStories.length-1);
 const stories=homeStories.map((story,i)=>{
  const product=homeProduct(story);
  return `<article class="hc-slide" id="hc-panel-${i}" role="tabpanel" aria-labelledby="hc-tab-${i}" data-home-slide="${i}" data-story="${story.id}" ${i!==remembered?'inert aria-hidden="true"':''}>
   <div class="hc-copy">
    <h2>${text(story.title[0])}${text(story.title[1])?`<br><em>${text(story.title[1])}</em>`:''}</h2>
    ${text(story.copy)?`<p class="hc-description">${text(story.copy)}</p>`:''}
    <div class="hc-entry"><div class="hc-actions"><button type="button" class="fh-button blue hc-try" data-home-try="${i}" aria-expanded="false" aria-controls="hc-live-${i}" aria-label="${L(story.id==='target'?'设置目标声音':'开始录音',story.id==='target'?'Set up target voice':'Start recording')} · ${text(product.title)}">${productIcon('mic')}<span>${L(story.id==='target'?'设置目标声音':'开始录音',story.id==='target'?'Set up target voice':'Start recording')}</span></button><button type="button" ${story.id==='target'?'hidden':''} class="hc-upload" data-home-upload="${i}" aria-label="${L('上传音频','Upload audio')} · ${text(product.title)}">${productIcon('upload')}<span>${L('上传音频','Upload audio')}</span></button><input type="file" data-home-file="${i}" accept="${audioUploadAccept}" hidden></div>
    <p class="hc-note"><a class="hc-about" href="${product.href||productHref(product)}" aria-label="${L('了解','Explore ')}${text(product.title)}"><span>${L('了解产品','Explore product')}</span></a></p></div>
   </div>
   <div class="hc-demo-slot" data-demo-slot="${i}"></div>
   <div class="hc-live-panel" id="hc-live-${i}" data-home-live-panel="${i}" hidden><div class="hc-live-head"><span>${text(product.title)}</span><button type="button" class="hc-close" data-home-close="${i}" aria-label="${L('关闭体验','Close experience')}" title="${L('关闭体验','Close experience')}"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><span>${L('收起体验','Collapse experience')}</span></button></div><div class="hc-live-root" data-home-experience="${i}"></div></div>
  </article>`;
 }).join('');
 const hint=introMarkup?`<button type="button" class="hc-experience-hint" data-home-experience-hint><span class="hc-invite-text">${L('点击或下滑体验','Choose or scroll to try')}</span></button>`:'';
 const navigation=`<div class="hc-navigation"><div class="hc-tabs" role="tablist" aria-label="${L('选择语音能力','Choose a speech capability')}"><span class="hc-tab-indicator" data-home-indicator aria-hidden="true" hidden></span>${homeStories.map((story,i)=>`<button type="button" id="hc-tab-${i}" role="tab" aria-selected="${i===remembered}" aria-controls="hc-panel-${i}" tabindex="${i===remembered?0:-1}" data-home-tab="${i}" data-product="${story.id}">${productIcon(homeProduct(story).icon)}<span>${text(story.tabTitle)}</span></button>`).join('')}</div>${hint}</div>`;
 return `<section class="hc-showcase${introMarkup?' hc-home-landing':''}" id="home-capabilities" tabindex="-1" data-home-showcase aria-label="${L('探索语音能力','Explore speech capabilities')}">
  ${introMarkup?`<div class="hc-landing">${introMarkup}</div>`:''}${navigation}
  <div class="hc-track" data-home-track>${stories}</div>
  <p class="hc-sr-only" data-home-status aria-live="polite"></p>
 </section>`;
}

export function mountHomeShowcase(root,{mountExperience=mountPlayground,mountFilm=mountHomeFilm}={}){
 let disposeFilm=()=>{};
 const track=root.querySelector('[data-home-track]'),tabs=[...root.querySelectorAll('[data-home-tab]')],slides=[...root.querySelectorAll('[data-home-slide]')];
 const indicator=root.querySelector('[data-home-indicator]');
 const events=new AbortController(),signal=events.signal;
 const controllers=new Map(),states=new Map(),opened=new Set();
 let demoStage=null,demoFooter=null;
 let selected=remembered,frame=0,scrollFrame=0,motionFrame=0,indicatorTimer=0,motion=null,disposed=false,pointer=null,revealFrame=0;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 const working=()=>[...states.values()].some(state=>state.working);
 function syncExperience(index,state){
  if(disposed)return;
  states.set(index,state);
  const slide=slides[index],button=slide.querySelector('[data-home-try]'),open=opened.has(index);
  slide.classList.toggle('is-experiencing',open);
  const showLive=open;
  slide.classList.toggle('has-live-connection',showLive);
  slide.querySelector('[data-home-live-panel]').hidden=!showLive;
  button.disabled=open&&state.working&&!state.connecting&&homeStories[index].id==='target';
  button.setAttribute('aria-expanded',String(open));
  const manual=homeStories[index].id==='target';
  const label=open?(state.active||state.working&&!state.connecting||!manual&&state.canStart?state.label:L('收起体验','Collapse experience')):L(homeStories[index].id==='target'?'设置目标声音':'开始录音',homeStories[index].id==='target'?'Set up target voice':'Start recording');
  button.innerHTML=`${open&&!manual&&state.active?'<span class="trial-stop-mark" aria-hidden="true"></span>':productIcon('mic')}<span>${label}</span>`;
  button.setAttribute('aria-label',`${label} · ${text(homeProduct(homeStories[index]).title)}`);
  slide.querySelector('[data-home-close]').disabled=false;
  sizeTrack();
  const locked=working();disposeFilm.lock?.(locked);root.classList.toggle('is-locked',locked);
  root.querySelectorAll('[data-home-upload]').forEach(upload=>{upload.disabled=locked;});
  tabs.forEach(tab=>{tab.disabled=locked;});
  const language=document.querySelector('#interface-language');if(language)language.disabled=locked;
 }
 function openExperience(index,file=null){
  if(disposed||index!==selected)return;
  disposeFilm.hold?.();
  if(motion){stopMotion();track.scrollTo({left:selected*track.clientWidth,behavior:'instant'});}
  if(opened.has(index)){const state=states.get(index);if(file)controllers.get(index)?.selectFile(file);else if(homeStories[index].id!=='target'&&state?.canStart)controllers.get(index)?.triggerPrimary();else if(!state?.working||state?.connecting)closeExperience(index);else if(homeStories[index].id!=='target')controllers.get(index)?.triggerPrimary();return;}
  if(working())return;
  opened.add(index);
  cancelAnimationFrame(revealFrame);
  revealFrame=requestAnimationFrame(()=>{revealFrame=0;if(!disposed&&opened.has(index)){const destination=globalThis.innerWidth<=900?slides[index].querySelector('.hc-live-panel'):slides[index];destination.scrollIntoView({block:'start',behavior:reduced?'instant':'smooth'});}});
  const existing=controllers.get(index);
  if(existing){syncExperience(index,existing.primaryState());if(file)existing.selectFile(file);else if(homeStories[index].id!=='target')existing.requestPrimary?.();return;}
  const experienceRoot=slides[index].querySelector('[data-home-experience]');
  const controller=mountExperience(experienceRoot,{initialCapability:homeStories[index].id==='detect'?'deepfake':homeStories[index].id,embedded:true,externalControls:homeStories[index].id!=='target',onStateChange:state=>syncExperience(index,state)});
  controllers.set(index,controller);
  if(controller.triggerPrimary&&controller.primaryState){if(homeStories[index].id!=='target')experienceRoot.classList.add('has-external-controls');syncExperience(index,controller.primaryState());if(file)controller.selectFile(file);else if(homeStories[index].id!=='target')controller.requestPrimary?.();}
 }
 function closeExperience(index){
  const state=states.get(index);if(!state||!opened.has(index))return;
  controllers.get(index)?.cancelPrimary?.();
  opened.delete(index);cancelAnimationFrame(revealFrame);revealFrame=0;
  if(state.working||state.connecting){controllers.get(index)?.();controllers.delete(index);states.delete(index);syncExperience(index,{...state,working:false,connecting:false,disabled:false,error:''});states.delete(index);}
  else syncExperience(index,state);
  slides[index].querySelector('[data-home-try]').focus({preventScroll:true});
 }
 function positionIndicator(animate=false){
  if(!indicator)return;
  const tab=tabs[selected];
  const target=`translate3d(${tab.offsetLeft}px,0,0)`,size=`${tab.offsetWidth}px`,moving=animate&&!reduced;
  // ResizeObserver also reports unrelated height changes; keep an active glide intact.
  if(indicator.style.transform===target&&indicator.style.width===size)return;
  clearTimeout(indicatorTimer);indicatorTimer=0;
  indicator.classList.toggle('is-gliding',moving);
  if(moving)indicatorTimer=setTimeout(()=>{indicatorTimer=0;if(!disposed)indicator.classList.remove('is-gliding');},360);
  indicator.style.transition=moving?'':'none';
  indicator.style.width=size;
  indicator.style.transform=target;
  indicator.hidden=!tab.offsetWidth;
 }
 function sizeTrack(){
  if(disposed)return;
  // Reserve the tallest story so navigation stays anchored while switching.
  // Intrinsic heights still respond to viewport changes and live results.
  const height=opened.has(selected)?slides[selected].offsetHeight||0:Math.max(0,...slides.filter((_,i)=>!opened.has(i)).map(slide=>slide.offsetHeight||0));
  const value=height>0?`${height}px`:'';
  if(track.style.height!==value)track.style.height=value;
 }
 function update(index,{announce=true,reveal=true}={}){
  index=Math.max(0,Math.min(slides.length-1,index));
  const focusedTab=tabs.includes(document.activeElement);
  if(index!==selected)controllers.get(selected)?.cancelPrimary?.();
  selected=index;remembered=selected;
  const slot=slides[index].querySelector?.('[data-demo-slot]');
  if(slot&&demoStage&&demoStage.parentElement!==slot){slot.append(demoStage,demoFooter);}
  positionIndicator(announce);
  tabs.forEach((tab,i)=>{tab.setAttribute('aria-selected',String(i===selected));tab.tabIndex=i===selected?0:-1;});
  if(focusedTab&&document.activeElement!==tabs[selected])tabs[selected].focus({preventScroll:true});
  slides.forEach((slide,i)=>{slide.inert=i!==selected;if(i===selected)slide.removeAttribute('aria-hidden');else slide.setAttribute('aria-hidden','true');});
  sizeTrack();
  if(announce)root.querySelector('[data-home-status]').textContent=`${selected+1} / ${homeStories.length} · ${text(homeProduct(homeStories[selected]).title)}`;
  if(reveal){
   const container=tabs[selected].parentElement,tab=tabs[selected];
   if(tab.offsetLeft<container.scrollLeft||tab.offsetLeft+tab.offsetWidth>container.scrollLeft+container.clientWidth)container.scrollTo({left:tab.offsetLeft-container.clientWidth/2+tab.offsetWidth/2,behavior:'instant'});
  }
 }
 function stopMotion({restoreSnap=true}={}){
  cancelAnimationFrame(motionFrame);motionFrame=0;motion=null;
  track.removeAttribute('aria-busy');
  if(restoreSnap)track.classList.remove('is-moving');
 }
 function interruptMotion(){
  if(!motion)return;
  const position=track.scrollLeft;stopMotion();
  cancelAnimationFrame(scrollFrame);scrollFrame=0;
  if(track.clientWidth)update(Math.round(position/track.clientWidth));
 }
 function go(index,{focus=false,automatic=false}={}){
  if(disposed||working())return;
  cancelAnimationFrame(scrollFrame);scrollFrame=0;
  update(index,{announce:!automatic,reveal:!automatic});
  if(!automatic)disposeFilm.select?.(homeStories[selected].id==='target'?'focus':homeStories[selected].id);
  const target=selected*track.clientWidth;
  if(focus)tabs[selected].focus({preventScroll:true});
  if(motion?.target===target)return;
  const from=track.scrollLeft;
  stopMotion({restoreSnap:false});
  if(reduced||!track.clientWidth||Math.abs(target-from)<1){
   track.scrollTo({left:target,behavior:'instant'});track.classList.remove('is-moving');return;
  }
  // A bounded transition keeps distant selections quick and can be retargeted mid-flight.
  const transition={from,target,started:null};motion=transition;
  track.classList.add('is-moving');track.setAttribute('aria-busy','true');
  const step=now=>{
   if(disposed||motion!==transition)return;
   transition.started??=now;
   const progress=Math.min(1,Math.max(0,(now-transition.started)/360));
   const eased=progress*progress*(3-2*progress);
   track.scrollTo({left:from+(target-from)*eased,behavior:'instant'});
   if(progress<1)motionFrame=requestAnimationFrame(step);
   else{track.scrollTo({left:target,behavior:'instant'});stopMotion();}
  };
  motionFrame=requestAnimationFrame(step);
 }
 function advanceTarget(target){
  // Reading the homepage invitation must never turn it into an implicit next button.
  if(root.classList.contains('hc-home-landing'))return null;
  if(target.closest('a,button,[role=button],input,select,textarea,summary,label,[contenteditable],[data-home-live-panel]'))return null;
  const slide=target.closest('[data-home-slide]');
  return slide&&Number(slide.dataset.homeSlide)===selected&&!opened.has(selected)?slide:null;
 }
 const modified=event=>event.ctrlKey||event.metaKey||event.altKey||event.shiftKey;
 // Observe the gesture without taking over native swipes or text selection.
 root.addEventListener('pointerdown',event=>{
  if(event.target.closest('[data-home-track]'))disposeFilm.hold?.();
  const interrupted=Boolean(motion&&event.target.closest('[data-home-track]'));
  if(interrupted)interruptMotion();
  pointer={id:event.pointerId,index:selected,x:event.clientX,y:event.clientY,left:track.scrollLeft,
   blocked:interrupted||!advanceTarget(event.target)||event.button!==0||event.isPrimary===false||modified(event)};
 },{passive:true,signal});
 root.addEventListener('pointermove',event=>{
  if(pointer?.id===event.pointerId&&Math.hypot(event.clientX-pointer.x,event.clientY-pointer.y)>8)pointer.blocked=true;
 },{passive:true,signal});
 root.addEventListener('pointercancel',event=>{
  if(pointer?.id===event.pointerId)pointer.blocked=true;
 },{passive:true,signal});
 root.addEventListener('click',event=>{
  const target=event.target,gesture=pointer;pointer=null;
  const tab=target.closest('[data-home-tab]');if(tab){
   if(working())return;
   go(Number(tab.dataset.homeTab));
   if(root.classList.contains('hc-home-landing')){
    cancelAnimationFrame(revealFrame);
    revealFrame=requestAnimationFrame(()=>{
     revealFrame=0;
     if(!disposed){
      const compact=globalThis.innerHeight<=900||globalThis.innerWidth<=760;
      const navigation=compact?slides[selected]:(root.querySelector('.hc-navigation')||track);
      const headerHeight=document.querySelector('.fh-header')?.getBoundingClientRect().height||0;
      navigation.style.scrollMarginTop=`${Math.ceil(headerHeight)+12}px`;
      navigation.scrollIntoView({block:'start',inline:'nearest',behavior:reduced?'instant':'smooth'});
     }
    });
   }
   return;
  }
  if(target.closest('[data-home-experience-hint]')){
   if(working())return;
   const destination=slides[selected];
   const headerHeight=document.querySelector('.fh-header')?.getBoundingClientRect().height||0;
   destination.style.scrollMarginTop=`${Math.ceil(headerHeight)+12}px`;
   destination.scrollIntoView({block:'start',inline:'nearest',behavior:reduced?'instant':'smooth'});
   return;
  }
  const start=target.closest('[data-home-try]');if(start){openExperience(Number(start.dataset.homeTry));return;}
  const upload=target.closest('[data-home-upload]');if(upload){if(!working())slides[Number(upload.dataset.homeUpload)]?.querySelector('[data-home-file]')?.click();return;}
  const close=target.closest('[data-home-close]');if(close){closeExperience(Number(close.dataset.homeClose));return;}
  if(target.closest('.hc-about')&&working())event.preventDefault();
  if(event.defaultPrevented||modified(event)||(event.button??0)!==0||event.detail>1||!advanceTarget(target)||working())return;
  if(gesture&&(gesture.blocked||gesture.index!==selected||Math.abs(track.scrollLeft-gesture.left)>8))return;
  if(document.getSelection?.()?.toString())return;
  go((selected+1)%slides.length);
 },{signal});
 root.addEventListener('change',event=>{
  const input=event.target;if(input.dataset.homeFile==null)return;
  const file=input.files?.[0];input.value='';
  if(file&&!working())openExperience(Number(input.dataset.homeFile),file);
 },{signal});
 root.querySelector('.hc-tabs').addEventListener('keydown',event=>{
  const keys=['ArrowRight','ArrowLeft','Home','End'];if(!keys.includes(event.key))return;
  event.preventDefault();
  go(event.key==='Home'?0:event.key==='End'?slides.length-1:(selected+(event.key==='ArrowRight'?1:-1)+slides.length)%slides.length,{focus:true});
 },{signal});
 // Native horizontal scrolling and touch swipes only; vertical wheel input stays vertical.
 track.addEventListener('wheel',event=>{
  if(Math.abs(event.deltaX)>Math.abs(event.deltaY))interruptMotion();
 },{passive:true,signal});
 track.addEventListener('scroll',()=>{
  if(working()){track.scrollTo({left:selected*track.clientWidth,behavior:'instant'});return;}
  if(motion)return;
  if(scrollFrame)return;
  scrollFrame=requestAnimationFrame(()=>{
   scrollFrame=0;if(disposed||motion||working()||!track.clientWidth)return;
   const index=Math.round(track.scrollLeft/track.clientWidth);
   if(index!==selected){update(index);disposeFilm.select?.(homeStories[index].id==='target'?'focus':homeStories[index].id);}
  });
 },{passive:true,signal});
 // One clock drives all three surfaces. Manual intent locks the product while its animation continues.
 disposeFilm=mountFilm(root,{initialScene:homeStories[selected].id==='target'?'focus':homeStories[selected].id,onSceneChange:scene=>{const index=homeStories.findIndex(story=>story.id===(scene==='focus'?'target':scene));if(index!==selected&&!working())go(index,{automatic:true});},canSelect:()=>!working()});
 demoStage=root.querySelector('.fm-stage');demoFooter=root.querySelector('.fh-film-footer');
 if(demoStage&&demoFooter){const slot=slides[selected].querySelector('[data-demo-slot]');slot?.append(demoStage,demoFooter);}
 root.addEventListener('focusin',event=>{if(event.target.closest('[data-home-track],.hc-tabs'))disposeFilm.hold?.();},{signal});
 const disposeSwipe=mountHeroSwipe(root.querySelector('.fh-home-film-hero'),{onSwipe:direction=>go((selected+direction+slides.length)%slides.length),canSwipe:()=>!working()&&!opened.has(selected)});
 const readingObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))disposeFilm.hold?.();},{threshold:.25,rootMargin:'0px 0px -30% 0px'}):null;
 readingObserver?.observe(track);
 let width=track.clientWidth;
 const resize=new ResizeObserver(()=>{
  sizeTrack();
  if(track.clientWidth===width){positionIndicator();return;}width=track.clientWidth;
  stopMotion();cancelAnimationFrame(scrollFrame);scrollFrame=0;
  cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{if(!disposed){track.scrollTo({left:selected*width,behavior:'instant'});update(selected,{announce:false});}});
 });
 tabs.forEach(tab=>resize.observe(tab));
 slides.forEach(slide=>resize.observe(slide));
 resize.observe(track);
 frame=requestAnimationFrame(()=>{if(!disposed){track.scrollTo({left:selected*track.clientWidth,behavior:'instant'});update(selected,{announce:false});}});
 return ()=>{disposed=true;disposeSwipe();cancelAnimationFrame(revealFrame);disposeFilm();readingObserver?.disconnect();events.abort();clearTimeout(indicatorTimer);indicator?.classList.remove('is-gliding');stopMotion();cancelAnimationFrame(scrollFrame);cancelAnimationFrame(frame);resize.disconnect();for(const dispose of controllers.values())dispose();};
}
