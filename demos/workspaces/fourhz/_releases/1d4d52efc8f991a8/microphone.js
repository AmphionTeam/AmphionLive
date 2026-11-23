// Microphone capture never calls a model or persists recordings.
const failure = code => Object.assign(new Error(code), {code});
export function microphoneError(error) {
  return (typeof error?.code==='string'&&error.code.startsWith('mic_')?error.code:null) || ({NotAllowedError:'mic_denied',SecurityError:'mic_denied',NotFoundError:'mic_missing',NotReadableError:'mic_busy',AbortError:'mic_interrupted',NotSupportedError:'mic_unsupported',OverconstrainedError:'mic_missing'}[error?.name] || 'mic_failed');
}
export function recordingExtension(type='') {
  if (type.includes('mp4')) return 'm4a';
  if (type.includes('ogg')) return 'ogg';
  return 'webm';
}
export class MicrophoneCapture {
  constructor({mediaDevices=globalThis.navigator?.mediaDevices,Recorder=globalThis.MediaRecorder,secure=globalThis.isSecureContext,now=()=>performance.now(),schedule=(...args)=>globalThis.setInterval(...args),unschedule=id=>globalThis.clearInterval(id),maxSeconds=120,maxBytes=25*1024*1024,onState=()=>{},onRecording=()=>{}}={}) {
    Object.assign(this,{mediaDevices,Recorder,secure,now,schedule,unschedule,maxSeconds,maxBytes,onState,onRecording});
    this.phase='idle';this.seconds=0;this.generation=0;
  }
  emit(phase,error=null){this.phase=phase;this.error=error;this.onState({phase,seconds:this.seconds,error});}
  release(){if(this.timer!=null)this.unschedule(this.timer);this.timer=null;this.stream?.getTracks().forEach(track=>track.stop());this.stream=null;this.meterSource?.disconnect();this.meterContext?.close().catch(()=>{});this.meterContext=null;this.analyser=null;}
  cancel(){this.generation++;if(this.recorder?.state==='recording')this.recorder.stop();this.recorder=null;this.release();this.seconds=0;this.emit('idle');}
  async start(){
    if(['requesting','recording','stopping'].includes(this.phase))return;
    this.cancel();const generation=this.generation;
    if(!this.secure){this.emit('error','mic_secure');return;}
    if(!this.mediaDevices?.getUserMedia||!this.Recorder){this.emit('error','mic_unsupported');return;}
    this.emit('requesting');
    try{
      const stream=await this.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
      if(generation!==this.generation){stream.getTracks().forEach(track=>track.stop());return;}
      this.stream=stream;
      // Metering is optional; it must never prevent capture on older browsers.
      try{if(globalThis.AudioContext){this.meterContext=new globalThis.AudioContext();this.meterSource=this.meterContext.createMediaStreamSource(stream);this.analyser=this.meterContext.createAnalyser();this.analyser.fftSize=2048;this.meterSource.connect(this.analyser);this.meterContext.resume().catch(()=>{});}}catch{this.analyser=null;}

      const mimeType=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(type=>this.Recorder.isTypeSupported?.(type));
      const recorder=this.recorder=new this.Recorder(stream,mimeType?{mimeType}:{}),chunks=[];let bytes=0;
      recorder.addEventListener('dataavailable',event=>{
        if(generation!==this.generation||!event.data?.size)return;
        bytes+=event.data.size;
        if(bytes>this.maxBytes){this.fail('mic_size');return;}
        chunks.push(event.data);
      });
      recorder.addEventListener('error',event=>{if(generation===this.generation)this.fail(microphoneError(event.error));});
      recorder.addEventListener('stop',()=>{
        if(generation!==this.generation)return;
        this.release();this.recorder=null;
        const blob=new Blob(chunks,{type:recorder.mimeType||chunks[0]?.type||'audio/webm'});
        if(!blob.size||this.seconds<0.08){this.emit('error','mic_empty');return;}
        this.emit('ready');this.onRecording({blob,seconds:this.seconds,extension:recordingExtension(blob.type)});
      });
      stream.getAudioTracks().forEach(track=>track.addEventListener('ended',()=>{if(generation===this.generation&&this.phase==='recording')this.stop();}));
      this.started=this.now();recorder.start(250);this.emit('recording');
      this.timer=this.schedule(()=>{if(generation!==this.generation)return;this.seconds=Math.max(0,(this.now()-this.started)/1000);this.emit('recording');if(this.seconds>=this.maxSeconds)this.stop();},200);
    }catch(error){if(generation===this.generation){this.release();this.emit('error',microphoneError(error));}}
  }
  stop(){if(this.phase!=='recording')return;this.seconds=Math.max(0,(this.now()-this.started)/1000);this.emit('stopping');try{this.recorder.stop();this.release();}catch{this.fail('mic_failed');}}
  fail(code){this.cancel();this.emit('error',code);}
}
