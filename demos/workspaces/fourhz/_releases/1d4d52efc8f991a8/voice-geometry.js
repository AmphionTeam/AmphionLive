// Four related signal lines form the brand motif. These are illustrations, never live audio data.
function signalY(x,line){
 const t=(x-20)/600,envelope=Math.sin(Math.PI*Math.max(0,Math.min(1,t)))**.8;
 const phrase=Math.sin(t*Math.PI*8-.45+line*.58)*.7+Math.sin(t*Math.PI*18+line*.85)*.3;
 return 180+(line-1.5)*20+envelope*(76+line*8)*phrase;
}
// Restore the four separate voice traces from preview 1142fa9 (2026-10-10).
// Keep its two-frequency envelope; scale only the coordinates for this canvas.
function originalSignalY(x,row){
 const v=(x-20)/600;
 return 128+row*32+Math.sin(Math.PI*v)**2*(row===1?31:24)*(Math.sin(v*62+row*.5)*.76+Math.sin(v*31+row*.8)*.24);
}
// The opening gathers four quiet inputs toward one shared center.
function gatheredSignalY(x,row){
 const t=Math.max(0,Math.min(1,(x-20)/600)),envelope=Math.sin(Math.PI*t)**3;
 const center=176+(row-1.5)*32*(1-.62*envelope);
 return center+envelope*(row===1?28:22)*(Math.sin(t*62+row*.22)*.76+Math.sin(t*31+row*.3)*.24);
}
export function voiceGeometry(variant='echo'){
 if(variant==='edge')return `<div class="voice-geometry vg-edge" aria-hidden="true"><svg viewBox="0 0 240 180" fill="none"><g class="vg-fold">${[0,1,2,3].map(i=>`<path d="M20 ${68+i*12} 80 ${22+i*12} 151 ${87+i*12} 218 ${40+i*12}"/>`).join('')}<path class="vg-fold-edges" d="M20 68v36M80 22v36M151 87v36M218 40v36"/><circle cx="80" cy="22" r="3"/><circle cx="218" cy="76" r="3"/></g></svg></div>`;
 const rhythm=variant==='rhythm',classic=variant==='classic';
 const traceY=classic?gatheredSignalY:rhythm?originalSignalY:signalY;
 const lines=[0,1,2,3].map(i=>{
  // Cubic Hermite interpolation keeps the four original traces smooth at any screen size.
  const step=3,derivative=x=>(traceY(x+.01,i)-traceY(x-.01,i))/.02;
  let path=`M20 ${traceY(20,i).toFixed(3)}`;
  for(let x=20;x<620;x+=step){const end=Math.min(x+step,620),dx=(end-x)/3;
   path+=` C${(x+dx).toFixed(3)} ${(traceY(x,i)+derivative(x)*dx).toFixed(3)} ${(end-dx).toFixed(3)} ${(traceY(end,i)-derivative(end)*dx).toFixed(3)} ${end} ${traceY(end,i).toFixed(3)}`;
  }
  const x=80+i*160,y=traceY(x,i).toFixed(1);
  return `<g class="vg-thread" data-wave="${i}" style="--wave:${i}"><path class="vg-signal-line" d="${path}"/><path class="vg-signal-flow" d="${path}" pathLength="100"/>${classic?`<path class="vg-gather-in vg-gather-left" d="${path}" pathLength="100"/><path class="vg-gather-in vg-gather-right" d="${path}" pathLength="100"/>`: ''}
${rhythm?`<path class="vg-beat-guide" d="M${x} ${y}V334"/><circle class="vg-beat-halo" cx="${x}" cy="${y}" r="13"/><circle class="vg-beat-dot" cx="${x}" cy="${y}" r="4"/>`:''}</g>`;
 }).join('');
 return `<div class="voice-geometry vg-${variant}" aria-hidden="true"><svg viewBox="${classic?'0 98 640 160':'0 0 640 360'}" fill="none" preserveAspectRatio="none"><g class="vg-signal-grid"><path d="M20 90H620M20 180H620M20 270H620"/>${[80,240,400,560].map(x=>`<path d="M${x} 28V334"/>`).join('')}</g>${lines}</svg></div>`;
}
