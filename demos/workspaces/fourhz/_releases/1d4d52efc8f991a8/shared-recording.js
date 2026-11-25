import {TrialRecorder} from './trial-recorder.js';

// One microphone and one PCM stream. Each analysis owns its subscription;
// a failed analysis must not dispose the other analysis's microphone.
export class SharedRecording {
 constructor({sampleRate=16000,createRecorder=()=>new TrialRecorder(sampleRate),onStop=()=>{},onFrame=()=>{}}={}){
  this.createRecorder=createRecorder;this.onStop=onStop;this.onFrame=onFrame;this.listeners=new Set();
 }
 subscribe(){
  const listener={},recording=this;
  return {
   get state(){return recording.source?.state||'unknown';},
   start:async(onFrame,onError)=>{
    if(this.disposed)throw new Error('interrupted');
    Object.assign(listener,{onFrame,onError});this.listeners.add(listener);
    if(!this.started){
     this.source=this.createRecorder();
     this.started=this.source.start(frame=>{if(this.disposed)return;this.onFrame(frame);for(const item of [...this.listeners])item.onFrame(frame);},error=>{for(const item of [...this.listeners])item.onError(error);});
    }
    await this.started;
   },
   stop:reason=>this.stop(reason),
   resume:()=>this.source?.resume?.(),
   dispose:()=>{this.listeners.delete(listener);if(!this.listeners.size)this.dispose();}
  };
 }
 stop(reason){
  if(!this.stopping){this.stopping=Promise.resolve().then(()=>this.source?.stop());this.onStop(reason);}
  return this.stopping;
 }
 dispose(){this.disposed=true;this.source?.dispose();this.listeners.clear();}
}
