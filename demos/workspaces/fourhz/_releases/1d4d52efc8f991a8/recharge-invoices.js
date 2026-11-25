import {formatMoney} from './site-currency.js';
import {getLocale} from './i18n.js';
const L=(a,b)=>getLocale()==='zh-CN'?a:b;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const invoiceDownloadName=(number,id)=>'FourHz-发票-'+String(number||id||'未编号').replace(/[\\/<>:"|?*\x00-\x1f\x7f]/g,'_').slice(0,100)+'.pdf';
export const invoiceProcessingNotice=()=>L('提交后将在7个工作日内处理，开票完成后将通过邮件通知您','Your request will be processed within 7 business days of submission. You will be notified by email when the invoice is issued.');
export const eligibleRecharge=(r,currency)=>r.status==='completed'&&['alipay','wechat'].includes(r.method)&&(r.currency||currency)==='CNY'&&Number.isSafeInteger(Number(r.id))&&Number(r.id)>0;
export function invoiceFor(invoices,id){const rows=invoices.filter(r=>String(r.recharge_id)===String(id));return rows.find(r=>r.status!=='rejected')||rows[0];}
export function invoiceCell(r,domestic,invoices=[],currency){
 if(!domestic)return '';
 if(!eligibleRecharge(r,currency))return '—';
 const invoice=invoiceFor(invoices,r.id);
 const status=invoice?esc(({submitted:L('已提交','Submitted'),processing:L('处理中','Processing'),pending:L('申请处理中','Pending'),issued:L('已开票','Issued'),rejected:L('已拒绝','Rejected'),approved:L('已审核','Approved')})[invoice.status]||invoice.status):'';
 if(invoice?.status==='issued'){
 const id=invoice.id??invoice.request_id;
 return status+(id!=null?` <button data-invoice-download="${esc(id)}" data-invoice-number="${esc(invoice.invoice_number)}">${L('下载发票','Download invoice')}</button><span data-invoice-notice role="status" class="portal-invoice-notice"></span>`:'');
 }
 if(invoice&&['submitted','processing','pending','approved'].includes(invoice.status))return status+`<span role="status" class="portal-invoice-notice">${invoiceProcessingNotice()}</span>`;
 return status+(invoice&&invoice.status!=='rejected'?'':` <button data-recharge-invoice="${esc(r.id)}">${L('申请发票','Request invoice')}</button><span data-invoice-notice role="status" class="portal-invoice-notice"></span>`);
}
export function bindRechargeInvoices(root,{req,rows,domestic,known,currency,reload,state}){
 if(!domestic)return;
 root.querySelectorAll('[data-invoice-download]').forEach(button=>button.onclick=async()=>{
 if(button.disabled)return;
 button.disabled=true;
 const notice=button.parentElement.querySelector('[data-invoice-notice]');
 if(notice)notice.textContent='';
 try{
 const blob=await req('/user/billing/invoices/'+encodeURIComponent(button.dataset.invoiceDownload)+'/download',{binary:true});
 const url=URL.createObjectURL(blob);
 try{const a=document.createElement('a');a.href=url;a.download=invoiceDownloadName(button.dataset.invoiceNumber,button.dataset.invoiceDownload);a.click();}
 finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
 }catch(e){if(notice)notice.textContent=e.message||L('下载失败，请重试','Download failed. Please retry.');}
 finally{button.disabled=false;}
 });
 root.querySelectorAll('[data-recharge-invoice]').forEach(button=>button.onclick=async()=>{
 if(state.busy||state.submitting)return;state.busy=true;button.disabled=true;
 const showNotice=message=>{const target=button.parentElement.querySelector('[data-invoice-notice]');if(target)target.textContent=message;};
 showNotice('');
 try{
 const row=rows.find(r=>String(r.id)===button.dataset.rechargeInvoice);
 if(!row||!eligibleRecharge(row,currency))return;
 // Portal derives enabled from region (cn); domestic invoicing has no feature switch.
 const config=await req('/user/billing/invoice-config');
 if(config.enabled!==true){showNotice('该功能暂未启用，敬请期待');return;}
 const invoices=await req('/user/billing/invoices');
 const existing=invoiceFor(invoices,row.id);
 if(existing&&existing.status!=='rejected'){await reload();return;}
 root.querySelector('[data-invoice-form]')?.remove();
 const form=document.createElement('form');form.dataset.invoiceForm='';form.className='portal-card';
 form.innerHTML=`<h2>${L('申请发票','Request invoice')}</h2><p class="portal-invoice-guidance">${invoiceProcessingNotice()}</p><label>${L('金额（全额）','Amount (full payment)')}<input readonly value="${esc(formatMoney(row.amount,row.currency||currency))}"></label><label>${L('公司抬头','Company name')}<input name="name" required maxlength="200"></label><label>${L('税号','Tax ID')}<input name="tax_id" required maxlength="64"></label><p data-invoice-error role="status"></p><button type="submit">${L('提交申请','Submit request')}</button> <button type="button" data-cancel>${L('取消','Cancel')}</button>`;
 button.closest('section').append(form);
 form.querySelector('[data-cancel]').onclick=()=>{if(!state.submitting)form.remove();};
 form.onsubmit=async event=>{
 event.preventDefault();if(state.submitting)return;
 const fields=new FormData(form),title={name:String(fields.get('name')).trim(),tax_id:String(fields.get('tax_id')).trim()};
 if(!title.name||!title.tax_id||title.tax_id.length>64)return;
 const payload={recharge_id:Number(row.id),title},key=JSON.stringify(payload);
 if(state.key!==key){state.key=key;state.requestId=crypto.randomUUID();}
 state.submitting=true;form.querySelectorAll('button,input').forEach(el=>el.disabled=true);
 let submitted=false;
 try{
 await req('/user/billing/invoices',{method:'POST',body:{request_id:state.requestId,...payload}});submitted=true;
 known.push({recharge_id:Number(row.id),status:'submitted',request_id:state.requestId});
 form.remove();showNotice(L('申请已提交。','Request submitted. ')+invoiceProcessingNotice());button.disabled=true;state.key=null;state.requestId=null;await reload();
 }catch(e){const message=e.message||L('申请失败，请重试','Request failed. Please retry.');if(submitted)showNotice(L('申请已提交。','Request submitted. ')+invoiceProcessingNotice()+' '+message);else form.querySelector('[data-invoice-error]').textContent=message;}finally{state.submitting=false;if(!submitted)form.querySelectorAll('button,input').forEach(el=>el.disabled=false);}
 };
 form.querySelector('[name="name"]').focus();
 }catch(e){showNotice(e.message||L('暂时无法申请，请重试','Unable to request an invoice. Please retry.'));}finally{state.busy=false;button.disabled=false;}
 });
}
