import {routeLocation} from './path-navigation.js';
import {getLocale} from './i18n.js';
import {productIntroductions,introductionFromHash,neighboringIntroduction,rememberProductDirection} from './product-introductions.js';

const mounted=new WeakMap();
const pendingKeyboardFocus=new WeakMap();
const focusWindowMs=1000;

// Keep the controls outside the moving introduction and its transition clone.
export function mountProductPageControls(root,{productId=root.dataset?.productPage,navigate}={}){
 const doc=root.ownerDocument,view=doc.defaultView;
 mounted.get(doc)?.();
 const pending=pendingKeyboardFocus.get(doc);
 pendingKeyboardFocus.delete(doc);
 const index=productIntroductions.findIndex(product=>product.id===productId);
 if(index<0||!doc.body)return ()=>{};
 const zh=getLocale()==='zh-CN',current=productIntroductions[index];
 const title=product=>product.title[zh?0:1];
 const go=navigate||((href)=>{(view===globalThis.window?routeLocation:view.location).hash=href;});
 const layer=doc.createElement('nav');
 layer.className='fh-product-page-controls';
 layer.setAttribute('aria-label',zh?'切换产品':'Browse products');
 layer.setAttribute('data-no-product-swipe','');
 const removers=[],buttons=new Map();
 const positionControls=()=>{
  const rect=root.getBoundingClientRect?.(),width=doc.documentElement?.clientWidth||view.innerWidth;
  if(!rect?.width||!width)return;
  // The wide-screen buttons sit just outside the shared content frame.
  layer.style.setProperty('--product-control-left',`${Math.max(16,rect.left-120)}px`);
  layer.style.setProperty('--product-control-right',`${Math.max(16,width-rect.right-120)}px`);
 };
 positionControls();
 view.addEventListener?.('resize',positionControls);
 removers.push(()=>view.removeEventListener?.('resize',positionControls));
 let disposed=false;
 for(const direction of [-1,1]){
  const target=neighboringIntroduction(productId,direction),button=doc.createElement('button');
  const label=target?(zh?`${direction<0?'上':'下'}一个产品：${title(target)}`:`${direction<0?'Previous':'Next'} product: ${title(target)}`):(zh?`已是${direction<0?'第一个':'最后一个'}产品：${title(current)}`:`${direction<0?'First':'Last'} product: ${title(current)}`);
  button.type='button';
  button.className='fh-product-page-control';
  button.dataset.direction=direction<0?'previous':'next';
  button.disabled=!target;
  button.setAttribute('aria-label',label);
  button.title=label;
  button.innerHTML=`<svg viewBox="0 0 40 64" fill="none" shape-rendering="geometricPrecision" aria-hidden="true"><path d="${direction<0?'M29 10 11 32 29 54':'M11 10 29 32 11 54'}" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const click=event=>{
   if(disposed||!target||button.disabled)return;
   pendingKeyboardFocus.delete(doc);
   if(event.detail===0)pendingKeyboardFocus.set(doc,{targetId:target.id,direction,createdAt:Date.now()});
   rememberProductDirection(doc,productId,target.id,direction);
   try{go(target.href);}catch(error){pendingKeyboardFocus.delete(doc);throw error;}
  };
  button.addEventListener('click',click);
  removers.push(()=>button.removeEventListener('click',click));
  buttons.set(direction,button);
  layer.append(button);
 }
 doc.body.append(layer);
 const age=pending?Date.now()-pending.createdAt:Infinity;
 if(pending?.targetId===productId&&age>=0&&age<=focusWindowMs&&introductionFromHash((view===globalThis.window?routeLocation:view.location).hash)?.id===productId){
  const preferred=buttons.get(pending.direction);
  const focusTarget=preferred.disabled?buttons.get(-pending.direction):preferred;
  if(!focusTarget.disabled)focusTarget.focus({preventScroll:true});
 }
 const dispose=()=>{
  if(disposed)return;
  disposed=true;
  removers.forEach(remove=>remove());
  layer.remove();
  const nextFocus=pendingKeyboardFocus.get(doc);
  if(nextFocus&&(Date.now()-nextFocus.createdAt>focusWindowMs||introductionFromHash((view===globalThis.window?routeLocation:view.location).hash)?.id!==nextFocus.targetId))pendingKeyboardFocus.delete(doc);
  if(mounted.get(doc)===dispose)mounted.delete(doc);
 };
 mounted.set(doc,dispose);
 return dispose;
}
