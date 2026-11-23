const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

export function languageSwitchMarkup(locales,currentLocale,label,disabled=false){
 const available=locales.filter(locale=>locale.enabled);
 const current=available.find(locale=>locale.tag===currentLocale)||available[0];
 const options=available.map(locale=>`<button type="button" class="fh-language-option" role="option" data-language-option="${escapeHtml(locale.tag)}" aria-selected="${locale.tag===current.tag}" tabindex="-1"><span class="fh-language-flag" aria-hidden="true">${locale.flag||''}</span><span class="fh-language-native-name" lang="${escapeHtml(locale.tag)}">${escapeHtml(locale.nativeName)}</span></button>`).join('');
 return `<div class="fh-language-switch" data-language-switch>
  <select id="interface-language" aria-hidden="true" tabindex="-1" ${disabled?'disabled':''}>${available.map(locale=>`<option value="${escapeHtml(locale.tag)}" ${locale.tag===current.tag?'selected':''}>${escapeHtml(locale.nativeName)}</option>`).join('')}</select>
  <button type="button" class="fh-language-trigger" data-language-trigger aria-label="${escapeHtml(label)}${currentLocale==='zh-CN'?'：':': '}${escapeHtml(current.nativeName)}" aria-haspopup="listbox" aria-controls="fh-language-options" aria-expanded="false" ${disabled?'disabled':''}><span class="fh-language-glyph" aria-hidden="true">文<span>/A</span></span><span class="fh-language-current" lang="${escapeHtml(current.tag)}">${escapeHtml(current.nativeName)}</span><span class="fh-language-chevron" aria-hidden="true"></span></button>
  <div class="fh-language-menu" id="fh-language-options" role="listbox" aria-label="${escapeHtml(label)}" hidden>${options}</div>
 </div>`;
}

export function mountLanguageSwitch(container){
 const root=container.querySelector('[data-language-switch]');
 if(!root)return ()=>{};
 const select=root.querySelector('#interface-language');
 const trigger=root.querySelector('[data-language-trigger]');
 const menu=root.querySelector('.fh-language-menu');
 const options=[...menu.querySelectorAll('[data-language-option]')];
 let focusOutTimer;
 const close=(focus=false)=>{
  menu.hidden=true;
  trigger.setAttribute('aria-expanded','false');
  if(focus)trigger.focus({preventScroll:true});
 };
 const open=()=>{
  if(select.disabled)return;
  menu.hidden=false;
  trigger.setAttribute('aria-expanded','true');
  (options.find(option=>option.dataset.languageOption===select.value)||options[0])?.focus({preventScroll:true});
 };
 const syncDisabled=()=>{
  trigger.disabled=select.disabled;
  if(select.disabled){
   if(!menu.hidden&&root.contains(document.activeElement)){
    (root.parentElement.querySelector('a[href]')||document.querySelector('.fh-header a[href]'))?.focus({preventScroll:true});
   }
   close();
  }
 };
 const onTriggerClick=()=>menu.hidden?open():close(true);
 const onOptionClick=event=>{
  const option=event.target.closest('[data-language-option]');
  if(!option||select.disabled)return;
  if(select.value===option.dataset.languageOption){close(true);return;}
  select.value=option.dataset.languageOption;
  select.dispatchEvent(new Event('change',{bubbles:true}));
  document.querySelector('[data-language-trigger]')?.focus({preventScroll:true});
 };
 const onKeydown=event=>{
  if(event.key==='Escape'&&!menu.hidden){event.preventDefault();close(true);return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  if(menu.hidden){if(document.activeElement===trigger){event.preventDefault();open();}return;}
  event.preventDefault();
  const index=options.indexOf(document.activeElement);
  const next=event.key==='Home'?0:event.key==='End'?options.length-1:event.key==='ArrowDown'?(index+1)%options.length:(index+options.length-1)%options.length;
  options[next]?.focus({preventScroll:true});
 };
 const onFocusOut=()=>{
  clearTimeout(focusOutTimer);
  focusOutTimer=setTimeout(()=>{
   if(!menu.hidden&&(!root.contains(document.activeElement)||document.activeElement===trigger))close();
  },0);
 };
 const onOutside=event=>{if(!root.contains(event.target))close();};
 const observer=new MutationObserver(syncDisabled);
 observer.observe(select,{attributes:true,attributeFilter:['disabled']});
 trigger.addEventListener('click',onTriggerClick);
 menu.addEventListener('click',onOptionClick);
 root.addEventListener('keydown',onKeydown);
 root.addEventListener('focusout',onFocusOut);
 document.addEventListener('pointerdown',onOutside);
 syncDisabled();
 return ()=>{
  clearTimeout(focusOutTimer);
  observer.disconnect();
  trigger.removeEventListener('click',onTriggerClick);
  menu.removeEventListener('click',onOptionClick);
  root.removeEventListener('keydown',onKeydown);
  root.removeEventListener('focusout',onFocusOut);
  document.removeEventListener('pointerdown',onOutside);
 };
}
