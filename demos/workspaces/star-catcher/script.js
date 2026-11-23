// Star catcher: catch falling stars with the basket. Change CONFIG to change how the game plays and looks.

const CONFIG = {
  basketWidth: 110,
  basketHeight: 22,
  basketSpeed: 520, // pixels per second with the arrow keys
  starSize: 14,
  starSpeed: 160, // pixels per second at the start
  speedUpPerCatch: 6, // added to starSpeed for each star caught
  spawnEvery: 0.9, // seconds between new stars
  lives: 3,
  colors: {
    skyTop: '#120f2b',
    skyBottom: '#2b2160',
    basket: '#ff9f5a',
    star: '#ffe066',
    spark: '#fff6c2',
    text: '#f4f1ff',
  },
};

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const $ = id => document.getElementById(id);

let width = 0;
let height = 0;
let state = 'ready'; // 'ready' | 'playing' | 'over'
let score = 0;
let lives = CONFIG.lives;
let best = loadBest();
let speed = CONFIG.starSpeed;
let spawnTimer = 0;
let stars = [];
let sparks = [];
const basket = {x: 0};
const keys = {left: false, right: false};

function loadBest() {
  try {
    return Number(localStorage.getItem('star-catcher-best')) || 0;
  } catch {
    return 0;
  }
}

function saveBest() {
  try {
    localStorage.setItem('star-catcher-best', String(best));
  } catch {
    // Storage can be unavailable (private mode); the best score then lasts only this visit.
  }
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  width = window.innerWidth;
  height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  basket.x = Math.min(Math.max(basket.x || width / 2, 0), width);
}

function reset() {
  score = 0;
  lives = CONFIG.lives;
  speed = CONFIG.starSpeed;
  spawnTimer = 0;
  stars = [];
  sparks = [];
  basket.x = width / 2;
  state = 'playing';
  updateHud();
}

function updateHud() {
  $('score').textContent = score;
  $('lives').textContent = '♥'.repeat(Math.max(lives, 0)) || '—';
  $('best').textContent = best;
}

function spawnStar() {
  const margin = CONFIG.starSize * 2;
  stars.push({
    x: margin + Math.random() * (width - margin * 2),
    y: -CONFIG.starSize,
    spin: Math.random() * Math.PI,
    spinSpeed: (Math.random() - 0.5) * 4,
  });
}

function burst(x, y) {
  for (let i = 0; i < 14; i++) {
    const angle = Math.random() * Math.PI * 2;
    const v = 60 + Math.random() * 140;
    sparks.push({x, y, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v - 60, life: 0.6});
  }
}

function basketTop() {
  return height - 48;
}

function update(dt) {
  if (keys.left) basket.x -= CONFIG.basketSpeed * dt;
  if (keys.right) basket.x += CONFIG.basketSpeed * dt;
  basket.x = Math.min(Math.max(basket.x, CONFIG.basketWidth / 2), width - CONFIG.basketWidth / 2);

  spawnTimer -= dt;
  if (spawnTimer <= 0) {
    spawnStar();
    spawnTimer = CONFIG.spawnEvery;
  }

  const top = basketTop();
  const half = CONFIG.basketWidth / 2;
  for (const star of stars) {
    const before = star.y;
    star.y += speed * dt;
    star.spin += star.spinSpeed * dt;
    // Caught if it passed the basket's rim this frame while over the basket (fast stars can skip past it).
    const crossedRim = before <= top + CONFIG.basketHeight && star.y >= top;
    const inBasket = crossedRim && Math.abs(star.x - basket.x) <= half;
    if (inBasket) {
      star.done = true;
      score++;
      speed += CONFIG.speedUpPerCatch;
      burst(star.x, top);
    } else if (star.y > height + CONFIG.starSize) {
      star.done = true;
      lives--;
    }
  }
  stars = stars.filter(s => !s.done);

  if (lives <= 0) {
    state = 'over';
    if (score > best) {
      best = score;
      saveBest();
    }
  }
  updateHud();
}

function updateSparks(dt) {
  for (const s of sparks) {
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vy += 300 * dt;
    s.life -= dt;
  }
  sparks = sparks.filter(s => s.life > 0);
}

function drawSky() {
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, CONFIG.colors.skyTop);
  sky.addColorStop(1, CONFIG.colors.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
}

function drawStar(x, y, r, rotation) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? r : r * 0.45;
    const angle = (i * Math.PI) / 5 - Math.PI / 2;
    ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  ctx.closePath();
  ctx.fillStyle = CONFIG.colors.star;
  ctx.shadowColor = CONFIG.colors.star;
  ctx.shadowBlur = 12;
  ctx.fill();
  ctx.restore();
}

function drawBasket() {
  const top = basketTop();
  const w = CONFIG.basketWidth;
  const h = CONFIG.basketHeight;
  ctx.fillStyle = CONFIG.colors.basket;
  ctx.beginPath();
  ctx.moveTo(basket.x - w / 2, top);
  ctx.lineTo(basket.x + w / 2, top);
  ctx.lineTo(basket.x + w / 2 - 12, top + h);
  ctx.lineTo(basket.x - w / 2 + 12, top + h);
  ctx.closePath();
  ctx.fill();
}

function drawSparks() {
  ctx.fillStyle = CONFIG.colors.spark;
  for (const s of sparks) {
    ctx.globalAlpha = Math.max(s.life / 0.6, 0);
    ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);
  }
  ctx.globalAlpha = 1;
}

function drawMessage(title, subtitle) {
  ctx.fillStyle = CONFIG.colors.text;
  ctx.textAlign = 'center';
  ctx.font = 'bold 40px sans-serif';
  ctx.fillText(title, width / 2, height / 2 - 10);
  ctx.font = '18px sans-serif';
  ctx.globalAlpha = 0.75;
  ctx.fillText(subtitle, width / 2, height / 2 + 28);
  ctx.globalAlpha = 1;
}

let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (state === 'playing') update(dt);
  updateSparks(dt);

  drawSky();
  for (const star of stars) drawStar(star.x, star.y, CONFIG.starSize, star.spin);
  drawSparks();
  drawBasket();
  if (state === 'ready') drawMessage('接星星', '点击或按空格开始 · 鼠标或方向键移动篮子');
  if (state === 'over') drawMessage(`得分 ${score}`, '点击或按空格再来一局');
  requestAnimationFrame(frame);
}

function startIfIdle() {
  if (state !== 'playing') reset();
}

window.addEventListener('resize', resize);
canvas.addEventListener('pointermove', e => { basket.x = e.clientX; });
canvas.addEventListener('pointerdown', e => {
  basket.x = e.clientX;
  startIfIdle();
});
window.addEventListener('keydown', e => {
  if (e.code === 'ArrowLeft') keys.left = true;
  if (e.code === 'ArrowRight') keys.right = true;
  if (e.code === 'Space') {
    startIfIdle();
    e.preventDefault();
  }
});
window.addEventListener('keyup', e => {
  if (e.code === 'ArrowLeft') keys.left = false;
  if (e.code === 'ArrowRight') keys.right = false;
});

resize();
updateHud();
requestAnimationFrame(frame);
