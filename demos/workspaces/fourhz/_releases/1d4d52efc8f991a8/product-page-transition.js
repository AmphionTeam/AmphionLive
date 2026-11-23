import {routeLocation} from './path-navigation.js';
import {productIntroductions,introductionFromHash,consumeProductDirection} from './product-introductions.js';

const pageSelector='.fp-page,.fh-authenticity-page';
const idReferences=new Set(['for','aria-labelledby','aria-describedby','aria-controls','aria-owns','aria-flowto','aria-activedescendant','headers']);
let snapshotNumber=0;

function snapshotPage(root){
 const clone=root.cloneNode(true),prefix=`product-snapshot-${++snapshotNumber}-`,ids=new Map();
 const nodes=[clone,...clone.querySelectorAll('*')];
 for(const node of nodes){const id=node.getAttribute('id');if(id){ids.set(id,prefix+id);node.setAttribute('id',prefix+id);}}
 for(const node of nodes){
  node.removeAttribute('autofocus');node.removeAttribute('aria-live');
  for(const {name,value} of [...node.attributes]){
   if(name.startsWith('on')){node.removeAttribute(name);continue;}
   let next=value;
   if(idReferences.has(name))next=value.split(/\s+/).map(id=>ids.get(id)||id).join(' ');
   else if((name==='href'||name==='xlink:href')&&value.startsWith('#')&&ids.has(value.slice(1)))next='#'+ids.get(value.slice(1));
   next=next.replace(/url\((['"]?)#([^)'"\s]+)\1\)/g,(_,quote,id)=>`url(${quote}#${ids.get(id)||id}${quote})`);
   if(next!==value)node.setAttribute(name,next);
  }
  if(node.matches('a,button,input,select,textarea,summary,[tabindex],[contenteditable]'))node.setAttribute('tabindex','-1');
  if(node.matches('audio,video')){node.removeAttribute('autoplay');node.muted=true;}
 }
 clone.inert=true;clone.setAttribute('aria-hidden','true');
 return clone;
}

export function createProductPageTransition(doc=document){
 const view=doc.defaultView,motion=view.matchMedia?.('(prefers-reduced-motion: reduce)');
 let pending=null,active=null,disposed=false;
 const viewportWidth=()=>doc.documentElement.clientWidth||view.innerWidth;
 const compactNavigation=root=>{
  const navigation=root?.querySelector('.fp-location-row'),rect=navigation?.getBoundingClientRect();
  return rect?.width&&rect.height?navigation:null;
 };
 const navigationBottom=navigation=>{
  if(!navigation)return 0;
  const dividerOffset=parseFloat(view.getComputedStyle?.(navigation,'::after')?.bottom)||-24;
  return navigation.getBoundingClientRect().bottom+Math.max(0,-dividerOffset);
 };
 const cancel=()=>{
  pending=null;
  const state=active;active=null;
  if(!state)return;
  if(state.frame)view.cancelAnimationFrame(state.frame);
  for(const animation of state.animations){animation.onfinish=null;animation.oncancel=null;animation.cancel();}
  state.layer.remove();
  for(const target of state.targets){target.node.style.visibility=target.visibility;target.node.style.willChange=target.willChange;}
  doc.documentElement.style.overflowX=state.htmlOverflow;doc.body.style.overflowX=state.bodyOverflow;
 };
 const capture=()=>{
  // A rapid switch starts from one complete current page, never a stale layer.
  cancel();
  if(disposed||motion?.matches||doc.querySelector('#fh-product-menu:not([hidden])'))return;
  const root=doc.querySelector(pageSelector),next=introductionFromHash((view===globalThis.window?routeLocation:view.location).hash);
  if(!root||!next||typeof root.animate!=='function')return;
  const from=productIntroductions.findIndex(product=>product.id===root.dataset.productPage),to=productIntroductions.findIndex(product=>product.id===next.id);
  if(from<0||from===to)return;
  const rect=root.getBoundingClientRect(),width=viewportWidth();
  if(!rect.width||!rect.height||!width)return;
  const navigation=compactNavigation(root);
  const headerBottom=Math.max(0,doc.querySelector('.fh-header')?.getBoundingClientRect().bottom||0,navigationBottom(navigation));
  const footer=doc.querySelector('.fh-footer');
  const direction=consumeProductDirection(doc,root.dataset.productPage,next.id)||(to>from?1:-1);
  const clone=snapshotPage(root);
  if(navigation)clone.querySelector('.fp-location-row').style.visibility='hidden';
  pending={id:next.id,direction,rect,width,headerBottom,clone,footer:footer?{clone:snapshotPage(footer),rect:footer.getBoundingClientRect()}:null};
 };
 const play=root=>{
  const snapshot=pending;pending=null;
  if(!snapshot||disposed||!root||root.dataset.productPage!==snapshot.id||motion?.matches||Math.abs(viewportWidth()-snapshot.width)>1||doc.querySelector('#fh-product-menu:not([hidden])'))return;
  const layer=doc.createElement('div'),plane=doc.createElement('div');
  layer.className='fp-page-transition';layer.dataset.productTransitionLayer='';layer.inert=true;layer.setAttribute('aria-hidden','true');
  Object.assign(layer.style,{position:'fixed',left:'0',right:'0',top:`${snapshot.headerBottom}px`,bottom:'0',overflow:'hidden',pointerEvents:'none',zIndex:'20'});
  Object.assign(plane.style,{position:'absolute',inset:'0',width:`${snapshot.width}px`,background:'var(--bg,#faf9f6)',pointerEvents:'none',willChange:'transform'});
  const content=doc.createElement('div');content.className='marketing';
  Object.assign(content.style,{position:'absolute',left:`${snapshot.rect.left}px`,top:`${snapshot.rect.top-snapshot.headerBottom}px`,width:`${snapshot.rect.width}px`,pointerEvents:'none'});
  content.append(snapshot.clone);plane.append(content);
  if(snapshot.footer){const {clone,rect}=snapshot.footer;Object.assign(clone.style,{position:'absolute',left:`${rect.left}px`,top:`${rect.top-snapshot.headerBottom}px`,width:`${rect.width}px`,maxWidth:'none',margin:'0',pointerEvents:'none'});plane.append(clone);}
  layer.append(plane);(doc.querySelector('#app')||doc.body).append(layer);
  const footer=doc.querySelector('.fh-footer');
  const navigation=compactNavigation(root);
  const movingContent=navigation?Array.from(root.children).filter(node=>node!==navigation):[root];
  const targets=[...movingContent,...(footer&&typeof footer.animate==='function'?[footer]:[])].map(node=>({node,visibility:node.style.visibility,willChange:node.style.willChange}));
  const state={root,layer,targets,animations:[],frame:0,started:false,scrollY:0,htmlOverflow:doc.documentElement.style.overflowX,bodyOverflow:doc.body.style.overflowX};
  active=state;
  for(const target of targets){target.node.style.visibility='hidden';target.node.style.willChange='transform';}
  doc.documentElement.style.overflowX='clip';doc.body.style.overflowX='clip';
  // The router resets scroll after render. Start on the next frame at that final
  // scroll position while the outgoing snapshot stays at its captured position.
  state.frame=view.requestAnimationFrame(()=>{
   state.frame=0;
   if(active!==state||disposed)return;
   if(motion?.matches||Math.abs(viewportWidth()-snapshot.width)>1){cancel();return;}
   const clipTop=Math.max(0,doc.querySelector('.fh-header')?.getBoundingClientRect().bottom||0,navigationBottom(compactNavigation(root)));
   layer.style.top=`${clipTop}px`;content.style.top=`${snapshot.rect.top-clipTop}px`;
   if(snapshot.footer)snapshot.footer.clone.style.top=`${snapshot.footer.rect.top-clipTop}px`;
   state.started=true;state.scrollY=view.scrollY;
   const distance=snapshot.direction*snapshot.width,options={duration:480,easing:'cubic-bezier(.4,0,.2,1)',fill:'both'};
   try{
    const outgoing=plane.animate([{transform:'translateX(0px)'},{transform:`translateX(${-distance}px)`}],options);
    state.animations.push(outgoing);
    for(const target of targets){
     const incoming=target.node.animate([{transform:`translateX(${distance}px)`},{transform:'translateX(0px)'}],options);
     state.animations.push(incoming);target.node.style.visibility=target.visibility;
     if(target===targets[0])incoming.onfinish=()=>{if(active===state)cancel();};
     incoming.oncancel=()=>{if(active===state)cancel();};
    }
    outgoing.oncancel=()=>{if(active===state)cancel();};
   }catch{cancel();}
  });
 };
 const onMotion=()=>{if(motion.matches)cancel();};
 const onScroll=()=>{if(active?.started&&view.scrollY!==active.scrollY)cancel();};
 view.addEventListener('resize',cancel);view.addEventListener('scroll',onScroll,{passive:true});
 motion?.addEventListener?.('change',onMotion);
 return {capture,play,cancel,dispose(){disposed=true;cancel();view.removeEventListener('resize',cancel);view.removeEventListener('scroll',onScroll);motion?.removeEventListener?.('change',onMotion);}};
}
