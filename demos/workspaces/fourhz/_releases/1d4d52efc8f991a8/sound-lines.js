// Four interwoven open traces of one sound-level history, not four speakers.
// They share one center; unequal delays and smoothing avoid a rigid mirror shape.
const MAX_BINS=320,BASELINE_RADIUS=28;
export const SOUND_LINE_BASELINES={primary:.5,companions:[.5,.5,.5]};
const ECHOES=[{delay:5,radius:3,gain:.25,direction:-1},{delay:11,radius:6,gain:.18,direction:1},{delay:18,radius:8,gain:.13,direction:-1}];

function average(values,index,radius){
 let sum=0,weight=0;
 for(let i=Math.max(0,index-radius);i<=Math.min(values.length-1,index+radius);i++){
  const w=radius+1-Math.abs(i-index);sum+=values[i]*w;weight+=w;
 }
 return weight?sum/weight:0;
}

export function soundLinePoints(levels,{width=960,height=160,step=4,span=1}={}){
 const count=Math.min(MAX_BINS,levels.length),offset=levels.length-count;
 const source=Float64Array.from({length:count},(_,i)=>Number.isFinite(levels[offset+i])?Math.min(1,Math.max(0,levels[offset+i])):0);
 const extent=width*Math.max(0,Math.min(1,Number.isFinite(span)?span:0));
 const flat=baseline=>[[0,height*baseline],[extent,height*baseline]];
 if(count<2){const companions=SOUND_LINE_BASELINES.companions.map(flat);return {primary:flat(SOUND_LINE_BASELINES.primary),companions,companion:companions[0]};}
 const rhythm=Float64Array.from(source,(level,i)=>{
  const change=level-average(source,i,BASELINE_RADIUS);
  // A 570 ms local baseline follows actual rises and falls. No oscillator or
  // fixed 4 Hz motion is introduced; digital silence remains exact zero.
  return Math.abs(change)<1e-10?0:Math.tanh(change*18)*Math.min(1,level/.015);
 });
 const echoes=ECHOES.map(({delay,radius})=>Float64Array.from(rhythm,(_,i)=>{
  const past=i-delay;
  return past<0||source[past]===0?0:average(rhythm,past,radius);
 }));
 const primary=[],companions=ECHOES.map(()=>[]),stride=Math.max(1,Math.floor(step));
 const point=i=>{
  const x=i*extent/(count-1);
  primary.push([x,height*(SOUND_LINE_BASELINES.primary-rhythm[i]*.38)]);
  companions.forEach((points,j)=>points.push([x,height*(SOUND_LINE_BASELINES.companions[j]-echoes[j][i]*ECHOES[j].gain*ECHOES[j].direction)]));
 };
 for(let i=0;i<count;i+=stride)point(i);
 if((count-1)%stride!==0)point(count-1);
 return {primary,companions,companion:companions[0]};
}

// Pure SVG encoding for previews of the live open midpoint-quadratic contour.
export function soundLinePath(points){
 if(!points.length)return '';
 const f=value=>Number(value.toFixed(3));
 let path=`M${f(points[0][0])} ${f(points[0][1])}`;
 for(let i=1;i<points.length-1;i++)path+=`Q${f(points[i][0])} ${f(points[i][1])} ${f((points[i][0]+points[i+1][0])/2)} ${f((points[i][1]+points[i+1][1])/2)}`;
 const last=points.at(-1);return path+`L${f(last[0])} ${f(last[1])}`;
}
