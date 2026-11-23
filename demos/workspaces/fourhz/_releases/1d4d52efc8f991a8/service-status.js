import {products} from './product-catalog.js';
import {productIntroductions} from './product-introductions.js';
export const serviceStates=['operational','degraded','unavailable','unknown'];
export function validateSnapshot(data){if(data?.schema_version!==3||!Array.isArray(data.components)||!data.components.length||!Number.isFinite(Date.parse(data.expires_at)))throw new Error('Unsupported or missing status snapshot');return data;}
export function snapshotFresh(data,now=Date.now(),failed=false){return !failed&&Boolean(data)&&Date.parse(data.expires_at)>now;}
export function currentState(data,now=Date.now(),failed=false){return snapshotFresh(data,now,failed)&&serviceStates.includes(data.state)?data.state:'unknown';}
export function availability(component,days){const value=component.availability_windows?.[String(days)];return {percent:value?.availability_pct??null,covered:value?.covered_days??0};}
export function historyDays(component,days,now=Date.now()){
 const byDate=new Map((component.history||[]).map(d=>[d.date,d]));const today=new Date(now);today.setUTCHours(0,0,0,0);
 return Array.from({length:days},(_,i)=>{const date=new Date(today.getTime()-(days-1-i)*86400000).toISOString().slice(0,10);return byDate.get(date)||{date,state:'unknown',availability_pct:null,complete:false,requests:0,active_minutes:0};});
}

// Public products, in the same order and with the same names as Product navigation.
// Do not substitute legacy ASR or generic ASR observations for target-speaker probes.
const serviceDefinitions=[
 {id:'detect',title:['AI 生成语音检测','Audio Deepfake Detection'],description:['检测录音中的 AI 合成语音迹象。','Check a recording for signs of AI-generated speech.'],sources:['deepfake']},
 {id:'target',title:['指定说话人语音识别','Target Speech Recognition'],description:['聚焦指定说话人，过滤噪声与重叠人声。','Focus transcription on one designated speaker amid noise and overlapping voices.'],sources:['asr_target_realtime','asr_target_pre_recorded','asr_target_sync'],measurementNote:['仅使用独立目标识别指标；预录指标表示提交接收，不代表异步任务完成。','Uses independent target-speaker metrics; pre-recorded observations measure submission acceptance, not asynchronous completion.']},
 {id:'standard',title:['语音转文字 API','Speech-to-Text API'],description:['将语音转换为文字，用于分析与实时语音 AI。','Turn speech into accurate text for analytics and real-time voice AI.'],sources:['asr_realtime','asr_pre_recorded','asr_sync']},
 {id:'emotion',title:['情绪分析','Sentiment Analysis'],description:['通过标签与文字描述分析语音情绪。','Analyze emotional tone in speech with labels and descriptions.'],sources:['e2v','e2v_prerecorded','emotion_file','emotion_sync','emotion_stream']}
];
export const documentedServices=serviceDefinitions.map(service=>{
 const product=productIntroductions.find(p=>p.id===service.id)||products.find(p=>p.id===service.id);
 return {...service,title:product.title,description:product.description};
});
export function combinedState(states){
 if(states.includes('unavailable'))return 'unavailable';
 if(states.includes('degraded'))return 'degraded';
 return states.length&&states.every(s=>s==='operational')?'operational':'unknown';
}
export function documentedStatus(snapshot,days,now=Date.now()){
 const products=new Map((snapshot?.products||[]).map(p=>[p.id,p]));
 const components=new Map((snapshot?.components||[]).map(c=>[c.id,c]));
 for(const product of products.values())for(const source of product.observations||[])components.set(source.id,source);
 return documentedServices.map(service=>{
  if(!service.sources.length)return {...service,state:'unknown',history:[]};
  const productState=products.get(service.id)?.state;
  const hasProductState=serviceStates.includes(productState);
  const sources=service.sources.map(id=>components.has(id)?{...components.get(id),state:!hasProductState&&components.get(id).traffic==='idle'?'unknown':components.get(id).state}:{id,state:'unknown',history:[]});
  if(sources.length===1)return {...sources[0],...service,state:hasProductState?productState:sources[0].state};
  const histories=sources.map(source=>historyDays(source,days,now));
  return {...service,state:hasProductState?productState:combinedState(sources.map(s=>s.state)),observations:sources,
   history:histories[0].map((day,i)=>({date:day.date,state:combinedState(histories.map(h=>h[i].state)),availability_pct:null,complete:histories.every(h=>h[i].complete)}))};
 });
}
