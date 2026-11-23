import {productFor} from '../product-catalog.js';
import {introductionFor} from '../product-introductions.js';

// Three ASR capabilities, each with the same three transport choices.
const transports=[['realtime','实时 · RTT','Realtime · RTT'],['prerecorded','预录音 · PRE','Pre-recorded · PRE'],['sync','同步 · SYNC','Synchronous · SYNC']];
export const groups=[
 ['连接与鉴权','Connections & authentication',[['websocket_auth','WebSocket 换签与鉴权','WebSocket authentication']]],
 [...productFor('standard').title,transports.map(([id,zh,en])=>[`asr_standard_${id}`,zh,en])],
 [...productFor('diarization').title,transports.map(([id,zh,en])=>[`asr_diarization_${id}`,zh,en])],
 [...productFor('target').title,transports.map(([id,zh,en])=>[`asr_target_${id}`,zh,en])],
 [...productFor('voices').title,[['speaker_management',...productFor('voices').title]]],
 [...productFor('emotion').title,[
  ['e2v','情绪标签 · Sync','Labels · Sync'],
  ['e2v_prerecorded','情绪标签 · Pre-recorded','Labels · Pre-recorded'],
  ['emotion_sync','情绪描述 · Sync','Descriptions · Sync'],

  ['emotion_nonstreaming','情绪描述 · 预录音','Descriptions · Pre-recorded']]]
];
export const linkedEntries=[['asr_hotword_pools','热词池管理','Hotword pool management'],['deepfake',...introductionFor('detect').title]];
export const entries=[...groups.flatMap(g=>g[2]),...linkedEntries];
export const aliases={
 asr_realtime:'asr_standard_realtime',asr_prerecorded:'asr_standard_prerecorded',asr_sync:'asr_standard_sync',
 transcribe:'asr_standard_sync',owner:'asr_target_realtime',enroll:'speaker_management',asr_speaker_enrollment:'speaker_management'
};
export const contentKey=id=>id;
