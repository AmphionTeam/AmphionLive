import {getLocale,localizeError} from './i18n.js';
import {decodeAudioToPCM,encodeWav16kMono,isRawPCM} from './reused/audio.js';
import {smoothedRmsLevels,paintPlaybackHistory} from './recording-meter.js';
import {soundLinePoints,soundLinePath} from './sound-lines.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const durationLabel=seconds=>Number.isFinite(seconds)?`${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`:L('正在读取时长…','Reading duration…');

// Each height comes from the selected audio, not a decorative waveform.
export function audioWaveform(pcm,bins=80){
 const count=Math.min(bins,pcm.length),peaks=[];
 for(let i=0;i<count;i++){
  const start=Math.floor(i*pcm.length/count),end=Math.floor((i+1)*pcm.length/count);let peak=0;
  for(let j=start;j<end;j++)peak=Math.max(peak,Math.abs(pcm[j])/32768);
  peaks.push(Math.min(1,peak));
 }
 return peaks;
}

// Use the recording meter's measured RMS contour and stroke treatment.
export function audioSoundLevels(pcm){
 const count=Math.min(320,pcm.length),bins=[];
 for(let i=0;i<count;i++){
  const start=Math.floor(i*pcm.length/count),end=Math.floor((i+1)*pcm.length/count);let energy=0;
  for(let j=start;j<end;j++)energy+=(pcm[j]/32768)**2;
  bins.push({rms:Math.sqrt(energy/(end-start)),samples:160});
 }
 return [...smoothedRmsLevels(bins)];
}

export class AudioUploadState {
 constructor(file,{onUpdate=()=>{},signal}={}){
  this.file=file;this.onUpdate=onUpdate;this.signal=signal;this.disposed=false;
  this.value={file,name:file?.name||'',size:file?.size||0,duration:null,waveform:[],url:'',phase:'preparing',loaded:0,total:null,percent:null,transcriptCount:0};
  this.onAbort=()=>this.dispose();signal?.addEventListener('abort',this.onAbort,{once:true});
  if(signal?.aborted)this.dispose();
 }
 snapshot(){return {...this.value,waveform:[...this.value.waveform]};}
 update(patch={}){
  if(this.disposed||this.signal?.aborted)return this.snapshot();
  this.value={...this.value,...patch};
  if(Object.hasOwn(patch,'percent'))this.value.percent=Number.isFinite(patch.percent)?Math.max(0,Math.min(100,patch.percent)):null;
  this.onUpdate(this.snapshot());return this.snapshot();
 }
 async prepare(decodedPCM){
  if(this.preparing)return this.preparing;
  this.preparing=(async()=>{
   if(this.disposed)return this;
   try{
    const pcm=decodedPCM||await decodeAudioToPCM(this.file);
    if(this.disposed||this.signal?.aborted)return this;
    const blob=isRawPCM(this.file)?encodeWav16kMono(pcm):this.file;
    const url=URL.createObjectURL(blob);
    this.update({duration:pcm.length/16000,playbackPCM:pcm,waveform:audioWaveform(pcm),levels:audioSoundLevels(pcm),url,metadataError:'',...(this.value.phase==='preparing'?{phase:'ready'}:{})});
   }catch(error){
    // A file the browser cannot decode is rejected on selection, before any upload.
    if(!this.disposed&&!this.signal?.aborted)this.update({metadataError:localizeError(error)||String(error),...(this.value.phase==='preparing'?{phase:'invalid'}:{})});
   }
   return this;
  })();
  return this.preparing;
 }
 dispose(){
  if(this.disposed)return;this.disposed=true;this.signal?.removeEventListener('abort',this.onAbort);
  if(this.value.url)URL.revokeObjectURL(this.value.url);this.value.url='';this.value.playbackPCM=null;
 }
}

export async function prepareAudioUpload(file,onUpdate=()=>{},signal){return new AudioUploadState(file,{onUpdate,signal}).prepare();}

export function renderAudioUpload(state){
 const value=state?.snapshot?state.snapshot():state;if(!value)return '';
 const lines=soundLinePoints(value.levels||[],{width:960,height:128});
 const waveform=value.levels?.length?`<svg class="audio-upload-waveform" viewBox="0 0 960 128" preserveAspectRatio="none" role="img" aria-label="${L('所选音频的波形','Selected audio waveform')}"><g fill="none" stroke-linecap="round" stroke-linejoin="round">${lines.companions.map((points,i)=>`<path d="${soundLinePath(points)}" stroke="${['rgba(0,109,255,0.24)','rgba(0,109,255,0.18)','rgba(0,109,255,0.12)'][i]}" stroke-width="1.25"/>`).join('')}<path d="${soundLinePath(lines.primary)}" stroke="#006DFF" stroke-width="2.5"/></g></svg>`:'<div class="audio-upload-waveform"></div>';
 return `<section class="audio-upload pg-recording-feedback" data-audio-upload data-phase="${escape(value.phase)}"><div class="recording-meter prominent"><div class="audio-upload-meta"><span class="audio-upload-name" title="${escape(value.name)}">${escape(value.name)}</span><div class="audio-upload-preview">${value.url?`<button type="button" class="audio-upload-play" data-audio-preview aria-label="${L('试听音频','Play audio')}" aria-pressed="false"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l8 5-8 5z"/></svg></button>`:''}<strong class="audio-upload-duration">${value.metadataError&&!Number.isFinite(value.duration)?L('时长暂不可用','Duration unavailable'):durationLabel(value.duration)}</strong></div></div>${waveform}<canvas class="audio-upload-live-waveform" width="960" height="128" data-preview-wave hidden aria-hidden="true"></canvas></div>${value.url?`<audio preload="metadata" src="${escape(value.url)}"></audio>`:''}</section>`;
}

export function renderAudioUploadProgress(state){
 const value=state?.snapshot?state.snapshot():state;if(!value)return '';
 const phase=value.phase||'ready',percent=Number.isFinite(value.percent)?Math.round(value.percent):null;
 const labels={preparing:L('正在读取音频…','Reading audio…'),ready:L('音频已就绪，点击开始分析。','Audio ready. Select Start analysis.'),uploading:L('正在上传音频','Uploading audio'),processing:L('正在分析音频','Analyzing audio'),complete:L('分析完成','Analysis complete'),failed:L('分析未完成，可重试','Analysis failed. Try again.'),invalid:value.metadataError||L('无法读取该文件，请选择有效的音频文件。','This file can\'t be read as audio. Choose a valid audio file.')};
 const progress=phase==='uploading'?`<div class="audio-upload-transfer"><progress max="100" ${percent==null?'':`value="${percent}"`} aria-label="${L('音频上传进度','Audio upload progress')}"></progress><span>${percent==null?L('正在传输…','Transferring…'):`${percent}%`}</span></div>`:phase==='processing'?`<div class="audio-upload-transfer"><progress aria-label="${L('音频处理进度','Audio processing progress')}"></progress></div>`:'';
 const count=phase==='complete'&&value.transcription?L(`文字转写完成 · ${value.transcriptCount||0} 字`,`Transcription complete · ${value.transcriptCount||0} characters`):Number.isFinite(value.segmentCount)&&value.segmentCount>0?L(`已返回 ${value.segmentCount} 段转写`,`${value.segmentCount} transcript segments received`):Number(value.transcriptCount)>0?L(`已返回 ${value.transcriptCount} 字`,`${value.transcriptCount} transcript characters received`):value.transcription&&['uploading','processing'].includes(phase)?L('等待文字转写…','Waiting for transcription…'):phase==='processing'?L('等待处理结果…','Waiting for results…'):'';
 return `<div class="audio-upload-progress" data-phase="${escape(phase)}"><div class="audio-upload-status" role="status"><span>${escape(labels[phase]||labels.ready)}</span>${count?`<span class="audio-upload-transcript-progress">${escape(count)}</span>`:''}</div>${progress}</div>`;
}

export function paintAudioUploadProgress(root,state){if(root)root.innerHTML=renderAudioUploadProgress(state);}

function bindPreview(root){
 const audio=root.querySelector('audio'),button=root.querySelector('[data-audio-preview]');if(!audio||!button)return;
 let context=null,source=null,highpass=null,lowpass=null,compressor=null,previewPercent=30;
 const applyDenoise=percent=>{previewPercent=Math.max(0,Math.min(100,Number(percent)||0));if(!highpass)return;const amount=previewPercent/100;highpass.frequency.value=70+amount*110;lowpass.frequency.value=12000-amount*3000;compressor.threshold.value=-24-amount*24;compressor.knee.value=24;compressor.ratio.value=1+amount*7;compressor.attack.value=.003;compressor.release.value=.18;};
 const connectPreview=async()=>{if(context)return;const AudioContextClass=window.AudioContext||window.webkitAudioContext;if(!AudioContextClass)return;context=new AudioContextClass();source=context.createMediaElementSource(audio);highpass=context.createBiquadFilter();highpass.type='highpass';lowpass=context.createBiquadFilter();lowpass.type='lowpass';compressor=context.createDynamicsCompressor();source.connect(highpass).connect(lowpass).connect(compressor).connect(context.destination);applyDenoise(previewPercent);await context.resume();};
 root.__setPreviewDenoise=applyDenoise;
 root.__disposePreview=()=>{source?.disconnect();highpass?.disconnect();lowpass?.disconnect();compressor?.disconnect();context?.close();context=null;source=null;highpass=null;lowpass=null;compressor=null;};
 const canvas=root.querySelector('[data-preview-wave]');let frame=null,lastSample=0;
 const stopAnimation=()=>{if(frame!=null)cancelAnimationFrame(frame);frame=null;};
 const animate=()=>{
  frame=null;if(audio.paused||audio.ended||!audio.isConnected)return;
  const pcm=root.__audioUploadPCM;
  if(pcm&&canvas){
   const end=Math.min(pcm.length,Math.floor(audio.currentTime*16000));
   const jumped=lastSample<0||end<lastSample||end-lastSample>51200;
   const start=jumped?Math.max(0,end-800):lastSample;
   if(end>start)paintPlaybackHistory(canvas,pcm.subarray(start,end),audio.currentTime,{reset:jumped});
   lastSample=end;
  }
  frame=requestAnimationFrame(animate);
 };
 const startAnimation=()=>{
  stopAnimation();lastSample=Math.max(0,Math.floor(audio.currentTime*16000)-800);
  if(canvas&&root.__audioUploadPCM){canvas.hidden=false;root.querySelector('.audio-upload-waveform')?.setAttribute('hidden','');paintPlaybackHistory(canvas,new Int16Array(),audio.currentTime,{reset:true});}
  animate();
 };
 const sync=()=>{button.setAttribute('aria-label',audio.paused?L('试听音频','Play audio'):L('暂停试听','Pause audio'));button.setAttribute('aria-pressed',String(!audio.paused));button.innerHTML=`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${audio.paused?'M5 3l8 5-8 5z':'M4 3h3v10H4zM10 3h3v10h-3z'}"/></svg>`;};
 button.onclick=async()=>{if(!audio.paused)audio.pause();else try{await connectPreview();await audio.play();}catch{button.setAttribute('aria-label',L('无法试听，请重试','Playback unavailable. Try again.'));}};
 audio.onplay=()=>{sync();startAnimation();};audio.onpause=()=>{sync();stopAnimation();};audio.onended=()=>{sync();stopAnimation();if(canvas)canvas.hidden=true;root.querySelector('.audio-upload-waveform')?.removeAttribute('hidden');};
 audio.onseeking=()=>{lastSample=-1;};
}

// Progress callbacks must not recreate the player and interrupt a preview.
export function paintAudioUpload(root,state){
 if(!root)return;
 const value=state?.snapshot?state.snapshot():state;
 root.__audioUploadPCM=value?.playbackPCM||null;
 if(!value){root.querySelector('audio')?.pause();root.replaceChildren();return;}
 const current=root.querySelector('[data-audio-upload]');

 if(!current||root.__audioUploadFile!==value.file||root.__audioUploadURL!==value.url){
  root.__disposePreview?.();root.querySelector('audio')?.pause();root.innerHTML=renderAudioUpload(value);root.__audioUploadFile=value.file;root.__audioUploadURL=value.url;bindPreview(root);return;
 }
 const template=document.createElement('template');template.innerHTML=renderAudioUpload(value);
 const next=template.content.querySelector('[data-audio-upload]');current.dataset.phase=value.phase;
 for(const selector of ['.audio-upload-name','.audio-upload-duration','.audio-upload-waveform']){
  const before=current.querySelector(selector),after=next.querySelector(selector);
  if(before&&after){if(before.hasAttribute('hidden'))after.setAttribute('hidden','');if(before.outerHTML!==after.outerHTML)before.replaceWith(after);}
  else if(before)before.remove();else if(after)current.append(after);
 }
}
