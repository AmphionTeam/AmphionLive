import {getLocale} from './i18n.js';

const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const text=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const rendered=new WeakMap();

export function initialSpeakerDiscovery(){return {sessionId:'',speakers:[],previews:new Map()};}

export function reduceSpeakerDiscovery(state,event){
 if(event?.type==='Begin')return initialSpeakerDiscovery();
 if(event?.type==='FourHzSpeakerRoster'){
  const speakers=Array.isArray(event.speakers)?event.speakers.map(String).slice(0,8):[],active=new Set(speakers),previews=new Map([...state.previews].filter(([speaker])=>active.has(speaker)));
  return {...state,sessionId:event.session_id||state.sessionId,speakers,previews};
 }
 if(event?.type!=='FourHzSpeakerPreview'||!event.speaker)return state;
 const previews=new Map(state.previews);previews.set(String(event.speaker),event);
 return {...state,sessionId:event.session_id||state.sessionId,previews};
}

export function renderSpeakerDiscovery(root,state,{status='ready'}={}){
 const previous=rendered.get(root),locale=getLocale();
 if(previous?.state===state&&previous.status===status&&previous.locale===locale)return;
 rendered.set(root,{state,status,locale});
 const speakers=state.speakers.filter(speaker=>state.previews.has(speaker));
 if(!speakers.length){
  const message=status==='complete'?text('本次音频没有确认出足够可信的说话人。','No speaker reached the confidence threshold in this audio.'):status==='recording'?text('继续对话。证据足够后，说话人和试听片段会出现在这里。','Keep talking. Confirmed speakers and preview clips will appear here.'):text('开始录音后，将在这里显示已确认的说话人。','Start recording to see confirmed speakers here.');
  root.innerHTML=`<p class="speaker-discovery-empty">${message}</p>`;return;
 }
 root.innerHTML=`<div class="speaker-discovery-summary"><strong>${text('已确认说话人','Confirmed speakers')}</strong><span>${speakers.length} / 8</span></div><div class="speaker-discovery-grid">${speakers.map(speaker=>{
  const preview=state.previews.get(speaker),duration=Number(preview.duration_seconds)||0,quality=Math.max(0,Math.min(1,Number(preview.quality_score)||0));
  const audio=String(preview.audio||'').replace(/[^A-Za-z0-9+/=]/g,'');
  return `<article class="speaker-discovery-item"><div><span class="speaker-discovery-avatar">${escape(speaker)}</span><div><h3>${text('说话人','Speaker')} ${escape(speaker)}</h3><p>${duration.toFixed(1)}s · ${text('质量','Quality')} ${Math.round(quality*100)}%</p></div></div>${audio?`<audio controls preload="none" src="data:audio/wav;base64,${audio}"></audio>`:''}</article>`;
 }).join('')}</div>`;
}
