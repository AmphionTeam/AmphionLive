import {icon} from './ui-icons.js';

function labelledScene(iconName, en, zh) {
  const copy = ([title, description, ...tips]) => ({title, description, tips});
  return {icon: iconName, en: copy(en), zh: copy(zh)};
}

export const SCENE_GUIDES = {
  normal: labelledScene('mic',
    ['General call', 'Ask a question or give the assistant a task',
      'Please introduce yourself',
      'Please open the About page',
      'Plan a two-day weekend in Los Angeles with one museum and one outdoor stop.',
      'Check tomorrow’s weather in San Francisco. Will I need a jacket?',
      'Who finished in the top three at the latest Formula 1 Grand Prix?',
      'Find three free things to do in Seattle this weekend.',
      'What time is 9 a.m. in San Francisco in Tokyo next Monday?',
      'Compare the train and bus from Boston to New York for a Friday evening trip.',
      'Summarize the text I paste into three points and list the action items.',
      'Suggest a vegetarian dinner I can make in 30 minutes with chickpeas and spinach.',
      'Draft a short email asking to move a Monday meeting to Wednesday.',
      'Switch to the 4Hz Web Browsing scene.'],
    ['普通通话', '提问，或交给助手一项任务',
      '请介绍一下你自己',
      '请打开 AmphionLive 的关于页面',
      '帮我规划洛杉矶两天周末行程，安排一个博物馆和一项户外活动。',
      '查一下旧金山明天的天气，需要带外套吗？',
      '最近一场 F1 大奖赛的前三名是谁？',
      '查一下西雅图这个周末有哪些免费活动，推荐三个。',
      '下周一旧金山早上 9 点是东京几点？',
      '比较周五晚上从波士顿去纽约坐火车和坐大巴的方案。',
      '把我粘贴的文字总结成三点，再列出待办事项。',
      '用鹰嘴豆和菠菜推荐一道 30 分钟内能做好的素食晚餐。',
      '写一封简短邮件，问能不能把周一的会议改到周三。',
      '切换到 4Hz 网页浏览场景。']),
  fourhz: labelledScene('globe',
    ['Web browsing', 'Explore the 4Hz site by voice',
      'Open the transcription playground. I want to try it now.',
      'Open the speaker diarization demo page.',
      'Open the pricing page. I want to compare the options.',
      'Show me the emotion analysis page.',
      'Open the page for transcribing a recorded file.',
      'Show me how the site detects a fake voice.',
      'Please scroll down exactly three screens.',
      'Scroll down two screens.'],
    ['网页浏览', '用语音浏览 4Hz 网站',
      '打开转写体验页，我想现场试试。',
      '我怀疑这段录音是 AI 合成的，带我去检测一下。',
      '帮我打开说话人分离的产品页。',
      '打开价格页，我来对比一下。',
      '带我去看情绪分析的产品页。',
      '带我看看这个网站怎么鉴别假声音。',
      '向下滚动三屏。',
      '向下滚动两屏。',
      '帮我打开声纹管理的产品页。']),
  about: labelledScene('circle-help',
    ['Know more about AmphionLive', 'Ask about the models, data and voice harness',
      'What’s actually in an EmiliaDuplex training example?',
      'What exactly does the harness connect?',
      'Which model weights have you released?',
      'What does full duplex feel like on a call?',
      'Show me how to reproduce your benchmark results.',
      'What open-source license does AmphionLive use?',
      'Show me the AmphionLive benchmarks. What do they measure?',
      'What does the backend agent do during a voice call?',
      'Show me the privacy section. What happens to a call recording?',
      'How does voice control work in AmphionLive?'],
    ['了解 AmphionLive', '问问模型、数据和语音编排框架',
      '给我讲讲一条 EmiliaDuplex 训练样本长什么样。',
      '语音编排框架到底把哪几部分连在一起？',
      '你们已经发布了哪些模型权重？',
      '全双工打电话和普通语音助手体验上有什么区别？',
      '我想下载训练数据集 EmiliaDuplex，应该去哪里？',
      '通话的时候，后台的智能体具体负责什么？',
      '帮我打开关于通话录音和用户隐私的说明。',
      '给我介绍一下 AmphionLive 的语音控制功能。']),
  'robot-yard': labelledScene('bot',
    ['Robot Yard', 'Guide the robot and avoid the guards',
      'Where’s the nearest red guard? Talk me through a safe move.',
      'Go up one square, then right two.',
      'Restart the level and tell me where we are.',
      'Show me level two.'],
    ['机器人仓库', '指挥机器人避开守卫',
      '最近的红色守卫在哪儿？帮我找一步安全的走法。',
      '看看棋盘，我和终点之间有什么？',
      '蓝色机器人往下走一格。',
      '重置一下棋盘。']),
  'voice-cloning': labelledScene('audio-lines',
    ['Voice Cloning', 'Try voices from the on-screen list',
      'Switch to a whisper and tell me where the treasure is.',
      'Use the low male voice to announce the end of the world.',
      'Try the first voice. Say, “We meet again.”',
      'Switch to the anime voice and challenge me to a duel.',
      'Switch to the second voice and announce a lunar landing.',
      'Switch to the cute female voice and announce a surprise party.',
      'Use the fourth voice to give me a secret code.',
      'Switch to Actor A and say the doors are closing.'],
    ['声音克隆', '试用页面列表里的声音',
      '换成第一个声音，说「好久不见」。',
      '换成第二个声音，宣布我们已经登月。',
      '换成可爱女声，宣布惊喜派对开始。',
      '用第四个声音悄悄告诉我接头暗号。',
      '请换成第五个音色，念一段电梯里的广播。']),
  blank: labelledScene('terminal',
    ['Web coding', 'Build a page by voice',
      'Make a red button that runs away when I try to tap it.',
      'Build a two-player game. First to tap the flashing light wins.',
      'Build a tiny aquarium. Make the fish follow my finger.',
      'Make a countdown clock that explodes into confetti at zero.'],
    ['网页编程', '用语音创建网页',
      '做一颗能用手指转动的小星球。',
      '做个红色按钮，我一戳它就跑。',
      '做个双人抢答游戏，看谁能先按到亮起的灯。',
      '做一套只有四个彩色大按键的迷你架子鼓。',
      '做个烟花网页，手指一碰就放烟花。',
      '做一张能翻开的电子贺卡，点开就飘雪。']),
  order: labelledScene('phone',
    ['Restaurant ordering', 'Call a restaurant and order food',
      'I’m ordering for one. What’s a good meal on a tight budget?',
      'Which two things on the menu go best together?',
      'What would you get for a friend who doesn’t eat meat?',
      'What drinks do you have, and what do they cost?',
      'Which pizza would you recommend to someone who loves mushrooms?',
      'I’ve got three friends coming over. How much pizza should I get?',
      'What toppings can I add to my pizza?',
      'I need to feed a vegetarian and a meat lover. What do you suggest?',
      'What can I get for less than ten dollars?'],
    ['餐厅点餐', '打电话看菜单、下单',
      '我一个人吃，预算不太多，你推荐怎么点？',
      '你家菜单上哪两样搭配起来最好吃？',
      '朋友不吃肉，我带他来你家应该点什么？',
      '你家有什么饮料？分别多少钱？',
      '我只想点一碗面，最便宜的是哪一种？',
      '我想吃素，我朋友爱吃肉。帮我俩各推荐一碗面。',
      '我第一次来，店里哪碗面卖得最好？',
      '我只有二十块钱，有哪些面可以选？']),
};

const PERSONA_TIPS = {
  romantic: {
    en: [
      "Tell me how we fell in love.",
      "Tell me about our first date.",
      "What do you love about me?",
      "Tell me about our first kiss.",
      "What would our wedding be like?",
      "Make me blush.",
      "Give me a hug over the phone."],
    zh: [
      "讲讲我们是怎么相爱的。",
      "讲讲咱俩第一次约会。",
      "你喜欢我哪一点？",
      "讲讲我们的初吻。",
      "我们的婚礼会是什么样？",
      "说点让我脸红的。",
      "隔着电话抱抱我。"],
  },
  unhinged: {
    en: [
      "Roast me.",
      "Roast me based on my profession.",
      "Roast my personality.",
      "Roast my work habits.",
      "What kind of person do you think I am?",
      "How would you rate me?",
      "I’m a programmer, roast me."],
    zh: [
      "损我两句。",
      "根据我的职业吐槽我。",
      "吐槽一下我的性格。",
      "吐槽我的工作习惯。",
      "你觉得我是个什么样的人？",
      "你给我打几分？",
      "我是程序员，损我两句。"],
  },
  custom: {
    en: [
      'Stay in character. We meet at the last train out of town.',
      'Tell me a secret only your character would know.',
      'Speak as your character. What’s hidden in your coat pocket?',
      'You have ten seconds to teach me the first rule of your world.',
      'Greet me as if I’ve just come back after a hundred years.',
      'Tell me what your character would never admit in front of a crowd.'],
    zh: [
      '别出戏。我们在离开这座城的末班车上第一次见面。',
      '告诉我一个只有你这个角色才知道的秘密。',
      '你只有十秒钟，教我你那个世界的第一条规矩。',
      '假设我离开了一百年刚刚回来。你第一句话会说什么？',
      '你扮演的这个人，有什么话是绝对不敢当众说的？'],
  },
};

// General calls use 1.0's two introductions, followed by a shuffled set of tasks.
const GENERAL_FIXED_TIP_COUNT = 2;

function withCodingTips(lang, examples) {
  const {tips} = SCENE_GUIDES.normal[lang];
  return [...tips.slice(0, GENERAL_FIXED_TIP_COUNT), ...examples, ...tips.slice(GENERAL_FIXED_TIP_COUNT)];
}

const generalTipsWithCoding = {
  en: withCodingTips('en', ["Please build me a game I can play. It's a snake game.", 'Build me a to-do list where I can check off tasks.']),
  zh: withCodingTips('zh', ['请帮我做一个能玩的游戏。我想玩贪吃蛇。', '帮我做一个待办清单，可以勾选已完成的任务。']),
};

export function sceneGuide(id, lang, canDelegate = false, persona = 'open') {
  const guide = SCENE_GUIDES[id];
  if (!guide?.[lang]) return undefined;
  const copy = guide[lang];
  if (id !== 'normal') return {icon: guide.icon, ...copy};
  if (Object.hasOwn(PERSONA_TIPS, persona))
    return {icon: guide.icon, ...copy, tips: PERSONA_TIPS[persona][lang]};
  return {icon: guide.icon, ...copy, tips: canDelegate ? generalTipsWithCoding[lang] : copy.tips,
    fixedTipCount: GENERAL_FIXED_TIP_COUNT};
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** A dropdown with keyboard navigation. The underlying scene selection stays in the host app. */
export function mountSceneMenu(root) {
  const trigger = root.querySelector('button');
  const list = root.querySelector('[role="listbox"]');
  let signature;
  let entries = [];
  const enabled = () => [...list.querySelectorAll('button:not(:disabled)')];
  const close = () => {
    trigger.setAttribute('aria-expanded', 'false');
    list.hidden = true;
  };
  const open = () => {
    trigger.setAttribute('aria-expanded', 'true');
    list.hidden = false;
    const page = root.closest('.app-main').getBoundingClientRect();
    const anchor = trigger.getBoundingClientRect();
    const above = anchor.top - page.top - 16;
    const below = page.bottom - anchor.bottom - 16;
    const opensUp = below < list.scrollHeight && above > below;
    root.dataset.opensUp = String(opensUp);
    list.style.setProperty('--scene-menu-space', `${Math.max(120, opensUp ? above : below)}px`);
    (list.querySelector('[aria-selected="true"]:not(:disabled)') ?? enabled()[0])?.focus();
  };
  const row = ({icon: iconName, title, description}) => {
    const artwork = element('span', 'scene-menu-icon');
    artwork.append(icon(iconName));
    const copy = element('span', 'scene-menu-copy');
    copy.append(element('strong', 'scene-menu-title', title), element('span', 'scene-menu-description', description));
    return [artwork, copy];
  };
  trigger.addEventListener('click', () => list.hidden ? open() : close());
  root.addEventListener('focusout', event => {
    if (!root.contains(event.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', event => {
    if (!root.contains(event.target)) close();
  });
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      close();
      trigger.focus();
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (list.hidden) return open();
      const options = enabled();
      const index = options.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options[next]?.focus();
    }
  });
  return {
    render(options, selectedId) {
      entries = options;
      const next = JSON.stringify([selectedId, options.map(({id, title, description, disabled}) => [id, title, description, disabled])]);
      if (next === signature) return;
      signature = next;
      const picked = options.find(option => option.id === selectedId) ?? options[0];
      trigger.replaceChildren(...row(picked), icon('chevron-down'));
      const focus = list.contains(document.activeElement);
      list.replaceChildren(...options.map(({id, disabled}, index) => {
        const option = element('button', 'scene-menu-option');
        option.type = 'button';
        option.dataset.sceneChoice = id;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(id === picked.id));
        option.disabled = Boolean(disabled);
        option.tabIndex = -1;
        const position = element('span', 'scene-menu-check');
        if (id === picked.id) position.append(icon('check'));
        option.append(...row(options[index]), position);
        option.addEventListener('click', () => {
          close();
          trigger.focus();
          entries[index].select();
        });
        return option;
      }));
      if (focus) trigger.focus();
    },
    close,
  };
}

const ROTATION_MS = 8_000;

// Keep the examples immutable so a redraw never resets the current rotation.
export function shuffledTips(examples, previous, random = Math.random) {
  const tips = [...examples];
  for (let i = tips.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [tips[i], tips[j]] = [tips[j], tips[i]];
  }
  if (tips.length > 1 && tips[0] === previous) {
    const j = 1 + Math.floor(random() * (tips.length - 1));
    [tips[0], tips[j]] = [tips[j], tips[0]];
  }
  return tips;
}

/** One status pill per call, without announcing every rotation to screen readers. */
export function mountSceneTips(root, lang) {
  const tip = root.querySelector('.scene-tip-text');
  const toggle = root.querySelector('button');
  let tips = [];
  let fixed = 0;
  let previousExamples;
  let previousCall;
  let index = 0;
  let timer;
  let paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const labels = lang === 'zh' ? {pause: '暂停提示轮换', resume: '继续提示轮换'}
    : {pause: 'Pause tips', resume: 'Resume tips'};
  const draw = () => {
    const line = element('span', 'scene-tip-line', tips[index]);
    tip.replaceChildren(line);
  };
  const update = () => {
    clearInterval(timer);
    const label = paused ? labels.resume : labels.pause;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.textContent = paused ? '▶' : 'Ⅱ';
    if (paused || root.hidden || tips.length < 2) return;
    timer = setInterval(() => {
      if (document.hidden || root.matches(':hover') || root.contains(document.activeElement)) return;
      if (++index === tips.length) {
        if (!fixed) tips = shuffledTips(tips, tips.at(-1));
        index = 0;
      }
      draw();
    }, ROTATION_MS);
  };
  toggle.addEventListener('click', () => {
    paused = !paused;
    update();
  });
  const storageKey = 'amphionlive.1.1.lastTip';
  let previousLead;
  try { previousLead = sessionStorage.getItem(storageKey); } catch {}
  return (examples, currentCall, fixedTipCount = 0) => {
    if (examples && examples === previousExamples && currentCall === previousCall) return;
    previousExamples = examples;
    previousCall = currentCall;
    fixed = fixedTipCount;
    tips = fixed ? [...examples.slice(0, fixed), ...shuffledTips(examples.slice(fixed))] : shuffledTips(examples ?? [], previousLead);
    if (!fixed && tips.length) {
      previousLead = tips[0];
      try { sessionStorage.setItem(storageKey, previousLead); } catch {}
    }
    index = 0;
    root.hidden = !tips.length;
    if (tips.length) draw();
    update();
  };
}
