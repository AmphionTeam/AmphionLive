import {voiceGeometry} from './voice-geometry.js';
import {getLocale} from './i18n.js';
import {siteCredit,siteCurrency,siteTrialCredits} from './site-currency.js';
import {pricingComparison} from './pricing-comparison.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
// Keep the explicit US$ form on the overseas site; other sites show their own currency.
const credit=amount=>siteCurrency()==='USD'?`US$${amount}`:siteCredit(amount);

function billingFAQ(){
 const trialCredits=siteTrialCredits();
 const items=[
  [L('如何免费开始使用？','How can I start for free?'),L(`匿名体验账号可获得 ${credit(trialCredits.guest)} 体验额度；注册账号可获得 ${credit(trialCredits.registered)}。注册后会保留原有账号和体验记录，并按实际用量扣减额度。`,`Guest access starts with ${credit(trialCredits.guest)} in trial credit; registered accounts receive ${credit(trialCredits.registered)}. Registering keeps your account and trial history, and actual usage is deducted from the balance.`)],
  [L('如何为账户充值？','How do I add credits?'),L('登录后前往控制台的「充值」，确认账户币种和可用支付方式，选择预设或自定义金额并完成付款。随后刷新订单状态，核对余额和资金流水。','Sign in and open Credits in the console. Check your account currency and available payment methods, choose a preset or custom amount, and complete checkout. Then refresh the order status and check your balance and transactions.')],
  [L('支持哪些支付方式和币种？','Which payment methods and currencies are available?'),L('控制台会按你的账户与地区显示可用支付方式及结算币种。请以充值页面实际显示的信息为准；网页不会将不同币种自动换算后相加。','The console shows payment methods available for your account and region, along with its settlement currency. Check the Credits page for current options; the website does not assume an exchange rate between currencies.')],
  [L('付款后额度何时到账？','When will my credits appear?'),L('只有服务端确认订单已完成，充值才算成功。待支付或已关闭的订单不会增加余额；可在充值页刷新支付状态，并核对余额和资金流水。','Credits are added only after the server confirms a completed payment. Pending or closed orders do not increase your balance. Refresh the payment status in Credits and check your balance and transactions.')],
  [L('余额不足时会怎样？','What happens if my balance is insufficient?'),L('调用预检可能返回 402。充值后可继续使用；长会话、并发请求和实际用量仍会影响最终费用，预检通过不代表固定额度担保。','An API preflight may return 402 when balance is insufficient. Add credits to continue. Long sessions, concurrent requests, and measured usage still affect the final charge; passing preflight is not a fixed spending guarantee.')],
  [L('优惠券如何影响价格？','How do coupons affect the price?'),L('符合模型、币种和有效期条件的优惠券价格优先适用；未覆盖或失效时通常回退到账户默认或标准价格，不会自动停止调用。','An eligible coupon rate takes precedence when its model, currency, and validity conditions are met. Otherwise, calls generally fall back to the account default or standard rate rather than stopping.')],
  [L('在哪里查看充值与扣费记录？','Where can I review top-ups and charges?'),L('控制台的「用量」展示调用与费用，「账单」展示消费订单及资金流水。核对问题时请记录任务或会话 ID、订单号、时间和币种；账单 CSV 仅导出当前页。','Console Usage shows calls and costs. Billing shows usage orders and wallet transactions. For a billing question, note the task or session ID, order number, time, and currency. Billing CSV exports cover the current page only.')],
  [L('退款、发票或合同账期如何处理？','How do refunds, invoices, and contract billing work?'),L('请联系你的商务联系人，并提供相关订单号，以便核对具体条款与处理方式。','Contact your sales representative with the relevant order numbers to review the applicable terms and next steps.')]
 ];
 return `<section class="billing-faq" id="billing-faq" aria-labelledby="billing-faq-title"><div class="billing-faq-heading"><h2 id="billing-faq-title">${L('常见问题','FAQs')}</h2>${voiceGeometry('faq')}</div><div class="billing-faq-list">${items.map(([q,a],i)=>`<details name="billing-questions" ${i===0?'open':''}><summary>${q}</summary><p>${a}</p></details>`).join('')}</div><a class="billing-faq-credits" href="#/console/recharge">${L('前往控制台充值','Open Credits in the console')}</a></section>`;
}

export function billingPage(){
 return `<div class="public-page public-billing-page">${pricingComparison()}${billingFAQ()}</div>`;
}
