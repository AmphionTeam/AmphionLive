// A concept of understanding a rich soundscape, not separation, denoising or live inference.
const clamp=value=>Math.max(0,Math.min(1,value));
const smooth=value=>{const x=clamp(value);return x*x*(3-2*x);};
const random=seed=>{const x=Math.sin(seed*127.1+311.7)*43758.5453;return x-Math.floor(x);};
export function homeVoiceSignal(locale='en'){
 const zh=locale==='zh-CN';
 return `<div class="fh-hero-signal hv-signal" data-voice-signal data-locale="${zh?'zh-CN':'en'}"><canvas aria-hidden="true"></canvas><div class="hv-sources" aria-hidden="true"><svg class="hv-source hv-environment" viewBox="0 0 24 24" fill="none"><path d="M6 14a4 4 0 0 1 0-8 6 6 0 0 1 11 1 3.5 3.5 0 0 1 0 7M7 17l-1 3m6-3-1 3m6-3-1 3"/></svg><svg class="hv-source hv-animal" viewBox="0 0 24 24" fill="none"><ellipse cx="5" cy="9" rx="2" ry="2.6" transform="rotate(-25 5 9)"/><ellipse cx="10" cy="5" rx="2" ry="2.6"/><ellipse cx="16" cy="6" rx="2" ry="2.6" transform="rotate(20 16 6)"/><ellipse cx="20" cy="11" rx="1.8" ry="2.4" transform="rotate(30 20 11)"/><path d="M6 18c-1-3 2-4 3-6 2-2 4-1 5 1 1 2 4 3 3 5-1 3-4 1-6 1s-4 2-5-1Z"/></svg><svg class="hv-source hv-expression" viewBox="0 0 24 24" fill="none"><path d="M4 10v4m4-8v12m4-15v18m4-13v8m4-5v2"/></svg></div><span class="hc-sr-only">${zh?'概念动效：环境声、动物声音、人声中的情绪与停顿汇入同一声场，展现声音的节奏与层次。':'Concept animation: environmental and animal sounds, vocal emotion and pauses form a layered soundscape.'}</span></div>`;
}
export function mountHomeVoiceSignal(container){
 const root=container?.querySelector('[data-voice-signal]');if(!root)return ()=>{};
 const canvas=root.querySelector('canvas'),context=canvas.getContext('2d');if(!context)return ()=>{};
 const doc=root.ownerDocument,win=doc.defaultView,reduced=win.matchMedia('(prefers-reduced-motion: reduce)');
 let time=reduced.matches?9:0,frame=0,last=0,painted=0,visible=true,disposed=false,accent='',ink='',width=0,height=0;
 function palette(){ink=win.getComputedStyle(root).color;accent=win.getComputedStyle(canvas).color;}
 function incoming(u,seed){return (1-u)**.75*((random(seed+50)-.5)*124+Math.sin(u*9+seed*.8-time*.7)*17);}
 function voiceY(v,layer){
  // Shared rhythm, soft breaths and spaces; layers never split into output channels.
  const envelope=Math.sin(Math.PI*v)**1.15;
  const breath=.8+.2*Math.cos(v*Math.PI*4-time*.38);
  const pause=1-.68*Math.exp(-(((v-.64)/.055)**2));
  const amplitude=18.5+layer*6;
  return Math.sin(v*Math.PI*6-time*.8)*amplitude*envelope*breath*pause;
 }
 function stroke(points,color,alpha,lineWidth){context.beginPath();points.forEach(([x,y],i)=>i?context.lineTo(x,y):context.moveTo(x,y));context.strokeStyle=color;context.globalAlpha=alpha;context.lineWidth=lineWidth;context.stroke();}
 function draw(){
  if(disposed||!width)return;
  const scale=Math.min(win.devicePixelRatio||1,2);context.setTransform(scale,0,0,scale,0,0);context.clearRect(0,0,width,height);context.save();context.translate(0,height/2);
  const start=width*.025,focus=width*.5,end=width*.975;
  for(let lane=0;lane<4;lane++){
   const points=[];for(let n=0;n<=100;n++){const u=n/100;points.push([start+u*(focus-start),incoming(u,lane*19+3)]);}stroke(points,ink,.10,.7);
  }
  const count=width<480?330:620;
  for(let j=0;j<count;j++){
   const u=(random(j+1)+time*.045)%1,x=start+u*(focus-start),y=incoming(u,j),fade=smooth(u/.09)*(1-smooth((u-.96)/.04));
   context.fillStyle=ink;context.globalAlpha=(.27+.3*u)*fade;
   context.beginPath();context.arc(x,y,.7+random(j+500)*.8,0,Math.PI*2);context.fill();
   if(j%29===0){
    const glint=(.5+.5*Math.sin(time*1.15+j))**7,size=1.6+glint*2.6;
    context.strokeStyle=u>.76?accent:ink;context.lineWidth=.7;context.globalAlpha=(.16+.55*glint)*fade;
    context.beginPath();context.moveTo(x-size,y);context.lineTo(x+size,y);context.moveTo(x,y-size);context.lineTo(x,y+size);context.stroke();
   }
  }
  context.globalAlpha=.15;context.strokeStyle=accent;context.lineWidth=.8;context.beginPath();context.ellipse(focus,0,5,31,0,0,Math.PI*2);context.stroke();
  for(let layer=0;layer<7;layer++){
   const points=[];for(let n=0;n<=180;n++){const v=n/180;points.push([focus+v*(end-focus),voiceY(v,layer)]);}
   stroke(points,accent,layer===4?.72:.13+layer*.025,layer===4?1.35:.8);
  }
  context.restore();context.globalAlpha=1;
 }
 function resize(){width=root.clientWidth;height=root.clientHeight;const scale=Math.min(win.devicePixelRatio||1,2);canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);palette();draw();}
 function shouldPlay(){return !disposed&&visible&&!doc.hidden&&!reduced.matches;}
 function tick(now){frame=0;if(!shouldPlay())return;if(last)time+=Math.min((now-last)/1000,.06);last=now;if(now-painted>=32){draw();painted=now;}frame=win.requestAnimationFrame(tick);}
 function schedule(){if(frame)win.cancelAnimationFrame(frame);frame=0;last=0;if(shouldPlay())frame=win.requestAnimationFrame(tick);}
 function preference(){if(reduced.matches)time=9;draw();schedule();}
 doc.addEventListener('visibilitychange',schedule);reduced.addEventListener('change',preference);
 const resizeObserver=new win.ResizeObserver(resize);resizeObserver.observe(root);
 const themeObserver=new win.MutationObserver(()=>{palette();draw();});themeObserver.observe(doc.documentElement,{attributes:true,attributeFilter:['data-theme']});
 const intersection=new win.IntersectionObserver(entries=>{visible=entries[0].isIntersecting;schedule();});intersection.observe(root);
 resize();schedule();
 return ()=>{disposed=true;schedule();resizeObserver.disconnect();themeObserver.disconnect();intersection.disconnect();doc.removeEventListener('visibilitychange',schedule);reduced.removeEventListener('change',preference);};
}
