import {invoiceCell,bindRechargeInvoices} from './recharge-invoices.js';
import {routeLocation} from './path-navigation.js';
import {loadMonthly,monthlyPage,bindMonthly} from './monthly-billing.js';
import {loadPayPalSDK,eligibleFunding,fundingLabels,mountPayPalButton} from './paypal-checkout.js';
import {restoreCheckout,saveCheckout,clearCheckout,checkoutURL,isPayPalReturn,checkoutStatus,normalizeAmount} from './checkout-state.js';
import {getLocale} from './i18n.js';
import {formatMoney as money,siteCredit,siteCurrency,siteTrialCredits} from './site-currency.js';
import {productFor} from './product-catalog.js';
import {request, setToken, selectKey, getSelectedKey,proxy,restoreSession,invalidatePortalReads} from './portal-api.js';
const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const micros=(v,c='USD')=>new Intl.NumberFormat(getLocale(),{style:'currency',currency:c||'USD',minimumFractionDigits:2,maximumFractionDigits:6}).format(Number(v||0)/1e6);
const date=v=>v?new Date(v).toLocaleString(getLocale()):'—';
const keyNames=(ids,list)=>{const keys=Array.isArray(list)?list:(list?.keys||[]);return (Array.isArray(ids)?ids:(ids!=null?[ids]:[])).map(id=>(keys.find(k=>String(k.id)===String(id))||{}).key_name||('#'+id));};
const button=(s,action,extra='')=>`<button type="button" data-portal="${action}" ${extra}>${s}</button>`;
const input=(name,label,type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" required ${extra}></label>`;
const password=(name='password',label=L('密码','Password'),current=false)=>input(name,label,'password',current?'autocomplete="current-password" maxlength="256"':'autocomplete="new-password" minlength="6" maxlength="32" pattern="(?=.*[A-Za-z])(?=.*[0-9])[^ ]{6,32}"');
const pages=[['overview','概览','Overview'],['usage','用量','Usage'],['billing','账单','Billing'],['monthly','月结账户','Monthly billing'],['keys','API Keys','API Keys'],['voices','声纹管理','Voice references'],['recharge','充值','Credits'],['profile','账户设置','Settings']];
function current(){const [route,sub]=routeLocation.hash.slice(2).split('/');return route==='keys'?'keys':route==='account'?'profile':route==='admin'?'overview':sub?.split('?')[0]||'overview';}
export const isConsoleRoute=route=>['console','account','keys','login','register','reset-password','admin'].includes(route);
function consoleNavigation(hasMonthly=false){const active=current();return `<nav class="portal-nav" aria-label="Console">${pages.filter(([id])=>id!=='monthly'||hasMonthly).map(([id,zh,en])=>`<a href="#/console/${id}" ${active===id?'aria-current="page"':''}>${L(zh,en)}</a>`).join('')}</nav>`;}
function consoleLoadingContent(){return `<div class="portal-heading"><div><p class="fh-kicker">${L('4Hz / 控制台','4Hz / Console')}</p><h1>${L('开发者控制台','Developer console')}</h1></div><div class="portal-actions"><a class="fh-button" href="#/transcribe">${L('在线体验','Playground')} </a></div></div><div class="portal-layout">${consoleNavigation()}<div class="portal-content"><p class="portal-loading" role="status">${L('正在加载账户数据…','Loading account data…')}</p></div></div>`;}
export function consolePage(){return `<section id="portal-root" class="portal-shell portal-pending" aria-busy="true">${consoleLoadingContent()}</section>`;}
export function mountConsole(root,options={}){
 const domestic=globalThis.FOURHZ_CONFIG?.region==='cn';
 const trialCredits=siteTrialCredits();
 let authDraft={},identityDraft={};
 const monthlyState={},invoiceState={};
 let billingOverview=null,billingUserID=null;
 const hasMonthly=()=>billingOverview?.mode==='monthly';
 let paymentChecking=false;
 let rechargeAmount='50',rechargeMethod='',paypalSDK=null,paypalSources=[],paypalLoading=false,paypalFailed=false,closePayPal=()=>{};
 let orderCreation=null;
 const dailyCache=new Map();
 let confirmReturn=null;
 let disposed=false,busy=false,user=null,data={},page=1,days=30,tab='orders',notice='',failed=false,secret='',confirmDelete='',payment=null,timer,expandedOrder='',expandedCoupon='',loginMethod='password',registerIdentity='email',profileModal='';
 const codeDeadlines=new Map();
 const authModes=['login','register','reset-password'];
 const routeMode=routeLocation.hash.slice(2).split('/')[0];
 let authMode=authModes.includes(options.initialAuthMode)?options.initialAuthMode:authModes.includes(routeMode)?routeMode:'login';
 const controller=new AbortController();const alive=()=>!disposed&&root.isConnected;
 const req=(path,options={})=>request(path,{cacheFor:15000,...options,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])});
 const errorMessage=error=>{
  if(getLocale()!=='zh-CN'){
   if(error.code==='login_required')return 'Your session has expired. Please sign in again.';
   if(error.code==='network_error')return 'Network request failed. Check your connection and try again.';
   if(error.code==='service_unavailable')return 'Service temporarily unavailable. Please try again shortly.';
   if(current()==='recharge'&&(error.code==='bad_gateway'||error.status===502))return 'Payment status is temporarily unavailable. Please try again shortly.';
  }
  return error.message;
 };
 const fieldError=error=>{notice=errorMessage(error);failed=true;};
 const banner=()=>notice?`<p class="portal-alert ${failed?'error':''}" role="${failed?'alert':'status'}">${esc(notice)}</p>`:'';
 function table(headers,rows){return `<div class="table-scroll"><table class="portal-table"><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${headers.length}" class="portal-empty">${L('暂无记录','No records yet')}</td></tr>`}</tbody></table></div>`;}
 function pagination(total,size=20){return `<div class="portal-pagination">${button(L('上一页','Previous'),'prev',page<=1?'disabled':'')}<span>${L('第','Page')} ${page} · ${Number(total||0)} ${L('条记录','records')}</span>${button(L('下一页','Next'),'next',page*size>=Number(total||0)?'disabled':'')}</div>`;}
 function range(){return `<label>${L('时间范围','Period')} <select data-period>${[7,30,90].map(n=>`<option value="${n}" ${days===n?'selected':''}>${n} ${L('天','days')}</option>`).join('')}</select></label>`;}
 function auth(){
 const register=authMode==='register',reset=authMode==='reset-password';
 const title=register?L('创建账户','Create account'):reset?L('找回密码','Reset password'):L('欢迎回来','Welcome back');
 const login=authMode==='login',codeLogin=login&&loginMethod==='code';
 const registerByPhone=domestic&&register&&registerIdentity==='phone';
 const identityTabs=domestic&&register?`<div class="portal-identity-tabs" role="group" aria-label="${L('注册方式','Registration method')}"><button type="button" data-portal="register-by-phone" aria-pressed="${registerByPhone}">${L('手机号','Mobile number')}</button><button type="button" data-portal="register-by-email" aria-pressed="${!registerByPhone}">${L('邮箱','Email')}</button></div>`:'';
 const identityLabel=domestic&&login?L('手机号或邮箱','Email or mobile number'):registerByPhone?L('手机号','Mobile number'):L('邮箱','Email');
 const identifier=registerByPhone?input('phone',identityLabel,'tel','autocomplete="tel" inputmode="tel" maxlength="20"'):domestic&&login?input('email',identityLabel,'text','autocomplete="username" maxlength="254"'):input('email',identityLabel,'email','autocomplete="email" maxlength="254"');
 const code=register||reset||codeLogin?`<div class="portal-inline">${input('verification_code',registerByPhone?L('短信验证码','SMS code'):codeLogin&&domestic?L('验证码','Verification code'):L('邮件验证码','Email code'),'text','autocomplete="one-time-code" inputmode="numeric" maxlength="16"')}${button(L('发送验证码','Send code'),'send-code')}</div>`:'';
 const pass=reset||register||!codeLogin?password(reset?'new_password':'password',reset?L('新密码','New password'):L('密码','Password'),login):'';
 return `<div class="portal-auth">${options.authOnly?'<img class="fh-auth-brand" src="/assets/4hz-logo-brand.svg?v=brandblack" alt="4Hz" width="112" height="51">':'<div class="fh-kicker">4Hz / Console</div>'}<h1>${title}</h1>${options.authOnly?'':`<p class="portal-muted">${L('管理语音 API、用量与账单。','Manage speech APIs, usage and billing.')}</p>`}<nav class="portal-tabs" aria-label="${L('账户','Account')}"><a href="#/login" data-auth-mode="login" ${!register&&!reset?'aria-current="page"':''}>${L('登录','Sign in')}</a><a href="#/register" data-auth-mode="register" ${register?'aria-current="page"':''}>${L('注册','Register')}</a></nav>${register&&!options.authOnly?`<p class="pg-guest-notice">${L(`如果你已在此浏览器使用访客体验，完成注册后会保留原账号、声纹和任务，并将剩余额度补足至 ${siteCredit(trialCredits.registered)}。之后可随时登录，继续使用已有体验记录。`,`If you have a guest account in this browser, completing registration keeps the same account, voiceprints and tasks, and tops up remaining credit to ${siteCredit(trialCredits.registered)}. You can then sign in anytime and continue using your trial history.`)}</p>`:''}${banner()}<form data-form="auth" class="portal-card">${identityTabs}${identifier}${code}${register?'<label>'+L('昵称（选填）','Nickname (optional)')+'<input name="nickname" maxlength="100" autocomplete="nickname"></label>':''}${pass}${register||reset?`<p class="portal-muted">${L('6–32 位，包含字母和数字，不含空格。','6–32 characters, including a letter and a number, without spaces.')}</p>${password('confirm',L('确认密码','Confirm password'))}`:''}<div class="portal-actions"><button class="primary">${register?L('注册','Create account'):reset?L('重置密码','Reset password'):codeLogin?L('验证码登录','Sign in with code'):L('登录','Sign in')}</button></div>${reset&&domestic?`<div class="portal-muted portal-phone-reset" role="note"><p>${L('用手机号注册的账号暂不支持在此找回密码。可以先用短信验证码登录；如需设置新密码，请在账户设置中绑定邮箱后，再通过邮箱找回。','Accounts registered with a mobile number cannot reset the password here yet. Sign in with an SMS code; to set a new password, bind an email in account settings and reset it by email.')}</p><button type="button" class="quiet" data-portal="use-sms-login">${L('用短信验证码登录','Sign in with an SMS code')}</button></div>`:''}${login?`<p class="spacer"><button type="button" class="quiet" data-portal="toggle-login-method">${codeLogin?L('使用密码登录','Use password'):L('使用验证码登录','Use verification code')}</button></p><p class="spacer"><a href="#/reset-password" data-auth-mode="reset-password">${L('忘记密码？','Forgot password?')}</a></p>`:''}</form></div>`;
 }
 function stats(s){const currency=s.currency||user?.currency||siteCurrency(),balance=s.balance??user?.balance,amount=v=>v==null?'—':money(v,currency),usage=(calls,cost)=>calls==null||cost==null?'—':`${calls} / ${amount(cost)}`;return `<div class="portal-stats">${[[L('账户余额','Balance'),amount(balance)],[L('今日调用 / 费用','Today / cost'),usage(s.today_calls,s.today_cost)],[L('本月调用 / 费用','Month / cost'),usage(s.month_calls,s.month_cost)]].map(([k,v])=>`<div class="portal-stat"><span class="portal-muted">${k}</span><strong>${v}</strong></div>`).join('')}</div>`;}

 function usage(){const u=data.daily||{},rows=(u.labels||[]).map((d,i)=>[esc(d),Number(u.calls[i]||0),money(u.costs[i],u.currency)]).reverse(),max=Math.max(1,...(u.calls||[]));return `<section class="portal-card"><div class="portal-toolbar"><h2>${L('每日用量','Daily usage')}</h2>${range()}${button(L('导出全部 CSV','Export all CSV'),'export')}</div>${u.labels?.length?`<div class="portal-bars" role="img" aria-label="${L('每日调用次数','Daily API calls')}">${u.labels.map((d,i)=>`<div class="portal-bar" style="height:${Math.max(1,(u.calls[i]||0)/max*100)}%" title="${esc(d)}: ${Number(u.calls[i]||0)}"></div>`).join('')}</div>${table([L('日期','Date'),L('调用次数','Calls'),L('费用','Cost')],rows.slice((page-1)*10,page*10))}${pagination(rows.length,10)}`:`<p class="portal-empty">${(busy&&!data.daily?L('正在加载每日用量…','Loading daily usage…'):L('暂无用量','No usage yet'))}</p>`}</section>`;}
 // Destructive confirmations use a native modal dialog: focus moves inside, Esc cancels and focus returns to the trigger.
 function confirmDialog(title,message,action){return `<dialog class="portal-confirm" data-portal-confirm aria-labelledby="portal-confirm-title" aria-describedby="portal-confirm-message"><h2 id="portal-confirm-title">${title}</h2><p id="portal-confirm-message">${message}</p><div class="portal-actions">${button(L('取消','Cancel'),'cancel-delete','data-confirm-cancel')}${button(L('确认删除','Confirm delete'),action,'class="portal-danger"')}</div></dialog>`;}
 function addonUnit(service){return ['addon_translate','addon_cleanup'].includes(service)?L('字符','chars'):service==='audio_detection'?L('次','times'):L('秒','s');}
 const hourlyServices=new Set(['asr','asr_realtime','asr_streaming','asr_clean_stream','asr_clean_streaming','live_asr','target_asr','speaker_diarization','tone_description','emotion_labels','ser','sed','emotion','e2v']);
 function unitPriceSuffix(service,unit){if(unit)return '/'+esc(({second:L('秒','second'),seconds:L('秒','second'),s:L('秒','second'),hour:L('小时','hour'),hours:L('小时','hour'),minute:L('分钟','minute'),millisecond:L('毫秒','millisecond'),ms:L('毫秒','millisecond'),request:L('次','request'),character:L('字符','character'),char:L('字符','character')})[unit]||unit);if(service==='audio_detection')return L('/次','/request');if(['tts','speech_generation'].includes(service))return L('/字符','/character');return hourlyServices.has(service)?L('/小时','/hour'):'';}
 function unitPrice(record){if(record.service!=='audio_detection'&&!(record.unit_price_micros>0))return '—';return micros(record.unit_price_micros||0,record.currency)+unitPriceSuffix(record.service,record.price_unit);}
 const serviceProducts={asr:'standard',live_asr:'standard',target_asr:'target',speaker_diarization:'diarization',tone_description:'emotion',emotion_labels:'emotion',ser:'emotion',sed:'emotion',emotion:'emotion',e2v:'emotion',enrollment:'voices',voices:'voices'};
 const serviceName=id=>analysisType(id)||(serviceProducts[id]?L(...productFor(serviceProducts[id]).title):({audio_detection:L('人声鉴伪','Speech authenticity'),addon_translate:L('附加翻译','Translation add-on'),addon_cleanup:L('附加清洗','Cleanup add-on'),addon_emotion:L('附加情感','Emotion add-on'),addon_voiceprint:L('声纹匹配','Voiceprint matching')})[id]||id);
 const analysisType=id=>({tone_description:L('情绪描述','Emotion description'),sec:L('情绪描述','Emotion description'),emotion_sec:L('情绪描述','Emotion description'),emotion_labels:L('情绪标签','Emotion labels'),ser:L('情绪标签','Emotion labels'),emotion_ser:L('情绪标签','Emotion labels'),e2v:L('情绪标签','Emotion labels'),sed:L('语音情感','Speech emotion')})[id];

 function addonLabel(a,currency){const q=a?.audio_duration_ms>0?Number(a.audio_duration_ms)/1000:Number(a?.quantity)||0;const u=a?.unit_price_micros!=null?micros(a.unit_price_micros,currency):'';const c=a?.cost_micros!=null?micros(a.cost_micros,currency):'';const label=`${esc(serviceName(a?.service||''))}${q>0?` ×${q} ${addonUnit(a.service)}`:''}`;const tip=q?`${serviceName(a.service)} ×${q}${u?` × ${u}`:''}${c?` = ${c}`:''}`:'';return tip?`<span title="${esc(tip)}">${label}</span>`:label;}
 function orderDetail(r){const rows=[...(analysisType(r.service)?[[L('分析类型','Analysis type'),analysisType(r.service)]]:[]),[L('主服务单价','Main unit price'),unitPrice(r)],[L('计费用量','Billable usage'),r.service==='audio_detection'?(r.request_count??0)+L(' 次',' request'):r.audio_duration_ms>0?`${(Number(r.audio_duration_ms)/1000).toLocaleString(getLocale(),{maximumFractionDigits:1})} s`:'—'],[L('优惠券','Coupon'),r.coupon?.name?esc(r.coupon.name):'—']].concat((Array.isArray(r.addons)?r.addons:[]).map(a=>[esc(serviceName(a?.service||'')),`${a?.audio_duration_ms>0?Number(a.audio_duration_ms)/1000:Number(a?.quantity)||0} ${addonUnit(a.service)} × ${a?.unit_price_micros!=null?micros(a.unit_price_micros,r.currency):'—'} = ${a?.cost_micros!=null?micros(a.cost_micros,r.currency):'—'}`]));return `<div class="table-scroll"><table class="portal-table"><tbody>${rows.map(([k,v])=>`<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody></table></div>`;}
 function billing(){const transactions=tab==='transactions',items=data.records?.items||[];const head=transactions?[L('时间','Time'),L('类型','Type'),L('金额','Amount'),L('余额','Balance'),L('说明','Description')]:[L('订单','Order'),L('API Key 名称','API Key name'),L('服务','Service'),L('费用','Cost'),L('单价','Unit price'),L('计费用量','Billable usage'),L('附加服务','Add-ons'),L('优惠券','Coupon'),L('状态','Status'),L('时间','Time')];const rows=transactions?items.map(r=>[date(r.created_at),esc(r.type),money(r.amount,r.currency),money(r.balance_after,r.currency),esc(r.description)]).map(cells=>`<tr>${cells.map(c=>`<td>${c}</td>`).join('')}</tr>`):items.map(r=>{const addons=Array.isArray(r.addons)?r.addons:[];const selected=expandedOrder&&String(r.id)===expandedOrder;const tds=[esc(r.id),esc(r.api_key_name||'—'),esc(serviceName(r.service)),money(r.cost,r.currency),unitPrice(r),r.service==='audio_detection'?(r.request_count??0)+L(' 次',' request'):r.audio_duration_ms>0?`${(Number(r.audio_duration_ms)/1000).toLocaleString(getLocale(),{maximumFractionDigits:1})} s`:'—',addons.map(a=>addonLabel(a,r.currency)).filter(Boolean).join(L('、',', '))||'—',r.coupon?.name?esc(r.coupon.name):'—',esc(r.status),date(r.created_at)].map(c=>`<td>${c}</td>`).join('');const row=`<tr data-portal="order-detail" data-id="${esc(r.id)}" style="cursor:pointer${selected?';background:#eef5ff':''}">${tds}</tr>`;return row+(selected?`<tr style="background:#f7fafd"><td colspan="${head.length}">${orderDetail(r)}</td></tr>`:'');});const body=rows.length?rows.join(''):`<tr><td colspan="${head.length}" class="portal-empty">${L('暂无记录','No records yet')}</td></tr>`;return `<section class="portal-card"><div class="portal-toolbar"><h2>${L('账单与流水','Billing & transactions')}</h2>${range()}${button(L('导出本页 CSV','Export page CSV'),'export')}</div><nav class="portal-tabs">${button(L('消费订单','Usage orders'),'orders')}${button(L('资金流水','Transactions'),'transactions')}</nav><p class="portal-muted">${transactions?L('展示充值、消费、退款及奖励记录。','Top ups, consumption, refunds and bonuses.'):L('展示实际 API 消费订单，点击任意订单行查看计费明细。','Actual API usage orders. Click any row for billing details.')}</p><div class="table-scroll"><table class="portal-table"><thead><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>${pagination(data.records?.total)}</section>`;}
 function couponUnit(u){return u==='second'?L('秒','second'):(u==='call'||u==='request')?L('次','request'):u==='char'?L('字符','char'):esc(u);}
 function couponDetail(c){const cur=c.currency||'USD';const rows=[[L('名称','Name'),esc(c.name)],[L('状态','Status'),c.active?L('生效中','Active'):L('已失效','Inactive')],[L('额度','Limit'),c.limit==null?'∞':money(c.limit,cur)],[L('已消费','Spent'),money(c.spent,cur)],[L('到期时间','Expires'),date(c.expires_at)],[L('绑定 Key','Bound keys'),esc(keyNames(c.api_key_ids,data.keys).join(L('、',', '))||'—')],[L('描述','Description'),esc(c.description||'—')]].concat(Object.entries(c.prices||{}).map(([svc,p])=>[`${esc(serviceName(svc))} ${L('单价','unit price')}`,`${money(Number(p.unit_price),cur)} / ${couponUnit(p.unit)}`]));return `<div class="table-scroll"><table class="portal-table"><tbody>${rows.map(([k,v])=>`<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody></table></div>`;}
 function keys(){const keys=data.keys?.keys||[];const keyLimit=Number(data.keys?.limit||0);return `${secret?`<section class="portal-card"><h2>${L('保存 API Key','Save your API key')}</h2><p>${L('请安全保存。不要在公开前端或代码仓库中使用长期密钥。','Store it securely. Keep long-lived keys out of public frontend code and repositories.')}</p><code class="portal-secret">${esc(secret)}</code><div class="portal-actions">${button(L('复制','Copy'),'copy-secret')}${button(L('隐藏','Hide'),'hide-secret')}</div></section>`:''}<section class="portal-card"><div class="portal-toolbar"><h2>API Keys</h2><span class="portal-muted">${keys.length} / ${keyLimit>0?keyLimit:'∞'}</span></div>${table([L('名称','Name'),L('前缀','Prefix'),L('创建时间','Created'),L('操作','Actions')],keys.map(k=>[esc(k.key_name||'Untitled'),`<code>${esc(k.key_prefix)}…</code>`,date(k.created_at),`${k.has_secret?button(L('查看','Reveal'),'reveal-key',`data-id="${esc(k.id)}"`):''} ${button(L('删除','Delete'),'delete-key',`data-id="${esc(k.id)}" class="portal-danger"`)}`]))}${confirmDelete?confirmDialog(L('删除 API Key','Delete API key'),L('删除后，使用此 Key 的应用将在 30 秒内失去访问权限，确认删除？','Applications using this key lose access within 30 seconds. Delete it?'),'confirm-delete'):''}<form data-form="create-key"><label>${L('Key 名称','Key name')}<input name="key_name" required maxlength="100" placeholder="Production"></label><button class="primary" ${keyLimit>0&&keys.length>=keyLimit?'disabled aria-describedby="key-limit-hint"':''}>${L('创建 Key','Create key')}</button>${keyLimit>0&&keys.length>=keyLimit?`<p id="key-limit-hint" class="portal-muted">${L(`每个账户最多 ${keyLimit} 个 API Key，已达上限。请先删除不再使用的 Key 再创建。`,`Each account can have up to ${keyLimit} API keys. Delete an unused key before creating a new one.`)}</p>`:''}</form></section><section class="portal-card"><h2>${L('计费优惠券','Billing coupons')}</h2><p class="portal-muted">${L('将优惠券绑定至指定 Key，具体价格与额度以服务端返回为准。','Bind a coupon to a key. Prices and limits are determined by the server.')}</p><form data-form="coupon"><label>API Key<select name="key_id" required>${keys.map(k=>`<option value="${esc(k.id)}">${esc(k.key_name||k.key_prefix)}</option>`).join('')}</select></label>${input('code',L('兑换码','Coupon code'))}<label>${L('或转移已有优惠券','Or transfer an existing coupon')}<select name="coupon_id"><option value="">${L('使用兑换码','Use coupon code')}</option>${(data.coupons?.coupons||[]).filter(c=>c.active).map(c=>`<option value="${esc(c.id)}">${esc(c.name)} · Key ${esc(keyNames(c.api_key_ids??c.api_key_id,data.keys).join(L('、',', '))||'—')}</option>`).join('')}</select></label><button class="primary" ${keys.length?'':'disabled'}>${L('绑定优惠券','Bind coupon')}</button></form><div class="table-scroll"><table class="portal-table"><thead><tr><th>${L('名称','Name')}</th><th>${L('额度 / 已用','Limit / spent')}</th><th>${L('绑定 Key','Bound key')}</th><th>${L('到期时间','Expires')}</th><th>${L('操作','Actions')}</th></tr></thead><tbody>${(data.coupons?.coupons||[]).map(c=>{const bound=(Array.isArray(c.api_key_ids)?c.api_key_ids:(c.api_key_id?[c.api_key_id]:[]));const selected=expandedCoupon&&String(expandedCoupon)===String(c.id);const tds=[esc(c.name),`${c.limit==null?'∞':money(c.limit,c.currency)} / ${money(c.spent,c.currency)}`,esc(keyNames(c.api_key_ids??c.api_key_id,data.keys).join(L('、',', '))||'—'),date(c.expires_at),`${button(L('详情','Details'),'coupon-detail',`data-id="${esc(c.id)}"`)} ${bound.map(id=>button(L('解绑','Unbind'),'unbind',`data-id="${esc(id)}"`)).join(' ')||''}`].map(x=>`<td>${x}</td>`).join('');return `<tr${selected?' style="background:#eef5ff"':''}>${tds}</tr>`+(selected?`<tr style="background:#f7fafd"><td colspan="5">${couponDetail(c)}</td></tr>`:'')}).join('')||`<tr><td colspan="5" class="portal-empty">${L('暂无优惠券','No coupons yet')}</td></tr>`}</tbody></table></div></section>`;}
 function voices(){return `<section class="portal-card"><div class="portal-toolbar"><h2>${L('声纹管理','Voice references')}</h2>${button(L('刷新','Refresh'),'refresh')}</div><p class="portal-muted">${L('显示当前 Playground Key 可访问的声纹。删除会影响正在使用此声纹的应用。','Voices accessible to the selected Playground key. Deleting a voice affects applications using it.')}</p>${table([L('名称','Name'),'Enrollment ID',L('归属','Scope'),L('操作','Actions')],(data.voices?.enrollments||[]).map(v=>[esc(v.name||'—'),esc(v.enrollment_id||v.id),esc(v.scope),button(L('删除','Delete'),'delete-voice',`data-id="${esc(v.enrollment_id||v.id)}"`)]))}${confirmDelete?confirmDialog(L('删除声纹','Delete voice reference'),L('确认删除此声纹？此操作无法撤销。','Delete this voice reference? This cannot be undone.'),'confirm-delete-voice'):''}${pagination(data.voices?.total)}</section>`;}
 function rechargeOptions(){
  if(paypalSDK&&paypalSources.length)return paypalSources.map(id=>({id:'paypal:'+id,name:L(...fundingLabels[id]),enabled:true,funding:id}));
  return (data.methods?.methods||[]).map(m=>({...m,name:m.id==='paypal'?'PayPal':m.name}));
 }
 function chosenRechargeMethod(){const options=rechargeOptions();return options.find(m=>m.id===rechargeMethod&&m.enabled)||options.find(m=>m.enabled);}
 function recharge(){
  const currency=data.summary?.currency||'USD',amount=normalizeAmount(rechargeAmount),options=rechargeOptions(),selected=chosenRechargeMethod(),status=checkoutStatus(payment?.status||'pending');
  return `<section class="portal-card portal-topup"><header class="portal-topup-header"><div><p class="fh-kicker">${L('用量额度','API credits')}</p><h2>${L('购买额度','Add credits')}</h2><p class="portal-muted">${L('购买预付费额度，按实际 API 用量扣费。','Buy prepaid credits for your API usage.')}</p></div><div class="portal-topup-balance"><span>${L('可用额度','Credit balance')}</span><strong>${data.summary?new Intl.NumberFormat(getLocale(),{style:'currency',currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(data.summary.balance||0)):'—'}</strong></div></header>
  <form data-form="recharge"><fieldset class="portal-topup-fieldset"><legend>${L('充值金额','Amount')}</legend><div class="portal-amount-options">${[10,25,50,100,250].map(n=>`<button type="button" data-portal="amount-preset" data-id="${n}" aria-pressed="${amount===n.toFixed(2)}">${money(n,currency).replace(/\.00$/,'')}</button>`).join('')}</div><label>${L('自定义金额','Custom amount')}<input name="amount" type="number" min="0.01" max="50000" step="0.01" required value="${esc(rechargeAmount)}" inputmode="decimal"></label></fieldset>
  <fieldset class="portal-topup-fieldset"><legend>${L('支付方式','Payment method')}</legend>${paypalLoading?`<p class="portal-muted" role="status">${L('正在加载可用支付方式…','Loading available payment methods…')}</p>`:`<div class="portal-payment-options">${options.map(m=>`<label class="portal-payment-option ${m.enabled?'':'unavailable'}"><input type="radio" name="payment_method" value="${esc(m.id)}" ${selected?.id===m.id?'checked':''} ${m.enabled?'':'disabled'} required><span><strong>${esc(m.name)}</strong></span></label>`).join('')}</div>`}<p class="portal-muted">${L('所有金额均以 '+currency+' 结算。','All amounts are in '+currency+'.')}</p></fieldset>
  <div class="portal-topup-pay"><p>${L('应付金额','Total due')}<strong data-pay-total>${amount?money(amount,currency):'—'}</strong></p>${selected?.funding?'<div class="portal-sdk-button" data-paypal-button></div>':`<button type="submit" class="primary" data-pay-submit ${!amount||!selected||paypalLoading?'disabled':''}>${L('支付','Pay')} <span data-pay-amount>${amount?money(amount,currency):''}</span></button>`}</div><p class="portal-muted" data-checkout-notice role="status"></p></form></section>
  ${payment?`<section class="portal-card portal-checkout-result" aria-live="polite"><div><h2>${L(...status)}</h2><p class="portal-muted">${L('订单','Order')}: ${esc(payment.recharge_no||payment.recharge_id)}${payment.amount?' · '+money(payment.amount,currency):''}</p></div><div>${button(L('刷新支付状态','Refresh status'),'payment-status')}</div></section>`:''}
  <section class="portal-card"><h2>${L('付款记录','Payment history')}</h2>${table([L('订单','Order'),L('金额','Amount'),L('方式','Method'),L('状态','Status'),L('时间','Time'),...(domestic?[L('发票','Invoice')]:[])],(data.history?.items||[]).map(r=>[esc(r.id),money(r.amount,r.currency||currency),esc(r.method==='paypal'?'PayPal':r.method),esc(L(...checkoutStatus(r.status))),date(r.created_at),...(domestic?[invoiceCell(r,domestic,data.invoices,currency)]:[])]))}${pagination(data.history?.total)}</section>`;
 }
 async function preparePayPal(){
  if(!data.methods?.paypal||paypalSDK||paypalFailed||!alive())return;
  paypalLoading=true;draw();
  try{paypalSDK=await loadPayPalSDK({...data.methods.paypal,locale:getLocale()==='zh-CN'?'zh_CN':'en_US'});if(alive())paypalSources=eligibleFunding(paypalSDK);}
  catch{paypalFailed=true;}
  finally{paypalLoading=false;}
 }
 function checkoutNotice(text){const el=root.querySelector('[data-checkout-notice]');if(el)el.textContent=text;}
 async function checkoutRequest(path,options={}){
  try{return await req(path,options);}catch(error){
   if(error.code!=='payment_environment_changed')throw error;
   clearCheckout(user.id);payment=null;
   notice=L('支付环境已更新，请重新选择金额并付款。旧订单已保留。','Payment settings have changed. Please start a new checkout. Your previous order is saved.');failed=false;
   return null;
  }
 }
 async function createCheckout(method){
  const amount=normalizeAmount(rechargeAmount);if(!amount)throw new Error(L('请输入 0.01 至 50,000 的金额，最多两位小数。','Enter an amount from 0.01 to 50,000 with up to two decimal places.'));
  if(orderCreation)return orderCreation;
  orderCreation=(async()=>{
   if(payment?.status==='pending'&&payment.method===method&&normalizeAmount(payment.amount)===amount){
    const status=await checkoutRequest(`/recharge/status/${encodeURIComponent(payment.recharge_id)}`);if(status)payment=saveCheckout(user.id,{...payment,...status});
    if(payment?.status==='pending'&&checkoutURL(payment.payment_url))return payment;
    if(payment?.status==='completed'){await load();throw new Error(L('这笔充值已到账，请刷新后再充值。','This payment has already completed. Refresh before making another top up.'));}
   }
   const result=await req('/recharge/create',{method:'POST',body:{amount,payment_method:method}});
   if(!alive())throw new Error('Checkout closed');
   payment=saveCheckout(user.id,{...result,amount,method,status:'pending'});return payment;
  })();
  try{return await orderCreation;}finally{orderCreation=null;}
 }
 function attachCheckout(){
  const selected=chosenRechargeMethod(),element=root.querySelector('[data-paypal-button]');if(!element||!paypalSDK||!selected?.funding)return;
  closePayPal=mountPayPalButton(paypalSDK,element,selected.funding,{
   valid:()=>{const valid=!!normalizeAmount(rechargeAmount);if(!valid)checkoutNotice(L('请输入有效充值金额。','Enter a valid amount.'));return valid;},
   createOrder:async()=>{root.querySelectorAll('.portal-topup input,.portal-topup button').forEach(el=>el.disabled=true);try{const p=await createCheckout('paypal');if(!p.paypal_order_id)throw new Error(L('支付服务正在更新，请稍后重试。','Payment service is updating. Please try again shortly.'));return p.paypal_order_id;}catch(error){checkoutNotice(errorMessage(error));throw error;}},
   approve:async()=>{try{await checkPayment(true);}catch(error){fieldError(error);}finally{draw();}},
   cancel:()=>{notice=L('支付已关闭，尚未确认到账。可重新支付或查询状态。','Checkout closed. Payment has not been confirmed; retry or check the status.');failed=false;draw();},
   error:()=>{root.querySelectorAll('.portal-topup input,.portal-topup button').forEach(el=>el.disabled=false);checkoutNotice(L('PayPal 暂时不可用，请稍后重试。','PayPal is temporarily unavailable. Please try again.'));}
  });
 }
 async function checkPayment(capture=false){
  if(!payment||paymentChecking||!alive())return;
  paymentChecking=true;
  try{
   const id=encodeURIComponent(payment.recharge_id);
   const status=await checkoutRequest(capture?`/recharge/paypal/${id}/capture`:`/recharge/status/${id}`,capture?{method:'POST'}:{});
   if(!alive()||!status)return;
   payment=saveCheckout(user.id,{...payment,...status});
   if(payment.status==='completed'){notice=L('充值成功，余额已更新。','Payment received. Balance updated.');failed=false;await load();}
  }finally{paymentChecking=false;}
 }
 function profile(){
  const emailAction=user.email?L('更换邮箱','Change email'):L('绑定邮箱','Bind email');
  const phoneAction=user.phone?L('更换手机号','Change mobile number'):L('绑定手机号','Bind mobile number');
  const hasPassword=user.has_password!==false;
  const modalForm=profileModal==='phone'?`<form class="portal-card" data-form="bind-phone"><h2>${phoneAction}</h2>${input('phone',L('新手机号','New mobile number'),'tel','autocomplete="tel" inputmode="tel" maxlength="20"')}<div class="portal-inline">${input('verification_code',L('短信验证码','SMS code'),'text','autocomplete="one-time-code" inputmode="numeric" maxlength="6"')}${button(L('发送验证码','Send code'),'bind-phone-code')}</div><button class="primary">${phoneAction}</button></form>`:profileModal==='email'?`<form class="portal-card" data-form="bind-email"><h2>${emailAction}</h2>${input('email',L('新邮箱','New email'),'email','autocomplete="email" maxlength="254"')}<div class="portal-inline">${input('verification_code',L('邮件验证码','Email code'),'text','autocomplete="one-time-code" inputmode="numeric" maxlength="16"')}${button(L('发送验证码','Send code'),'bind-email-code')}</div><button class="primary">${emailAction}</button></form>`:profileModal==='password'?`<form class="portal-card" data-form="password"><h2>${hasPassword?L('修改密码','Change password'):L('设置密码','Set password')}</h2>${hasPassword?password('old_password',L('当前密码','Current password'),true):''}${password('new_password',L('新密码','New password'))}${password('confirm',L('确认新密码','Confirm password'))}<p class="portal-muted">${L('6–32 位，包含字母和数字，不含空格。','6–32 characters with a letter and a number; no spaces.')}</p><button class="primary">${hasPassword?L('更新密码','Update password'):L('设置密码','Set password')}</button></form>`:'';
  const modal=modalForm?`<div class="fh-auth-backdrop portal-profile-backdrop" data-profile-backdrop><section class="fh-auth-dialog portal-profile-dialog" role="dialog" aria-modal="true" aria-label="${profileModal==='phone'?phoneAction:profileModal==='email'?emailAction:hasPassword?L('修改密码','Change password'):L('设置密码','Set password')}"><button type="button" class="fh-auth-close" data-portal="close-profile-modal" aria-label="${L('关闭','Close')}" title="${L('关闭','Close')}">×</button>${banner()}${modalForm}</section></div>`:'';
  return `<form class="portal-card portal-profile-card" data-form="profile"><h2>${L('个人信息','Profile')}</h2>${user.phone?`<div class="portal-profile-row"><div><span>${L('手机号','Mobile number')}</span><strong>${esc(user.phone)}</strong></div>${user.phone_binding_available?button(phoneAction,'open-phone-modal'):''}</div>`:user.phone_binding_available?`<div class="portal-profile-row"><div><span>${L('手机号','Mobile number')}</span><strong>${L('未绑定','Not linked')}</strong></div>${button(phoneAction,'open-phone-modal')}</div>`:''}<div class="portal-profile-row"><div><span>${L('邮箱','Email')}</span><strong>${user.email?esc(user.email):L('未绑定','Not linked')}</strong></div>${button(emailAction,'open-email-modal')}</div><div class="portal-profile-row"><div><span>${L('密码','Password')}</span><strong>${hasPassword?L('已设置','Set'):L('未设置','Not set')}</strong></div>${button(hasPassword?L('修改密码','Change password'):L('设置密码','Set password'),'open-password-modal')}</div>${input('nickname',L('昵称','Nickname'),'text',`maxlength="100" value="${esc(user.nickname)}"`)}<p class="portal-muted">${L('注册时间','Joined')}: ${date(user.created_at)}</p><button class="primary">${L('保存','Save')}</button></form>${modal}`;
 }
 function safeURL(value){try{const u=new URL(value);return ['https:','http:','weixin:','alipays:'].includes(u.protocol)?u.href:'#';}catch{return '#';}}
 function draw(){if(!alive())return;closePayPal();closePayPal=()=>{};root.classList?.remove('portal-pending');root.setAttribute('aria-busy',String(busy));if(!user){root.innerHTML=auth();for(const [name,value] of Object.entries(authDraft)){const el=root.querySelector(`[name="${name}"]`);if(el)el.value=value;}bind();if(busy)root.querySelectorAll('button,input,select').forEach(el=>el.disabled=true);return;}const active=current();root.innerHTML=`<div class="portal-heading"><div><p class="fh-kicker">${L('4Hz / 控制台','4Hz / Console')}</p><h1>${L('开发者控制台','Developer console')}</h1><p class="portal-muted">${esc(user.nickname||user.email)}</p>${hasMonthly()?`<p class="portal-monthly-badge ${billingOverview.active?'is-active':'is-paused'}"><strong>${L('月结客户','Monthly billing customer')}</strong> · ${billingOverview.active?L('已开通','Enabled'):L('当前未生效或已暂停','Not active or suspended')}</p>`:''}</div><div class="portal-actions"><a class="fh-button" href="#/transcribe">${L('在线体验','Playground')} </a>${button(L('退出登录','Sign out'),'logout')}</div></div><div class="portal-layout">${consoleNavigation(hasMonthly())}<div class="portal-content">${banner()}${active==='overview'?`${stats(data.summary||{})}<section class="portal-card"><h2>${L('开始构建','Start building')}</h2><p>${L('创建 API Key，运行语音 API，再查看实际用量。','Create an API key, run a speech API, then inspect your usage.')}</p><div class="portal-actions"><a class="fh-button blue" href="#/console/keys">API Keys </a><a class="fh-button" href="#/docs/asr_realtime">${L('快速开始','Quickstart')} </a><a class="fh-button" href="#/console/recharge">${L('购买额度','Add credits')} </a></div></section>`:active==='usage'?(data.summary?stats(data.summary):'')+usage():active==='monthly'?(hasMonthly()?monthlyPage(data.monthly):`<section class="portal-card"><p>${billingOverview?L('当前账号未开通月结。','Monthly billing is not enabled for this account.'):L('暂时无法读取月结状态，请刷新重试。','Unable to load billing status. Please refresh to retry.')}</p></section>`):active==='billing'?billing():active==='keys'?keys():active==='recharge'?recharge():active==='voices'?voices():profile()}</div></div>`;for(const [formName,values] of Object.entries(identityDraft))for(const [name,value] of Object.entries(values)){const el=root.querySelector(`[data-form="${formName}"] [name="${name}"]`);if(el)el.value=value;}bind();if(busy)root.querySelectorAll('button,input,select').forEach(el=>el.disabled=true);}
 async function load(){const active=current();try{if(!billingOverview||billingUserID!==user?.id){billingOverview=await req('/user/billing/overview');billingUserID=user?.id;}}catch(e){if(e.status===401)throw e;billingOverview=null;}if(!alive())return;if(active==='monthly'&&hasMonthly())data.monthly=await loadMonthly(req,monthlyState.statementOffset||0);if(active==='overview')data.summary=await req('/user/usage/summary');if(active==='usage'){
 const period=days,cached=dailyCache.get(period);
 if(cached&&Date.now()-cached.time<60000)data.daily=cached.value;
 else data.daily=null;
 draw();
 await Promise.all([
  data.summary?Promise.resolve():req('/user/usage/summary').then(value=>{data.summary=value;draw();}),
  cached&&Date.now()-cached.time<60000?Promise.resolve():req(`/user/usage/daily?days=${period}`).then(value=>{dailyCache.set(period,{value,time:Date.now()});data.daily=value;draw();})
 ]);
 }if(active==='billing')data.records=await req(`/user/${tab}?page=${page}&page_size=20&days=${days}`);if(active==='keys'){data.keys=await req('/user/api-keys');try{data.coupons=await req('/user/api-keys/coupons');}catch(error){if(error.status===404){data.coupons={coupons:[]};notice=L('当前服务暂未提供优惠券列表，请稍后重试。','Coupon listings are unavailable on the current service. Please try again later.');}else fieldError(error);}}if(active==='voices'){const keys=await req('/user/api-keys');data.voices=keys.keys?.length?await proxy('/v1/speaker-enrollments',{method:'GET',fields:{limit:20,offset:(page-1)*20},signal:controller.signal}):{enrollments:[],total:0};}if(active==='recharge'){[data.summary,data.methods,data.history]=await Promise.all([req('/user/usage/summary'),req('/recharge/methods'),req(`/recharge/history?page=${page}&page_size=20`)]);data.invoices=[];if(domestic){try{data.invoices=await req('/user/billing/invoices');}catch(e){if(e.status===401)throw e;}}await preparePayPal();}}
 async function run(fn){if(busy)return;busy=true;root.setAttribute('aria-busy','true');root.querySelectorAll('button,input,select').forEach(el=>el.disabled=true);try{await fn();}catch(e){if(alive()){fieldError(e);if(e.status===401)user=null;}}finally{busy=false;draw();}}
 function exportCSV(){let records=current()==='usage'?(data.daily?.labels||[]).map((d,i)=>({date:d,calls:data.daily.calls[i],cost:data.daily.costs[i],currency:data.daily.currency})):data.records?.items||[];if(!records.length)return;if(current()==='billing'&&tab!=='transactions')records=records.map(r=>({...r,api_key_name:r.api_key_name||'—'}));records=records.map(r=>r.service?{...r,service:serviceName(r.service)}:r);const cols=Object.keys(records[0]);const quote=v=>'"'+String(v??'').replace(/^[=+@-]/,"' $&").replaceAll('"','""')+'"';const content='\uFEFF'+[cols,...records.map(r=>cols.map(c=>r[c]))].map(r=>r.map(quote).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`fourhz-${current()}-${page}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 // Update only the button: ticking must not replace the form or interrupt typing.
 const codeField=action=>action==='bind-email-code'?root.querySelector('[data-form="bind-email"] [name="email"]'):action==='bind-phone-code'?root.querySelector('[data-form="bind-phone"] [name="phone"]'):root.querySelector(authMode==='register'&&domestic&&registerIdentity==='phone'?'[name="phone"]':'[name="email"]');
 const codeIdentity=value=>{const trimmed=value.trim();const digits=trimmed.replace(/[\s+()-]/g,'');return /^(?:86)?1[3-9]\d{9}$/.test(digits)?`phone:${digits.replace(/^86/,'')}`:`email:${trimmed.toLowerCase()}`;};
 function updateCodeCountdown(){
  clearTimeout(timer);
  if(!alive())return;
  let active=false;
  for(const action of ['send-code','bind-email-code','bind-phone-code']){
   const send=root.querySelector(`[data-portal="${action}"]`);
   if(!send)continue;
   const key=codeIdentity(codeField(action)?.value||'');
   const seconds=Math.max(0,Math.ceil(((codeDeadlines.get(key)||0)-Date.now())/1000));
   send.textContent=seconds?L(`重新发送（${seconds}秒）`,`Resend (${seconds}s)`):L('发送验证码','Send code');
   send.disabled=busy||seconds>0;
   active=active||seconds>0;
  }
  if(active)timer=setTimeout(updateCodeCountdown,1000);
 }
 function cancelConfirm(){confirmDelete='';draw();}
 function bindConfirm(){
  const dialog=root.querySelector('[data-portal-confirm]');
  if(dialog){
   if(!dialog.open){try{dialog.showModal();}catch{dialog.setAttribute('open','');}}
   dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)cancelConfirm();});
   if(!dialog.contains(document.activeElement))dialog.querySelector('[data-confirm-cancel]')?.focus();
   return;
  }
  if(!confirmReturn||confirmDelete)return;
  const {action,id}=confirmReturn;confirmReturn=null;
  const trigger=[...root.querySelectorAll(`[data-portal="${action}"]`)].find(el=>el.dataset.id===id);
  const fallback=trigger||root.querySelector('.portal-content h2');
  if(fallback&&!trigger)fallback.tabIndex=-1;
  fallback?.focus();
 }
 function bind(){
 if(domestic&&current()==='recharge')bindRechargeInvoices(root,{req,rows:data.history?.items||[],domestic,known:data.invoices||[],currency:data.summary?.currency,state:invoiceState,reload:async()=>{await load();draw();}});
  bindConfirm();
 if(current()==='monthly')bindMonthly(root,req,()=>run(load),e=>{fieldError(e);draw();},monthlyState);
  updateCodeCountdown();
  if(options.authOnly)root.querySelectorAll('[data-auth-mode]').forEach(el=>el.onclick=event=>{
   event.preventDefault();if(busy)return;
   authDraft={...authDraft,email:root.querySelector('[name="email"]')?.value||authDraft.email||'',phone:root.querySelector('[name="phone"]')?.value||authDraft.phone||''};
   authMode=el.dataset.authMode;loginMethod='password';notice='';failed=false;draw();
   (root.querySelector('[name="phone"]')||root.querySelector('[name="email"]'))?.focus();
  });
  if(user&&current()==='recharge')attachCheckout();
  root.querySelector('[name="amount"]')?.addEventListener('input',event=>{
   rechargeAmount=event.target.value;const amount=normalizeAmount(rechargeAmount),currency=data.summary?.currency||'USD';
   for(const sel of ['[data-pay-total]','[data-pay-amount]']){const el=root.querySelector(sel);if(el)el.textContent=amount?money(amount,currency):'—';}
   root.querySelectorAll('[data-portal="amount-preset"]').forEach(el=>el.setAttribute('aria-pressed',String(amount===Number(el.dataset.id).toFixed(2))));
   const submit=root.querySelector('[data-pay-submit]');if(submit)submit.disabled=!amount||!chosenRechargeMethod();
  });
  root.querySelectorAll('[name="payment_method"]').forEach(el=>el.addEventListener('change',()=>{rechargeMethod=el.value;draw();}));
  root.querySelector('[data-form="auth"]')?.addEventListener('input',event=>{if(event.target.name)authDraft[event.target.name]=event.target.value;if(['email','phone'].includes(event.target.name))updateCodeCountdown();});
  for(const formName of ['bind-phone','bind-email'])root.querySelector(`[data-form="${formName}"]`)?.addEventListener('input',event=>{if(event.target.name)identityDraft[formName]={...identityDraft[formName],[event.target.name]:event.target.value};if(['email','phone'].includes(event.target.name))updateCodeCountdown();});
  root.querySelector('[data-period]')?.addEventListener('change',e=>{days=Number(e.target.value);page=1;run(load);});
  root.querySelectorAll('form[data-form]').forEach(form=>form.onsubmit=e=>{e.preventDefault();const v=Object.fromEntries(new FormData(form)),kind=form.dataset.form;if(kind==='bind-phone'||kind==='bind-email')identityDraft[kind]=v;run(async()=>{notice='';failed=false;
   if(kind==='auth'){if(v.confirm&&v.confirm!==(v.new_password||v.password))throw new Error(L('两次密码不一致','Passwords do not match'));delete v.confirm;if(authMode==='reset-password'){await req('/auth/reset-password',{method:'POST',body:v});authDraft={};authMode='login';loginMethod='password';notice=L('密码已重置，请登录','Password reset. Sign in.');return;}let result;const identifier=(v.phone||v.email).trim(),isPhone=domestic&&/^(?:\+?86)?1[3-9]\d{9}$/.test(identifier.replace(/[\s-]/g,''));if(authMode==='register'&&domestic&&registerIdentity==='phone')result=await req('/auth/sms/login',{method:'POST',body:{phone:identifier,code:v.verification_code,password:v.password,nickname:v.nickname,register:true}});else if(authMode==='login'&&loginMethod==='code')result=isPhone?await req('/auth/sms/login',{method:'POST',body:{phone:identifier,code:v.verification_code}}):await req('/auth/login',{method:'POST',body:{email:identifier,verification_code:v.verification_code}});else result=await req('/auth/'+(authMode==='register'?'register':'login'),{method:'POST',body:v});if(!alive())return;if(!result.token)throw new Error('Missing session token');authDraft={};setToken(result.token);if(!alive())return;if(options.onAuthenticated){await options.onAuthenticated(result,{mode:authMode});return;}if(options.authOnly)return;const alreadyOverview=routeLocation.hash==='#/console/overview';routeLocation.hash='/console/overview';if(alreadyOverview){user=await req('/auth/me');draw();await load();}return;}
   if(kind==='create-key'){const k=await req('/user/api-keys',{method:'POST',body:v});secret=k.raw_key;await load();}
   if(kind==='coupon'){await req(`/user/api-keys/${encodeURIComponent(v.key_id)}/coupon`,{method:'PUT',body:v.coupon_id?{coupon_id:Number(v.coupon_id)}:{code:v.code}});await load();}
   if(kind==='profile'){await req('/user/profile',{method:'PUT',body:v});user=await req('/auth/me');}
   if(kind==='bind-email'){await req('/user/email/bind',{method:'POST',body:v});delete identityDraft[kind];profileModal='';user=await req('/auth/me');}
   if(kind==='bind-phone'){await req('/user/phone/bind',{method:'POST',body:v});delete identityDraft[kind];profileModal='';user=await req('/auth/me');}
   if(kind==='password'){if(v.confirm!==v.new_password)throw new Error(L('两次密码不一致','Passwords do not match'));delete v.confirm;await req('/user/password',{method:'PUT',body:v});await req('/auth/logout',{method:'POST'}).catch(()=>{});profileModal='';setToken('');user=null;authMode='login';}
   if(kind==='recharge'){
    rechargeAmount=v.amount;rechargeMethod=v.payment_method;const selected=chosenRechargeMethod();
    if(selected?.funding){checkoutNotice(L('请使用下方支付按钮。','Use the payment button below.'));return;}
    const p=await createCheckout(selected?.id||v.payment_method);const url=checkoutURL(p.payment_url);
    if(!url)throw new Error(L('支付链接暂不可用，请稍后重试。','Checkout link unavailable. Please try again later.'));
    location.assign(url);return;
   }
   notice=L('操作成功','Saved successfully');
  });});
  root.querySelectorAll('[data-portal]').forEach(el=>el.onclick=()=>{const action=el.dataset.portal,id=el.dataset.id;if(action==='open-phone-modal'||action==='open-email-modal'||action==='open-password-modal'){profileModal=action.slice(5,-6);notice='';failed=false;draw();root.querySelector('.portal-profile-dialog input')?.focus();return;}if(action==='close-profile-modal'){profileModal='';notice='';failed=false;draw();return;}if(action==='register-by-phone'||action==='register-by-email'){const next=action.slice(12);if(registerIdentity===next)return;const current=registerIdentity==='phone'?'phone':'email';authDraft={...authDraft,[current]:root.querySelector(`[name="${current}"]`)?.value||authDraft[current]||'',verification_code:''};registerIdentity=next;notice='';failed=false;draw();root.querySelector(`[name="${next}"]`)?.focus();return;}if(action==='toggle-login-method'){loginMethod=loginMethod==='password'?'code':'password';notice='';failed=false;draw();return;}if(action==='use-sms-login'){authMode='login';loginMethod='code';notice='';failed=false;draw();root.querySelector('[name="email"]')?.focus();return;}if(action==='amount-preset'){rechargeAmount=id;notice='';failed=false;draw();return;}if(action==='export'){exportCSV();return;}if(action==='hide-secret'){secret='';draw();return;}if(action==='delete-key'||action==='delete-voice'){confirmDelete=id;confirmReturn={action,id};draw();return;}if(action==='cancel-delete'){cancelConfirm();return;}
   // Validate before run(): disabled inputs are skipped by constraint validation.
   if((action==='send-code'||action==='bind-email-code'||action==='bind-phone-code')&&!codeField(action)?.reportValidity())return;
   run(async()=>{notice='';failed=false;
   if(action==='send-code'||action==='bind-email-code'||action==='bind-phone-code'){
    const value=codeField(action).value.trim(),key=codeIdentity(value);
    if(Date.now()<(codeDeadlines.get(key)||0))throw new Error(L('请稍后再发送','Please wait before sending again'));
    let result;
    try{
     if(action==='bind-email-code'){identityDraft['bind-email']={...identityDraft['bind-email'],email:value};result=await req('/auth/send-code-bind',{method:'POST',body:{email:value}});}
     else if(action==='bind-phone-code'){identityDraft['bind-phone']={...identityDraft['bind-phone'],phone:value};result=await req('/auth/sms/send',{method:'POST',body:{phone:value,purpose:'bind'}});}
     else if(domestic&&((authMode==='register'&&registerIdentity==='phone')||(authMode==='login'&&/^(?:\+?86)?1[3-9]\d{9}$/.test(value.replace(/[\s-]/g,'')))))result=await req('/auth/sms/send',{method:'POST',body:{phone:value,...(authMode==='register'?{purpose:'register'}:{})}});
     else result=await req('/auth/'+(authMode==='reset-password'?'send-code-reset':'send-code'),{method:'POST',body:{email:value,...(authMode==='login'?{purpose:'login'}:{})}});
    }catch(error){if(error.status===429)codeDeadlines.set(key,Date.now()+(error.retryAfterSeconds||60)*1000);throw error;}
    if(!alive())return;
    codeDeadlines.set(key,Date.now()+(result?.retry_after_seconds||60)*1000);
    notice=L('验证码已发送，请检查邮箱或手机。','Code sent. Check your email or phone.');
   }
   if(action==='logout'){clearCheckout(user.id);try{await req('/auth/logout',{method:'POST'});}finally{setToken('');user=null;secret='';}}
   if(action==='refresh'){invalidatePortalReads();dailyCache.clear();await load();}
   if(action==='select-key'){selectKey(id);window.dispatchEvent(new Event('portal-playground-key'));notice=L('已选为 Playground Key','Selected for Playground');}
   if(action==='confirm-delete-voice'){await proxy('/v1/speaker-enrollments/'+encodeURIComponent(confirmDelete),{method:'DELETE',signal:controller.signal});confirmDelete='';await load();}
   if(action==='reveal-key')secret=(await req(`/user/api-keys/${encodeURIComponent(id)}/secret`)).raw_key;
   if(action==='copy-secret'){await navigator.clipboard.writeText(secret);notice=L('已复制','Copied');}
   if(action==='confirm-delete'){await req(`/user/api-keys/${encodeURIComponent(confirmDelete)}`,{method:'DELETE'});if(getSelectedKey()===confirmDelete)selectKey('');confirmDelete='';secret='';await load();}
   if(action==='unbind'){await req(`/user/api-keys/${encodeURIComponent(id)}/coupon`,{method:'DELETE'});await load();}
   if(action==='prev'||action==='next'){page=Math.max(1,page+(action==='next'?1:-1));if(current()!=='usage')await load();}
   if(action==='order-detail'){expandedOrder=expandedOrder===id?'':id;draw();}
   if(action==='coupon-detail'){expandedCoupon=expandedCoupon===id?'':id;draw();}
   if(action==='orders'||action==='transactions'){tab=action;page=1;expandedOrder='';await load();}
   if(action==='payment-status'&&payment){await checkPayment(isPayPalReturn(payment,location.href));await load();}
  });});
 }
 if(options.authOnly)draw();else void (async()=>{
  root.setAttribute('aria-busy','true');
  try{
   const profile=await req('/auth/me');if(!alive())return;user=profile?.id?profile:null;
   if(!user){draw();return;}
   payment=restoreCheckout(user.id);let loaded=false;const loading=load().then(()=>{loaded=true;});
   for(let i=0;i<8&&!loaded;i++)await Promise.resolve();
   if(alive()&&!loaded)draw();
   await loading;
   if(!alive())return;draw();if(payment&&current()==='recharge'&&isPayPalReturn(payment,location.href)){await checkPayment(true);if(alive())draw();}
  }catch(error){if(alive()&&error.status!==401)fieldError(error);if(alive())draw();}
  finally{if(alive())root.setAttribute('aria-busy','false');}
 })();
 return ()=>{disposed=true;secret='';authDraft={};identityDraft={};clearTimeout(timer);closePayPal();controller.abort();};
}
