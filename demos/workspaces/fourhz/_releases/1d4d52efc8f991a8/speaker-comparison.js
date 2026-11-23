import {TrialExperience} from './trial-ui.js';
import {SharedRecording} from './shared-recording.js';
import {getLocale} from './i18n.js';
import {liveRecordingMarkup,paintPCMFrame} from './recording-meter.js';
import {audioUploadAccept} from './reused/audio.js';
import {AudioUploadState,renderAudioUpload,paintAudioUpload,paintAudioUploadProgress} from './audio-upload.js';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;

export function comparisonLabels(capability){return capability==='target'
 ? [L('目标说话人 · 使用声纹','Target voice · With voiceprint'),L('全部声音 · 不使用声纹','All voices · No voiceprint')]
 : [L('姓名 · 使用声纹','Names · With voiceprints'),L('说话人 A / B · 不使用声纹','Speakers A / B · No voiceprints')];}

export function comparisonUploadProgress(snapshots){
 const values=snapshots.filter(Boolean);if(!values.length)return null;
 const remaining=snapshots.filter(value=>value?.phase!=='failed');
 const pending=remaining.some(value=>!value||['preparing','ready','uploading'].includes(value.phase));
 const phase=pending?(values.some(value=>['uploading','processing','complete'].includes(value.phase))?'uploading':'preparing'):remaining.some(value=>value.phase==='processing')?'processing':values.some(value=>value.phase==='failed')?'failed':'complete';
 const percentages=remaining.map(value=>value?.percent);
 const percent=percentages.length&&percentages.every(Number.isFinite)?Math.min(...percentages):null;
 const metadata=values.find(value=>value.waveform?.length)||values[0];
 const segmentCount=values.some(value=>Number.isFinite(value.segmentCount))?values.reduce((sum,value)=>sum+(Number(value.segmentCount)||0),0):undefined;
 return {...metadata,phase,percent,segmentCount,transcriptCount:values.reduce((sum,value)=>sum+(Number(value.transcriptCount)||0),0)};
}

export class SpeakerComparison {
 constructor({apis,capability,getInputSampleRate=()=>16000,onStateChange=()=>{},onQuota=()=>{},onComplete=()=>{}}){
  Object.assign(this,{apis,capability,getInputSampleRate,onStateChange,onQuota,onComplete});this.trials=[];this.consumed=new Set();
 }
 get active(){return this.trials.some(trial=>trial?.active);}
 get pending(){return this.launching||this.trials.some(trial=>trial?.pending);}
 get finishing(){return !this.active&&this.trials.some(trial=>trial?.pending&&trial.session.status==='finishing');}
 get available(){return this.trials.filter(Boolean);}
 get requiredAllowance(){return this.available.length;}
 get info(){
  const trials=this.available;if(!trials.length||trials.some(trial=>!trial.info))return null;
  const remaining=trials.map(trial=>trial.info.remaining).filter(value=>value!=null);
  return {...trials[0].info,remaining:remaining.length?Math.min(...remaining):undefined};
 }
 get session(){return this.available.find(trial=>trial.session.status!=='ready')?.session||this.available[0]?.session;}
 get messageError(){return this.available.some(trial=>trial.messageError);}
 get message(){return this.available.find(trial=>trial.messageError)?.message||'';}
 updateDenoise(percent){for(const trial of this.available)trial.updateDenoise(percent);}
 action(action){if(action==='start')return this.start();if(action==='stop'){if(this.finishing){for(const trial of this.available)trial.cancelWaiting();return;}return this.stop();}}
 mount(root){
  this.root=root;this.disposed=false;const labels=comparisonLabels(this.capability);
  root.innerHTML=`<div data-comparison-controls></div><div data-upload-progress></div><div class="pg-comparison-grid">${labels.map((_,i)=>`<div class="pg-comparison-lane" data-comparison-lane="${i}"></div>`).join('')}</div>`;
  this.trials=this.apis.map((api,index)=>api?new TrialExperience({api,getInputSampleRate:this.getInputSampleRate,createRecorder:()=>this.recording.subscribe(),onStateChange:()=>this.sync(),onUploadUpdate:snapshot=>{this.uploadSnapshots[index]=snapshot;this.syncUpload();},onQuota:()=>{
   if(this.consumed.has(index))return;this.consumed.add(index);
   if(this.allowance!=null)this.onQuota(Math.max(0,this.allowance-this.consumed.size));
  }}):null);
  this.trials.forEach((trial,index)=>trial?.mount(root.querySelector(`[data-comparison-lane="${index}"]`),index===0&&this.capability==='target'?'owner':'transcribe',{presentation:'comparison',title:labels[index],manageReference:false}));
  if(!this.trials[0])root.querySelector('[data-comparison-lane="0"]').innerHTML=`<section class="trial-results"><header class="trial-result-header"><h2>${labels[0]}</h2><span>${L('尚未添加声纹','No voiceprint added')}</span></header><div class="trial-transcript"><p class="trial-empty">${L('可以先录音查看全部文字。添加声纹后，这里会显示目标说话人的结果。','Start recording to see the full transcript. Add a voiceprint to see the target speaker’s words here.')}</p></div></section>`;
  this.sync();
 }
 syncUpload(){
  if(this.disposed||!this.root?.isConnected)return;
  const snapshots=this.apis.flatMap((api,index)=>api?[this.uploadSnapshots?.[index]||null]:[]);
  const metadata=this.selection?.snapshot(),progress=comparisonUploadProgress(snapshots);
  const value=metadata?{...metadata,...progress,file:metadata.file,name:metadata.name,url:metadata.url,duration:metadata.duration,levels:metadata.levels}:this.fileInput?progress:null;
  paintAudioUpload(this.root.querySelector('[data-comparison-upload-status]'),value);
  paintAudioUploadProgress(this.root.querySelector('[data-upload-progress]'),value);
 }
 sync(){
  if(this.disposed||!this.root?.isConnected)return;
  const working=this.active||this.pending,finishing=this.finishing,ready=this.available.length>0&&this.available.every(trial=>trial.info);
  if(this.running&&!working){
   this.running=false;
   if(this.allowance!=null)for(const trial of this.available)if(trial.info)trial.info.remaining=Math.max(0,this.allowance-this.consumed.size);
   this.onComplete();
  }
  const exhausted=this.available.some(trial=>trial.info?.remaining!=null&&trial.info.remaining<this.available.length);
  const controls=this.root.querySelector('[data-comparison-controls]'),previousMeter=this.active?controls.querySelector('[data-live-meter]'):null;
  const previousUpload=controls.querySelector('[data-comparison-upload-status]'),selected=Boolean(this.selectedFile);
  controls.innerHTML=`<div class="trial-controls pg-record-controls"><button type="button" class="primary pg-record" data-comparison-action="${this.active||finishing?'stop':'start'}" ${!this.active&&!finishing&&(working||!ready||exhausted)?'disabled':''}>${this.active?'<span class="trial-stop-mark" aria-hidden="true"></span>'+(this.fileInput?L('停止处理','Stop processing'):L('停止录音','Stop recording')):finishing?L('停止等待','Stop waiting'):working?L('正在处理…','Processing…'):selected?L('开始分析','Start analysis'):this.capability==='target'?L('开始转写','Start transcribing'):L('开始录音','Start recording')}</button>${selected?`<div data-comparison-upload-status>${renderAudioUpload(this.selection)}</div>`:''}${this.active&&!this.fileInput?liveRecordingMarkup(L('声音动态','Voice activity')):''}${selected&&working?'<div class="pg-upload-actions"></div>':''}${!working?`${selected?'<div class="pg-upload-actions">':''}<button type="button" class="quiet pg-upload-link" data-comparison-upload ${!ready||exhausted?'disabled':''}>${selected?L('更换音频','Change audio'):L('上传音频','Upload audio')}</button>${selected?`<button type="button" class="quiet" data-comparison-clear>${L('改用录音','Use microphone')}</button></div>`:''}`:''}<span class="pg-live-hint" ${selected||this.active&&!this.fileInput?'hidden':''}>${exhausted&&!working?this.available.length===2?L('本次对照需要 2 次体验额度。','This comparison needs two trial allowances.'):L('今日体验次数已用完。','No trials left today.'):this.fileInput&&working?L('正在处理上传音频，文字会逐步显示。','Processing uploaded audio. Transcripts appear as they arrive.'):this.active?this.fileInput?L('正在处理上传音频，文字会逐步显示。','Processing uploaded audio. Transcripts appear as they arrive.'):this.available.length===2?L('正在录音，同一音频同时生成两份结果。','Recording the same audio for both results.'):L('正在录音，文字实时出现。','Recording. Your words appear as you speak.'):this.available.length===2?L('录制一次，同步对比两份文字。','One recording. Two transcripts to compare.'):L('无需声纹即可开始。添加声纹后自动对照。','Start without a voiceprint. Add one to compare automatically.')}</span><input type="file" accept="${audioUploadAccept}" data-comparison-file hidden></div>`;
  const nextUpload=controls.querySelector('[data-comparison-upload-status]');if(previousUpload&&nextUpload)nextUpload.replaceWith(previousUpload);this.syncUpload();
  const clear=controls.querySelector('[data-comparison-clear]');if(clear)clear.onclick=()=>this.selectFile(null);
  const nextMeter=controls.querySelector('[data-live-meter]');if(previousMeter&&nextMeter)nextMeter.replaceWith(previousMeter);
  controls.querySelector('[data-comparison-action]').onclick=()=>this.action(this.active||finishing?'stop':'start');
  const upload=controls.querySelector('[data-comparison-upload]'),file=controls.querySelector('[data-comparison-file]');
  if(upload)upload.onclick=()=>file.click();file.onchange=()=>{if(file.files[0])this.selectFile(file.files[0]);};
  const language=document.querySelector('#interface-language');if(language)language.disabled=working;
  this.onStateChange();

 }
 selectFile(file){
  if(this.active||this.pending)return;
  this.selection?.dispose();this.selectedFile=file;this.fileInput=!!file;this.uploadSnapshots=[];
  for(const trial of this.available){trial.selectFile(null);}
  this.selection=file?new AudioUploadState(file,{onUpdate:()=>this.syncUpload()}):null;
  this.selection?.update({transcription:true});this.sync();if(file)void this.selection.prepare();
 }
 async start(file=this.selectedFile){
  if(this.disposed||this.active||this.pending||this.available.some(trial=>!trial.info||trial.info.remaining!=null&&trial.info.remaining<this.available.length))return;
  this.recording?.dispose();this.fileInput=!!file;this.uploadSnapshots=[];this.syncUpload();this.meterSamples=0;const sampleRate=this.getInputSampleRate();this.recording=new SharedRecording({sampleRate,onStop:reason=>{void this.stop(reason);},onFrame:frame=>{this.meterSamples+=frame.byteLength/2;paintPCMFrame(this.root?.querySelector('[data-live-meter]'),frame,this.meterSamples/sampleRate,this.available[0]?.info?.max_seconds||300);}});
  this.consumed=new Set();this.allowance=this.available[0].info.remaining;this.running=true;this.launching=true;this.sync();
  await Promise.allSettled(this.available.map(trial=>trial.start(file)));
  this.launching=false;this.sync();
 }
 async stop(reason){
  if(this.stopping)return this.stopping;
  this.stopping=Promise.resolve().then(()=>Promise.allSettled(this.available.map(trial=>trial.stop(reason))));
  try{await this.stopping;}finally{this.stopping=null;this.sync();}
 }
 leave(){
  this.disposed=true;this.recording?.dispose();this.root?.querySelector('audio')?.pause();this.selection?.dispose();
  for(const trial of this.available){trial.leave();document.removeEventListener('visibilitychange',trial.visibility);}
  this.trials=[];this.root=null;
 }
}
