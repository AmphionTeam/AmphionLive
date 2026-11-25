// Continuous box-filter downsampler. The fractional integration phase survives blocks.
export class PCMFramer {
  constructor(rate, emit, frameSize, targetRate=16000) { this.ratio=rate/targetRate; this.emit=emit; this.frameSize=frameSize??targetRate/10; this.phase=0; this.sum=0; this.frame=[]; this.samples=0; }
  push(input) {
    for (const sample of input) {
      let remaining=1;
      while (remaining>1e-9) {
        const take=Math.min(remaining,this.ratio-this.phase);
        this.sum+=sample*take; this.phase+=take; remaining-=take;
        if(this.phase>=this.ratio-1e-9) {
          const x=Math.max(-1,Math.min(1,this.sum/this.ratio));
          this.frame.push(Math.round(x*(x<0?32768:32767))); this.samples++; this.phase=0;this.sum=0;
          if(this.frame.length===this.frameSize)this.flushFrame();
        }
      }
    }
  }
  flushFrame(){if(!this.frame.length)return;const data=new ArrayBuffer(this.frame.length*2),view=new DataView(data);this.frame.forEach((v,i)=>view.setInt16(i*2,v,true));this.frame=[];this.emit(data);}
  flush(){this.flushFrame();}
}

export function resamplePCM16(input,sourceRate,targetRate){
  if(sourceRate===targetRate)return input;
  const length=Math.floor(input.length*targetRate/sourceRate),output=new Int16Array(length),ratio=sourceRate/targetRate;
  for(let i=0;i<length;i++){
    const position=i*ratio,left=Math.floor(position),right=Math.min(input.length-1,left+1),fraction=position-left;
    output[i]=Math.round(input[left]*(1-fraction)+input[right]*fraction);
  }
  return output;
}
