import {voiceWorld} from './voice-world.js';
import {mountSamplePlayer,sampleChoices,sampleVoices as voices,sampleFeelings as feelings,sampleSourceTextFor,sampleVoicesFor,sampleFeelingsFor} from './home-sample-player.js';
const sceneOrder=['focus','detect','emotion'];
const speaker='<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path class="fm-sound-waves" d="M16 8c2 2 2 6 0 8m3-11c4 4 4 10 0 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path class="fm-sound-muted" d="m16 9 6 6m0-6-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const words=value=>{const chinese=/[\u3400-\u9fff]/u.test(value);return (chinese?Array.from(value):value.split(' ')).map(word=>`<span>${word}</span>`).join(chinese?'':' ');};

// Illustrative, deterministic animation; never enters the real result pipeline.
export function homeDemoFrame(milliseconds){
 const time=((milliseconds%15000)+15000)%15000,scene=sceneOrder[Math.min(2,Math.floor(time/5000))],age=time%5000;
 return {scene,age,progress:age/5000,words:Math.min(1,Math.max(0,(age-350)/1500)),phase:age<650?'input':age<2100?'processing':'result'};
}

export function homeFilmBackdrop(locale='en'){
 const L=(zh,en)=>locale==='zh-CN'?zh:en;
 const voices=sampleVoicesFor(locale),feelings=sampleFeelingsFor(locale);
 return `${voiceWorld('stars')}<audio data-home-film preload="none" muted hidden></audio>
 <div class="fm-stage" data-film-stage data-locale="${locale}" data-scene="focus" data-phase="input" data-running="true">
  <div class="fm-tabs" role="tablist" aria-label="${L('探索语音演示','Explore the animated product demo')}">
   <button type="button" id="fm-focus-tab" role="tab" aria-selected="true" aria-controls="fm-focus" data-film-scene="focus"><span>01</span> ${L('只听你说','Only your voice')}<i></i></button>
   <button type="button" id="fm-detect-tab" role="tab" aria-selected="false" aria-controls="fm-detect" tabindex="-1" data-film-scene="detect"><span>02</span> ${L('真人还是合成？','Human or AI?')}<i></i></button>
   <button type="button" id="fm-emotion-tab" role="tab" aria-selected="false" aria-controls="fm-emotion" tabindex="-1" data-film-scene="emotion"><span>03</span> ${L('感受语气','Feel the tone')}<i></i></button>
  </div>
  <div class="fm-panel fm-focus-panel" id="fm-focus" role="tabpanel" aria-labelledby="fm-focus-tab">
   <div class="fm-status fm-status-only"><i></i><span data-film-focus-status>${L('听见三个声音','Hearing 3 voices')}</span></div>
   <div class="fm-flow">
    <svg class="fm-connectors" viewBox="0 0 500 210" preserveAspectRatio="none" fill="none" aria-hidden="true"><path d="M180 35C224 35 216 105 260 105M180 105H260M180 175C224 175 216 105 260 105"/><path class="fm-current" d="M180 35C224 35 216 105 260 105" data-film-path/><path class="fm-filtered-link" d="M292 105H350"/><path class="fm-filtered-pulse" d="M292 105H350"/></svg>
    <div class="fm-voices" role="group" aria-label="${L('选择样例中的说话人','Choose a voice in this illustrative demo')}">${voices.map((v,i)=>`<button type="button" class="fm-voice" data-film-voice="${i}" aria-pressed="${i===0}" style="--voice-index:${i}"><span class="fm-avatar">${v.initial}</span><span><strong>${v.name}</strong><span>${v.text}</span></span><i aria-hidden="true"></i></button>`).join('')}</div>
    <div class="fm-engine"><span class="fm-engine-ring" aria-hidden="true"></span><span class="fm-engine-core"><img class="fm-engine-logo" src="/assets/4hz-logo-brand.svg?v=brandblack" alt="4Hz" width="56" height="26"></span></div>
    <button type="button" class="fm-target-person" data-sample-speaker="0" aria-label="${L('播放目标说话人的声音','Play the target speaker')}"><span class="fm-target-kicker" data-film-target-label>${L('目标说话人','Target speaker')}</span><span class="fm-target-avatar" data-film-target-avatar>${voices[0].initial}</span><strong data-film-target-name>${voices[0].name}</strong><svg class="fm-target-wave" viewBox="0 0 120 24" fill="none" aria-hidden="true"><path d="M0 12h12l5-4 6 11 7-17 8 21 7-17 6 8 5-3 7 4 6-7 7 10 6-14 7 15 7-7h16"/></svg></button>
   </div>
   <div class="fm-selected-output"><div class="fm-output-connector" aria-hidden="true"></div><div class="fm-result"><div><span data-film-transcript-label>${L('你的转写 · 中文译文','YOUR TRANSCRIPT')}</span><span class="fm-result-check">✓</span></div><p data-film-words>${words(voices[0].text)}</p><small>${L("只保留选中说话人的文字。","Only the selected speaker\u2019s words.")}</small></div>
   </div><p class="fm-hint">${L('点击说话人试听英文原声，文字为中文译文。','Select a speaker to hear their voice.')}</p>
  </div>
  <div class="fm-panel fm-detect-panel" id="fm-detect" role="tabpanel" aria-labelledby="fm-detect-tab" hidden>
   <div class="fm-status fm-status-only"><i></i><span data-film-detect-status>${L('查看样例','Inspecting the sample')}</span></div>
   <div class="fm-scan-card"><div class="fm-sample-meta"><span>${L('语音样例 · 中文译文','VOICE SAMPLE')}</span><span>${L('示意','ILLUSTRATIVE')}</span></div><p data-film-source-words>“${sampleSourceTextFor(locale)}”</p><div class="fm-scan-grid" aria-hidden="true">${Array.from({length:24},(_,i)=>`<i style="--cell:${i};--level:${[.15,.35,.55,.2,.7,.4][i%6]}"></i>`).join('')}<span class="fm-scan-line"></span></div></div>
   <div class="fm-detection-result"><span class="fm-result-tag">${L('已知的样例来源','KNOWN SAMPLE SOURCE')}</span><h3 data-film-source-label>${L('真人录音','Recorded voice')}</h3><p data-film-source-note>${L('公开有声书的英文原声录音。','LibriSpeech / LibriVox recording.')}</p><span class="fm-detection-mark" aria-hidden="true">◎</span></div>
   ${sampleChoices('detect',locale)}<p class="fm-hint">${L('英文原声对比，非实时鉴伪。','Known sources, not live detection.')} <button type="button" class="fm-sources-link" data-sources-open>${L('音频来源','Audio sources')}</button></p>
  </div>
  <div class="fm-panel fm-emotion-panel" id="fm-emotion" role="tabpanel" aria-labelledby="fm-emotion-tab" hidden>
   <div class="fm-status fm-status-only"><i></i><span data-film-emotion-status>${L('聆听语气','Listening for tone')}</span></div>
   <div class="fm-emotion-source"><div class="fm-sample-meta"><span>${L('语音样例 · 中文译文','VOICE SAMPLE')}</span><span>${L('示意','ILLUSTRATIVE')}</span></div><p data-film-emotion-words>${words(feelings[0].text)}</p><div class="fm-emotion-cues" data-film-emotion-cues>${feelings[0].cues.map((cue,i)=>`<span style="--cue-index:${i}">${cue}</span>`).join('')}</div></div>
   <div class="fm-emotion-result"><div><span class="fm-result-tag">${L('情绪','EMOTION')}</span><strong data-film-emotion-label>${L('喜悦','Joy')}</strong></div><div><span class="fm-result-tag">${L('语气','TONE')}</span><p data-film-emotion-tone>${feelings[0].tone}</p></div></div>
   <div class="fm-feelings" role="group" aria-label="${L('选择情绪样例','Choose an illustrative tone')}">${feelings.map((feeling,i)=>`<button type="button" data-film-feeling="${i}" aria-pressed="${i===0}">${feeling.name}</button>`).join('')}</div>
   <p class="fm-hint">${L("英文语气样例 · 非实时情绪分析。","Prepared tone samples \u00b7 Not live emotion analysis.")}</p>
  </div>
 </div>
 <dialog class="fm-sources-dialog" aria-labelledby="fm-sources-title" data-sources-dialog>
  <div class="fm-sources-header"><h2 id="fm-sources-title">${L('音频来源','Audio sources')}</h2><button type="button" data-sources-close aria-label="${L('关闭','Close')}">×</button></div>
  <p>${L('这些音频是预先准备的试听样例，不是实时模型结果。','These are pre-recorded listening samples, not live model results.')}</p>
  <h3>${L('真人录音','Recorded voice')}</h3>
  <p>${L('样本 1272-128104-0001 来自 LibriSpeech，原始录音为 LibriVox 有声读物。语料由 Vassil Panayotov 在 Daniel Povey 协助下整理。音频经过重采样和音量归一化，内容未改变。','Sample 1272-128104-0001 is from LibriSpeech, derived from LibriVox audiobooks. The corpus was prepared by Vassil Panayotov with assistance from Daniel Povey. The audio was resampled and gain normalized; spoken content is unchanged.')}</p>
  <p><a href="https://www.openslr.org/12" target="_blank" rel="noopener">${L('LibriSpeech 来源','LibriSpeech source')}</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a></p>
  <h3>${L('合成语音','Synthetic voices')}</h3>
  <p>${L('合成语音为演示制作，未克隆任何人的声音。试听音频由网站本地提供。','Synthetic voices were created for demonstration; no person’s voice was cloned. Audio is served locally.')}</p>
 </dialog>
 <div class="fh-film-footer"><p>${L('交互样例','Interactive samples')} <span>·</span> ${L('预录制音频','Pre-recorded audio')}</p><p class="sample-error" data-sample-error hidden>${L('音频暂不可用，请点击试听重试。','Audio unavailable. Select a sample to try again.')}</p><div class="fh-film-controls" role="group" aria-label="${L('动画控制','Animation controls')}"><button type="button" data-film-sound aria-label="${L('打开声音','Turn sound on')}" aria-pressed="false">${speaker}<span>${L('已静音','Sound off')}</span></button></div></div>`;
}

export function mountHomeFilm(root,{onSceneChange=()=>{},canSelect=()=>true,initialScene='focus'}={}){
 const audio=root.querySelector('[data-home-film]');if(!audio)return ()=>{};
 const hero=audio.closest('.fh-home-film-hero'),stage=hero.querySelector('[data-film-stage]');
 const locale=stage.dataset.locale||'en',L=(zh,en)=>locale==='zh-CN'?zh:en,voices=sampleVoicesFor(locale),feelings=sampleFeelingsFor(locale);
 const sound=hero.querySelector('[data-film-sound]');
 const sourcesDialog=hero.querySelector('[data-sources-dialog]'),sourcesOpen=hero.querySelector('[data-sources-open]'),sourcesClose=hero.querySelector('[data-sources-close]');
 const targetLabel=hero.querySelector('[data-film-target-label]'),targetName=hero.querySelector('[data-film-target-name]'),targetAvatar=hero.querySelector('[data-film-target-avatar]'),targetPerson=hero.querySelector('.fm-target-person');
 const tabs=[...hero.querySelectorAll('[data-film-scene]')],voiceButtons=[...hero.querySelectorAll('[data-film-voice]')],feelingButtons=[...hero.querySelectorAll('[data-film-feeling]')];
 const panels={focus:hero.querySelector('#fm-focus'),detect:hero.querySelector('#fm-detect'),emotion:hero.querySelector('#fm-emotion')};
 const wordLine=hero.querySelector('[data-film-words]'),label=hero.querySelector('[data-film-transcript-label]');
 const focusStatus=hero.querySelector('[data-film-focus-status]'),detectStatus=hero.querySelector('[data-film-detect-status]');
 const path=hero.querySelector('[data-film-path]');
 const emotionWords=hero.querySelector('[data-film-emotion-words]'),emotionCues=hero.querySelector('[data-film-emotion-cues]');
 const emotionLabel=hero.querySelector('[data-film-emotion-label]'),emotionTone=hero.querySelector('[data-film-emotion-tone]'),emotionStatus=hero.querySelector('[data-film-emotion-status]');
 const sourceLabel=hero.querySelector('[data-film-source-label]'),sourceNote=hero.querySelector('[data-film-source-note]');
 let emotionNodes=[...emotionWords.querySelectorAll('span')],wordNodes=[...wordLine.querySelectorAll('span')];
 const events=new AbortController(),{signal}=events,reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let wantsMotion=!reduced.matches,visible=true,disposed=false,frame=0,last=0,selected=0,currentScene='',focusedWithin=false,held=false,interactionLocked=false,player;
 let elapsed=sceneOrder.indexOf(initialScene)*5000+(reduced.matches?2600:0),sampleState=null,feelingIndex=-1,voiceIndex=-1;
 const running=()=>wantsMotion&&visible&&!document.hidden&&!disposed;
 function syncControls(){
  const enabled=sampleState?.enabled||false;
  sound.setAttribute('aria-pressed',String(enabled));sound.setAttribute('aria-label',enabled?L('关闭声音','Turn sound off'):L('打开声音','Turn sound on'));sound.querySelector('span').textContent=enabled?L('声音已开启','Sound on'):sampleState?.blocked?L('点击开启声音','Enable sound'):L('已静音','Sound off');
  stage.dataset.held=String(held);stage.dataset.running=String(running());
 }
 function paint(){
  const state=homeDemoFrame(elapsed);
  if(state.scene!==currentScene){
   currentScene=state.scene;stage.dataset.scene=currentScene;
   for(const [key,panel] of Object.entries(panels))panel.hidden=key!==currentScene;
   tabs.forEach(button=>{const active=button.dataset.filmScene===currentScene;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
   player?.scene(currentScene);onSceneChange(currentScene);
  }
  const listening=sampleState?.gallerySpeaker==null&&sampleState?.scene===currentScene&&sampleState.started;
  const progress=listening?sampleState.progress:state.words;
  const phase=listening?(progress>=.98?'result':'processing'):state.phase;
  stage.dataset.phase=phase;stage.dataset.samplePlaying=String(!!sampleState?.playing&&sampleState?.gallerySpeaker==null);stage.dataset.listening=listening?'true':'false';stage.dataset.focusMode=sampleState?.mode||'solo';
  stage.style.setProperty('--scene-progress',String(listening?progress:state.progress));
  if(currentScene==='focus')wordNodes.forEach((word,i)=>word.classList.toggle('is-visible',i<Math.ceil(progress*wordNodes.length)));
  if(currentScene==='emotion'){
   emotionNodes.forEach((word,i)=>word.classList.toggle('is-visible',i<Math.ceil(progress*emotionNodes.length)));
   stage.style.setProperty('--emotion-progress',String(listening?progress:Math.min(1,state.age/2100)));
   emotionStatus.textContent=listening?(sampleState.playing?L('正在试听：','Listening to ')+feelings[sampleState.feeling].name:L('样例结束','Sample complete')):phase==='result'?L('结合语境理解情绪','Emotion in context'):phase==='processing'?L('读取声音线索','Reading vocal cues'):L('聆听语气','Listening for tone');
  }
  focusStatus.textContent=sampleState?.mode==='mix'?L('输入全部声音','All voices · Input'):phase==='input'?L('听见三个声音','Hearing 3 voices'):phase==='processing'?L('正在聚焦：','Focusing on ')+voices[selected].name:voices[selected].name+L(' 已选中',' in focus');
  detectStatus.textContent=listening?L('对比已知样例','Comparing known samples'):L('选择样例','Choose a sample');
 }
 function tick(now){
  frame=0;if(!running())return;
  const next=elapsed+(last?Math.min(now-last,100):0);
  elapsed=(held||focusedWithin)&&Math.floor(next/5000)!==Math.floor(elapsed/5000)?Math.floor(elapsed/5000)*5000:next;
  elapsed%=15000;last=now;paint();frame=requestAnimationFrame(tick);
 }
 function visibility(){cancelAnimationFrame(frame);frame=0;last=0;if(running())frame=requestAnimationFrame(tick);syncControls();}
 function hold(){held=true;syncControls();}
 function chooseScene(scene,fromPlayer=false){
  if(!canSelect()||!sceneOrder.includes(scene))return;
  hold();elapsed=sceneOrder.indexOf(scene)*5000+(reduced.matches||!wantsMotion?2600:0);last=0;
  if(!fromPlayer)player?.scene(scene,{manual:true});paint();
 }
 function applySelection(state){
  selected=state.speaker;
  targetLabel.textContent=state.mode==='mix'?L('全部说话人','All speakers'):L('目标说话人','Target speaker');
  targetName.textContent=state.mode==='mix'?L('三个声音','Three voices'):voices[selected].name;
  targetAvatar.textContent=state.mode==='mix'?'3':voices[selected].initial;
  targetPerson.dataset.sampleSpeaker=String(selected);
  voiceButtons.forEach((voice,i)=>voice.setAttribute('aria-pressed',String(i===selected)));
  if(voiceIndex!==selected){voiceIndex=selected;wordLine.innerHTML=words(voices[selected].text);wordNodes=[...wordLine.querySelectorAll('span')];}
  label.textContent=selected===0?L('你的转写 · 中文译文','YOUR TRANSCRIPT'):voices[selected].name.toUpperCase()+L('的转写 · 中文译文','’S TRANSCRIPT');
  path.setAttribute('d',['M180 35C224 35 216 105 260 105','M180 105H260','M180 175C224 175 216 105 260 105'][selected]);
  const feeling=feelings[state.feeling];
  feelingButtons.forEach((choice,i)=>choice.setAttribute('aria-pressed',String(i===state.feeling)));
  if(feelingIndex!==state.feeling){feelingIndex=state.feeling;emotionWords.innerHTML=words(feeling.text);emotionNodes=[...emotionWords.querySelectorAll('span')];emotionCues.innerHTML=feeling.cues.map((cue,i)=>`<span style="--cue-index:${i}">${cue}</span>`).join('');}
  emotionLabel.textContent=feeling.name;emotionTone.textContent=feeling.tone;
  sourceLabel.textContent=state.source==='human'?L('真人录音','Recorded voice'):L('合成语音','Synthetic voice');sourceNote.textContent=state.source==='human'?L('公开有声书的英文原声录音。','LibriSpeech / LibriVox recording.'):L('同一句英文的语音合成版本。','Text-to-speech version of the same words.');
 }
 stage.addEventListener('focusin',()=>{focusedWithin=true;},{signal});
 stage.addEventListener('focusout',event=>{focusedWithin=!!event.relatedTarget&&stage.contains(event.relatedTarget);},{signal});
 tabs.forEach((button,index)=>{
  button.addEventListener('click',()=>chooseScene(button.dataset.filmScene),{signal});
  button.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;chooseScene(tabs[next].dataset.filmScene);tabs[next].focus({preventScroll:true});},{signal});
 });
 player=mountSamplePlayer(root,{audio,canPlay:()=>canSelect()&&!interactionLocked,onSelect:state=>{applySelection(state);chooseScene(state.scene,true);},onProgress:state=>{sampleState=state;applySelection(state);syncControls();if(currentScene)paint();}});
 sourcesOpen.addEventListener('click',()=>{hold();sourcesDialog.showModal();},{signal});
 sourcesClose.addEventListener('click',()=>sourcesDialog.close(),{signal});
 sound.addEventListener('click',()=>{if(interactionLocked)return;hold();player.toggleSound();},{signal});
 document.addEventListener('visibilitychange',visibility,{signal});
 reduced.addEventListener('change',()=>{wantsMotion=!reduced.matches;if(reduced.matches)elapsed=sceneOrder.indexOf(currentScene)*5000+2600;paint();visibility();},{signal});
 const coveredTop=(hero.ownerDocument?.querySelector('.fh-header')?.getBoundingClientRect().height||0)+(root.querySelector('.hc-navigation')?.getBoundingClientRect?.().height||0)+16;
 const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;if(!visible&&player.state.gallerySpeaker==null)player.pause();visibility();},{threshold:0,rootMargin:`-${Math.ceil(coveredTop)}px 0px 0px`}):null;
 observer?.observe(stage);paint();visibility();
 const dispose=()=>{disposed=true;events.abort();cancelAnimationFrame(frame);observer?.disconnect();player.dispose();stage.dataset.running='false';};
 dispose.select=chooseScene;dispose.hold=hold;dispose.lock=locked=>{interactionLocked=locked;for(const control of [...tabs,...voiceButtons,...feelingButtons,sound])control.disabled=locked;player.lock(locked);if(locked)hold();};return dispose;
}
