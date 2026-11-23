import {portalBase} from './portal-api.js';
const prefix='fourhz.checkout.';
const key=userId=>prefix+encodeURIComponent(portalBase)+'.'+encodeURIComponent(String(userId));
export function restoreCheckout(userId){try{const p=JSON.parse(sessionStorage.getItem(key(userId))||'null');return p&&/^\d+$/.test(String(p.recharge_id))&&p.user_id===String(userId)?p:null;}catch{return null;}}
export function saveCheckout(userId,payment){const p={...payment,user_id:String(userId)};try{sessionStorage.setItem(key(userId),JSON.stringify(p));}catch{}return p;}
export function clearCheckout(userId){try{sessionStorage.removeItem(key(userId));}catch{}}
export function checkoutURL(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}}
export function isPayPalReturn(payment,href){try{const current=new URL(href),approval=new URL(payment.payment_url);return payment.method==='paypal'&&!!current.searchParams.get('token')&&current.searchParams.get('token')===approval.searchParams.get('token');}catch{return false;}}
export function checkoutStatus(status){return ({completed:['已到账','Added to balance'],pending:['等待付款或支付确认','Awaiting payment confirmation'],expired:['订单已过期','Order expired'],failed:['支付未完成','Payment unsuccessful'],cancelled:['支付已取消','Payment cancelled']})[status]||['正在确认支付状态','Checking payment status'];}
export function normalizeAmount(value){
 const s=String(value??'').trim();if(!/^\d{1,5}(\.\d{1,2})?$/.test(s))return null;
 const [whole,fraction='']=s.split('.'),cents=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 return cents>=1&&cents<=5000000?(cents/100).toFixed(2):null;
}
