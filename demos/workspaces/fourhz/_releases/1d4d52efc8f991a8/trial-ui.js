import {captureDiagnostic,reportDiagnostic} from './trial-diagnostics.js';
import {enhancementResults,visibleEnhancements,renderEnhancements} from './postprocess-results.js';
import {productIcon} from './product-catalog.js';
import {playgroundSession} from './playground-session.js';
import {getLocale,localizeError} from './i18n.js';
import {renderTurns} from './transcript-view.js';
import {splitReference} from './reference-capture.js';
import {meterMarkup,paintMeter,liveRecordingMarkup} from './recording-meter.js';
import {tr} from './i18n.js';
import {siteCredit,siteTrialCredits} from './site-currency.js';
import {TrialRecorder} from './trial-recorder.js';
import {resamplePCM16} from './trial-pcm.js';
import {initialSession,reduceSession,sessionText} from './trial-session.js';
import {encodeWav16kMono,decodeAudioToPCM,audioUploadAccept} from './reused/audio.js';
import {AudioUploadState,renderAudioUpload,paintAudioUpload,renderAudioUploadProgress,paintAudioUploadProgress} from './audio-upload.js';
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const t=(key,values)=>tr('trial.'+key,values);
const closeReason=value=>String(value||'').replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,160);
export function webSocketCloseError(event,{begun=false,terminateSent=false,status=''}={}){
 const code=Number.isInteger(event?.code)?event.code:1006;
 const phase=!begun?'connecting':terminateSent||status==='finishing'?'finalizing':'recording';
 const key=code===1000?'closed_without_final':code===1012?'service_restart':code===1011?'server_error':code===1013?'service_busy':[1001,1005,1006].includes(code)?'connection_lost':'connection_closed';
 const error=new Error(key);error.values={code,stage:t('closeStage.'+phase)};
 const reason=closeReason(event?.reason);if(reason)error.closeReason=reason;
 return error;
}
const quota=info=>info.remaining==null?(getLocale()==='zh-CN'?'按账户实际用量计费 · 单次最多 5 分钟':'Billed to your account · Up to 5 minutes per session'):info.max_seconds>=60&&info.max_seconds%60===0?t('quotaMinutes',{remaining:info.remaining,minutes:info.max_seconds/60}):t('quota',{remaining:info.remaining,seconds:info.max_seconds});
function retryMessage(value){
 const seconds=Number(value);if(!Number.isFinite(seconds)||seconds<=0)return '';
 if(seconds<60)return t('retry',{seconds:Math.ceil(seconds)});
 const minutes=Math.ceil(seconds/60);
 if(minutes<60)return t('retryMinutes',{minutes});
 return t('retryHours',{hours:Math.floor(minutes/60),minutes:minutes%60});
}
export class TrialExperience {
 constructor({audioOnly=false,getEnhancements=()=>({}),getInputSampleRate=()=>16000,api=playgroundSession,onQuota=()=>{},onComplete=()=>{},onStateChange=()=>{},onUploadUpdate=()=>{},onEvent=()=>{},createRecorder=rate=>new TrialRecorder(rate)}={}){this.audioOnly=audioOnly;this.getEnhancements=getEnhancements;this.getInputSampleRate=getInputSampleRate;this.createRecorder=createRecorder;this.onStateChange=onStateChange;this.onUploadUpdate=onUploadUpdate;this.onEvent=onEvent;this.api=api;this.onQuota=onQuota;this.onComplete=onComplete;this.refs=[null,null,null];this.session=initialSession(0);this.sequence=0;this.info=null;this.message='';this.messageError=false;this.active=false;this.pending=false;this.edited=null;this.editing=false;this.inputSampleRate=16000;this.watchNetwork();this.visibility=()=>{if(document.hidden)this.lastHiddenAt=Date.now();if(this.active&&!this.fileInput)this.recorder?.resume?.();};document.addEventListener('visibilitychange',this.visibility);}
 // AF-74 PERF-11: say within 5 s when the browser goes offline or the live socket
 // stops draining, and clear the notice once data flows again. Text, not colour only.
 watchNetwork(){
  if(typeof window==='undefined'||typeof window.addEventListener!=='function'||typeof setInterval!=='function')return;
  this.networkState=typeof navigator!=='undefined'&&navigator.onLine===false?'offline':'';
  const update=()=>this.paintNetwork();
  window.addEventListener('offline',()=>{this.networkState='offline';update();});
  window.addEventListener('online',()=>{if(this.networkState==='offline')this.networkState=this.socket?.readyState===WebSocket.OPEN?'':'reconnecting';update();});
  this.networkTimer=setInterval(()=>{
   const live=(this.active||this.pending)&&this.socket;
   if(!live){if(this.networkState&&this.networkState!=='offline'){this.networkState='';update();}return;}
   const buffered=this.socket.bufferedAmount||0,now=Date.now();
   if(buffered>0){this.bufferedSince??=now;}else this.bufferedSince=null;
   const stalled=this.bufferedSince!=null&&now-this.bufferedSince>=3000;
   const next=typeof navigator!=='undefined'&&navigator.onLine===false?'offline':stalled?'stalled':this.networkState==='reconnecting'&&!stalled&&buffered===0?'':this.networkState==='offline'?'':this.networkState;
   if(next!==this.networkState){this.networkState=next;update();}
  },1000);
  this.networkTimer?.unref?.();
 }
 networkMessage(){
  const zh=getLocale()==='zh-CN';
  if(!(this.active||this.pending))return this.networkState==='offline'?(zh?'网络已断开，请检查网络后再开始。':'You are offline. Check your connection before starting.'):'';
  if(this.networkState==='offline')return zh?'⚠ 网络已断开：录音仍在继续，网络恢复后会继续发送并补齐文字。':'⚠ Offline: recording continues and text will catch up when the connection returns.';
  if(this.networkState==='stalled')return zh?'⚠ 网络不稳定：音频发送受阻，正在等待恢复。':'⚠ Unstable connection: audio is waiting to be sent.';
  if(this.networkState==='reconnecting')return zh?'网络已恢复，正在继续发送…':'Back online, resuming…';
  return '';
 }
 paintNetwork(){
  const node=this.root?.querySelector?.('[data-trial-network]');if(!node)return;
  const text=this.networkMessage();node.textContent=text;node.hidden=!text;
 }
 mount(root,mode,options={}){this.root=root;this.mode=mode;this.presentation=options;if(this.info?.enrolled&&this.info.enrollment_expires_at&&Date.parse(this.info.enrollment_expires_at)<=Date.now())this.info.enrolled=false;this.draw();if(!this.info&&!this.pending)this.refresh();}
 async loadSession(generation=this.sequence){
  let request=this.sessionRequest;
  if(!request||request.generation!==generation){request={generation,promise:this.api('session')};this.sessionRequest=request;}
  try{const info=await request.promise;if(generation===this.sequence)this.info=info;return info;}
  finally{if(this.sessionRequest===request)this.sessionRequest=null;}
 }
 async request(path,body,method='POST',generation=this.sequence){
  try{return await this.api(path,body,method);}catch(e){
   if(e.message!=='session_expired'||generation!==this.sequence)throw e;
   this.info=null;
   const info=await this.loadSession(generation);
   if(generation!==this.sequence)throw e;
   if(path==='realtime-ticket'&&body?.mode==='owner'&&!info.enrolled)throw new Error('enrollment_required');
   if(path==='realtime-ticket'&&info.remaining===0)throw new Error('daily_limit');
   // A 401 is rejected before admission or registration: retry it once only.
   // Transport errors and upstream failures must never replay an upload.
   try{return await this.api(path,body,method);}catch(retryError){if(retryError.message==='session_expired')this.info=null;throw retryError;}
  }
 }
 async refresh({clearMessage=true}={}){if(this.active)return;const generation=this.sequence;this.pending=true;this.draw();try{await this.loadSession(generation);if(generation===this.sequence&&clearMessage){this.message='';this.messageError=false;this.loginRequired=false;}}catch(e){if(generation===this.sequence){this.info=null;this.showError(e);}}finally{if(generation===this.sequence){this.pending=false;this.draw();}}}
 leave(){
  clearTimeout(this.denoiseTimer);this.denoiseTimer=null;this.pendingDenoise=null;this.lastDenoiseAt=null;this.lastDenoisePercent=null;
  this.cancelResults();this.sequence++;this.active=false;this.pending=false;
  this.recorder?.dispose();this.socket?.close();this.recorder=null;this.socket=null;
  clearTimeout(this.timer);clearTimeout(this.captureTimer);clearTimeout(this.refTimer);this.timer=null;this.refTimer=null;this.audioQueue=[];this.acceptingInput=false;
  this.root?.querySelectorAll('audio').forEach(audio=>audio.pause());
  if(this.root?.dataset)for(const key of ['pcmSamples','pcmPeak','receivedSamples'])delete this.root.dataset[key];
  this.clearRefs();this.refChunks=[];this.recordingRef=null;
  this.uploadState?.dispose();this.uploadState=null;this.fileInput=false;this.selectedFile=null;
  this.root=null;this.message='';this.messageError=false;this.copied=false;this.edited=null;this.editing=false;
  this.meterCount=0;this.sentSamples=0;this.peak=0;this.copiedEnhancement='';this.session=initialSession(this.sequence);
 }
 simulationBlocked(){return this.info?.mock===true&&new URL(location.href).searchParams.get('simulation')!=='1';}
 uploadView(){return this.fileInput&&this.uploadState&&this.presentation?.presentation!=='comparison'?`<div data-trial-upload-status>${renderAudioUpload(this.uploadState)}</div>`:'';}
 selectFile(file){
  if(this.active||this.pending)return;
  this.cancelResults();this.sequence++;this.uploadState?.dispose();this.selectedFile=file;this.fileInput=!!file;
  this.copiedEnhancement='';this.session=initialSession(this.sequence);this.message='';this.messageError=false;this.edited=null;this.editing=false;this.copied=false;this.meterCount=0;
  this.uploadState=file?new AudioUploadState(file,{onUpdate:snapshot=>this.uploadChanged(snapshot)}):null;
  this.uploadState?.update({transcription:!this.audioOnly});this.draw();if(file)void this.uploadState.prepare();
 }
 uploadChanged(snapshot){
  const host=this.root?.querySelector('[data-trial-upload-status]');if(host?.__trialUploadState===this.uploadState)paintAudioUpload(host,snapshot);
  paintAudioUploadProgress(this.root?.querySelector('[data-upload-progress]'),snapshot);
  this.onUploadUpdate(snapshot);
 }
 statusLabel(){
  if(!this.fileInput)return t(this.info?.mock&&this.session.status==='complete'?'simulationComplete':'status.'+this.session.status);
  const zh=getLocale()==='zh-CN';
  if(this.audioOnly){
   if(this.session.status==='ready')return zh?'音频已就绪':'Audio ready';
   if(this.session.status==='complete')return zh?'分析完成':'Analysis complete';
   if(this.session.status==='failed')return zh?'音频分析失败':'Audio analysis failed';
   if(this.session.status==='finishing')return zh?'正在完成说话人分析':'Finalizing speaker analysis';
   return this.session.status==='recording'?(zh?'正在上传音频 · 分析说话人':'Uploading audio · Analyzing speakers'):(zh?'正在准备音频':'Preparing audio');
  }
  if(this.session.status==='ready')return zh?'音频已就绪':'Audio ready';
  if(this.session.status==='complete')return zh?'转写完成':'Transcription complete';
  if(this.session.status==='failed')return zh?'音频处理失败':'Audio processing failed';
  if(this.session.status==='finishing')return zh?'正在完成文字转写':'Finalizing transcription';
  return this.session.status==='recording'?(zh?'正在上传音频 · 文字转写中':'Uploading audio · Transcribing'):(zh?'正在准备音频':'Preparing audio');
 }
 controlLabel(){
  if(this.fileInput&&(this.active||this.pending))return this.active?(getLocale()==='zh-CN'?'停止上传':'Stop upload'):this.statusLabel();
  if(this.selectedFile&&!this.active&&!this.pending)return getLocale()==='zh-CN'?'开始分析':'Start analysis';
  if(!this.active&&!this.pending&&this.mode==='owner'&&this.presentation?.manageReference===false)return getLocale()==='zh-CN'?'开始转写':'Start transcribing';
  return this.active?t('stop'):this.pending&&this.session.status!=='ready'?t(this.session.status==='finishing'?'stopWaiting':'preparingAction'):t('start');
 }
 draw(){
  if(!this.root?.isConnected)return;
  const language=document.querySelector('#interface-language');if(language)language.disabled=this.active||this.pending;
  if(this.simulationBlocked()){const hero=this.presentation?.presentation==='hero';this.root.innerHTML=`${hero?`<section class="fh-live-hero"><div class="fh-live-intro">${this.presentation.intro}</div>`:''}<section class="panel trial-panel"><h2>${t('servicePending')}</h2><p role="status">${t('servicePendingDetail')}</p><button type="button" data-trial-refresh ${this.pending?'disabled':''}>${t('checkService')}</button></section>${hero?'</section>':''}`;this.root.querySelector('[data-trial-refresh]').onclick=()=>this.refresh();return;}
  const working=this.active||this.pending,owner=this.mode==='owner',setup=owner&&!this.info?.enrolled;
  const uploadHost=this.root.querySelector('[data-trial-upload-status]');
  const previousUpload=this.fileInput&&this.uploadState&&uploadHost?.__trialUploadState===this.uploadState&&this.presentation?.presentation!=='comparison'&&(!setup||this.presentation?.presentation==='hero')?uploadHost:null;
  const preservedAudio=previousUpload?.querySelector('audio');
  this.root.querySelectorAll('audio').forEach(audio=>{if(audio!==preservedAudio)audio.pause();});
  // Keep the reading surface and its scroll position across recording state changes.
  const previousTurns=this.root.querySelector('[data-trial-turns]');
  const scroll=previousTurns?.scrollTop||0;
  // Keep this session's measured waveform across copy/edit and completion redraws.
  const previousMeter=(this.presentation?.presentation==='hero'||this.presentation?.showWave||this.active)&&this.meterCount>0?this.root.querySelector('[data-live-meter]'):null;
  this.root.innerHTML=this.presentation?.presentation==='hero'?this.heroView(working):`<section class="trial-workspace ${setup?'is-setup':''}">
   <div class="trial-meta"><span>${this.info?.user?escape(t('account',{name:this.info.user.name||this.info.user.email})):escape(t('guest'))}</span><span>${this.info?quota(this.info):t(this.pending?'loading':'connectionFailed')}</span></div>
   ${owner?`<p class="trial-preview-note">${escape(tr('brand.focusBoundary'))}</p>`:''}
   ${this.info?.mock?`<p class="notice warning">${t('simulationNotice')}</p>`:''}
   ${owner&&this.presentation?.presentation!=='studio'?`<ol class="trial-steps" aria-label="${t('ownerSteps')}"><li ${setup?'aria-current="step"':''}><span>${setup?'1':'✓'}</span>${t('stepReference')}</li><li ${!setup?'aria-current="step"':''}><span>2</span>${t('stepTranscribe')}</li></ol>`:''}
   <p class="trial-message ${this.messageError?'error':''}" role="${this.messageError?'alert':'status'}" ${this.message?'':'hidden'}>${escape(this.message)}${this.loginRequired?` <a href="#/login">${getLocale()==='zh-CN'?'重新登录 ':'Sign in again '}</a>`:''}</p>
   ${setup?this.referenceView(working):this.workspaceView(working,owner)}
  </section>`;
  let nextUpload=this.root.querySelector('[data-trial-upload-status]');
  if(previousUpload&&nextUpload){nextUpload.replaceWith(previousUpload);nextUpload=previousUpload;}
  if(nextUpload){nextUpload.__trialUploadState=this.uploadState;paintAudioUpload(nextUpload,this.uploadState);}
  const nextMeter=this.root.querySelector('[data-live-meter]');
  if(previousMeter&&nextMeter)nextMeter.replaceWith(previousMeter);
  if(this.info?.is_guest&&this.presentation?.presentation!=='hero'&&this.presentation?.presentation!=='studio'){const credits=siteTrialCredits();const warning=document.createElement('div');warning.className='pg-guest-notice';warning.innerHTML=getLocale()==='zh-CN'?`访客账号已获 ${siteCredit(credits.guest)} 体验额度。<a href="#/register">完成注册</a>即可保留体验记录、随时登录，并将剩余额度补足至 ${siteCredit(credits.registered)}。`:`Your guest account includes ${siteCredit(credits.guest)} in trial credit. <a href="#/register">Complete registration</a> to keep your trial history, sign in anytime, and top up your remaining credit to ${siteCredit(credits.registered)}.`;this.root.prepend(warning);}
  const nextTurns=this.root.querySelector('[data-trial-turns]');
  if(previousTurns&&nextTurns){nextTurns.replaceWith(previousTurns);previousTurns.scrollTop=scroll;}
  this.root.querySelectorAll('[data-trial]').forEach(b=>b.onclick=()=>this.action(b.dataset.trial,b.dataset.index));
  this.root.querySelectorAll('[data-reference-play]').forEach(b=>{const audio=this.root.querySelector('[data-reference-audio]');b.onclick=async()=>{try{if(audio.paused){await audio.play();b.textContent=t('pause');}else{audio.pause();b.textContent=t('play');}}catch{this.showError(new Error('unavailable'));this.draw();}};audio.onended=()=>b.textContent=t('play');});
  const upload=this.root.querySelector('[data-trial-upload]'),file=this.root.querySelector('[data-trial-file]'),editor=this.root.querySelector('[data-trial-text]');
  if(upload)upload.onclick=()=>file.click();
  if(file)file.onchange=e=>{if(e.target.files[0])this.selectFile(e.target.files[0]);};
  if(editor)editor.oninput=e=>{this.edited=e.target.value;this.copied=false;};
  if(this.root.querySelector('[data-trial-refresh]'))this.root.querySelector('[data-trial-refresh]').onclick=()=>this.refresh();
  this.updateResults();this.onStateChange();
 }
 workspaceView(working,owner){
  const exhausted=this.info?.remaining===0;
  if(this.presentation?.presentation==='comparison')return this.resultsView();
  if(this.presentation?.presentation==='studio')return this.studioView(working,exhausted);
  return `${owner?`<div class="trial-owner-ready"><div><strong>${t('voiceReady')}</strong><span>${t('voiceUntil')}</span></div>${this.presentation?.manageReference===false?'':`<button type="button" class="quiet" data-trial="delete" ${working?'disabled':''}>${t('delete')}</button>`}</div>`:''}
   <div class="trial-controls">
    <button type="button" class="primary" data-trial="${this.active||this.pending&&this.session.status==='finishing'?'stop':'start'}" ${(this.pending&&!this.active&&this.session.status!=='finishing')||!this.info||(!this.active&&!this.pending&&exhausted)?'disabled':''}>${this.active?'<span class="trial-stop-mark" aria-hidden="true"></span>':''}${this.controlLabel()}</button>
    ${this.active&&!this.fileInput?meterMarkup(t('waveform'),true):`<span class="trial-control-hint">${this.fileInput&&(this.active||this.pending)?this.statusLabel():t(this.pending?'status.'+this.session.status:exhausted?'error.daily_limit':'readyHint')}</span>`}
    ${!working?`<button type="button" class="quiet" data-trial-upload ${!this.info||exhausted?'disabled':''}>${t('uploadShort')}</button>`:''}
    <input type="file" accept="${audioUploadAccept}" data-trial-file hidden><span class="pg-hint">${getLocale()==='zh-CN'?'PCM：16 kHz、单声道、16 位小端':'PCM: 16 kHz, mono, signed 16-bit little-endian'}</span>
   </div>
   ${this.resultsView()}
   ${!this.info&&!this.pending?`<button type="button" class="quiet" data-trial-refresh>${t('reconnect')}</button>`:''}`;
 }
 studioView(working,exhausted){
  const zh=getLocale()==='zh-CN',selected=Boolean(this.fileInput&&this.uploadState),embedded=this.presentation?.showWave;
  const inlineWave=embedded&&(selected||this.active||this.meterCount>0)?`<div class="pg-embedded-wave">${selected?this.uploadView():meterMarkup(t('waveformHistory'),false,true)}</div>`:'';
  const upload=`<button type="button" class="quiet pg-upload-link" data-trial-upload ${!this.info||exhausted?'disabled':''}>${selected?(zh?'更换音频':'Change audio'):t('uploadShort')}</button>`;
  return `<div class="trial-controls pg-record-controls"><button type="button" class="primary pg-record" data-trial="${this.active||this.pending&&this.session.status==='finishing'?'stop':'start'}" ${(this.pending&&!this.active&&this.session.status!=='finishing')||!this.info||(!this.active&&!this.pending&&exhausted)?'disabled':''}>${this.active&&!this.fileInput?'<span class="trial-stop-mark" aria-hidden="true"></span>':!selected&&!this.pending?productIcon('mic'):''}${this.controlLabel()}</button>${selected?(embedded?'':this.uploadView()):this.active?(embedded?'':liveRecordingMarkup(t('waveformHistory'))):`<span class="pg-live-hint">${exhausted?t('error.daily_limit'):this.pending?t('loading'):!this.info?t('connectionFailed'):(zh?'实时转写 · 最长 5 分钟':'Live transcription · Up to 5 minutes')}</span>`}${selected?`<div class="pg-upload-actions">${!working?`${upload}<button type="button" class="quiet" data-trial="clear-file">${zh?'改用录音':'Use microphone'}</button>`:''}</div>`:!working?upload:''}<input type="file" accept="${audioUploadAccept}" data-trial-file hidden></div>${inlineWave}${this.resultsView(false,true)}`;
 }
 resultsView(hero=false,studio=false){const capture=hero&&this.session.status!=='ready'&&!this.fileInput;return `   <section class="trial-results ${capture?'has-capture':''}">
    <header class="trial-result-header"><h2>${this.presentation?.title?escape(this.presentation.title):t('result')}</h2><span role="status" data-trial-status></span><span class="trial-network" role="alert" data-trial-network hidden></span><div class="trial-result-actions"><button type="button" class="quiet" data-trial="edit" data-trial-edit hidden>${t('edit')}</button><button type="button" class="quiet" data-trial="copy" data-trial-copy hidden>${t('copy')}</button></div></header>
    ${studio?'':this.uploadView()}
    ${this.diagnosticView()}
    ${this.uploadState&&this.presentation?.presentation!=='comparison'?`<div data-upload-progress>${renderAudioUploadProgress(this.uploadState)}</div>`:''}
    ${capture?`<div class="fh-capture-wave">${meterMarkup(t('waveformHistory'),false,true)}</div>`:''}
    ${hero?`<div class="fh-live-idle" data-trial-idle>${this.presentation.idle}</div>`:''}
    <div class="trial-transcript" data-trial-turns role="region" aria-label="${t('result')}" tabindex="0"></div>
    <label class="trial-editor" data-trial-editor hidden><span class="small muted">${t('edit')}</span><textarea rows="9" data-trial-text dir="auto" aria-label="${t('edit')}"></textarea></label>
    <section data-trial-processed class="trial-processed" hidden></section><p data-trial-evidence class="notice" hidden></p>
    ${hero&&this.session.status==='ready'&&this.presentation.audioNote?`<footer class="trial-result-footer">${escape(this.presentation.audioNote)}</footer>`:''}
   </section>`;}
 heroView(working){
  const exhausted=this.info?.remaining===0,view=this.presentation;
  const startLabel=this.controlLabel();
  return `<section class="fh-live-hero" data-home-state="${this.session.status}">
   <div class="fh-live-intro">${view.intro}
    <div class="fh-live-actions">
     <button type="button" class="primary fh-button blue" data-trial="${this.active||this.pending&&this.session.status==='finishing'?'stop':'start'}" ${(this.pending&&!this.active&&this.session.status!=='finishing')||!this.info||(!this.active&&!this.pending&&exhausted)?'disabled':''}>${this.active?'<span class="trial-stop-mark" aria-hidden="true"></span>':'<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="2" width="6" height="10" rx="3"/><path d="M4 9v1a6 6 0 0 0 12 0V9M10 16v3m-3 0h6"/></svg>'}${startLabel}</button>
     <button type="button" class="fh-button fh-upload-button" data-trial-upload ${working||!this.info||exhausted?'disabled':''}>${productIcon('upload')}${t('uploadShort')}</button>
    </div>
    <input type="file" accept="${audioUploadAccept}" data-trial-file hidden>
    ${!this.info||exhausted?`<div class="fh-live-options"><span role="status">${exhausted?t('error.daily_limit'):t(this.pending?'loading':'connectionFailed')}</span>${!this.info&&!this.pending?`<button type="button" class="quiet fh-live-retry" data-trial-refresh>${t('reconnect')}</button>`:''}</div>`:''}
    ${this.info?.mock?`<p class="notice warning">${t('simulationNotice')}</p>`:''}
    <p class="trial-message ${this.messageError?'error':''}" role="${this.messageError?'alert':'status'}" ${this.message?'':'hidden'}>${escape(this.message)}${this.loginRequired?` <a href="#/login">${getLocale()==='zh-CN'?'重新登录 ':'Sign in again '}</a>`:''}</p>
   </div>
   <div class="fh-live-surface">
    ${this.resultsView(true)}
   </div>
  </section>`;
 }

 referenceView(working){
  const recording=this.recordingRef!=null,review=!!this.referencePreview&&!recording;
  return `<section class="trial-reference-stage">
   <h2>${t(recording?'referenceRecording':review?'referenceReview':'referenceTitle')}</h2>
   <p class="muted">${t(recording?'referenceRecordingHint':review?'referenceReviewHint':'referenceHint')}</p>
   ${recording?`<div class="reference-capture">${meterMarkup(t('waveform'),true)}</div>`:review?`<div class="reference-playback"><audio data-reference-audio src="${this.referencePreview.url}"></audio><button type="button" data-reference-play ${working?'disabled':''}>${t('play')}</button><span>${this.referencePreview.seconds.toFixed(1)} s</span><button type="button" class="quiet" data-trial="reference" data-index="0" ${working?'disabled':''}>${t('rerecord')}</button></div>`:`<blockquote class="reference-prompt">${t('referencePrompt')}</blockquote>`}
   <div class="reference-actions">${review?`<button type="button" class="primary" data-trial="enroll" ${working?'disabled':''}>${t(this.pending?'referenceSaving':'confirmVoice')}</button>`:`<button type="button" class="primary" data-trial="reference" data-index="0" ${this.pending||!this.info?'disabled':''}>${t(recording?'stop':'record')}</button>`}${!this.info&&!this.pending?`<button type="button" data-trial-refresh>${t('reconnect')}</button>`:''}</div>
   ${review&&this.pending?`<p class="muted" role="status">${t('referenceSavingHint')}</p>`:''}
   <p class="reference-retention">${t('referenceRetention',{minutes:Math.ceil((this.info?.enrollment_seconds??1200)/60)})}</p>
  </section>`;
 }
 cancelResults(){if(this.renderFrame!=null)cancelAnimationFrame(this.renderFrame);this.renderFrame=null;this.renderPending=false;}
 scheduleResults(){if(this.renderPending)return;this.renderPending=true;const id=this.sequence;this.renderFrame=requestAnimationFrame(()=>{if(id!==this.sequence)return;this.renderPending=false;this.renderFrame=null;this.updateResults();});}
 updateResults(){this.paintNetwork();if(!this.root?.isConnected||this.simulationBlocked()||!this.root.querySelector('[data-trial-turns]'))return;if(this.info?.mock&&this.session.audioSeconds!=null)this.root.dataset.receivedSamples=Math.round(this.session.audioSeconds*16000);const text=sessionText(this.session),done=['complete','failed','finishing'].includes(this.session.status);const quietReady=(this.presentation?.presentation==='comparison'||this.fileInput)&&this.session.status==='ready';const status=this.root.querySelector('[data-trial-status]');status.textContent=quietReady?'':this.statusLabel();status.hidden=quietReady||this.fileInput&&!['complete','failed'].includes(this.session.status);const turns=this.root.querySelector('[data-trial-turns]');renderTurns(turns,this.edited!=null&&done?{turns:{0:{turn_order:0,transcript:this.edited,end_of_turn:true}},names:{}}:this.session,quietReady||this.fileInput?'':t(this.session.status==='complete'?'empty':this.session.status==='recording'?'listening':'waiting'),getLocale()==='zh-CN'?'接收时间':'Received at');const idle=this.root.querySelector('[data-trial-idle]');if(idle)idle.hidden=this.session.status!=='ready';turns.hidden=this.editing||!!idle&&this.session.status==='ready';const processed=this.root.querySelector('[data-trial-processed]');if(processed){const items=visibleEnhancements(this.session,this.getEnhancements());processed.hidden=!items.length;processed.innerHTML=renderEnhancements(items,getLocale()==='zh-CN',{copied:this.copiedEnhancement});processed.onclick=event=>{const button=event.target.closest('[data-enhancement-copy]');if(button)void this.action('copy-enhancement',button.dataset.enhancementCopy);};}const evidence=this.root.querySelector('[data-trial-evidence]');evidence.hidden=this.mode!=='owner'||this.session.status!=='complete';evidence.textContent=t('evidence.'+this.session.evidence);this.root.querySelector('[data-trial-editor]').hidden=!this.editing||!done||!text;const edit=this.root.querySelector('[data-trial-text]');if(document.activeElement!==edit)edit.value=this.edited??text;this.root.querySelector('[data-trial-copy]').hidden=!text;this.root.querySelector('[data-trial-copy]').textContent=t(this.copied?'copied':'copy');const editButton=this.root.querySelector('[data-trial-edit]');editButton.hidden=!done||!text;editButton.textContent=this.editing?t('finishEdit'):this.presentation?.presentation==='hero'?this.presentation.editLabel:t('edit');}
 async action(action,index){const generation=this.sequence;try{if(action==='copy-diagnostics'){await navigator.clipboard.writeText(JSON.stringify(this.diagnostic));return;}if(action==='start')await this.start(this.selectedFile);if(action==='clear-file')this.selectFile(null);if(action==='stop'){if(this.recordingRef!=null)await this.reference(0);else if(!this.active&&this.pending&&this.session.status==='finishing')this.cancelWaiting();else await this.stop();}if(action==='edit')this.editing=!this.editing;if(action==='reference')await this.reference(Number(index));if(action==='enroll'){if(this.pending||this.active||this.refs.some(r=>!r))return;this.pending=true;this.message='';this.messageError=false;this.draw();const form=new FormData();this.refs.forEach((r,i)=>form.append('audio',r.blob,`reference-${i+1}.wav`));await this.request('enrollments',form,'POST',generation);if(generation!==this.sequence)return;this.clearRefs();await this.refresh();if(generation!==this.sequence)return;this.message='';}if(action==='delete'){this.pending=true;this.clearRefs();this.draw();const result=await this.request('enrollments/current',null,'DELETE',generation);if(generation!==this.sequence)return;this.messageError=false;this.message=result.deletion_pending?t('deletionPending'):t('deleted');await this.refresh({clearMessage:false});}if(action==='copy-enhancement'){const item=enhancementResults(this.session,this.session.enhancements||this.getEnhancements()).find(item=>item.kind===index);if(item?.value){await navigator.clipboard.writeText(item.value);if(generation!==this.sequence)return;this.copiedEnhancement=index;}}if(action==='copy'){await navigator.clipboard.writeText(this.edited??sessionText(this.session));if(generation!==this.sequence)return;this.message='';this.copied=true;}}catch(e){if(generation!==this.sequence)return;if(['reference','enroll','delete'].includes(action))this.pending=false;this.showError(e);if(e.message==='enrollment_required'){this.info.enrolled=false;this.refresh({clearMessage:false});}}finally{if(generation===this.sequence){this.draw();if(action==='edit')this.root?.querySelector(this.editing?'[data-trial-text]':'[data-trial-edit]')?.focus?.();if(action==='copy')this.root?.querySelector('[data-trial-copy]')?.focus?.();}}}
 diagnosticView(){if(!this.diagnostic||!this.messageError)return '';const zh=getLocale()==='zh-CN';return `<div class="trial-diagnostic"><p>${zh?'诊断编号':'Diagnostic ID'}: <code>${escape(this.diagnostic.diagnostic_id)}</code></p><p>${this.diagnosticUploaded?(zh?'诊断已上报，请提供编号以便排查。':'Diagnostics sent. Share the ID with support.'):(zh?'诊断尚未确认上报，可复制后提供给我们。':'Diagnostic upload is unconfirmed. Copy and share with support.')}</p><button type="button" class="quiet" data-trial="copy-diagnostics">${zh?'复制诊断信息':'Copy diagnostics'}</button></div>`;}
 showError(e){this.loginRequired=e.code==='login_required';if(this.loginRequired)this.info=null;this.messageError=true;const key=['unavailable','origin','session_expired','account_expired','enrollment_required','enrollment_exists','enrollment_busy','ticket_expired','invalid_audio','daily_limit','network_limit','global_limit','concurrent','enrollment_limit','enrollment_network_limit','upstream_auth','upstream_error','timeout','incomplete','closed_without_final','connection_lost','service_restart','server_error','service_busy','connection_closed','device_lost','interrupted','backpressure','microphone_pending'].includes(e.message)?e.message:['NotAllowedError','SecurityError','PermissionDeniedError'].includes(e.name)?'microphone_denied':['NotFoundError','DevicesNotFoundError','OverconstrainedError'].includes(e.name)?'microphone_missing':['NotReadableError','TrackStartError'].includes(e.name)?'microphone_busy':'unavailable';const retry=retryMessage(e.retry),detail=e.closeReason?t('error.closeReason',{reason:e.closeReason}):'';this.message=(key==='unavailable'&&e.message&&e.message!=='unavailable'?localizeError(e):t('error.'+key,e.values))+(detail?' '+detail:'')+(retry?' '+retry:'');}
 fail(code,reason='capture_backlog',error=null){if(code==='backpressure'&&!this.diagnostic){const diagnostic=this.diagnostic=captureDiagnostic(this,reason);void reportDiagnostic(diagnostic).then(ok=>{if(this.diagnostic===diagnostic){this.diagnosticUploaded=ok;this.draw();}});}this.cancelResults();this.sequence++;this.active=false;this.pending=false;this.recorder?.dispose();this.socket?.close();clearTimeout(this.timer);clearTimeout(this.captureTimer);clearTimeout(this.refTimer);this.audioQueue=[];this.acceptingInput=false;this.recordingRef=null;this.session={...this.session,status:'failed',error:code};this.uploadState?.update({phase:'failed'});this.showError(error||new Error(code));this.draw();}
 meterFrame(frame){const v=new DataView(frame),samples=new Float32Array(frame.byteLength/2),rate=this.recordingRef!=null?16000:this.inputSampleRate;for(let i=0;i<samples.length;i++)samples[i]=v.getInt16(i*2,true)/32768;this.meterCount=(this.meterCount||0)+samples.length;const time=this.root?.querySelector('[data-recording-time]');if(time){const seconds=Math.floor(this.meterCount/rate);time.textContent=(getLocale()==='zh-CN'?'正在录音':'Recording')+' · '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');}paintMeter(this.root?.querySelector('[data-live-meter]'),samples,this.meterCount/rate,this.recordingRef!=null?12:this.info.max_seconds);}
 async start(file){
  if(this.active||this.pending||this.simulationBlocked())return;
  if(this.info?.remaining===0){this.showError(new Error('daily_limit'));this.draw();return;}
  this.cancelResults();this.fileInput=!!file;const id=++this.sequence;this.message='';this.copied=false;this.edited=null;this.editing=false;
  if(this.uploadState?.file!==file){this.uploadState?.dispose();this.uploadState=null;}this.selectedFile=file||null;this.recorder?.dispose();this.recorder=null;
  if(file&&!this.uploadState){const upload=new AudioUploadState(file,{onUpdate:snapshot=>{if(this.uploadState===upload)this.uploadChanged(snapshot);}});this.uploadState=upload;}
  this.copiedEnhancement='';this.session={...initialSession(id),status:'connecting',enhancements:{...this.getEnhancements()}};this.diagnostic=null;this.diagnosticUploaded=false;this.serverSessionID='';this.lastSendAt=0;this.lastHiddenAt=document.hidden?Date.now():0;this.sentSamples=0;this.capturedSamples=0;this.peak=0;this.meterCount=0;
  this.inputSampleRate=this.getInputSampleRate();if(![16000,48000].includes(this.inputSampleRate))throw new Error('invalid_audio');
  this.audioQueue=[];this.queuedBytes=0;this.begun=false;this.stopRequested=false;this.inputReleased=false;this.terminateSent=false;this.acceptingInput=false;this.drainPromise=null;
  this.root?.querySelector('[data-trial-turns]')?.replaceChildren();this.pending=true;this.uploadState?.update({phase:'preparing',transcription:!this.audioOnly,percent:null,transcriptCount:0});this.draw();
  // Minting a ticket is a dry admission check. It does not consume a trial.
  // Do not open the socket until microphone permission has succeeded.
  const getTicket=()=>this.request('realtime-ticket',{mode:this.mode},'POST',id).then(data=>({data}),error=>({error}));
  const ticketRequest=file?null:getTicket();
  try{
   let pcm;
   if(file){
    if(file.size>25*1024*1024)throw new Error('invalid_audio');pcm=await decodeAudioToPCM(file);pcm=resamplePCM16(pcm,16000,this.inputSampleRate);
    if(id!==this.sequence)return;
    if(!pcm.length||pcm.length>this.info.max_seconds*this.inputSampleRate)throw new Error('invalid_audio');
    await this.uploadState.prepare(pcm);if(id!==this.sequence)return;
    this.uploadState.update({loaded:0,total:pcm.byteLength,percent:0});
   }
   else {
    this.recorder=this.createRecorder(this.inputSampleRate);this.acceptingInput=true;
    await this.recorder.start(frame=>{if(id===this.sequence&&this.acceptingInput)this.queueFrame(frame,id);},code=>{if(id===this.sequence)this.fail(code);});
    if(id!==this.sequence)return;
    this.active=true;this.captureStartedAt=Date.now()-this.capturedSamples*1000/this.inputSampleRate;this.draw();
    this.captureTimer=setTimeout(()=>{if(id===this.sequence)this.stop('limit');},Math.max(0,this.info.max_seconds*1000-this.capturedSamples*1000/this.inputSampleRate));
   }
   if(id!==this.sequence)return;
   const result=await (ticketRequest??getTicket());if(id!==this.sequence)return;if(result.error)throw result.error;const ticket=result.data;
   this.info.max_seconds=ticket.max_seconds??this.info.max_seconds;this.info.flush_seconds=ticket.flush_seconds??this.info.flush_seconds;
   if(!file&&!this.stopRequested){clearTimeout(this.captureTimer);this.captureTimer=setTimeout(()=>{if(id===this.sequence)this.stop('limit');},Math.max(0,this.info.max_seconds*1000-(Date.now()-this.captureStartedAt)));}
   if(file&&pcm.length>this.info.max_seconds*this.inputSampleRate)throw new Error('invalid_audio');
   const url=new URL(ticket.url);
   const socket=new WebSocket(url);this.socket=socket;
   this.timer=setTimeout(()=>{if(id===this.sequence)this.fail('timeout');},15000);
   socket.onmessage=({data})=>{
    if(id!==this.sequence)return;let e;try{e=JSON.parse(data);}catch{this.fail('incomplete');return;}
    this.session=reduceSession(this.session,e,id,performance.now());this.onEvent(e);if(e.type==='Turn'){this.copied=false;this.uploadState?.update({transcriptCount:Array.from(sessionText(this.session)).length});}
    if(e.type==='Begin'&&!this.begun){
     this.serverSessionID=e.id||e.session_id||'';this.begun=true;clearTimeout(this.timer);if(this.info.remaining!=null){this.info.remaining=Math.max(0,this.info.remaining-1);this.onQuota(this.info.remaining);}
     this.pending=this.stopRequested;this.active=!this.stopRequested;
     if(this.stopRequested)this.session.status='finishing';
     if(file)this.uploadState.update({phase:this.stopRequested?'processing':'uploading'});
     this.draw();if(this.pendingDenoise!=null)this.updateDenoise(this.pendingDenoise);this.pumpFrames(id);
     if(file)this.sendFile(pcm,id);
    }
    if(e.type==='TrialInputEnded'){
     this.active=false;this.pending=true;this.acceptingInput=false;this.recorder?.dispose();clearTimeout(this.captureTimer);this.audioQueue=[];this.queuedBytes=0;
     this.uploadState?.update({phase:'processing'});
     clearTimeout(this.timer);this.timer=setTimeout(()=>{if(id===this.sequence)this.fail('timeout');},((this.info.flush_seconds??60)+1)*1000);this.draw();
    }
    if(e.type==='Error'){this.fail(e.error||'incomplete');return;}
    if(e.type==='Termination'){this.onComplete();clearTimeout(this.timer);clearTimeout(this.captureTimer);this.active=false;this.pending=false;this.acceptingInput=false;this.audioQueue=[];this.recorder?.dispose();this.socket.close();this.uploadState?.update({phase:'complete',transcriptCount:Array.from(sessionText(this.session)).length});this.draw();}
    this.scheduleResults();
   };
   socket.onerror=()=>{};
   socket.onclose=event=>{if(id===this.sequence&&!['complete','failed'].includes(this.session.status)){const error=webSocketCloseError(event,{begun:this.begun,terminateSent:this.terminateSent,status:this.session.status});this.fail(error.message,'websocket_closed',error);}};
  }catch(e){if(id===this.sequence){this.recorder?.dispose();this.active=false;this.acceptingInput=false;this.audioQueue=[];clearTimeout(this.captureTimer);this.pending=false;this.session.status='failed';this.uploadState?.update({phase:'failed'});this.showError(e);if(e.message==='enrollment_required'){this.info.enrolled=false;this.refresh({clearMessage:false});}this.draw();}}
 }
 queueFrame(frame,id=this.sequence){
  const available=Math.max(0,this.info.max_seconds*this.inputSampleRate-this.capturedSamples);if(!available)return;
  const part=frame.byteLength/2>available?frame.slice(0,available*2):frame;
  this.capturedSamples+=part.byteLength/2;this.meterFrame(part);
  // Bound pre-connection audio to one minute; never silently lose words.
  if(this.queuedBytes+part.byteLength>this.inputSampleRate*2*60){this.fail('backpressure','audio_queue_overflow');return;}
  this.audioQueue.push(part);this.queuedBytes+=part.byteLength;this.pumpFrames(id);
 }
 pumpFrames(id=this.sequence){
  if(!this.begun||this.drainPromise||id!==this.sequence)return this.drainPromise;
  const run=async()=>{
   let progressAt=Date.now(),buffered=this.socket?.bufferedAmount||0;
   while(id===this.sequence&&this.audioQueue.length){
    const frame=this.audioQueue[0];if(this.socket?.readyState!==WebSocket.OPEN)throw new Error('incomplete');
    const current=this.socket.bufferedAmount;if(current<buffered)progressAt=Date.now();buffered=current;
    if(current+frame.byteLength>64000){if(Date.now()-progressAt>15000)throw new Error('backpressure');await new Promise(r=>setTimeout(r,8));continue;}
    this.audioQueue.shift();this.queuedBytes-=frame.byteLength;this.sendFrame(frame,false);progressAt=Date.now();buffered=this.socket.bufferedAmount;
   }
  };
  this.drainPromise=run().catch(e=>{if(id===this.sequence)this.fail(e.message||'interrupted','socket_stalled');}).finally(()=>{
   if(id!==this.sequence)return;this.drainPromise=null;if(this.audioQueue.length)this.pumpFrames(id);else this.finishInput(id);
  });return this.drainPromise;
 }
 finishInput(id=this.sequence){
  if(id!==this.sequence||!this.stopRequested||!this.inputReleased||this.begun===false||this.terminateSent||this.audioQueue?.length)return;
  if(this.socket?.readyState!==WebSocket.OPEN){this.fail('incomplete');return;}
  clearTimeout(this.denoiseTimer);this.denoiseTimer=null;this.pendingDenoise=null;this.terminateSent=true;this.socket.send(JSON.stringify({type:'Terminate'}));clearTimeout(this.timer);
  this.timer=setTimeout(()=>{if(id===this.sequence)this.fail('timeout');},((this.info?.flush_seconds??60)+1)*1000);
 }
 updateDenoise(percent){if(!Number.isInteger(percent)||percent<0||percent>100)throw new Error('Invalid denoise strength');if(this.terminateSent)return;this.pendingDenoise=percent;this.flushDenoise();}
 flushDenoise(){
  if(this.pendingDenoise==null||this.terminateSent||!this.begun||this.socket?.readyState!==WebSocket.OPEN)return;
  if(this.pendingDenoise===this.lastDenoisePercent){this.pendingDenoise=null;clearTimeout(this.denoiseTimer);this.denoiseTimer=null;return;}
  const wait=Math.max(0,500-(Date.now()-(this.lastDenoiseAt??-Infinity)));
  if(wait){if(!this.denoiseTimer)this.denoiseTimer=setTimeout(()=>{this.denoiseTimer=null;this.flushDenoise();},wait);return;}
  this.socket.send(JSON.stringify({type:'UpdateConfiguration',fourhz_denoise_percent:this.pendingDenoise}));this.lastDenoisePercent=this.pendingDenoise;this.lastDenoiseAt=Date.now();this.pendingDenoise=null;
 }
 sendFrame(frame,meter=true){if(this.socket?.readyState!==WebSocket.OPEN)return;if(this.socket.bufferedAmount+frame.byteLength>64000){this.fail('backpressure','socket_stalled');return;}this.socket.send(frame);this.lastSendAt=Date.now();if(meter)this.meterFrame(frame);this.sentSamples=(this.sentSamples||0)+frame.byteLength/2;if(this.info?.mock&&this.root){const samples=new DataView(frame);for(let i=0;i<frame.byteLength;i+=2)this.peak=Math.max(this.peak||0,Math.abs(samples.getInt16(i,true)));this.root.dataset.pcmSamples=this.sentSamples;this.root.dataset.pcmPeak=this.peak;}}
 fileProgress(total){
  const loaded=Math.max(0,Math.min(total,this.sentSamples*2-(this.socket?.bufferedAmount||0)));
  this.uploadState?.update({phase:'uploading',loaded,total,percent:total?loaded/total*100:0});
 }
 async sendFile(pcm,id){
  try{
   const rate=this.inputSampleRate,chunkSamples=Math.round(rate/10),startedAt=performance.now();
   for(let p=0;p<pcm.length&&id===this.sequence&&this.active;p+=chunkSamples){
    const chunk=pcm.subarray(p,p+chunkSamples),buffer=new ArrayBuffer(chunk.length*2),v=new DataView(buffer);
    chunk.forEach((x,i)=>v.setInt16(i*2,x,true));
    const deadline=Date.now()+15000;
    while(id===this.sequence&&this.active&&(this.socket?.bufferedAmount||0)+buffer.byteLength>64000){
     if(Date.now()>deadline)throw Object.assign(new Error('backpressure'),{backpressureReason:'socket_stalled'});this.fileProgress(pcm.byteLength);await new Promise(r=>setTimeout(r,20));
    }
    if(id!==this.sequence||!this.active)return;
    if(this.socket?.readyState!==WebSocket.OPEN)throw new Error('incomplete');
    this.sendFrame(buffer,false);if(id!==this.sequence)return;this.fileProgress(pcm.byteLength);
    const remaining=(p+chunk.length)/rate*1000-(performance.now()-startedAt);
    if(remaining>0)await new Promise(r=>setTimeout(r,remaining));
   }
   const deadline=Date.now()+15000;
   while(id===this.sequence&&this.active&&(this.socket?.bufferedAmount||0)>0){
    if(Date.now()>deadline)throw Object.assign(new Error('backpressure'),{backpressureReason:'socket_stalled'});this.fileProgress(pcm.byteLength);await new Promise(r=>setTimeout(r,20));
   }
   if(id===this.sequence&&this.active){this.fileProgress(pcm.byteLength);await this.stop();}
  }catch(e){if(id===this.sequence)this.fail(e.message||'interrupted',e.backpressureReason||'socket_stalled');}
 }
 cancelWaiting(){if(!this.active&&this.pending&&this.session.status==='finishing')this.fail('incomplete','user_stopped_waiting');}
 async stop(reason){
  if(reason==='limit'&&(this.active||this.session.status==='finishing')){const minutes=this.info.max_seconds/60;this.message=getLocale()==='zh-CN'?`已达到 ${minutes} 分钟录音上限，录音已自动停止。`:`The ${minutes}-minute recording limit has been reached. Recording stopped automatically.`;this.messageError=false;this.draw();}
  if(!this.active)return;const id=this.sequence;this.active=false;this.pending=true;this.stopRequested=true;this.session.status='finishing';clearTimeout(this.captureTimer);this.uploadState?.update({phase:'processing'});this.draw();
  try{await this.recorder?.stop(reason);if(id!==this.sequence)return;this.acceptingInput=false;this.inputReleased=true;await this.pumpFrames(id);this.finishInput(id);}
  catch(e){if(id===this.sequence)this.fail(e.message||'interrupted',e.backpressureReason||'socket_stalled');}
 }
 async reference(index){if(this.simulationBlocked())return;if(this.recordingRef===index){this.pending=true;clearTimeout(this.refTimer);const id=this.sequence;try{await this.recorder.stop();}catch(e){if(id===this.sequence)this.fail(e.message||'interrupted');return;}if(id!==this.sequence)return;this.recordingRef=null;this.active=false;this.pending=false;const n=this.refChunks.reduce((a,b)=>a+b.byteLength/2,0);if(n<96000){this.messageError=true;this.message=t('referenceShort');this.draw();return;}const pcm=new Int16Array(n);let p=0;for(const b of this.refChunks){const view=new DataView(b);for(let i=0;i<b.byteLength;i+=2)pcm[p++]=view.getInt16(i,true);}this.clearRefs();this.refs=splitReference(pcm).map(part=>({blob:encodeWav16kMono(part),seconds:part.length/16000}));const blob=encodeWav16kMono(pcm);this.referencePreview={url:URL.createObjectURL(blob),seconds:n/16000};this.draw();return;}
  if(this.active||this.pending)return;this.cancelResults();const id=++this.sequence;this.pending=true;this.message='';this.refChunks=[];this.meterCount=0;this.draw();try{this.recorder=this.createRecorder();let count=0;await this.recorder.start(b=>{if(id!==this.sequence)return;const remaining=384000-count;if(remaining>0){const part=b.slice(0,remaining);this.refChunks.push(part);this.meterFrame(part);count+=part.byteLength;}},code=>{if(id===this.sequence)this.fail(code);});if(id!==this.sequence)return;this.recordingRef=index;this.active=true;this.refTimer=setTimeout(()=>{if(id===this.sequence)this.reference(index);},12000);}catch(e){if(id===this.sequence)this.showError(e);}finally{if(id===this.sequence){this.pending=false;this.draw();}}}
 clearRefs(){if(this.referencePreview)URL.revokeObjectURL(this.referencePreview.url);this.referencePreview=null;this.refs.forEach(r=>{if(r?.url)URL.revokeObjectURL(r.url);});this.refs=[null,null,null];}
}
