import {icon} from './ui-icons.js';

const GENERAL_FIXED_TIP_COUNT = 2;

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
      'Draft a short email asking to move a Monday meeting to Wednesday.'],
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
      '写一封简短邮件，问能不能把周一的会议改到周三。']),
  fourhz: labelledScene('globe',
    ['Web browsing', 'Explore the 4Hz site by voice',
      'Open the pricing page and show me the transcription rates.',
      'Scroll down.',
      'Scroll up.',
      'Go back.',
      'Go forward.',
      'Open the getting-started guide and tell me how to make my first API call.',
      'Compare real-time transcription and recorded-file transcription.',
      'Which product tells me who spoke when in a meeting?',
      'Show me how to transcribe just one speaker from a recording.',
      'Open the browser transcription playground.',
      'Where can I try detecting AI-generated speech?',
      'Open the documentation for enrolling and managing voiceprints.',
      'Open the service status page.'],
    ['网页浏览', '用语音浏览 4Hz 网站',
      '打开价格页，帮我找到语音转写的价格。',
      '向下滚动。',
      '向上滚动。',
      '返回上一页。',
      '前进一页。',
      '打开入门文档，告诉我怎样发起第一次 API 调用。',
      '对比一下实时转写和录音文件转写。',
      '哪个产品可以识别会议里谁在什么时候说话？',
      '给我看看怎么只转写录音中的一个指定说话人。',
      '打开浏览器里的转写体验页面。',
      '在哪里可以试用 AI 生成语音检测？',
      '打开关于录入和管理声纹的文档。',
      '打开服务状态页。']),
  about: labelledScene('circle-help',
    ['Know more about AmphionLive', 'Ask about the models, data and voice harness',
      'What is the AmphionLive harness?',
      'Which AmphionLive models can I try?',
      'What is in the EmiliaDuplex dataset?',
      'How can I reproduce the benchmark results?'],
    ['了解 AmphionLive', '问问模型、数据和语音编排框架',
      'AmphionLive 的 harness 是什么？',
      '有哪些 AmphionLive 模型可以试用？',
      'EmiliaDuplex 数据集里有什么？',
      '怎样复现报告里的评测结果？']),
  'robot-yard': labelledScene('bot',
    ['Robot Yard', 'Guide the robot and avoid the guards',
      'Move right three squares',
      'Restart this level.',
      'Switch to level two.',
      'Switch to the Voice Cloning scene.'],
    ['机器人仓库', '指挥机器人避开守卫',
      '切换到声音克隆场景',
      '切换到空白项目场景']),
  'voice-cloning': labelledScene('audio-lines',
    ['Voice Cloning', 'Try voices from the on-screen list',
      'Use the first voice on the list.',
      'Switch to the low male voice.',
      'What voices can I choose from?',
      'Which voice on the list is the whisper?',
      'Switch to the sixth voice on the list.',
      'Use the last voice on the list and say “Good morning.”',
      'Keep the current voice and say “See you tomorrow.”'],
    ['声音克隆', '试用页面列表里的声音',
      '换成列表里的第一个声音。',
      '换成低沉男声',
      '我可以选哪些声音？',
      '列表里哪个是耳语？',
      '换成列表里的第六个声音。',
      '用列表里最后一个声音说「早上好」。',
      '保持现在的声音，说一句「明天见」。']),
  blank: labelledScene('terminal',
    ['Web coding', 'Build a page by voice',
      'Please write code to build a countdown timer with Start, Pause and Reset.',
      'Please write code to make a page to track the books I’ve read and mark my favorites.',
      'Please write code to build a five-question quiz that shows the score at the end.',
      'Please write code to build a to-do list that separates open and completed tasks.',
      'Please write code to build a tip calculator with a bill splitter.',
      'Please write code to create a flashcard page that flips to reveal each answer.',
      'Please write code to create a color palette tool that shows the hex code of each swatch.'],
    ['网页编程', '用语音创建网页',
      '做一个有开始、暂停和重置按钮的倒计时。',
      '做个网页记录我读过的书，并能标记最喜欢的书。',
      '做一个五题小测验，答完显示分数。',
      '做一份待办清单，分开显示未完成和已完成事项。',
      '做一个能算小费、也能分摊账单的计算器。',
      '做一页学习卡片，翻面可以看答案。',
      '做个调色板工具，显示每个色块的十六进制色值。']),
  order: labelledScene('phone',
    ['Restaurant ordering', 'Call a restaurant and order food',
      'Please tell me what you have on the menu.',
      'What main dishes do you recommend?',
      'I’d like to learn more about AmphionLive.',
      'Switch to the Robot Yard scene.',
      'Switch to the Blank Project scene.'],
    ['餐厅点餐', '打电话看菜单、下单',
      '请告诉我你们店铺有什么',
      '有什么主食推荐吗',
      '我想了解更多关于 amphionlive 的更多内容',
      '切换到机器人仓库场景',
      '切换到空白项目场景']),
};

function withCodingTips(lang, examples) {
  const {tips} = SCENE_GUIDES.normal[lang];
  return [...tips.slice(0, GENERAL_FIXED_TIP_COUNT), ...examples, ...tips.slice(GENERAL_FIXED_TIP_COUNT)];
}

const generalTipsWithCoding = {
  en: withCodingTips('en', ["Please build me a game I can play. It's a snake game.", 'Build me a to-do list where I can check off tasks.']),
  zh: withCodingTips('zh', ['请帮我做一个能玩的游戏。我想玩贪吃蛇。', '帮我做一个待办清单，可以勾选已完成的任务。']),
};

export function sceneGuide(id, lang, canBuild = false) {
  const guide = SCENE_GUIDES[id];
  if (id === 'normal' && guide[lang]) {
    const copy = guide[lang];
    return {icon: guide.icon, ...copy, tips: canBuild ? generalTipsWithCoding[lang] : copy.tips,
      fixedTipCount: GENERAL_FIXED_TIP_COUNT};
  }
  return guide && {icon: guide.icon, ...guide[lang]};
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

/** One status pill per call, without announcing every rotation to screen readers. */
export function mountSceneTips(root, lang) {
  const tip = root.querySelector('.scene-tip-text');
  const toggle = root.querySelector('button');
  let tips = [];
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
      index = (index + 1) % tips.length;
      draw();
    }, ROTATION_MS);
  };
  toggle.addEventListener('click', () => {
    paused = !paused;
    update();
  });
  return (examples, currentCall, fixedTipCount = 0) => {
    if (examples && examples === previousExamples && currentCall === previousCall) return;
    previousExamples = examples;
    previousCall = currentCall;
    tips = [...(examples ?? [])];
    for (let i = tips.length - 1; i > fixedTipCount; i--) {
      const j = fixedTipCount + Math.floor(Math.random() * (i - fixedTipCount + 1));
      [tips[i], tips[j]] = [tips[j], tips[i]];
    }
    index = 0;
    root.hidden = !tips.length;
    if (tips.length) draw();
    update();
  };
}
