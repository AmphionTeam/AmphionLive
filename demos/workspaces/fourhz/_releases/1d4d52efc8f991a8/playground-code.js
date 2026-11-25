import {getLocale} from './i18n.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
let documentation;
export function codeExamplePanel(doc){
 return `<details class="pg-code-example" data-code-example="${doc}"><summary>${L('查看接入代码','View API code')}</summary><div class="pg-code-body home-code-panel"><p>${L('当前接口的基础调用示例，来自开发者文档；不包含本次体验的设置或凭据。','A basic example for this endpoint from the documentation. It does not include your current settings or credentials.')}</p><pre><code data-code-content>${L('正在加载…','Loading…')}</code></pre><button type="button" data-code-copy disabled>${L('复制代码','Copy code')}</button> <a href="#/docs/${doc}">${L('完整 API 文档','Full API documentation')}</a></div></details>`;
}
export async function loadCodeExample(panel){
 if(panel.dataset.loaded)return;
 const output=panel.querySelector('[data-code-content]');
 try{
  documentation ||= fetch(new URL('./docs/content.json',import.meta.url)).then(response=>{if(!response.ok)throw Error('Documentation unavailable');return response.json();}).catch(error=>{documentation=null;throw error;});
  const docs=await documentation;
  const parsed=new DOMParser().parseFromString(docs[panel.dataset.codeExample]||'', 'text/html');
  const example=parsed.querySelector('#example-flow pre code')||parsed.querySelector('pre code');
  if(!example)throw Error('Example unavailable');
  output.textContent=example.textContent;
  panel.dataset.loaded='true';
  const copy=panel.querySelector('[data-code-copy]');copy.disabled=false;
  copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(output.textContent);copy.textContent=L('已复制','Copied');}catch{copy.textContent=L('请选中代码复制','Select the code to copy');}});
 }catch{
  output.textContent=L('暂时无法载入代码，请打开完整 API 文档。','Unable to load the example. Open the full API documentation.');
 }
}
