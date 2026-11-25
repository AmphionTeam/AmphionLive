import {soundLinePoints} from './sound-lines.js';
// Audio-responsive meters: measured peaks for compact views, signed changes in
// smoothed RMS for the prominent view. Silence always stays a flat line.
export function meterMarkup(label,compact=false,prominent=false){if(prominent)return `<div class="recording-meter prominent" data-live-meter><div class="row between"><span>${label}</span><strong data-live-time>00:00.0</strong></div><canvas width="960" height="128" data-wave-history aria-hidden="true"></canvas></div>`;if(compact)return `<div class="recording-meter compact" data-live-meter aria-label="${label}"><strong data-live-time>00:00.0</strong><canvas width="640" height="72" aria-hidden="true"></canvas></div>`;return `<div class="recording-meter" data-live-meter><div class="row between"><strong data-live-time>00:00.0</strong><span>${label}</span></div><canvas width="640" height="72" aria-hidden="true"></canvas></div>`;}
export function recordingTime(seconds){const tenths=Math.floor(Math.max(0,seconds)*10);return String(Math.floor(tenths/600)).padStart(2,'0')+':'+String(Math.floor(tenths/10)%60).padStart(2,'0')+'.'+tenths%10;}

// The Playground uses the same measured, fine-line history as the homepage.
export function liveRecordingMarkup(label){return `<div class="pg-recording-feedback">${meterMarkup(label,false,true)}</div>`;}
export function paintPCMFrame(host,frame,seconds,limit){
 if(!host)return;
 const view=new DataView(frame),samples=new Float32Array(frame.byteLength/2);
 for(let i=0;i<samples.length;i++)samples[i]=view.getInt16(i*2,true)/32768;
 paintMeter(host,samples,seconds,limit);
}

const BIN_SAMPLES=160,HISTORY_BINS=320,SMOOTH_RADIUS=7;

// Fixed storage for 3.2 seconds at 16 kHz. A partial 10 ms bin survives frame
// boundaries, so a different WebSocket/worklet chunk size cannot change the data.
export class PCMEnvelopeHistory{
 #low=new Float32Array(HISTORY_BINS);#high=new Float32Array(HISTORY_BINS);#rms=new Float64Array(HISTORY_BINS);
 #next=0;#count=0;#pending=0;#min=0;#max=0;#energy=0;#samples=0;
 get sampleCount(){return this.#samples;}
 get pendingSampleCount(){return this.#pending;}
 get capacity(){return HISTORY_BINS;}
 push(samples){
  let peak=0;
  for(const input of samples){
   const sample=Number.isFinite(input)?Math.max(-1,Math.min(1,input)):0;
   this.#min=Math.min(this.#min,sample);this.#max=Math.max(this.#max,sample);this.#energy+=sample*sample;peak=Math.max(peak,Math.abs(sample));
   this.#pending++;this.#samples++;
   if(this.#pending===BIN_SAMPLES){
    this.#low[this.#next]=this.#min;this.#high[this.#next]=this.#max;this.#rms[this.#next]=Math.sqrt(this.#energy/BIN_SAMPLES);
    this.#next=(this.#next+1)%HISTORY_BINS;this.#count=Math.min(HISTORY_BINS,this.#count+1);
    this.#pending=0;this.#min=0;this.#max=0;this.#energy=0;
   }
  }
  return peak;
 }
 snapshot(){
  const bins=[],skip=this.#pending&&this.#count===HISTORY_BINS?1:0;
  const first=(this.#next-this.#count+HISTORY_BINS)%HISTORY_BINS;
  for(let offset=skip;offset<this.#count;offset++){
   const index=(first+offset)%HISTORY_BINS;bins.push({min:this.#low[index],max:this.#high[index],rms:this.#rms[index],samples:BIN_SAMPLES});
  }
  if(this.#pending)bins.push({min:this.#min,max:this.#max,rms:Math.sqrt(this.#energy/this.#pending),samples:this.#pending});
  return bins;
 }
}

// A centered 150 ms triangular window follows measured loudness rather than
// individual sample spikes. Only received bins are returned: there is no
// artificial leading silence. Partial bins contribute their actual duration.
export function smoothedRmsLevels(bins){
 const recent=bins.slice(-HISTORY_BINS),levels=new Float64Array(recent.length);
 for(let i=0;i<recent.length;i++){
  let total=0,weight=0;
  for(let j=Math.max(0,i-SMOOTH_RADIUS);j<=Math.min(recent.length-1,i+SMOOTH_RADIUS);j++){
   const bin=recent[j];
   const duration=Math.min(BIN_SAMPLES,Math.max(0,bin.samples))/BIN_SAMPLES;
   const contribution=(SMOOTH_RADIUS+1-Math.abs(j-i))*duration;
   const rms=Number.isFinite(bin?.rms)?Math.max(0,Math.min(1,bin.rms)):0;
   total+=rms*contribution;weight+=contribution;
  }
  levels[i]=weight?total/weight:0;
 }
 return levels;
}

const waveHistories=new WeakMap();
function soundCurve(ctx,points){
 if(!points.length)return;
 const first=points[0];ctx.moveTo(first[0],first[1]);
 // Midpoint quadratics keep the open curve gentle without overshooting controls.
 for(let i=1;i<points.length-1;i++)ctx.quadraticCurveTo(points[i][0],points[i][1],(points[i][0]+points[i+1][0])/2,(points[i][1]+points[i+1][1])/2);
 const last=points.at(-1);ctx.lineTo(last[0],last[1]);
}
function paintHistory(canvas,ctx,samples,seconds){
 let state=waveHistories.get(canvas);
 if(!state||seconds<state.seconds){state={history:new PCMEnvelopeHistory(),seconds};waveHistories.set(canvas,state);}
 state.seconds=seconds;const peak=state.history.push(samples),levels=smoothedRmsLevels(state.history.snapshot());
 const w=canvas.width,h=canvas.height;
 ctx.clearRect(0,0,w,h);if(!levels.length)return peak;
 const {primary,companions}=soundLinePoints(levels,{width:w,height:h,span:Math.min(1,state.history.sampleCount/(HISTORY_BINS*BIN_SAMPLES))});
 ctx.lineCap='round';ctx.lineJoin='round';
 const colors=['rgba(0,109,255,0.24)','rgba(0,109,255,0.18)','rgba(0,109,255,0.12)'];
 companions.forEach((points,index)=>{ctx.lineWidth=1.25;ctx.strokeStyle=colors[index];ctx.beginPath();soundCurve(ctx,points);ctx.stroke();});
 ctx.lineWidth=2.5;ctx.strokeStyle='#006DFF';ctx.beginPath();soundCurve(ctx,primary);ctx.stroke();
 return peak;
}
// File previews share the microphone's measured history and stroke treatment.
export function paintPlaybackHistory(canvas,pcm,seconds,{reset=false}={}){
 const ctx=canvas?.getContext('2d');if(!ctx)return;
 if(reset)waveHistories.delete(canvas);
 const samples=new Float32Array(pcm.length);
 for(let i=0;i<pcm.length;i++)samples[i]=pcm[i]/32768;
 return paintHistory(canvas,ctx,samples,seconds);
}
export function paintMeter(host,samples,seconds,limit){
 if(!host)return;
 host.querySelector('[data-live-time]').textContent=recordingTime(seconds)+' / '+recordingTime(limit);
 const canvas=host.querySelector('canvas'),ctx=canvas?.getContext('2d');if(!ctx)return;
 if(canvas.hasAttribute('data-wave-history')){host.dataset.level=paintHistory(canvas,ctx,samples,seconds).toFixed(4);return;}
 const w=canvas.width,h=canvas.height;ctx.clearRect(0,0,w,h);ctx.strokeStyle='rgba(0,109,255,0.14)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.stroke();
 ctx.strokeStyle='#006DFF';ctx.lineWidth=2;ctx.beginPath();let peak=0;
 for(let x=0;x<160;x++){let lo=0,hi=0;for(let i=Math.floor(x*samples.length/160);i<Math.floor((x+1)*samples.length/160);i++){lo=Math.min(lo,samples[i]);hi=Math.max(hi,samples[i]);peak=Math.max(peak,Math.abs(samples[i]));}ctx.moveTo(x*w/160,h/2-Math.min(1,hi*3)*h*.45);ctx.lineTo(x*w/160,h/2-Math.max(-1,lo*3)*h*.45);}
 ctx.stroke();host.dataset.level=peak.toFixed(4);
}
