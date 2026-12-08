import {icon} from './ui-icons.js';

function labelledScene(iconName, en, zh) {
  const copy = ([title, description, ...tips]) => ({title, description, tips});
  return {icon: iconName, en: copy(en), zh: copy(zh)};
}

export const SCENE_GUIDES = {
  normal: labelledScene('mic',
    ['General call', 'Talk about anything', 'Help me plan my weekend.', 'Let’s practice a short conversation in English.'],
    ['普通通话', '随意聊聊', '帮我安排一下这个周末。', '陪我练一段英语对话。']),
  fourhz: labelledScene('globe',
    ['Web browsing', 'Explore the 4Hz site by voice', 'Show me the pricing page.', 'What can 4Hz help me do?'],
    ['网页浏览', '用语音浏览 4Hz 网站', '打开价格页。', '4Hz 能帮我做什么？']),
  amphionteam: labelledScene('globe',
    ['AmphionTeam GitHub', 'Explore projects and repositories', 'What projects has AmphionTeam released?', 'Open the AmphionLive repository.'],
    ['AmphionTeam GitHub', '了解团队项目和代码仓库', 'AmphionTeam 发布了哪些项目？', '打开 AmphionLive 的代码仓库。']),
  'todo-list': labelledScene('list-checks',
    ['To-do list', 'Edit tasks and add features by voice', 'Add a task to buy groceries.', 'Add a filter for completed tasks.'],
    ['待办清单', '用语音编辑待办和添加功能', '加一项买菜的待办。', '加一个筛选已完成事项的功能。']),
  'robot-yard': labelledScene('bot',
    ['Robot Yard', 'Guide the robot and avoid the guards', 'Move right three squares, then down two.', 'Where are the guards?'],
    ['机器人仓库', '指挥机器人避开守卫', '向右三格，再向下两格。', '守卫在哪里？']),
  'voice-cloning': labelledScene('audio-lines',
    ['Voice Cloning', 'Try voices from the on-screen list', 'Use the first voice on the list.', 'Go back to your original voice.'],
    ['声音克隆', '试用页面列表里的声音', '换成列表里的第一个声音。', '换回你原来的声音。']),
  'solar-system': labelledScene('globe',
    ['Solar system', 'Customize the interactive model', 'Make the planets orbit more slowly.', 'Add a label to each planet.'],
    ['太阳系', '修改互动太阳系模型', '让行星公转慢一点。', '给每颗行星加上名称。']),
  blank: labelledScene('terminal',
    ['Web coding', 'Build a page by voice', 'Build a simple countdown timer.', 'Make a page to track the books I’ve read.'],
    ['网页编程', '用语音创建网页', '做一个简单的倒计时。', '做个网页记录我读过的书。']),
  sorting: labelledScene('shuffle',
    ['Sorting visualizer', 'Explore and compare sorting algorithms', 'Show me how insertion sort works.', 'Slow the animation down so I can follow each step.'],
    ['排序可视化', '观察和比较排序算法', '演示一下插入排序是怎么工作的。', '把动画放慢，让我看清每一步。']),
  'star-catcher': labelledScene('layout-grid',
    ['Star Catcher', 'Change the game’s rules or appearance', 'Make the stars fall faster.', 'Add a high-score table.'],
    ['接星星', '修改游戏规则或画面', '让星星掉得更快一点。', '加一个分数排行榜。']),
  order: labelledScene('phone',
    ['Restaurant ordering', 'Call a restaurant and order food', 'What’s on the menu?', 'Tell me the total before placing the order.'],
    ['餐厅点餐', '打电话看菜单、下单', '菜单上有什么？', '下单前先告诉我总价。']),
};

export function sceneGuide(id, lang) {
  const guide = SCENE_GUIDES[id];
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
  return examples => {
    tips = examples ?? [];
    index = 0;
    root.hidden = !tips.length;
    if (tips.length) draw();
    update();
  };
}
