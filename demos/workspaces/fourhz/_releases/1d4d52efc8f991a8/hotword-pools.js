import {getLocale,localizeError} from './i18n.js';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const path='/v1/asr/hotword-pools';
const wordCount=n=>L(n+' 词',n+' '+(n===1?'word':'words'));
export function poolWords(text){
 const words=[...new Set(String(text).split(/[,，\r\n]/).map(word=>word.trim()).filter(Boolean))];
 if(words.length>1000)throw new Error(L('每个热词池最多 1,000 词。','A pool can contain up to 1,000 words.'));
 if(words.some(word=>[...word].length>64))throw new Error(L('每个热词最多 64 字符。','Each word can contain up to 64 characters.'));
 return words;
}
const emptyDraft=()=>({id:'',name:'',language:'auto',words:'',is_enabled:true});
export class HotwordPools {
 constructor({api,onChange=()=>{},onSelect=()=>{}}){this.api=api;this.onChange=onChange;this.onSelect=onSelect;this.version=0;this.key='';this.pools=[];this.draft=emptyDraft();this.error='';this.loading=false;this.pending=false;this.ready=false;this.deleteId='';}
 setKey(key){this.controller?.abort();this.controller=new AbortController();this.version++;this.readVersion=0;this.key=key||'';this.pools=[];this.loading=false;this.pending=false;this.ready=false;this.error='';this.draft=emptyDraft();this.deleteId='';this.onChange();}
 dispose(){this.setKey('');}
 async load(){
  if(!this.key)return false;
  const version=this.version,read=++this.readVersion,key=this.key,signal=this.controller.signal;
  this.loading=true;this.error='';this.onChange();
  try{
   const pools=[];
   for(let offset=0;;offset+=100){
    const value=await this.api(path,{method:'GET',fields:{limit:100,offset},apiKeyId:key,signal});
    if(version!==this.version||read!==this.readVersion)return false;
    if(!Array.isArray(value?.data))throw new Error('Invalid hotword pool response');
    pools.push(...value.data);if(value.data.length<100)break;
   }
   this.pools=pools;this.ready=true;return true;
  }catch(error){if(version===this.version&&read===this.readVersion&&!signal.aborted)this.error=localizeError(error);return false;}
  finally{if(version===this.version&&read===this.readVersion){this.loading=false;this.onChange();}}
 }
 edit(id){const pool=this.pools.find(pool=>String(pool.id)===String(id));this.draft=pool?{...pool,id:String(pool.id),words:(pool.words||[]).join('\n')}:emptyDraft();this.deleteId='';this.error='';this.onChange();}
 async mutate(action){
  if(this.pending||!this.key)return false;
  const version=this.version,key=this.key,signal=this.controller.signal;this.pending=true;this.error='';this.onChange();
  try{await action({key,signal,version});return version===this.version;}
  catch(error){if(version===this.version&&!signal.aborted)this.error=localizeError(error);return false;}
  finally{if(version===this.version){this.pending=false;this.onChange();}}
 }
 async save(){
  let fields;
  try{fields={name:this.draft.name.trim(),language:this.draft.language.trim()||'auto',words:poolWords(this.draft.words),is_enabled:this.draft.is_enabled};if(!fields.name)throw new Error(L('请输入热词池名称。','Enter a pool name.'));}
  catch(error){this.error=localizeError(error);this.onChange();return false;}
  const id=this.draft.id;
  return this.mutate(async({key,signal,version})=>{
   const saved=await this.api(path+(id?'/'+encodeURIComponent(id):''),{method:id?'PATCH':'POST',fields,apiKeyId:key,signal});
   if(version!==this.version)return;
   if(!saved?.id&&!id)throw new Error('Invalid hotword pool response');
   this.draft={...fields,id:String(saved.id||id),words:fields.words.join('\n')};
   if(fields.is_enabled)this.onSelect(this.draft.id);
   await this.load();
  });
 }
 async remove(id){return this.mutate(async({key,signal,version})=>{
  await this.api(path+'/'+encodeURIComponent(id),{method:'DELETE',apiKeyId:key,signal});
  if(version!==this.version)return;
  this.deleteId='';if(this.draft.id===String(id))this.draft=emptyDraft();await this.load();
 });}
}
export function poolSelect(model,selected,{guest=false}={}){
 const disabled=guest||model.loading||!model.key;
 return `<div class="pg-pool-field"><label for="pg-hotword-pool">${L('热词池（可选）','Hotword pool (optional)')}</label><div class="pg-pool-select"><select id="pg-hotword-pool" data-input="asr-pool" ${disabled?'disabled':''}><option value="">${model.loading?L('正在加载…','Loading…'):L('不使用热词池','No hotword pool')}</option>${model.pools.map(pool=>`<option value="${escape(pool.id)}" ${String(pool.id)===selected?'selected':''} ${pool.is_enabled?'':'disabled'}>${escape(pool.name)} · ${wordCount((pool.words||[]).length)}${pool.is_enabled?'':L(' · 已停用',' · Disabled')}</option>`).join('')}</select><button type="button" data-pg="pools-manage" class="quiet" ${guest||!model.key?'disabled':''}>${L('管理','Manage')}</button></div>${guest?`<small>${L('登录后可创建和使用热词池。','Sign in to create and use hotword pools.')}</small>`:model.error?`<small role="alert">${escape(model.error)} <button type="button" data-pg="pools-refresh">${L('重试','Retry')}</button></small>`:model.ready&&!model.pools.length?`<small>${L('暂无热词池，点击“管理”创建。','No pools yet. Choose Manage to create one.')}</small>`:''}</div>`;
}
export function poolManagerMarkup(model){
 const draft=model.draft,disabled=model.pending?'disabled':'';
 return `<header class="pg-pool-header"><div><p class="fh-kicker">ASR / KEYTERMS</p><h2 id="pg-pool-title">${L('管理热词池','Hotword pools')}</h2><p>${L('保存常用词表，转写时直接选用。','Save a glossary and reuse it in your transcriptions.')}</p></div><button type="button" data-pool="close" class="quiet" aria-label="${L('关闭','Close')}">×</button></header><div class="pg-pool-manager"><section class="pg-pool-library"><header><h3>${L('我的热词池','Your pools')}</h3><button type="button" data-pool="new" ${disabled}>+ ${L('新建','New pool')}</button></header>${model.loading?`<p role="status">${L('正在加载…','Loading…')}</p>`:''}<div class="pg-pool-items">${model.pools.map(pool=>`<button type="button" class="pg-pool-item" data-pool="edit" data-id="${escape(pool.id)}" aria-pressed="${String(pool.id)===draft.id}" ${disabled}><strong>${escape(pool.name)}</strong><span>${wordCount((pool.words||[]).length)} · ${pool.is_enabled?L('已启用','Enabled'):L('已停用','Disabled')}</span></button>`).join('')||(!model.loading?`<p>${L('还没有热词池，先创建一个。','Create your first pool to get started.')}</p>`:'')}</div><button type="button" data-pool="refresh" class="quiet" ${disabled}>${L('刷新列表','Refresh list')}</button></section><form data-pool-form><h3>${draft.id?L('编辑热词池','Edit pool'):L('新建热词池','Create pool')}</h3><label>${L('名称','Name')}<input data-pool-input="name" value="${escape(draft.name)}" required maxlength="120" ${disabled} placeholder="${L('例如：产品名称','e.g. Product names')}"></label><label>${L('语言代码','Language code')}<input data-pool-input="language" value="${escape(draft.language)}" maxlength="16" ${disabled} placeholder="auto, en, zh"></label><label>${L('热词','Words')}<textarea data-pool-input="words" rows="7" ${disabled} placeholder="${L('声纹识别&#10;说话人分离&#10;语音活动检测','Voiceprint recognition&#10;Speaker diarization&#10;Voice activity detection')}">${escape(draft.words)}</textarea></label><p class="pg-hint">${L('每行一个词，也可用逗号分隔。最多 1,000 词，每词最多 64 字符。','One word per line or comma-separated. Up to 1,000 words, 64 characters each.')}</p><label class="pg-pool-enabled"><input type="checkbox" data-pool-input="is_enabled" ${draft.is_enabled?'checked':''} ${disabled}>${L('启用此热词池','Enable this pool')}</label>${model.error?`<p class="pg-message error" role="alert">${escape(model.error)}</p>`:''}<footer>${draft.id?`<button type="button" data-pool="delete" data-id="${escape(draft.id)}" class="quiet" ${disabled}>${L('删除','Delete')}</button>`:''}<button type="submit" class="primary" ${disabled}>${model.pending?L('正在保存…','Saving…'):L('保存热词池','Save pool')}</button></footer>${model.deleteId?`<div class="pg-pool-delete" role="alert"><p>${L('删除后无法恢复，新请求将无法再引用此热词池。','Delete this pool? New requests will no longer be able to reference it.')}</p><button type="button" data-pool="cancel-delete" ${disabled}>${L('取消','Cancel')}</button><button type="button" data-pool="confirm-delete" data-id="${escape(model.deleteId)}" ${disabled}>${L('确认删除','Delete pool')}</button></div>`:''}</form></div>`;
}
export function poolDialog(model,restoreFocus=()=>{}){
 let dialog=null,trigger=null;
 const render=()=>{if(!dialog?.open)return;const active=document.activeElement,field=dialog.contains(active)&&active.dataset.poolInput,start=active?.selectionStart,end=active?.selectionEnd;dialog.innerHTML=poolManagerMarkup(model);if(field){const input=dialog.querySelector(`[data-pool-input="${field}"]`);input?.focus();if(start!=null&&input?.type!=='checkbox')input.setSelectionRange(start,end);}};
 function close(){if(!dialog)return;dialog.close();dialog.remove();dialog=null;if(trigger?.isConnected)trigger.focus();else restoreFocus();}
 function open(button){if(dialog?.open)return;trigger=button;dialog=document.createElement('dialog');dialog.className='pg-pool-dialog';dialog.setAttribute('aria-labelledby','pg-pool-title');dialog.innerHTML=poolManagerMarkup(model);document.body.append(dialog);
  dialog.addEventListener('close',()=>{if(dialog&&!dialog.open){dialog.remove();dialog=null;if(trigger?.isConnected)trigger.focus();else restoreFocus();}});
  dialog.addEventListener('input',event=>{const field=event.target.dataset.poolInput;if(field)model.draft[field]=field==='is_enabled'?event.target.checked:event.target.value;});
  dialog.addEventListener('submit',event=>{event.preventDefault();void model.save();});
  dialog.addEventListener('click',event=>{const button=event.target.closest('[data-pool]');if(!button)return;const {pool:action,id}=button.dataset;if(action==='close'){close();return;}if(model.pending)return;if(action==='new')model.edit('');if(action==='edit')model.edit(id);if(action==='refresh')void model.load();if(action==='delete'){model.deleteId=id;render();}if(action==='cancel-delete'){model.deleteId='';render();}if(action==='confirm-delete')void model.remove(id);});
  dialog.showModal();if(!model.ready&&!model.loading)void model.load();
 }
 return {open,close,render};
}
