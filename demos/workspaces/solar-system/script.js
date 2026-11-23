// Solar system on a canvas. Change CONFIG and PLANETS; everything below reads from them.

const CONFIG = {
  speed: 1, // 1 = one Earth year every secondsPerYear seconds; 2 is twice as fast
  secondsPerYear: 6,
  showOrbits: true,
  showLabels: true,
  trailLength: 0, // 0 = no trails; 60 gives a short tail behind each planet
  starCount: 300,
  sunRadius: 26,
  sunColor: '#ffcc33',
  sunGlow: 'rgba(255, 190, 60, 0.35)',
  orbitColor: 'rgba(255, 255, 255, 0.08)',
  labelColor: 'rgba(233, 236, 245, 0.75)',
  background: '#05060f',
};

// radius and distance are in pixels before scaling; period is in Earth years.
const PLANETS = [
  {name: '水星', radius: 3, distance: 50, period: 0.24, color: '#b1a9a0'},
  {name: '金星', radius: 6, distance: 72, period: 0.62, color: '#e8c27a'},
  {
    name: '地球', radius: 6.5, distance: 100, period: 1, color: '#4f8fe6',
    moons: [{name: '月球', radius: 2, distance: 13, period: 0.075, color: '#cfcfcf'}],
  },
  {name: '火星', radius: 4.5, distance: 128, period: 1.88, color: '#d1603d'},
  {name: '木星', radius: 14, distance: 180, period: 11.86, color: '#d9a066'},
  {name: '土星', radius: 12, distance: 232, period: 29.46, color: '#e3cf94', ring: true},
  {name: '天王星', radius: 9, distance: 276, period: 84, color: '#8fd3e0'},
  {name: '海王星', radius: 9, distance: 314, period: 164.8, color: '#4a6fe3'},
];

const canvas = document.getElementById('sky');
const ctx = canvas.getContext('2d');
const tooltip = document.getElementById('tooltip');

let width = 0;
let height = 0;
let scale = 1;
let stars = [];
let years = 0; // simulated time
let paused = false;
let mouse = null;
const trails = new Map(); // planet -> recent screen positions

function resize() {
  const dpr = window.devicePixelRatio || 1;
  width = window.innerWidth;
  height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const outer = Math.max(...PLANETS.map(p => p.distance + p.radius)) + 20;
  scale = Math.min(width, height) / 2 / outer;
  makeStars();
  trails.clear();
}

function makeStars() {
  stars = Array.from({length: CONFIG.starCount}, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    r: Math.random() * 1.2 + 0.2,
    alpha: Math.random() * 0.6 + 0.2,
  }));
}

/** Where a body is, given its orbit and the centre it circles. */
function positionOf(body, index, cx, cy) {
  const start = index * 1.7; // spread the planets out at time 0
  const angle = start + (2 * Math.PI * years) / body.period;
  const d = body.distance * scale;
  return {x: cx + Math.cos(angle) * d, y: cy + Math.sin(angle) * d};
}

function drawStars() {
  for (const s of stars) {
    ctx.globalAlpha = s.alpha;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawSun(cx, cy) {
  const r = CONFIG.sunRadius * scale;
  const glow = ctx.createRadialGradient(cx, cy, r * 0.5, cx, cy, r * 3);
  glow.addColorStop(0, CONFIG.sunGlow);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = CONFIG.sunColor;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
}

function drawOrbit(cx, cy, distance) {
  ctx.strokeStyle = CONFIG.orbitColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, distance * scale, 0, Math.PI * 2);
  ctx.stroke();
}

function drawTrail(planet, pos) {
  if (CONFIG.trailLength <= 0) return;
  const trail = trails.get(planet) || [];
  trail.push(pos);
  if (trail.length > CONFIG.trailLength) trail.shift();
  trails.set(planet, trail);
  ctx.strokeStyle = planet.color;
  ctx.lineWidth = Math.max(1, planet.radius * scale * 0.5);
  for (let i = 1; i < trail.length; i++) {
    ctx.globalAlpha = (i / trail.length) * 0.5;
    ctx.beginPath();
    ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
    ctx.lineTo(trail[i].x, trail[i].y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawPlanet(planet, pos) {
  const r = planet.radius * scale;
  if (planet.ring) {
    ctx.strokeStyle = planet.color;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = Math.max(1, r * 0.25);
    ctx.beginPath();
    ctx.ellipse(pos.x, pos.y, r * 2, r * 0.7, -0.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = planet.color;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
  ctx.fill();
  if (CONFIG.showLabels) {
    ctx.fillStyle = CONFIG.labelColor;
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(planet.name, pos.x, pos.y - r - 6);
  }
}

/** Shows the tooltip for the planet under the mouse, if any. */
function updateTooltip(positions) {
  const hit = mouse && positions.find(({planet, pos}) =>
    Math.hypot(pos.x - mouse.x, pos.y - mouse.y) < planet.radius * scale + 6);
  if (!hit) {
    tooltip.hidden = true;
    return;
  }
  tooltip.hidden = false;
  tooltip.textContent = `${hit.planet.name} · 公转一圈 ${hit.planet.period} 年`;
  tooltip.style.left = `${mouse.x + 14}px`;
  tooltip.style.top = `${mouse.y + 14}px`;
}

let last = performance.now();
function frame(now) {
  const dt = (now - last) / 1000;
  last = now;
  if (!paused) years += (dt * CONFIG.speed) / CONFIG.secondsPerYear;

  ctx.fillStyle = CONFIG.background;
  ctx.fillRect(0, 0, width, height);
  drawStars();

  const cx = width / 2;
  const cy = height / 2;
  drawSun(cx, cy);

  const positions = PLANETS.map((planet, i) => ({planet, pos: positionOf(planet, i, cx, cy)}));
  for (const {planet, pos} of positions) {
    if (CONFIG.showOrbits) drawOrbit(cx, cy, planet.distance);
    drawTrail(planet, pos);
    drawPlanet(planet, pos);
    (planet.moons || []).forEach((moon, j) => {
      const moonPos = positionOf(moon, j, pos.x, pos.y);
      ctx.fillStyle = moon.color;
      ctx.beginPath();
      ctx.arc(moonPos.x, moonPos.y, moon.radius * scale, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  updateTooltip(positions);
  requestAnimationFrame(frame);
}

window.addEventListener('resize', resize);
canvas.addEventListener('mousemove', e => { mouse = {x: e.clientX, y: e.clientY}; });
canvas.addEventListener('mouseleave', () => { mouse = null; });
window.addEventListener('keydown', e => {
  if (e.code === 'Space') {
    paused = !paused;
    e.preventDefault();
  }
});

resize();
requestAnimationFrame(frame);
