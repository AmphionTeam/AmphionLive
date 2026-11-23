// One catalog keeps product discovery, mobile navigation and Playground in sync.
export const products = [
 {id:'standard',group:'speech',title:['语音转文字 API','Speech-to-Text API'],description:['将语音精准转化为文字，支持语音分析与实时语音 AI。','Turn speech into accurate text for analytics and real-time voice AI.'],detail:['边说边出字，随时整理、翻译与复制。','Words appear as you speak. Refine, translate and copy them here.'],model:'FourHz Spectrum',icon:'wave',transport:'realtime'},
 {id:'target',group:'speech',title:['指定说话人语音识别','Target Speech Recognition'],description:['聚焦指定说话人的语音，降低背景噪声及其他人声的干扰。','Focus transcription on one designated speaker amid noise and overlapping voices.'],detail:['选择声纹，体验指定说话人的语音识别。','Choose a voiceprint to try transcription for your target speaker.'],model:'FourHz Focus',icon:'focus',transport:'realtime'},
 {id:'diarization',group:'speech',title:['说话人分离','Speaker Diarization'],beta:true,description:['区分多人发言，标记每段话由谁说出。','Distinguish speakers and label each contribution.'],detail:['开始一段对话，自动区分谁说了什么。','Start a conversation and see who said what.'],model:'FourHz Focus',icon:'people',transport:'realtime'},
 {id:'emotion',group:'emotion',title:['情绪分析','Sentiment Analysis'],description:['分析音频中的情绪线索，以标签和自然语言描述呈现结果。','Analyze emotional tone in speech with labels and descriptions.'],detail:['录一段声音，查看情绪标签和文字描述。','Record a short clip for sentiment labels and a description.'],model:'Sentiment Analysis',icon:'emotion',transport:'sync'},
 {id:'voices',group:'tools',title:['声纹管理','Voiceprint Management'],description:['录入和管理声纹，用于识别已知说话人或指定转写对象。','Manage voiceprints to identify known speakers or select a speaker to transcribe.'],detail:['录制并保存声纹，用于指定说话人转写，或在多人转写中识别已知说话人。','Record and save a voiceprint for target-speaker transcription or to identify known speakers in a conversation.'],model:'Voice library',icon:'fingerprint',transport:'realtime'}
];
export const productId = id => ({identified:'diarization',enrollment:'voices',e2v:'emotion',emotion_stream:'emotion',emotion_file:'emotion'}[id]||id);
export const productFor = id => products.find(p=>p.id===productId(id))||products[0];
const slugs={standard:'transcription',diarization:'speaker-diarization',target:'target-speaker',emotion:'emotion-analysis',voices:'voiceprints'};
export const productHref = p => `#/products/${slugs[productId(p.id)]}`;
export const experienceHref = p => {
 // The standard Speech-to-Text product currently shares the validated target-speaker
 // playground flow until its standalone result panel is available.
 const capability=p.experienceCapability||({standard:'target',voices:'enrollment',emotion:'e2v'}[p.id]||p.id);
 const transport=p.experienceTransport||p.transport||(['e2v','emotion_file'].includes(capability)?'sync':'realtime');
 return `#/transcribe?capability=${capability}&transport=${transport}`;
};
export function productFromHash(hash){
 const path=String(hash||'').replace(/^#\/?/,'').split('?')[0];
 if(path==='products/file-transcription')return {...productFor('standard'),id:'file',title:['录音文件转写','Pre-recorded Speech-to-Text API'],description:['上传录音文件，转换为文字。','Upload a recording and turn it into text.'],experienceCapability:'standard',experienceTransport:'prerecorded'};
 if(path==='focus')return productFor('target');
 if(path==='speech')return productFor('standard');
 // Old introduction links keep their original experience while sharing one product.
 if(path==='products/emotion-recognition')return {...productFor('emotion'),experienceCapability:'e2v',experienceTransport:'sync'};
 if(path==='products/emotion-captioning')return {...productFor('emotion'),experienceCapability:'emotion_file',experienceTransport:'sync'};
 return products.find(p=>path===`products/${slugs[p.id]}`)||null;
}
const paths={
 wave:'M3 10v4m4-7v10m5-14v18m5-15v12m4-8v4',
 people:'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-6 9v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1',
 focus:'M8 3H4v4m12-4h4v4M4 17v4h4m12-4v4h-4M9 10a3 3 0 1 0 6 0 3 3 0 0 0-6 0Zm-2 8a5 5 0 0 1 10 0',
 emotion:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 9h.01M16 9h.01M8 14c2 3 6 3 8 0',
 caption:'M4 4h16v12H9l-5 4V4Zm4 5h8m-8 3h5',
 fingerprint:'M5 12V9a7 7 0 0 1 14 0v4m-11 2V9a4 4 0 0 1 8 0v5c0 3-1 5-3 7m-2-11v6c0 2-1 4-2 5m-4-5c0 2-1 3-1 3m15-2-1 3',
 mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V5Zm-3 6v1a6 6 0 0 0 12 0v-1m-6 7v4m-3 0h6',
 settings:'M4 7h16M4 17h16M8 4v6m8 4v6',
 upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
 shield:'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Zm-4 9 3 3 5-6'
};
export const productIcon=(name)=>`<svg class="pg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.wave}"/></svg>`;
