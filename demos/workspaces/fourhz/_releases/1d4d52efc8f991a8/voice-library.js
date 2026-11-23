import {getLocale} from './i18n.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const button=(label,action,extra='')=>`<button type="button" data-pg="${action}" ${extra}>${label}</button>`;
const scopeName=value=>value==='api_key'?L('仅当前 API Key 可用','Current API key'):L('此账户可用','Available to this account');

export function voiceLibrary({voices,total,offset,query,scope,loading,error,confirmDelete,detail}){
 const filtered=!!(query||scope),empty=!voices.length&&!filtered&&!offset;
 if(empty&&loading)return `<div class="pg-library-empty"><p role="status">${L('正在读取声纹…','Loading your voiceprints…')}</p></div>`;
 if(empty&&error)return `<div class="pg-library-empty"><p>${L('声纹暂时无法读取，请重试。','Your voiceprints could not be loaded. Please try again.')}</p>${button(L('重新加载','Try again'),'voices-refresh')}</div>`;
 if(empty)return `<section class="pg-library-empty"><h2>${L('添加你的第一个声纹','Add your first voiceprint')}</h2><p>${L('录制约 12 秒，让转写认出你的声音。之后可直接选用。','Record for about 12 seconds so transcription can recognize your voice. Then use it whenever you need.')}</p><div class="pg-actions">${button(L('录制声纹','Record a voiceprint'),'new-voice','class="primary pg-record"')}${button(L('使用已有音频','Use existing audio'),'upload-voice','class="quiet"')}</div></section>`;
 return `<section class="pg-library" aria-label="${L('我的声纹','My voiceprints')}">
  <header class="pg-library-heading"><div><h2>${L('我的声纹','My voiceprints')} <span>${total}</span></h2><p>${L('选一个声音，开始转写。','Choose a voice and start transcribing.')}</p></div>${button(L('录制新声纹','Record a new voice'),'new-voice','class="primary"')}</header>
  ${total>5||filtered||offset?`<form data-pg-form="search" class="pg-library-search"><input type="search" data-input="query" value="${escape(query)}" placeholder="${L('搜索名称或 ID','Search name or ID')}" aria-label="${L('搜索声纹名称或 ID','Search voiceprint name or ID')}"><select data-input="filter-scope" aria-label="${L('归属范围','Scope')}"><option value="">${L('全部声纹','All voiceprints')}</option><option value="user" ${scope==='user'?'selected':''}>${L('账户声纹','Account voiceprints')}</option><option value="api_key" ${scope==='api_key'?'selected':''}>${L('当前 API Key','Current API key')}</option></select>${filtered?button(L('清除筛选','Clear filters'),'clear-voice-search','class="quiet"'):''}</form>`:''}
  ${loading?`<p class="pg-library-status" role="status">${L('正在更新…','Updating…')}</p>`:''}
  <ul class="pg-voice-list">${voices.map(voice=>{
   const id=voice.enrollment_id||voice.id,name=voice.name||L('未命名声纹','Untitled voice'),selectedDetail=detail&&(detail.enrollment_id||detail.id)===id;
   return `<li><div class="pg-voice-row"><div><h3>${escape(name)}</h3><p>${scopeName(voice.scope)}</p></div><div class="pg-voice-row-actions">${button(L('使用','Use voice'),'use-target',`data-id="${escape(id)}" aria-label="${escape(L('使用 ','Use ')+name)}"`)}<details class="pg-voice-more" ${confirmDelete===id||selectedDetail?'open':''}><summary>${L('更多','More')}</summary><div>${button(L('用于说话人贴名','Use for speaker labels'),'use-candidate',`data-id="${escape(id)}"`)}${button(L('查看详情','View details'),'voice-detail',`data-id="${escape(id)}"`)}${button(L('删除','Delete'),'delete-voice',`data-id="${escape(id)}"`)}</div></details></div></div>
   ${confirmDelete===id?`<div class="pg-voice-confirm" role="group" aria-label="${L('删除声纹','Delete voiceprint')}"><p>${L('删除后无法恢复，使用此声纹的应用也会受到影响。','This cannot be undone and will affect apps using this voiceprint.')}</p><div class="pg-actions">${button(L('删除声纹','Delete voiceprint'),'confirm-delete')}${button(L('保留','Keep voiceprint'),'dismiss-delete','class="quiet"')}</div></div>`:''}
   ${selectedDetail?`<div class="pg-voice-detail"><dl><dt>${L('声纹 ID','Voiceprint ID')}</dt><dd>${escape(id)}</dd><dt>${L('归属范围','Scope')}</dt><dd>${scopeName(detail.scope||voice.scope)}</dd></dl>${button(L('收起详情','Hide details'),'dismiss-voice-detail','class="quiet"')}</div>`:''}</li>`;
  }).join('')}</ul>
  ${!voices.length?`<p class="pg-library-no-match">${L('没有找到匹配的声纹。','No matching voiceprints.')}</p>`:''}
  ${total>20||offset?`<nav class="pg-voice-pagination" aria-label="${L('声纹分页','Voiceprint pages')}">${button(L('上一页','Previous'),'voice-prev',offset===0?'disabled':'')}<span>${total?offset+1:0}–${Math.min(offset+voices.length,total)} / ${total}</span>${button(L('下一页','Next'),'voice-next',offset+20>=total?'disabled':'')}</nav>`:''}
 </section>`;
}
