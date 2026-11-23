import {voiceId,chooseTargetVoice,lastTargetVoice,rememberTargetVoice} from './target-voice-choice.js';
import {officialSamples,loadOfficialSample,analyzeOfficialSample} from './playground-samples.js';
import {deepfakeResultSummary} from './deepfake-result.js';
import {voiceWorld} from './voice-world.js';
import {routeLocation,browserRoute} from './path-navigation.js';
import {codeExamplePanel,loadCodeExample} from './playground-code.js';
import {HotwordPools,poolSelect,poolDialog} from './hotword-pools.js';
import {resultPayload,enhancementResults,visibleEnhancements,fileEnhancementSession,renderEnhancements,fileResultText} from './postprocess-results.js';
import {getLocale,localizeError} from './i18n.js';
import {products,productFor,productId,productIcon} from './product-catalog.js';
import {voiceLibrary} from './voice-library.js';
import {SpeakerComparison,comparisonLabels,comparisonUploadProgress} from './speaker-comparison.js';
import {compareFile,speakerLabel} from './file-comparison.js';
import {proxy,guestSession,selectKey,getSelectedKey,asrRealtimeURL,speakerRealtimeURL,connectPlayground,invalidatePortalReads,hasToken,hasLoginHistory} from './portal-api.js';
import {asrCapabilities,asrParameters,playgroundDoc,comparisonBaseline,emotionSyncMaxSeconds,realtimeInputSampleRate} from './playground-config.js';
import {TrialExperience} from './trial-ui.js';
import {sessionText} from './trial-session.js';
import {runFile,pollJob} from './playground-jobs.js';
import {confirmAction} from './confirm-dialog.js';
import {highlightJSON} from './result-json.js';
import {meterMarkup,liveRecordingMarkup,paintPCMFrame} from './recording-meter.js';
import {TrialRecorder} from './trial-recorder.js';
import {encodeWav16kMono,audioFileToWav,audioUploadAccept,decodeAudioToPCM,isRawPCM} from './reused/audio.js';
import {AudioUploadState,renderAudioUpload,paintAudioUpload,renderAudioUploadProgress,paintAudioUploadProgress} from './audio-upload.js';
import {initialSpeakerDiscovery,reduceSpeakerDiscovery,renderSpeakerDiscovery} from './speaker-discovery.js';
import {languageControl} from './language-options.js';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const deepfakeProduct={id:'deepfake',title:['AI 生成语音检测','Audio Deepfake Detection'],detail:['录音或上传含人声的音频，检测人声中的 AI 合成迹象。','Record or upload speech to check for AI synthesis cues.'],transport:'sync'};
const playgroundProducts=[productFor('target'),productFor('emotion'),deepfakeProduct];
export const defaultPlaygroundCapability=playgroundProducts[0].id;
const capabilityProduct=id=>id==='deepfake'?deepfakeProduct:productFor(id);
const capabilities=[...products.map(p=>[p.id,...p.title]),['deepfake',...deepfakeProduct.title]];
const playgroundTitle=product=>L(...product.title);
const backendCapability=id=>id==='emotion'?'e2v':id==='emotion_stream'?'emotion_file':id;
const transports=[['realtime','实时','Realtime'],['prerecorded','录音文件','Pre-recorded'],['sync','同步','Sync']];
const button=(label,action,extra='')=>`<button type="button" data-pg="${action}" ${extra}>${label}</button>`;
export function playgroundPage(){const query=new URLSearchParams(routeLocation.hash.split('?')[1]||''),entry=capabilityProduct(query.get('capability')||(routeLocation.hash.startsWith('#/owner')?'target':defaultPlaygroundCapability));return `<div class="fh-workspace-head pg-page-head">${voiceWorld('recording')}<div><p class="fh-kicker">4Hz / ${L('在线体验','Playground')}</p><h1 data-pg-heading>${playgroundTitle(entry)}</h1><p data-pg-description>${L(...entry.detail)}</p></div><a href="#/docs" class="fh-text-link" data-pg-doc>${L('开发者文档','API documentation')}</a></div><div id="playground-root"></div>`;}
export function mountPlayground(root,{initialCapability=defaultPlaygroundCapability,embedded=false,externalControls=false,onStateChange=()=>{}}={}){
 const query=new URLSearchParams(embedded?'':routeLocation.hash.split('?')[1]||'');
 let capability=backendCapability((['identified','enrollment','e2v','emotion_stream','emotion_file'].includes(query.get('capability'))||capabilities.some(c=>c[0]===query.get('capability')))?query.get('capability'):initialCapability);
 let transport=transports.some(t=>t[0]===query.get('transport'))?query.get('transport'):(['e2v','emotion_file'].includes(capability)?'sync':'realtime');
 if(capability==='deepfake')transport='sync';
 if(capability==='e2v'&&transport==='realtime'||capability==='emotion_file'&&transport==='realtime')transport='sync';
 let keys=[],voices=[],voiceTotal=0,offset=0,voiceQuery='',voiceScope='',user=null,files=[],enrollmentId='',candidates=[],emotionMode='sec',language=getLocale()==='zh-CN'?'zh':'en',voiceName='',scope='user';
 if(capability==='identified')capability='diarization';
 let referenceRecorder=null,referenceTimer=null,referencePending=false,referenceRecording=false,referenceSeconds=0,referenceSamples=0,referenceChunks=[];
 const previewURLs=new Map();
 let settingsOpen=false,uploadOpen=false,accessOpen=false,returnToTarget=false,compareEnabled=true,connecting=false,connectedAccount=false,requiresLogin=false,guestQuotaExhausted=false,primaryRequested=false,namesOpen=false,contextTools=null;
 let capture=null,captureTimer=null,capturePending=false,capturing=false,captureFrames=[],captureSamples=0,captureKind='audio';
 let voiceLoad=0,voiceLoading=false,voiceError=false,voiceReady=false,voiceSearchTimer=null,targetSearchTimer=null,targetExpanded=false,targetQuery='',targetPage=0,targetSelectedVoice=null;
 const targetPageSize=16;
 let trial=null,speakerDiscovery=initialSpeakerDiscovery(),disposed=false,generation=0,operation=new AbortController(),busy=false,notice='',failed=false,result=null,job=null,confirmDelete='',voiceDetail=null;
 const events=new AbortController(),availability=new WeakMap();
 const alive=id=>!disposed&&root.isConnected&&(id==null||id===generation);
 const isASR=()=>asrCapabilities.includes(capability)||capability==='speaker_discovery';
 const isRealtime=()=>capability==='speaker_discovery'||asrCapabilities.includes(capability)&&transport==='realtime';
 const comparing=()=>compareEnabled&&(!embedded||capability==='target')&&!!comparisonBaseline(capability)&&!unsupported();
 const targetVoicesPending=()=>capability==='target'&&!voiceReady&&!voiceError;
 const needsTargetVoice=()=>capability==='target'&&(!enrollmentId||targetVoicesPending()||voiceError);
 const trialQuotaExhausted=()=>trial?.info?.remaining!=null&&trial.info.remaining<(trial.requiredAllowance||1);
 const isEmotion=()=>['e2v','emotion_stream','emotion_file'].includes(capability);
 const unsupported=()=>capability==='identified'&&transport==='sync'||capability==='deepfake'&&transport!=='sync';
 let sampleMode=false,sampleCleanupId='',usageNotesOpen=false;
 let fileSelection=0,comparisonEdits=[],comparisonEditing=[],uploadState=null,uploadedFile=null,restoredFile=null,retainedDraft=null;
 function clearUpload(){uploadState?.dispose();uploadState=null;}
 function prepareUpload(file){
  clearUpload();const id=generation,state=new AudioUploadState(file,{signal:operation.signal,onUpdate:snapshot=>{if(alive(id)&&uploadState===state){paintAudioUpload(root.querySelector('[data-pg-upload-status]'),snapshot);paintAudioUploadProgress(root.querySelector('[data-upload-progress]'),snapshot);if(snapshot.phase==='invalid')draw();}}});
  uploadState=state;uploadedFile=file;state.update({transcription:isASR()});void state.prepare();
 }
 let resultOptions={};
 let denoisePercent=0;
 let backgroundSpeechRejection=true,targetBackgroundSpeechRejection=false;
 let speakerVad=false;
 let detectionModel='general',threshold=0.9, detectionSettingsOpen=false;
 let cleanupLevel='off',translate=false,targetLanguage='en',textEmotion=false,sourceLanguage='',keyterms='',hotwordPoolId='';
 const activeDenoisePercent=()=>['standard','diarization'].includes(capability)?denoisePercent:0;
 const params=()=>({model:detectionModel,threshold,backgroundSpeechRejection:capability==='target'?targetBackgroundSpeechRejection:backgroundSpeechRejection,enrollmentId,speakerVad,candidates,emotionMode,language,cleanupLevel,translate,targetLanguage,textEmotion,sourceLanguage,keyterms,hotwordPoolId,denoisePercent:activeDenoisePercent()});
 const poolModel=new HotwordPools({api:proxy,onSelect:id=>{hotwordPoolId=id;if(alive())draw();},onChange:()=>{if(poolModel.ready&&!poolModel.loading&&!poolModel.pending&&!poolModel.error&&hotwordPoolId&&!poolModel.pools.some(pool=>String(pool.id)===hotwordPoolId&&pool.is_enabled))hotwordPoolId='';if(alive())draw();poolManager.render();}});
 const poolManager=poolDialog(poolModel,()=>root.querySelector('[data-pg="pools-manage"]')?.focus());
 function updateGuestStatus(){const el=root.querySelector('[data-guest-status]');if(el&&user?.is_guest)el.textContent=`${L('今日剩余','Trials left today')}: ${Number(user.remaining)||0} / ${Number(user.daily_limit)||20} · ${L('余额','Credit')}: $${Number(user.balance||0).toFixed(2)}`;}
 function releaseTrial(){if(trial){trial.leave();document.removeEventListener('visibilitychange',trial.visibility);trial=null;}}
 function reset({preserveDraft=false,preserveConnection=false}={}){sampleMode=false;sampleCleanupId='';root.querySelector('[data-official-sample-audio]')?.pause();if(!preserveDraft)retainedDraft=null;clearUpload();restoredFile=null;primaryRequested=false;if(!preserveConnection){generation++;operation.abort();operation=new AbortController();busy=false;}voiceLoad++;clearTimeout(voiceSearchTimer);clearTimeout(targetSearchTimer);voiceLoading=false;stopCapture();stopReferenceCapture();releaseTrial();speakerDiscovery=initialSpeakerDiscovery();result=null;comparisonEdits=[];comparisonEditing=[];job=null;notice='';failed=false;confirmDelete='';voiceDetail=null;}
 function snapshotDraft(){
  const selected=trial?.selectedFile||restoredFile||uploadState?.file;
  const draftFiles=selected?[selected]:[...files],texts=[];
  const lanes=trial?.trials||[trial],labels=comparisonLabels(capability);
  lanes.forEach((lane,index)=>{if(!lane)return;const value=lane.edited??sessionText(lane.session);if(value)texts.push({label:lanes.length>1?labels[index]:L('已保存的文字','Saved text'),value});});
  if(result?.comparison)result.comparison.forEach((lane,index)=>{const value=comparisonEdits[index]??fileResultText(lane.value);if(value)texts.push({label:labels[index],value});});
  else if(result){const value=fileResultText(result);if(value)texts.push({label:L('已保存的文字','Saved text'),value});}
  // Keep local content only; account keys, voice IDs and server tasks are reset.
  return draftFiles.length||texts.length?{files:draftFiles,texts:texts.length?texts:retainedDraft?.texts||[]}:retainedDraft;
 }
 function savedDraftView(){
  if(requiresLogin||!retainedDraft?.texts.length)return '';
  return `<section class="pg-saved-draft" data-pg-saved-draft>${retainedDraft.texts.map((text,index)=>`<div class="pg-saved-text"><div class="pg-toolbar"><h2>${escape(text.label)}</h2>${button(L('复制文字','Copy text'),'copy-saved-draft',`data-id="${index}" class="quiet"`)}</div><textarea data-input="saved-draft-${index}" rows="6" aria-label="${escape(text.label)}">${escape(text.value)}</textarea></div>`).join('')}</section>`;
 }
 function clearSavedDraft(){retainedDraft=null;root.querySelector('[data-pg-saved-draft]')?.remove?.();}
 function reconfigureVoices(update){
  const selected=trial?.selectedFile||uploadState?.file||restoredFile;
  reset();update();
  if(selected){if(isRealtime())restoredFile=selected;else prepareUpload(selected);}
  draw();
 }
 function storeRoute(){if(embedded)return;history.replaceState(null,'',browserRoute(`#/transcribe?capability=${capability}&transport=${transport}`,location.search));}
 function hasUnsavedEdits(){return trial?.edited!=null&&!!String(trial.edited).trim()||comparisonEdits.some(text=>text!=null);}
 function setCapability(value){value=backendCapability(value);if(value===capability)return;reset({preserveConnection:connecting&&!user});transport=capabilityProduct(value).transport;capability=value==='diarization'&&candidates.length?'identified':value;if(capability==='identified'&&transport==='sync')transport='realtime';if(capability==='e2v'&&transport==='realtime')transport='sync';if(capability==='emotion_file'&&transport==='realtime')transport='sync';files=[];offset=0;draw();storeRoute();if(capability==='standard'&&poolModel.key&&!poolModel.ready&&!poolModel.loading)void poolModel.load();if(user&&(capability==='voices'||capability==='target'||capability==='diarization'||capability==='identified'))void loadVoices();}
 function errorMessage(error){if(capability==='deepfake'&&(error?.code||error?.error?.code)==='insufficient_speech')return L('无人声。本次不进行人声鉴伪，不作真伪判断。请换一段含人声的录音重试。','No speech detected. No authenticity verdict is made. Try a recording that contains speech.');return localizeError(error);}
 function banner(){if(capability==='target'&&voiceError)return '';return notice&&!requiresLogin?`<p class="pg-message ${failed?'error':''}" role="${failed?'alert':'status'}">${escape(notice)}</p>`:'';}
 function standardOptions(){
  if(capability!=='standard')return '';

  const select=(id,label,value,choices)=>`<label>${label}<select data-input="${id}">${choices.map(([v,t])=>`<option value="${v}" ${value===v?'selected':''}>${t}</option>`).join('')}</select></label>`;
  return `<fieldset class="pg-asr-options"><legend>${L('转写增强','Transcription enhancements')}</legend><div class="pg-asr-option-grid">${select('asr-language',L('音频语言','Audio language'),sourceLanguage,[['',L('自动识别','Auto-detect')],['zh',L('中文','Chinese')],['en',L('英语','English')],['ja',L('日语','Japanese')],['ko',L('韩语','Korean')],['es',L('西班牙语','Spanish')]])}${select('asr-cleanup',L('文本清理','Text cleanup'),cleanupLevel,[['off',L('关闭','Off')],['light',L('轻度清理','Light')],['standard',L('标准清理','Standard')]])}${select('asr-translate',L('翻译','Translation'),translate?'on':'off',[['off',L('关闭','Off')],['on',L('开启','On')]])}<label>${L('翻译目标语言','Translate to')}${languageControl('asr-target',targetLanguage,{customLabel:L('自定义翻译目标语言代码','Custom translation language code'),otherLabel:L('其他语言…','Other language…')})}</label>${select('asr-emotion',L('文本情感','Text emotion'),textEmotion?'on':'off',[['off',L('关闭','Off')],['on',L('开启','On')]])}<label>${L(`热词（逗号或换行分隔，最多 ${transport==='prerecorded'?1000:100} 个）`,`Keyterms (comma or newline separated, up to ${transport==='prerecorded'?1000:100})`)}<textarea data-input="asr-keyterms" rows="2">${escape(keyterms)}</textarea></label>${poolSelect(poolModel,hotwordPoolId,{guest:!!user?.is_guest})}</div><p class="pg-hint">${transport==='realtime'?L('翻译与文本情感分别开启，文本情感默认关闭。原始转写与清理、翻译结果分别展示。','Translation and text emotion are independent; text emotion is off by default. Raw transcription and cleanup/translation results are shown separately.'):L('清理与翻译可组合使用。返回 text 优先使用译文，其次为清理后的文本，未生成对应结果时回退到原始转写。情绪结果与处理状态单独返回；未完成时会显示提示。','Cleanup and translation can be combined. The text result prefers translation, then cleaned text, falling back to the original transcript when unavailable. Emotion results and status are reported separately; incomplete analysis is reported.')}</p></fieldset>`;
 }
 function savedVoiceChoices(){
  const selected=voices.find(v=>voiceId(v)===enrollmentId)||targetSelectedVoice,recent=lastTargetVoice(user,getSelectedKey());
  const pageVoices=selected&&!targetExpanded&&!voices.some(v=>voiceId(v)===enrollmentId)?[selected,...voices.slice(0,targetPageSize-1)]:voices;
  const hasNext=(targetPage+1)*targetPageSize<voiceTotal;
  return `<section class="pg-saved-voices" aria-labelledby="pg-saved-voices-title"><div class="pg-saved-heading"><div><h2 id="pg-saved-voices-title">${L('使用已保存的声音','Use a saved voice')}</h2><p>${enrollmentId?L('已选好目标声音，可以直接开始转写。','Your target voice is selected. Start transcribing when ready.'):L('选择一个声音，即可开始转写。','Choose a voice to start transcribing.')}</p></div>${button(L('录入其他声音','Add another voice'),'enroll-target','class="quiet pg-add-voice"')}</div>${targetExpanded?`<label class="pg-saved-search"><span>${L('查找声音','Find a voice')}</span><input type="search" data-input="target-query" value="${escape(targetQuery)}" placeholder="${L('搜索声纹名称','Search saved voices')}"></label>`:''}<div class="pg-saved-grid" role="group" aria-label="${L('选择目标声音','Choose the target voice')}">${pageVoices.map(v=>{const id=voiceId(v),checked=id===enrollmentId;return button(`<span class="pg-voice-avatar" aria-hidden="true">${escape(Array.from(v.name||L('声音','Voice'))[0])}</span><span class="pg-voice-card-copy"><strong>${escape(v.name||id)}</strong><small>${checked?id===recent?L('上次选择 · 当前使用','Last selected · In use'):L('当前使用','Selected'):id===recent?L('上次选择','Last selected'):L('已保存，可直接使用','Saved and ready')}</small></span><span class="pg-voice-check" aria-hidden="true">${checked?'✓':''}</span>`,'select-voice',`class="pg-voice-card" data-value="${escape(id)}" aria-pressed="${checked}"`);}).join('')||`<p class="pg-hint">${L('没有找到这个声音。','No matching voice found.')}</p>`}</div>${targetExpanded||voiceTotal>4?`<div class="pg-saved-more">${button(targetExpanded?L('收起列表','Show fewer'):L('查看全部声音','View all voices'),'target-expand',`class="quiet" aria-expanded="${targetExpanded}"`)}</div>`:''}${targetPage||hasNext?`<nav class="pg-saved-pagination" aria-label="${L('已保存声音分页','Saved voice pages')}">${button(L('上一页','Previous'),'target-prev',targetPage===0?'disabled':'')}<span aria-live="polite">${L('第 ','Page ')}${targetPage+1}${L(' 页','')}</span>${button(L('下一页','Next'),'target-next',hasNext&&!voiceLoading?'':'disabled')}</nav>`:''}${!enrollmentId?`<div class="pg-saved-start"><button type="button" class="primary pg-record" disabled>${productIcon('mic')}${L('开始转写','Start transcribing')}</button></div>`:''}</section>`;
 }
 function sampleControls(){
  const sample=officialSamples[capability];if(!sample||!user||!getSelectedKey()||targetVoicesPending()||voiceError||sampleMode||capturing||capturePending||busy||trial?.active||trial?.pending)return '';
  return `<aside class="pg-sample-bar" aria-label="${L('官方音频样例','Official audio sample')}"><span class="pg-sample-label">${L('示例音频','Sample audio')}</span><div class="pg-sample-actions">${button(L('试听','Listen'),'sample-preview','class="quiet"')}${button(L('运行样例','Run sample'),'sample-run',`class="quiet pg-sample-run" title="${L('按实际 API 调用计费','Uses account credit per API call')}"`)}</div><audio data-official-sample-audio preload="none" src="${sample.src}" hidden></audio></aside>`;
 }
 function utilityFooter(){
  const sample=officialSamples[capability],copyId='pg-usage-copy-'+capability;
  const details=`<p>${L('音频发送至 4Hz 处理，按实际 API 调用计费。','Audio is processed by 4Hz and billed per API call.')}${isEmotion()?L('情绪标签与描述分别调用计费。',' Sentiment labels and descriptions are separate calls.'):comparing()&&enrollmentId?L('双路转写对照按两次调用计费。',' Transcription comparison uses two calls.'):''}</p>${sample?`<p>${L('示例音频仅作体验输入，运行时调用真实接口。','Sample audio is an input; running it calls the live API.')}${capability==='target'?L('目标样例包含两次转写调用。',' The target sample uses two transcription calls.'):''} <a href="/assets/samples/SOURCES.md" target="_blank" rel="noopener">${L('查看音频来源','Audio sources')}</a></p>`:''}`;
  return `<footer class="${embedded?'pg-embedded-note':'pg-studio-footer'}"><div class="pg-utility-row">${sampleControls()}<div class="pg-utility-links">${button(L('使用说明','Usage notes'),'usage-toggle',`class="quiet pg-usage-toggle" aria-expanded="${usageNotesOpen}" aria-controls="${copyId}"`)}${embedded?'':access()}</div></div>${usageNotesOpen?`<div class="pg-usage-copy" id="${copyId}">${details}</div>`:''}</footer>`;
 }
 function sampleSurface(){return `<div class="pg-sample-surface"><div class="pg-toolbar"><strong>${L('官方样例 · 真实分析','Official sample · Live analysis')}</strong>${button(L('返回录音','Back to recording'),'sample-exit',`class="quiet" ${busy?'disabled':''}`)}</div>${capability==='target'?`<p class="pg-hint">${L('样例声纹在运行后自动清理；意外中断可到声纹管理检查。','The sample voiceprint is cleaned up after the run. Check voice management if interrupted.')}</p>`:''}${uploadState?`<div data-pg-upload-status>${renderAudioUpload(uploadState)}</div>`:''}${sampleCleanupId?`<p class="pg-message error" role="alert">${L('示例声纹未能自动删除，请到声纹管理删除“4Hz sample voice”。','The sample voiceprint could not be deleted automatically. Delete “4Hz sample voice” in voice management.')} <a href="#/transcribe?capability=voices">${L('管理声纹','Manage voiceprints')}</a></p>`:''}</div>`;}
 async function submitSample(){
  if(locked()||!officialSamples[capability]||!user||!getSelectedKey())return;
  const kind=capability,key=getSelectedKey();releaseTrial();clearUpload();retainedDraft=null;sampleMode=true;sampleCleanupId='';
  await run(async id=>{
   const input=await loadOfficialSample(kind,{signal:operation.signal});if(!alive(id))return;
   files=[input.file];prepareUpload(input.file);draw();await uploadState.prepare();if(!alive(id))return;
   const response=await analyzeOfficialSample({capability:kind,...input,apiKeyId:key,parameters:params(),signal:operation.signal,formatError:errorMessage,
    onUpdate:value=>{if(alive(id)){result={comparison:value};draw();}},
    onCleanupFailure:id=>{sampleCleanupId=id;}
   });
   if(alive(id)){uploadState?.update({phase:response.comparison?.some(lane=>lane.status==='failed')?'failed':'complete'});return response;}
  });
 }
 function voiceSteps(step){return `<ol class="pg-voice-steps" aria-label="${L('体验步骤','Experience steps')}"><li ${step===1?'aria-current="step"':''}><span>${step>1?'✓':'1'}</span>${L('录入声音','Add your voice')}</li><li ${step===2?'aria-current="step"':''}><span>2</span>${L('开始转写','Transcribe')}</li></ol>`;}
 function targetSetup(){
  if(targetVoicesPending())return `<section class="pg-target-setup pg-voice-loading" aria-busy="true" role="status"><span class="pg-voice-loading-dot" aria-hidden="true"></span><div><h2>${L('正在查找已保存的声音','Looking for your saved voices')}</h2><p>${L('稍等一下，无需重复录制。','One moment. No need to record again.')}</p></div></section>`;
  if(voiceError)return `<section class="pg-target-setup"><h2>${L('暂时无法读取已保存的声音','Could not load your saved voices')}</h2><p>${L('请重试，已有声纹不会因此丢失。','Please try again. Your saved voices have not been removed.')}</p><div class="pg-setup-actions">${button(L('重新加载声音','Reload saved voices'),'voices-refresh','class="primary"')}</div></section>`;
  if(voices.length)return savedVoiceChoices();
  return `<section class="pg-target-setup" aria-labelledby="pg-target-setup-title">${voiceSteps(1)}<h2 id="pg-target-setup-title">${L('先录入你的声音','Add your voice')}</h2><p class="pg-setup-hint">${L(`读一句话，约 5–${enrollmentMaxSeconds()} 秒。`,`Read one sentence, about 5–${enrollmentMaxSeconds()} seconds.`)}</p><div class="pg-setup-actions">${button(productIcon('mic')+L('录制我的声音','Record my voice'),'enroll-target','class="primary pg-record"')}</div></section>`;
 }
 function voiceFields(){
  if(capability==='target')return savedVoiceChoices();
  if(embedded||!['diarization','identified'].includes(capability))return '';
  return `<div class="pg-context-tools"><details class="pg-voice-select" ${namesOpen?'open':''}><summary>${L('标注姓名','Name speakers')}<span>${candidates.length?L('已选 '+candidates.length,candidates.length+' selected'):L('可选','Optional')}</span></summary><div class="pg-voice-popover"><div class="pg-voice-heading"><span>${L('选择最多 8 个声纹','Choose up to 8 voiceprints')}</span>${button(L('管理声纹','Manage voices'),'capability','data-value="voices" class="quiet"')}</div><div class="pg-candidates">${voices.map(v=>{const id=v.enrollment_id||v.id;return `<label><input data-candidate type="checkbox" value="${escape(id)}" ${candidates.includes(id)?'checked':candidates.length>=8?'disabled':''}><span>${escape(v.name||id)}</span></label>`;}).join('')||`<p class="pg-hint">${L('暂无声纹，可直接按说话人编号转写。','No voiceprints yet. Speaker numbers work without them.')}</p>`}</div></div></details></div>`;
 }

 function chooseEmotion(value){if(locked()||!['labels','description'].includes(value)||(value==='labels')===(capability==='e2v'))return;reset();capability=value==='labels'?'e2v':'emotion_file';transport='sync';emotionMode='sec';files=[];draw();storeRoute();}
 function enrollTarget(){if(locked())return false;returnToTarget=true;voiceName='';scope='user';setCapability('enrollment');return true;}
 let referenceReplaceIndex=null;
 function stopReferenceCapture(){clearInterval(referenceTimer);referenceTimer=null;referenceRecorder?.dispose();referenceRecorder=null;referencePending=false;referenceRecording=false;referenceReplaceIndex=null;}
 function referenceClips(){return `<div class="pg-actions">${button(referencePending?L('等待麦克风…','Waiting for microphone…'):referenceRecording?L('停止并使用','Stop and use'):L('现场录制一段','Record a clip'),referenceRecording?'reference-stop':'reference-start',referencePending||busy||(!referenceRecording&&files.length>=1)?'disabled':'')}${referenceRecording?liveRecordingMarkup(L('声音动态','Voice activity')):''}</div><div class="pg-reference-clips">${files.map((file,i)=>{let url=previewURLs.get(file);if(!url){url=URL.createObjectURL(file);previewURLs.set(file,url);}return `<div><span>${i+1}. ${escape(file.name)}</span><audio controls preload="metadata" src="${escape(url)}" aria-label="${L('试听参考音频','Preview reference clip')} ${i+1}"></audio>${button(L('删除录音','Delete recording'),'reference-remove',`data-id="${i}" ${referenceRecording||referencePending||busy?'disabled':''}`)}${button(L('重录','Re-record'),'reference-rerecord',`data-id="${i}" ${referenceRecording||referencePending||busy?'disabled':''}`)}</div>`;}).join('')}</div>`;}
 async function startReference(replaceIndex=null){if(referencePending||referenceRecording||busy||(replaceIndex==null&&files.length>=1))return;if(replaceIndex!=null&&(!Number.isInteger(replaceIndex)||!files[replaceIndex]))return;referenceReplaceIndex=replaceIndex;uploadOpen=true;const id=generation;referencePending=true;referenceChunks=[];referenceSeconds=0;referenceSamples=0;const recorder=new TrialRecorder();referenceRecorder=recorder;draw();try{await recorder.start(frame=>{if(!alive(id)||referenceRecorder!==recorder)return;referenceChunks.push(frame);referenceSamples+=frame.byteLength/2;paintPCMFrame(root.querySelector('[data-live-meter]'),frame,referenceSamples/16000,8);},error=>{if(!alive(id)||referenceRecorder!==recorder)return;stopReferenceCapture();notice=L('录音中断，请重试：','Recording interrupted. Please retry: ')+error;failed=true;draw();});if(!alive(id)||referenceRecorder!==recorder){recorder.dispose();return;}referencePending=false;referenceRecording=true;const started=Date.now();referenceTimer=setInterval(()=>{referenceSeconds=Math.min(8,(Date.now()-started)/1000);if(referenceSeconds>=8)void finishReference();else{const status=root.querySelector('.pg-reference-time');if(status)status.textContent=referenceSeconds.toFixed(1)+' / 8 '+L('秒','seconds');}},100);draw();}catch(error){if(alive(id)&&referenceRecorder===recorder){stopReferenceCapture();notice=L('无法使用麦克风，请检查权限：','Cannot access microphone. Check permission: ')+errorMessage(error);failed=true;draw();}}}
 async function finishReference(){if(!referenceRecording||referencePending)return;const id=generation,recorder=referenceRecorder;referencePending=true;clearInterval(referenceTimer);try{await recorder.stop();if(!alive(id)||referenceRecorder!==recorder)return;const length=Math.min(128000,referenceChunks.reduce((sum,b)=>sum+b.byteLength/2,0));if(length<16000)throw new Error(L('每段至少录制 1 秒，请重新录制。','Each clip must be at least 1 second. Please record again.'));const pcm=new Int16Array(length);let offset=0;for(const chunk of referenceChunks){const view=new DataView(chunk);for(let i=0;i<view.byteLength&&offset<length;i+=2)pcm[offset++]=view.getInt16(i,true);}const file=new File([encodeWav16kMono(pcm)],`reference-${(referenceReplaceIndex??files.length)+1}-${Date.now()}.wav`,{type:'audio/wav'});if(referenceReplaceIndex==null)files=[...files,file];else files=files.map((old,index)=>index===referenceReplaceIndex?file:old);notice=L('录音已添加，可试听后创建参考。','Clip added. Preview it before creating the reference.');failed=false;}catch(error){if(alive(id)){notice=errorMessage(error);failed=true;}}finally{if(alive(id)&&referenceRecorder===recorder){stopReferenceCapture();draw();}}}
 function stopCapture(){clearInterval(captureTimer);captureTimer=null;capture?.dispose();capture=null;capturePending=false;capturing=false;}
 async function startCapture(){
  if(locked()||!user||!getSelectedKey()||needsTargetVoice())return;
  retainedDraft=null;clearUpload();uploadedFile=null;const id=generation;captureKind=capability==='enrollment'?'enrollment':'audio';captureFrames=[];captureSamples=0;capturePending=true;result=null;job=null;files=[];comparisonEdits=[];comparisonEditing=[];notice='';failed=false;
  const recorder=new TrialRecorder();capture=recorder;draw();
  try{await recorder.start(frame=>{
   if(!alive(id)||capture!==recorder)return;captureFrames.push(frame);captureSamples+=frame.byteLength/2;paintPCMFrame(root.querySelector(embedded?'.pg-embedded-wave [data-live-meter]':'[data-live-meter]'),frame,captureSamples/16000,captureMaxSeconds());
   const time=root.querySelector('[data-recording-time]'),seconds=Math.floor(captureSamples/16000);if(time)time.textContent=L('正在录音','Recording')+' · '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  },error=>{if(alive(id)&&capture===recorder){stopCapture();notice=L('录音中断，请重试：','Recording interrupted: ')+error;failed=true;draw();}});
  if(!alive(id)||capture!==recorder){recorder.dispose();return;}capturePending=false;capturing=true;draw();
  const captureStarted=Date.now();captureTimer=setInterval(()=>{if(Date.now()-captureStarted>=captureMaxSeconds()*1000||captureSamples>=captureMaxSeconds()*16000)void finishCapture();},100);
  }catch(error){if(alive(id)&&capture===recorder){stopCapture();notice=L('无法使用麦克风，请检查权限后重试。','Cannot access your microphone. Check permission and try again.');failed=true;draw();}}
 }
 async function finishCapture(){
  if(!capturing||capturePending)return;const id=generation,recorder=capture;capturePending=true;clearInterval(captureTimer);draw();
  try{await recorder.stop();if(!alive(id)||capture!==recorder)return;
   const max=captureMaxSeconds()*16000,length=Math.min(max,captureSamples);
   if(length<16000)throw new Error(L('请至少说 1 秒钟，再试一次。','Please record at least 1 second.'));
   const pcm=new Int16Array(length);let offset=0;for(const chunk of captureFrames){const v=new DataView(chunk);for(let i=0;i<v.byteLength&&offset<length;i+=2)pcm[offset++]=v.getInt16(i,true);}
   files=[new File([encodeWav16kMono(pcm)],captureKind==='enrollment'?'reference.wav':'recording-1.wav',{type:'audio/wav'})];
   stopCapture();captureFrames=[];
   const syncLimit=transport==='sync'&&isASR()?15:transport==='sync'&&isEmotion()?emotionSyncMaxSeconds:0;
   const switchedToPre=syncLimit>0&&length>syncLimit*16000;
   if(switchedToPre){transport='prerecorded';storeRoute();}
   await submitAudio();
   if(switchedToPre&&alive(id)&&!failed){notice=L(`录音超过 ${syncLimit} 秒，已改用录音文件。`,`Recording exceeded ${syncLimit} seconds; Pre-recorded was used.`);draw();}
  }catch(error){if(alive(id)){stopCapture();notice=errorMessage(error);failed=true;draw();}}
 }
 function enrollmentMaxSeconds(){return user?.is_guest?8:10;}
 function captureMaxSeconds(){return captureKind==='enrollment'?enrollmentMaxSeconds():capability==='deepfake'?10:120;}
 function uploadForm(){
  const enrollment=capability==='enrollment',working=busy||capturePending||capturing,canRun=user&&getSelectedKey()&&!unsupported();
  const disabled=working||!canRun?'disabled':'';
  const selected=!enrollment&&Boolean(uploadState),uploadLabel=selected?L('更换音频','Change audio'):L('上传音频','Upload audio');
  const uploadView=selected?`<div data-pg-upload-status>${renderAudioUpload(uploadState)}</div>`:'';
  const mirrored=embedded&&externalControls&&!enrollment;
  const primary=mirrored?'':selected?`<button class="primary pg-record pg-file-run" ${working||!canRun?'disabled':''}>${busy?L('正在分析…','Analyzing…'):L('开始分析','Start analysis')}</button>`:button(`${capturing?'<span class="trial-stop-mark"></span>':productIcon('mic')}${capturePending?L('正在准备…','Preparing…'):capturing?L(enrollment?'完成并创建声纹':'停止并分析',enrollment?'Finish & create voice':'Stop & analyze'):L(enrollment?'开始录制':'开始录音',enrollment?'Start recording':'Start recording')}`,capturing?'capture-stop':'capture-start',`class="primary pg-record" ${!canRun||busy||capturePending?'disabled':''}`);
  const formats=L('WAV、MP3、FLAC、M4A、OGG；PCM 为 16 kHz 单声道 16 位小端。','WAV, MP3, FLAC, M4A, OGG; raw PCM: 16 kHz, mono, signed 16-bit LE.');
  const directUpload=`${mirrored?'':`<button type="button" class="quiet pg-direct-upload" data-pg="choose-file" ${disabled}>${productIcon('upload')}<span>${uploadLabel}</span></button>`}<input data-input="files" type="file" accept="${audioUploadAccept}" aria-label="${uploadLabel}" hidden ${disabled}>`;
  const references=`<details class="pg-upload-secondary" ${uploadOpen?'open':''}><summary>${productIcon('upload')}${L('或上传已有音频','Or upload audio')}</summary><label class="pg-file-picker"><span class="pg-file-button">${L('选择一段参考音频','Choose one reference clip')}</span><input data-input="files" type="file" accept="${audioUploadAccept}" aria-label="${L('选择参考音频','Choose reference clip')}" multiple ${disabled}></label>${enrollment?referenceClips():''}<p class="pg-hint">${formats}</p><label>${L('归属范围','Scope')}<select data-input="scope"><option value="user" ${scope==='user'?'selected':''}>${L('账户级','Account')}</option><option value="api_key" ${scope==='api_key'?'selected':''}>${L('当前 Key','Current key')}</option></select></label><button class="pg-file-run" ${working||!canRun||![1,3].includes(files.length)?'disabled':''}>${L('创建目标说话人参考','Create target-speaker reference')}</button></details>`;
  const selection=files.length?`<div class="pg-upload-selection"><span>${escape(files[0].name)}</span>${!working&&!result?`<button class="quiet pg-file-run" ${!canRun?'disabled':''}>${L('重新分析','Try again')}</button>`:''}</div>`:'';
  return `<form data-pg-form="run" class="pg-audio-form ${mirrored?'pg-mirrored-form':''}">
   ${enrollment?`${returnToTarget?'':`<label class="pg-voice-name">${L('名称（可选）','Name (optional)')}<input data-input="name" maxlength="64" value="${escape(voiceName)}" placeholder="${L('例如：我的声音','e.g. My voice')}"></label>`}<blockquote class="pg-reading-prompt">${L('你好，这是我的声音。今天我想分享一段日常的小事：清晨的阳光照进房间，我泡好一杯热茶，打开窗户，听见街道上慢慢热闹起来。','Hello, this is my voice. This morning, sunlight came through the window as I made a cup of tea. I opened the window, heard the street slowly coming to life, and thought about the plans I had for the day.')}</blockquote>`:''}
   <div class="pg-capture-controls ${mirrored&&!selected&&!busy?'pg-capture-external':''}">${primary}${enrollment&&(capturing||capturePending)?`<div class="pg-capture-edit-actions">${button(L('重录','Re-record'),'capture-restart',`class="quiet" ${capturePending?'disabled':''}`)}${button(L('删除录音','Delete recording'),'capture-discard','class="quiet"')}</div>`:''}${selected?(embedded?'':uploadView):capturing?(embedded?'':liveRecordingMarkup(L('声音动态','Voice activity'))):`<span class="pg-capture-hint">${L(enrollment?'说 约 5 秒，自动完成注册':'说一段话，停止后自动分析',enrollment?'Speak for about 5 seconds. We’ll do the rest.':'Speak a little. Stop to analyze automatically.')}</span>`}${selected?`<div class="pg-upload-actions">${!working?`${directUpload}${button(L('改用录音','Use microphone'),'clear-upload','class="quiet"')}`:button(L('取消分析','Cancel analysis'),'cancel','class="quiet"')}</div>`:!enrollment&&!working?directUpload:''}${busy&&!selected?button(L('停止等待','Stop waiting'),'cancel','class="quiet"'):''}</div>
   ${transport==='sync'&&!enrollment&&!capturing&&capability!=='deepfake'?`<p class="pg-hint">${isASR()?L('同步音频最多 15 秒；更长音频请切换到录音文件。','Sync accepts up to 15 seconds. Use Pre-recorded for longer audio.'):L('同步音频最多 10 秒；更长音频请切换到录音文件。','Sync accepts up to 10 seconds. Use Pre-recorded for longer audio.')}</p>`:''}
   ${embedded&&(capturing||selected)?`<div class="pg-embedded-wave">${selected?uploadView:meterMarkup(L('正在聆听你的声音','Listening to your voice'),false,true)}</div>`:''}
   ${capability==='deepfake'&&!capturing?`<div class="pg-audio-guidance"><p>${L('1–10 秒 · 最大 25 MB · WAV、MP3、M4A、FLAC','1–10 seconds · Up to 25 MB · WAV, MP3, M4A, FLAC')}</p><p>${L('结果为模型判断，不能作为真实性保证。','Model predictions do not guarantee authenticity.')}</p></div>`:''}
   ${enrollment?references:selected?`<div data-upload-progress>${renderAudioUploadProgress(uploadState)}</div>`:selection}
   ${enrollment?'':!result&&!capturing?`<div class="pg-audio-idle">${selected?'':`<p>${busy?L('正在分析音频，结果会显示在这里。','Analyzing audio. Results will appear here.'):L('录音或上传音频后，结果会显示在这里。','Record or upload audio to see the result here.')}</p>`}</div>`:''}
  </form>`;
 }
 function manageVoices(){return voiceLibrary({voices,total:voiceTotal,offset,query:voiceQuery,scope:voiceScope,loading:voiceLoading,error:voiceError,confirmDelete,detail:voiceDetail});}
 function deepfakeOutput(payload){
  const summary=deepfakeResultSummary(payload,getLocale());
  return `<section class="pg-analysis-result pg-deepfake-result" aria-live="polite">
   <div class="pg-toolbar"><h2>${L('检测结果','Detection result')}</h2>${button(L('复制结果','Copy result'),'copy-text')}</div>
   <div class="pg-deepfake-summary">
    <strong class="pg-deepfake-verdict"><span class="pg-deepfake-verdict-full">${escape(summary.verdict)}</span><span class="pg-deepfake-verdict-compact">${escape(summary.compactVerdict)}</span></strong>
    ${summary.score?`<div class="pg-deepfake-score"><span class="pg-deepfake-score-label">${escape(summary.scoreLabel)}${L('：',':')}</span><strong>${escape(summary.score)}</strong><details class="pg-deepfake-info"><summary aria-label="${escape(L('分数说明','About this score'))}">ⓘ</summary><span class="pg-deepfake-info-tip" role="note">${escape(summary.note)}</span></details></div>`:''}
   </div>
   <details class="pg-json-panel"><summary class="pg-json-heading"><span>${L('查看技术详情','View technical details')}</span><span>JSON +</span></summary><pre class="pg-output pg-json"><code>${highlightJSON(result)}</code></pre></details>
  </section>`;
 }
 function comparisonOutput(){
  const labels=comparisonLabels(capability);
  return `<div class="pg-comparison-grid pg-file-comparison">${result.comparison.map((state,i)=>{
   const payload=resultPayload(state.value),utterances=payload?.utterances||[],text=utterances.length?utterances.map(u=>u.text||'').join('\n'):payload?.text||'';
   return `<section class="pg-comparison-lane"><header class="trial-result-header"><h2>${labels[i]}</h2><span role="status">${state.status==='unavailable'?L('尚未添加声纹','No voiceprint added'):state.status==='pending'?L('正在处理…','Processing…'):state.status==='failed'?L('未完成','Failed'):L('已完成','Complete')}</span>${text?`<div class="trial-result-actions">${button(comparisonEditing[i]?L('完成编辑','Done editing'):L('编辑文字','Edit text'),'edit-comparison',`data-id="${i}" class="quiet"`)}${button(L('复制文字','Copy text'),'copy-comparison',`data-id="${i}" class="quiet"`)}</div>`:''}</header>${comparisonEditing[i]?`<label class="trial-editor"><span class="small muted">${L('编辑文字','Edit text')}</span><textarea rows="9" data-input="comparison-text-${i}" aria-label="${labels[i]}">${escape(comparisonEdits[i]??text)}</textarea></label>`:`<div class="trial-transcript">${comparisonEdits[i]!=null?`<p class="trial-paragraph">${escape(comparisonEdits[i])}</p>`:state.status==='failed'?`<p class="trial-message error" role="alert">${escape(errorMessage(state.error))}</p>`:utterances.length?utterances.map(u=>`<p class="trial-paragraph"><span class="trial-speaker">${escape(speakerLabel(u,voices))}</span>${escape(u.text)}</p>`).join(''):text?`<p class="trial-paragraph">${escape(text)}</p>`:`<p class="trial-empty">${state.status==='unavailable'?L('添加声纹后，这里会显示目标说话人的结果。','Add a voiceprint to see the target speaker’s words here.'):state.status==='pending'?L('文字会显示在这里。','Your transcript will appear here.'):L('未检测到语音。','No speech detected.')}</p>`}</div>`}</section>`;
  }).join('')}</div>`;
 }
 function output(){if(!result)return '';if(result.sentiment){const parts=[['labels',L('情绪标签','Sentiment labels')],['description',L('情绪描述','Sentiment description')]];return `<section class="pg-analysis-result" aria-live="polite"><div class="pg-toolbar"><h2>${L('结果','Result')}</h2>${button(L('复制结果','Copy result'),'copy-text')}</div>${parts.map(([key,title])=>{const part=result.sentiment[key],payload=resultPayload(part?.value),value=payload.text||payload.description||payload.caption||payload.best_label||payload.label;return `<section class="trial-enhancement"><h3>${title}</h3><p>${escape(part?.error||value||L('未返回文字结果，请查看原始响应。','No text returned; see the raw response.'))}</p></section>`;}).join('')}<details class="pg-json-panel"><summary>${L('查看原始响应','View raw response')}</summary><pre class="pg-output pg-json"><code>${highlightJSON(result)}</code></pre></details></section>`;}if(result.comparison)return comparisonOutput();const payload=resultPayload(result);if(capability==='deepfake')return deepfakeOutput(payload);const text=payload.text||payload.transcript||payload.best_label||payload.label;const enhancements=isASR()?visibleEnhancements({...fileEnhancementSession(result),enhancements:resultOptions},capability==='standard'?params():{}):[];const emptyTranscript=isASR()&&!fileResultText(result);return `<section class="pg-analysis-result" aria-live="polite"><div class="pg-toolbar"><h2>${L('结果','Result')}</h2>${button(L('复制结果','Copy result'),'copy-text',emptyTranscript?`disabled title="${L('未识别到文字，没有可复制的内容','No speech was recognized, so there is nothing to copy')}"`:'')}</div>${emptyTranscript?`<p class="pg-hint" role="status">${L('未识别到文字。可以换一段含清晰人声的音频重试。','No speech was recognized. Try audio with clear speech.')}</p>`:''}${text?`<div class="pg-result-text">${escape(text)}</div>`:''}${payload.full_text&&payload.full_text!==text?`<section class="trial-enhancement"><h3>${L('原始转写','Original transcript')}</h3><p>${escape(payload.full_text)}</p></section>`:''}${capability!=='deepfake'&&payload.label&&text!==payload.label?`<p class="pg-hint">${escape(payload.label)}</p>`:''}${enhancements.length?`<div class="trial-processed">${renderEnhancements(enhancements,getLocale()==='zh-CN',{copyAttribute:'data-file-enhancement-copy'})}</div>`:''}${Array.isArray(payload.top_emotions)?`<div class="pg-emotion-scores">${payload.top_emotions.filter(e=>Number.isFinite(Number(e.score))).map(e=>{const score=Math.max(0,Math.min(1,Number(e.score)));return `<div><span>${escape(e.label)}</span><meter min="0" max="1" value="${score}" aria-label="${escape(e.label)}"></meter><span>${Math.round(score*100)}%</span></div>`;}).join('')}</div>`:''}${Array.isArray(payload.utterances)?payload.utterances.map(v=>`<div class="pg-speaker"><strong>${escape(speakerLabel(v,voices)||L('说话人未知','Unknown speaker'))}</strong>${escape(v.text)}</div>`).join(''):''}${Array.isArray(payload.events)?payload.events.filter(e=>e.type==='final_emotion').map(e=>`<div class="pg-speaker"><strong>${escape(e.label||e.mode)}</strong>${escape(e.text||'')}</div>`).join(''):''}<details class="pg-json-panel"><summary class="pg-json-heading"><span>${L('查看原始响应','View raw response')}</span><span>JSON +</span></summary><pre class="pg-output pg-json"><code>${highlightJSON(result)}</code></pre></details></section>`;}
 function locked(){return busy||referenceRecording||referencePending||capturing||capturePending||trial?.active||trial?.pending||capability==='target'&&voiceLoading||embedded&&voiceLoading;}
 // A host may mirror the primary action without creating a second audio session.
 function primaryState(){
  const active=Boolean(referenceRecording||capturing||trial?.active),pending=Boolean(referencePending||capturePending||trial?.pending);
  const working=Boolean(locked()),connected=Boolean(user&&getSelectedKey());
  let label=L('开始录音','Start recording'),disabled=disposed||!connected||unsupported(),action='record';
  if(referenceRecording){label=L('停止并使用','Stop and use');disabled=referencePending;action='reference-stop';}
  else if(capturing){label=L(capability==='enrollment'?'完成并创建声纹':'停止并分析',capability==='enrollment'?'Finish & create voice':'Stop & analyze');disabled=capturePending;action='capture-stop';}
  else if(trial?.active){label=trial.fileInput?L('停止处理','Stop processing'):L('停止录音','Stop recording');disabled=false;action='trial-stop';}
  else if(trial?.pending&&(trial.finishing||trial.session?.status==='finishing')){label=L('停止等待','Stop waiting');disabled=false;action='trial-stop';}
  else if(busy||pending||targetVoicesPending()||embedded&&voiceLoading){label=connecting?L('正在连接…','Connecting…'):pending?L('正在准备…','Preparing…'):L('正在处理…','Processing…');disabled=true;}
  else if(sampleMode){label=L('重新运行样例','Run sample again');action='sample';}
  else if(trial?.selectedFile||uploadState){label=L('开始分析','Start analysis');action='analyze';if(!trial?.selectedFile&&uploadState?.snapshot().phase==='invalid')disabled=true;}
  else if(needsTargetVoice()){if(voiceError){label=L('重新加载声音','Reload saved voices');action='reload-voices';}else if(voices.length){label=L('请先选择声音','Choose a voice first');action='choose-voice';disabled=true;}else{label=L('录制声纹','Record a voiceprint');action='enroll-target';}}
  else if(capability==='target')label=L('开始转写','Start transcribing');
  else if(capability==='enrollment')label=L('录制并创建声纹','Record & create voice');
  else if(capability==='voices')disabled=true;
  if(trial&&!active&&(!trial.info||trialQuotaExhausted()))disabled=true;
  if(disposed)disabled=true;
  return {label,disabled,primaryLabel:label,primaryDisabled:disabled,working,active,busy:Boolean(busy||pending||embedded&&voiceLoading),canStart:!disabled&&!active,connected,requiresKey:Boolean(user&&!getSelectedKey()),requiresLogin,primaryRequested,error:failed?notice:trial?.messageError?trial.message:'',capability,connecting,canClose:!active&&!pending&&(!busy||connecting),action};
 }
 function triggerPrimary(){
  const state=primaryState();if(state.disabled||disposed)return false;
  clearSavedDraft();
  if(state.action==='reference-stop'){void finishReference();return true;}
  if(state.action==='capture-stop'){void finishCapture();return true;}
  if(state.action==='enroll-target')return enrollTarget();
  if(state.action==='reload-voices'){void loadVoices();return true;}
  if(sampleMode){void submitSample();return true;}
  if(isRealtime()){if(!trial)return false;void trial.action(state.action==='trial-stop'?'stop':'start');return true;}
  if(state.action==='analyze'){void submitAudio();return true;}
  void startCapture();return true;
 }
 // Home may request one start while connection and trial admission are still loading.
 // The intent is consumed before starting, and never survives a reset or failure.
 function drainPrimary(){if(!primaryRequested||disposed)return;const state=primaryState();if(trial?.messageError||trialQuotaExhausted()||!connecting&&(state.requiresLogin||state.requiresKey||state.error)){primaryRequested=false;return;}if(!state.canStart)return;primaryRequested=false;triggerPrimary();}
 function requestPrimary(){
  const state=primaryState();
  if(capability==='target'&&(targetVoicesPending()||voiceError||voices.length&&!enrollmentId))return false;
  if(disposed||primaryRequested||state.active||state.working&&!state.connecting&&!(trial?.pending&&!trial.info&&trial.session?.status==='ready')||state.requiresLogin||state.requiresKey||trialQuotaExhausted())return false;
  // A fresh click may retry a failed recording; only queued intent is discarded.
  if(state.canStart)return triggerPrimary();
  if(state.error||trial?.messageError)return false;
  primaryRequested=true;drainPrimary();return true;
 }
 // Accept a local file from the homepage without requesting a microphone or analysis.
 function selectFile(file){
  if(!file||disposed||busy&&!connecting||referenceRecording||referencePending||capturing||capturePending||trial?.active||primaryRequested||['voices','enrollment'].includes(capability))return false;
  const leavingSample=sampleMode;sampleMode=false;if(leavingSample){clearUpload();files=[];}primaryRequested=false;result=null;job=null;notice='';failed=false;clearSavedDraft();
  if(requiresLogin){retainedDraft={files:[file],texts:[]};draw();return true;}
  if(isRealtime()){restoredFile=file;if(leavingSample)draw();else syncControls();}
  else{files=[file];prepareUpload(file);draw();}
  return true;
 }
 function syncControls(){
  if(retainedDraft&&trial?.active)clearSavedDraft();
  // Recreating a target/candidate session briefly reloads its admission state.
  // Restore the local file only after that finishes; never start analysis here.
  if(restoredFile&&trial?.info&&!trial.pending&&!trial.active){const file=restoredFile;restoredFile=null;trial.selectFile(file);}
  // Trial and comparison redraws replace their controls; keep the optional voice
  // controls in that same action row without losing delegated events or focus.
  if(contextTools&&capability!=='target'){
   const progress=root.querySelector('[data-upload-progress]');
   const selected=Boolean(trial?.selectedFile||uploadState);
   contextTools.classList.toggle('pg-upload-voice-context',selected);
   if(selected&&progress){if(contextTools.nextElementSibling!==progress)progress.before(contextTools);}
   else {const controls=root.querySelector('#pg-live .pg-record-controls');if(controls&&contextTools.parentElement!==controls)controls.append(contextTools);}
  }
  const working=locked(),recording=Boolean(capturing||capturePending||trial?.active||trial?.pending);
  root.querySelector('.pg-studio')?.classList?.toggle('is-recording',recording);
  root.querySelectorAll('.pg-sample-bar,.pg-settings,.pg-detection-settings').forEach(el=>{el.hidden=recording||busy;});
  root.querySelectorAll('[data-input],[data-candidate],[data-pg]').forEach(el=>{const allowed=el.dataset.input==='denoise'&&isRealtime()||['reference-stop','capture-stop','capture-restart','capture-discard','cancel','copy-comparison'].includes(el.dataset.pg)||connecting&&el.dataset.pg==='capability'||el.dataset.input==='name'&&capability==='enrollment'&&!busy;if(!availability.has(el))availability.set(el,el.disabled);el.disabled=availability.get(el)||working&&!allowed;});
  const languageControl=document.querySelector('#interface-language');if(languageControl)languageControl.disabled=working;
  if(!disposed){onStateChange(primaryState());drainPrimary();}
 }
 function access(){return user&&!user.is_guest?`<details class="pg-access" ${accessOpen?'open':''}><summary>${L('账户与 API Key','Account & API key')}</summary><div class="pg-access-body"><label>API Key<select data-input="key"><option value="">${L('请选择 API Key','Select an API key')}</option>${keys.map(k=>`<option value="${escape(k.id)}" ${String(k.id)===getSelectedKey()?'selected':''}>${escape(k.key_name||k.key_prefix)}</option>`).join('')}</select></label><a href="#/console/keys">${L('管理 API Key','Manage API keys')}</a></div></details>`:'';}
 function detectionSettings(){const disabled=busy||capturePending||capturing||!user||!getSelectedKey()||unsupported()?'disabled':'';return `<details class="pg-detection-settings" ${detectionSettingsOpen?'open':''}><summary>${L('高级设置','Advanced settings')}</summary><div>${capability==='deepfake'?`<label>${L('鉴伪模型','Detection model')}<select data-input="detection-model" name="model" ${disabled}><option value="general" ${detectionModel==='general'?'selected':''}>${L('General（通用）','General')}</option><option value="telephone" ${detectionModel==='telephone'?'selected':''}>${L('Telephone（电话）','Telephone')}</option></select></label><p class="pg-hint">${L('切换模型会恢复其默认阈值：General 为 0.9，Telephone 为 0.9；之后可手动调整。','Switching models resets the threshold: 0.9 for General, 0.9 for Telephone. You can then adjust it.')}</p>`:''}<label>${L('鉴伪阈值','Detection threshold')}<input type="number" data-input="threshold" name="threshold" min="0.000001" max="0.999999" step="any" value="${threshold}" ${disabled} aria-describedby="pg-threshold-help"></label><p class="pg-hint" id="pg-threshold-help">${L('两个模型的默认阈值均为 0.9。','Default threshold: 0.9 for both models.')}</p></div></details>`;}
 function settings(){const disabled=busy||capturePending||capturing||!user||!getSelectedKey()||unsupported()?'disabled':'';return `<details class="pg-settings" ${settingsOpen?'open':''}><summary>${L('高级设置','Advanced settings')}</summary><div class="pg-settings-body">${capability==='deepfake'?`<label>${L('鉴伪模型','Detection model')}<select data-input="detection-model" name="model" ${disabled}><option value="general" ${detectionModel==='general'?'selected':''}>${L('General（通用）','General')}</option><option value="telephone" ${detectionModel==='telephone'?'selected':''}>${L('Telephone（电话）','Telephone')}</option></select></label><label>${L('鉴伪阈值','Detection threshold')}<input type="number" data-input="threshold" name="threshold" min="0.000001" max="0.999999" step="any" value="${threshold}" ${disabled}></label><p class="pg-hint">${L('切换模型会恢复其默认阈值：General 为 0.9，Telephone 为 0.9；之后可手动调整。','Switching models resets the threshold: 0.9 for General, 0.9 for Telephone. You can then adjust it.')}</p>`:''}${(!embedded||capability==='target')&&comparisonBaseline(capability)&&!unsupported()?`<label class="pg-compare-option"><input type="checkbox" data-input="compare" ${compareEnabled?'checked':''}><span>${L('同时对比不使用声纹的结果','Compare with no voiceprints')}</span></label>`:''}${isASR()||capability.startsWith('emotion_')||capability==='e2v'?`<p class="pg-setting-label">${L('调用方式','Transport')}</p><nav class="pg-tabs" aria-label="${L('调用方式','Transport')}">${transports.filter(([id])=>!isEmotion()||id!=='realtime').map(([id,zh,en])=>button(L(zh,en),isASR()?'transport':'emotion-transport',`data-value="${id}" aria-pressed="${transport===id}"`)).join('')}</nav>`:''}${isASR()?`${capability==='target'?`<label class="pg-compare-option"><input type="checkbox" data-input="background-rejection" ${targetBackgroundSpeechRejection?'checked':''} ${disabled}><span>${L('背景人声拒识','Background-speech rejection')}</span></label>`:`<label class="pg-switch-option"><span>${L('背景人声拒识','Background-speech rejection')}</span><input type="checkbox" role="switch" data-input="background-rejection" ${backgroundSpeechRejection?'checked':''} ${disabled} aria-label="${L('背景人声拒识','Background-speech rejection')}"><span class="pg-switch-track" aria-hidden="true"></span></label>`}<p class="pg-hint">${capability==='target'?L('默认关闭；开启后会过滤低置信度的转录。','Off by default. Enabling it filters low-confidence transcriptions.'):L('链路默认开启；关闭后从下一次识别开始生效。','Enabled by default across the ASR pipeline. Turning it off applies to the next transcription.')}</p>`:''}${capability==='target'?`<label class="pg-compare-option"><input type="checkbox" data-input="speaker-vad" ${speakerVad?'checked':''}><span>${L('声纹活动检测（Speaker VAD）','Speaker activity detection (Speaker VAD)')}</span></label><p class="pg-hint">${L('关闭后不使用声纹活动检测；仍由目标说话人模型按所选声纹识别。','When off, speaker activity detection is disabled. The target-speaker model still uses the selected voiceprint.')}</p>`:''}${standardOptions()}${capability.startsWith('emotion_')?`<div class="pg-asr-option-grid"><label>${L('结果语言','Result language')}${languageControl('language',language,{customLabel:L('自定义结果语言代码','Custom result language code'),otherLabel:L('其他语言…','Other language…')})}</label></div>`:''}<p class="pg-hint">${L('录音中的设置保持不变；其他设置用于下一次体验。切换能力或调用方式将清空当前结果。','Settings stay fixed during a recording and apply to the next experience. Switching capability or transport clears the current result.')}</p></div></details>`;}
 function waitingSurface(){
  if(requiresLogin)return `<section class="pg-connect-surface pg-auth-gate"><h3>${guestQuotaExhausted?L('今天的免费体验次数已用完','Free trials are used up for today'):L('注册或登录，继续体验','Sign in to continue')}</h3><p role="status">${guestQuotaExhausted&&!retainedDraft?L('当前网络今天的访客体验名额已用完。注册或登录后，即可继续体验。','This network has used all of today\'s guest trials. Register or sign in to keep going.'):retainedDraft?L('您的消息已保存，登录后可继续。','Your content has been saved. Sign in to continue.'):L('登录后即可继续体验。','Sign in to continue your experience.')}</p>${retainedDraft?.files.length?`<span class="pg-saved-file">${escape(retainedDraft.files.map(file=>file.name).join('、'))}</span>`:''}<div class="pg-auth-actions"><a class="fh-button dark" href="#/register">${L('注册','Register')}</a><a class="fh-button" href="#/login">${L('登录','Sign in')}</a></div></section>`;
  if(capability==='target'&&!user&&!failed)return targetSetup();
  const message=busy?L('正在连接体验服务…','Connecting to the experience service…'):requiresLogin?L('登录已过期，请重新登录后继续体验。','Your session has expired. Sign in again to continue.'):user&&!getSelectedKey()?L('账户已连接，创建一个 API Key 即可开始。','Your account is connected. Create an API key to start.'):L('连接未完成，请重试。','Connection unavailable. Try again.');
  const recovery=requiresLogin?`<a class="fh-button blue" href="#/login">${L('重新登录','Sign in again')}</a>`:user&&!getSelectedKey()?`<a class="fh-button blue" href="#/console/keys">${L('创建 API Key','Create API key')}</a>`:'';
  return `${!embedded&&!['voices','enrollment'].includes(capability)?`<div class="pg-unavailable-inputs" aria-label="${L('音频输入','Audio input')}"><button type="button" class="primary" disabled>${L('开始录音','Start recording')}</button><button type="button" disabled>${L('上传音频','Upload audio')}</button><span>${busy?L('准备中…','Getting ready…'):L('连接后即可录音或上传文件','Record or upload a file once connected')}</span></div>`:''}<div class="pg-connect-surface">${busy&&!embedded?`<p class="pg-preparing-placeholder">${L('录一段声音，或上传音频。','Record your voice or upload audio.')}</p>`:failed&&notice?'':`<p>${message}</p>`}${!busy?`<div class="pg-actions">${recovery}${button(L('重新连接','Reconnect'),'reconnect',recovery?'class="quiet"':'class="primary"')}</div>`:''}</div>`;
 }
 function positionCapabilityIndicator(instant=false){
  const tabs=root.querySelector('.pg-capability-tabs'),indicator=tabs?.querySelector('[data-pg-indicator]'),selected=tabs?.querySelector('[aria-pressed=true]');
  if(!indicator)return;
  if(!selected?.offsetWidth){indicator.hidden=true;tabs.classList.remove('has-indicator');return;}
  const snap=instant||indicator.hidden;
  if(snap)indicator.style.transition='none';
  indicator.style.width=`${selected.offsetWidth}px`;
  indicator.style.transform=`translate3d(${selected.offsetLeft}px,0,0)`;
  indicator.hidden=false;
  tabs.classList.add('has-indicator');
  if(snap){indicator.getBoundingClientRect();indicator.style.transition='';}
 }
 function revealCapabilityTab(tabs,selected){
  if(!tabs||!selected||tabs.scrollWidth<=tabs.clientWidth)return;
  const item=selected.getBoundingClientRect(),box=tabs.getBoundingClientRect();
  if(item.left<box.left)tabs.scrollLeft+=item.left-box.left;
  else if(item.right>box.right)tabs.scrollLeft+=item.right-box.right;
 }
 function workspace(){
  if(!user||!getSelectedKey())return waitingSurface();
  if(sampleMode)return sampleSurface();
  if(needsTargetVoice())return targetSetup();
  return `${voiceFields()}${capability==='voices'?manageVoices():isRealtime()?'<div id="pg-live" class="pg-live"></div>':uploadForm()}`;
 }
 function draw(){
  root.querySelector('[data-official-sample-audio]')?.pause();
  const existingTabs=embedded?null:root.querySelector('.pg-capability-tabs');
  if(!alive())return;
  for(const [file,url] of previewURLs){if(!files.includes(file)){URL.revokeObjectURL(url);previewURLs.delete(file);}}
  const active=document.activeElement,focusInput=root.contains?.(active)?active?.dataset?.input:null,tabsScroll=root.querySelector('.pg-capability-tabs')?.scrollLeft||0;
  detectionSettingsOpen=root.querySelector('.pg-detection-settings')?.open??detectionSettingsOpen;settingsOpen=root.querySelector('.pg-settings')?.open??settingsOpen;accessOpen=root.querySelector('.pg-access')?.open??accessOpen;namesOpen=root.querySelector('.pg-voice-select')?.open??namesOpen;
  const existingUpload=uploadState?root.querySelector('[data-pg-upload-status]'):null;
  const existingLive=trial?root.querySelector('#pg-live'):null,existingCaptureMeter=capturing||referenceRecording?root.querySelector('[data-live-meter]'):null;
  contextTools?.remove?.();
  const entry=capabilityProduct(capability),doc=playgroundDoc(capability,sampleMode?'sync':transport)||'speaker_management',draft=savedDraftView();
  if(!embedded){const heading=document.querySelector('[data-pg-heading]'),description=document.querySelector('[data-pg-description]');if(heading)heading.textContent=returnToTarget&&capability==='enrollment'?L('录制目标声音','Record target voice'):playgroundTitle(entry);if(description)description.textContent=returnToTarget&&capability==='enrollment'?L('保存后自动返回指定说话人语音识别。','Your saved voiceprint is selected when you return to target speech recognition.'):L(...entry.detail);const documentation=document.querySelector('[data-pg-doc]');if(documentation)documentation.href='#/docs/'+doc;}
  if(embedded){
   const voiceNavigation=capability==='enrollment'&&returnToTarget?`<div class="pg-embedded-enrollment">${voiceSteps(1)}${button(L('返回选择声纹','Back to voice selection'),'return-target','class="quiet"')}</div>`:'';
   root.innerHTML=`<div class="pg-layout pg-embedded" data-capability="${capability}"><div class="pg-content"><section class="pg-card pg-studio ${capturing?'is-recording':''} ${needsTargetVoice()?'needs-target':''}">${banner()}${unsupported()?`<p class="pg-message">${L('同步接口暂不支持声纹贴名，请在体验设置中选择实时或预录音。','Integrated identification requires realtime or pre-recorded mode.')}</p>`:''}${voiceNavigation}${workspace()}${draft}${output()}${job?`<p class="pg-hint pg-job">${L('任务','Task')}: <code>${escape(job.id||job.task_id||job.job_id)}</code> · ${escape(job.status)} ${!busy?button(L('继续查询','Check again'),'query-job'):''}</p>`:''}${user&&getSelectedKey()&&!needsTargetVoice()&&!capturing&&!capturePending&&!trial?.active&&!busy&&!['voices','enrollment'].includes(capability)?(capability==='deepfake'?detectionSettings():settings()):''}${utilityFooter()}</section></div></div>`;
  }else{
  root.innerHTML=`<div class="pg-layout" data-capability="${capability}"><nav class="pg-capability-tabs" aria-label="${L('体验能力','Capabilities')}"><span class="pg-tab-indicator" data-pg-indicator aria-hidden="true" hidden></span>${playgroundProducts.map(p=>button(playgroundTitle(p)+(p.beta?' <span class="pg-beta">Beta</span>':''),'capability',`data-value="${p.id}" aria-pressed="${['deepfake','speaker_discovery'].includes(capability)?p.id===capability:(returnToTarget&&capability==='enrollment'?'target':productId(capability))===p.id}"`)).join('')}</nav><div class="pg-content"><section class="pg-card pg-studio ${capturing?'is-recording':''} ${needsTargetVoice()?'needs-target':''}">${banner()}${unsupported()?`<p class="pg-message">${L('同步接口暂不支持声纹贴名，请在体验设置中选择实时或预录音。','Integrated identification requires realtime or pre-recorded mode.')}</p>`:''}${capability==='enrollment'?`<div class="pg-enrollment-heading">${returnToTarget?voiceSteps(1):''}${button(returnToTarget?L('返回目标识别','Back to target recognition'):L('我的声纹','My voiceprints'),returnToTarget?'return-target':'capability','data-value="voices" class="quiet"')}${returnToTarget?'':`<h2>${L('录制一个声纹','Record a voiceprint')}</h2>`}<p>${L(`读出下面这句话，${enrollmentMaxSeconds()} 秒后自动完成。`,`Read the passage naturally. Your voiceprint will be saved after ${enrollmentMaxSeconds()} seconds.`)}</p></div>`:''}${workspace()}${draft}${output()}${job?`<p class="pg-hint pg-job">${L('任务','Task')}: <code>${escape(job.id||job.task_id||job.job_id)}</code> · ${escape(job.status)} ${!busy?button(L('继续查询','Check again'),'query-job'):''}</p>`:''}${user&&getSelectedKey()&&!needsTargetVoice()&&!capturing&&!capturePending&&!trial?.active&&!busy&&!['voices','enrollment','speaker_discovery'].includes(capability)?(capability==='deepfake'?detectionSettings():settings()):''}${utilityFooter()}</section>${codeExamplePanel(doc)}</div></div>`;
  }
  if(existingTabs){
   const nextTabs=root.querySelector('.pg-capability-tabs');
   if(nextTabs){
    const selectedValue=nextTabs.querySelector('[aria-pressed=true]')?.dataset.value;
    if(existingTabs.querySelector('[aria-pressed=true]')?.dataset.value!==selectedValue)root.querySelector('.pg-content')?.classList.add('is-capability-entering');
    existingTabs.querySelectorAll('[data-pg="capability"]').forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.value===selectedValue)));
    nextTabs.replaceWith(existingTabs);
   }
  }
  contextTools=embedded&&capability!=='target'?null:root.querySelector('.pg-context-tools');
  if(!sampleMode&&isRealtime()&&user&&getSelectedKey()&&root.querySelector('#pg-live')){

   if(existingLive&&trial){root.querySelector('#pg-live').replaceWith(existingLive);trial.updateResults?.();}
   else{
    const id=generation,key=getSelectedKey(),target=capability==='target';
    const onQuota=remaining=>{if(user?.is_guest){user.remaining=remaining;updateGuestStatus();}};
    const onComplete=async()=>{if(user?.is_guest){try{const updated=await guestSession();if(alive(id)){user=updated;updateGuestStatus();}}catch{}}};
    const createAPI=kind=>async path=>{
     if(path==='session')return {user:{...user,name:user.nickname},remaining:user.is_guest?user.remaining:undefined,max_seconds:300,flush_seconds:60,enrolled:kind==='target',enrollment_expires_at:null};
     if(path==='realtime-ticket')return {url:kind==='speaker_discovery'?await speakerRealtimeURL({signal:operation.signal,apiKeyId:key}):await asrRealtimeURL(asrParameters(kind,'realtime',kind===capability?params():{backgroundSpeechRejection,denoisePercent:capability==='target'?0:denoisePercent}),{signal:operation.signal,apiKeyId:key}),max_seconds:300,flush_seconds:60};
     throw new Error('Use Manage voices / 请到声纹管理操作');
    };
    if(comparing()){
     trial=new SpeakerComparison({apis:[capability==='target'&&!enrollmentId?null:createAPI(capability),createAPI(comparisonBaseline(capability))],capability,getInputSampleRate:()=>realtimeInputSampleRate(capability,denoisePercent),onStateChange:()=>syncControls(),onQuota,onComplete});
     trial.mount(root.querySelector('#pg-live'));
    }else{
     const discovery=capability==='speaker_discovery';
     trial=new TrialExperience({audioOnly:discovery,getEnhancements:()=>capability==='standard'?params():{},getInputSampleRate:()=>realtimeInputSampleRate(capability,denoisePercent),createRecorder:rate=>new TrialRecorder(rate,{rawMicrophone:discovery}),onStateChange:()=>syncControls(),onQuota,onComplete,api:createAPI(capability),onEvent:event=>{if(discovery){speakerDiscovery=reduceSpeakerDiscovery(speakerDiscovery,event);trial?.updateResults();}}});
     trial.mount(root.querySelector('#pg-live'),target?'owner':'transcribe',{presentation:'studio',manageReference:false,showWave:embedded,title:discovery?L('已确认的说话人','Confirmed speakers'):undefined,renderResults:discovery?(element,session)=>renderSpeakerDiscovery(element,speakerDiscovery,{status:session.status}):undefined});
    }
   }
  }else releaseTrial();
  const nextUpload=root.querySelector('[data-pg-upload-status]');if(existingUpload&&nextUpload)nextUpload.replaceWith(existingUpload);if(uploadState){paintAudioUpload(root.querySelector('[data-pg-upload-status]'),uploadState);paintAudioUploadProgress(root.querySelector('[data-upload-progress]'),uploadState);}
  const nextCaptureMeter=root.querySelector('[data-live-meter]');if(existingCaptureMeter&&nextCaptureMeter)nextCaptureMeter.replaceWith(existingCaptureMeter);
  syncControls();
  const tabs=root.querySelector('.pg-capability-tabs'),selected=tabs?.querySelector('[aria-pressed=true]');
  if(tabs)tabs.scrollLeft=tabsScroll;
  revealCapabilityTab(tabs,selected);
  positionCapabilityIndicator(!existingTabs);
  if(focusInput)root.querySelector(`[data-input="${focusInput}"]`)?.focus({preventScroll:true});
 }
 async function loadVoices({append=false}={}){
  const id=generation,loading=++voiceLoad;voiceLoading=true;if(voiceError){notice='';failed=false;}voiceError=false;draw();
  try{
   const page=await proxy('/v1/speaker-enrollments',{method:'GET',fields:{limit:capability==='voices'?20:capability==='target'?targetPageSize:100,offset:capability==='voices'?offset:capability==='target'?targetPage*targetPageSize:append?voices.length:0,query:capability==='voices'?voiceQuery:capability==='target'?targetQuery:'',scope:capability==='voices'?voiceScope:''},signal:operation.signal,apiKeyId:getSelectedKey()});
   if(!alive(id)||loading!==voiceLoad)return;
   voices=append?[...new Map([...voices,...(page.enrollments||[])].map(v=>[voiceId(v),v])).values()]:page.enrollments||[];voiceTotal=Number(page.total??voices.length);voiceLoading=false;voiceReady=true;
   if(capability==='target'&&targetPage&&targetPage*targetPageSize>=voiceTotal){targetPage=Math.max(0,Math.ceil(voiceTotal/targetPageSize)-1);return loadVoices();}
   if(capability==='target'&&!append){if(!enrollmentId&&!targetQuery){enrollmentId=chooseTargetVoice(voices,{remembered:lastTargetVoice(user,getSelectedKey()),total:voiceTotal});}targetSelectedVoice=voices.find(v=>voiceId(v)===enrollmentId)||targetSelectedVoice;}
   if(capability==='voices'&&offset&&offset>=voiceTotal){offset=Math.max(0,Math.floor((voiceTotal-1)/20)*20);return loadVoices();}
   draw();
  }catch(error){if(alive(id)&&loading===voiceLoad){primaryRequested=false;voiceLoading=false;voiceError=true;notice=errorMessage(error);failed=true;draw();}}
 }
 async function refreshGuestCredit(id){const identity=user;try{const updated=await guestSession();if(alive(id)&&user===identity){user=updated;updateGuestStatus();}}catch{}}
 async function run(fn,{refreshGuest=true,preserveOptions=false,preserveResults=false}={}){if(busy)return;const id=generation;busy=true;if(!preserveOptions)resultOptions=capability==='standard'?{...params()}:{};if(!preserveResults){result=null;comparisonEdits=[];comparisonEditing=[];}notice='';failed=false;draw();try{const value=await fn(id);if(alive(id)&&value)result=value;}catch(error){primaryRequested=false;if(alive(id))uploadState?.update({phase:'failed'});if(alive()&&['login_required','guest_quota_exhausted'].includes(error.code)&&!hasToken()){requiresLogin=true;guestQuotaExhausted=error.code==='guest_quota_exhausted';user=null;keys=[];selectKey('');notice=errorMessage(error);failed=true;draw();}else if(alive(id)){notice=errorMessage(error);failed=true;}}finally{if(alive(id)){busy=false;draw();if(refreshGuest&&user?.is_guest)void refreshGuestCredit(id);}}}
 root.addEventListener('change',async event=>{const el=event.target;if(el.matches('[data-candidate]')){if(locked())return;const selected=[...root.querySelectorAll('[data-candidate]:checked')].map(e=>e.value).slice(0,8);reconfigureVoices(()=>{candidates=selected;capability=candidates.length?'identified':'diarization';});storeRoute();return;}const input=el.dataset.input;if(input==='detection-model'){if(locked()||!['general','telephone'].includes(el.value))return;detectionModel=el.value;threshold=0.9, detectionSettingsOpen=false;result=null;job=null;draw();return;}if(input==='background-rejection'){if(locked())return;if(capability==='target')targetBackgroundSpeechRejection=el.checked;else backgroundSpeechRejection=el.checked;draw();return;}if(input==='speaker-vad'){if(locked())return;reconfigureVoices(()=>{speakerVad=el.checked;});return;}if(input==='compare'){if(locked())return;compareEnabled=el.checked;reset();draw();return;}if(input==='asr-pool'){if(locked())return;hotwordPoolId=el.value;draw();return;}if(input==='asr-target-choice'){if(locked())return;targetLanguage=el.value==='custom'?'':el.value;draw();if(el.value==='custom')root.querySelector('[data-input="asr-target"]')?.focus();return;}if(input==='language-choice'){if(locked())return;language=el.value==='custom'?'':el.value;draw();if(el.value==='custom')root.querySelector('[data-input="language"]')?.focus();return;}if(input==='asr-keyterms'||input==='asr-target')return;if(input?.startsWith('asr-')){if(locked())return;if(input==='asr-language')sourceLanguage=el.value;if(input==='asr-cleanup')cleanupLevel=el.value;if(input==='asr-translate')translate=el.value==='on';if(input==='asr-target')targetLanguage=el.value;if(input==='asr-emotion')textEmotion=el.value==='on';draw();return;}if(input==='files'){const selected=[...el.files],selection=++fileSelection,id=generation,kind=capability;try{const prepared=kind==='enrollment'?await Promise.all(selected.map(async f=>isRawPCM(f)?(await audioFileToWav(f)).file:f)):selected;if(!alive(id)||selection!==fileSelection||capability!==kind)return;files=kind==='enrollment'?prepared.slice(0,3):prepared;if(kind!=='enrollment'&&files[0]){result=null;job=null;notice='';failed=false;prepareUpload(files[0]);}draw();}catch(error){if(alive(id)&&selection===fileSelection){notice=errorMessage(error);failed=true;draw();}}}if(input==='enrollment'){if(locked())return;const value=el.value;if(value==='action:new'){enrollTarget();return;}if(value==='action:manage'){setCapability('voices');return;}if(value==='action:refresh'){draw();void loadVoices();return;}reconfigureVoices(()=>{enrollmentId=value;});}if(input==='key'){reset();selectKey(el.value);hotwordPoolId='';poolManager.close();poolModel.setKey(user&&!user.is_guest?el.value:'');if(poolModel.key&&capability==='standard')void poolModel.load();voices=[];voiceTotal=0;voiceReady=false;voiceError=false;targetExpanded=false;targetQuery='';targetPage=0;targetSelectedVoice=null;clearTimeout(targetSearchTimer);voiceQuery='';voiceScope='';offset=0;enrollmentId='';candidates=[];if(capability==='identified')capability='diarization';draw();storeRoute();if(el.value)void loadVoices();}if(input==='scope')scope=el.value;if(input==='filter-scope'){voiceScope=el.value;offset=0;void loadVoices();}if(input==='emotion-mode')emotionMode=el.value;if(input==='language')language=el.value;},{signal:events.signal});
 root.addEventListener('toggle',event=>{if(!root.contains?.(event.target))return;if(event.target.matches('[data-code-example]')&&event.target.open)void loadCodeExample(event.target);if(event.target.matches('.pg-settings'))settingsOpen=event.target.open;if(event.target.matches('.pg-upload-secondary'))uploadOpen=event.target.open;if(event.target.matches('.pg-access'))accessOpen=event.target.open;if(event.target.matches('.pg-voice-select'))namesOpen=event.target.open;},{signal:events.signal,capture:true});
 root.addEventListener('input',event=>{
  if(event.target.dataset.input==='threshold'&&!locked())threshold=Number(event.target.value);
  const saved=event.target.dataset.input?.match(/^saved-draft-(\d+)$/);if(saved&&retainedDraft?.texts[Number(saved[1])])retainedDraft.texts[Number(saved[1])].value=event.target.value;if(event.target.dataset.input==='denoise'){denoisePercent=Number(event.target.value);const label=root.querySelector('[data-denoise-value]');if(label)label.textContent=denoisePercent+'%';trial?.updateDenoise?.(denoisePercent);root.querySelector('[data-pg-upload-status]')?.__setPreviewDenoise?.(denoisePercent);return;}if(event.target.dataset.input?.startsWith('comparison-text-'))comparisonEdits[Number(event.target.dataset.input.split('-').at(-1))]=event.target.value;if(event.target.dataset.input==='language')language=event.target.value.trim().toLowerCase();if(event.target.dataset.input==='asr-target'){targetLanguage=event.target.value;trial?.updateResults?.();}if(event.target.dataset.input==='asr-keyterms')keyterms=event.target.value;if(event.target.dataset.input==='asr-pool')hotwordPoolId=event.target.value;if(event.target.dataset.input==='name')voiceName=event.target.value;if(event.target.dataset.input==='target-query'){targetQuery=event.target.value;targetPage=0;clearTimeout(targetSearchTimer);targetSearchTimer=setTimeout(()=>{void loadVoices();},300);return;}if(event.target.dataset.input==='query'){voiceQuery=event.target.value;clearTimeout(voiceSearchTimer);voiceSearchTimer=setTimeout(()=>{offset=0;void loadVoices();},300);}},{signal:events.signal});
 async function submitAudio(){retainedDraft=null;return run(async id=>{
  if(needsTargetVoice())return;
  const key=getSelectedKey();if(!key)throw new Error(L('请选择 API Key','Select an API key'));
  if(capability==='enrollment'){
   if(![1,3].includes(files.length)||files.some(f=>!f.size||f.size>25*1024*1024))throw new Error(L('请上传一段参考音频；三段旧格式仍可使用，每段不超过 25 MB','Upload one reference clip; three legacy clips are also accepted. Each must be under 25 MB'));
   const form=new FormData();for(const f of files){let audio=f;if(files.length===1){const pcm=await decodeAudioToPCM(f),maxSeconds=enrollmentMaxSeconds();if(pcm.length<5*16000)throw new Error(L('单段参考音频至少需要 5 秒','A single reference must be at least 5 seconds'));if(user?.is_guest||pcm.length>maxSeconds*16000)audio=new File([encodeWav16kMono(pcm.subarray(0,maxSeconds*16000))],f.name.replace(/\.[^.]+$/, '')+`-first${maxSeconds}s.wav`,{type:'audio/wav'});}else if(user?.is_guest){const pcm=await decodeAudioToPCM(f);if(pcm.length<16000)throw new Error(L('每段参考音频至少需要 1 秒','Each reference clip must be at least 1 second'));audio=new File([encodeWav16kMono(pcm.subarray(0,8*16000))],f.name.replace(/\.[^.]+$/, '')+'-16k.wav',{type:'audio/wav'});}form.append('audio',audio,audio.name);}
   const value=await proxy('/v1/speaker-enrollments',{body:form,fields:{name:voiceName.trim()||L('我的声音','My voice'),scope},signal:operation.signal,apiKeyId:key});
   if(alive(id)){
    enrollmentId=value.enrollment_id||value.id;if(!enrollmentId)throw new Error(L('声纹注册未返回有效标识，请重试。','Voice registration returned no identifier. Please retry.'));
    voices=[{...value,enrollment_id:enrollmentId,name:voiceName.trim()||L('我的声音','My voice'),scope},...voices];voiceTotal++;voiceReady=true;rememberTargetVoice(user,key,enrollmentId);
    capability=returnToTarget?'target':'voices';transport='realtime';returnToTarget=false;voiceName='';files=[];offset=0;voiceQuery='';voiceScope='';
    notice=capability==='target'?L('声音已就绪。','Your voice is ready. Start recording to focus on it.'):L('声纹已保存，可以直接使用。','Voiceprint saved. It’s ready to use.');storeRoute();if(!embedded||capability==='voices')await loadVoices();
   }
   return;

  }
  if(capability==='emotion_file'&&!language.trim())throw new Error(L('请选择结果语言或输入语言代码','Choose a result language or enter its code'));
  if(!files[0])throw new Error(L('请选择音频文件','Choose an audio file'));
  if(!uploadState&&files[0]===uploadedFile){prepareUpload(files[0]);draw();}
  if(uploadState?.file===files[0]){await uploadState.prepare();const selected=uploadState.snapshot();if(selected.phase==='invalid')throw Object.assign(new Error(selected.metadataError),{code:'audio_decode'});}
  if(capability==='deepfake'&&uploadState?.file===files[0]){
   await uploadState.prepare();
   const duration=uploadState.snapshot().duration;
   if(Number.isFinite(duration)&&duration>10)throw new Error(L('鉴伪音频最长为 10 秒，请剪辑后重新上传。','Detection audio is limited to 10 seconds. Trim it and upload again.'));
  }
  const laneProgress=comparing()?Array.from({length:capability==='target'&&!enrollmentId?1:2},()=>null):null;
  const progress=event=>{if(!alive(id)||!uploadState)return;if(event.lane!=null&&laneProgress){const index=laneProgress.length===1?0:event.lane;laneProgress[index]={...laneProgress[index],...event};uploadState.update(comparisonUploadProgress(laneProgress));}else uploadState.update(event);};
  if(comparing())return compareFile({capability,transport,skipPrimary:capability==='target'&&!enrollmentId,file:files[0],parameters:params(),signal:operation.signal,apiKeyId:key,onUploadProgress:progress,onProcessingProgress:progress},{onUpdate:states=>{if(alive(id)){result={comparison:states};draw();}}});
  if(isEmotion()){uploadState?.update({phase:'processing'});const options={transport,file:files[0],parameters:params(),signal:operation.signal,apiKeyId:key};const responses=await Promise.allSettled(['e2v','emotion_file'].map(kind=>runFile({...options,capability:kind})));if(operation.signal.aborted)throw operation.signal.reason;const part=x=>x.status==='fulfilled'?{value:x.value}:{error:errorMessage(x.reason)};if(responses.every(x=>x.status==='rejected'))throw responses[0].reason;uploadState?.update({phase:'complete'});return {sentiment:{labels:part(responses[0]),description:part(responses[1])}};}
  return runFile({capability,transport,file:files[0],parameters:params(),signal:operation.signal,apiKeyId:key,onUploadProgress:progress,onProcessingProgress:progress,onProgress:progress=>{if(alive(id)){job={...progress,apiKeyId:key,path:capability==='e2v'||capability==='emotion_file'?'/v1/tasks/'+(progress.task_id||progress.job_id||progress.id):'/v1/asr/pre-recorded/transcript/'+progress.id};draw();}}});
 });}
 root.addEventListener('keydown',event=>{const picker=event.target.closest?.('.pg-target-picker');if(picker&&event.key==='Escape'){picker.open=false;picker.querySelector('summary')?.focus();}},{signal:events.signal});
 document.addEventListener?.('click',event=>{const picker=root.querySelector('.pg-target-picker');if(picker&&!picker.contains(event.target))picker.open=false;},{signal:events.signal});
 root.addEventListener('submit',event=>{event.preventDefault();if(referenceRecording||referencePending||capturing||capturePending)return;if(event.target.dataset.pgForm==='search'){clearTimeout(voiceSearchTimer);offset=0;void loadVoices();return;}void submitAudio();},{signal:events.signal});

 root.addEventListener('click',event=>{const copy=event.target.closest('[data-file-enhancement-copy]');if(copy?.dataset.fileEnhancementCopy&&root.contains(copy)){const item=enhancementResults(fileEnhancementSession(result),resultOptions).find(item=>item.kind===copy.dataset.fileEnhancementCopy);if(item?.value)navigator.clipboard.writeText(item.value).then(()=>{if(copy.isConnected)copy.textContent=L('已复制','Copied');}).catch(error=>{notice=errorMessage(error);failed=true;draw();});return;}const el=event.target.closest('[data-pg]');if(!el||!root.contains(el))return;const action=el.dataset.pg,value=el.dataset.value,id=el.dataset.id;
  if(action==='usage-toggle'){usageNotesOpen=!usageNotesOpen;draw();root.querySelector('[data-pg="usage-toggle"]')?.focus({preventScroll:true});return;}
  if(action==='sample-preview'){const audio=root.querySelector('[data-official-sample-audio]');if(!audio||locked())return;if(!audio.paused){audio.pause();el.textContent=L('试听','Listen');return;}audio.onended=()=>{if(el.isConnected)el.textContent=L('试听','Listen');};audio.play().then(()=>{if(el.isConnected)el.textContent=L('暂停','Pause');}).catch(()=>{notice=L('样例暂时无法播放，请重试。','Sample playback is unavailable. Please retry.');failed=true;draw();});return;}
  if(action==='sample-run'){if(locked())return;if(hasUnsavedEdits()){void confirmAction({title:L('运行样例并替换当前结果？','Replace results with a sample?'),message:L('请先复制需要保留的文字。','Copy any text you want to keep first.'),confirmLabel:L('运行样例','Run sample'),cancelLabel:L('取消','Cancel')}).then(ok=>{if(ok&&!disposed)void submitSample();});}else void submitSample();return;}
  if(action==='sample-exit'){if(locked())return;reset();files=[];uploadedFile=null;draw();return;}
  if(action==='choose-file'){if(locked())return;root.querySelector('[data-input=files]')?.click();return;}
  if(action==='clear-upload'){if(locked())return;clearUpload();uploadedFile=null;files=[];result=null;job=null;notice='';failed=false;draw();return;}
  if(action==='capture-discard'||action==='capture-restart'){if(busy)return;stopCapture();files=[];captureFrames=[];captureSamples=0;notice='';failed=false;draw();if(action==='capture-restart')void startCapture();return;}if(action==='capture-start'){void startCapture();return;}if(action==='capture-stop'){void finishCapture();return;}if(action==='enroll-target'){enrollTarget();return;}if(action==='return-target'){if(locked())return;returnToTarget=false;setCapability('target');return;}if(action==='reconnect'){void connect({refresh:true});return;}
  if(action==='copy-saved-draft'){const text=retainedDraft?.texts[Number(id)];if(text)navigator.clipboard.writeText(text.value).then(()=>{if(el.isConnected)el.textContent=L('已复制','Copied');}).catch(error=>{notice=errorMessage(error);failed=true;draw();});return;}
  if(locked()&&!(connecting&&action==='capability')&&!['reference-stop','cancel','copy-comparison'].includes(action))return;
  if(action==='clear-target-voice'){reconfigureVoices(()=>{enrollmentId='';});return;}
  if(action==='select-voice'){const selected=voices.find(v=>voiceId(v)===value)||targetSelectedVoice;if(!selected||voiceId(selected)!==value)return;reconfigureVoices(()=>{enrollmentId=value;targetSelectedVoice=selected;rememberTargetVoice(user,getSelectedKey(),value);});[...root.querySelectorAll('[data-pg="select-voice"]')].find(el=>el.dataset.value===value)?.focus({preventScroll:true});return;}
  if(action==='target-expand'){targetExpanded=!targetExpanded;clearTimeout(targetSearchTimer);targetQuery='';targetPage=0;void loadVoices();return;}
  if(action==='target-prev'){if(targetPage>0&&!voiceLoading){targetPage--;void loadVoices();}return;}
  if(action==='target-next'){if(!voiceLoading&&(targetPage+1)*targetPageSize<voiceTotal){targetPage++;void loadVoices();}return;}
  if(action==='new-voice'||action==='upload-voice'){returnToTarget=false;voiceName='';scope='user';setCapability('enrollment');if(action==='upload-voice'){const upload=root.querySelector('.pg-upload-secondary');if(upload)upload.open=true;}return;}
  if(action==='clear-voice-search'){voiceQuery='';voiceScope='';offset=0;clearTimeout(voiceSearchTimer);void loadVoices();return;}
  if(action==='dismiss-voice-detail'){voiceDetail=null;draw();return;}
  if(action==='reference-rerecord'){void startReference(Number(id));return;}if(action==='reference-start'){void startReference();return;}if(action==='reference-stop'){void finishReference();return;}if(action==='reference-remove'){files.splice(Number(id),1);draw();return;}
  if(action==='emotion-result'){chooseEmotion(value);return;}
  if(action==='emotion-transport'){if(!['sync','prerecorded'].includes(value))return;reset();transport=value;if(capability!=='e2v')capability='emotion_file';files=[];draw();storeRoute();return;}
  if(action==='capability'){if(hasUnsavedEdits()){void confirmAction({title:L('放弃已编辑的文字？','Discard your edits?'),message:L('切换能力会清空当前结果，已编辑但未复制的文字将丢失。','Switching capability clears the current result. Edited text that you have not copied will be lost.'),confirmLabel:L('放弃并切换','Discard and switch'),cancelLabel:L('继续编辑','Keep editing'),returnFocus:()=>root.querySelector(`[data-pg="capability"][data-value="${value}"]`)}).then(ok=>{if(ok&&!disposed)setCapability(value);});return;}setCapability(value);return;}if(action==='transport'){reset();transport=value;draw();storeRoute();return;}
  if(action==='cancel'){const pending=job;reset();job=pending;if(files[0]&&files[0]===uploadedFile)prepareUpload(files[0]);notice=L('已停止等待，已提交的任务可能仍在处理。','Stopped waiting. Submitted tasks may still be processing.');draw();return;}
  if(action==='pools-manage'){poolManager.open(el);return;}if(action==='pools-refresh'){void poolModel.load();return;}
  if(action==='voices-refresh'){void loadVoices();return;}if(action==='voice-prev'||action==='voice-next'){offset=Math.max(0,offset+(action==='voice-next'?20:-20));void loadVoices();return;}
  if(action==='delete-voice'){voiceDetail=null;confirmDelete=id;draw();return;}if(action==='dismiss-delete'){confirmDelete='';draw();return;}
  if(action==='use-target'){enrollmentId=id;rememberTargetVoice(user,getSelectedKey(),id);setCapability('target');return;}if(action==='use-candidate'){candidates=[id];setCapability('identified');return;}
  if(action==='edit-comparison'){comparisonEditing[Number(id)]=!comparisonEditing[Number(id)];draw();if(comparisonEditing[Number(id)])root.querySelector(`[data-input="comparison-text-${Number(id)}"]`)?.focus();return;}
  if(action==='copy-comparison'){const value=result?.comparison?.[Number(id)]?.value,payload=resultPayload(value),text=payload?.utterances?.length?payload.utterances.map(u=>[speakerLabel(u,voices),u.text].filter(Boolean).join(': ')).join('\n'):payload?.text||'';navigator.clipboard.writeText(comparisonEdits[Number(id)]??text).then(()=>{if(el.isConnected)el.textContent=L('已复制','Copied');}).catch(error=>{notice=errorMessage(error);failed=true;draw();});return;}
  if(action==='copy-text'&&capability==='deepfake'){const value=deepfakeResultSummary(resultPayload(result),getLocale()).copyText;navigator.clipboard.writeText(value).then(()=>{if(el.isConnected)el.textContent=L('已复制','Copied');}).catch(error=>{notice=errorMessage(error);failed=true;draw();});return;}
  if(action==='copy-text'){const payload=resultPayload(result);if(!result.sentiment&&isASR()&&!fileResultText(result)){el.textContent=L('没有可复制的文字','Nothing to copy');return;}const value=result.sentiment?Object.entries(result.sentiment).map(([key,part])=>`${key}: ${part.error||fileResultText(part.value)||JSON.stringify(resultPayload(part.value))}`).join('\n'):fileResultText(result)||JSON.stringify(payload,null,2);navigator.clipboard.writeText(String(value)).then(()=>{el.textContent=L('已复制','Copied');}).catch(error=>{notice=errorMessage(error);failed=true;draw();});return;}
  if(action==='copy'){navigator.clipboard.writeText(JSON.stringify(result,null,2)).catch(error=>{notice=errorMessage(error);failed=true;draw();});return;}
  if(action==='query-job'&&job){const snapshot=job;void run(id=>{
   if(!uploadState&&files[0]&&files[0]===uploadedFile){prepareUpload(files[0]);draw();}
   uploadState?.update({phase:'processing'});
   return pollJob(snapshot.path,{signal:operation.signal,apiKeyId:snapshot.apiKeyId,onProgress:progress=>{if(alive(id))job={...snapshot,...progress};},onProcessingProgress:progress=>{if(alive(id))uploadState?.update(progress);}});
  },{preserveOptions:true});return;}
  if(action==='voice-detail')void run(async generation=>{const detail=await proxy('/v1/speaker-enrollments/'+encodeURIComponent(id),{method:'GET',signal:operation.signal,apiKeyId:getSelectedKey()});if(alive(generation)){confirmDelete='';voiceDetail={...detail,enrollment_id:id};}},{refreshGuest:false});
  if(action==='confirm-delete')void run(async generation=>{const deleting=confirmDelete;await proxy('/v1/speaker-enrollments/'+encodeURIComponent(deleting),{method:'DELETE',signal:operation.signal,apiKeyId:getSelectedKey()});if(!alive(generation))return;confirmDelete='';voiceDetail=null;if(enrollmentId===deleting)enrollmentId='';candidates=candidates.filter(v=>v!==deleting);await loadVoices();if(alive(generation)&&!voiceError)notice=L('声纹已删除。','Voiceprint deleted.');},{refreshGuest:false});
 },{signal:events.signal});
 const identity=()=>{
  const authenticated=hasToken();
  if(!authenticated)retainedDraft=snapshotDraft();
  reset({preserveDraft:true});hotwordPoolId='';poolManager.close();poolModel.setKey('');
  requiresLogin=requiresLogin||!authenticated&&hasLoginHistory();user=null;keys=[];voices=[];voiceTotal=0;voiceReady=false;voiceError=false;targetExpanded=false;targetQuery='';targetPage=0;targetSelectedVoice=null;clearTimeout(targetSearchTimer);voiceQuery='';voiceScope='';offset=0;enrollmentId='';candidates=[];files=[];uploadedFile=null;captureFrames=[];referenceChunks=[];
  if(capability==='identified')capability='diarization';
  if(requiresLogin){notice=L('登录后即可继续体验。','Sign in to continue your experience.');failed=true;}
  draw();if(authenticated)void connect();
 };window.addEventListener('portal-identity',identity);
 window.addEventListener('resize',()=>{const tabs=root.querySelector('.pg-capability-tabs');revealCapabilityTab(tabs,tabs?.querySelector('[aria-pressed=true]'));positionCapabilityIndicator(true);},{signal:events.signal});
 async function connect({refresh=false}={}){if(busy||disposed)return;if(refresh)invalidatePortalReads();connecting=true;try{return await run(async id=>{const connection=await connectPlayground({allowGuestRecovery:!connectedAccount&&!retainedDraft});if(!alive(id))return;user=connection.user;connectedAccount=connectedAccount||!!user&&!user.is_guest;keys=connection.keys;selectKey(connection.key);requiresLogin=false;guestQuotaExhausted=false;poolManager.close();hotwordPoolId='';poolModel.setKey(user&&!user.is_guest?connection.key:'');if(retainedDraft?.files.length){files=[...retainedDraft.files];if(isRealtime())restoredFile=files[0];else if(capability!=='enrollment')prepareUpload(files[0]);}if(poolModel.key&&capability==='standard')void poolModel.load();if(keys.length&&['voices','target','diarization','identified'].includes(capability))void loadVoices();},{refreshGuest:false,preserveOptions:true,preserveResults:true});}finally{connecting=false;if(alive())syncControls();}}
 draw();void connect();
 const dispose=()=>{if(disposed)return;disposed=true;reset();poolManager.close();poolModel.dispose();for(const url of previewURLs.values())URL.revokeObjectURL(url);previewURLs.clear();events.abort();window.removeEventListener('portal-identity',identity);};
 dispose.selectFile=selectFile;dispose.primaryState=primaryState;dispose.triggerPrimary=triggerPrimary;dispose.requestPrimary=requestPrimary;dispose.cancelPrimary=()=>{primaryRequested=false;};dispose.reconnect=()=>{if(!locked()&&!disposed)return connect({refresh:true});};
 return dispose;
}
