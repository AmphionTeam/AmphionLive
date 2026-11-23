const bindings=new WeakMap();

export function bindNavigationMenus(root){
 bindings.get(root)?.();
 const view=root.defaultView||root.ownerDocument?.defaultView||globalThis;
 const removers=[];
 const listen=(node,type,handler)=>{node.addEventListener(type,handler);removers.push(()=>node.removeEventListener(type,handler));};
 const menus=[...root.querySelectorAll('.fh-products,.fh-resources,.fh-mobile-menu')].map(node=>{
  const trigger=node.querySelector('[aria-controls]')||node.querySelector('summary');
  const panelId=trigger?.getAttribute?.('aria-controls');
  const panel=panelId?root.querySelector(`#${panelId}`):null;
  return {
   node,trigger,panel,clicked:false,
   contains:target=>node.contains(target)||!!panel?.contains(target),
   isOpen:()=>panel?!panel.hidden:node.open,
   setOpen:open=>{if(panel){panel.hidden=!open;trigger.setAttribute('aria-expanded',String(open));}else node.open=open;}
  };
 });
 const close=menu=>{menu.clicked=false;menu.setOpen(false);};
 const open=menu=>{menus.filter(other=>other!==menu).forEach(close);menu.setOpen(true);};

 for(const menu of menus){
  const {node,trigger,panel}=menu;
  if(panel){
   listen(node,'pointerenter',event=>{
    if(event.pointerType==='touch'||view.matchMedia?.('(max-width: 800px)')?.matches)return;
    open(menu);
   });
   listen(node,'pointerleave',event=>{
    if(event.pointerType==='touch'||menu.clicked||menu.contains(event.relatedTarget))return;
    const active=root.activeElement||root.ownerDocument?.activeElement;
    if(!menu.contains(active))close(menu);
   });
   listen(node,'focusin',()=>open(menu));
   listen(trigger,'keydown',event=>{
    if(event.key!=='ArrowDown')return;
    event.preventDefault();open(menu);
    panel.querySelector('a[href]')?.focus();
   });
  }else{
   // Keep the summary's name and state in step with the panel for screen readers.
   const sync=()=>{if(!trigger?.dataset?.closeLabel)return;const isOpen=menu.isOpen();trigger.setAttribute('aria-expanded',String(isOpen));trigger.setAttribute('aria-label',isOpen?trigger.dataset.closeLabel:trigger.dataset.openLabel);};
   sync();
   listen(node,'toggle',()=>{if(menu.isOpen())menus.filter(other=>other!==menu).forEach(close);sync();});
  }
  listen(node,'click',event=>{
   const link=event.target.closest?.('a[href]');
   if(link){close(menu);return;}
   if(!panel||!(event.target===trigger||trigger.contains?.(event.target)))return;
   event.preventDefault();
   if(menu.clicked)close(menu);
   else{open(menu);menu.clicked=true;}
  });
  listen(node,'focusout',event=>{if(!menu.contains(event.relatedTarget))close(menu);});
 }

 const compact=view.matchMedia?.('(max-width: 800px)');
 if(compact?.addEventListener)listen(compact,'change',event=>{if(event.matches)menus.filter(menu=>menu.panel).forEach(close);});
 listen(root,'pointerdown',event=>{menus.filter(menu=>!menu.contains(event.target)).forEach(close);});
 listen(root,'keydown',event=>{
  if(event.key!=='Escape')return;
  const focused=menus.find(menu=>menu.isOpen()&&menu.contains(event.target));
  menus.filter(menu=>menu.isOpen()).forEach(close);
  focused?.trigger.focus({preventScroll:true});
 });

 const cleanup=()=>{
  menus.forEach(close);
  removers.forEach(remove=>remove());
  if(bindings.get(root)===cleanup)bindings.delete(root);
 };
 bindings.set(root,cleanup);
 return cleanup;
}
