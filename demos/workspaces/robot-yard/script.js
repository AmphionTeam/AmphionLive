// Robot Yard: a chase on a grid. Guards follow the robot, one cell for every third step of it (a quick one every other step);
// reach the goal before one catches it. The voice assistant plays it through tool calls (tools.json), or you play it
// with the arrow keys. The web app around this page posts {type: 'amphion.tool', id, name, arguments} and gets back
// {type: 'amphion.tool.result', id, result}; result is the compact JSON the voice model reads and speaks from.

const CONFIG = {
  stepMs: 130, // animation time per cell
  columns: 'ABCDEFGHI',
  rows: 7,
};

// Legend: . floor, # wall, @ robot, F flag, * star, k key, D door, g guard (moves every third step), G quick guard (every
// other step). A guard's first move comes after that many steps of the robot, so each challenge starts with a lead.
const LEVELS = [
  {
    title: {zh: '跑向旗子', en: 'Run for the flag'},
    goal: {zh: '守卫在后面追：赶在它抓住你之前跑到旗子。', en: 'A guard is after you: reach the flag before it catches you.'},
    win: 'flag',
    map: [
      '.........',
      '.@.......',
      '.........',
      '...###...',
      '.........',
      '.......F.',
      'g........',
    ],
  },
  {
    title: {zh: '边跑边捡星星', en: 'Stars on the run'},
    goal: {zh: '躲开守卫，拿到全部三颗星星。', en: 'Pick up all three stars without getting caught.'},
    win: 'stars',
    map: [
      '*.......g',
      '...#.....',
      '.@.#.....',
      '...#.....',
      '.........',
      '..*......',
      '.*.......',
    ],
  },
  {
    title: {zh: '钥匙和门', en: 'Key and door'},
    goal: {zh: '拿到钥匙，打开门，再跑到旗子。', en: 'Get the key, open the door, then reach the flag.'},
    win: 'flag',
    map: [
      '....#....',
      '.k..#..F.',
      '....#....',
      '..@.D....',
      '....#....',
      '....#....',
      'g...#....',
    ],
  },
  {
    title: {zh: '快速守卫', en: 'A quick guard'},
    goal: {zh: '这个守卫比别的快：别往它那边走，跑到旗子。', en: 'This guard is quicker than the others: keep away from it and reach the flag.'},
    win: 'flag',
    map: [
      'G........',
      '.###.###.',
      '.........',
      '.#.###.#.',
      '....@....',
      '.###.###.',
      '........F',
    ],
  },
  {
    title: {zh: '两个守卫', en: 'Two guards'},
    goal: {zh: '两个守卫从两边包抄：跑到左下角的旗子。', en: 'Two guards close in from both sides: reach the flag in the bottom-left corner.'},
    win: 'flag',
    map: [
      'g........',
      '.........',
      '..##.##..',
      '....@....',
      '..##.##..',
      '.........',
      'F.......g',
    ],
  },
];

// Inline previews can set a language. Standalone pages use the URL, saved preference, or browser language.
const LANG = (() => {
  const previewLanguage = document.documentElement.dataset.previewLanguage;
  if (previewLanguage === 'en' || previewLanguage === 'zh') return previewLanguage;
  let lang = new URLSearchParams(location.search).get('lang');
  try {
    if (lang === 'en' || lang === 'zh') localStorage.setItem('lang', lang);
    else lang = localStorage.getItem('lang');
  } catch {
    // storage blocked: the query or the browser decides
  }
  return lang === 'en' || lang === 'zh' ? lang : /^zh/i.test(navigator.language) ? 'zh' : 'en';
})();
const TEXT = {
  zh: {
    label: (n, of) => `挑战 ${n} / ${of}`, ready: '用语音指挥机器人躲开守卫，也可以用方向键。', restart: '重来', prev: '上一关', next: '下一关',
    done: '完成！', caught: '被抓住了！', again: '说「重来」再试一次。', nextHint: n => `说「下一关」继续，或者选择挑战 ${n}`, last: '全部挑战都完成了！',
    moved: (dir, n, stopped) => `向${{up: '上', down: '下', left: '左', right: '右'}[dir]} ${n} 格${stopped ? '（被挡住）' : ''}`,
    walked: label => `走到了 ${label}`, board: '游戏棋盘',
  },
  en: {
    label: (n, of) => `Challenge ${n} of ${of}`, ready: 'Steer the robot by voice, away from the guards, or use the arrow keys.', restart: 'Restart',
    prev: 'Previous', next: 'Next', done: 'Done!', caught: 'Caught!', again: 'Say "restart" to try again.',
    nextHint: n => `Say "next" to go on, or pick challenge ${n}`, last: 'Every challenge is done!',
    moved: (dir, n, stopped) => `${dir} ${n} cell${n === 1 ? '' : 's'}${stopped ? ' (blocked)' : ''}`,
    walked: label => `Walked to ${label}`, board: 'Game board',
  },
}[LANG];

const DIRECTIONS = {
  up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0],
  上: [0, -1], 下: [0, 1], 左: [-1, 0], 右: [1, 0],
  north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0],
};
const OBJECT_NAMES = {
  flag: 'flag', exit: 'flag', 旗子: 'flag', 旗: 'flag', 出口: 'flag', 终点: 'flag',
  star: 'star', stars: 'star', 星星: 'star', 星: 'star',
  key: 'key', 钥匙: 'key',
  door: 'door', 门: 'door',
};

const $ = id => document.getElementById(id);
const board = $('board');

let level = 0;
let state; // {robot: {c, r}, walls: Set, items: [{kind, c, r, gone}], guards: [{c, r, every, steps}], hasKey, done, caught}
let cells = []; // [r][c] -> cell element
let pieces = new Map(); // item, guard or 'robot' -> element
let animating = Promise.resolve();

// ------------------------------------------------------------------ coordinates

const name = (c, r) => `${CONFIG.columns[c]}${r + 1}`;
const inside = (c, r) => c >= 0 && c < CONFIG.columns.length && r >= 0 && r < CONFIG.rows;
const itemAt = (c, r) => state.items.find(item => !item.gone && item.c === c && item.r === r);
const guardAt = (c, r) => state.guards.find(guard => guard.c === c && guard.r === r);
const isWall = (c, r) => state.walls.has(`${c},${r}`);
const lockedDoor = (c, r) => itemAt(c, r)?.kind === 'door';

function parseCell(text) {
  const match = /^\s*([A-Ia-i])\s*([1-7])\s*$/.exec(text);
  return match ? {c: CONFIG.columns.indexOf(match[1].toUpperCase()), r: Number(match[2]) - 1} : null;
}

// ------------------------------------------------------------------ level setup

function loadLevel(index) {
  level = index;
  const spec = LEVELS[level];
  state = {robot: null, walls: new Set(), items: [], guards: [], hasKey: false, done: false, caught: false};
  spec.map.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === '#') state.walls.add(`${c},${r}`);
    else if (ch === '@') state.robot = {c, r};
    else if (ch === 'g' || ch === 'G') state.guards.push({c, r, every: ch === 'G' ? 2 : 3, steps: 0});
    else if (ch === '*') state.items.push({kind: 'star', c, r});
    else if (ch === 'F') state.items.push({kind: 'flag', c, r});
    else if (ch === 'k') state.items.push({kind: 'key', c, r});
    else if (ch === 'D') state.items.push({kind: 'door', c, r});
  }));
  buildBoard();
  renderHeader();
  $('banner').hidden = true;
  setStatus(TEXT.ready);
}

function buildBoard() {
  board.replaceChildren();
  pieces = new Map();
  board.append(Object.assign(document.createElement('span'), {className: 'label'}));
  for (const letter of CONFIG.columns) board.append(Object.assign(document.createElement('span'), {className: 'label', textContent: letter}));
  cells = [];
  for (let r = 0; r < CONFIG.rows; r++) {
    board.append(Object.assign(document.createElement('span'), {className: 'label', textContent: String(r + 1)}));
    cells.push([]);
    for (let c = 0; c < CONFIG.columns.length; c++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      if (isWall(c, r)) cell.classList.add('wall');
      cell.title = name(c, r);
      board.append(cell);
      cells[r].push(cell);
    }
  }
  for (const item of state.items) board.append(makePiece(item));
  for (const guard of state.guards) board.append(makePiece(guard));
  board.append(makePiece('robot'));
  placeAll();
}

function makePiece(item) {
  const el = document.createElement('div');
  if (item === 'robot') {
    el.className = 'piece robot';
    el.innerHTML = '<div class="body"></div>';
  } else if (item.every !== undefined) {
    el.className = `piece guard${item.every < 3 ? ' fast' : ''}`;
    el.innerHTML = '<div class="ghost"></div>';
  } else if (item.kind === 'door') {
    el.className = 'piece door';
    el.innerHTML = '<div class="slab"></div>';
  } else {
    el.className = `piece ${item.kind}`;
    el.textContent = {star: '★', flag: '⚑', key: '🔑'}[item.kind];
  }
  pieces.set(item, el);
  return el;
}

function place(item, c, r) {
  const el = pieces.get(item);
  if (!el) return; // a piece of a challenge that was left while it moved
  const cell = cells[r][c];
  el.style.left = `${cell.offsetLeft}px`;
  el.style.top = `${cell.offsetTop}px`;
}

function placeAll() {
  place('robot', state.robot.c, state.robot.r);
  for (const item of state.items) {
    place(item, item.c, item.r);
    pieces.get(item).classList.toggle('gone', Boolean(item.gone));
  }
  for (const guard of state.guards) place(guard, guard.c, guard.r);
  pieces.get('robot').classList.toggle('carrying', state.hasKey);
  pieces.get('robot').classList.toggle('caught', state.caught);
}

function renderHeader() {
  const spec = LEVELS[level];
  $('levelLabel').textContent = TEXT.label(level + 1, LEVELS.length);
  $('levelTitle').textContent = spec.title[LANG];
  $('levelGoal').textContent = spec.goal[LANG];
}

function setStatus(text) {
  $('status').textContent = text;
}

// ------------------------------------------------------------------ rules

/** Whether the challenge is complete (LEVELS[level].win). */
function checkDone() {
  const spec = LEVELS[level];
  const flag = state.items.find(item => item.kind === 'flag');
  if (spec.win === 'flag') return Boolean(flag && state.robot.c === flag.c && state.robot.r === flag.r);
  return !state.items.some(item => item.kind === 'star' && !item.gone);
}

function whatIsLeft() {
  const spec = LEVELS[level];
  if (state.caught) return 'nothing: a guard caught the robot; restart_level tries again';
  if (state.done) return 'nothing: the challenge is complete';
  if (spec.win === 'stars') {
    const stars = state.items.filter(item => item.kind === 'star' && !item.gone);
    return `${stars.length} star${stars.length === 1 ? '' : 's'} at ${stars.map(s => name(s.c, s.r)).join(', ')}`;
  }
  const door = state.items.find(item => item.kind === 'door' && !item.gone);
  const flag = state.items.find(item => item.kind === 'flag');
  if (door && !state.hasKey) return `get the key, open the door at ${name(door.c, door.r)}, reach the flag at ${name(flag.c, flag.r)}`;
  return `reach the flag at ${name(flag.c, flag.r)}`;
}

/** Cells between the robot and the nearest guard, walking. */
function nearestGuard() {
  const near = state.guards.map(guard => pathBetween(guard, state.robot, {guard: true})?.length ?? Infinity);
  return near.length ? Math.min(...near) : undefined;
}

/**
 * The shortest walk from `from` to `to` (BFS), as the cells after `from`: walls and a locked door block it (the robot
 * opens the door with the key); a guard's walk also goes around the other guards, the robot's around every guard.
 * Null when there is none.
 */
function pathBetween(from, to, {guard = false, goals} = {}) {
  const key = (c, r) => `${c},${r}`;
  const want = new Set((goals ?? [to]).map(g => key(g.c, g.r)));
  const prev = new Map([[key(from.c, from.r), null]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift();
    if (want.has(key(cur.c, cur.r))) {
      const path = [];
      for (let at = cur; at && key(at.c, at.r) !== key(from.c, from.r); at = prev.get(key(at.c, at.r))) path.unshift(at);
      return path;
    }
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const c = cur.c + dc;
      const r = cur.r + dr;
      if (!inside(c, r) || isWall(c, r) || prev.has(key(c, r))) continue;
      if (lockedDoor(c, r) && (guard || !state.hasKey)) continue;
      const other = guardAt(c, r);
      if (other && other !== from && !want.has(key(c, r))) continue;
      prev.set(key(c, r), cur);
      queue.push({c, r});
    }
  }
  return null;
}

/**
 * One step of the robot by (dc, dr), changing state. Returns {moved, blocked, collected, opened, caught}. Stars and the
 * key are picked up; the door opens when the robot carries the key; stepping onto a guard is getting caught.
 */
function step(dc, dr) {
  const c = state.robot.c + dc;
  const r = state.robot.r + dr;
  if (!inside(c, r)) return {blocked: 'the edge of the board'};
  if (isWall(c, r)) return {blocked: `a wall at ${name(c, r)}`};
  const item = itemAt(c, r);
  const event = {moved: true};
  if (item?.kind === 'door') {
    if (!state.hasKey) return {blocked: `the locked door at ${name(c, r)} (the key opens it)`};
    item.gone = true;
    event.opened = `the door at ${name(c, r)}`;
  } else if (item?.kind === 'star' || item?.kind === 'key') {
    item.gone = true;
    if (item.kind === 'key') state.hasKey = true;
    event.collected = `${item.kind} at ${name(c, r)}`;
  }
  state.robot = {c, r};
  if (guardAt(c, r)) event.caught = true;
  return event;
}

/** The guards' turn after a step of the robot: each comes one cell closer on every third step (a quick one every other). */
function guardsMove() {
  for (const guard of state.guards) {
    guard.steps += 1;
    if (guard.steps % guard.every) continue;
    const path = pathBetween(guard, state.robot, {guard: true});
    if (path?.length) {
      guard.c = path[0].c;
      guard.r = path[0].r;
    }
    if (guard.c === state.robot.c && guard.r === state.robot.r) return true;
  }
  return false;
}

/** After the robot's step: done, caught, or the guards' turn. True when the walk has to stop. */
function afterStep(event, snapshots) {
  if (event.caught) state.caught = true;
  else if (!checkDone() && guardsMove()) state.caught = true;
  snapshots.push(snapshot());
  return state.caught || checkDone();
}

/** Plays the moves already applied to state, one cell at a time, from snapshots taken after each step. */
function animate(snapshots) {
  animating = animating.then(() => new Promise(resolve => {
    let i = 0;
    const next = () => {
      if (i >= snapshots.length) {
        placeAll();
        resolve();
        return;
      }
      const snap = snapshots[i++];
      place('robot', snap.robot.c, snap.robot.r);
      for (const [item, pos] of snap.items) {
        place(item, pos.c, pos.r);
        pieces.get(item)?.classList.toggle('gone', pos.gone);
      }
      for (const [guard, pos] of snap.guards) place(guard, pos.c, pos.r);
      setTimeout(next, CONFIG.stepMs);
    };
    next();
  }));
  return animating;
}

const snapshot = () => ({robot: {...state.robot}, items: state.items.map(item => [item, {c: item.c, r: item.r, gone: Boolean(item.gone)}]),
  guards: state.guards.map(guard => [guard, {c: guard.c, r: guard.r}])});

function bump() {
  const el = pieces.get('robot');
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

function showBanner(title, text) {
  $('bannerTitle').textContent = title;
  $('bannerText').textContent = text;
  $('banner').classList.toggle('lost', state.caught);
  $('banner').hidden = false;
}

/** After a move: mark completion or the catch, and build the common part of the result. */
function finish(result) {
  const wasDone = state.done;
  state.done = !state.caught && checkDone();
  result.robot = name(state.robot.c, state.robot.r);
  if (state.hasKey) result.has_key = true;
  result.guards = state.guards.map(guard => name(guard.c, guard.r));
  const near = nearestGuard();
  if (near !== undefined && !state.caught) result.nearest_guard_cells = near;
  const shown = level;
  if (state.caught) {
    result.caught = true;
    result.next = 'a guard caught the robot: restart_level tries again';
    animating.then(() => level === shown && state.caught && showBanner(TEXT.caught, TEXT.again));
  }
  result.challenge_complete = state.done;
  if (state.done && !wasDone) {
    const next = level + 1 < LEVELS.length ? level + 2 : null;
    result.next = next ? `challenge ${next}: ${LEVELS[level + 1].title.en}` : 'that was the last challenge';
    animating.then(() => {
      if (level !== shown || !state.done) return; // another challenge was chosen while the robot was moving
      showBanner(TEXT.done, next ? TEXT.nextHint(next) : TEXT.last);
    });
  }
  // No "left" here: a to-do in every move's result reads as a prompt to keep playing; look reports it.
  return result;
}

const over = () => (state.caught ? {ok: false, error: 'a guard caught the robot; use restart_level or choose_level'}
  : state.done ? {ok: false, error: 'this challenge is already complete; use choose_level or restart_level'} : null);

// ------------------------------------------------------------------ tools (tools.json)

const NUMBERS = {一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8};

/**
 * "right 3, down 2" (or 「往右三格，再往下两格」, 「右3 下2」) as [{delta, steps, direction}]; a move without a number is
 * one cell. Directions in English or Chinese, numbers as digits or 一 to 八.
 */
function parseMoves(text) {
  const parts = String(text ?? '').split(/[,，;；、。]|然后|再|\bthen\b|\band\b/i).map(part => part.trim()).filter(Boolean);
  return parts.map(part => {
    const lower = part.toLowerCase();
    const key = Object.keys(DIRECTIONS).find(word => lower.includes(word));
    const digits = /\d+/.exec(part)?.[0];
    const steps = digits ? Number(digits) : [...part].map(ch => NUMBERS[ch]).find(Boolean) ?? 1;
    return {delta: DIRECTIONS[key], steps, direction: key, text: part};
  });
}

const ENGLISH = delta => (delta[0] ? (delta[0] > 0 ? 'right' : 'left') : (delta[1] > 0 ? 'down' : 'up'));

function moveRobot({moves, direction, steps}) {
  // `moves` ("right 3, down 2"); a direction and steps pair is accepted too.
  const plan = moves !== undefined ? parseMoves(moves) : parseMoves(`${direction ?? ''} ${steps ?? ''}`);
  if (!plan.length) return {ok: false, error: 'no moves given; say e.g. "right 3" or "right 3, down 2"'};
  const bad = plan.find(move => !move.delta);
  if (bad) return {ok: false, error: `no direction in "${bad.text}"; use up, down, left or right`};
  if (plan.some(move => !(move.steps >= 1 && move.steps <= 8))) return {ok: false, error: 'each move is 1 to 8 cells'};
  const ended = over();
  if (ended) return ended;
  const result = {ok: true, moves: []};
  const snapshots = [];
  const collected = [];
  let stop = false;
  for (const move of plan) {
    const done = {direction: ENGLISH(move.delta), cells: 0};
    for (let i = 0; i < move.steps && !stop; i++) {
      const event = step(...move.delta);
      if (event.blocked) {
        done.stopped_by = event.blocked;
        break;
      }
      done.cells++;
      if (event.collected) collected.push(event.collected);
      if (event.opened) result.opened = event.opened;
      stop = afterStep(event, snapshots);
    }
    result.moves.push(done);
    if (done.stopped_by || stop) break; // a blocked move ends the sequence
  }
  if (collected.length) result.collected = collected;
  if (!snapshots.length) bump();
  animate(snapshots);
  setStatus(result.moves.map(m => TEXT.moved(m.direction, m.cells, Boolean(m.stopped_by))).join(LANG === 'zh' ? '，' : ', '));
  return finish(result);
}

function goTo({target}) {
  const ended = over();
  if (ended) return ended;
  const text = String(target ?? '').trim();
  const cell = parseCell(text);
  let goals;
  let label;
  if (cell) {
    if (isWall(cell.c, cell.r)) return {ok: false, error: `${name(cell.c, cell.r)} is a wall`};
    goals = [cell];
    label = name(cell.c, cell.r);
  } else {
    const kind = OBJECT_NAMES[text.toLowerCase()] ?? OBJECT_NAMES[text];
    if (!kind) return {ok: false, error: `unknown target ${text}; use an object name or a cell like C4`};
    const found = state.items.filter(item => !item.gone && item.kind === kind);
    if (!found.length) return {ok: false, error: `there is no ${text} on this board`};
    // A closed door is walked up to, not into.
    goals = kind === 'door' && !state.hasKey
      ? found.flatMap(item => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dc, dr]) => ({c: item.c + dc, r: item.r + dr})))
        .filter(p => inside(p.c, p.r) && !isWall(p.c, p.r) && !itemAt(p.c, p.r))
      : found.map(item => ({c: item.c, r: item.r}));
    label = text;
  }
  const path = pathBetween(state.robot, null, {goals});
  if (!path) {
    bump();
    const door = state.items.find(item => item.kind === 'door' && !item.gone);
    const why = door && !state.hasKey ? `the locked door at ${name(door.c, door.r)} is in the way; get the key first`
      : 'walls or guards are in the way';
    return finish({ok: false, error: `no free path to ${label}: ${why}`});
  }
  const result = {ok: true, walked: 0};
  const snapshots = [];
  const collected = [];
  for (const at of path) {
    const event = step(at.c - state.robot.c, at.r - state.robot.r);
    result.walked++;
    if (event.collected) collected.push(event.collected);
    if (event.opened) result.opened = event.opened;
    if (afterStep(event, snapshots)) break;
  }
  if (collected.length) result.collected = collected;
  animate(snapshots);
  setStatus(TEXT.walked(label));
  return finish(result);
}

function look() {
  const spec = LEVELS[level];
  const objects = {};
  for (const item of state.items.filter(i => !i.gone)) {
    const at = name(item.c, item.r);
    if (item.kind === 'star') (objects.stars ??= []).push(at);
    else objects[item.kind] = at;
  }
  const walls = [...state.walls].map(w => w.split(',').map(Number)).map(([c, r]) => name(c, r));
  return {
    challenge: level + 1, of: LEVELS.length, title: spec.title.en, goal: spec.goal.en,
    robot: name(state.robot.c, state.robot.r), ...(state.hasKey ? {has_key: true} : {}),
    guards: state.guards.map(guard => ({at: name(guard.c, guard.r), moves: guard.every === 2 ? 'every other step' : 'every third step'})),
    ...(state.caught ? {} : {nearest_guard_cells: nearestGuard()}),
    objects, walls, caught: state.caught, challenge_complete: state.done, left: whatIsLeft(),
  };
}

function chooseLevel({level: wanted}) {
  const n = Math.round(Number(wanted));
  if (!(n >= 1 && n <= LEVELS.length)) return {ok: false, error: `there are challenges 1 to ${LEVELS.length}`};
  loadLevel(n - 1);
  return {ok: true, ...look()};
}

function restartLevel() {
  loadLevel(level);
  return {ok: true, ...look()};
}

const TOOLS = {move_robot: moveRobot, go_to: goTo, look, restart_level: restartLevel, choose_level: chooseLevel};

function runTool(name, args) {
  const tool = TOOLS[name];
  if (!tool) return {ok: false, error: `unknown tool ${name}`};
  const shown = Object.values(args ?? {}).join(', ');
  $('lastCall').textContent = `🎤 ${name}(${shown})`;
  try {
    return tool(args ?? {});
  } catch (error) {
    return {ok: false, error: String(error.message ?? error)};
  }
}

// The web app asks: only the page that embeds this one may call the tools.
window.addEventListener('message', event => {
  const message = event.data;
  if (event.source !== window.parent || message?.type !== 'amphion.tool') return;
  const result = runTool(message.name, message.arguments);
  event.source.postMessage({type: 'amphion.tool.result', id: message.id, result}, event.origin === 'null' ? '*' : event.origin);
});

// ------------------------------------------------------------------ keyboard and buttons

window.addEventListener('keydown', event => {
  const key = {ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right'}[event.key];
  if (!key) return;
  event.preventDefault();
  moveRobot({direction: key, steps: 1});
});
$('restart').addEventListener('click', () => loadLevel(level));
$('prevLevel').addEventListener('click', () => loadLevel((level + LEVELS.length - 1) % LEVELS.length));
$('nextLevel').addEventListener('click', () => loadLevel((level + 1) % LEVELS.length));
window.addEventListener('resize', placeAll);

document.documentElement.lang = LANG === 'zh' ? 'zh-CN' : 'en';
document.title = LANG === 'zh' ? '机器人仓库' : 'Robot Yard';
$('restart').textContent = TEXT.restart;
$('prevLevel').setAttribute('aria-label', TEXT.prev);
$('nextLevel').setAttribute('aria-label', TEXT.next);
board.setAttribute('aria-label', TEXT.board);
loadLevel(0);
