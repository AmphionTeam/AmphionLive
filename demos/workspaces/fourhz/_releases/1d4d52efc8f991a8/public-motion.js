import {mountHomeClosing} from './home-closing.js';
// Public storytelling only. Recorders, results, forms and account pages keep
// their existing interaction logic. Content stays visible without JavaScript.
export function mountPublicMotion(root){
 const disposeClosing=mountHomeClosing(root);
 const toyEvents=new AbortController(),toyTimers=new Map();
 (root?.ownerDocument||root)?.addEventListener('click',event=>{
  const toy=event.target.closest?.('[data-voice-toy]');if(!toy)return;
  clearTimeout(toyTimers.get(toy));toy.classList.add('is-awake');
  toyTimers.set(toy,setTimeout(()=>{toy.classList.remove('is-awake');toyTimers.delete(toy);},1600));
 },{signal:toyEvents.signal});
 const header=root?.ownerDocument?.querySelector('.fh-header'),hero=root?.querySelector('.hc-home-landing')||root?.querySelector('.fh-home-film-hero');
 let headerObserver;
 if(header&&hero){
  const updateHeader=()=>header.classList.toggle('fh-header-hero',hero.getBoundingClientRect().bottom>header.getBoundingClientRect().height);
  updateHeader();
  if(typeof IntersectionObserver==='function'){headerObserver=new IntersectionObserver(updateHeader,{rootMargin:`-${header.getBoundingClientRect().height}px 0px 0px`});headerObserver.observe(hero);}
 }
 const resetHeader=()=>{toyEvents.abort();for(const timer of toyTimers.values())clearTimeout(timer);disposeClosing();headerObserver?.disconnect();header?.classList.remove('fh-header-hero');};
 if(!root||matchMedia('(prefers-reduced-motion: reduce)').matches||typeof IntersectionObserver!=='function')return resetHeader;
 const targets=[...root.querySelectorAll('.fh-build-steps li,.fh-brand-story-copy p,.fp-story-heading,.fp-features>article,.fp-related-card,.fh-section-heading,.fh-product-grid>article,.fp-demonstration,.hc-art,.fh-authenticity-illustration,.fh-authenticity-summary,.fh-authenticity-process li')];
 const observer=new IntersectionObserver(entries=>{
  for(const entry of entries){
   entry.target.classList.toggle('pm-in-view',entry.isIntersecting);
   if(entry.isIntersecting)entry.target.classList.add('pm-revealed');
  }
 },{threshold:.13});
 targets.forEach((node,i)=>{node.classList.add('pm-ready');node.style.setProperty('--pm-delay',`${i%3*75}ms`);observer.observe(node);});
 return ()=>{resetHeader();observer.disconnect();targets.forEach(node=>node.classList.remove('pm-ready','pm-in-view','pm-revealed'));};
}
