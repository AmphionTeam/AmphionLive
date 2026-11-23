// Accessible confirmation shared by in-page destructive actions: a native modal
// dialog with focus on the safe choice, Esc to cancel and focus returned afterwards.
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function confirmAction({title,message,confirmLabel,cancelLabel,returnFocus=()=>null,doc=document}){
 return new Promise(resolve=>{
  const dialog=doc.createElement('dialog');
  dialog.className='portal-confirm';
  dialog.setAttribute('aria-labelledby','pg-confirm-title');
  dialog.setAttribute('aria-describedby','pg-confirm-message');
  dialog.innerHTML=`<h2 id="pg-confirm-title">${escape(title)}</h2><p id="pg-confirm-message">${escape(message)}</p><div class="portal-actions"><button type="button" data-confirm-cancel>${escape(cancelLabel)}</button><button type="button" class="portal-danger" data-confirm-ok>${escape(confirmLabel)}</button></div>`;
  let settled=false;
  const finish=ok=>{
   if(settled)return;settled=true;
   if(dialog.open)dialog.close();
   dialog.remove();
   resolve(ok);
   if(!ok)queueMicrotask(()=>returnFocus()?.focus?.());
  };
  dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
  dialog.querySelector('[data-confirm-cancel]').addEventListener('click',()=>finish(false));
  dialog.querySelector('[data-confirm-ok]').addEventListener('click',()=>finish(true));
  doc.body.append(dialog);
  try{dialog.showModal();}catch{dialog.setAttribute('open','');}
  dialog.querySelector('[data-confirm-cancel]').focus();
 });
}
