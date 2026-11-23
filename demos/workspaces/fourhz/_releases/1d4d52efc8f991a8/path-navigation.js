export function legacyRoute(pathname,search=''){
 const path=String(pathname||'/').replace(/\/+$/,'')||'/';
 return '#'+path+String(search||'');
}
export function browserRoute(value,currentSearch=''){
 const source=String(value||'').replace(/^#/,'');
 const url=new URL(source.startsWith('/')?source:'/'+source,'https://fourhz.invalid');
 const selectedLanguage=new URLSearchParams(currentSearch).get('lang');
 if(selectedLanguage&&!url.searchParams.has('lang'))url.searchParams.set('lang',selectedLanguage);
 const pathname=url.pathname==='/'?'/':url.pathname.replace(/\/+$/,'')+'/';
 return pathname+url.search;
}
// Keep legacy route consumers compatible while exposing clean browser URLs.
export const routeLocation = {
 get hash(){ return typeof history==='undefined'||typeof location.pathname!=='string'?location.hash:legacyRoute(location.pathname,location.search); },
 set hash(value){
  if(typeof history==='undefined'||typeof location.pathname!=='string'){location.hash=value;return;}
  const url=new URL(browserRoute(value,location.search),location.origin);
  if(url.origin!==location.origin)return;
  history.pushState(null,'',url.pathname+url.search);
  window.dispatchEvent(new Event('hashchange'));
 }
};
if(typeof window!=='undefined'&&typeof history!=='undefined'){
 if(location.hash.startsWith('#/'))history.replaceState(null,'',browserRoute(location.hash,location.search));
 window.addEventListener('popstate',()=>window.dispatchEvent(new Event('hashchange')));
 document.addEventListener('click',event=>{
  const anchor=event.composedPath?.().find(node=>node?.matches?.('a[href]'))||event.target.closest?.('a[href]');
  if(!anchor||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||anchor.download||anchor.target)return;
  const url=new URL(anchor.href,location.href);
  if(url.origin!==location.origin||!url.hash.startsWith('#/'))return;
  event.preventDefault();routeLocation.hash=url.hash;
 });
}
