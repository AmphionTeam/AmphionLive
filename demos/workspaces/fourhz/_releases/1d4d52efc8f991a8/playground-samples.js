// Samples are inputs to the real API, never prerecorded model responses.
import {proxy,getIdentityRevision} from './portal-api.js';
import {runFile} from './playground-jobs.js';
import {compareFile} from './file-comparison.js';

export const officialSamples={
 target:{src:'/assets/samples/mixture.wav',reference:'/assets/samples/target-reference.wav',name:'4hz-multiple-speakers.wav',title:['三人交叠的合成语音','Three overlapping synthetic voices']},
 e2v:{src:'/assets/samples/joy.wav',name:'4hz-emotion-sample.wav',title:['带喜悦语气的合成语音','Synthetic speech with a joyful tone']},
 emotion_file:{src:'/assets/samples/joy.wav',name:'4hz-emotion-sample.wav',title:['带喜悦语气的合成语音','Synthetic speech with a joyful tone']},
 deepfake:{src:'/assets/samples/synthetic.wav',name:'4hz-synthetic-sample.wav',title:['已知来源的合成语音','Synthetic speech with known provenance']},
 standard:{src:'/assets/samples/human.wav',name:'4hz-recorded-sample.wav',title:['公开有声书录音（英语）','Public audiobook recording (English)']}
};
export async function loadOfficialSample(capability,{signal,fetcher=fetch}={}){
 const sample=officialSamples[capability];
 if(!sample)throw new Error('Unsupported sample');
 const file=async(src,name)=>{
  const response=await fetcher(src,{signal});
  if(!response.ok)throw new Error('Sample audio unavailable / 示例音频暂不可用');
  const blob=await response.blob();
  if(!blob.size)throw new Error('Empty sample audio / 示例音频为空');
  return new File([blob],name,{type:'audio/wav'});
 };
 const [audio,reference]=await Promise.all([file(sample.src,sample.name),sample.reference?file(sample.reference,'4hz-target-reference.wav'):null]);
 return {file:audio,reference};
}

export async function analyzeOfficialSample({capability,file,reference,apiKeyId,parameters={},signal,onUpdate=()=>{},onCleanupFailure=()=>{},formatError=error=>error?.message||String(error)},
 {api=proxy,run=runFile,identity=getIdentityRevision}={}){
 const revision=identity();
 const options={capability,file,apiKeyId,transport:'sync',parameters,signal};
 if(capability==='target'){
  let enrollmentId;
  try{
   signal?.throwIfAborted();
   if(!reference?.size)throw new Error('Missing sample reference');
   const form=new FormData();form.append('audio',reference,reference.name);
   const voice=await api('/v1/speaker-enrollments',{body:form,fields:{name:'4Hz sample voice',scope:'api_key'},apiKeyId,signal});
   enrollmentId=voice.enrollment_id||voice.id;
   if(!/^[A-Za-z0-9_-]{1,128}$/.test(enrollmentId||''))throw new Error('Sample enrollment failed / 示例声纹未创建成功');
   signal?.throwIfAborted();
   return await compareFile({...options,parameters:{...parameters,enrollmentId}}, {run,onUpdate});
  }finally{
   if(enrollmentId&&identity()===revision){
    try{await api('/v1/speaker-enrollments/'+encodeURIComponent(enrollmentId),{method:'DELETE',apiKeyId,signal:AbortSignal.timeout(10000)});}
    catch{onCleanupFailure(enrollmentId);}
   }
  }
 }
 if(capability==='e2v'||capability==='emotion_file'){
  const responses=await Promise.allSettled(['e2v','emotion_file'].map(kind=>run({...options,capability:kind})));
  signal?.throwIfAborted();
  if(responses.every(part=>part.status==='rejected'))throw responses[0].reason;
  const part=value=>value.status==='fulfilled'?{value:value.value}:{error:formatError(value.reason)};
  return {sentiment:{labels:part(responses[0]),description:part(responses[1])}};
 }
 return run(options);
}
