import {reducePostprocess} from './postprocess-results.js';
import {transcriptText} from './transcript-layout.js';
export function initialSession(id){return {id,turns:{},revisions:{},names:{},status:'ready',evidence:'missing'};}
export function targetEvidence(e){if(!e||typeof e.applied!=='boolean')return 'missing';if(!e.applied||e.speaker_vad_applied===false)return 'degraded';return e.speaker_vad_applied===true?'applied':'gate_unknown';}
export function reduceSession(state,event,id=state.id,receivedAtMs){
  if(id!==state.id||['complete','failed'].includes(state.status))return state;
  let s={...state,turns:{...state.turns},revisions:{...state.revisions},names:{...state.names}};
  if(['FourHzPostprocessing','postprocess.delta','emotion.bucket'].includes(event.type))s=reducePostprocess(s,event);
  if(event.type==='FourHzPostprocessing'&&event.event==='emotion.error')s.postprocess={...s.postprocess,emotion_status:'degraded'};
  if(event.type==='Begin'){s.status='recording';if(Number.isFinite(receivedAtMs)&&!Number.isFinite(s.receivedStartMs))s.receivedStartMs=receivedAtMs;}
  if(event.type==='Turn'&&Number.isInteger(event.turn_order)&&event.turn_order>=0){const old=s.turns[event.turn_order];if(!old?.end_of_turn||event.end_of_turn){const turn={...old,...event,...s.revisions[event.turn_order]};delete turn.received_ms;if(Number.isFinite(old?.received_ms))turn.received_ms=old.received_ms;else if(Number.isFinite(receivedAtMs)&&Number.isFinite(s.receivedStartMs))turn.received_ms=Math.max(0,receivedAtMs-s.receivedStartMs);s.turns[event.turn_order]=turn;}}
  if(event.type==='FourHzSpeakerRevision')for(const r of event.turns||[]){if(!Number.isInteger(r.turn_order))continue;const correction={speaker_label:r.speaker_label,fourhz_speaker_name:r.fourhz_speaker_name||''};s.revisions[r.turn_order]=correction;if(s.turns[r.turn_order])s.turns[r.turn_order]={...s.turns[r.turn_order],...correction};}
  if(event.type==='FourHzSpeakerNaming'&&event.status==='matched')s.names[event.speaker_label]=event.name;
  if(event.type==='TrialInputEnded')s.status='finishing';
  if(event.type==='Termination'){s=reducePostprocess(s,event);s.status='complete';s.audioSeconds=event.audio_duration_seconds;s.evidence=targetEvidence(event.fourhz_target_speaker);for(const n of event.fourhz_speaker_names||[])if(n.status==='matched')s.names[n.speaker_label]=n.name;}
  if(event.type==='Error'){s.status='failed';s.error=event.error||'incomplete';}
  return s;
}
export const sessionText=transcriptText;
