// Keep the existing 6–12 second recording and three-clip enrollment contract.
export function splitReference(pcm){
 const rate=16000;
 if(pcm.length<6*rate||pcm.length>12*rate)throw new Error('invalid_audio');
 // Overlapping front/middle/back windows retain context. Reserve one second
 // of offset on shorter recordings so the three members are not identical copies.
 const length=Math.min(8*rate,pcm.length-rate),tail=pcm.length-length;
 return [0,Math.floor(tail/2),tail].map(start=>pcm.slice(start,start+length));
}
