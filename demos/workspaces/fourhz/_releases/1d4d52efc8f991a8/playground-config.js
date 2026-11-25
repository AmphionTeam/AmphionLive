// Shared request configuration for the capability selector and transport tests.
export const emotionSyncMaxSeconds=10;
export const asrCapabilities=['standard','diarization','identified','target'];
export const asrTransports=['realtime','prerecorded','sync'];
// The reference request never receives speaker enrollment IDs or candidates.
export const comparisonBaseline=capability=>capability==='identified'?'diarization':capability==='target'?'standard':null;
export const realtimeInputSampleRate=(capability,denoisePercent)=>['standard','diarization'].includes(capability)&&denoisePercent>0?48000:16000;
export function asrParameters(capability,transport,{enrollmentId='',speakerVad=false,candidates=[],cleanupLevel='off',translate=false,targetLanguage='',textEmotion=false,sourceLanguage='',keyterms='',hotwordPoolId='',denoisePercent=0,backgroundSpeechRejection=capability!=='target'}={}){
 if(!asrCapabilities.includes(capability)||!asrTransports.includes(transport))throw new Error('Invalid ASR selection');
 if(capability==='identified'&&transport==='sync')throw new Error('SYNC 暂不支持分离后声纹贴名 / SYNC does not support integrated identification');
 const params={[transport==='sync'?'model':'speech_model']:capability==='standard'?'fourhz-spectrum':'fourhz-focus'};
 if(capability==='diarization'||capability==='identified')params.speaker_labels=true;
 if(capability==='identified'){
  const ids=candidates.map(String).map(v=>v.trim()).filter(Boolean);
  if(ids.length<1||ids.length>8||new Set(ids).size!==ids.length)throw new Error('请选择 1–8 个不重复的候选声纹 / Select 1–8 unique voiceprints');
  params.fourhz_identify_candidates=transport==='realtime'?ids.join(','):ids;
 }
 if(capability==='target'){
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(enrollmentId))throw new Error('请选择目标声纹 / Select a target voiceprint');
  params.fourhz_enrollment_id=enrollmentId;params.speaker_vad=speakerVad;
 }
 if(capability==='standard'){
  if(!['off','light','standard'].includes(cleanupLevel))throw new Error('Invalid cleanup level');
  if(cleanupLevel!=='off')params.cleanup_level=cleanupLevel;
  if(translate){
   if(!targetLanguage.trim()||targetLanguage.trim()==='auto'||targetLanguage.trim().length>16)throw new Error('请选择翻译目标语言 / Select a translation target language');
   params.translate_mode=true;params.target_language=targetLanguage.trim();
  }
  if(textEmotion){
   params[transport==='sync'?'text_emotion':'cleanup_text_emotion']=true;
   if(transport==='prerecorded')params.cleanup_level=cleanupLevel;
  }
  if(sourceLanguage){if(!['zh','en'].includes(sourceLanguage))throw new Error('Invalid source language');params[transport==='sync'?'language_codes':'language_code']=transport==='sync'?[sourceLanguage]:sourceLanguage;}
  const terms=[...new Set((Array.isArray(keyterms)?keyterms:String(keyterms).split(/[,，\n]/)).map(v=>v.trim()).filter(Boolean))];
  const maxTerms=transport==='prerecorded'?1000:100;
  if(terms.length>maxTerms)throw new Error('热词数量超限 / Keyterm limit: '+maxTerms);
  const termLimit=transport==='prerecorded'?50:transport==='sync'?64:50;
  if(terms.some(term=>[...term].length>termLimit))throw new Error('Keyterm character limit: '+termLimit);
  if(terms.length)params.keyterms_prompt=transport==='realtime'?terms.join(','):terms;
  if(hotwordPoolId.trim()){if(hotwordPoolId.trim().length>64)throw new Error('Hotword pool ID: max 64 characters');params.hotword_pool_id=hotwordPoolId.trim();}
 }
 if(!Number.isInteger(denoisePercent)||denoisePercent<0||denoisePercent>100)throw new Error('Denoise strength must be an integer from 0 to 100');
 if(capability==='target'&&denoisePercent>0)throw new Error('Noise reduction is not supported with target-speaker ASR');
 if(denoisePercent>0)params.fourhz_denoise_percent=denoisePercent;
 if(typeof backgroundSpeechRejection!=='boolean')throw new Error('Background-speech rejection must be enabled or disabled');
 if(backgroundSpeechRejection!==(capability!=='target'))params.reject_background_speech=backgroundSpeechRejection;
 return params;
}
export function playgroundDoc(capability,transport){
 if(!asrCapabilities.includes(capability))return {enrollment:'speaker_management',voices:'speaker_management',deepfake:'deepfake',e2v:transport==='prerecorded'?'e2v_prerecorded':'e2v',emotion_file:transport==='sync'?'emotion_sync':'emotion_nonstreaming'}[capability];
 return `asr_${capability==='identified'?'diarization':capability}_${transport}`;
}
export function taskState(value){
 const status=String(value?.status||'').toLowerCase();
 if(['completed','succeeded','done'].includes(status))return 'complete';
 if(['failed','error','cancelled','canceled'].includes(status))return 'failed';
 return 'pending';
}
