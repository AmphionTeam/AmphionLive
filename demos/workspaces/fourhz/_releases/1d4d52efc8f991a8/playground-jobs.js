import {resultPayload} from './postprocess-results.js';
import {proxy,hasToken} from './portal-api.js';
import {asrParameters,taskState,emotionSyncMaxSeconds} from './playground-config.js';
import {audioFileToWav,isRawPCM} from './reused/audio.js';
export function pause(ms,signal){return new Promise((resolve,reject)=>{if(signal?.aborted){reject(signal.reason);return;}const onAbort=()=>{clearTimeout(timer);reject(signal.reason||new DOMException('Aborted','AbortError'));};const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},ms);signal?.addEventListener('abort',onAbort,{once:true});});}
export function processingProgress(result,phase='processing'){
 const payload=resultPayload(result),text=payload.text||payload.transcript||(Array.isArray(payload.utterances)?payload.utterances.map(utterance=>typeof utterance?.text==='string'?utterance.text:'').join(''):'');
 return {phase,status:result?.status||'',transcriptCount:typeof text==='string'?Array.from(text).length:0,...(Array.isArray(payload.utterances)?{segmentCount:payload.utterances.length}:{})};
}
export async function pollJob(path,{signal,apiKeyId,onProgress=()=>{},onProcessingProgress=()=>{},maxPolls=150,wait=pause}={}){
 for(let i=0;i<maxPolls;i++){
  const result=await proxy(path,{method:'GET',signal,apiKeyId});onProgress(result);
  const state=taskState(result);onProcessingProgress(processingProgress(result,state==='complete'?'complete':state==='failed'?'failed':'processing'));if(state==='complete')return result;
  if(state==='failed')throw new Error(typeof result.error==='string'?result.error:result.error?.message||result.message||'Task failed / 任务失败');
  await wait(2000,signal);
 }
 throw new Error('任务仍在处理，请保留任务 ID 后查询 / Task still processing. Keep its ID and check again.');
}
export async function runFile(options){
 try{const result=await runFileTask(options);options.onProcessingProgress?.(processingProgress(result,'complete'));return result;}
 catch(error){if(!options.signal?.aborted)options.onProcessingProgress?.({phase:'failed',error:error.message});throw error;}
}
async function runFileTask({capability,transport,file,parameters={},signal,apiKeyId,onProgress=()=>{},onUploadProgress,onProcessingProgress}){
 const reportProcessing=onProcessingProgress||(()=>{});
 const reportUpload=onUploadProgress||onProcessingProgress?event=>{onUploadProgress?.(event);if(event.phase==='processing')reportProcessing({phase:'processing',transcriptCount:0});}:undefined;
 if(!file?.size)throw new Error('请选择非空音频文件 / Choose a non-empty audio file');
 if(capability==='deepfake'&&file.size>25*1024*1024)throw new Error('鉴伪文件上限为 25 MB / Detection limit: 25 MB');
 if(file.size>50*1024*1024)throw new Error('体验页文件上限为 50 MB / Playground limit: 50 MB');
 if(!hasToken()||isRawPCM(file)){
  const wav=await audioFileToWav(file);if(!hasToken()&&wav.durationMs>300000)throw new Error('访客音频最长 5 分钟 / Guest audio limit: 5 minutes');file=wav.file;
 }
 const form=new FormData();
 if(['standard','diarization','identified','target'].includes(capability)){
  const fields=asrParameters(capability,transport,parameters);
  if(transport==='sync'){
   const wav=await audioFileToWav(file);if(wav.durationMs<80||wav.durationMs>15000)throw new Error('SYNC 音频须为 80ms–15s；更长音频请使用预录音 PRE / SYNC requires 80ms–15s; use Pre-recorded for longer audio');
   form.set('audio',wav.file,wav.file.name);return proxy('/v1/asr/sync',{body:form,fields:{config:JSON.stringify(fields)},signal,apiKeyId,onUploadProgress:reportUpload});
  }
  if(transport!=='prerecorded')throw new Error('Use realtime recorder');
  form.set('file',file,file.name);form.set('body_mode','raw_file');
  const upload=await proxy('/v1/asr/pre-recorded/upload',{body:form,signal,apiKeyId,onUploadProgress:reportUpload});
  if(!upload.upload_url)throw new Error('Missing upload_url');
  reportProcessing({phase:'processing',transcriptCount:0});
  const job=await proxy('/v1/asr/pre-recorded/transcript',{fields:{audio_url:upload.upload_url,...fields},signal,apiKeyId});
  if(!job.id)throw new Error('Missing transcript ID');onProgress(job);reportProcessing(processingProgress(job));
  return pollJob('/v1/asr/pre-recorded/transcript/'+encodeURIComponent(job.id),{signal,apiKeyId,onProgress,onProcessingProgress:reportProcessing});
 }
 if(capability==='deepfake'){
  if(transport!=='sync')throw new Error('人声鉴伪仅支持同步调用 / Detection requires SYNC');
  if(file.size>25*1024*1024)throw new Error('鉴伪文件上限为 25 MB / Detection limit: 25 MB');
  if(!/\.(wav|mp3|m4a|flac)$/i.test(file.name))throw new Error('鉴伪支持 WAV、MP3、M4A、FLAC / Detection supports WAV, MP3, M4A, FLAC');
  const requestedModel=parameters.model??'general';
  const model=['general','telephone'].includes(requestedModel)?requestedModel:null;
  if(!model)throw new Error('请选择有效的鉴伪模型 / Choose a valid detection model');
  const threshold=Number(parameters.threshold??(0.9));
  if(!Number.isFinite(threshold)||threshold<=0||threshold>=1)throw new Error('阈值须大于 0 且小于 1 / Threshold must be between 0 and 1');
  const form=new FormData();form.set('audio',file,file.name);form.set('threshold',String(threshold));form.set('model',model);
  return proxy('/v1/detect/sync',{body:form,signal,apiKeyId,onUploadProgress:reportUpload});
 }
 const e2v=capability==='e2v';if(!e2v&&capability!=='emotion_file')throw new Error('Unsupported file capability');
 if(transport==='sync'){const wav=await audioFileToWav(file);if(wav.durationMs<80||wav.durationMs>emotionSyncMaxSeconds*1000)throw new Error(`SYNC 音频须为 80ms–${emotionSyncMaxSeconds}s；更长音频请使用预录音 PRE / SYNC requires 80ms–${emotionSyncMaxSeconds}s; use Pre-recorded for longer audio`);file=wav.file;}
 form.set(e2v?'file':'audio',file,file.name);
 const mode=transport==='sync'?'sync':'pre-recorded';
 const job=await proxy(`/v1/${e2v?'emotion-recognition':'emotion-captioning'}/${mode}`,{body:form,fields:e2v?{}:{mode:parameters.emotionMode||'sec',language:parameters.language||'zh'},signal,apiKeyId,onUploadProgress:reportUpload});
 if(transport==='sync'){if(job.task_id||taskState(job)==='pending'&&!(job.result||job.best_label||job.top_emotions))throw new Error('SYNC must return a final result');return job;}
 if(taskState(job)==='complete'||job.result||(e2v&&(job.best_label||Array.isArray(job.top_emotions))))return job;
 const taskId=job.task_id||job.job_id||job.id;if(!taskId)throw new Error('Missing task ID');
 onProgress(job);reportProcessing(processingProgress(job));return pollJob('/v1/tasks/'+encodeURIComponent(taskId),{signal,apiKeyId,onProgress,onProcessingProgress:reportProcessing});
}
