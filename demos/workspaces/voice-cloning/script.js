// Voice Cloning: the voices the assistant can speak in on this call. The voice model picks one with use_voice
// (tools.json); the page answers with the voice's clip (`voice_clip`, the MP3 as a Blob), and the web app around it
// switches the call's voice to that clip from the next reply, as it does with a clip the user pastes. The web app
// posts {type: 'amphion.tool', id, name, arguments} and gets back {type: 'amphion.tool.result', id, result}.
// ▶ plays a clip here.

// In the order of the list: the general voices, then the politicians. `also`: other names a request may use.
const VOICES = [
  {id: 'cute-female', group: 'general', name: {en: 'Cute female voice', zh: '可爱女声'},
    about: {en: 'Bright and playful', zh: '明亮俏皮'}, also: ['cute', 'female', '可爱', '女声']},
  {id: 'low-male', group: 'general', name: {en: 'Low male voice', zh: '低沉男声'},
    about: {en: 'Deep and calm', zh: '浑厚沉稳'}, also: ['low male', 'deep', '低沉', '男声']},
  {id: 'anime-character', group: 'general', name: {en: 'Anime character', zh: '动漫角色'},
    about: {en: 'Lively, like a cartoon', zh: '活泼，像动画角色'}, also: ['anime', 'cartoon', '动漫', '二次元', '动画']},
  {id: 'whisper', group: 'general', name: {en: 'Whisper', zh: '耳语'},
    about: {en: 'Soft and breathy', zh: '轻声细语'}, also: ['whisper', '耳语', '悄悄话', '轻声']},
  {id: 'actor-a', group: 'general', name: {en: 'Actor A', zh: '演员 A'},
    about: {en: 'An actor', zh: '一位演员'}, also: ['actor a', 'the actor', '演员a', '演员 a', '演员']},
  {id: 'president-a', group: 'politicians', name: {en: 'President A', zh: '总统 A'},
    about: {en: 'A president', zh: '一位总统'}, also: ['president a', '总统a', '总统 a']},
  {id: 'president-b', group: 'politicians', name: {en: 'President B', zh: '总统 B'},
    about: {en: 'A president', zh: '一位总统'}, also: ['president b', '总统b', '总统 b']},
  {id: 'president-c', group: 'politicians', name: {en: 'President C', zh: '总统 C'},
    about: {en: 'A president', zh: '一位总统'}, also: ['president c', '总统c', '总统 c']},
  {id: 'vice-president-a', group: 'politicians', name: {en: 'Vice President A', zh: '副总统 A'},
    about: {en: 'A vice president', zh: '一位副总统'}, also: ['vice president a', 'vice president', '副总统a', '副总统 a', '副总统']},
];

// Inline previews can set a language. Standalone pages use the URL, saved preference, or browser language.
const LANG = (() => {
  const previewLanguage = document.documentElement.dataset.previewLanguage;
  if (previewLanguage === 'en' || previewLanguage === 'zh') return previewLanguage;
  let lang = new URLSearchParams(location.search).get('lang');
  try {
    if (lang === 'en' || lang === 'zh') localStorage.setItem('lang', lang);
    else lang = localStorage.getItem('lang');
  } catch (error) { /* storage blocked: the query or the browser decides */ }
  return lang === 'en' || lang === 'zh' ? lang : /^zh/i.test(navigator.language) ? 'zh' : 'en';
})();

const TEXT = {
  en: {
    title: 'Voice Cloning',
    lead: 'On a call, ask the assistant for a voice by its name or its place on the list:',
    says: ['“Use President A’s voice”', '“Switch to the first voice on the list”', '“Go back to your own voice”'],
    general: 'Voices',
    politicians: 'Politicians',
    play: name => `Play a sample of ${name}`,
    stop: 'Stop',
    inUse: 'In use',
    chosen: name => `The assistant speaks as ${name} from its next reply.`,
    footnote: 'Each voice is cloned from a short public clip for a research demo: it is not the person speaking.',
  },
  zh: {
    title: '声音克隆',
    lead: '通话时，按名字或列表位置让助手换声音：',
    says: ['「换成总统 A 的声音」', '「换成列表里的第一个声音」', '「换回你原来的声音」'],
    general: '常用声音',
    politicians: '政治人物',
    play: name => `试听${name}`,
    stop: '停止',
    inUse: '使用中',
    chosen: name => `助手从下一句起用${name}的声音说话。`,
    footnote: '每个声音都由一小段公开音频克隆而来，仅供研究演示，并非本人在说话。',
  },
}[LANG];

const clipOf = voice => document.getElementById(`clip-${voice.id}`)?.href ?? `voices/${voice.id}.mp3`;
const $ = id => document.getElementById(id);
const player = new Audio();
let playing;
let chosen;

function render() {
  $('title').textContent = TEXT.title;
  $('hintLead').textContent = TEXT.lead;
  $('hintSays').replaceChildren(...TEXT.says.map(text => Object.assign(document.createElement('li'), {textContent: text})));
  $('generalTitle').textContent = TEXT.general;
  $('politiciansTitle').textContent = TEXT.politicians;
  $('footnote').textContent = TEXT.footnote;
  for (const group of ['general', 'politicians']) {
    $(group).replaceChildren(...VOICES.filter(voice => voice.group === group).map(card));
  }
}

function card(voice) {
  const li = document.createElement('li');
  li.className = 'voice';
  li.dataset.id = voice.id;
  li.classList.toggle('chosen', chosen === voice);
  const number = document.createElement('span');
  number.className = 'number';
  number.textContent = String(VOICES.indexOf(voice) + 1);
  const who = document.createElement('div');
  who.className = 'who';
  const name = document.createElement('strong');
  name.textContent = voice.name[LANG];
  const about = document.createElement('span');
  about.textContent = LANG === 'zh' ? `${voice.about.zh} · ${voice.name.en}` : voice.about.en;
  who.append(name, about);
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = TEXT.inUse;
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'play';
  const isPlaying = playing === voice;
  play.textContent = isPlaying ? '■' : '▶';
  play.setAttribute('aria-label', isPlaying ? TEXT.stop : TEXT.play(voice.name[LANG]));
  play.addEventListener('click', () => toggle(voice));
  li.append(number, who, badge, play);
  return li;
}

function toggle(voice) {
  player.pause();
  if (playing === voice) {
    playing = undefined;
  } else {
    playing = voice;
    player.src = clipOf(voice);
    player.play().catch(() => (playing = undefined)).finally(render);
  }
  render();
}

player.addEventListener('ended', () => {
  playing = undefined;
  render();
});

/** The voice a request names: a name on the list (the longest that matches), else a place on it. */
function findVoice(said) {
  const text = String(said ?? '').trim().toLowerCase();
  if (!text) return undefined;
  let best;
  let length = 0;
  for (const voice of VOICES) {
    for (const term of [voice.name.en, voice.name.zh, voice.id.replace('-', ' '), ...voice.also]) {
      const word = term.toLowerCase();
      if (word.length > length && text.includes(word)) [best, length] = [voice, word.length];
    }
  }
  if (best) return best;
  // "the second politician" counts among the politicians, "the first one" in the whole list.
  const group = /politic|政治|政客/.test(text) ? VOICES.filter(voice => voice.group === 'politicians') : VOICES;
  const place = placeIn(text, group.length);
  return place ? group[place - 1] : undefined;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const CARDINALS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** A place on a list of `count`: "3", "#3", "number three", "the third", "第三个", "三号", "the last". */
function placeIn(text, count) {
  let n;
  if (/\blast\b|最后/.test(text)) n = count;
  else if (/\d+/.test(text)) n = Number(/\d+/.exec(text)[0]);
  else if (ORDINALS.some(word => new RegExp(`\\b${word}\\b`).test(text))) {
    n = ORDINALS.findIndex(word => new RegExp(`\\b${word}\\b`).test(text)) + 1;
  } else {
    const spoken = new RegExp(`\\b(?:number|no\\.?)\\s+(${CARDINALS.join('|')})\\b`).exec(text);
    const chinese = /第\s*([一二三四五六七八九十])|([一二三四五六七八九十])\s*号/.exec(text);
    if (spoken) n = CARDINALS.indexOf(spoken[1]) + 1;
    else if (chinese) n = '一二三四五六七八九十'.indexOf(chinese[1] ?? chinese[2]) + 1;
  }
  return n >= 1 && n <= count ? n : undefined;
}

function showVoice(voice) {
  if (chosen === voice) return;
  chosen = voice;
  render();
  $('status').textContent = voice ? TEXT.chosen(voice.name[LANG]) : '';
}

async function useVoice(args, waitForVoice = false) {
  // A default request sent to this list tool must not replace the current clip.
  if (['current', 'default'].includes(String(args.voice ?? '').trim().toLowerCase())) {
    return {ok: true, changed: false, message: 'The current voice was kept. Use a listed name to switch, or change_setting to restore the original voice.'};
  }
  const voice = findVoice(args.voice);
  if (!voice) {
    return {ok: false, error: `no voice like "${args.voice}" on the list: `
      + VOICES.map((v, i) => `${i + 1} ${v.name.en}`).join(', ')};
  }
  const response = await fetch(clipOf(voice)).catch(() => undefined);
  if (!response?.ok) return {ok: false, error: `the clip of ${voice.name.en} did not load`};
  const clip = await response.blob();
  // Older hosts display the choice immediately. A host with voice receipts drives the badge itself.
  if (!waitForVoice) showVoice(voice);
  return {ok: true, voice: voice.name[LANG], voice_clip: clip};
}

const TOOLS = {use_voice: useVoice};

window.addEventListener('message', async event => {
  const message = event.data;
  if (event.source !== window.parent) return;
  if (message?.type === 'amphion.voice.applied') {
    showVoice(VOICES.find(v => v.id === message.voice || v.name.en === message.voice || v.name.zh === message.voice));
    return;
  }
  if (message?.type !== 'amphion.tool') return;
  const run = TOOLS[message.name];
  const result = run ? await run(message.arguments ?? {}, message.waitForVoice === true).catch(error => ({ok: false, error: error.message}))
    : {ok: false, error: `no tool ${message.name} on this page`};
  event.source.postMessage({type: 'amphion.tool.result', id: message.id, result}, event.origin === 'null' ? '*' : event.origin);
});

document.documentElement.lang = LANG === 'zh' ? 'zh-CN' : 'en';
document.title = TEXT.title;
render();
