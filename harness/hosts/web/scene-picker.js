import {icon} from './ui-icons.js';

function labelledScene(iconName, en, zh) {
  const copy = ([title, description, ...tips]) => ({title, description, tips});
  return {icon: iconName, en: copy(en), zh: copy(zh)};
}

export const SCENE_GUIDES = {
  normal: labelledScene('mic',
    ['General call', 'Ask a question or give the assistant a task',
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
      'Open the getting-started guide and tell me how to make my first API call.',
      'Compare real-time transcription and recorded-file transcription.',
      'Which product tells me who spoke when in a meeting?',
      'Show me how to transcribe just one speaker from a recording.',
      'Open the browser transcription playground.',
      'Where can I try detecting AI-generated speech?',
      'Open the documentation for enrolling and managing voiceprints.',
      'Find the docs for adding custom vocabulary to transcription.',
      'Open the service status page.'],
    ['网页浏览', '用语音浏览 4Hz 网站',
      '打开价格页，帮我找到语音转写的价格。',
      '打开入门文档，告诉我怎样发起第一次 API 调用。',
      '对比一下实时转写和录音文件转写。',
      '哪个产品可以识别会议里谁在什么时候说话？',
      '给我看看怎么只转写录音中的一个指定说话人。',
      '打开浏览器里的转写体验页面。',
      '在哪里可以试用 AI 生成语音检测？',
      '打开关于录入和管理声纹的文档。',
      '找到给语音转写添加自定义词汇的文档。',
      '打开服务状态页。']),
  'robot-yard': labelledScene('bot',
    ['Robot Yard', 'Guide the robot and avoid the guards',
      'Move right three squares, then down two.',
      'Where are the guards, and which one is closest?',
      'What’s the goal of this level?',
      'Tell me where the robot and the flag are.',
      'Go to the flag using a path around the walls.',
      'Move the robot to cell C4.',
      'Find the key and go to it.',
      'Check whether the door is locked.',
      'Restart this level.',
      'Switch to level three.'],
    ['机器人仓库', '指挥机器人避开守卫',
      '向右三格，再向下两格。',
      '守卫都在哪儿？哪个离机器人最近？',
      '这一关的目标是什么？',
      '告诉我机器人和旗子分别在哪儿。',
      '绕开墙，走到旗子那儿。',
      '让机器人走到 C4。',
      '找到钥匙，然后走过去。',
      '看看门锁着没有。',
      '重开这一关。',
      '切到第三关。']),
  'voice-cloning': labelledScene('audio-lines',
    ['Voice Cloning', 'Try voices from the on-screen list',
      'Use the first voice on the list.',
      'Switch to the low male voice and count to five.',
      'Say “Ready for adventure!” in the anime voice.',
      'Use the whisper voice to say “The library closes at eight.”',
      'Use Actor A’s voice to read a one-line station announcement.',
      'What voices can I choose from?',
      'Which voice on the list is the whisper?',
      'Switch to the sixth voice on the list.',
      'Use the last voice on the list and say “Good morning.”',
      'Keep the current voice and say “See you tomorrow.”'],
    ['声音克隆', '试用页面列表里的声音',
      '换成列表里的第一个声音。',
      '用低沉男声从一数到五。',
      '用动漫角色的声音说「准备好冒险了吗？」',
      '用耳语说「图书馆晚上八点关门」。',
      '用演员 A 的声音念一句车站广播。',
      '我可以选哪些声音？',
      '列表里哪个是耳语？',
      '换成列表里的第六个声音。',
      '用列表里最后一个声音说「早上好」。',
      '保持现在的声音，说一句「明天见」。']),
  blank: labelledScene('terminal',
    ['Web coding', 'Build a page by voice',
      'Build a countdown timer with Start, Pause and Reset.',
      'Make a page to track the books I’ve read and mark my favorites.',
      'Build a five-question quiz that shows the score at the end.',
      'Make a to-do list that separates open and completed tasks.',
      'Build a tip calculator with a bill splitter.',
      'Create a flashcard page that flips to reveal each answer.',
      'Make a Pomodoro timer with 25-minute work and 5-minute break presets.',
      'Build a scorekeeper for two teams with a reset button.',
      'Create a color palette tool that shows the hex code of each swatch.',
      'Make a simple temperature converter for Celsius and Fahrenheit.'],
    ['网页编程', '用语音创建网页',
      '做一个有开始、暂停和重置按钮的倒计时。',
      '做个网页记录我读过的书，并能标记最喜欢的书。',
      '做一个五题小测验，答完显示分数。',
      '做一份待办清单，分开显示未完成和已完成事项。',
      '做一个能算小费、也能分摊账单的计算器。',
      '做一页学习卡片，翻面可以看答案。',
      '做个番茄钟，预设专注 25 分钟、休息 5 分钟。',
      '做个两队计分器，加一个重置按钮。',
      '做个调色板工具，显示每个色块的十六进制色值。',
      '做一个简单的摄氏度和华氏度换算器。']),
  order: labelledScene('phone',
    ['Restaurant ordering', 'Call a restaurant and order food',
      'What’s on the menu?',
      'Tell me the total before placing the order.',
      'Which drinks are available, and how much are they?',
      'What’s the least expensive main dish?',
      'Do you have any vegetarian options on the menu?',
      'Recommend a main and a drink that fit a twenty-dollar budget.',
      'Can you make the dish you just recommended without onions?',
      'Put together an order for two people and read it back before submitting.',
      'Make that two instead of one, and tell me the updated total.',
      'Remove the drink from the draft order and read the order back.'],
    ['餐厅点餐', '打电话看菜单、下单',
      '菜单上有什么？',
      '下单前先告诉我总价。',
      '有哪些饮料可选？各多少钱？',
      '最便宜的主菜是什么？',
      '菜单上有哪些素食选项？',
      '二十美元以内，帮我搭配一份主菜和一杯饮料。',
      '刚才推荐的那道菜能不放洋葱吗？',
      '帮我们两个人搭配一份订单，提交前先复述一下。',
      '刚才那份改成两份，再告诉我新的总价。',
      '先把饮料从订单里去掉，再复述一下现在的订单。']),
};

const generalTipsWithCoding = {
  en: ["Please build me a game I can play. It's a snake game.", 'Build me a to-do list where I can check off tasks.',
    ...SCENE_GUIDES.normal.en.tips],
  zh: ['请帮我做一个能玩的游戏。我想玩贪吃蛇。', '帮我做一个待办清单，可以勾选已完成的任务。',
    ...SCENE_GUIDES.normal.zh.tips],
};

export function sceneGuide(id, lang, canBuild = false) {
  const guide = SCENE_GUIDES[id];
  if (id === 'normal' && canBuild && guide[lang]) {
    return {icon: guide.icon, ...guide[lang], tips: generalTipsWithCoding[lang]};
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
    const opensUp = below < Math.min(list.scrollHeight, 320) && above > below;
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
  return (examples, currentCall) => {
    if (examples && examples === previousExamples && currentCall === previousCall) return;
    previousExamples = examples;
    previousCall = currentCall;
    tips = [...(examples ?? [])];
    for (let i = tips.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tips[i], tips[j]] = [tips[j], tips[i]];
    }
    index = 0;
    root.hidden = !tips.length;
    if (tips.length) draw();
    update();
  };
}
