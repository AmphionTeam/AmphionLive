import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('hidden iframe reaches readiness even when animation/resize callbacks never run',()=>{
 const source=readFileSync(new URL('../harness/hosts/public-web/app.js',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('function observeEmbeddedSize()'),source.indexOf('// ---------------------------------------------------------------- views'));
 let height=0,tick,cleared=false;const sent=[];
 const parent={postMessage:m=>sent.push(m)};
 runInNewContext(block+'\nobserveEmbeddedSize();',{
  document:{querySelector:()=>({getBoundingClientRect:()=>({height})}),addEventListener(){}},
  window:{parent,addEventListener(){}},ResizeObserver:class{observe(){}},
  setInterval:fn=>{tick=fn;return 7},clearInterval:id=>{assert.equal(id,7);cleared=true},setTimeout:()=>{},requestAnimationFrame:()=>{}
 });
 assert.equal(sent.length,0);height=741;tick();
 assert.equal(sent[0].type,'fourhz-live:resize');assert.equal(sent[0].height,741);assert.equal(cleared,true);
});
