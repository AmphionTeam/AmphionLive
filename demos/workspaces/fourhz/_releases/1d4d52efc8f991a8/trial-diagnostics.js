import {portalBase} from './portal-api.js';
const counter=v=>Number.isFinite(v)?Math.min(1e9,Math.max(0,Math.round(v))):0;
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)?v:'';
export function captureDiagnostic(ui,reason){
 const now=Date.now();
 return {diagnostic_id:globalThis.crypto.randomUUID(),reason,lane:ui.mode==='owner'?'owner':'transcribe',session_id:opaque(ui.serverSessionID),
 visibility:globalThis.document?.hidden?'hidden':'visible',audio_state:ui.recorder?.state||'unknown',
 queued_bytes:counter(ui.queuedBytes),buffered_bytes:counter(ui.socket?.bufferedAmount),captured_samples:counter(ui.capturedSamples),sent_samples:counter(ui.sentSamples),
 last_send_age_ms:ui.lastSendAt?counter(now-ui.lastSendAt):0,hidden_age_ms:ui.lastHiddenAt?counter(now-ui.lastHiddenAt):0,socket_state:ui.socket?.readyState??3};
}
// One best-effort request at terminal failure. No retries, tokens, audio, URLs,
// transcripts or local storage. Keep a copy on screen if the network is down.
export async function reportDiagnostic(data){
 try {const r=await fetch(portalBase+'/playground/client-diagnostics',{method:'POST',credentials:'include',keepalive:true,
  headers:{'Content-Type':'application/json','X-Client-Id':'fourhz-web'},body:JSON.stringify(data),signal:AbortSignal.timeout(4000)});return r.ok;}catch{return false;}
}
