import {voiceWorld} from './voice-world.js';
import {routeLocation,browserRoute} from './path-navigation.js';
import {getLocale} from './i18n.js';
import {productFor} from './product-catalog.js';
import {introductionFor} from './product-introductions.js';
import {siteFilingMarkup} from './site-filing.js';

const text=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const syntaxToken=/#[^\n]*|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:true|false|null|undefined|const|let|var|import|from|await|async|return|if|else|for|while|new|class|try|catch|throw|function|curl|GET|POST|PUT|DELETE|PATCH|WebSocket|Begin|Turn|Termination|Error)\b|\b\d+(?:\.\d+)?\b/g;
function highlightSource(source){
 let cursor=0,html='';
 for(const match of source.matchAll(syntaxToken)){
  html+=esc(source.slice(cursor,match.index));
  const token=match[0];
  const quoted=token.startsWith('"')||token.startsWith("'")||token.startsWith('`');
  const property=quoted&&/^\s*:/.test(source.slice(match.index+token.length));
  const cls=token.startsWith('#')||token.startsWith('//')?'tok-comment':property?'tok-property':quoted?'tok-string':/^\d/.test(token)?'tok-number':'tok-keyword';
  html+=`<span class="${cls}">${esc(token)}</span>`;
  cursor=(match.index??0)+token.length;
 }
 return html+esc(source.slice(cursor));
}
import {groups,entries,aliases,contentKey} from './docs/catalog.js';
const href=id=>`#/docs/${id}`;
const isDocument=id=>entries.some(entry=>entry[0]===id);
let contentPromise;
function loadContent(){return contentPromise ||= fetch(new URL('./docs/content.json',import.meta.url)).then(r=>{if(!r.ok)throw Error('docs unavailable');return r.json();}).catch(error=>{contentPromise=null;throw error;});}
function currentTopic(){const raw=routeLocation.hash.slice(2).split('/')[1]?.split('?')[0]||'start';return aliases[raw]||raw;}
function title(item){return text(item[1],item[2]);}
function searchTitle(item){const group=groups.find(group=>group[2].some(entry=>entry[0]===item[0]));return group?`${text(group[0],group[1])} · ${title(item)}`:title(item);}
function navLink(item,current){return `<a href="${href(item[0])}" ${item[0]===current?'aria-current="page"':''}>${esc(title(item))}</a>`;}
const productNav=(product,id,suffix)=>({product,id,suffix});
const sidebarSections=[
 {zh:'语音识别',en:'Speech recognition',items:[
  productNav('standard','asr_standard_realtime'),
  productNav('target','asr_target_realtime'),
  productNav('diarization','asr_diarization_realtime'),
  productNav('voices','speaker_management')
 ]},
 {product:'emotion',items:[
  productNav('emotion','e2v',['情绪标签','Labels']),
  productNav('emotion','emotion_sync',['情绪描述','Descriptions'])
 ]},
 {product:'detect',items:[productNav('detect','deepfake')]}
];
function productName(id){return text(...(id==='detect'?introductionFor(id):productFor(id)).title);}
function sidebarNavigation(current){
 return sidebarSections.map(section=>`<section class="dc-nav-section"><h2>${section.product?productName(section.product):text(section.zh,section.en)}</h2><div class="dc-nav-items">${section.items.map(item=>{
  const active=item.id===current||(item.id==='asr_standard_realtime'&&(current.startsWith('asr_standard_')||current==='asr_hotword_pools'))||(item.id==='asr_target_realtime'&&current.startsWith('asr_target_'))||(item.id==='asr_diarization_realtime'&&current.startsWith('asr_diarization_'))||(item.id==='e2v'&&['e2v','e2v_prerecorded'].includes(current))||(item.id==='emotion_sync'&&['emotion_nonstreaming','emotion_sync'].includes(current));
  return `<a class="dc-nav-parent" href="${href(item.id)}" ${active?'aria-current="page"':''}>${item.suffix?text(...item.suffix):productName(item.product)}</a>`;
 }).join('')}</div></section>`).join('');
}
function productDescription(id){return text(...(id==='detect'?introductionFor(id):productFor(id)).description);}
function gettingStartedPage(){
 const apis=[
  ['asr_standard_sync',productName('standard'),productDescription('standard')],
  ['asr_target_realtime',productName('target'),productDescription('target')],
  ['asr_diarization_sync',productName('diarization'),productDescription('diarization')],
  ['e2v',`${productName('emotion')} · ${text('情绪标签','Labels')}`,text('分析语音中的情绪，返回结构化情绪标签。','Analyze sentiment in speech and return structured emotion labels.')],
  ['emotion_sync',`${productName('emotion')} · ${text('情绪描述','Descriptions')}`,text('用自然语言描述语音中的情绪和语气。','Describe the emotion and tone of speech in natural language.')],
  ['deepfake',productName('detect'),productDescription('detect')]
 ];
 return `<section class="fh-start-guide"><p class="fh-kicker">${text('开发者','For developers')}</p><h1>${text('快速开始','Getting started')}</h1><p class="fh-start-lead">${text('从你的任务出发，按以下步骤发起第一次请求。','Start with your task. Follow these steps to make your first request.')}</p><ol class="fh-start-steps"><li><h2 id="choose-api">${text('选择 API','Choose your API')}</h2><div class="fh-start-options">${apis.map(([id,name,copy])=>`<a href="${href(id)}"><h3>${name}</h3><p>${copy}</p><span>${text('查看 API 和示例','View API &amp; examples')}</span></a>`).join('')}</div></li><li><h2 id="get-api-key">${text('获取 API 密钥','Get your API key')}</h2><p>${text('登录控制台并创建密钥。请在服务端保存长期密钥，不要放入公开的浏览器代码。','Sign in to the console and create a key. Keep long-lived keys on your server, out of public browser code.')}</p><a class="fh-text-link" href="#/console/keys">${text('打开 API 密钥管理','Open API keys')}</a></li><li><h2 id="first-request">${text('发起第一次请求','Make your first request')}</h2><p>${text('打开所选 API 文档，在示例中加入密钥和音频输入并运行请求。对照文档核对返回结果，再调整可选参数。','Open your chosen API reference, add your key and audio input to its example, and run the request. Compare the output with the documented response before adjusting optional parameters.')}</p><a class="fh-text-link" href="${href('asr_standard_sync')}">${text('从语音转写示例开始','Start with a transcription example')}</a></li></ol><p class="fh-start-footer">${text('想先体验模型？','Want to explore the models first? ')}<a href="#/transcribe">${text('开始体验','Try it now')}</a></p></section>`;
}
export function docsCenterPage(){
 const current=currentTopic();
 const filing=siteFilingMarkup();
 return `<div id="docs-center" class="dc-layout"><aside class="dc-sidebar"><details class="dc-navigation" open><summary>${text('文档目录','Documentation')}</summary><label class="dc-search-label" for="docs-search">${text('搜索文档','Search documentation')}</label><input id="docs-search" type="search" placeholder="${text('搜索接口、参数…','Search APIs, parameters…')}" autocomplete="off" aria-controls="docs-search-results"><div id="docs-search-results" role="status" hidden></div><nav class="dc-nav" aria-label="${text('文档目录','Documentation')}"><section class="dc-nav-section dc-start-section"><h2><a class="dc-nav-parent" href="#/docs/start" ${current==='start'?'aria-current="page"':''}>${text('快速开始','Getting started')}</a></h2></section>${sidebarNavigation(current)}</nav></details></aside><article class="dc-article" aria-busy="${current!=='start'}">${current==='start'?gettingStartedPage():`<p role="status">${text('正在载入文档…','Loading documentation…')}</p>`}</article><aside class="dc-toc" aria-label="${text('本页内容','On this page')}"></aside>${filing?`<footer class="dc-filing">${filing}</footer>`:''}</div>`;
}
// The snapshot is static documentation. Legacy Alpine directives are translated,
// never executed, and only a small semantic HTML allowlist is rendered.
function prepare(raw){
 const doc=new DOMParser().parseFromString(raw,'text/html');
 doc.querySelectorAll('[x-show]').forEach(el=>{const expr=el.getAttribute('x-show');if(expr.includes('$store.i18n.lang')&&expr.includes("==='en'")!==(getLocale()!=='zh-CN'))el.remove();});
 doc.querySelectorAll('[x-data]').forEach(group=>{
  const initial=group.getAttribute('x-data').match(/tab:\s*'([^']+)'/)?.[1];if(!initial)return;
  group.dataset.codeTabs='';
  group.querySelectorAll('button').forEach(button=>{const tab=button.getAttribute('@click')?.match(/tab\s*=\s*'([^']+)'/)?.[1];if(tab){button.dataset.codeTab=tab;button.setAttribute('aria-pressed',String(tab===initial));}});
  group.querySelectorAll('[x-show]').forEach(panel=>{const tab=panel.getAttribute('x-show').match(/tab\s*===\s*'([^']+)'/)?.[1];if(tab){panel.dataset.codePanel=tab;panel.hidden=tab!==initial;}});
 });
 doc.querySelectorAll('.doc-facts').forEach(el=>{el.dataset.docFacts='';});
 const allowed=new Set('SECTION DIV SPAN P H1 H2 H3 H4 H5 H6 UL OL LI STRONG EM B I CODE PRE TABLE THEAD TBODY TR TD TH A BR HR DETAILS SUMMARY BUTTON BLOCKQUOTE'.split(' '));
 doc.querySelectorAll('script,style,iframe,object,embed,form,input,img,svg').forEach(el=>el.remove());
 doc.querySelectorAll('a').forEach(a=>{
  const match=(a.getAttribute('@click.prevent')||'').match(/navigate\('([^']+)'(?:\s*,\s*'([^']+)')?\)/);
  const original=a.getAttribute('href')||'';
  if(match){const topic=aliases[match[1]]||match[1];if(isDocument(topic))a.href=href(topic)+(match[2]?`?section=${encodeURIComponent(match[2])}`:'');else a.replaceWith(...a.childNodes);}
  else if(original.startsWith('/docs')){const topic=original.replace(/^\/docs(?:\/api)?\/?/,'').split(/[?#]/)[0]||'asr_realtime';if(isDocument(aliases[topic]||topic))a.href=href(aliases[topic]||topic);else a.replaceWith(...a.childNodes);}
  else if(/^https?:\/\//.test(original)&&new URL(original).pathname.startsWith('/docs/')){const topic=new URL(original).pathname.split('/').filter(Boolean).at(-1);if(isDocument(aliases[topic]||topic))a.href=href(aliases[topic]||topic);else a.replaceWith(...a.childNodes);}
  else if(original.startsWith('/')&&!original.startsWith('//')){a.href='https://fourhz.ai'+original;a.target='_blank';a.rel='noopener noreferrer';}
  else if(!/^(https?:\/\/|#)/.test(original)){a.removeAttribute('href');}
 });
 doc.body.querySelectorAll('*').forEach(el=>{
  if(!allowed.has(el.tagName)){el.replaceWith(...el.childNodes);return;}
  for(const attr of [...el.attributes])if(!['id','href','target','rel','colspan','rowspan','hidden','aria-pressed','data-code-tabs','data-code-tab','data-code-panel','data-doc-facts'].includes(attr.name))el.removeAttribute(attr.name);
 });
 return doc.body.innerHTML;
}
export function mountDocsCenter(root){
 let disposed=false,docs=null;
 if(window.matchMedia('(max-width:800px)').matches)root.querySelector('.dc-navigation').open=false;
 const article=root.querySelector('.dc-article'),toc=root.querySelector('.dc-toc'),search=root.querySelector('#docs-search'),results=root.querySelector('#docs-search-results');
 const controller=new AbortController();
 const transportLabels={realtime:['RTT','实时','Realtime'],prerecorded:['PRE','预录音','Pre-recorded'],sync:['SYNC','同步','Synchronous']};
 const transportTopics={
  asr_standard:{realtime:'asr_standard_realtime',prerecorded:'asr_standard_prerecorded',sync:'asr_standard_sync'},
  asr_target:{realtime:'asr_target_realtime',prerecorded:'asr_target_prerecorded',sync:'asr_target_sync'},
  asr_diarization:{realtime:'asr_diarization_realtime',prerecorded:'asr_diarization_prerecorded',sync:'asr_diarization_sync'},
  emotion_labels:{prerecorded:'e2v_prerecorded',sync:'e2v'},
  tone_description:{prerecorded:'emotion_nonstreaming',sync:'emotion_sync'}
 };
 function transportContext(topic){
  for(const [feature,topics] of Object.entries(transportTopics)){
   const match=Object.entries(topics).find(([,id])=>id===topic);
   if(match)return {feature,transport:match[0],topics};
  }
  return null;
 }
 function updateToc(){
  const headings=[...article.querySelectorAll('h2')].filter(h=>!h.closest('[hidden]'));
  headings.forEach((h,i)=>{if(!h.id)h.id=`doc-section-${i}`;});
  toc.innerHTML=`<h2>${text('本页内容','On this page')}</h2>${headings.map(h=>`<a href="#/docs/${currentTopic()}?section=${encodeURIComponent(h.id)}" data-doc-anchor="${esc(h.id)}">${esc(h.textContent.trim())}</a>`).join('')}${voiceWorld('robot')}`;
 }
 function selectOperation(id){
  article.querySelectorAll('[data-doc-operation]').forEach(button=>{
   const selected=button.dataset.docOperation===id;
   button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
  });
  article.querySelectorAll('[data-doc-operation-panel]').forEach(panel=>{panel.hidden=panel.id!==id;});
  updateToc();
 }
 function mountVoiceprintTabs(){
  const operations=[['create','创建','Create'],['list','查询列表','List'],['info','查询详情','Details'],['delete','删除','Delete']];
  const nav=document.createElement('div');nav.className='dc-operation-tabs';nav.setAttribute('role','tablist');nav.setAttribute('aria-label',text('声纹管理操作','Voiceprint operations'));
  for(const [key,zh,en] of operations){
   const id=`voiceprint-${key}`,panel=article.querySelector(`#${id}`);
   if(!panel)continue;
   const button=document.createElement('button');button.type='button';button.id=`${id}-tab`;button.dataset.docOperation=id;button.textContent=text(zh,en);button.setAttribute('role','tab');button.setAttribute('aria-controls',id);nav.append(button);
   panel.dataset.docOperationPanel='';panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',button.id);
  }
  const header=article.querySelector('#header');
  if(header){const link=header.querySelector('a');if(link)link.closest('p').before(nav);else header.append(nav);}
  else article.prepend(nav);
  const section=new URLSearchParams(routeLocation.hash.split('?')[1]||'').get('section');
  const target=section&&article.querySelector(`[id="${CSS.escape(section)}"]`);
  selectOperation(target?.closest('[data-doc-operation-panel]')?.id||'voiceprint-create');
 }
 function decorate(){
  const topic=currentTopic();
  const transport=transportContext(topic);
  if(transport){
   const links=Object.entries(transport.topics).map(([id,target])=>{
    const label=transportLabels[id];
    return `<a href="${href(target)}" class="${id===transport.transport?'is-active':''}" ${id===transport.transport?'aria-current="page"':''}><strong>${label[0]}</strong><span>${text(label[1],label[2])}</span></a>`;
   }).join('');
   const marker=document.createElement('nav');
   marker.className='dc-transport-marker';
   marker.setAttribute('aria-label',text('传输方式','Transport mode'));
   marker.innerHTML=links;
   const header=article.querySelector('#header');
   const targets=new Set(Object.values(transport.topics).map(id=>href(id)));
   const switchParagraph=header&&[...header.querySelectorAll('p')].find(paragraph=>[...paragraph.querySelectorAll('a')].some(anchor=>targets.has(anchor.getAttribute('href'))));
   if(switchParagraph)switchParagraph.replaceWith(marker);
   else {
    const heading=header?.querySelector('h1');
    const headingContainer=heading?.parentElement;
    if(headingContainer&&headingContainer!==header)headingContainer.after(marker);
    else if(heading)heading.after(marker);
    else article.prepend(marker);
   }
   article.dataset.transport=transport.transport;
  }
  if(topic==='speaker_management')mountVoiceprintTabs();
  updateToc();
  article.querySelectorAll('table').forEach(table=>{if(table.parentElement.classList.contains('dc-table'))return;const wrap=document.createElement('div');wrap.className='dc-table';table.replaceWith(wrap);wrap.append(table);});
  article.querySelectorAll('pre').forEach(pre=>{const code=pre.querySelector('code');if(code){code.innerHTML=highlightSource(code.textContent);code.classList.add('dc-syntax');}const wrap=document.createElement('div');wrap.className='dc-code';pre.replaceWith(wrap);wrap.append(pre);const button=document.createElement('button');button.type='button';button.dataset.copyCode='';button.textContent=text('复制','Copy');button.setAttribute('aria-label',text('复制代码','Copy code'));wrap.prepend(button);});
  article.setAttribute('aria-busy','false');
  const section=new URLSearchParams(routeLocation.hash.split('?')[1]||'').get('section');
  if(section)requestAnimationFrame(()=>{if(!disposed)article.querySelector(`[id="${CSS.escape(section)}"]`)?.scrollIntoView({block:'start'});});
 }
 function runSearch(){
  const query=search.value.trim().toLowerCase();results.hidden=!query;root.querySelector('.dc-nav').hidden=Boolean(query);if(!query)return;
  const hits=entries.filter(e=>(searchTitle(e)+' '+e[1]+' '+e[2]+' '+(docs?.[contentKey(e[0])]||'').replace(/<[^>]*>/g,' ')).toLowerCase().includes(query));
  results.innerHTML=hits.length?hits.map(e=>navLink([e[0],searchTitle(e),searchTitle(e)],currentTopic())).join(''):`<p>${text('没有匹配的文档','No matching documents')}</p>`;
 }
 search.addEventListener('input',runSearch,{signal:controller.signal});
 root.addEventListener('click',async event=>{
  const operation=event.target.closest('[data-doc-operation]');
  if(operation){selectOperation(operation.dataset.docOperation);history.replaceState(null,'',browserRoute(`${href(currentTopic())}?section=${operation.dataset.docOperation}`,location.search));return;}
  const anchor=event.target.closest('[data-doc-anchor]');
  if(anchor){event.preventDefault();const id=anchor.dataset.docAnchor;article.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({block:'start',behavior:'smooth'});history.replaceState(null,'',browserRoute(new URL(anchor.href).hash,location.search));return;}
  const tab=event.target.closest('[data-code-tab]');
  if(tab){const group=tab.closest('[data-code-tabs]');group.querySelectorAll('[data-code-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b===tab)));group.querySelectorAll('[data-code-panel]').forEach(p=>p.hidden=p.dataset.codePanel!==tab.dataset.codeTab);return;}
  const copy=event.target.closest('[data-copy-code]');
  if(copy){try{await navigator.clipboard.writeText(copy.parentElement.querySelector('pre').textContent);copy.textContent=text('已复制','Copied');}catch{copy.textContent=text('请选择代码后复制','Select and copy the code');}}
 },{signal:controller.signal});
 root.addEventListener('keydown',event=>{
  const tab=event.target.closest('[data-doc-operation]');if(!tab)return;
  const tabs=[...tab.parentElement.querySelectorAll('[data-doc-operation]')];
  const index=tabs.indexOf(tab);
  const next=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:-1;
  if(next<0)return;event.preventDefault();tabs[next].click();tabs[next].focus();
 },{signal:controller.signal});
 const current=currentTopic();
 if(current==='start')decorate();

 loadContent().then(data=>{
  if(disposed)return;docs=data;
   if(current!=='start')article.innerHTML=data[contentKey(current)]?prepare(data[contentKey(current)]):`<h1>${text('未找到文档','Document not found')}</h1><p><a href="#/docs">${text('返回实时转写文档','Return to realtime transcription')}</a></p>`;
   if(current!=='start')decorate();
  runSearch();
 }).catch(()=>{if(disposed||current==='start')return;article.setAttribute('aria-busy','false');article.innerHTML=`<h1>${text('文档暂时无法载入','Documentation could not be loaded')}</h1><p>${text('请刷新页面重试。','Refresh the page to retry.')}</p>`;});
 return ()=>{disposed=true;controller.abort();};
}
