// Directional intent only: never hijack vertical scrolling or the demo's controls.
export function mountHeroSwipe(hero,{onSwipe,canSwipe=()=>true}={}){
 if(!hero)return ()=>{};
 const events=new AbortController(),{signal}=events;
 const interactive='a,button,[role=button],input,select,textarea,summary,[contenteditable]';
 let gesture=null,wheel=0,lastWheel=0,cooldown=0,suppressClick=false;
 const available=()=>canSwipe()&&!hero.ownerDocument?.getSelection?.()?.toString();
 hero.addEventListener('pointerdown',e=>{
  gesture=null;suppressClick=false;
  if((e.button??0)!==0||e.isPrimary===false||e.target.closest(interactive)||!available())return;
  // Mouse drags over copy belong to native text selection, not the carousel.
  if(e.pointerType!=='touch'&&e.target.closest('h1,h2,h3,p,li,pre,code,blockquote'))return;
  gesture={id:e.pointerId,x:e.clientX,y:e.clientY,horizontal:false};
  if(e.target===hero)e.preventDefault();
 },{signal});
 hero.addEventListener('pointermove',e=>{
  if(!gesture||gesture.id!==e.pointerId)return;
  const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;
  if(!gesture.horizontal&&Math.abs(dy)>12&&Math.abs(dy)>Math.abs(dx)){gesture=null;return;}
  if(Math.abs(dx)>14&&Math.abs(dx)>Math.abs(dy)*1.5){gesture.horizontal=true;hero.setPointerCapture?.(e.pointerId);e.preventDefault();}
 },{signal});
 hero.addEventListener('pointerup',e=>{
  const g=gesture;gesture=null;if(!g||g.id!==e.pointerId)return;
  const dx=e.clientX-g.x,dy=e.clientY-g.y;
  if(Math.abs(dx)<55||Math.abs(dx)<Math.abs(dy)*1.5||!available())return;
  suppressClick=true;onSwipe(dx<0?1:-1);
 },{signal});
 hero.addEventListener('pointercancel',()=>{gesture=null;},{signal});
 hero.addEventListener('click',e=>{if(suppressClick){suppressClick=false;e.preventDefault();e.stopPropagation();}},{capture:true,signal});
 hero.addEventListener('wheel',e=>{
  if(e.ctrlKey||e.target.closest(interactive)||Math.abs(e.deltaX)<=Math.abs(e.deltaY)*1.5||!available())return;
  e.preventDefault();const now=Date.now();if(now<cooldown)return;
  if(now-lastWheel>180||Math.sign(wheel)!==Math.sign(e.deltaX))wheel=0;
  wheel+=e.deltaX;lastWheel=now;
  if(Math.abs(wheel)>=65){onSwipe(wheel>0?1:-1);wheel=0;cooldown=now+550;}
 },{passive:false,signal});
 return ()=>events.abort();
}
