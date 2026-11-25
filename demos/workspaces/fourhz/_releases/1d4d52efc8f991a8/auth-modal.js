import {mountConsole} from './console-ui.js';
import {getLocale} from './i18n.js';

const modes=['login','register','reset-password'];
const focusable='button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;

export function createAuthModal({document:doc=globalThis.document,mount=mountConsole,onAuthenticated=()=>{},onClose=()=>{}}={}){
 let overlay=null,dialog=null,unmount=()=>{},previousFocus=null,previousStyle=null,inertNodes=[],disposed=false,context={};
 const focusFirst=()=>(dialog?.querySelector('[name="phone"]')||dialog?.querySelector('[name="email"]'))?.focus({preventScroll:true});
 function close(reason='dismissed'){
  if(!overlay)return;
  unmount();unmount=()=>{};
  doc.removeEventListener('keydown',keydown,true);
  doc.removeEventListener('focusin',keepFocus,true);
  overlay.remove();overlay=null;dialog=null;
  for(const [node,inert] of inertNodes)node.inert=inert;
  inertNodes=[];
  doc.body.style.overflow=previousStyle.overflow;
  doc.body.style.paddingRight=previousStyle.paddingRight;
  if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});
  previousFocus=null;
  onClose(reason);
 }
 function keydown(event){
  if(!overlay)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();return;}
  if(event.key!=='Tab')return;
  event.stopPropagation();
  const nodes=[...dialog.querySelectorAll(focusable)].filter(node=>!node.closest('[hidden]')&&node.getAttribute('aria-hidden')!=='true');
  const first=nodes[0],last=nodes.at(-1),active=doc.activeElement;
  if(!first){event.preventDefault();dialog.focus();}
  else if(event.shiftKey&&(active===first||!dialog.contains(active))){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&(active===last||!dialog.contains(active))){event.preventDefault();first.focus();}
 }
 function keepFocus(event){if(overlay&&!dialog.contains(event.target))focusFirst();}
 function open(mode='login',options={}){
  if(disposed)return;
  if(overlay){focusFirst();return;}
  context={...options,mode:modes.includes(mode)?mode:'login'};
  previousFocus=doc.activeElement;
  overlay=doc.createElement('div');overlay.className='fh-auth-backdrop';
  overlay.innerHTML=`<section class="fh-auth-dialog" role="dialog" aria-modal="true" aria-label="${L('登录或注册 4Hz','Sign in or register for 4Hz')}" tabindex="-1"><button type="button" class="fh-auth-close" aria-label="${L('关闭','Close')}" title="${L('关闭','Close')}"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button><div class="portal-shell fh-auth-content"></div></section>`;
  dialog=overlay.querySelector('.fh-auth-dialog');
  previousStyle={overflow:doc.body.style.overflow,paddingRight:doc.body.style.paddingRight};
  const view=doc.defaultView,scrollbar=(view?.innerWidth||0)-(doc.documentElement?.clientWidth||0);
  doc.body.style.overflow='hidden';
  if(scrollbar>0)doc.body.style.paddingRight=`${(parseFloat(view?.getComputedStyle(doc.body).paddingRight)||0)+scrollbar}px`;
  // Preserve a dialog or other inert content already present beneath this modal.
  inertNodes=[...doc.body.children].map(node=>[node,node.inert]);
  for(const [node] of inertNodes)node.inert=true;
  doc.body.append(overlay);
  overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
  overlay.querySelector('.fh-auth-close').addEventListener('click',()=>close());
  doc.addEventListener('keydown',keydown,true);
  doc.addEventListener('focusin',keepFocus,true);
  unmount=mount(overlay.querySelector('.fh-auth-content'),{
   authOnly:true,initialAuthMode:context.mode,
   onAuthenticated:async(result,details)=>{
    const completed={...context,...details};
    close('authenticated');
    await onAuthenticated(result,completed);
   }
  });
  focusFirst();
 }
 return {open,close,dispose(){close();disposed=true;},get isOpen(){return Boolean(overlay);}};
}
