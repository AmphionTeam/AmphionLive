import {getLocale} from './i18n.js';

// Trial credit is granted in the site's settlement currency (CNY on the domestic site).
export const siteCurrency=(config=globalThis.FOURHZ_CONFIG)=>config?.currency||(config?.region==='cn'?'CNY':'USD');

export function siteTrialCredits(config=globalThis.FOURHZ_CONFIG){
 const domestic=config?.region==='cn'||siteCurrency(config)==='CNY';
 return domestic?{guest:1,registered:3}:{guest:.5,registered:1};
}

export function siteCredit(amount,config){
 return new Intl.NumberFormat(getLocale(),{style:'currency',currency:siteCurrency(config),minimumFractionDigits:0,maximumFractionDigits:2}).format(amount);
}

export const formatMoney=(v,c='USD')=>new Intl.NumberFormat(getLocale(),{style:'currency',currency:c||'USD',...(c==='CNY'?{currencyDisplay:'narrowSymbol'}:{}),minimumFractionDigits:2,maximumFractionDigits:4}).format(Number(v||0));
