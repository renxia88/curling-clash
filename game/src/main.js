// Curling Clash — a complete championship curling game in one canvas module.
// You (crimson) vs the AI skip (royal blue): 4 ends, 4 stones each per end,
// real friction, curl, collisions and sweeping, proper scoring and hammer.
// Aim with the mouse, hold to charge, release to deliver; sweep while it slides.
// ?shot=start|play|end&seed=1 stages a still scene for screenshots.

const W = 1280, H = 720;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

// ---- sheet geometry (logical pixels) ----
const SHEET = { x: 430, y: 46, w: 420, h: 632 };        // the ice
const CX = SHEET.x + SHEET.w / 2;                        // centre line x
const HOUSE_Y = 196;                                     // tee / button y
const HOUSE_R = 112;                                     // outer (12-foot) ring
const HACK_Y = 632;                                      // delivery point
const HOG_Y = 470;                                       // near hog line
const FAR_HOG_Y = 74;
const BACK_Y = HOUSE_Y - HOUSE_R - 26;                   // back line
const STONE_R = 17;
const FRICTION = 58;                                     // px/s^2 on unswept ice
const ENDS = 4, STONES_PER_END = 4;

const TEAMS = [
  { name: 'YOU', skip: 'Your Skip', main: '#e63950', dark: '#8f1226', light: '#ff8296', glow: 'rgba(230,57,80,.55)' },
  { name: 'AI', skip: 'AI Skip', main: '#2f7fe0', dark: '#123f7d', light: '#8fc2ff', glow: 'rgba(47,127,224,.55)' },
];

// seeded rng so ?seed= and shot scenes are stable
const params = new URLSearchParams(location.search);
let seed = (parseInt(params.get('seed') || '7', 10) >>> 0) || 7;
function rand() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
function rr(a, b) { return a + rand() * (b - a); }

// ---- game state ----
const G = {
  screen: 'title',          // title | play | endScore | gameOver
  stones: [],               // {x,y,vx,vy,team,spin,moving,dead,trail:[]}
  end: 1, thrown: [0, 0], hammer: 0, turn: 1,
  score: [0, 0], endScores: [],
  aimAngle: -Math.PI / 2, power: 0, charging: false, chargeDir: 1, spin: 1,
  sliding: null, sweepHeat: 0, sweepMarks: [], particles: [], floaters: [],
  message: '', messageT: 0, aiTimer: 0, banner: null, time: 0, shake: 0,
  lastEnd: null, muted: false, shot: params.get('shot'),
};
const mouse = { x: CX, y: HOUSE_Y, down: false, px: CX, py: HOUSE_Y, speed: 0 };
const keys = {};

function say(t) { statusEl.textContent = t; }
function floater(x, y, text, color) { G.floaters.push({ x, y, text, color, t: 0 }); }
function banner(title, sub, color) { G.banner = { title, sub, color: color || '#fff', t: 0 }; }

// ---- match flow ----
function newMatch() {
  G.score = [0, 0]; G.endScores = []; G.end = 1; G.hammer = 0;
  startEnd();
  G.screen = 'play';
  banner('END 1', 'You have the hammer — last stone advantage', TEAMS[0].light);
  say('Match started. End 1, you have the hammer.');
}
function startEnd() {
  G.stones = []; G.thrown = [0, 0]; G.sweepMarks = []; G.sliding = null;
  G.turn = 1 - G.hammer;               // non-hammer throws first
  G.power = 0; G.charging = false; G.aimAngle = -Math.PI / 2; G.spin = 1;
  maybeAI();
}
function stonesLeft(team) { return STONES_PER_END - G.thrown[team]; }
function endFinished() { return G.thrown[0] >= STONES_PER_END && G.thrown[1] >= STONES_PER_END; }

function throwStone(team, angle, speed, spin) {
  const s = {
    x: CX, y: HACK_Y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
    team, spin, moving: true, dead: false, trail: [], rot: rand() * 6.28, swept: 0,
  };
  G.stones.push(s); G.thrown[team]++; G.sliding = s; G.sweepHeat = 0;
  playSound('slide');
  return s;
}

function scoreEnd() {
  const inHouse = G.stones.filter(s => !s.dead && dist(s.x, s.y, CX, HOUSE_Y) <= HOUSE_R + STONE_R * 0.4)
    .map(s => ({ s, d: dist(s.x, s.y, CX, HOUSE_Y) })).sort((a, b) => a.d - b.d);
  let pts = 0, winner = -1;
  if (inHouse.length) {
    winner = inHouse[0].s.team;
    const oppBest = inHouse.find(o => o.s.team !== winner);
    const limit = oppBest ? oppBest.d : Infinity;
    pts = inHouse.filter(o => o.s.team === winner && o.d < limit).length;
  }
  G.lastEnd = { winner, pts };
  G.endScores.push([winner === 0 ? pts : 0, winner === 1 ? pts : 0]);
  if (winner >= 0) { G.score[winner] += pts; G.hammer = 1 - winner; }  // blank end: hammer stays
  return G.lastEnd;
}

function afterStoneStops() {
  G.sliding = null;
  // remove stones that never crossed the hog line or left play
  for (const s of G.stones) {
    if (!s.dead && (s.y > HOG_Y + STONE_R || s.y < BACK_Y - 40 || s.x < SHEET.x - 30 || s.x > SHEET.x + SHEET.w + 30)) {
      if (s.y > HOG_Y + STONE_R && !s.hitSomething) { s.dead = true; floater(s.x, s.y - 26, 'HOGGED', '#ffd166'); }
      else if (s.y <= HOG_Y + STONE_R) { s.dead = true; }
    }
  }
  if (endFinished()) {
    const r = scoreEnd();
    G.screen = 'endScore';
    if (r.winner < 0) banner('BLANK END', 'No score — hammer stays put', '#cfe6ff');
    else banner(`${TEAMS[r.winner].name} SCORE ${r.pts}`, `End ${G.end} complete`, TEAMS[r.winner].light);
    playSound(r.winner === 0 ? 'cheer' : 'thud');
    say(`End ${G.end} scored. You ${G.score[0]}, AI ${G.score[1]}.`);
    return;
  }
  G.turn = 1 - G.turn;
  G.power = 0; G.aimAngle = -Math.PI / 2;
  maybeAI();
}

function nextEnd() {
  if (G.end >= ENDS) {
    if (G.score[0] === G.score[1]) { G.end++; banner('EXTRA END', 'Tied match — one more end decides it', '#ffd166'); startEnd(); G.screen = 'play'; return; }
    G.screen = 'gameOver';
    playSound(G.score[0] > G.score[1] ? 'cheer' : 'thud');
    say(`Match over. You ${G.score[0]}, AI ${G.score[1]}.`);
    return;
  }
  G.end++; startEnd(); G.screen = 'play';
  banner(`END ${G.end}`, G.hammer === 0 ? 'You have the hammer' : 'AI has the hammer', TEAMS[G.hammer].light);
}

// ---- physics ----
function dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); }

function stepPhysics(dt) {
  const sweeping = isSweeping();
  for (const s of G.stones) {
    if (!s.moving) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp < 4) { s.vx = s.vy = 0; s.moving = false; continue; }
    const swept = sweeping && s === G.sliding;
    const fric = FRICTION * (swept ? 0.52 : 1);
    // curl: lateral acceleration grows as the stone slows
    const curl = s.spin * 13 * Math.min(1, 130 / (sp + 40)) * (swept ? 0.45 : 1);
    const px = -s.vy / sp, py = s.vx / sp;
    s.vx += px * curl * dt; s.vy += py * curl * dt;
    const ns = Math.max(0, sp - fric * dt);
    const cur = Math.hypot(s.vx, s.vy) || 1;
    s.vx = s.vx / cur * ns; s.vy = s.vy / cur * ns;
    s.x += s.vx * dt; s.y += s.vy * dt;
    s.rot += s.spin * dt * 0.7;
    if (swept) {
      s.swept += dt;
      G.sweepMarks.push({ x: s.x + rr(-14, 14), y: s.y - STONE_R - rr(0, 26), t: 0, a: rr(0.25, 0.6) });
      if (rand() < 0.7) spawnParticle(s.x + rr(-18, 18), s.y - 20, rr(-30, 30), rr(-70, -20), '#dff2ff', rr(1, 2.6));
    }
    s.trail.push({ x: s.x, y: s.y });
    if (s.trail.length > 46) s.trail.shift();
    // side boards
    if (s.x < SHEET.x + STONE_R) { s.x = SHEET.x + STONE_R; s.vx = Math.abs(s.vx) * 0.45; }
    if (s.x > SHEET.x + SHEET.w - STONE_R) { s.x = SHEET.x + SHEET.w - STONE_R; s.vx = -Math.abs(s.vx) * 0.45; }
  }
  // stone-stone collisions (equal mass, near-elastic)
  for (let i = 0; i < G.stones.length; i++) for (let j = i + 1; j < G.stones.length; j++) {
    const a = G.stones[i], b = G.stones[j];
    if (a.dead || b.dead) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), min = STONE_R * 2;
    if (d === 0 || d >= min) continue;
    const nx = dx / d, ny = dy / d, overlap = (min - d) / 2;
    a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
    const va = a.vx * nx + a.vy * ny, vb = b.vx * nx + b.vy * ny;
    if (va - vb <= 0) continue;
    const rest = 0.94, impulse = (va - vb) * rest;
    a.vx -= impulse * nx; a.vy -= impulse * ny;
    b.vx += impulse * nx; b.vy += impulse * ny;
    a.moving = b.moving = true; a.hitSomething = b.hitSomething = true;
    if (impulse > 26) {
      playSound('click', Math.min(1, impulse / 160));
      G.shake = Math.min(4, impulse / 40);
      for (let k = 0; k < 10; k++) spawnParticle((a.x + b.x) / 2, (a.y + b.y) / 2, rr(-90, 90), rr(-90, 90), '#ffffff', rr(1, 2.4));
    }
  }
  if (G.sliding && !G.stones.some(s => s.moving)) afterStoneStops();
}

function isSweeping() {
  if (!G.sliding || G.sliding.team !== 0) return G.sliding && G.sliding.team === 1 && G.aiSweep;
  return keys[' '] || mouse.down || mouse.speed > 900;
}

// speed needed to stop at distance d (with a little spare for curl path)
function speedFor(d, extra = 0) { return Math.sqrt(2 * FRICTION * Math.max(10, d + extra)); }

// ---- AI skip ----
function maybeAI() { if (G.screen === 'play' && G.turn === 1 && !G.sliding) G.aiTimer = 1.15; }

function aiThrow() {
  const mine = G.stones.filter(s => !s.dead && s.team === 1);
  const theirs = G.stones.filter(s => !s.dead && s.team === 0);
  const inHouse = s => dist(s.x, s.y, CX, HOUSE_Y) <= HOUSE_R + 8;
  const theirBest = theirs.filter(inHouse).sort((a, b) => dist(a.x, a.y, CX, HOUSE_Y) - dist(b.x, b.y, CX, HOUSE_Y))[0];
  const myBest = mine.filter(inHouse).sort((a, b) => dist(a.x, a.y, CX, HOUSE_Y) - dist(b.x, b.y, CX, HOUSE_Y))[0];
  const stonesThrownTotal = G.thrown[0] + G.thrown[1];
  let tx, ty, extra = 0, label = 'Draw';
  const err = () => rr(-9, 9);
  if (theirBest && (!myBest || dist(theirBest.x, theirBest.y, CX, HOUSE_Y) < dist(myBest.x, myBest.y, CX, HOUSE_Y)) && stonesThrownTotal >= 2 && rand() < 0.78) {
    // takeout: hit their shot stone with weight
    tx = theirBest.x + err() * 0.5; ty = theirBest.y; extra = 150; label = 'Takeout!';
  } else if (myBest && stonesLeft(1) > 1 && rand() < 0.55) {
    // guard in front of the house
    tx = CX + (myBest.x - CX) * 0.55 + err(); ty = HOUSE_Y + HOUSE_R + rr(38, 66); label = 'Guard';
  } else if (theirBest && rand() < 0.5) {
    // freeze / draw beside theirs
    tx = theirBest.x + (theirBest.x < CX ? 34 : -34) + err(); ty = theirBest.y + rr(-6, 14); label = 'Freeze';
  } else {
    // draw to the button, slight offset to avoid guards
    tx = CX + rr(-34, 34); ty = HOUSE_Y + rr(-26, 30); label = 'Draw';
  }
  const d = dist(CX, HACK_Y, tx, ty);
  const spin = tx < CX ? 1 : -1;
  // aim off-line to allow for curl
  const curlAllowance = 26 * spin;
  const angle = Math.atan2(ty - HACK_Y, (tx - curlAllowance) - CX) + rr(-0.004, 0.004);
  const speed = speedFor(d, extra) * rr(0.985, 1.015);
  G.aiSweep = rand() < 0.6;
  floater(CX, HACK_Y - 54, `AI: ${label}`, TEAMS[1].light);
  throwStone(1, angle, speed, spin);
}

// ---- sound (tiny synth, no assets) ----
let audio = null;
function playSound(kind, vol = 1) {
  if (G.muted) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
    o.connect(g); g.connect(audio.destination);
    if (kind === 'click') { o.type = 'triangle'; o.frequency.setValueAtTime(1900, t); o.frequency.exponentialRampToValueAtTime(700, t + 0.07); g.gain.setValueAtTime(0.16 * vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09); o.start(t); o.stop(t + 0.1); }
    else if (kind === 'slide') { o.type = 'sine'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.5); g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.55); o.start(t); o.stop(t + 0.6); }
    else if (kind === 'cheer') { [523, 659, 784].forEach((f, i) => { const oo = audio.createOscillator(), gg = audio.createGain(); oo.connect(gg); gg.connect(audio.destination); oo.frequency.value = f; gg.gain.setValueAtTime(0.09, t + i * 0.11); gg.gain.exponentialRampToValueAtTime(0.001, t + i * 0.11 + 0.34); oo.start(t + i * 0.11); oo.stop(t + i * 0.11 + 0.36); }); }
    else { o.type = 'sine'; o.frequency.value = 110; g.gain.setValueAtTime(0.1, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3); o.start(t); o.stop(t + 0.32); }
  } catch (e) { /* audio is optional */ }
}

function spawnParticle(x, y, vx, vy, color, r) {
  G.particles.push({ x, y, vx, vy, color, r, t: 0, life: rr(0.35, 0.9) });
}

// ---- ice texture, painted once ----
const iceCanvas = document.createElement('canvas');
iceCanvas.width = SHEET.w; iceCanvas.height = SHEET.h;
(function paintIce() {
  const c = iceCanvas.getContext('2d');
  const g = c.createLinearGradient(0, 0, SHEET.w, SHEET.h);
  g.addColorStop(0, '#eaf6ff'); g.addColorStop(0.45, '#d7ecfb'); g.addColorStop(1, '#c2e0f6');
  c.fillStyle = g; c.fillRect(0, 0, SHEET.w, SHEET.h);
  // long skate / broom streaks
  for (let i = 0; i < 130; i++) {
    c.strokeStyle = `rgba(255,255,255,${rr(0.05, 0.22)})`;
    c.lineWidth = rr(1, 5);
    const x = rr(0, SHEET.w), y = rr(0, SHEET.h), len = rr(40, 260);
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + rr(-14, 14), y + len); c.stroke();
  }
  // pebbled texture
  for (let i = 0; i < 5200; i++) {
    c.fillStyle = rand() < 0.5 ? 'rgba(255,255,255,.5)' : 'rgba(140,190,230,.35)';
    c.beginPath(); c.arc(rr(0, SHEET.w), rr(0, SHEET.h), rr(0.6, 1.7), 0, 6.29); c.fill();
  }
  // soft sheen bands
  for (let i = 0; i < 5; i++) {
    const gg = c.createLinearGradient(0, i * 140, SHEET.w, i * 140 + 90);
    gg.addColorStop(0, 'rgba(255,255,255,0)'); gg.addColorStop(0.5, 'rgba(255,255,255,.16)'); gg.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gg; c.fillRect(0, i * 140, SHEET.w, 90);
  }
})();

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(str, x, y, size, color, align = 'center', weight = 700, font = 'system-ui, "Segoe UI", Arial') {
  ctx.fillStyle = color; ctx.font = `${weight} ${size}px ${font}`;
  ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillText(str, x, y);
}

function drawArena() {
  const g = ctx.createRadialGradient(W / 2, 300, 120, W / 2, 360, 900);
  g.addColorStop(0, '#16294d'); g.addColorStop(0.55, '#0b1730'); g.addColorStop(1, '#050a18');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // crowd sparkle in the dark stands
  for (let i = 0; i < 240; i++) {
    const x = (i * 173.3) % W, y = (i * 97.7) % 44;
    ctx.fillStyle = `rgba(${180 + (i % 60)},${200 + (i % 40)},255,${0.12 + (i % 5) * 0.05})`;
    ctx.fillRect(x, y, 2.4, 2.4);
  }
  // arena light pools
  for (const lx of [210, 640, 1070]) {
    const lg = ctx.createRadialGradient(lx, -60, 10, lx, -60, 520);
    lg.addColorStop(0, 'rgba(190,225,255,.20)'); lg.addColorStop(1, 'rgba(190,225,255,0)');
    ctx.fillStyle = lg; ctx.fillRect(lx - 520, 0, 1040, 560);
  }
}

function drawSheet() {
  // boards / surround
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 34; ctx.shadowOffsetY = 10;
  roundRect(SHEET.x - 16, SHEET.y - 16, SHEET.w + 32, SHEET.h + 32, 22);
  ctx.fillStyle = '#0e2c52'; ctx.fill();
  ctx.restore();
  roundRect(SHEET.x - 16, SHEET.y - 16, SHEET.w + 32, SHEET.h + 32, 22);
  ctx.strokeStyle = 'rgba(140,200,255,.5)'; ctx.lineWidth = 2; ctx.stroke();
  // sponsor boards
  ctx.save();
  ctx.fillStyle = '#123a6e';
  ctx.fillRect(SHEET.x - 16, SHEET.y - 16, SHEET.w + 32, 15);
  ctx.fillRect(SHEET.x - 16, SHEET.y + SHEET.h + 1, SHEET.w + 32, 15);
  text('CURLING CLASH · CHAMPIONSHIP ICE ·', CX, SHEET.y - 8, 10, '#bfe0ff', 'center', 800);
  text('· SWEEP HARD · DRAW TO THE BUTTON ·', CX, SHEET.y + SHEET.h + 9, 10, '#bfe0ff', 'center', 800);
  ctx.restore();

  ctx.save();
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 12); ctx.clip();
  ctx.drawImage(iceCanvas, SHEET.x, SHEET.y);
  // lines
  ctx.strokeStyle = 'rgba(30,90,160,.55)'; ctx.lineWidth = 2;
  line(CX, SHEET.y, CX, SHEET.y + SHEET.h);                       // centre
  ctx.strokeStyle = 'rgba(200,40,60,.75)'; ctx.lineWidth = 5;
  line(SHEET.x, HOG_Y, SHEET.x + SHEET.w, HOG_Y);                 // near hog
  line(SHEET.x, FAR_HOG_Y, SHEET.x + SHEET.w, FAR_HOG_Y);         // far hog
  ctx.strokeStyle = 'rgba(30,90,160,.6)'; ctx.lineWidth = 2;
  line(SHEET.x, HOUSE_Y, SHEET.x + SHEET.w, HOUSE_Y);             // tee
  line(SHEET.x, BACK_Y, SHEET.x + SHEET.w, BACK_Y);               // back
  // house rings
  ring(HOUSE_R, '#2f7fe0'); ring(HOUSE_R * 0.75, '#f4faff');
  ring(HOUSE_R * 0.5, '#e63950'); ring(HOUSE_R * 0.25, '#f4faff');
  ctx.beginPath(); ctx.arc(CX, HOUSE_Y, 7, 0, 6.29); ctx.fillStyle = '#16324f'; ctx.fill();
  // hack
  ctx.fillStyle = '#28425e';
  roundRect(CX - 22, HACK_Y + 14, 44, 9, 4); ctx.fill();
  // sweep marks
  for (const m of G.sweepMarks) {
    ctx.fillStyle = `rgba(120,190,245,${m.a * Math.max(0, 1 - m.t / 2.6)})`;
    ctx.beginPath(); ctx.ellipse(m.x, m.y, 15, 5, 0, 0, 6.29); ctx.fill();
  }
  ctx.restore();
  function line(x1, y1, x2, y2) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
  function ring(r, color) {
    ctx.beginPath(); ctx.arc(CX, HOUSE_Y, r, 0, 6.29); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = 'rgba(20,60,110,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
  }
}

function drawStone(s, ghost = false) {
  const T = TEAMS[s.team];
  ctx.save();
  if (ghost) ctx.globalAlpha = 0.85;
  // trail
  if (s.trail && s.trail.length > 2) {
    ctx.beginPath();
    s.trail.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.strokeStyle = T.glow; ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.stroke();
  }
  // shadow
  ctx.beginPath(); ctx.ellipse(s.x + 5, s.y + 8, STONE_R, STONE_R * 0.82, 0, 0, 6.29);
  ctx.fillStyle = 'rgba(10,35,70,.35)'; ctx.fill();
  // granite body
  const g = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
  g.addColorStop(0, '#fdfefe'); g.addColorStop(0.45, '#c9d4de'); g.addColorStop(0.8, '#7e93a6'); g.addColorStop(1, '#54687c');
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, 6.29); ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(30,50,75,.6)'; ctx.lineWidth = 1.4; ctx.stroke();
  // granite speckle (stable per stone via rot)
  ctx.fillStyle = 'rgba(70,95,120,.5)';
  for (let i = 0; i < 9; i++) {
    const a = s.rot * 3 + i * 2.4, d = 5 + (i * 37 % 10);
    ctx.beginPath(); ctx.arc(s.x + Math.cos(a) * d, s.y + Math.sin(a) * d * 0.9, 1.1, 0, 6.29); ctx.fill();
  }
  // running band
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R - 3.4, 0, 6.29);
  ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 2; ctx.stroke();
  // coloured top + handle
  const hg = ctx.createRadialGradient(s.x - 4, s.y - 5, 2, s.x, s.y, 12);
  hg.addColorStop(0, T.light); hg.addColorStop(0.55, T.main); hg.addColorStop(1, T.dark);
  ctx.beginPath(); ctx.arc(s.x, s.y, 11.4, 0, 6.29); ctx.fillStyle = hg; ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(s.rot);
  roundRect(-9.5, -3.1, 19, 6.2, 3.1);
  const bg = ctx.createLinearGradient(0, -3, 0, 3);
  bg.addColorStop(0, '#ffffff'); bg.addColorStop(0.4, T.light); bg.addColorStop(1, T.dark);
  ctx.fillStyle = bg; ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.3)'; ctx.stroke();
  ctx.restore();
  // specular highlight
  ctx.beginPath(); ctx.ellipse(s.x - 6, s.y - 8, 5.5, 3.2, -0.6, 0, 6.29);
  ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fill();
  ctx.restore();
}

function drawBroom(s) {
  if (!isSweeping() || !s) return;
  const bx = s.x + Math.sin(G.time * 26) * 20, by = s.y - STONE_R - 16;
  ctx.save(); ctx.translate(bx, by); ctx.rotate(Math.sin(G.time * 26) * 0.5);
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(16, -42); ctx.stroke();
  roundRect(-17, -4, 34, 10, 4); ctx.fillStyle = TEAMS[s.team].main; ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  for (let i = -14; i <= 14; i += 4) ctx.fillRect(i, 5, 2, 6);
  ctx.restore();
  text('SWEEP!', s.x, s.y - 64, 17, '#ffd166', 'center', 900);
}

// ---- side panels / scoreboard ----
function panel(x, y, w, h) {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
  roundRect(x, y, w, h, 16);
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, 'rgba(24,48,92,.92)'); g.addColorStop(1, 'rgba(10,24,52,.94)');
  ctx.fillStyle = g; ctx.fill();
  ctx.restore();
  roundRect(x, y, w, h, 16); ctx.strokeStyle = 'rgba(140,200,255,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
}

function drawScoreboard() {
  panel(36, 46, 356, 312);
  text('CURLING CLASH', 214, 82, 30, '#ffffff', 'center', 900);
  text(`END ${Math.min(G.end, ENDS)} OF ${ENDS}${G.end > ENDS ? ' · EXTRA' : ''}`, 214, 114, 15, '#9fd0ff', 'center', 800);
  for (let t = 0; t < 2; t++) {
    const y = 168 + t * 84, T = TEAMS[t];
    roundRect(58, y - 34, 312, 68, 12);
    ctx.fillStyle = G.turn === t && G.screen === 'play' ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.05)'; ctx.fill();
    ctx.strokeStyle = T.main; ctx.lineWidth = G.turn === t && G.screen === 'play' ? 3 : 1.2; ctx.stroke();
    // mini stone icon
    drawStone({ x: 92, y, team: t, rot: 0.6, trail: [] });
    text(T.name, 122, y - 12, 21, '#fff', 'left', 900);
    text(T.skip, 122, y + 14, 13, '#b9d9f7', 'left', 600);
    if (G.hammer === t) text('🔨 HAMMER', 196, y - 12, 13, '#ffd166', 'left', 900);
    text(String(G.score[t]), 344, y, 40, '#fff', 'right', 900);
    // stones remaining pips
    for (let i = 0; i < STONES_PER_END; i++) {
      ctx.beginPath(); ctx.arc(128 + i * 22, y + 27, 7, 0, 6.29);
      ctx.fillStyle = i < stonesLeft(t) ? T.main : 'rgba(255,255,255,.16)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1; ctx.stroke();
    }
  }
  // end-by-end line score
  let lx = 74;
  text('END', lx, 322, 11, '#8fb8dd', 'center', 800);
  for (let e = 0; e < Math.max(ENDS, G.endScores.length); e++) {
    lx += 40;
    text(String(e + 1), lx, 310, 12, '#8fb8dd', 'center', 800);
    if (G.endScores[e]) {
      text(String(G.endScores[e][0]), lx, 328, 14, TEAMS[0].light, 'center', 800);
    }
  }
  // shot stone indicator
  const inHouse = G.stones.filter(s => !s.dead && dist(s.x, s.y, CX, HOUSE_Y) <= HOUSE_R + 8)
    .sort((a, b) => dist(a.x, a.y, CX, HOUSE_Y) - dist(b.x, b.y, CX, HOUSE_Y));
  if (inHouse.length) {
    const shot = inHouse[0];
    text(`SHOT STONE: ${TEAMS[shot.team].name}`, 292, 322, 13, TEAMS[shot.team].light, 'center', 900);
  }
}

function drawControls() {
  panel(36, 366, 356, 312);
  text('HOW TO PLAY', 214, 396, 17, '#fff', 'center', 900);
  const rows = [
    ['🖱  Mouse', 'aim the delivery line'],
    ['Hold / SPACE', 'charge, release to throw'],
    ['Q / E', 'choose in-turn / out-turn curl'],
    ['Sweep!', 'hold SPACE or shake mouse while sliding'],
    ['← → ↑ ↓', 'fine aim & power trim'],
    ['R', 'restart match    M  mute'],
  ];
  rows.forEach((r, i) => {
    text(r[0], 62, 432 + i * 34, 15, '#ffd166', 'left', 800);
    text(r[1], 62, 432 + i * 34 + 0, 14, '#d7ecff', 'left', 600);
    // second column offset trick: redraw label over
  });
  // fix two-column layout by covering and rewriting cleanly
  ctx.fillStyle = 'rgba(13,30,62,1)'; ctx.fillRect(52, 414, 324, 216);
  rows.forEach((r, i) => {
    text(r[0], 62, 436 + i * 34, 14.5, '#ffd166', 'left', 800);
    text(r[1], 190, 436 + i * 34, 13.5, '#d7ecff', 'left', 600);
  });
  text('Closest stone scores — count every stone', 214, 650, 13, '#9fd0ff', 'center', 700);
  text('closer than the opponent\'s best.', 214, 668, 13, '#9fd0ff', 'center', 700);
}

function drawPowerPanel() {
  panel(888, 46, 356, 632);
  text('DELIVERY', 1066, 82, 24, '#fff', 'center', 900);
  const myTurn = G.screen === 'play' && G.turn === 0 && !G.sliding;
  text(G.screen !== 'play' ? '—' : G.sliding ? (G.sliding.team === 0 ? 'Your stone is sliding…' : 'AI stone sliding…')
    : myTurn ? 'Your throw — aim & charge!' : 'AI skip is thinking…',
    1066, 116, 16, myTurn ? '#ffd166' : '#b9d9f7', 'center', 800);
  // power meter
  const mx = 946, my = 170, mw = 56, mh = 380;
  roundRect(mx, my, mw, mh, 12); ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fill();
  ctx.strokeStyle = 'rgba(140,200,255,.4)'; ctx.stroke();
  const p = myTurn || G.charging ? G.power : 0;
  const grad = ctx.createLinearGradient(0, my + mh, 0, my);
  grad.addColorStop(0, '#37d67a'); grad.addColorStop(0.55, '#ffd166'); grad.addColorStop(1, '#e63950');
  const fh = mh * Math.min(1, p);
  if (fh > 4) { roundRect(mx + 4, my + mh - fh + 4, mw - 8, fh - 8, 9); ctx.fillStyle = grad; ctx.fill(); }
  // draw / takeout weight markers
  const drawP = powerForSpeed(speedFor(HACK_Y - HOUSE_Y));
  const takeP = powerForSpeed(speedFor(HACK_Y - HOUSE_Y, 150));
  for (const [pp, label] of [[drawP, 'DRAW'], [takeP, 'TAKEOUT']]) {
    const yy = my + mh - mh * pp;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(mx - 6, yy); ctx.lineTo(mx + mw + 6, yy); ctx.stroke();
    text(label, mx - 10, yy, 12, '#fff', 'right', 900);
  }
  text('POWER', mx + mw / 2, my + mh + 24, 13, '#9fd0ff', 'center', 800);
  // spin selector
  text('CURL', 1120, 196, 14, '#9fd0ff', 'center', 800);
  for (const [spin, label, x] of [[1, '↩ IN', 1078], [-1, 'OUT ↪', 1168]]) {
    roundRect(x - 42, 216, 84, 44, 10);
    ctx.fillStyle = G.spin === spin ? TEAMS[0].main : 'rgba(255,255,255,.08)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.stroke();
    text(label, x, 238, 16, '#fff', 'center', 900);
  }
  text('Q / E to switch turn', 1120, 284, 13, '#b9d9f7', 'center', 600);
  // sweeping meter
  text('SWEEPING', 1120, 340, 14, '#9fd0ff', 'center', 800);
  roundRect(1046, 360, 148, 20, 10); ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fill();
  const sw = isSweeping() && G.sliding ? Math.min(1, 0.35 + G.sweepHeat) : 0;
  if (sw > 0) { roundRect(1049, 363, 142 * sw, 14, 7); ctx.fillStyle = '#ffd166'; ctx.fill(); }
  text(G.sliding && G.sliding.team === 0 ? 'HOLD SPACE / SHAKE MOUSE!' : 'sweeping cuts friction', 1120, 402, 12.5, '#ffd166', 'center', 800);
  text('and straightens the curl', 1120, 422, 12.5, '#b9d9f7', 'center', 600);
  // mini house map
  text('HOUSE CAM', 1120, 472, 14, '#9fd0ff', 'center', 800);
  ctx.save();
  ctx.beginPath(); ctx.arc(1120, 566, 78, 0, 6.29); ctx.clip();
  ctx.fillStyle = '#dcefff'; ctx.fillRect(1036, 482, 168, 168);
  for (const [r, c] of [[78, '#2f7fe0'], [58, '#f4faff'], [39, '#e63950'], [20, '#f4faff']]) {
    ctx.beginPath(); ctx.arc(1120, 566, r, 0, 6.29); ctx.fillStyle = c; ctx.fill();
  }
  for (const s of G.stones) {
    if (s.dead) continue;
    const mxp = 1120 + (s.x - CX) * 0.62, myp = 566 + (s.y - HOUSE_Y) * 0.62;
    if (dist(mxp, myp, 1120, 566) > 84) continue;
    ctx.beginPath(); ctx.arc(mxp, myp, 8, 0, 6.29);
    ctx.fillStyle = TEAMS[s.team].main; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke();
  }
  ctx.restore();
  ctx.beginPath(); ctx.arc(1120, 566, 78, 0, 6.29);
  ctx.strokeStyle = 'rgba(140,200,255,.5)'; ctx.lineWidth = 2; ctx.stroke();
}

function powerForSpeed(speed) { return Math.max(0, Math.min(1, (speed - 130) / 290)); }
function speedForPower(p) { return 130 + p * 290; }

// predicted path dots while aiming
function drawAim() {
  if (G.screen !== 'play' || G.turn !== 0 || G.sliding) return;
  const speed = speedForPower(Math.max(G.power, 0.42));
  let x = CX, y = HACK_Y, vx = Math.cos(G.aimAngle) * speed, vy = Math.sin(G.aimAngle) * speed;
  ctx.save();
  for (let i = 0; i < 130; i++) {
    const dt = 1 / 30, sp = Math.hypot(vx, vy);
    if (sp < 6) break;
    const curl = G.spin * 13 * Math.min(1, 130 / (sp + 40));
    vx += (-vy / sp) * curl * dt; vy += (vx / sp) * curl * dt;
    const ns = Math.max(0, sp - FRICTION * dt), cur = Math.hypot(vx, vy) || 1;
    vx = vx / cur * ns; vy = vy / cur * ns; x += vx * dt; y += vy * dt;
    if (i % 4 === 0) {
      ctx.beginPath(); ctx.arc(x, y, 4.2 - i * 0.018, 0, 6.29);
      ctx.fillStyle = `rgba(255,209,102,${0.95 - i * 0.006})`; ctx.fill();
      ctx.strokeStyle = 'rgba(120,70,0,.5)'; ctx.lineWidth = 1; ctx.stroke();
    }
  }
  // resting marker
  ctx.beginPath(); ctx.arc(x, y, STONE_R, 0, 6.29);
  ctx.strokeStyle = 'rgba(255,209,102,.9)'; ctx.lineWidth = 2.4; ctx.setLineDash([6, 5]); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  drawStone({ x: CX, y: HACK_Y, team: 0, rot: G.spin * 0.8, trail: [] });
  text(G.charging ? 'RELEASE TO THROW!' : 'hold to charge', CX, HACK_Y + 44, 15, '#ffd166', 'center', 900);
}

// ---- overlay screens ----
function dim(alpha = 0.55) { ctx.fillStyle = `rgba(4,10,24,${alpha})`; ctx.fillRect(0, 0, W, H); }

function drawTitle() {
  dim(0.42);
  // hero stones
  drawStone({ x: CX - 216, y: 292, team: 0, rot: 0.7, trail: [] });
  drawStone({ x: CX + 216, y: 292, team: 1, rot: -0.7, trail: [] });
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 8;
  const g = ctx.createLinearGradient(0, 150, 0, 300);
  g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, '#bfe0ff'); g.addColorStop(1, '#5ea8ef');
  ctx.font = '900 92px system-ui, "Segoe UI", Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = g; ctx.fillText('CURLING CLASH', W / 2, 226);
  ctx.restore();
  text('🥌  CHAMPIONSHIP ICE  🥌', W / 2, 292, 24, '#ffd166', 'center', 900);
  panel(W / 2 - 330, 336, 660, 196);
  text('Out-draw, out-hit and out-sweep the AI skip over 4 ends.', W / 2, 376, 19, '#eaf6ff', 'center', 700);
  text('4 stones each per end · closest to the button scores', W / 2, 408, 17, '#b9d9f7', 'center', 600);
  text('Aim with the mouse · hold to charge · sweep it home', W / 2, 440, 17, '#b9d9f7', 'center', 600);
  const pulse = 1 + Math.sin(G.time * 4) * 0.03;
  ctx.save(); ctx.translate(W / 2, 492); ctx.scale(pulse, pulse);
  roundRect(-170, -27, 340, 54, 27);
  const bg = ctx.createLinearGradient(0, -27, 0, 27);
  bg.addColorStop(0, '#ff8296'); bg.addColorStop(1, '#c81e3a');
  ctx.fillStyle = bg; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 2; ctx.stroke();
  text('▶  CLICK OR PRESS ENTER', 0, 1, 21, '#ffffff', 'center', 900);
  ctx.restore();
  text('You are CRIMSON  ·  AI is ROYAL BLUE  ·  hammer = last stone', W / 2, 584, 16, '#9fd0ff', 'center', 700);
}

function drawEndScore() {
  dim(0.45);
  panel(W / 2 - 300, 196, 600, 330);
  const r = G.lastEnd;
  text(`END ${G.end} RESULT`, W / 2, 244, 20, '#9fd0ff', 'center', 900);
  if (r && r.winner >= 0) {
    drawStone({ x: W / 2 - 150, y: 316, team: r.winner, rot: 0.6, trail: [] });
    text(`${TEAMS[r.winner].name} +${r.pts}`, W / 2 + 30, 316, 54, TEAMS[r.winner].light, 'center', 900);
  } else text('BLANK END', W / 2, 316, 46, '#cfe6ff', 'center', 900);
  text(`YOU  ${G.score[0]}  —  ${G.score[1]}  AI`, W / 2, 392, 34, '#fff', 'center', 900);
  text(G.end >= ENDS && G.score[0] !== G.score[1] ? 'Click for the final result'
    : `Next: End ${G.end + 1} · ${G.hammer === 0 ? 'you have' : 'AI has'} the hammer 🔨`,
    W / 2, 446, 18, '#ffd166', 'center', 800);
  text('click / Enter to continue', W / 2, 486, 15, '#b9d9f7', 'center', 600);
}

function drawGameOver() {
  dim(0.5);
  const won = G.score[0] > G.score[1];
  panel(W / 2 - 340, 150, 680, 420);
  text(won ? '🏆 CHAMPION!' : 'AI WINS THE MATCH', W / 2, 216, 52, won ? '#ffd166' : TEAMS[1].light, 'center', 900);
  drawStone({ x: W / 2 - 190, y: 316, team: 0, rot: 0.7, trail: [] });
  drawStone({ x: W / 2 + 190, y: 316, team: 1, rot: -0.7, trail: [] });
  text(`${G.score[0]} — ${G.score[1]}`, W / 2, 316, 76, '#fff', 'center', 900);
  text('YOU            AI', W / 2, 368, 17, '#9fd0ff', 'center', 900);
  // line score table
  G.endScores.forEach((e, i) => {
    const x = W / 2 - (G.endScores.length - 1) * 34 + i * 68;
    text(`E${i + 1}`, x, 420, 14, '#8fb8dd', 'center', 800);
    text(String(e[0]), x, 448, 20, TEAMS[0].light, 'center', 900);
    text(String(e[1]), x, 478, 20, TEAMS[1].light, 'center', 900);
  });
  const pulse = 1 + Math.sin(G.time * 4) * 0.03;
  ctx.save(); ctx.translate(W / 2, 534); ctx.scale(pulse, pulse);
  roundRect(-160, -25, 320, 50, 25);
  const bg = ctx.createLinearGradient(0, -25, 0, 25);
  bg.addColorStop(0, '#ff8296'); bg.addColorStop(1, '#c81e3a');
  ctx.fillStyle = bg; ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 2; ctx.stroke();
  text('↻  PLAY AGAIN (R)', 0, 1, 20, '#fff', 'center', 900);
  ctx.restore();
}

function drawBanner() {
  if (!G.banner) return;
  const t = G.banner.t;
  if (t > 2.4) { G.banner = null; return; }
  const a = t < 0.25 ? t / 0.25 : t > 1.9 ? Math.max(0, (2.4 - t) / 0.5) : 1;
  ctx.save(); ctx.globalAlpha = a;
  panel(W / 2 - 300, 78, 600, 104);
  text(G.banner.title, W / 2, 116, 40, G.banner.color, 'center', 900);
  text(G.banner.sub, W / 2, 156, 17, '#d7ecff', 'center', 700);
  ctx.restore();
}

function render() {
  ctx.save();
  if (G.shake > 0.2) ctx.translate(rr(-G.shake, G.shake), rr(-G.shake, G.shake));
  drawArena();
  drawSheet();
  drawAim();
  const sorted = [...G.stones].filter(s => !s.dead).sort((a, b) => a.y - b.y);
  for (const s of sorted) drawStone(s);
  if (G.sliding) drawBroom(G.sliding);
  // particles
  for (const p of G.particles) {
    ctx.globalAlpha = Math.max(0, 1 - p.t / p.life);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.29); ctx.fill();
  }
  ctx.globalAlpha = 1;
  drawScoreboard();
  drawControls();
  drawPowerPanel();
  // floaters
  for (const f of G.floaters) {
    ctx.globalAlpha = Math.max(0, 1 - f.t / 1.8);
    text(f.text, f.x, f.y - f.t * 34, 19, f.color, 'center', 900);
  }
  ctx.globalAlpha = 1;
  if (G.screen === 'title') drawTitle();
  else if (G.screen === 'endScore') drawEndScore();
  else if (G.screen === 'gameOver') drawGameOver();
  drawBanner();
  ctx.restore();
}

// ---- input ----
function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  const scale = Math.min(r.width / W, r.height / H);
  const ox = (r.width - W * scale) / 2, oy = (r.height - H * scale) / 2;
  return { x: (e.clientX - r.left - ox) / scale, y: (e.clientY - r.top - oy) / scale };
}
canvas.addEventListener('pointermove', e => {
  const p = toLogical(e);
  mouse.speed = Math.hypot(p.x - mouse.x, p.y - mouse.y) * 60;
  mouse.x = p.x; mouse.y = p.y;
  if (G.screen === 'play' && G.turn === 0 && !G.sliding) {
    G.aimAngle = Math.atan2(Math.min(p.y, HACK_Y - 60) - HACK_Y, p.x - CX);
    G.aimAngle = Math.max(-Math.PI / 2 - 0.34, Math.min(-Math.PI / 2 + 0.34, G.aimAngle));
  }
});
canvas.addEventListener('pointerdown', e => {
  mouse.down = true;
  if (G.screen === 'title' || G.screen === 'gameOver') { newMatch(); return; }
  if (G.screen === 'endScore') { nextEnd(); return; }
  if (G.screen === 'play' && G.turn === 0 && !G.sliding) { G.charging = true; G.chargeDir = 1; }
});
window.addEventListener('pointerup', () => {
  mouse.down = false;
  if (G.charging) releaseThrow();
});
function releaseThrow() {
  G.charging = false;
  if (G.screen !== 'play' || G.turn !== 0 || G.sliding) return;
  throwStone(0, G.aimAngle, speedForPower(Math.max(0.08, G.power)), G.spin);
  G.power = 0;
}
window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  keys[e.key === ' ' ? ' ' : k] = true;
  if (k === 'q') G.spin = 1;
  if (k === 'e') G.spin = -1;
  if (k === 'm') G.muted = !G.muted;
  if (k === 'r' && G.screen !== 'title') newMatch();
  if (k === 'enter') {
    if (G.screen === 'title' || G.screen === 'gameOver') newMatch();
    else if (G.screen === 'endScore') nextEnd();
  }
  if (e.key === ' ' && !e.repeat) {
    e.preventDefault();
    if (G.screen === 'play' && G.turn === 0 && !G.sliding) { G.charging = true; G.chargeDir = 1; }
  }
  if (k === 'arrowleft') G.aimAngle -= 0.006;
  if (k === 'arrowright') G.aimAngle += 0.006;
  if (k === 'arrowup') G.power = Math.min(1, G.power + 0.03);
  if (k === 'arrowdown') G.power = Math.max(0, G.power - 0.03);
});
window.addEventListener('keyup', e => {
  keys[e.key === ' ' ? ' ' : e.key.toLowerCase()] = false;
  if (e.key === ' ' && G.charging) releaseThrow();
});

// ---- resize ----
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
}
window.addEventListener('resize', resize);
resize();
function fitTransform() {
  const scale = Math.min(canvas.width / W, canvas.height / H);
  ctx.setTransform(scale, 0, 0, scale, (canvas.width - W * scale) / 2, (canvas.height - H * scale) / 2);
}

// ---- screenshot staging ----
function stageStone(x, y, team, rot = 0.6) {
  const s = { x, y, vx: 0, vy: 0, team, spin: 1, moving: false, dead: false, trail: [], rot, hitSomething: true };
  G.stones.push(s); return s;
}
function stageShot(kind) {
  G.score = [3, 2]; G.endScores = [[2, 0], [0, 2], [1, 0]]; G.end = 3; G.hammer = 0; G.turn = 0;
  G.thrown = [2, 3];
  stageStone(CX - 18, HOUSE_Y + 8, 0, 0.7);
  stageStone(CX + 44, HOUSE_Y - 30, 1, -0.5);
  stageStone(CX + 8, HOUSE_Y + 62, 0, 1.2);
  stageStone(CX - 74, HOUSE_Y - 44, 1, 0.2);
  stageStone(CX + 78, HOUSE_Y + HOUSE_R + 46, 1, -1.1);   // guard
  if (kind === 'start') {
    G.screen = 'title'; G.score = [0, 0]; G.endScores = []; G.end = 1; G.thrown = [0, 0];
  } else if (kind === 'play') {
    G.screen = 'play';
    const s = stageStone(CX - 26, 392, 0, 0.9);
    s.moving = true; s.vx = 14; s.vy = -150; G.sliding = s; G.thrown = [3, 3];
    for (let i = 0; i < 40; i++) s.trail.push({ x: s.x - i * 0.35, y: s.y + i * 5.2 });
    for (let i = 0; i < 26; i++) G.sweepMarks.push({ x: s.x + rr(-16, 16), y: s.y - 24 - i * 3.4, t: i * 0.05, a: rr(0.3, 0.6) });
    G.power = 0.52; mouse.down = true; keys[' '] = true;
    floater(CX, 300, 'SWEEP! SWEEP!', '#ffd166');
  } else if (kind === 'end') {
    G.screen = 'gameOver'; G.score = [6, 4]; G.end = 4;
    G.endScores = [[2, 0], [0, 2], [1, 0], [3, 2]];
    for (let i = 0; i < 90; i++) spawnParticle(rr(300, 980), rr(60, 420), rr(-40, 40), rr(10, 90),
      ['#ffd166', '#ff8296', '#8fc2ff', '#ffffff'][i % 4], rr(2, 4));
    G.particles.forEach(p => { p.life = 99; });
  }
  G.time = 1.2;
}

// ---- main loop ----
let last = performance.now(), acc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  let dt = Math.min(0.05, (now - last) / 1000); last = now;
  G.time += dt;
  if (G.banner) G.banner.t += dt;
  G.shake *= Math.pow(0.001, dt);
  mouse.speed *= Math.pow(0.001, dt);
  if (G.charging) {
    G.power += G.chargeDir * dt * 0.85;
    if (G.power >= 1) { G.power = 1; G.chargeDir = -1; }
    if (G.power <= 0) { G.power = 0; G.chargeDir = 1; }
  }
  if (G.aiTimer > 0) { G.aiTimer -= dt; if (G.aiTimer <= 0 && G.screen === 'play' && G.turn === 1 && !G.sliding) aiThrow(); }
  acc += dt;
  while (acc > 1 / 120) { stepPhysics(1 / 120); acc -= 1 / 120; }
  for (const m of G.sweepMarks) m.t += dt;
  G.sweepMarks = G.sweepMarks.filter(m => m.t < 2.6);
  for (const p of G.particles) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 130 * dt; }
  G.particles = G.particles.filter(p => p.t < p.life);
  for (const f of G.floaters) f.t += dt;
  G.floaters = G.floaters.filter(f => f.t < 1.8);
  if (isSweeping() && G.sliding) G.sweepHeat = Math.min(1, G.sweepHeat + dt * 2);
  else G.sweepHeat = Math.max(0, G.sweepHeat - dt * 2);
  fitTransform();
  ctx.fillStyle = '#050a18'; ctx.fillRect(-400, -400, W + 800, H + 800);
  render();
}

if (G.shot) {
  stageShot(G.shot);
  fitTransform();
  ctx.fillStyle = '#050a18'; ctx.fillRect(-400, -400, W + 800, H + 800);
  render(); render();
  window.__shotReady = true;
} else {
  requestAnimationFrame(frame);
}
