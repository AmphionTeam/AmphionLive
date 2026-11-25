// Shared presentation for realtime and file ASR enhancements. Never infer a
// successful translation from the requested language or the fallback `text`.
const text=value=>typeof value==='string'?value:'';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ordered=values=>Object.entries(values||{}).sort((a,b)=>Number(a[0])-Number(b[0])).map(([,value])=>value);
export const emotionText=value=>typeof value==='string'?value:text(value?.text)||text(value?.label);
export function resultPayload(value){
 let payload=value||{};
 for(let i=0;i<3;i++){const next=payload.result||payload.data;if(!next||typeof next!=='object'||Array.isArray(next))break;payload=next;}
 return payload;
}
export function reducePostprocess(state,event){
 const next={...state,postprocess:{...state.postprocess,...event}};
 if(event.event==='emotion.bucket'||event.type==='emotion.bucket'){
  const index=event.bucket_id??event.segment_index;
  const key=Number.isInteger(index)&&index>=0?index:Object.keys(state.emotionBuckets||{}).length;
  next.emotionBuckets={...state.emotionBuckets,[key]:event.emotion};
 }
 if(event.event==='postprocess.delta'||event.type==='postprocess.delta'){
  const value=text(event.text)||text(event.delta),translation=event.postprocess_mode==='translation';
  const field=translation?'translatedSegments':'processedSegments';
  if(event.phase==='final'&&value&&!Number.isInteger(event.segment_index))next.postprocess[translation?'translated_text':'cleaned_text']=value;
  else if(Number.isInteger(event.segment_index)&&event.segment_index>=0)next[field]={...state[field],[event.segment_index]:value};
 }
 return next;
}
export function enhancementResults(session,requested={}){
 const hotwords=!!text(requested.hotwordPoolId).trim()||(Array.isArray(requested.keyterms)?requested.keyterms.some(term=>text(term).trim()):!!text(requested.keyterms).trim());
 const cleanupEnabled=!!requested.cleanupLevel&&requested.cleanupLevel!=='off';
 const pp=session.postprocess||{},finished=['complete','failed'].includes(session.status);
 const values={cleanup:text(pp.cleaned_text)||ordered(session.processedSegments).join('\n'),translation:text(pp.translated_text)||ordered(session.translatedSegments).join('\n'),emotion:ordered(session.emotionBuckets||pp.emotions).map(emotionText).filter(Boolean).at(-1)||emotionText(pp.text_emotion)};
 return ['cleanup','translation','emotion'].map(kind=>{
  const enabled=kind==='cleanup'?cleanupEnabled||hotwords:kind==='translation'?requested.translate:requested.textEmotion;
  const status=pp[kind==='emotion'?'emotion_status':kind+'_status'];
  // A raw-only fallback is the transcript, not an enhancement result.
  const value=status==='degraded_raw_only'?'':values[kind];
  const succeeded=['completed','succeeded','done'].includes(status);
  const failed=['failed','error','timeout','skipped','unavailable','degraded'].includes(status)||text(status).startsWith('degraded_')||session.status==='failed'&&!succeeded;
  const finalValue=kind==='emotion'?value:text(pp[kind==='translation'?'translated_text':'cleaned_text']);
  const state=failed?'unavailable':value?(finalValue&&(finished||succeeded)?'complete':finished?'partial':'preview'):finished?'missing':session.status==='ready'?'ready':'pending';
  return {kind,value,hotwordOnly:kind==='cleanup'&&hotwords&&!cleanupEnabled,combinedOnly:!!session.combinedOnly,language:kind==='translation'?text(pp.target_language)||text(requested.targetLanguage):'',visible:!!enabled||!!values[kind]||!!status,state};
 }).filter(item=>item.visible);
}
// Keep completed results tied to their request, but reveal newly enabled options.
export function visibleEnhancements(session,nextRequested={}){
 return enhancementResults(session,session.enhancements||nextRequested);
}

export function fileEnhancementSession(result){
 const payload=resultPayload(result);
 return {status:'complete',postprocess:payload,emotionBuckets:payload.emotion_buckets||payload.emotions,combinedOnly:!!text(payload.text)&&!text(payload.cleaned_text)&&!text(payload.translated_text)};
}
// Translations carry their own language: set lang (so CJK glyphs follow the
// target language, not the page's zh-CN) and dir (RTL scripts read right to left).
const rtlLanguages=new Set(['ar','he','iw','fa','ur','ps','yi','dv','ug','ckb','sd']);
export function textDirection(language=''){
 const tag=String(language||'').trim().replaceAll('_','-');
 const valid=/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/i.test(tag);
 const base=valid?tag.split('-')[0].toLowerCase():'';
 return `${valid?`lang="${escape(tag)}" `:''}dir="${rtlLanguages.has(base)?'rtl':'auto'}"`;
}
export function renderEnhancements(items,zh=true,{copyAttribute='data-enhancement-copy',copied=''}={}){
 const titles=zh?{cleanup:'清理结果',translation:'翻译结果',emotion:'文本情感'}:{cleanup:'Cleaned transcript',translation:'Translation',emotion:'Text emotion'};
 return items.map(item=>{
  const message=item.state==='ready'?(zh?'已开启，将用于下一次体验。':'Enabled for your next recording.'):
   item.state==='pending'?(zh?'正在处理，结果将在返回后显示。':'Processing. Results will appear when available.'):
   item.state==='preview'?(zh?'预览结果，正在等待最终结果。':'Preview. Waiting for the final result.'):
   item.state==='partial'?(zh?'仅收到预览结果，未收到最终结果，请核对原文。':'Only a preview was received, without a final result. Check the original.'):
   item.state==='unavailable'?(zh?'处理未完成，请核对原文或重试。':'Processing was incomplete. Check the original or retry.'):
   item.state==='missing'?(item.kind!=='emotion'&&item.combinedOnly?(zh?'接口仅返回综合文本，未提供此项的独立结果，请查看上方结果。':'The API returned combined text without a separate result for this option. See the result above.'):item.kind==='emotion'?(zh?'服务未返回独立的情感标签。':'The service returned no separate emotion labels.'):(zh?'服务未返回此项结果，请核对原文或重试。':'The service returned no result for this option. Check the original or retry.')):'';
  return `<section class="trial-enhancement" data-enhancement="${item.kind}"><header><h3>${item.hotwordOnly?(zh?'热词纠正结果':'Hotword-corrected transcript'):titles[item.kind]}${item.language?` · ${escape(item.language)}`:''}</h3>${item.value?`<button type="button" class="quiet" ${copyAttribute}="${item.kind}">${copied===item.kind?(zh?'已复制':'Copied'):(zh?'复制':'Copy')}</button>`:''}</header>${item.value?`<p ${textDirection(item.kind==='translation'?item.language:'')}>${escape(item.value)}</p>`:''}${message?`<p class="pg-hint" role="status">${message}</p>`:''}</section>`;
 }).join('');
}
export function fileResultText(result){
 const payload=resultPayload(result);
 const main=text(payload.text)||text(payload.transcript)||text(payload.best_label)||text(payload.label);
 const turns=Array.isArray(payload.utterances)?payload.utterances.map(u=>[text(u.fourhz_speaker_name)||text(u.speaker)||text(u.speaker_label),text(u.text)].filter(Boolean).join(': ')).join('\n'):'';
 const events=Array.isArray(payload.events)?payload.events.filter(e=>e.type==='final_emotion').map(e=>[text(e.label),text(e.text)].filter(Boolean).join(': ')):[];
 return [main,main!==text(payload.label)?text(payload.label):'',!main?turns:'',...events].filter(Boolean).join('\n');
}
