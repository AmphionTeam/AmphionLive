import {portalBase} from './portal-api.js';
import {getLocale} from './i18n.js';
import {siteCurrency} from './site-currency.js';
import {publicCostExamples} from './cost-examples.js';
export function formatPublicRate(row){
 const p=row?.price;
 if(!/^[A-Z]{3}$/.test(row?.currency||'')||!/^\d+(?:\.\d{1,6})?$/.test(p?.unit_price||'')||!['second','hour','request','character'].includes(p?.unit))return null;
 const value=Number(p.unit_price)*(p.unit==='second'?3600:1);
 const unit=p.unit==='second'?'hour':p.unit;
 const zh=getLocale()==='zh-CN',currency=({CNY:'¥',USD:'US$'}[row.currency]||row.currency+' ');
 const amount=value.toLocaleString(zh?'zh-CN':'en-US',{maximumFractionDigits:6});
 const unitName=zh?({hour:'小时',request:'次',character:'字符'}[unit]||unit):unit;
 const min=p.minimum_cost&&Number(p.minimum_cost)>0?(zh?`（最低 ${currency}${p.minimum_cost}）`:` (minimum ${currency}${p.minimum_cost})`):'';
 return `${currency}${amount} / ${unitName}${min}`;
}
export function resolvePublicRate(prices, service) {
 const row=prices.find(p=>p.service===service);
 if(!['target_asr','speaker_diarization'].includes(service))return row;
 const base=prices.find(p=>p.service==='live_asr');
 if(!row||!base||row.currency!==base.currency)return null;
 const hourly=p=>{
  if(!['hour','second'].includes(p?.unit)||!/^\d+(?:\.\d{1,6})?$/.test(p.unit_price||''))return null;
  const [whole,fraction='']=p.unit_price.split('.');
  return (BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0')))*(p.unit==='second'?3600n:1n);
 };
 const total=hourly(row.price), basic=hourly(base.price);
 if(total===null||basic===null||total<basic)return null;
 const delta=total-basic;
 return {...row,price:{unit:'hour',unit_price:`${delta/1000000n}.${String(delta%1000000n).padStart(6,'0')}`}};
}
export function mountPublicPricing(root){
 let active=true;
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),10000);
 fetch(`${portalBase}/pricing`,{credentials:'omit',cache:'no-store',signal:controller.signal}).then(async r=>{
  if(!r.ok)throw Error('pricing unavailable');
  const body=await r.json(),data=body.code==='success'?body.data:body;
  if(!Array.isArray(data?.prices))throw Error('invalid pricing');
  if(!active)return;
  const currency=siteCurrency(),prices=data.prices.filter(row=>row.currency===currency);
  for(const el of root.querySelectorAll('[data-public-rate]')){
   const row=resolvePublicRate(prices,el.dataset.publicRate);
   el.textContent=formatPublicRate(row)||(getLocale()==='zh-CN'?'暂无公开报价':'No public rate available');
  }
  const examples=publicCostExamples(prices,currency);
  for(const el of root.querySelectorAll('[data-cost-example]')){
   const row=examples.find(item=>item.id===el.dataset.costExample);
   el.textContent=row?.amount!=null?new Intl.NumberFormat(getLocale(),{style:'currency',currency,maximumFractionDigits:6}).format(Number(row.amount)):(getLocale()==='zh-CN'?'暂无公开报价':'No public rate available');
  }
  for(const el of root.querySelectorAll('[data-cost-rate]')){
   const example=examples.find(item=>item.id===el.dataset.costRate);
   const rate=example?.amount!=null?formatPublicRate(prices.find(row=>row.service===example.service)):null;
   const zh=getLocale()==='zh-CN';
   el.textContent=rate?(example.id==='target'?(zh?'当前完整转写价：':'Current total transcription rate: '):(zh?'当前单价：':'Current rate: '))+rate:(zh?'暂无可用的本站报价':'No rate available for this site');
  }
 }).catch(()=>{if(active)for(const el of root.querySelectorAll('[data-public-rate],[data-cost-example],[data-cost-rate]'))el.textContent=getLocale()==='zh-CN'?'价格暂不可用，请稍后重试':'Rates unavailable. Please try again later.';}).finally(()=>clearTimeout(timer));
 return ()=>{active=false;clearTimeout(timer);controller.abort();};
}
