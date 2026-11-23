import {comparisonBaseline} from './playground-config.js';
import {runFile} from './playground-jobs.js';

// PRE returns a matched enrollment ID rather than the realtime name field.
// Resolve only that server-confirmed ID against voices visible to this account.
export function speakerLabel(utterance,voices=[]){
 const matched=utterance.fourhz_enrollment_id&&voices.find(voice=>String(voice.enrollment_id||voice.id)===String(utterance.fourhz_enrollment_id));
 return utterance.fourhz_speaker_name||matched?.name||utterance.speaker||utterance.speaker_label||'';
}

// Both requests receive the exact same File. Publish each result independently,
// so a failed or slower request cannot hide the successful transcript.
export async function compareFile(options,{onUpdate=()=>{},run=runFile}={}){
 const baseline=comparisonBaseline(options.capability);
 if(!baseline)throw new Error('Unsupported comparison');
 const states=[{status:options.skipPrimary?'unavailable':'pending'},{status:'pending'}];
 const publish=()=>onUpdate(states.map(state=>({...state})));
 publish();
 await Promise.allSettled([options,{...options,capability:baseline,parameters:options.parameters?.denoisePercent==null?{}:{denoisePercent:options.parameters.denoisePercent}}].map(async(request,index)=>{
  if(index===0&&options.skipPrimary)return;
  request={...request,
   ...(options.onUploadProgress?{onUploadProgress:event=>{if(!options.signal?.aborted)options.onUploadProgress({...event,index,lane:index});}}:{}),
   ...(options.onProcessingProgress?{onProcessingProgress:event=>{if(!options.signal?.aborted)options.onProcessingProgress({...event,index,lane:index});}}:{})};
  try{const value=await run(request);states[index]={status:'complete',value};}
  catch(error){states[index]={status:'failed',error};}
  if(!options.signal?.aborted)publish();
 }));
 return {comparison:states};
}
