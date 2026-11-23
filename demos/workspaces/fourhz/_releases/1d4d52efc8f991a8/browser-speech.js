const failure=code=>Object.assign(new Error(code),{code});
export class BrowserSpeechPreview {
  constructor({synth=globalThis.speechSynthesis,Utterance=globalThis.SpeechSynthesisUtterance,schedule=setTimeout,unschedule=clearTimeout,onState=()=>{},onVoices=()=>{}}={}){
    Object.assign(this,{synth,Utterance,schedule,unschedule,onState,onVoices});this.phase='idle';this.generation=0;
    this.voiceListener=()=>onVoices(this.voices());synth?.addEventListener('voiceschanged',this.voiceListener);
  }
  voices(){return this.synth?.getVoices().filter(voice=>voice.localService===true)||[];}
  emit(phase,error=null){this.phase=phase;this.error=error;this.onState({phase,error});}
  stop(){this.generation++;if(this.timer!=null)this.unschedule(this.timer);this.timer=null;this.synth?.cancel();this.utterance=null;this.emit('idle');}
  speak(text,{voiceURI='',language='en',rate=1}={}){
    this.stop();
    try{
      if(!this.synth||!this.Utterance)throw failure('speech_unsupported');
      if(!text.trim()||[...text].length>2000)throw failure('speech_text');
      const voices=this.voices();const voice=voices.find(v=>v.voiceURI===voiceURI)||voices.find(v=>v.lang.toLowerCase().startsWith(language.toLowerCase().split('-')[0]))||voices.find(v=>v.default)||voices[0];
      if(!voice)throw failure('speech_no_voice');
      const generation=this.generation,utterance=this.utterance=new this.Utterance(text);
      utterance.voice=voice;utterance.lang=voice.lang;utterance.rate=Math.min(2,Math.max(.5,Number(rate)||1));
      const current=()=>generation===this.generation;
      utterance.addEventListener('start',()=>{if(!current())return;this.unschedule(this.timer);this.timer=null;this.emit('speaking');});
      utterance.addEventListener('end',()=>{if(!current())return;this.unschedule(this.timer);this.timer=null;this.utterance=null;this.emit('ended');});
      utterance.addEventListener('error',()=>{if(!current())return;this.stop();this.emit('error','speech_failed');});
      this.emit('starting');
      this.timer=this.schedule(()=>{if(current()&&this.phase==='starting'){this.stop();this.emit('error','speech_failed');}},8000);
      this.synth.speak(utterance);
    }catch(error){this.emit('error',error.code||'speech_failed');}
  }
  dispose(){this.stop();this.synth?.removeEventListener('voiceschanged',this.voiceListener);}
}
