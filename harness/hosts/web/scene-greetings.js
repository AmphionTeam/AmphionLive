const sceneGreetings = {
  about: {
    en: 'Ask me anything about AmphionLive.',
    zh: '关于 AmphionLive，有什么想知道的都可以问我。',
  },
  fourhz: {
    en: 'Welcome to Four Hertz. Ask me about the site or tell me which page to find.',
    zh: '欢迎来到四赫兹。你可以问我网站上的内容，或者让我带你找页面。',
  },
  'robot-yard': {
    en: 'You control the blue robot by voice. Reach the goal and stay away from the red guards.',
    zh: '你用语音控制蓝色机器人。避开红色守卫，完成这一关的目标。',
  },
  'voice-cloning': {
    en: 'Welcome to Voice Cloning. Ask for a voice by name or by its number on the list.',
    zh: '欢迎来到声音克隆。你可以说出声音的名字，或者说它在列表里排第几个。',
  },
  blank: {
    en: 'Tell me what webpage to build or edit. You can see the result in the live preview.',
    zh: '告诉我你想做或修改什么网页，做好的效果会显示在实时预览里。',
  },
};

export function sceneGreeting(scene, language) {
  if (!Object.hasOwn(sceneGreetings, scene)) return;
  const lang = language === 'zh' ? 'zh' : 'en';
  return {file: `${scene}-${lang}`, text: sceneGreetings[scene][lang]};
}

export async function loadGreetingAudio(file) {
  try {
    const response = await fetch(new URL(`greetings/${file}.pcm`, import.meta.url), {signal: AbortSignal.timeout(1800)});
    if (!response.ok) return;
    const pcm = await response.arrayBuffer();
    // The greeting player takes 48 kHz mono PCM16. These clips are at most nine seconds long.
    if (pcm.byteLength > 0 && pcm.byteLength <= 9 * 48000 * 2 && pcm.byteLength % 2 === 0) return pcm;
  } catch {
    // Greeting audio is optional.
  }
}
