import {getLocale,formatNumber} from './i18n.js';
import {productFor} from './product-catalog.js';
const L=(a,b)=>getLocale()==='zh-CN'?a:b;
// Keep service labels aligned with the console usage table.
const serviceProducts={asr:'standard',live_asr:'standard',target_asr:'target',speaker_diarization:'diarization',tone_description:'emotion',emotion_labels:'emotion',ser:'emotion',sed:'emotion',emotion:'emotion',e2v:'emotion',enrollment:'voices',voices:'voices'};
 const serviceName=id=>({statement_rounding:L('账单取整调整','Statement rounding adjustment'),statement_credit:L('账单抵扣','Statement credit'),statement_adjustment:L('账单调整','Statement adjustment')})[id]||analysisType(id)||(serviceProducts[id]?L(...productFor(serviceProducts[id]).title):({audio_detection:L('人声鉴伪','Speech authenticity'),addon_translate:L('附加翻译','Translation add-on'),addon_cleanup:L('附加清洗','Cleanup add-on'),addon_emotion:L('附加情感','Emotion add-on'),addon_voiceprint:L('声纹匹配','Voiceprint matching')})[id]||id);
 const analysisType=id=>({tone_description:L('情绪描述','Emotion description'),sec:L('情绪描述','Emotion description'),emotion_sec:L('情绪描述','Emotion description'),emotion_labels:L('情绪标签','Emotion labels'),ser:L('情绪标签','Emotion labels'),emotion_ser:L('情绪标签','Emotion labels'),e2v:L('情绪标签','Emotion labels'),sed:L('语音情感','Speech emotion')})[id];
const present=v=>v!=null&&String(v).trim()!=='';
const numericMicros=v=>present(v)&&/^-?\d+$/.test(String(v))?Number(v)/1e6:null;
function billingMoney(v,c,multiplier=1){
 const n=numericMicros(v);
 if(n===null||!Number.isFinite(n)||!c)return '—';
 try{return esc(formatNumber(n*multiplier,{style:'currency',currency:c,minimumFractionDigits:2,maximumFractionDigits:4}));}catch{return '—';}
}
function billableUsage(row){
 const n=numericMicros(row.quantity_micros);
 if(row.quantity_scope!=='order'||!row.unit)return '—';
 const seconds={second:1,seconds:1,s:1,hour:3600,hours:3600,minute:60,minutes:60,millisecond:0.001,ms:0.001}[row.unit];
 const duration=present(row.audio_duration_ms)?Number(row.audio_duration_ms):NaN;
 if(seconds!=null&&Number.isFinite(duration)&&duration>=0)return esc(`${formatNumber(duration/1000,{maximumFractionDigits:3})} s`);
 if(n===null||!Number.isFinite(n))return '—';
 const unit=seconds!=null?'s':({request:L('次','requests'),character:L('字符','characters'),char:L('字符','characters')})[row.unit]||row.unit;
 return esc(`${formatNumber(n*(seconds??1),{maximumFractionDigits:seconds!=null?1:6})} ${unit}`);
}
function billingUnitPrice(row,currency){
 if(!row.unit)return '—';
 const hourly={second:3600,seconds:3600,s:3600,hour:1,hours:1,minute:60,minutes:60,millisecond:3600000,ms:3600000}[row.unit];
 const price=billingMoney(row.unit_price_micros,currency,hourly??1);
 if(price==='—')return price;
 const unit=hourly!=null?L('小时','hour'):({request:L('次','request'),character:L('字符','character'),char:L('字符','character')})[row.unit]||row.unit;
 return `${price}/${esc(unit)}`;
}
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function amount(v,c){try{const n=BigInt(v||0),s=n<0n?'-':'';const a=n<0n?-n:n;return `${esc(c)} ${s}${a/1000000n}.${String(a%1000000n).padStart(6,'0')}`;}catch{return '—';}}
const modeLabel=m=>({prepaid:L('预付费','Prepaid'),monthly:L('月结','Monthly')})[m]||m;
const statusLabel=v=>({draft:L('草稿','Draft'),open:L('待支付','Open'),issued:L('已出账','Issued'),paid:L('已支付','Paid'),partially_paid:L('部分支付','Partially paid'),overdue:L('已逾期','Overdue'),void:L('已作废','Void'),pending:L('处理中','Pending'),rejected:L('已驳回','Rejected')})[v]||v;
const table=(head,rows)=>`<div class="table-scroll"><table class="portal-table"><thead><tr>${head.map(x=>`<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(x=>`<td>${x}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${head.length}">${L('暂无记录','No records')}</td></tr>`}</tbody></table></div>`;
export async function loadMonthly(req,offset=0){const overview=await req('/user/billing/overview');const statements=await req('/user/billing/statements?offset='+offset+'&limit=20');return {overview,statements};}
export function monthlyPagination(result,kind){
 const offset=Number(result.offset)||0,limit=Number(result.limit)||20,total=Number(result.total)||0;
 return `<nav aria-label="${L('分页','Pagination')}"><span>${L('共','Total')} ${total} ${L('条','records')} · ${Math.floor(offset/limit)+1}</span> <button data-monthly-page="${kind}" data-offset="${Math.max(0,offset-limit)}" ${offset<=0?'disabled':''}>${L('上一页','Previous')}</button> <button data-monthly-page="${kind}" data-offset="${offset+limit}" ${offset+limit>=total?'disabled':''}>${L('下一页','Next')}</button></nav>`;
}
export function monthlyPage(data){if(!data)return `<p role="status">${L('正在加载月结账户…','Loading monthly account…')}</p>`;const {overview:o,statements:s}=data;return `<section class="portal-card"><h2>${L('账户额度','Account balances')}</h2>${table([L('项目','Item'),L('金额','Amount')],[[L('现金余额','Cash balance'),amount(o.cash_balance_micros,o.currency)],[L('授信额度','Credit limit'),amount(o.credit_limit_micros,o.currency)],[L('待结算费用','Receivable'),amount(o.receivable_micros,o.currency)],[L('预占额度','Reserved'),amount(o.reserved_micros,o.currency)],[L('可用授信','Available credit'),amount(o.available_credit_micros,o.currency)]])}<p>${esc(modeLabel(o.mode))} · ${o.overdue?L('存在逾期账单','Overdue statements'):o.active?L('账户有效','Active'):L('账户未启用','Inactive')}</p></section><section class="portal-card"><h2>${L('月结账单','Monthly statements')}</h2>${table([L('账期','Period'),L('状态','Status'),L('金额','Amount'),L('已付','Paid'),L('已抵扣','Credited'),L('未付','Unpaid'),L('到期日','Due'),'CSV'],(s.items||[]).map(r=>[esc(r.period),esc(statusLabel(r.status)),amount(r.amount_micros,r.currency),amount(r.paid_micros,r.currency),amount(r.credited_micros,r.currency),amount((BigInt(r.amount_micros||0)-BigInt(r.paid_micros||0)-BigInt(r.credited_micros||0)).toString(),r.currency),esc(r.due_at || (r.status==='draft'?L('发布后确定','Determined after publication'):'—')),`<button data-monthly-download="/user/billing/statements/${encodeURIComponent(r.id)}?format=csv" data-filename="statement.csv">CSV</button><button data-statement="${esc(r.id)}">${L('明细','Details')}</button>`]))}${monthlyPagination(s,'list')}</section>`;}
export function statementDetails(detail){return `<p>${L('整单用量包含订单跨账期的全部用量；本账期授信消费仅计入当前账期，不能直接用整单用量乘单价核对。','Whole-order quantity includes usage across billing periods; credit charges for this period cover only the current period and cannot be reconciled by multiplying whole-order quantity by unit price.')}</p>`+table([L('订单 ID','Order ID'),L('API Key 名称','API Key name'),L('服务','Service'),L('计费用量','Billable usage'),L('单价','Unit price'),L('完成时间','Completed'),L('金额','Amount')],(detail.entries||[]).map(r=>[esc(r.order_id||'—'),esc(r.api_key_name||'—'),esc(serviceName(r.model)),billableUsage(r),billingUnitPrice(r,detail.statement.currency),esc(r.completed_at),billingMoney(r.amount_micros,detail.statement.currency)]));}
export function bindMonthly(root,req,reload,onError,state={}){
 async function showDetail(id,offset=0){
  const detail=await req('/user/billing/statements/'+encodeURIComponent(id)+'?offset='+offset+'&limit=20');
  let target=root.querySelector('[data-statement-detail]');
  if(!target){target=document.createElement('section');target.className='portal-card';target.dataset.statementDetail='';root.querySelector('.portal-content').append(target);}
  target.innerHTML=`<h2>${L('账单明细','Statement details')}</h2>${statementDetails(detail)}${monthlyPagination(detail,'detail')}`;
  target.querySelectorAll('[data-monthly-page]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{await showDetail(id,Number(button.dataset.offset));}catch(e){onError(e);}finally{button.disabled=false;}});
  target.scrollIntoView({block:'nearest'});
 }
 root.querySelectorAll('[data-statement]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{await showDetail(button.dataset.statement);}catch(e){onError(e);}finally{button.disabled=false;}});
 root.querySelectorAll('[data-monthly-page="list"]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{state.statementOffset=Number(button.dataset.offset);await reload();}catch(e){onError(e);}finally{button.disabled=false;}});

 root.querySelectorAll('[data-monthly-download]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const blob=await req(button.dataset.monthlyDownload,{binary:true});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=button.dataset.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){onError(e);}finally{button.disabled=false;}});
}
