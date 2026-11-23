import {homeVoiceSignal} from './home-voice-signal.js';
import {voiceWorld} from './voice-world.js';
import {voiceGeometry} from './voice-geometry.js';
import {routeLocation} from './path-navigation.js';
import {tr,getLocale} from './i18n.js';
import {siteFilingMarkup} from './site-filing.js';
import {bindNavigationMenus} from './navigation-menus.js';
import {products,productHref,productIcon} from './product-catalog.js';
import {productIntroductions,introductionFor,introductionFromHash} from './product-introductions.js';
import {homeScene} from './home-scenes.js';
import {homeFilmBackdrop} from './home-film.js';
import {productLocation} from './product-pages.js';
const local = pair => pair[getLocale()==='zh-CN'?0:1];
const productMenuItems = [
 ['detect',['AI 生成语音检测','Audio Deepfake Detection']],
 ['target',['指定说话人语音识别','Target Speech Recognition']],
 ['standard',['语音转文字 API','Speech-to-Text API']],
 ['emotion',['情绪分析','Sentiment Analysis']]
];
const productLinks = current => productMenuItems.map(([id,title])=>{
 const product=introductionFor(id);
 return `<a href="${product.href}" data-product-id="${id}"${id===current?' aria-current="page"':''}><span class="fh-product-icon" aria-hidden="true">${productIcon(product.icon)}</span><span><strong data-product-name>${local(title)}${['detect','target'].includes(id)?` <span class="fh-menu-recommended">${local(['推荐','Recommended'])}</span>`:''}</strong><span>${local(product.description)}</span></span></a>`;
}).join('');
const mobileProductLinks = current => `<div class="fh-mobile-product-list"><span>${t('products')}</span>${productLinks(current)}</div>`;
const resourceLinks = route => [
 ['benchmark',['基准评测','Benchmarks'],'<path d="M5 19V12m7 7V5m7 14V9M3 21h18"/>'],
 ['docs',['文档','Documents'],'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>']
].map(([id,label,icon])=>`<a class="fh-resource-link" href="#/${id}"${route===id?' aria-current="page"':''}><span class="fh-resource-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></span><span>${local(label)}</span></a>`).join('');
const mobileResourceLinks = route => `<div class="fh-mobile-product-list fh-mobile-resource-list"><span>${local(['资源','Resources'])}</span>${resourceLinks(route)}</div>`;

const t = (key, values) => tr('brand.' + key, values);
const headerLogo = '/assets/4hz-logo-brand.svg?v=brandblack';
const wordmarkClass = 'fh-wordmark-4hz fh-wordmark-wide-preview';
const wordmarkWidth = 124;
const action = (label, href, kind='') => `<a class="fh-button ${kind}" href="${href}">${label}</a>`;
const tag = key => `<span class="fh-tag${key==='earlyAccess'?' fh-soon-status':''}">${t(key)}</span>`;

export function signalArt(compact=false,{caption=true,home=false}={}) {
 const waves=Array.from({length:4},(_,row)=>{
  const points=Array.from({length:181},(_,i)=>{
   const x=20+i*2.6, v=i/180;
   const envelope=Math.sin(Math.PI*v)**2;
   // Give the idle brand illustration room to breathe around its blue voice.
   // This is a brand illustration; the live curves are driven by measured audio.
   const baseline=65+row*62+(home?[4,0,-5,-8][row]*envelope:0);
   const amplitude=home?[16,29,14,10][row]:row===1?29:20;
   const frequency=home&&row!==1?64:88;
   const y=baseline+envelope*amplitude*(Math.sin(v*frequency+row)*.65+Math.sin(v*43+row)*.35);
   return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<polyline class="signal-${row}" points="${points}"/>`;
 }).join('');
 return `<div class="fh-signal ${compact?'compact':''} ${home?'fh-signal-home':''}" aria-hidden="true"><svg viewBox="0 0 510 320" fill="none"><defs><pattern id="signal-grid-${home?'home':compact}" width="26" height="26" patternUnits="userSpaceOnUse"><path d="M26 0H0V26" stroke="currentColor" stroke-opacity=".035"/></pattern></defs><rect width="510" height="320" fill="url(#signal-grid-${home?'home':compact})"/>${home?'':'<circle cx="288" cy="127" r="64"/>'}<circle cx="288" cy="127" r="112"/>${waves}${home?'':'<path class="signal-cross" d="M282 15h12m-6-6v12M282 239h12m-6-6v12"/>'}</svg>${caption?`<div class="fh-signal-caption"><span>01 / 4Hz Focus</span><span>${t('signalCaption')}</span></div>`:''}</div>`;
}

function themeControl(){
 const light=globalThis.document?.documentElement?.dataset?.theme==='light';
 const label=light?local(['切换为深色','Switch to dark theme']):local(['切换为浅色','Switch to light theme']);
 return `<button type="button" class="fh-theme-toggle" data-theme-toggle aria-pressed="${light}" aria-label="${label}" title="${label}"><svg class="theme-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></svg><svg class="theme-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg></button>`;
}

export function brandHeader(route,{authenticated=false}={}) {
 const accountLabel=authenticated?local(['控制台','Console']):local(['登录','Log in']);
 const accountHref=authenticated?'#/console/overview':'#/login';
 const accountLink=mobile=>`<a${mobile?'':' class="fh-button fh-account-button"'} data-header-account href="${accountHref}">${accountLabel}</a>`;
 const current=introductionFromHash(routeLocation.hash)?.id;
 const productMenu=`<nav id="fh-product-menu" class="fh-product-panel" aria-label="${t('products')}" hidden><div class="fh-product-panel-inner"><div class="fh-product-panel-card"><span class="fh-product-panel-label">APIs</span><div class="fh-product-menu-grid">${productLinks(current)}</div></div></div></nav>`;
 const resourceMenu=`<nav id="fh-resource-menu" class="fh-product-panel fh-resource-panel" aria-label="${local(['资源','Resources'])}" hidden><div class="fh-product-panel-inner"><div class="fh-product-panel-card"><div class="fh-resource-menu-grid">${resourceLinks(route)}</div></div></div></nav>`;
 const links=`<div class="fh-products ${['products','speech','focus','detect'].includes(route)?'is-current':''}"><button type="button" class="fh-products-toggle" data-product-overview="${productHref(products[0])}" aria-expanded="false" aria-controls="fh-product-menu">${t('products')}<svg class="fh-menu-chevron" viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>${productMenu}</div><a href="#/transcribe" ${['owner','transcribe'].includes(route)?'aria-current="page"':''}>${t('playground')}</a><a href="#/billing" ${route==='billing'?'aria-current="page"':''}>${local(['定价','Pricing'])}</a><div class="fh-resources"><button type="button" class="fh-resources-toggle" aria-expanded="false" aria-controls="fh-resource-menu">${local(['资源','Resources'])}<svg class="fh-menu-chevron" viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>${resourceMenu}</div>`;
 return `<button class="fh-skip" data-brand-scroll="main">${t('skip')}</button><header class="fh-header"><div class="fh-header-inner"><a class="fh-wordmark ${wordmarkClass}" href="#/home" aria-label="4Hz ${t('home')}"><img src="${headerLogo}" alt="4Hz" width="${wordmarkWidth}" height="57"></a><nav class="fh-nav" aria-label="${t('navigation')}">${links}</nav><div class="fh-header-actions">${themeControl()}${accountLink(false)}${action(local(['在线体验','Try 4Hz']),'#/transcribe','blue')}</div><details class="fh-mobile-menu"><summary aria-label="${t('menu')}" aria-expanded="false" data-open-label="${t('menu')}" data-close-label="${getLocale()==='zh-CN'?'关闭菜单':'Close menu'}"><span></span><span></span></summary><nav aria-label="${t('mobileNavigation')}">${accountLink(true)}<a href="#/billing">${getLocale()==='zh-CN'?'定价':'Pricing'}</a><a href="#/transcribe">${t('playground')}</a>${mobileResourceLinks(route)}${mobileProductLinks(current)}</nav></details></div></header>`;
}

export function updateBrandAccount(root,authenticated){
 for(const link of root.querySelectorAll('[data-header-account]')){
  link.textContent=authenticated?local(['控制台','Console']):local(['登录','Log in']);
  link.setAttribute('href',authenticated?'#/console/overview':'#/login');
 }
}

export function brandFooter(languageSelect) {
 const aiLocal=copy=>copy[globalThis.FOURHZ_CONFIG?.region==='cn'?0:1];
 return `<footer class="fh-footer">${voiceWorld('camera')}${voiceWorld('stars')}<div class="fh-footer-main"><div><a href="#/home" class="fh-wordmark ${wordmarkClass}"><img src="${headerLogo}" alt="4Hz" width="${wordmarkWidth}" height="57"></a><p>${t('footerLine')}</p></div><div><span class="fh-kicker">${t('products')}</span>${productIntroductions.map(p=>`<a href="${p.href}">${local(p.title)}</a>`).join('')}</div><div><span class="fh-kicker">${t('developers')}</span><a href="/discover/index.html">${local(['产品指南','Product guides'])}</a><a href="#/docs">${local(['资源','Resources'])}</a><a href="#/transcribe">${t('playground')}</a><a href="#/billing">${getLocale()==='zh-CN'?'定价':'Pricing'}</a><a href="#/status">${getLocale()==='zh-CN'?'服务状态':'Status'}</a></div><div><span class="fh-kicker">${t('platform')}</span><a href="#/privacy">${t('dataPrivacy')}</a><a href="#/console/overview">${getLocale()==='zh-CN'?'开发者控制台':'Console'}</a></div><div><span class="fh-kicker">${aiLocal(['供 AI 读取','For AI agents'])}</span><a href="${aiLocal(['/llms/pricing.zh-CN.md','/llms/pricing.md'])}">${aiLocal(['价格.md','pricing.md'])}</a><a href="${aiLocal(['/llms/models.zh-CN.md','/llms/models.md'])}">${aiLocal(['模型.md','models.md'])}</a><a href="${aiLocal(['/llms.zh-CN.txt','/llms.txt'])}">llms.txt</a></div>${languageSelect?`<div class="fh-footer-language">${languageSelect}</div>`:''}</div><div class="fh-footer-bottom"><span>© ${new Date().getFullYear()} 4Hz</span><span>${t('preview')}</span><span>${t('footerNote')}</span>${siteFilingMarkup()}</div></footer>`;
}

export function brandHomeIntro() {
 return `<section class="fh-home-intro fh-home-film-hero" aria-labelledby="home-intro-title">${homeFilmBackdrop(getLocale())}<div class="fh-home-intro-inner"><h1 id="home-intro-title">${local(['<span>语音转写</span><em>与声音分析</em>','Speech transcription <em>and voice analysis</em>'])}</h1><p class="fh-home-intro-copy">${local(['4Hz 可以把实时语音和录音转成文字。你可以跟踪采访里每个人的发言、回听一句话的语气，或检查一段声音是否有合成迹象。','4Hz turns live speech and audio files into text. Use it to follow individual speakers in an interview, explore how a line was delivered, or check a clip for signs of synthetic speech.'])}</p><div class="fh-actions"><a class="fh-button blue" href="#/transcribe">${local(['开始体验','Try it now'])}</a><a class="fh-button fh-button-outline" href="#/docs/start">${local(['开始接入','Start building'])}</a><a class="fh-text-link" href="#speech-ai-guide">${local(['阅读语音工具指南','Explore the speech tools'])}</a></div>${homeVoiceSignal(getLocale())}</div></section>`;
}

// The homepage uses the same trial controller as Playground, with a quieter layout.
export function brandTrialOptions() {
 return {
  presentation:'hero',
  intro:`<p class="fh-kicker">${t('eyebrow')}</p><h1>${t('heroFirst')}<br><em>${t('heroSecond')}</em></h1><p class="fh-hero-copy">${t('heroCopy')}</p>`,
  // Explicitly illustrative: only measured audio is used once capture begins.
  idle:`<figure class="fh-home-signal">${signalArt(false,{caption:false,home:true})}<figcaption><span>01 / 4Hz Rhythm</span><span>${t('homeSignalCaption')}</span></figcaption></figure>`,
  title:t('live'),audioNote:t('homeAudioNote'),editLabel:t('homeEdit')
 };
}

export function brandHome() {
 return `<section class="fh-home-experience" id="live-demo" aria-label="${t('live')}"><div id="trial-root"></div></section>
 <section class="fh-capabilities"><div class="fh-section-heading"><div><p class="fh-kicker">${local(['从声音，到理解','From voice to understanding'])}</p><h2>${local(['每一种声音，都有更多可能。','More ways to understand a voice.'])}</h2></div><a class="fh-text-link" href="#/transcribe">${t('playground')} </a></div><div class="fh-capability-grid">${productIntroductions.map((p,i)=>`<a href="${p.href}"${p.id==='target'?' class="is-recommended"':''}><div><span class="fh-product-icon">${productIcon(p.icon)}</span><span class="fh-capability-number">0${i+1}</span></div><h3>${local(p.title)}${p.id==='target'?`<span class="fh-recommendation">${t('recommended')}</span>`:''}</h3><p>${local(p.description)}</p></a>`).join('')}</div></section><section class="fh-difference"><div class="fh-section-heading"><div><p class="fh-kicker">${t('beyond')}</p><h2>${t('differenceTitle')}</h2></div><p>${t('differenceIntro')}</p></div><div class="fh-product-grid"><article class="fh-focus-card"><div class="fh-card-top"><span class="fh-kicker">4Hz Focus</span>${tag('previewTag')}</div><h3>${t('focusTitle')}</h3><p>${t('focusBody')}</p><div class="fh-focus-diagram" aria-hidden="true"><span>${t('voices')}</span><div class="fh-tracks"><i></i><i></i><i></i></div><span class="fh-target-label">${t('yourVoice')}</span></div><a class="fh-text-link" href="#/products/target-speaker">${local(['了解 4Hz Focus','Explore 4Hz Focus'])}</a></article><article class="fh-detection-card"><div class="fh-card-top"><span class="fh-kicker">${t('detection')}</span>${tag('earlyAccess')}</div><h3>${t('detectionTitle')}</h3><p>${t('detectionBody')}</p><div class="fh-detection-diagram" aria-hidden="true"><svg class="fh-spectrum" viewBox="0 0 480 80" preserveAspectRatio="none">${Array.from({length:48},(_,i)=>{const h=13+Math.abs(Math.sin(i*1.7)*Math.cos(i*.21))*51;return `<rect x="${i*10}" y="${(80-h)/2}" width="6" height="${h}"/>`;}).join('')}</svg><span>${t('signalDetail')}</span></div><a class="fh-text-link" href="#/detect">${t('exploreDetection')}</a></article></div></section>
 <section class="fh-build fh-developer-entry" id="home-build"><div><p class="fh-kicker">${local(['开发者','For developers'])}</p><h2>${local(['从第一次请求，<br>到你的产品。','From first request<br>to your product.'])}</h2><p>${local(['选择 API，获取 API Key，运行示例。','Choose an API, get your key, and run your first request.'])}</p><div class="fh-actions"><a class="fh-button blue" href="#/docs/start">${local(['开始接入','Start building'])}</a><a class="fh-text-link" href="#/docs">${local(['API 文档','API reference'])}</a></div></div><ol class="fh-build-steps"><li><span>01</span><div><h3>${local(['选择 API','Choose your API'])}</h3><p>${local(['按任务选择模型和接口。','Find the model and endpoint for your task.'])}</p></div></li><li><span>02</span><div><h3>${local(['获取 API Key','Get an API key'])}</h3><p>${local(['在控制台创建密钥，用于鉴权。','Create a key in the console to authenticate requests.'])}</p></div></li><li><span>03</span><div><h3>${local(['运行示例','Run an example'])}</h3><p>${local(['使用接口文档中的示例，对照返回结果。','Use the documented example and inspect the response.'])}</p></div></li></ol></section>
 <section class="fh-philosophy fh-brand-story" aria-labelledby="home-philosophy-title"><p class="fh-kicker">${local(['为什么是 4Hz？','Why 4Hz?'])}</p><h2 id="home-philosophy-title">${local(['源于语音的节律，<br>服务真实的对话。','Inspired by the rhythm of speech.<br>Built for real conversations.'])}</h2><div class="fh-brand-story-copy"><p>${local(['每一段对话都有自己的节律。我们停顿思考，轮流开口，语气也随着情绪而变化。文字只讲了故事的一部分，说话的方式还传递着更多。','Every conversation has a rhythm. We pause to think, take turns to speak, and change our tone as feelings shift. Words tell part of the story. How we say them carries more.'])}</p><p>${local(['四赫兹意味着每秒四个周期。想象在一秒内说出“Can you hear me?”——四个音节，一秒钟。4Hz 的名字正是从这种口语节律中获得灵感。我们打造语音 AI 模型，帮助你理解文字，也理解文字背后的声音。','Four hertz means four cycles per second. Imagine saying “Can you hear me?” in one second—four syllables, one second. Our name takes inspiration from this rhythm of spoken language. We build voice AI models to help you understand both the words and the voices behind them.'])}</p></div><div class="fh-actions"><a class="fh-button blue" href="#/transcribe">${local(['开始体验','Try it now'])}</a><a class="fh-text-link" href="#/docs">${local(['查看 API 文档','View API docs'])}</a></div></section>`;
}

export function brandPlayground(mode) {
 const focus=mode==='owner';
 return `<div class="fh-workspace-head"><div><p class="fh-kicker">${t('playground')} / ${focus?'4Hz Focus':t('speech')}</p><h1>${t(focus?'focusOnMe':'live')}</h1><p>${t(focus?'focusIntro':'liveIntro')}</p></div><a href="#/docs" class="fh-text-link">${t('apiDocs')}</a></div><nav class="fh-playground-nav" aria-label="${t('products')}"><a href="#/transcribe" ${!focus?'aria-current="page"':''}>${t('live')}</a><a href="#/owner" ${focus?'aria-current="page"':''}>${t('focusOnMe')}</a></nav><div id="trial-root"></div><div class="fh-workspace-notes"><span>${t('localResult')}</span><a href="#/privacy">${t('dataPrivacy')} </a></div>`;
}

export function brandProduct(kind) {
 const focus=kind==='focus';
 if(!focus)return detectionProduct();
 return `<section class="fh-product-hero"><p class="fh-kicker">${focus?'4Hz Focus':t('detection')}</p><h1>${t(focus?'focusProductTitle':'detectionProductTitle')}</h1><p>${t(focus?'focusProductBody':'detectionProductBody')}</p><div class="fh-actions">${focus?action(t('tryFocus'),'#/owner','blue'):tag('earlyAccess')}<a class="fh-text-link" href="#/docs">${t('apiDocs')} </a></div></section><section class="fh-product-detail"><div>${focus?signalArt(true):`<div class="fh-detection-orbit" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`}</div><div><p class="fh-kicker">${t('howItWorks')}</p>${[1,2,3].map(i=>`<article><span>0${i}</span><div><h3>${t((focus?'focusStep':'detectStep')+i)}</h3><p>${t((focus?'focusStep':'detectStep')+i+'Body')}</p></div></article>`).join('')}</div></section><aside class="fh-availability"><strong>${t('availability')}</strong><p>${t(focus?'focusBoundary':'detectionBoundary')}</p>${action(t('tryLive'),'#/transcribe')}</aside>`;
}

function detectionProduct(){
 const outcomes=[
  [['疑似 AI 生成','Possibly AI-generated'],['存在合成线索，建议进一步核验。','Signs of AI-generated speech were found. Further review is recommended.']],
  [['未见明显合成迹象','No clear signs of AI-generated speech'],['未检出明显线索，但不能保证音频真实。','No clear cues were found. This is not a guarantee of authenticity.']],
  [['无法判断','Inconclusive'],['信息不足，保留不确定性。','There is insufficient information to reach a conclusion.']],
 ];
 const notes=[
  ['鉴伪结果不用于确认某个人的身份。“疑似 AI 生成”不等于已证实音频系伪造；未检出明显线索也不保证来自真人。噪声、压缩、重录和片段过短，以及模型适用范围，都会影响判断，请结合原始音频与来源复核。','Results do not identify a person or prove that audio is genuine or fabricated. Finding no clear synthesis cues does not guarantee a human source. Noise, compression, re-recording, short clips and model scope can affect the analysis. Review the original audio and its source together.'],
  ['Beta 已开放：支持录音、上传音频和同步检测接口，可使用当前 4Hz API Key 体验。','Now in beta. Record or upload audio, or use the synchronous detection API with your current 4Hz API key.'],
 ];
 return `<div class="fh-authenticity-page" data-product-page="detect">
 ${productLocation(introductionFor('detect'))}
 <section class="fh-authenticity-hero" aria-labelledby="detection-title">${voiceGeometry('product')}<div class="fh-authenticity-copy"><p class="fh-kicker">${local(['AI 生成语音检测','Audio Deepfake Detection'])}</p><h1 id="detection-title">${local(['检测是否为 AI 生成的音频','Detect AI-generated audio'])}</h1><p class="fh-authenticity-intro">${local(['分析录音中的 AI 合成线索，帮助筛选需要进一步核验的音频。结果供音频审核和来源核验参考。','Analyze recordings for signs of AI-generated speech to identify audio that needs further review. Results support audio review and source verification.'])}</p><div class="fh-authenticity-status"><a href="#/transcribe?capability=deepfake&transport=sync">${productIcon('mic')}<span>${local(['开始体验','Try it now'])}</span></a><a href="#/docs/deepfake">${local(['接口文档','API documentation'])}</a><span>${local(['概念示意，并非真实检测结果','Concept illustration, not an actual detection result'])}</span></div></div><div class="fh-authenticity-illustration">${homeScene('detect',`${local(['AI 生成语音检测','Audio Deepfake Detection'])}`)}</div></section>
 <section class="fh-authenticity-overview" aria-labelledby="detection-overview">
  <div class="fh-authenticity-summary"><p class="fh-kicker">${local(['声音来源核验','Voice origin review'])}</p><h2 id="detection-overview">${local(['分析 AI 合成线索，<br>辅助核验音频来源。','Analyze signs of AI-generated speech.<br>Support audio source review.'])}</h2><p>${local(['用于音频内容审核、素材来源核验和生成语音研究。通过分析 AI 合成线索，筛选需要进一步复核的录音；请结合原始音频、来源和上下文判断。','Use the analysis for audio content review, source verification, and research on generated speech. Identify recordings that need further review, and assess the results alongside the original audio, its source, and context.'])}</p><div class="fh-authenticity-process"><small>${local(['使用方式','How it works'])}</small><ol>${[['录音或上传','Record or upload'],['查看结果','Read the result'],['结合来源复核','Review the source']].map(step=>`<li>${local(step)}</li>`).join('')}</ol></div></div>
  <div class="fh-authenticity-outcomes"><p class="fh-kicker">${local(['你会得到什么','What you will get'])}</p><dl>${outcomes.map(([heading,body])=>`<div><dt>${local(heading)}</dt><dd>${local(body)}</dd></div>`).join('')}</dl></div>
  <aside class="fh-authenticity-notes" aria-label="${local(['使用说明','Usage notes'])}"><span>${local(['使用说明','Usage notes'])}</span><div>${notes.map(note=>`<p>${local(note)}</p>`).join('')}</div></aside>
 </section>
 <nav class="fh-authenticity-related-links" aria-label="${local(['继续了解','Continue exploring'])}"><span>${local(['继续了解','Continue exploring'])}</span>${['standard','emotion'].map(id=>{const product=products.find(item=>item.id===id);return `<a href="${productHref(product)}">${local(product.title)}</a>`;}).join('')}</nav>
 </div>`;
}

export function brandInfo(page) {
 if(page==='pricing')return `<section class="fh-info-heading"><p class="fh-kicker">${t('pricing')}</p><h1>${t('pricingTitle')}</h1><p>${t('pricingIntro')}</p></section><div class="fh-price-grid"><section><p class="fh-kicker">${t('browserTrial')}</p><h2>${t('free')}</h2><p>${t('freeBody')}</p><ul><li>${t('free1')}</li><li>${t('free2')}</li><li>${t('free3')}</li></ul>${action(t('tryLive'),'#/transcribe','blue')}</section><section><p class="fh-kicker">${t('apiAccess')}</p><h2>${t('buildWithFourHz')}</h2><p>${t('apiPricingBody')}</p><ul><li>${t('apiPricing1')}</li><li>${t('apiPricing2')}</li><li>${t('apiPricing3')}</li></ul>${action(t('apiGuide'),'#/developer')}</section></div>`;
 if(page==='company')return `<section class="fh-info-heading"><p class="fh-kicker">${t('about')}</p><h1>${t('companyTitle')}</h1><p>${t('companyIntro')}</p></section><section class="fh-values">${['understand','focus','trust'].map((key,i)=>`<article><span class="fh-kicker">0${i+1}</span><h2>${t(key==='focus'?'focusTitleCompany':key+'Title')}</h2><p>${t(key==='focus'?'focusBodyCompany':key+'Body')}</p></article>`).join('')}</section><section class="fh-last-call"><h2>${t('closing')}</h2>${action(t('tryLive'),'#/transcribe','blue')}</section>`;
 return `<section class="fh-info-heading"><p class="fh-kicker">${t('dataPrivacy')}</p><h1>${t('privacyTitle')}</h1><p>${t('privacyIntro')}</p></section><div class="fh-prose">${['audio','reference','transcript','limits','account'].map(key=>`<section><h2>${t(key+'PrivacyTitle')}</h2><p>${t(key+'PrivacyBody')}</p></section>`).join('')}<a href="#/transcribe" class="fh-text-link">${t('backToPlayground')} </a></div>`;
}

export function bindBrandUI(root=document) {
 root.querySelectorAll('[data-brand-scroll]').forEach(button=>button.addEventListener('click',()=>{
  const target=document.getElementById(button.dataset.brandScroll);
  if(!target)return;
  target.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
  const focus=target.querySelector('[data-trial="start"]')||target;
  if(!focus.hasAttribute('tabindex')&&focus.tagName!=='BUTTON')focus.setAttribute('tabindex','-1');
  focus.focus({preventScroll:true});
 }));
 bindNavigationMenus(root);
}
