// Robot Yard: a grid puzzle the voice assistant plays through tool calls (tools.json), or you play with the arrow keys.
// The web app around this page posts {type: 'amphion.tool', id, name, arguments} and gets back
// {type: 'amphion.tool.result', id, result}; result is the compact JSON the voice model reads and speaks from.

const CONFIG = {
  stepMs: 130, // animation time per cell
  columns: 'ABCDEFGHI',
  rows: 7,
};

// Legend: . floor, # wall, @ robot, F flag, * star, r red box, u blue box, x red pad, o blue pad, k key, D door.
const LEVELS = [
  {
    title: {zh: '走到旗子', en: 'Reach the flag'},
    goal: {zh: '把机器人开到绿色旗子那里。', en: 'Drive the robot onto the green flag.'},
    win: 'flag',
    map: [
      '.........',
      '.@.......',
      '.........',
      '...###...',
      '.........',
      '.......F.',
      '.........',
    ],
  },
  {
    title: {zh: '收集星星', en: 'Collect the stars'},
    goal: {zh: '拿到全部三颗星星。', en: 'Pick up all three stars.'},
    win: 'stars',
    map: [
      '*........',
      '...#.....',
      '.@.#..*..',
      '...#.....',
      '.........',
      '....*....',
      '.........',
    ],
  },
  {
    title: {zh: '推箱子', en: 'Push the box'},
    goal: {zh: '把红色箱子推到红色区域上。', en: 'Push the red box onto the red pad.'},
    win: 'boxes',
    map: [
      '.........',
      '.........',
      '.@..r....',
      '.........',
      '.........',
      '....x....',
      '.........',
    ],
  },
  {
    title: {zh: '两个箱子', en: 'Two boxes'},
    goal: {zh: '红箱子放到红色区域，蓝箱子放到蓝色区域。', en: 'Red box onto the red pad, blue box onto the blue pad.'},
    win: 'boxes',
    map: [
      '.........',
      '.r....u..',
      '.........',
      '....@....',
      '...#.#...',
      '.x....o..',
      '.........',
    ],
  },
  {
    title: {zh: '钥匙和门', en: 'Key and door'},
    goal: {zh: '先拿钥匙，打开门，再走到旗子。', en: 'Get the key, open the door, then reach the flag.'},
    win: 'flag',
    map: [
      '....#....',
      '.k..#..F.',
      '....#....',
      '..@.D....',
      '....#....',
      '....#....',
      '....#....',
    ],
  },
];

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
  red_box: 'red_box', 'red box': 'red_box', 红箱子: 'red_box', 红色箱子: 'red_box',
  blue_box: 'blue_box', 'blue box': 'blue_box', 蓝箱子: 'blue_box', 蓝色箱子: 'blue_box',
  red_pad: 'red_pad', 'red pad': 'red_pad', 红色区域: 'red_pad', 红区: 'red_pad', 红垫子: 'red_pad',
  blue_pad: 'blue_pad', 'blue pad': 'blue_pad', 蓝色区域: 'blue_pad', 蓝区: 'blue_pad', 蓝垫子: 'blue_pad',
};

const $ = id => document.getElementById(id);
const board = $('board');

let level = 0;
let state; // {robot: {c, r}, walls: Set, pads: [{c, r, color}], items: [{kind, c, r, color, gone}], hasKey, done}
let cells = []; // [r][c] -> cell element
let pieces = new Map(); // item or 'robot' -> element
let animating = Promise.resolve();

// ------------------------------------------------------------------ coordinates

const name = (c, r) => `${CONFIG.columns[c]}${r + 1}`;
const inside = (c, r) => c >= 0 && c < CONFIG.columns.length && r >= 0 && r < CONFIG.rows;
const itemAt = (c, r) => state.items.find(item => !item.gone && item.c === c && item.r === r);
const isWall = (c, r) => state.walls.has(`${c},${r}`);

function parseCell(text) {
  const match = /^\s*([A-Ia-i])\s*([1-7])\s*$/.exec(text);
  return match ? {c: CONFIG.columns.indexOf(match[1].toUpperCase()), r: Number(match[2]) - 1} : null;
}

// ------------------------------------------------------------------ level setup

function loadLevel(index) {
  level = index;
  const spec = LEVELS[level];
  state = {robot: null, walls: new Set(), pads: [], items: [], hasKey: false, done: false};
  spec.map.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === '#') state.walls.add(`${c},${r}`);
    else if (ch === '@') state.robot = {c, r};
    else if (ch === 'x') state.pads.push({c, r, color: 'red'});
    else if (ch === 'o') state.pads.push({c, r, color: 'blue'});
    else if (ch === 'r') state.items.push({kind: 'box', color: 'red', c, r});
    else if (ch === 'u') state.items.push({kind: 'box', color: 'blue', c, r});
    else if (ch === '*') state.items.push({kind: 'star', c, r});
    else if (ch === 'F') state.items.push({kind: 'flag', c, r});
    else if (ch === 'k') state.items.push({kind: 'key', c, r});
    else if (ch === 'D') state.items.push({kind: 'door', c, r});
  }));
  buildBoard();
  renderHeader();
  $('banner').hidden = true;
  setStatus('用语音指挥机器人，也可以用方向键。');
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
      const pad = state.pads.find(p => p.c === c && p.r === r);
      if (pad) cell.classList.add(`pad-${pad.color}`);
      cell.title = name(c, r);
      board.append(cell);
      cells[r].push(cell);
    }
  }
  for (const item of state.items) board.append(makePiece(item));
  board.append(makePiece('robot'));
  placeAll();
}

function makePiece(item) {
  const el = document.createElement('div');
  if (item === 'robot') {
    el.className = 'piece robot';
    el.innerHTML = '<div class="body"></div>';
  } else if (item.kind === 'box') {
    el.className = `piece box ${item.color}`;
    el.innerHTML = '<div class="crate"></div>';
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
  const cell = cells[r][c];
  el.style.left = `${cell.offsetLeft}px`;
  el.style.top = `${cell.offsetTop}px`;
}

function placeAll() {
  place('robot', state.robot.c, state.robot.r);
  for (const item of state.items) {
    place(item, item.c, item.r);
    pieces.get(item).classList.toggle('gone', Boolean(item.gone));
    if (item.kind === 'box') pieces.get(item).classList.toggle('placed', onMatchingPad(item));
  }
  pieces.get('robot').classList.toggle('carrying', state.hasKey);
}

function renderHeader() {
  const spec = LEVELS[level];
  $('levelLabel').textContent = `挑战 ${level + 1} / ${LEVELS.length}`;
  $('levelTitle').textContent = spec.title.zh;
  $('levelGoal').textContent = spec.goal.zh;
}

function setStatus(text) {
  $('status').textContent = text;
}

// ------------------------------------------------------------------ rules

const onMatchingPad = box => state.pads.some(p => p.c === box.c && p.r === box.r && p.color === box.color);

/** Whether the challenge is complete (LEVELS[level].win). */
function checkDone() {
  const spec = LEVELS[level];
  const flag = state.items.find(item => item.kind === 'flag');
  if (spec.win === 'flag') return Boolean(flag && state.robot.c === flag.c && state.robot.r === flag.r);
  if (spec.win === 'stars') return !state.items.some(item => item.kind === 'star' && !item.gone);
  return state.items.filter(item => item.kind === 'box').every(onMatchingPad);
}

function whatIsLeft() {
  const spec = LEVELS[level];
  if (state.done) return 'nothing: the challenge is complete';
  if (spec.win === 'stars') {
    const stars = state.items.filter(item => item.kind === 'star' && !item.gone);
    return `${stars.length} star${stars.length === 1 ? '' : 's'} at ${stars.map(s => name(s.c, s.r)).join(', ')}`;
  }
  if (spec.win === 'boxes') {
    const off = state.items.filter(item => item.kind === 'box' && !onMatchingPad(item));
    return off.map(box => `the ${box.color} box (now at ${name(box.c, box.r)}) onto the ${box.color} pad`).join('; ');
  }
  const door = state.items.find(item => item.kind === 'door' && !item.gone);
  const flag = state.items.find(item => item.kind === 'flag');
  if (door && !state.hasKey) return `get the key, open the door at ${name(door.c, door.r)}, reach the flag at ${name(flag.c, flag.r)}`;
  return `reach the flag at ${name(flag.c, flag.r)}`;
}

/**
 * One step of the robot by (dc, dr), changing state. Returns {moved, blocked, pushed, collected, opened}.
 * Boxes move one cell ahead of the robot onto free floor or a pad; stars and the key are picked up; the door opens
 * when the robot carries the key.
 */
function step(dc, dr) {
  const c = state.robot.c + dc;
  const r = state.robot.r + dr;
  if (!inside(c, r)) return {blocked: 'the edge of the board'};
  if (isWall(c, r)) return {blocked: `a wall at ${name(c, r)}`};
  const item = itemAt(c, r);
  const event = {moved: true};
  if (item?.kind === 'box') {
    const bc = c + dc;
    const br = r + dr;
    if (!inside(bc, br)) return {blocked: `the ${item.color} box at ${name(c, r)}, which is against the edge`};
    if (isWall(bc, br)) return {blocked: `the ${item.color} box at ${name(c, r)}, which is against a wall`};
    if (itemAt(bc, br)) return {blocked: `the ${item.color} box at ${name(c, r)}, which is against the ${itemAt(bc, br).kind}`};
    item.c = bc;
    item.r = br;
    event.pushed = `the ${item.color} box to ${name(bc, br)}${onMatchingPad(item) ? ', on its pad' : ''}`;
  } else if (item?.kind === 'door') {
    if (!state.hasKey) return {blocked: `the locked door at ${name(c, r)} (the key opens it)`};
    item.gone = true;
    event.opened = `the door at ${name(c, r)}`;
  } else if (item?.kind === 'star' || item?.kind === 'key') {
    item.gone = true;
    if (item.kind === 'key') state.hasKey = true;
    event.collected = `${item.kind} at ${name(c, r)}`;
  }
  state.robot = {c, r};
  return event;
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
        pieces.get(item).classList.toggle('gone', pos.gone);
      }
      setTimeout(next, CONFIG.stepMs);
    };
    next();
  }));
  return animating;
}

const snapshot = () => ({robot: {...state.robot}, items: state.items.map(item => [item, {c: item.c, r: item.r, gone: Boolean(item.gone)}])});

function bump() {
  const el = pieces.get('robot');
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

/** After a move: mark completion and build the common part of the result. */
function finish(result) {
  const wasDone = state.done;
  state.done = checkDone();
  result.robot = name(state.robot.c, state.robot.r);
  if (state.hasKey) result.has_key = true;
  result.challenge_complete = state.done;
  if (state.done && !wasDone) {
    const next = level + 1 < LEVELS.length ? level + 2 : null;
    result.next = next ? `challenge ${next}: ${LEVELS[level + 1].title.en}` : 'that was the last challenge';
    const finished = level;
    animating.then(() => {
      if (level !== finished || !state.done) return;   // another challenge was chosen while the robot was moving
      $('bannerText').textContent = next ? `说「下一关」继续，或者选择挑战 ${next}` : '全部挑战都完成了！';
      $('banner').hidden = false;
    });
  }
  // No "left" here: a to-do in every move's result reads as a prompt to keep playing; look reports it.
  return result;
}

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
  if (state.done) return {ok: false, error: 'this challenge is already complete; use choose_level or restart_level'};
  const result = {ok: true, moves: []};
  const snapshots = [];
  const collected = [];
  for (const move of plan) {
    const done = {direction: ENGLISH(move.delta), cells: 0};
    for (let i = 0; i < move.steps; i++) {
      const event = step(...move.delta);
      if (event.blocked) {
        done.stopped_by = event.blocked;
        break;
      }
      done.cells++;
      if (event.pushed) done.pushed = event.pushed;
      if (event.collected) collected.push(event.collected);
      if (event.opened) result.opened = event.opened;
      snapshots.push(snapshot());
      if (checkDone()) break;
    }
    result.moves.push(done);
    if (done.stopped_by || checkDone()) break;   // a blocked move ends the sequence
  }
  if (collected.length) result.collected = collected;
  if (!snapshots.length) bump();
  animate(snapshots);
  const zh = {up: '上', down: '下', left: '左', right: '右'};
  setStatus(result.moves.map(m => `向${zh[m.direction]} ${m.cells} 格${m.stopped_by ? '（被挡住）' : ''}`).join('，'));
  return finish(result);
}

/** Shortest walk from the robot to any cell in `goals` without pushing boxes (BFS); null when there is none. */
function findPath(goals) {
  const key = (c, r) => `${c},${r}`;
  const want = new Set(goals.map(g => key(g.c, g.r)));
  const start = state.robot;
  const prev = new Map([[key(start.c, start.r), null]]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    if (want.has(key(cur.c, cur.r))) {
      const path = [];
      for (let at = cur; at && key(at.c, at.r) !== key(start.c, start.r); at = prev.get(key(at.c, at.r))) path.unshift(at);
      return path;
    }
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const c = cur.c + dc;
      const r = cur.r + dr;
      if (!inside(c, r) || isWall(c, r) || prev.has(key(c, r))) continue;
      const item = itemAt(c, r);
      if (item?.kind === 'box' || (item?.kind === 'door' && !state.hasKey)) continue;
      prev.set(key(c, r), cur);
      queue.push({c, r});
    }
  }
  return null;
}

function goTo({target}) {
  if (state.done) return {ok: false, error: 'this challenge is already complete; use choose_level or restart_level'};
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
    const [what, color] = kind.includes('_') ? kind.split('_').reverse() : [kind, null];
    if (what === 'pad') {
      goals = state.pads.filter(p => p.color === color);
    } else {
      const found = state.items.filter(item => !item.gone && item.kind === what && (!color || item.color === color));
      if (!found.length) return {ok: false, error: `there is no ${text.replace('_', ' ')} on this board`};
      // A box or a closed door is walked up to, not into.
      goals = what === 'box' || (what === 'door' && !state.hasKey)
        ? found.flatMap(item => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dc, dr]) => ({c: item.c + dc, r: item.r + dr})))
          .filter(p => inside(p.c, p.r) && !isWall(p.c, p.r) && !itemAt(p.c, p.r))
        : found.map(item => ({c: item.c, r: item.r}));
    }
    label = text.replace('_', ' ');
  }
  const path = findPath(goals);
  if (!path) {
    bump();
    const door = state.items.find(item => item.kind === 'door' && !item.gone);
    const why = door && !state.hasKey ? `the locked door at ${name(door.c, door.r)} is in the way; get the key first`
      : 'boxes or walls are in the way; move_robot can push a box';
    return finish({ok: false, error: `no free path to ${label}: ${why}`});
  }
  const result = {ok: true, walked: path.length};
  const snapshots = [];
  const collected = [];
  for (const at of path) {
    const event = step(at.c - state.robot.c, at.r - state.robot.r);
    if (event.collected) collected.push(event.collected);
    if (event.opened) result.opened = event.opened;
    snapshots.push(snapshot());
    if (checkDone()) break;
  }
  if (collected.length) result.collected = collected;
  animate(snapshots);
  setStatus(`走到了 ${label}`);
  return finish(result);
}

function look() {
  const spec = LEVELS[level];
  const objects = {};
  for (const item of state.items.filter(i => !i.gone)) {
    const key = item.kind === 'box' ? `${item.color}_box` : item.kind === 'star' ? 'stars' : item.kind;
    const at = name(item.c, item.r);
    if (key === 'stars') (objects.stars ??= []).push(at);
    else objects[key] = at;
  }
  for (const pad of state.pads) objects[`${pad.color}_pad`] = name(pad.c, pad.r);
  const walls = [...state.walls].map(w => w.split(',').map(Number)).map(([c, r]) => name(c, r));
  return {
    challenge: level + 1, of: LEVELS.length, title: spec.title.en, goal: spec.goal.en,
    robot: name(state.robot.c, state.robot.r), ...(state.hasKey ? {has_key: true} : {}),
    objects, walls, challenge_complete: state.done, left: whatIsLeft(),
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
  event.source.postMessage({type: 'amphion.tool.result', id: message.id, result}, event.origin);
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

loadLevel(0);
