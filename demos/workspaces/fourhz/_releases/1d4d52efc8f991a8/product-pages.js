import {voiceWorld} from './voice-world.js';
import {voiceGeometry} from './voice-geometry.js';
import {getLocale} from './i18n.js';
import {products,productHref,experienceHref,productIcon} from './product-catalog.js';
import {productIntroductions,introductionFromHash} from './product-introductions.js';

const L=(zh,en)=>getLocale()==='zh-CN'?zh:en;
const text=pair=>L(...pair);
const stories={
 standard:{
  eyebrow:['语音转文字 API','Speech-to-Text API'],title:[['让语音成为文字','Turn speech into text']],
  intro:['将语音精准转化为文字，支持从语音分析到实时语音 AI 的多种应用。<br>所听即所见。','Turn speech into accurate text, powering everything from analytics to real-time voice AI.<br>Every conversation transcribed as it was heard.'],
  tags:[['实时语音转写','Live transcription'],['文本整理','Text cleanup'],['翻译','Translation']],doc:'asr_standard_realtime',
  heading:['说的时候，专注表达。','Stay with the thought.'],body:['临时想到的灵感、一次访谈、一段工作讨论，都可以从一句话开始。不必先准备文件，也不必先研究参数。','A passing idea, an interview, a team discussion. Start with a few words, without preparing an audio file or configuring a workflow.'],
  features:[[['跟上正在发生的对话','Keep up with the conversation'],['边说边查看文字，结束后可以继续编辑与复制。','Watch the words appear, then edit and copy the transcript when you finish.']],[['按需整理或翻译文本','Clean up or translate the text'],['按需开启文本整理或翻译，原始转写与处理结果分别呈现。','Enable cleanup or translation when you need it. Original and processed text remain separate.']],[['已有音频，也能接着用','Bring an existing recording'],['需要时上传音频，并在体验设置中选择相应的处理方式。','Upload an existing recording and choose the processing mode that fits.']]],
  uses:[['灵感速记','Voice notes'],['访谈整理','Interviews'],['内容草稿','First drafts']],closing:['下一句灵感，从开口开始。','Give your next idea a voice.']
 },
 file:{
  eyebrow:['录音文件转写','Pre-recorded Speech-to-Text API'],title:[['录音文件转写','Transcribe a recording'],['让已有音频变成文字','into text']],
  intro:['上传已有录音，转换为文字。处理完成后查看、编辑和复制转写结果。','Upload an existing recording and turn it into text. Review, edit and copy the transcript when processing finishes.'],
  tags:[['录音文件','Recorded audio'],['语音转文字 API','Speech-to-Text API']],doc:'asr_standard_prerecorded',
  heading:['让录音更容易查阅。','Make recordings easier to revisit.'],body:['访谈、会议或其他已有录音，都可以转成便于阅读的文字。','Turn interviews, meetings and other recordings into text you can read.'],
  features:[[['上传已有录音','Upload a recording'],['选择音频文件，提交后查看转写结果。','Choose an audio file and review the transcript after processing.']],[['整理和翻译','Clean up or translate'],['按需使用文本整理或翻译。','Use text cleanup or translation when needed.']],[['保存有用内容','Keep what matters'],['查看并复制转写文字，用于后续整理。','Review and copy the transcript for your next steps.']]],
  uses:[['访谈整理','Interviews'],['会议记录','Meeting notes'],['录音资料','Audio archives']],closing:['让每一段录音，都有迹可循。','Give your recordings a readable form.']
 },
 diarization:{
  eyebrow:['说话人分离','Speaker diarization'],title:[['分清谁说了什么','See who said what'],['按说话人查看文字','in a speaker-labeled transcript']],
  intro:['不只记录说了什么，也分清是谁在说。把多人对话整理成有角色的文字，让讨论的来回有迹可循。','Understand who said what. Turn a conversation into speaker-attributed text, so the back-and-forth stays easy to follow.'],
  tags:[['多人对话','Multiple speakers'],['分角色转写','Speaker labels'],['可选声纹贴名','Optional voice matching']],doc:'asr_diarization_realtime',
  heading:['留下对话的脉络。','Keep the thread of a conversation.'],body:['访谈里的问与答、会议中的不同观点，不应在一整段文字里混在一起。用说话人标记，让每一次表达回到自己的位置。','Questions and answers, different views in a meeting: they should not disappear into one block of text. Speaker labels preserve the shape of the conversation.'],
  features:[[['无需预先录入声纹','No voiceprint enrollment required'],['无需提前录入声纹，也可以按说话人区分对话。','Label speakers without enrolling their voices first.']],[['用已有声纹识别说话人','Identify speakers with saved voiceprints'],['选择已保存的声纹，启用说话人识别与贴名。','Select saved voiceprints to associate known voices with your transcript.']],[['交替发言，按顺序阅读','Follow each exchange'],['在同一份结果中查看不同说话人的内容，保留对话顺序。','Read each speaker’s contributions in their original conversational order.']]],
  uses:[['圆桌讨论','Roundtables'],['双人访谈','Interviews'],['会议记录','Meeting notes']],closing:['听清每个声音，也看懂每个观点。','A clearer view of every voice.']
 },
 target:{
  eyebrow:['指定说话人语音识别','Target Speech Recognition'],title:[['选择目标说话人，','Choose a speaker'],['转写指定发言。','and transcribe their speech']],
  intro:['精准转写指定说话人的语音，有效降低背景噪声、其他人声和重叠发言的干扰。','Transcribe the voice of a single designated speaker while ignoring background noise, interfering voices, and overlapping speech from other people.'],
  tags:[['声纹引导','Voice-guided'],['目标说话人','Target speaker'],['实时体验','Live experience']],doc:'asr_target_realtime',
  heading:['整理指定说话人的发言','Review speech from a specific speaker'],body:['当你只需要采访对象的回答，或只想整理自己的表达，先选择一个声音，再开始一段对话。','When you need one interviewee’s answers or a record of your own thoughts, choose that voice before you begin.'],
  features:[[['录制参考录音或选择已有声纹','Record a voice reference or select a voiceprint'],['连续录制 6–12 秒，即可提交声纹注册。也可以选用已有声纹。','Record for 6–12 seconds to submit a voiceprint, or select one you already saved.']],[['创建声纹后继续转写','Continue to transcription after enrollment'],['从指定说话人转写入口新建声纹后，自动返回体验页面并选中该声纹。','Create a voiceprint from the target-speaker transcription page, then return to the experience with that voiceprint selected.']],[['结果清晰，边界也清晰','Review the result in context'],['识别效果会受到参考录音、噪声和重叠发言影响，请结合实际音频核对。','Reference quality, noise and overlapping speech can affect recognition. Review the result alongside your audio.']]],
  uses:[['定向访谈','Focused interviews'],['个人表达整理','Personal notes'],['多人环境','Shared spaces']],closing:['选择声纹，体验指定说话人转写。','Select a voiceprint to try target-speaker transcription.']
 },
 emotion:{
  eyebrow:['情绪分析','Sentiment Analysis'],title:[['听懂语音对话中的','Understand emotion'],['情绪信息','in speech']],
  intro:['通过分析音频中的情绪线索，识别积极、消极、中性等情绪倾向，并以情绪标签或自然语言描述呈现分析结果。','Analyze audio to determine whether the tone is positive, negative, or neutral, and to identify other emotional states.'],
  tags:[['情绪标签','Emotion labels'],['情绪描述','Emotion description'],['录音即体验','Record to explore']],doc:'e2v',
  heading:['一个入口，两种理解声音的方式。','Two ways to understand a voice.'],body:['需要快速分类时，看情绪标签；想了解表达细节时，看情绪描述。停止录音后同时生成两种结果。','Use emotion labels for a quick overview, or an emotion description for more detail. Stop recording to generate both results.'],
  features:[[['情绪标签，一眼了解','Emotion at a glance'],['查看模型返回的情绪类别与分数，适合整理、筛选和标注录音。','See the returned emotion labels and scores to organize, filter and annotate recordings.']],[['情绪描述，读懂细节','Tone in words'],['用一段文字描述声音的语气与情感，支持中文或英文结果。','Read a description of vocal tone and emotion in Chinese or English.']],[['仅供参考，结合上下文判断','Keep the context'],['分析结果为模型推测，可作为回听线索，不代表对真实心理状态的确定判断。','Treat the analysis as a cue for listening again. It is a model inference, not a definitive assessment of a person’s inner state.']]],
  uses:[['对话复盘','Conversation review'],['素材标注','Audio annotation'],['表达探索','Exploring expression']],closing:['用自己的声音，感受其中的不同。','Explore the feeling in your voice.']
 },
 voices:{
  eyebrow:['声纹库','Voice library'],title:[['录入并管理声纹','Create and manage voiceprints'],['用于转写与说话人识别','for transcription and speaker identification']],
  intro:['录制参考录音并保存声纹，用于指定说话人转写，或在多人转写中识别已知说话人。','Record a voice reference and save a voiceprint for target-speaker transcription or identification of known speakers in a conversation.'],
  tags:[['连续录音','Continuous recording'],['声纹复用','Reusable voices'],['自主管理','Your voice library']],doc:'speaker_management',
  heading:['录一次，在需要时使用。','Introduce a voice. Use it again.'],body:['把录入、选择和管理放在一起。先给声音一个名字，之后在体验中选中它，无需每次重新准备参考音频。','Keep enrollment, selection and management together. Name a voice once and select it in an experience whenever you need a reference.'],
  features:[[['一次连续录音','One continuous recording'],['连续录制 6–12 秒参考录音，提交创建声纹。','Record 6–12 seconds of continuous speech and submit it to create a voiceprint.']],[['在不同能力之间复用','Use across speech experiences'],['在指定说话人转写中选择参考声纹，或在分角色转写中匹配已知说话人。','Select a reference voiceprint for target-speaker transcription, or match known speakers in a speaker-labeled transcript.']],[['随时查看与删除','Manage it when you need to'],['在声纹管理中查看、搜索和删除账户下的声纹。','View, search and delete voiceprints in your account’s voice library.']]],
  uses:[['个人声纹','Personal voiceprints'],['访谈嘉宾','Interview guests'],['固定参与者','Regular participants']],closing:['给你的声音，做一次自我介绍。','Let your voice introduce itself.']
 }
};

function wave(seed=0){return `<div class="fp-wave" aria-hidden="true">${Array.from({length:47},(_,i)=>`<i style="--height:${8+Math.sin(i*.81+seed)**2*(39-Math.abs(i-23)*1.2)}px"></i>`).join('')}</div>`;}
function tabs(items,selected){return `<div class="fp-demo-tabs" role="group" aria-label="${L('切换能力示意','Explore the illustration')}">${items.map((label,i)=>`<button type="button" data-product-example="${i}" aria-pressed="${i===selected}">${label}</button>`).join('')}</div>`;}
const conversation=()=>[
 {who:L('林','Lin'),time:'00:04',line:L('我们把想法再梳理一下。','Let’s bring the ideas together.')},
 {who:L('陈','Chen'),time:'00:08',line:L('好，先从用户的感受开始。','Sure. Let’s start with the experience.')},
 {who:L('林','Lin'),time:'00:12',line:L('每一步，都可以更自然。','Every step can feel more natural.')}
];

function illustration(id,selected=0){
 if(id==='standard'||id==='file'){
  const labels=[L('原始转写','Original'),L('整理后','Refined'),L('翻译','Translation')];
  const copy=[L('嗯，我想，好的体验应该是这样：让每个人都能，怎么说呢，自然地表达自己。','Well, I think a good experience should, you know, help everyone express themselves naturally.'),L('好的体验，让每个人都能自然地表达自己。','A good experience helps everyone express themselves naturally.'),L('A good experience helps everyone express themselves naturally.','好的体验，让每个人都能自然地表达自己。')];
  return `${tabs(labels,selected)}<div class="fp-transcript"><div class="fp-demo-meta"><span>${L('一段关于体验的想法','A thought about experience')}</span><span>00:12</span></div>${wave()}<p class="fp-transcript-words">${copy[selected]}</p><div class="fp-demo-foot"><span class="fp-dot"></span>${labels[selected]}</div></div>`;
 }
 if(id==='diarization'||id==='target'){
  const target=id==='target',labels=target?[L('聚焦林','Focus on Lin'),L('聚焦陈','Focus on Chen')]:[L('全部发言','Everyone'),L('只看林','Lin'),L('只看陈','Chen')];
  return `${tabs(labels,selected)}${target?`<div class="fp-focus-wave"><span class="fp-avatar">${selected?L('陈','C'):L('林','L')}</span>${wave(selected)}<span class="fp-focus-caption">${L('当前聚焦','In focus')}</span></div>`:''}<div class="fp-conversation">${conversation().map((line,i)=>{const speaker=i%2,dim=target?speaker!==selected:selected>0&&speaker!==selected-1;return `<div class="fp-utterance ${dim?'is-muted':''}" data-speaker="${speaker}"><span class="fp-avatar">${line.who.slice(0,1)}</span><div><div class="fp-speaker"><strong>${line.who}</strong><span>${line.time}</span></div><p>${line.line}</p></div></div>`;}).join('')}</div><p class="fp-demo-note">${target?L('保留对话背景，让目标声音更突出。','The conversation stays in view. One voice comes forward.'):L('点击说话人，查看对话中的不同视角。','Choose a speaker to explore their side of the conversation.')}</p>`;
 }
 if(id==='emotion'){
  const quote=L('“太好了，终于等到这一天！”','“Wonderful. I’ve been looking forward to this!”');
  const emotions=`<section class="fp-emotion-labels" aria-labelledby="fp-emotion-labels-title"><h3 class="fp-result-title" id="fp-emotion-labels-title">${L('情绪标签','Emotion labels')}</h3><div class="fp-emotion-orb" data-feeling="1">${productIcon('emotion')}<span>${L('愉悦','Joyful')}</span></div><div class="fp-emotion-bars">${[[L('愉悦','Joyful'),88],[L('平静','Calm'),18],[L('惊讶','Surprised'),26]].map(([label,width])=>`<div><span>${label}</span><i><b style="width:${width}%"></b></i></div>`).join('')}</div></section>`;
  const description=`<section class="fp-caption-paper" aria-labelledby="fp-tone-title"><h3 class="fp-result-title" id="fp-tone-title">${L('情绪描述','Emotion description')}</h3><p>${L('语调轻快上扬，节奏明朗。声音中带着期待与兴奋，表达自然、生动。','The voice rises with a bright, lively rhythm. Hints of anticipation and excitement give the delivery a natural, animated quality.')}</p></section>`;
  return `<p class="fp-quote">${quote}</p><div class="fp-emotion-results">${emotions}${description}</div><p class="fp-demo-note">${L('同一段声音，两种输出示意。','One recording, two illustrative outputs.')}</p>`;
 }
 const names=[L('我的声音','My voice'),L('访谈嘉宾','Interview guest')];
 return `<p class="fp-library-heading">${L('选择一个声音','Choose a voice')}</p><div class="fp-voice-orbit">${productIcon('fingerprint')}<i></i><i></i></div><div class="fp-library">${names.map((name,i)=>`<button type="button" data-product-example="${i}" aria-pressed="${selected===i}"><span class="fp-avatar">${i?L('陈','C'):L('林','L')}</span><span><strong>${name}</strong><small>${L('已录入的声纹示意','Illustrative saved voice')}</small></span><span class="fp-selection-dot" aria-hidden="true"></span></button>`).join('')}</div><p class="fp-demo-note">${L('已选择：','Selected: ')}${names[selected]}</p>`;
}

export function productLocation(product){
 const label=L('其他产品','Other products');
 const links=productIntroductions.filter(item=>item.id!==product.id).map(item=>`<a class="fp-peer-link" data-product-id="${item.id}" href="${item.href}">${text(item.title)}${item.comingSoon?`<span class="fp-peer-status">${L('即将上线','Coming soon')}</span>`:''}</a>`).join('');
 return `<div class="fp-location-row"><nav class="fp-breadcrumb" aria-label="${L('面包屑导航','Breadcrumb')}"><a class="fp-home-link" href="#/home">4Hz</a><span class="fp-location-separator" aria-hidden="true">/</span><span class="fp-current-slot"><span class="fp-product-current" aria-current="page">${text(product.title)}</span></span></nav><nav class="fp-product-peers" aria-label="${label}">${links}</nav><details class="fp-product-switcher"><summary>${label}</summary><nav class="fp-product-switcher-nav" aria-label="${label}">${links}</nav></details></div>`;
}

function relatedProducts(product){
 const story=stories[product.id],current=productIntroductions.findIndex(item=>item.id===product.id);
 const nextProducts=[1,2].map(offset=>productIntroductions[(current+offset+productIntroductions.length)%productIntroductions.length]);
 const scenarios={
  standard:['把访谈、会议或随口想到的灵感，整理成可编辑的文字。','Turn interviews, meetings or a passing idea into text you can edit.'],
  target:['只想整理某一位说话人的发言时，让转写聚焦目标声音。','Focus the transcript on one speaker when you only need their part of a conversation.'],
  diarization:['会议或访谈有多人参与时，按说话人整理每一段发言。','Keep track of who said what in a meeting or an interview with several speakers.'],
  emotion:['回听访谈或挑选录音素材时，进一步了解声音里的情绪与语气。','Explore emotion and tone when reviewing an interview or choosing audio clips.'],
  voices:['需要反复识别同一位说话人时，先录入声纹，之后直接选用。','Save a voiceprint once when you need to recognize the same speaker again.']
 };
 return `<section class="fp-related"><div class="fp-related-intro"><p class="fh-kicker">${L('亲自感受','Try it yourself')}</p><h2>${text(story.closing)}</h2></div><div class="fp-related-options"><h3>${L('继续了解其他功能','Explore more capabilities')}</h3>${nextProducts.map(other=>`<a class="fp-related-card" href="${other.href}"><span class="fp-related-name">${productIcon(other.icon)}<strong>${text(other.title)}</strong></span><span class="fp-related-description">${text(scenarios[other.id]||other.description)}</span><span class="fp-related-action">${L('了解产品','Explore product')}</span></a>`).join('')}</div></section>`;
}

export function productPage(product=products[0]){
 const story=stories[product.id],trial=experienceHref(product),selected=product.experienceCapability?.startsWith('emotion_')?1:0,doc=product.id==='emotion'&&selected?'emotion_sync':story.doc,cta=product.id==='voices'?L('录制我的声纹','Create a voiceprint'):L('开始体验','Try it now');
 return `<div class="fp-page" data-product-page="${product.id}">${productLocation(product)}<section class="fp-hero">${voiceGeometry('product')}<div class="fp-hero-copy"><p class="fh-kicker">${Array.isArray(story.eyebrow)?text(story.eyebrow):story.eyebrow}</p><h1>${text(story.title[0])}${story.title[1]?`<br><em>${text(story.title[1])}</em>`:''}</h1><p class="fp-intro">${text(story.intro)}</p><div class="fh-actions"><a class="fh-button blue" data-product-experience href="${trial}">${productIcon('mic')}<span>${cta}</span></a><a class="fp-doc-link" data-product-doc href="#/docs/${doc}">${L('阅读文档','Read the docs')}</a></div><div class="fp-tags">${story.tags.map(tag=>`<span>${text(tag)}</span>`).join('')}</div></div><figure class="fp-demonstration"><figcaption><span>${productIcon(product.icon)}${text(product.title)}</span><span>${product.id==='emotion'?L('分析示意','Illustrative analysis'):L('交互示意','Interactive illustration')}</span></figcaption><div data-product-illustration>${illustration(product.id,selected)}</div></figure></section><section class="fp-story">${voiceWorld(product.id==='emotion'?'robot':product.id==='target'?'glasses':'car')}<div class="fp-story-heading"><p class="fh-kicker">${L('为真实的表达而设计','Designed for real expression')}</p><h2>${text(story.heading)}</h2><p>${text(story.body)}</p><div class="fp-usecases">${story.uses.map(use=>`<span>${text(use)}</span>`).join('')}</div></div><div class="fp-features">${story.features.map(([heading,body],i)=>`<article><span>0${i+1}</span><div><h3>${text(heading)}</h3><p>${text(body)}</p></div></article>`).join('')}</div></section>${relatedProducts(product)}</div>`;
}

let previousProductNavigation=null;

export function mountProductNavigation(root,{animate=true}={}){
 const current=root.querySelector('.fp-product-current');
 if(!current)return ()=>{};
 const id=root.dataset.productPage,doc=root.ownerDocument||document,view=doc.defaultView||globalThis;
 const reducedMotion=view.matchMedia?.('(prefers-reduced-motion: reduce)');
 const previous=previousProductNavigation;previousProductNavigation=null;
 const continuesProductNavigation=previous&&previous.nextId===id&&Date.now()-previous.disposedAt<=500;
 const peers=root.querySelector('.fp-product-peers');
 const labels=new Map([[id,current],...Array.from(peers?.querySelectorAll?.('.fp-peer-link[data-product-id]')||[],link=>[link.dataset.productId,link])]);
 let animations=[],keyboardDestination=null;
 const stopAnimation=()=>{animations.forEach(animation=>animation.cancel());animations=[];};
 const capturePositions=()=>{
  // A whole-page transition owns movement; keep only navigation/focus state.
  if(!animate)return null;
  if(!peers?.getBoundingClientRect?.().width||view.getComputedStyle?.(peers)?.display==='none')return null;
  const positions=new Map();
  for(const [productId,label] of labels){const rect=label.getBoundingClientRect?.();if(rect?.width>0&&rect.height>0)positions.set(productId,{left:rect.left,top:rect.top});}
  return positions;
 };
 const sameViewport=!previous||!Number.isFinite(previous.viewportWidth)||!Number.isFinite(view.innerWidth)||Math.abs(previous.viewportWidth-view.innerWidth)<32;
 if(animate&&continuesProductNavigation&&previous.id!==id&&previous.positions&&sameViewport&&!reducedMotion?.matches){
  const positions=capturePositions();
  if(positions)for(const [productId,label] of labels){
   const from=previous.positions.get(productId),to=positions.get(productId);
   if(!from||!to||typeof label.animate!=='function')continue;
   const x=from.left-to.left;
   if(Math.abs(x)<.5)continue;
   animations.push(label.animate([{transform:`translateX(${x}px)`,opacity:1},{transform:'translateX(0px)',opacity:1}],{duration:480,easing:'cubic-bezier(.4,0,.2,1)'}));
  }
 }
 const switcher=root.querySelector('.fp-product-switcher');
 const closeSwitcher=(returnFocus=false)=>{switcher.open=false;if(returnFocus)switcher.querySelector('summary')?.focus({preventScroll:true});};
 const switchProduct=event=>{const link=event.target.closest('.fp-peer-link');if(link&&switcher.contains(link)){keyboardDestination=event.detail===0?link.dataset.productId:null;closeSwitcher();}};
 const outsideClick=event=>{if(switcher.open&&!switcher.contains(event.target))closeSwitcher();};
 const keydown=event=>{if(event.key==='Escape'&&switcher.open)closeSwitcher(true);};
 const focusout=event=>{if(switcher.open&&!switcher.contains(event.relatedTarget))closeSwitcher();};
 const resize=()=>{stopAnimation();if(switcher?.open&&view.getComputedStyle?.(switcher)?.display==='none')closeSwitcher();};
 if(switcher&&continuesProductNavigation&&previous.restoreMobileFocus&&view.getComputedStyle?.(switcher)?.display!=='none')switcher.querySelector('summary')?.focus({preventScroll:true});
 view.addEventListener?.('resize',resize);
 reducedMotion?.addEventListener?.('change',stopAnimation);
 if(switcher){switcher.addEventListener('click',switchProduct);switcher.addEventListener('focusout',focusout);doc.addEventListener('click',outsideClick);doc.addEventListener('keydown',keydown);}
 return ()=>{
  const next=introductionFromHash(view.location?.hash||'');
  previousProductNavigation=next?{id,nextId:next.id,disposedAt:Date.now(),viewportWidth:view.innerWidth,positions:capturePositions(),restoreMobileFocus:next.id===keyboardDestination}:null;
  stopAnimation();
  view.removeEventListener?.('resize',resize);
  reducedMotion?.removeEventListener?.('change',stopAnimation);
  if(switcher){switcher.removeEventListener('click',switchProduct);switcher.removeEventListener('focusout',focusout);doc.removeEventListener('click',outsideClick);doc.removeEventListener('keydown',keydown);}
 };
}

export function mountProductPage(root,{animateNavigation=true}={}){
 const id=root.dataset.productPage;
 const click=event=>{const button=event.target.closest('[data-product-example]');if(!button||!root.contains(button))return;const selected=Number(button.dataset.productExample);root.querySelector('[data-product-illustration]').innerHTML=illustration(id,selected);root.querySelector(`[data-product-example="${selected}"]`)?.focus({preventScroll:true});};
 const disposeNavigation=mountProductNavigation(root,{animate:animateNavigation});
 root.addEventListener('click',click);
 return ()=>{root.removeEventListener('click',click);disposeNavigation();};
}
