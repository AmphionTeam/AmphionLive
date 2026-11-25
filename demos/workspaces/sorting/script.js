// The page: draws the bars and plays an algorithm from algorithms.js step by step.

const CONFIG = {
  barCount: 40,
  speed: 5, // 1 (slowest) to 10 (fastest)
  algorithm: 'bubble', // a key of ALGORITHMS
};

// Milliseconds between steps for each speed setting, slowest first.
const DELAYS = [400, 250, 150, 90, 50, 25, 12, 5, 2, 0];

const $ = id => document.getElementById(id);
const barsEl = $('bars');

let values = [];
let bars = [];
let steps = null; // the running generator, or null
let timer = null;
let highlighted = [];
let comparisons = 0;
let swaps = 0;

/** A new random row of bars. */
function shuffle() {
  stop();
  values = Array.from({length: CONFIG.barCount}, () => Math.floor(Math.random() * 95) + 5);
  barsEl.replaceChildren();
  bars = values.map(v => {
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.height = `${v}%`;
    barsEl.append(bar);
    return bar;
  });
  steps = null;
  comparisons = 0;
  swaps = 0;
  highlighted = [];
  updateStats('准备好了');
}

function updateStats(status) {
  $('comparisons').textContent = comparisons;
  $('swaps').textContent = swaps;
  if (status) $('status').textContent = status;
}

/** Applies one step to the bars. */
function show(step) {
  for (const i of highlighted) bars[i].classList.remove('compare', 'swap');
  highlighted = [];
  if (step.type === 'compare') {
    comparisons++;
    highlighted = [step.i, step.j];
    for (const i of highlighted) bars[i].classList.add('compare');
  } else if (step.type === 'swap') {
    swaps++;
    highlighted = [step.i, step.j];
    for (const i of highlighted) {
      bars[i].style.height = `${values[i]}%`;
      bars[i].classList.add('swap');
    }
  } else if (step.type === 'sorted') {
    bars[step.i].classList.add('sorted');
  }
  updateStats();
}

function tick() {
  const {value, done} = steps.next();
  if (done) {
    stop();
    steps = null;
    updateStats('排好了');
    return;
  }
  show(value);
  timer = setTimeout(tick, DELAYS[CONFIG.speed - 1]);
}

function start() {
  if (!steps) {
    if (bars.some(bar => bar.classList.contains('sorted'))) shuffle();
    steps = ALGORITHMS[CONFIG.algorithm].run(values);
  }
  $('start').textContent = '暂停';
  updateStats(`${ALGORITHMS[CONFIG.algorithm].name}进行中…`);
  tick();
}

function stop() {
  clearTimeout(timer);
  timer = null;
  $('start').textContent = '开始';
  if (steps) updateStats('已暂停');
}

function setUpControls() {
  const select = $('algorithm');
  for (const [key, {name}] of Object.entries(ALGORITHMS)) select.add(new Option(name, key));
  select.value = CONFIG.algorithm;
  select.addEventListener('change', () => {
    CONFIG.algorithm = select.value;
    shuffle();
  });

  $('size').value = CONFIG.barCount;
  $('sizeValue').textContent = CONFIG.barCount;
  $('size').addEventListener('input', e => {
    CONFIG.barCount = Number(e.target.value);
    $('sizeValue').textContent = CONFIG.barCount;
    shuffle();
  });

  $('speed').value = CONFIG.speed;
  $('speed').addEventListener('input', e => { CONFIG.speed = Number(e.target.value); });

  $('shuffle').addEventListener('click', shuffle);
  $('start').addEventListener('click', () => (timer ? stop() : start()));
}

setUpControls();
shuffle();
