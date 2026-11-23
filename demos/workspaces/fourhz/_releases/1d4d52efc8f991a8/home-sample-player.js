import {sampleAudio} from './home-sample-data.js';
export const sampleVoices=[
 {name:'You',initial:'Y',text:'Move next week’s meeting to Wednesday afternoon.'},
 {name:'Alex',initial:'A',text:'My coffee is ready. Thanks!'},
 {name:'Sam',initial:'S',text:'Let’s catch up after lunch.'}
];
export const galleryKeys=['speaker-0','speaker-1','speaker-2','gallery-3','gallery-4','gallery-5','gallery-6','gallery-7'];
export const sampleFeelings=[
 {key:'joy',name:'Joy',text:'I really like this idea.',tone:'Bright and assured, with a smile in the voice.',cues:['Bright energy','Lively pace','Rising inflection']},
 {key:'frustration',name:'Frustration',text:'We have been waiting all morning.',tone:'Tense and emphatic, with stress on the waiting.',cues:['Tense delivery','Firm emphasis','Clipped phrasing']},
 {key:'calm',name:'Calm',text:'Take your time. We can work through this.',tone:'Soft and steady, with an unhurried delivery.',cues:['Soft delivery','Steady pace','Gentle emphasis']}
];
export function sampleVoicesFor(locale){return sampleVoices.map((v,i)=>({...v,name:locale==='zh-CN'?['你','亚历克斯','山姆'][i]:v.name,initial:locale==='zh-CN'?['你','亚','山'][i]:v.initial,text:locale==='zh-CN'?['把下周的会议改到星期三下午。','我的咖啡好了，谢谢！','午饭后我们再聊。'][i]:v.text}));}
export function sampleFeelingsFor(locale){return sampleFeelings.map((v,i)=>locale!=='zh-CN'?v:{...v,text:['我真的很喜欢这个想法。','我们已经等了一整个上午。','慢慢来，我们可以一起解决。'][i],name:['喜悦','沮丧','平静'][i],tone:['明亮而笃定，声音中带着笑意。','紧绷而强烈，着重强调等待。','柔和而平稳，语速从容。'][i],cues:[['明亮有活力','轻快节奏','上扬语调'],['声音紧绷','重音明确','短促表达'],['柔和表达','平稳节奏','轻柔重音']][i]});}
export const sampleSourceText=sampleAudio.human.text;
export const sampleSourceTextFor=locale=>locale==='zh-CN'?'奎尔特先生的表达方式，与他讲述的内容同样引人入胜。':sampleSourceText;
const speakerIcon='<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m9 4-4 3H2v6h3l4 3V4Zm4 3c2 1 2 5 0 6m3-9c4 3 4 9 0 12" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const L=(locale,zh,en)=>locale==='zh-CN'?zh:en;
export function sampleTransport(scene,locale='en'){
 return `<div class="sample-transport" data-sample-transport="${scene}" data-locale="${locale}"><button type="button" data-sample-play="${scene}">${speakerIcon}<span>${L(locale,'试听','Listen')}</span></button></div>`;
}
export function sampleChoices(scene,locale='en'){
 if(scene==='focus')return `<div class="sample-choices" role="group" aria-label="${L(locale,'选择试听声音','Choose sample voice')}"><button type="button" data-sample-mode="mix" aria-pressed="false">${L(locale,'所有声音','All voices')}</button>${sampleVoicesFor(locale).map((v,i)=>`<button type="button" data-sample-speaker="${i}" aria-pressed="${i===0}">${v.name}</button>`).join('')}</div>`;
 if(scene==='emotion')return `<div class="sample-choices" role="group" aria-label="${L(locale,'选择情绪样例','Choose emotion sample')}">${sampleFeelings.map((v,i)=>`<button type="button" data-sample-feeling="${i}" aria-pressed="${i===0}">${L(locale,['喜悦','沮丧','平静'][i],v.name)}</button>`).join('')}</div>`;
 return `<div class="sample-choices" role="group" aria-label="${L(locale,'对比声音来源','Compare sample sources')}"><button type="button" data-sample-source="human" aria-pressed="true">${L(locale,'真人录音','Recorded voice')}</button><button type="button" data-sample-source="synthetic" aria-pressed="false">${L(locale,'合成语音','Synthetic voice')}</button></div>`;
}
export function sampleKey(state){if(state.gallerySpeaker!=null)return galleryKeys[state.gallerySpeaker];return state.scene==='focus'?(state.mode==='mix'?'mixture':`speaker-${state.speaker}`):state.scene==='emotion'?sampleFeelings[state.feeling].key:state.source;}
export function sampleProgress(state){if(state.gallerySpeaker!=null)return Math.min(1,state.time/sampleAudio[sampleKey(state)].duration);const meta=sampleAudio[sampleKey(state)],start=state.scene==='focus'?sampleAudio[`speaker-${state.speaker}`].start:0,end=state.scene==='focus'?sampleAudio[`speaker-${state.speaker}`].end:meta.duration;return Math.max(0,Math.min(1,(state.time-start)/(end-start)));}
export function mountSamplePlayer(root,{audio,onSelect=()=>{},onProgress=()=>{},canPlay=()=>true}={}){
 const events=new AbortController(),{signal}=events;
 const all=selector=>[...root.querySelectorAll(selector)];
 const controls=all('[data-sample-play],[data-sample-seek],[data-sample-mode],[data-sample-speaker],[data-sample-feeling],[data-sample-source],[data-gallery-speaker]');
 let state={scene:'focus',speaker:0,feeling:0,source:'human',gallerySpeaker:null,mode:'solo',enabled:false,playing:false,started:false,time:0,error:false,blocked:false};
 let disposed=false,locked=false,frame=0,ticket=0,pendingSeek=0,loadedKey='';
 audio.muted=true;audio.defaultMuted=true;audio.loop=false;
 const stamp=seconds=>`0:${String(Math.floor(seconds||0)).padStart(2,'0')}`;
 function emit(){
  const meta=sampleAudio[sampleKey(state)];
  all('[data-sample-play]').forEach(button=>{const active=button.dataset.samplePlay===state.scene;const zh=button.closest('[data-locale]')?.dataset.locale==='zh-CN';button.querySelector('span').textContent=active&&state.playing?(zh?'暂停试听':'Pause audio'):(zh?'试听':'Listen');button.setAttribute('aria-pressed',String(active&&state.playing));});
  all('[data-sample-seek]').forEach(input=>{input.value=input.dataset.sampleSeek===state.scene?String(state.time/meta.duration*100):'0';});
  all('[data-sample-time]').forEach(label=>{label.textContent=label.dataset.sampleTime===state.scene?`${stamp(state.time)} / ${stamp(meta.duration)}`:'0:00';});
  all('[data-sample-speaker]').forEach(button=>button.setAttribute('aria-pressed',String(state.mode==='solo'&&Number(button.dataset.sampleSpeaker)===state.speaker)));
  all('[data-sample-mode]').forEach(button=>button.setAttribute('aria-pressed',String(state.mode===button.dataset.sampleMode)));
  all('[data-sample-feeling]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.sampleFeeling)===state.feeling)));
  all('[data-sample-source]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.sampleSource===state.source)));
  all('[data-sample-illustration]').forEach(art=>{const active=art.dataset.sampleIllustration===state.scene;art.dataset.speaker=String(state.gallerySpeaker??state.speaker);art.querySelectorAll?.('[data-route]').forEach(route=>route.classList.toggle('is-selected',Number(route.dataset.route)===(state.gallerySpeaker??state.speaker)));art.querySelectorAll?.('[data-person]').forEach(person=>person.classList.toggle('is-selected',Number(person.dataset.person)===(state.gallerySpeaker??state.speaker)));art.dataset.mode=state.mode;art.dataset.feeling=String(state.feeling);art.dataset.source=state.source;art.dataset.playing=String(active&&state.playing);art.style.setProperty('--sample-energy',active?String(Math.min(1,meta.energy[Math.floor(state.time/meta.duration*meta.energy.length)]||0)):'0');});
  all('[data-gallery-speaker]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.gallerySpeaker)===(state.gallerySpeaker??state.speaker))));
  all('[data-sample-caption]').forEach(caption=>{const scene=caption.dataset.sampleCaption,locale=caption.closest('[data-locale]')?.dataset.locale;caption.textContent=scene==='focus'?sampleVoicesFor(locale)[state.speaker].text:scene==='emotion'?sampleFeelingsFor(locale)[state.feeling].text:sampleSourceTextFor(locale);});
  all('[data-sample-output-label]').forEach(node=>{const zh=node.closest('[data-locale]')?.dataset.locale==='zh-CN';node.textContent=state.mode==='mix'?(zh?'多人声音汇聚':'All voices, before selection'):(zh?'只听选中的声音':'Only the selected voice');});
  all('[data-sample-error]').forEach(node=>{node.hidden=!state.error;});
  onProgress({...state,progress:sampleProgress(state)});
 }
 function stop(){++ticket;cancelAnimationFrame(frame);frame=0;audio.pause();audio.muted=true;state.playing=false;state.enabled=false;}
 function tick(){frame=0;if(disposed||!state.playing)return;state.time=audio.currentTime||0;emit();frame=requestAnimationFrame(tick);}
 function load(){
  const key=sampleKey(state);if(loadedKey===key)return;
  loadedKey=key;audio.src=sampleAudio[key].src;audio.load();
 }
 async function play(){
  if(disposed||locked||!canPlay()||document.hidden)return;
  stop();const current=++ticket;state.error=false;state.blocked=false;audio.muted=false;
  if(state.time>=sampleAudio[sampleKey(state)].duration-.08)state.time=0;
  pendingSeek=state.time;load();if(audio.readyState>0)audio.currentTime=pendingSeek;
  emit();
  try{await audio.play();if(current!==ticket||disposed)return;state.enabled=true;state.playing=true;state.started=true;emit();frame=requestAnimationFrame(tick);}
  catch(error){if(current!==ticket||disposed)return;state.playing=false;state.blocked=error?.name==='NotAllowedError';state.error=!state.blocked;state.enabled=false;audio.muted=true;emit();}
 }
 function select(scene,patch={},playNow=false){
  if(disposed||locked||!canPlay())return;
  const time=patch.gallerySpeaker!=null?(sampleAudio[galleryKeys[patch.gallerySpeaker]].start||0):patch.mode&&state.playing?state.time:0;stop();state={...state,gallerySpeaker:null,...patch,scene,time,started:false,error:false};
  if(scene==='focus'&&patch.speaker!==undefined)state.mode='solo';
  onSelect({...state});emit();if(playNow)void play();
 }
 all('[data-sample-play]').forEach(button=>button.addEventListener('click',()=>{if(locked||!canPlay())return;const scene=button.dataset.samplePlay;if(scene===state.scene&&state.playing){stop();emit();}else{if(scene!==state.scene)select(scene,{},false);onSelect({...state});void play();}},{signal}));
 all('[data-sample-seek]').forEach(input=>input.addEventListener('input',()=>{if(locked||!canPlay())return;const position=Number(input.value)/100;if(state.scene!==input.dataset.sampleSeek)select(input.dataset.sampleSeek,{},false);state.time=position*sampleAudio[sampleKey(state)].duration;pendingSeek=state.time;load();if(audio.readyState>0)audio.currentTime=pendingSeek;state.started=true;onSelect({...state});emit();},{signal}));
 all('[data-gallery-speaker]').forEach(button=>{const activate=()=>{const index=Number(button.dataset.gallerySpeaker);if(index>=0&&index<galleryKeys.length)select('focus',{gallerySpeaker:index});};button.addEventListener('click',activate,{signal});button.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();activate();}},{signal});});
 all('[data-sample-speaker],[data-film-voice]').forEach(button=>button.addEventListener('click',()=>select('focus',{speaker:Number(button.dataset.sampleSpeaker??button.dataset.filmVoice)}),{signal}));
 all('[data-sample-feeling],[data-film-feeling]').forEach(button=>button.addEventListener('click',()=>select('emotion',{feeling:Number(button.dataset.sampleFeeling??button.dataset.filmFeeling)}),{signal}));
 all('[data-sample-mode]').forEach(button=>button.addEventListener('click',()=>select('focus',{mode:button.dataset.sampleMode}),{signal}));
 all('[data-sample-source]').forEach(button=>button.addEventListener('click',()=>select('detect',{source:button.dataset.sampleSource}),{signal}));
 audio.addEventListener('loadedmetadata',()=>{audio.currentTime=Math.min(pendingSeek,Number.isFinite(audio.duration)?audio.duration:pendingSeek);},{signal});
 audio.addEventListener('ended',()=>{stop();state.time=sampleAudio[sampleKey(state)].duration;emit();},{signal});
 audio.addEventListener('error',()=>{stop();state.error=true;state.enabled=false;audio.muted=true;emit();},{signal});
 document.addEventListener('visibilitychange',()=>{if(document.hidden){stop();emit();}},{signal});
 const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{if(!entries[0].isIntersecting){stop();emit();}},{threshold:0}):null;observer?.observe(root);
 emit();
 return {get state(){return {...state}},select,pause(){stop();emit();},scene(scene,{manual=false}={}){if(scene===state.scene)return;if(manual)select(scene);else{stop();state={...state,gallerySpeaker:null,scene,time:0,started:false};emit();}},toggleSound(){if(state.enabled){stop();state.enabled=false;audio.muted=true;emit();}else{onSelect({...state});void play();}},lock(value){locked=value;controls.forEach(el=>{el.disabled=value;el.setAttribute('aria-disabled',String(value));});if(value){stop();state.enabled=false;audio.muted=true;emit();}},dispose(){disposed=true;stop();events.abort();observer?.disconnect();audio.removeAttribute('src');audio.load();}};
}
