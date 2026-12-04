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
  {id: 'morgan-freeman', group: 'general', name: {en: 'Morgan Freeman', zh: '摩根·弗里曼'},
    about: {en: 'Actor and narrator', zh: '演员、旁白'}, also: ['morgan', 'freeman', '摩根', '弗里曼']},
  {id: 'donald-trump', group: 'politicians', name: {en: 'Donald Trump', zh: '唐纳德·特朗普'},
    about: {en: '45th and 47th U.S. president', zh: '美国第 45、47 任总统'}, also: ['trump', '特朗普', '川普']},
  {id: 'barack-obama', group: 'politicians', name: {en: 'Barack Obama', zh: '巴拉克·奥巴马'},
    about: {en: '44th U.S. president', zh: '美国第 44 任总统'}, also: ['obama', 'barack', '奥巴马']},
  {id: 'michelle-obama', group: 'politicians', name: {en: 'Michelle Obama', zh: '米歇尔·奥巴马'},
    about: {en: 'Former U.S. first lady', zh: '美国前第一夫人'}, also: ['michelle', '米歇尔']},
  {id: 'joe-biden', group: 'politicians', name: {en: 'Joe Biden', zh: '乔·拜登'},
    about: {en: '46th U.S. president', zh: '美国第 46 任总统'}, also: ['biden', '拜登']},
  {id: 'kamala-harris', group: 'politicians', name: {en: 'Kamala Harris', zh: '卡玛拉·哈里斯'},
    about: {en: '49th U.S. vice president', zh: '美国第 49 任副总统'}, also: ['kamala', 'harris', '哈里斯', '贺锦丽']},
];

// The page speaks the app's language: ?lang=en|zh from the preview, else the last one used, else the browser's.
const LANG = (() => {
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
    says: ['“Use Donald Trump’s voice”', '“Switch to the first voice on the list”', '“Go back to your own voice”'],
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
    says: ['「换成特朗普的声音」', '「换成列表里的第一个声音」', '「换回你原来的声音」'],
    general: '常用声音',
    politicians: '政治人物',
    play: name => `试听${name}`,
    stop: '停止',
    inUse: '使用中',
    chosen: name => `助手从下一句起用${name}的声音说话。`,
    footnote: '每个声音都由一小段公开音频克隆而来，仅供研究演示，并非本人在说话。',
  },
}[LANG];

const clipOf = voice => `voices/${voice.id}.mp3`;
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

async function useVoice(args) {
  const voice = findVoice(args.voice);
  if (!voice) {
    return {ok: false, error: `no voice like "${args.voice}" on the list: `
      + VOICES.map((v, i) => `${i + 1} ${v.name.en}`).join(', ')};
  }
  const response = await fetch(clipOf(voice)).catch(() => undefined);
  if (!response?.ok) return {ok: false, error: `the clip of ${voice.name.en} did not load`};
  const clip = await response.blob();
  chosen = voice;
  render();
  $('status').textContent = TEXT.chosen(voice.name[LANG]);
  return {ok: true, voice: voice.name[LANG], voice_clip: clip};
}

const TOOLS = {use_voice: useVoice};

window.addEventListener('message', async event => {
  const message = event.data;
  if (event.source !== window.parent || message?.type !== 'amphion.tool') return;
  const run = TOOLS[message.name];
  const result = run ? await run(message.arguments ?? {}).catch(error => ({ok: false, error: error.message}))
    : {ok: false, error: `no tool ${message.name} on this page`};
  event.source.postMessage({type: 'amphion.tool.result', id: message.id, result}, event.origin);
});

document.documentElement.lang = LANG === 'zh' ? 'zh-CN' : 'en';
document.title = TEXT.title;
render();
