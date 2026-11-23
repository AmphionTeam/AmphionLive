export class TrialRecorder {
  constructor(targetRate=16000,{rawMicrophone=false}={}){this.targetRate=targetRate;this.rawMicrophone=rawMicrophone;}
  get state(){return this.context?.state||'unknown';}
  async start(onFrame,onError){
    this.cancelled=false;this.onError=onError;
    try{
      const audio=this.rawMicrophone?{channelCount:1,echoCancellation:false,noiseSuppression:false,autoGainControl:false}:{channelCount:1,echoCancellation:true};
      const request=navigator.mediaDevices.getUserMedia({audio,video:false});
      const stream=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.cancelled=true;reject(new Error('microphone_pending'));},30000);request.then(s=>{clearTimeout(timer);if(this.cancelled){s.getTracks().forEach(t=>t.stop());reject(new Error('interrupted'));}else resolve(s);},e=>{clearTimeout(timer);reject(e);});});
      this.stream=stream;if(this.cancelled){this.dispose();throw new Error('interrupted');}
      if(this.rawMicrophone){try{this.context=new AudioContext({sampleRate:16000});}catch{this.context=new AudioContext();}}
      else this.context=new AudioContext();
      await this.context.audioWorklet.addModule(new URL('./trial-worklet.js',import.meta.url).href);
      if(this.cancelled){this.dispose();throw new Error('interrupted');}
      this.node=new AudioWorkletNode(this.context,'trial-recorder',{processorOptions:{targetRate:this.targetRate}});this.source=this.context.createMediaStreamSource(stream);
      const port=this.node.port;port.onmessage=e=>{if(e.data.audio){onFrame(e.data.audio);port.postMessage('ack');}if(e.data.error)onError(e.data.error);if(e.data.stopped)this.resolveStop?.(e.data.samples);};
      stream.getTracks().forEach(t=>t.onended=()=>onError('device_lost'));
      // Capture must recover even while the tab is hidden. Rendering visibility
      // does not determine whether microphone frames should reach the server.
      this.context.onstatechange=()=>{void this.resume();};
      this.source.connect(this.node);this.node.connect(this.context.destination);await this.context.resume();
    }catch(e){this.dispose();throw e;}
  }
  async resume(){
    const context=this.context;
    if(!context||this.stopping||!['suspended','interrupted'].includes(context.state))return;
    if(this.resuming)return this.resuming;
    // State/visibility events can overlap while the browser resumes capture.
    this.resuming=Promise.resolve().then(()=>{
      if(this.context===context&&!this.stopping)return context.resume();
    }).catch(()=>{
      if(this.context===context&&!this.stopping)this.onError?.('interrupted');
    }).finally(()=>{this.resuming=null;});
    return this.resuming;
  }
  async stop(){if(!this.node){this.dispose();return 0;}if(this.stopPromise)return this.stopPromise;this.stopping=true;this.stopPromise=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.dispose();reject(new Error('interrupted'));},1500);this.resolveStop=n=>{clearTimeout(timer);this.dispose();resolve(n);};this.node.port.postMessage('stop');});return this.stopPromise;}
  dispose(){this.cancelled=true;this.stopping=true;this.stream?.getTracks().forEach(t=>{t.onended=null;t.stop();});this.source?.disconnect();this.node?.disconnect();if(this.context){this.context.onstatechange=null;this.context.close().catch(()=>{});}this.stream=null;this.node=null;this.context=null;}
}
