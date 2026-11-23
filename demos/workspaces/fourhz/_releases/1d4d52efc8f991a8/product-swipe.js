import {routeLocation} from './path-navigation.js';
import {productIntroductions,neighboringIntroduction,rememberProductDirection} from './product-introductions.js';

// Browsing an upcoming product never makes it an available model capability.
export const productSwipeOrder=productIntroductions.map(({id,href})=>({id,href}));

const sessions=new WeakMap();
const controls='a,button,input,select,textarea,summary,label,audio,video,iframe,nav,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="slider"],[role="textbox"],[role="menu"],[role="listbox"],[data-no-product-swipe]';
const selectableText='p,h1,h2,h3,h4,h5,h6,li,dt,dd,figcaption,blockquote,pre,code,text';
const inlineText='span,strong,small,em,b,i,td,th';
const openMenus='.fp-product-switcher[open],.fh-mobile-menu[open],.fh-products[open],#fh-product-menu:not([hidden]):not([data-product-persistent]),[role="menu"]:not([hidden]),dialog[open],[aria-modal="true"]:not([hidden])';
const wheelIdle=280;

export function mountProductSwipe(root,{productId=root.dataset?.productPage,navigate}={}){
 const index=productSwipeOrder.findIndex(product=>product.id===productId);
 if(index<0)return ()=>{};
 const doc=root.ownerDocument,view=doc.defaultView;
 const go=navigate||((href)=>{(view===globalThis.window?routeLocation:view.location).hash=href;});
 const removers=[],oldTouchAction=root.style.touchAction;
 root.style.touchAction='pan-y pinch-zoom';
 let disposed=false,pointer=null;
 let shared=sessions.get(doc);
 if(!shared){shared={wheel:null,suppressClickUntil:0};sessions.set(doc,shared);}
 const modified=event=>event.ctrlKey||event.metaKey||event.altKey||event.shiftKey;
 const selectedText=()=>!!doc.getSelection?.()?.toString();
 const menuOpen=()=>!!doc.querySelector(openMenus);
 const blockedTarget=target=>!target?.closest||!!target.closest(controls);
 const unavailable=()=>disposed||selectedText()||menuOpen();
 const listen=(node,type,handler,options)=>{node.addEventListener(type,handler,options);removers.push(()=>node.removeEventListener(type,handler,options));};
 const prevent=event=>{if(event.cancelable)event.preventDefault();};
 const change=direction=>{
  const next=neighboringIntroduction(productId,direction);
  if(next&&!disposed){rememberProductDirection(doc,productId,next.id,direction);go(next.href);}
 };
 const pointerAxis=(gesture,event)=>{
  const x=event.clientX-gesture.x,y=event.clientY-gesture.y,ax=Math.abs(x),ay=Math.abs(y);
  if(!gesture.axis){
   if(ay>=10&&ay>ax*1.2)gesture.axis='vertical';
   else if(ax>=12&&ax>ay*1.5)gesture.axis='horizontal';
  }
  if(gesture.axis==='vertical'||gesture.axis==='horizontal'&&ay>ax/1.5)gesture.blocked=true;
  return {x,ax,ay};
 };
 listen(root,'pointerdown',event=>{
  shared.suppressClickUntil=0;
  if(pointer){pointer.blocked=true;return;}
  if(event.defaultPrevented||event.isPrimary===false||(event.button??0)!==0||modified(event)||unavailable()||blockedTarget(event.target))return;
  const mouse=(event.pointerType||'mouse')==='mouse';
  if(mouse&&(event.target.closest(selectableText)||event.target.closest(inlineText)?.textContent?.trim()))return;
  if(mouse)prevent(event);
  pointer={id:event.pointerId,x:event.clientX,y:event.clientY,startedAt:Date.now(),axis:null,blocked:false};
 },{passive:false});
 listen(doc,'pointerdown',event=>{if(pointer&&pointer.id!==event.pointerId)pointer.blocked=true;},{passive:true});
 listen(doc,'pointermove',event=>{
  if(!pointer||pointer.id!==event.pointerId)return;
  if(modified(event)||unavailable())pointer.blocked=true;
  pointerAxis(pointer,event);
  if(!pointer.blocked&&pointer.axis==='horizontal')prevent(event);
 },{passive:false});
 listen(doc,'pointerup',event=>{
  if(!pointer||pointer.id!==event.pointerId)return;
  const gesture=pointer;pointer=null;
  const {x,ax,ay}=pointerAxis(gesture,event);
  const threshold=Math.max(64,Math.min(100,(root.clientWidth||view.innerWidth||800)*.13));
  if(gesture.blocked||gesture.axis!=='horizontal'||ax<threshold||ax<ay*1.5||Date.now()-gesture.startedAt>1500||modified(event)||unavailable())return;
  prevent(event);shared.suppressClickUntil=Date.now()+300;
  change(x<0?1:-1);
 },{passive:false});
 listen(doc,'pointercancel',event=>{if(pointer?.id===event.pointerId)pointer=null;},{passive:true});
 listen(root,'dragstart',event=>{if(pointer&&!pointer.blocked&&!unavailable())prevent(event);});
 listen(doc,'click',event=>{
  if(event.detail===0||!shared.suppressClickUntil)return;
  const suppress=Date.now()<=shared.suppressClickUntil;shared.suppressClickUntil=0;
  if(suppress){prevent(event);event.stopImmediatePropagation();}
 },true);
 listen(root,'wheel',event=>{
  const now=Date.now();
  if(!shared.wheel||now-shared.wheel.lastAt>=wheelIdle)shared.wheel={lastAt:now,x:0,y:0,axis:null,blocked:false,used:false};
  const gesture=shared.wheel;gesture.lastAt=now;
  if(event.defaultPrevented||modified(event)||unavailable()||blockedTarget(event.target)){gesture.blocked=true;return;}
  if(gesture.blocked)return;
  const scale=event.deltaMode===1?16:event.deltaMode===2?(root.clientWidth||view.innerWidth||800):1;
  const x=event.deltaX*scale,y=event.deltaY*scale,ax=Math.abs(x),ay=Math.abs(y);
  gesture.x+=x;gesture.y+=Math.abs(y);
  if(!gesture.axis){
   if(gesture.y>=12&&gesture.y>Math.abs(gesture.x)*1.2)gesture.axis='vertical';
   else if(Math.abs(gesture.x)>=12&&Math.abs(gesture.x)>gesture.y*1.5)gesture.axis='horizontal';
  }
  if(gesture.axis!=='horizontal'||ax<=ay*1.5)return;
  prevent(event);
  if(gesture.used||Math.abs(gesture.x)<100||Math.abs(gesture.x)<gesture.y*1.5)return;
  gesture.used=true;
  change(gesture.x>0?1:-1);
 },{passive:false});
 const resetPointer=()=>{pointer=null;if(shared.wheel)shared.wheel.blocked=true;};
 listen(view,'blur',resetPointer);
 listen(view,'resize',resetPointer);
 return ()=>{
  disposed=true;pointer=null;
  removers.forEach(remove=>remove());
  root.style.touchAction=oldTouchAction;
 };
}
