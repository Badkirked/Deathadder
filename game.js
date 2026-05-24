/*
 * DEATHADDER — vanilla JS / Canvas2D port of the desktop Pygame game.
 * Single file, no build step, no deps. Mirrors snake_pygame.py.
 *
 * ── Architecture ───────────────────────────────────────────────────────
 *   Game           top-level controller: state, scoring, audio, loop
 *   World          procedural cave generation, scrolling columns
 *   Enemy / Bullet pooled actors
 *   Sprite atlases PNGs dumped from desktop pygame draws (pixel-identical)
 *
 * ── Music ──────────────────────────────────────────────────────────────
 *   Two HTML5 <audio> tracks: master-of-puppets (gameplay), for-whom-the-
 *   bell-tolls (game over). music_meta.json holds cymbal timestamps and
 *   section boundaries precomputed from the source MIDI on the desktop —
 *   used to drive lightning strikes synced to the song.
 *
 * ── Difficulty ─────────────────────────────────────────────────────────
 *   easy   : AI plays for you (demo). Wall hit costs the tail.
 *   medium : You play. Wall hit costs the tail.
 *   hard   : You play. Wall hit = instant death.
 *
 * ── Persistence (localStorage) ─────────────────────────────────────────
 *   deathadder_top3       JSON [{initials, score}, ...], capped at 3 (primary)
 *   deathadder_highscore  int — legacy single-value mirror for back-compat
 *
 * ── Boot ───────────────────────────────────────────────────────────────
 *   loadMeta → loadSprites (with progress bar) → audio canplaythrough →
 *   splash + leaderboard → click/tap to start.
 */

(() => {
'use strict';

// ─── constants ─────────────────────────────────────────────────────────
const TILE       = 32;
const GRID_W     = 32;
const GRID_H     = 18;
const SCREEN_W   = GRID_W * TILE;   // 1024
const SCREEN_H   = GRID_H * TILE;   // 576
const HEAD_COL   = 5;
const FPS        = 60;
const SCROLL_SEC = 0.15;

const HEAD_COL_MIN = 3;
const HEAD_COL_MAX = GRID_W - 4;

const BULLET_SPEED      = 820;
const BULLET_COOLDOWN   = 0.10;
const ENEMY_SPAWN_INT   = 2.2;
const ENEMY_SPEED       = 90;

const RTL_FIRST         = 22;
const RTL_INTERVAL      = 55;
const RTL_DURATION      = 12;
const RTL_BULLET_SPEED  = 1200;
const RTL_PULSE_INT     = 0.18;
const RTL_RAY_COUNT     = 8;
const FFWF_DURATION     = 12;
const FFWF_FIREBALL_SPD = 700;
const FFWF_PULSE_INT    = 0.06;
const FFWF_FAN          = 5;
const BATTERY_DURATION  = 8;
const BATTERY_MULT      = 5;
const SND_DURATION      = 10;
const SND_TURN_RATE     = 0.18;

const LIGHTNING_WARN_SEC = 3.0;
const TAIL_REGROW_SEC    = 1.6;

// level-end transition
const LEVEL_END_TRIGGER_S = 1.0;    // seconds after song ends before wall slides in
const LEVEL_END_WALL_PPS  = 320;    // wall pixels-per-second
const LEVEL_END_FADE_S    = 1.8;    // music fade duration
const LEVEL_END_HOLD_S    = 0.6;    // black-screen hold before splash appears

// lightning barrages — finale + guitar solo
const FINALE_LEAD_S       = 5.0;    // start finale barrage this many seconds before song end
const FINALE_BOLT_INT     = 0.20;   // seconds between cosmetic bolts (finale + solo)
// Master of Puppets — Kirk Hammett solo, from music_meta.json palette switches.
// Solo runs roughly 5:28 → 6:04 (palette 3 section starting at 328s).
const SOLO_START_S        = 328.0;
const SOLO_END_S          = 392.0;

// cell codes
const EMPTY = 0, WALL = 1, PILLAR = 2, PELLET = 4, BONUS = 5;
const SOLID = new Set([WALL, PILLAR]);

// section palettes
const PALETTES = [
  // 0 QUIET — cold blue
  { bg:'#08081c', bgFar:'#121830', wallDark:'#1e2846', wallMid:'#374b78',
    wallHi:'#5a78b4', star:'#82b4dc' },
  // 1 VERSE — amber/brown
  { bg:'#08060c', bgFar:'#1c1224', wallDark:'#3c141e', wallMid:'#6e2832',
    wallHi:'#aa3c3c', star:'#b48c3c' },
  // 2 HEAVY — crimson
  { bg:'#100406', bgFar:'#28080e', wallDark:'#500a14', wallMid:'#961e28',
    wallHi:'#dc323c', star:'#dc6e50' },
  // 3 PEAK — magenta
  { bg:'#140418', bgFar:'#3c1032', wallDark:'#5a1446', wallMid:'#b43282',
    wallHi:'#f05ac8', star:'#f0b4f0' },
];
const SECTION_NAMES = ['QUIET','VERSE','HEAVY','PEAK'];

// ─── utilities ─────────────────────────────────────────────────────────
const rand    = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const choice  = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp   = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ─── world / cave generator ────────────────────────────────────────────
class World {
  constructor() {
    this.columns = [];   // each is Int8Array of GRID_H cells
    this.colIndex = 0;
    this.ceiling = Math.max(0, ((GRID_H / 6) | 0) - 1);
    this.floor   = GRID_H - 1 - Math.max(0, ((GRID_H / 6) | 0) - 1);
    for (let i = 0; i < GRID_W + 1; i++) this.columns.push(this._gen(true));
  }
  scroll() {
    this.columns.shift();
    this.columns.push(this._gen(false));
    this.colIndex++;
  }
  cell(x, y) {
    if (x < 0 || x >= this.columns.length || y < 0 || y >= GRID_H) return WALL;
    return this.columns[x][y];
  }
  setCell(x, y, v) {
    if (x < 0 || x >= this.columns.length) return;
    if (y < 0 || y >= GRID_H) return;
    this.columns[x][y] = v;
  }
  _gen(stable) {
    // desktop tunable: drift 30%, min open 45% of GRID_H, max open 85%
    if (!stable && Math.random() < 0.30) this.ceiling += (Math.random() < 0.5 ? -1 : 1);
    if (!stable && Math.random() < 0.30) this.floor   += (Math.random() < 0.5 ? -1 : 1);
    const minOpen = Math.round(GRID_H * 0.45);    // 8 rows for GRID_H=18
    const maxOpen = Math.round(GRID_H * 0.85);    // 15 rows
    this.ceiling = clamp(this.ceiling, 0, GRID_H - minOpen - 1);
    this.floor   = clamp(this.floor, this.ceiling + minOpen, GRID_H - 1);
    if (this.floor - this.ceiling - 1 > maxOpen) {
      // tighten one side toward maxOpen
      if (Math.random() < 0.5 && this.ceiling > 0) this.ceiling++;
      else this.floor--;
    }
    const col = new Int8Array(GRID_H);
    for (let y = 0; y < GRID_H; y++) {
      if (y <= this.ceiling || y >= this.floor) col[y] = WALL;
      else col[y] = EMPTY;
    }
    // pellets — desktop rate 4% per column; BONUS only as rare upgrade (1%)
    const gap = this.floor - this.ceiling - 1;
    if (gap >= 2 && Math.random() < 0.04) {
      const py = this.ceiling + 1 + randInt(0, gap - 1);
      col[py] = PELLET;
    } else if (gap >= 2 && Math.random() < 0.01) {
      const py = this.ceiling + 1 + randInt(0, gap - 1);
      col[py] = BONUS;
    }
    // stalactite / stalagmite — desktop rate 1.2%
    if (gap >= 4 && Math.random() < 0.012) {
      if (Math.random() < 0.5) col[this.ceiling + 1] = WALL;
      else                     col[this.floor - 1]   = WALL;
    }
    return col;
  }
}

// ─── enemies + bullets ─────────────────────────────────────────────────
class Enemy {
  constructor(x, y, hp, score, kind) {
    this.x = x; this.y = y;
    this.hp = hp; this.alive = true;
    this.score = score; this.kind = kind;
    this.phase = Math.random() * Math.PI * 2;
  }
  rect() { return [this.x - TILE/2, this.y - TILE/2, TILE, TILE]; }
}
class Bat extends Enemy {
  constructor(x, y) { super(x, y, 1, 1, 'bat'); }
  update(dt) {
    this.x -= ENEMY_SPEED * dt;
    this.phase += dt * 4;
    this.y += Math.sin(this.phase) * 60 * dt;
    this.y = clamp(this.y, TILE, SCREEN_H - 2 * TILE);
  }
  rect() { return [this.x - 9, this.y - 10, 18, 20]; }  // tight body hitbox
}
class Skull extends Enemy {
  constructor(x, y) { super(x, y, 1, 10, 'skull'); }
  update(dt) { this.x -= ENEMY_SPEED * 1.7 * dt; }
}
class Puppet extends Enemy {
  constructor(x, stringTopY) {
    super(x, stringTopY + 60, 2, 1, 'puppet');
    this.stringTop = stringTopY;
  }
  update(dt) {
    this.phase += dt * 2;
    this.x -= ENEMY_SPEED * 0.5 * dt;
    const sway = Math.sin(this.phase) * 14;
    this.y = this.stringTop + 60 + Math.cos(this.phase * 0.7) * 6;
    this.x += sway * dt;
  }
}

class Bullet {
  constructor(x, y, vx, vy, kind) {
    this.x = x; this.y = y; this.vx = vx; this.vy = vy;
    this.kind = kind || 'reg';   // 'reg' 'rtl' 'ffwf' 'snd'
    this.alive = true;
  }
  update(dt) {
    this.x += this.vx * dt; this.y += this.vy * dt;
    if (this.x < -24 || this.x > SCREEN_W + 24 ||
        this.y < -24 || this.y > SCREEN_H + 24) this.alive = false;
  }
  rect() {
    if (this.kind === 'rtl')  return [this.x - 12, this.y - 14, 24, 28];
    if (this.kind === 'ffwf') return [this.x - 10, this.y - 12, 22, 24];
    return [this.x - 2, this.y - 14, 18, 28];
  }
}

class Lightning {
  constructor(srcX, srcY, tgtX) {
    this.srcX = srcX; this.srcY = srcY; this.tgtX = tgtX;
    this.age = 0; this.lifetime = 0.55; this.preFlash = 0.10;
    this.struck = false;
    this.segments = [];
    const steps = Math.max(8, ((SCREEN_H - srcY) / 12) | 0);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const bx = srcX + (tgtX - srcX) * t;
      const by = srcY + (SCREEN_H - srcY) * t;
      const j = (i === 0 || i === steps) ? 0 : randInt(-7, 7);
      this.segments.push([bx + j, by]);
    }
  }
  update(dt) { this.age += dt; }
  get alive() { return this.age < this.lifetime; }
}

class Debris {
  constructor(x, y, idx) {
    this.x = x; this.y = y; this.idx = idx;
    this.vx = rand(-50, 50); this.vy = rand(-80, 20);
    this.age = 0;
  }
  update(dt) {
    this.vy += 700 * dt;
    this.x += this.vx * dt; this.y += this.vy * dt; this.age += dt;
  }
  get alive() { return this.age < 2.5 && this.y < SCREEN_H + TILE * 2; }
}

class Powerup {
  constructor(x, y, kind) {
    this.x = x; this.y = y; this.kind = kind;
    this.alive = true; this.phase = 0;
  }
  update(dt) {
    this.x -= ENEMY_SPEED * 0.5 * dt;
    this.phase += dt * 8;
    if (this.x < -TILE) this.alive = false;
  }
  rect() { return [this.x - TILE/2, this.y - TILE/2, TILE, TILE]; }
}

const CRITTER_KINDS = ['grub','grub','grub','spider','spider','worm','worm','beetle'];
const CRITTER_COLORS = {
  grub:   '#8cc846',
  spider: '#b450dc',
  worm:   '#dc3c50',
  beetle: '#5ac8dc',
  cliff:  '#c8c8dc',
};
class Critter {
  constructor(x, y, kind) {
    this.x = x; this.y = y;
    this.vx = rand(-18, 18); this.vy = rand(-10, 10);
    this.kind = kind || choice(CRITTER_KINDS);
    this.age = 0; this.lifespan = rand(8, 16);
    this.phase = Math.random() * Math.PI * 2;
    this.color = CRITTER_COLORS[this.kind];
    this.flash = 0; this.alive = true;
    this.tx = x; this.ty = y;
  }
  update(dt, scrollPps, colony) {
    this.x -= scrollPps * dt;
    if (this.kind === 'spider') {
      // hunt nearest grub
      let near = null, nd2 = 1e9;
      for (const c of colony) {
        if (c.kind === 'grub' && c.alive) {
          const d2 = (c.x-this.x)**2 + (c.y-this.y)**2;
          if (d2 < nd2) { near = c; nd2 = d2; }
        }
      }
      if (near && nd2 < 10000) {
        const dx = near.x-this.x, dy = near.y-this.y;
        const m = Math.max(1, Math.hypot(dx, dy));
        this.vx = (dx/m) * 30; this.vy = (dy/m) * 22;
      } else if (Math.random() < dt * 1.2) {
        this.vx = rand(-22, 22); this.vy = rand(-10, 10);
      }
    } else if (this.kind === 'grub') {
      // flee nearest spider
      let near = null, nd2 = 1e9;
      for (const c of colony) {
        if (c.kind === 'spider' && c.alive) {
          const d2 = (c.x-this.x)**2 + (c.y-this.y)**2;
          if (d2 < nd2) { near = c; nd2 = d2; }
        }
      }
      if (near && nd2 < 4900) {
        const dx = this.x-near.x, dy = this.y-near.y;
        const m = Math.max(1, Math.hypot(dx, dy));
        this.vx = (dx/m) * 26; this.vy = (dy/m) * 18;
      } else if (Math.random() < dt * 2.0) {
        this.vx = rand(-18, 18); this.vy = rand(-10, 10);
      }
    } else if (this.kind === 'beetle') {
      if (Math.random() < dt * 0.8) {
        this.tx = this.x + rand(-30, 30);
        this.ty = this.y + rand(-12, 12);
      }
      const dx = this.tx-this.x, dy = this.ty-this.y;
      const m = Math.max(1, Math.hypot(dx, dy));
      this.vx = (dx/m) * 14; this.vy = (dy/m) * 10;
    } else {  // worm
      if (Math.random() < dt * 1.6) {
        this.vx = rand(-22, 22); this.vy = rand(-8, 8);
      }
    }
    this.x += this.vx * dt; this.y += this.vy * dt;
    this.phase += dt * 8;
    this.age += dt;
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt * 4);
    if (this.age >= this.lifespan || this.x < -TILE) this.alive = false;
  }
}

class Decoration {
  constructor(x, y, kind) {
    this.x = x; this.y = y; this.kind = kind;
    this.alive = true; this.phase = Math.random() * Math.PI * 2;
  }
  update(dt, scrollPps) {
    this.x -= scrollPps * dt;
    this.phase += dt * 2;
    if (this.x < -TILE * 2) this.alive = false;
  }
}

function weightedChoice(items, weights) {
  let total = 0;
  for (const w of weights) total += w;
  let r = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

// ─── rect overlap ──────────────────────────────────────────────────────
function overlap(a, b) {
  return a[0] < b[0] + b[2] && a[0] + a[2] > b[0]
      && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
}

// ─── AI: 2D BFS lookahead ──────────────────────────────────────────────
const LOOKAHEAD = 14;
function bfsScore(world, startCol, startY) {
  if (SOLID.has(world.cell(startCol, startY))) return [-1, 0];
  const isSolid = (x, y) => SOLID.has(world.cell(x, y));
  const pelletVal = (x, y) => {
    const c = world.cell(x, y);
    return c === BONUS ? 3 : (c === PELLET ? 1 : 0);
  };
  const visited = new Map();
  const queue = [[startY, 0, pelletVal(startCol, startY)]];
  let bestDepth = 0;
  let bestPellets = pelletVal(startCol, startY);
  while (queue.length) {
    const [y, depth, pellets] = queue.shift();
    const key = depth * GRID_H + y;
    if (visited.has(key) && visited.get(key) >= pellets) continue;
    visited.set(key, pellets);
    if (depth > bestDepth || (depth === bestDepth && pellets > bestPellets)) {
      bestDepth = depth;
      bestPellets = Math.max(bestPellets, pellets);
    }
    if (depth >= LOOKAHEAD) continue;
    for (const dy of [-1, 0, 1]) {
      const ny = y + dy;
      if (ny < 0 || ny >= GRID_H) continue;
      if (isSolid(startCol + depth + 1, ny)) continue;
      queue.push([ny, depth + 1, pellets + pelletVal(startCol + depth + 1, ny)]);
    }
  }
  return [bestDepth, bestPellets];
}

function aiDecideMove(world, headY, headCol, enemies, dangerCols, powerups) {
  // build per-row tactical info
  const rowInfo = new Map();
  const entry = (r) => {
    if (!rowInfo.has(r)) rowInfo.set(r, { threat: 0, shoot: 0 });
    return rowInfo.get(r);
  };
  const headPx = headCol * TILE;

  for (const e of enemies) {
    if (!e.alive) continue;
    const ey = (e.y / TILE) | 0;
    if (ey < 0 || ey >= GRID_H) continue;
    if (e.x <= headPx) continue;
    const dxPx = e.x - headPx;
    const dxTiles = (dxPx / TILE) | 0;
    const weight = e.kind === 'skull' ? 10 : (e.kind === 'puppet' ? 5 : 4);
    const panicTiles = e.kind === 'skull' ? 2.5 : 1.2;
    if (dxPx < TILE * panicTiles) {
      for (const r of [ey - 1, ey, ey + 1]) {
        entry(r).threat = Math.max(entry(r).threat, 80);
      }
    } else if (dxTiles <= 18 && e.x < SCREEN_W) {
      const closeness = Math.max(1, 12 - dxTiles);
      const escapeUrg = 1 + Math.max(0, (((SCREEN_W * 3 / 4) | 0) - (e.x | 0)) / TILE | 0);
      let bonus = weight * closeness * escapeUrg * 3;
      if (e.kind === 'puppet') bonus *= 2;
      for (const r of [ey - 1, ey, ey + 1]) entry(r).shoot += bonus;
      if (e.kind === 'bat') {
        for (const r of [ey - 2, ey + 2]) {
          entry(r).threat = Math.max(entry(r).threat, 4);
        }
      }
    }
  }

  // power-up row chase
  const powerupBonus = new Map();
  for (const p of powerups) {
    if (!p.alive || p.x <= headPx) continue;
    const pr = (p.y / TILE) | 0;
    if (pr < 0 || pr >= GRID_H) continue;
    const dist = Math.max(1, ((p.x - headPx) / TILE) | 0);
    powerupBonus.set(pr, (powerupBonus.get(pr) || 0) + Math.max(40, 200 - dist * 6));
  }

  let bestKey = [-10, -10, -1, -1, 1e9];
  let bestMove = [headY, 0];
  for (const dx of [-1, 0, 1]) {
    const newCol = headCol + dx;
    if (newCol < HEAD_COL_MIN || newCol > HEAD_COL_MAX) continue;
    for (const dy of [-1, 0, 1]) {
      const newY = headY + dy;
      if (newY < 0 || newY >= GRID_H) continue;
      if (SOLID.has(world.cell(newCol, newY))) continue;
      const [depth, pellets] = bfsScore(world, newCol, newY);
      if (depth < 0) continue;
      const info = rowInfo.get(newY) || { threat: 0, shoot: 0 };
      const dangerPen = dangerCols.has(newCol) ? 6 : 0;
      const centrePen = (Math.abs(newY - ((GRID_H / 2) | 0)) / 4) | 0;
      const movePen   = Math.abs(dx);
      const puBonus   = powerupBonus.get(newY) || 0;
      const key = [
        depth,
        pellets * 4 + info.shoot + puBonus - info.threat - dangerPen - movePen,
        -info.threat,
        -centrePen,
        -Math.abs(newY - ((GRID_H / 2) | 0)),
      ];
      // lexicographic compare
      let better = false;
      for (let i = 0; i < key.length; i++) {
        if (key[i] > bestKey[i]) { better = true; break; }
        if (key[i] < bestKey[i]) { break; }
      }
      if (better) { bestKey = key; bestMove = [newY, dx]; }
    }
  }
  return bestMove;
}

// ─── deterministic PRNG ───────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const newCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
};
const hexShift = (hex, delta) => {
  // hex like '#aabbcc' → tweak each channel by delta (clamped)
  const r = clamp(parseInt(hex.slice(1, 3), 16) + delta, 0, 255);
  const g = clamp(parseInt(hex.slice(3, 5), 16) + delta, 0, 255);
  const b = clamp(parseInt(hex.slice(5, 7), 16) + delta, 0, 255);
  return '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
};

// ─── wall tile (rich rocky texture: noise + cracks + vein + highlight) ──
function makeWallSprite(pal, variant) {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  const rng = mulberry32(11 + variant * 71);
  const base   = hexShift(pal.wallDark, -16);
  const dark   = hexShift(pal.wallDark, -36);
  const shadow = hexShift(pal.wallDark, -56);
  const mid    = pal.wallMid;
  const hi     = pal.wallHi;
  // fill base
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, TILE, TILE);
  // mottled noise — many pixels of varying tones
  for (let i = 0; i < 80; i++) {
    const x = (rng() * TILE) | 0;
    const y = (rng() * TILE) | 0;
    const t = rng();
    if      (t < 0.25) ctx.fillStyle = shadow;
    else if (t < 0.50) ctx.fillStyle = dark;
    else if (t < 0.85) ctx.fillStyle = pal.wallDark;
    else if (t < 0.97) ctx.fillStyle = mid;
    else               ctx.fillStyle = hi;
    ctx.fillRect(x, y, 1, 1);
  }
  // organic vein — sinuous line of mid-tone
  {
    const vy = 4 + ((rng() * (TILE - 8)) | 0);
    const amp = 1 + ((rng() * 3) | 0);
    const ph = rng() * Math.PI * 2;
    ctx.fillStyle = dark;
    for (let x = 0; x < TILE; x++) {
      const y = (vy + amp * Math.sin(x / 4 + ph)) | 0;
      if (y >= 0 && y < TILE) ctx.fillRect(x, y, 1, 1);
    }
    ctx.fillStyle = mid;
    for (let x = 0; x < TILE; x += 3) {
      const y = (vy + amp * Math.sin(x / 4 + ph)) | 0 - 1;
      if (y >= 0 && y < TILE) ctx.fillRect(x, y, 1, 1);
    }
  }
  // 2 cracks
  ctx.fillStyle = shadow;
  for (let i = 0; i < 2; i++) {
    let x = ((rng() * (TILE - 6)) | 0) + 3;
    let y = ((rng() * (TILE - 6)) | 0) + 3;
    const [dx, dy] = [[1,0],[0,1],[1,1],[1,-1]][(rng() * 4) | 0];
    const len = 3 + ((rng() * 4) | 0);
    for (let k = 0; k < len; k++) {
      const px = x + dx * k, py = y + dy * k;
      if (px >= 0 && px < TILE && py >= 0 && py < TILE) ctx.fillRect(px, py, 1, 1);
    }
  }
  // tiny embedded crystals (1-2 per tile)
  for (let i = 0; i < 2; i++) {
    if (rng() < 0.5) continue;
    const x = 4 + ((rng() * (TILE - 8)) | 0);
    const y = 4 + ((rng() * (TILE - 8)) | 0);
    ctx.fillStyle = hi;
    ctx.fillRect(x, y, 2, 2);
    ctx.fillStyle = '#ffffff80';
    ctx.fillRect(x, y, 1, 1);
  }
  return c;
}

// ─── edge overlays: drawn only on wall→opening boundaries ───────────────
function makeEdgeOverlay(direction, pal) {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  const glow = hexShift(pal.wallHi, 30);
  const deep = hexShift(pal.wallDark, -50);
  if (direction === 'ceiling') {
    // wall tile with opening BELOW → glow rim along bottom + stalactites
    ctx.fillStyle = glow;
    ctx.fillRect(0, TILE - 1, TILE, 1);
    ctx.fillStyle = pal.wallHi;
    ctx.fillRect(0, TILE - 2, TILE, 1);
    const rng = mulberry32(11);
    for (let x = 3; x < TILE - 3; x += 7) {
      const h = 3 + ((rng() * 5) | 0);
      const jx = ((rng() * 3) | 0) - 1;
      for (let dy = 0; dy < h; dy++) {
        const py = TILE - 3 - dy;
        ctx.fillStyle = dy === h - 1 ? pal.wallMid : pal.wallHi;
        ctx.fillRect(x + jx, py, 1, 1);
      }
    }
  } else if (direction === 'floor') {
    // wall tile with opening ABOVE → shadow rim at top + stalagmite stubs
    ctx.fillStyle = deep;
    ctx.fillRect(0, 0, TILE, 1);
    ctx.fillStyle = pal.wallDark;
    ctx.fillRect(0, 1, TILE, 1);
    const rng = mulberry32(13);
    for (let x = 2; x < TILE - 2; x += 8) {
      const h = 2 + ((rng() * 4) | 0);
      const jx = ((rng() * 3) | 0) - 1;
      for (let dy = 0; dy < h; dy++) {
        ctx.fillStyle = dy === h - 1 ? pal.wallDark : pal.wallMid;
        ctx.fillRect(x + jx, 2 + dy, 1, 1);
      }
    }
  } else if (direction === 'left') {
    ctx.fillStyle = pal.wallHi;
    ctx.fillRect(0, 0, 1, TILE);
    ctx.fillStyle = pal.wallMid;
    ctx.fillRect(1, 0, 1, TILE);
  } else if (direction === 'right') {
    ctx.fillStyle = deep;
    ctx.fillRect(TILE - 1, 0, 1, TILE);
    ctx.fillStyle = pal.wallDark;
    ctx.fillRect(TILE - 2, 0, 1, TILE);
  }
  return c;
}

// ─── far silhouette: jagged spires along bottom (wide for long parallax) ─
function makeFarSilhouette(pal, seed) {
  const W = SCREEN_W * 3;
  const c = newCanvas(W, SCREEN_H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = hexShift(pal.wallDark, -35);
  const baseY = (SCREEN_H * 0.62) | 0;
  const rng = mulberry32(seed);
  const pts = [[-10, SCREEN_H]];
  let x = -10;
  while (x < W + 10) {
    const style = (rng() * 4) | 0;
    if (style === 0) {  // spire
      const peakH = 110 + (rng() * 110) | 0;
      const peakW = 50 + (rng() * 50) | 0;
      const tip = x + (peakW >> 1) + ((rng() * 17) | 0) - 8;
      pts.push([x, baseY - ((rng() * 21) | 0)]);
      pts.push([tip, baseY - peakH]);
      x += peakW;
    } else if (style === 1) {  // twin
      const peakH = 80 + (rng() * 80) | 0;
      const peakW = 80 + (rng() * 80) | 0;
      const third = (peakW / 3) | 0;
      pts.push([x, baseY]);
      pts.push([x + third, baseY - peakH]);
      pts.push([x + 2 * third, baseY - (peakH * 3 / 4) | 0]);
      x += peakW;
    } else if (style === 2) {  // ridge
      const peakH = 60 + (rng() * 60) | 0;
      const peakW = 110 + (rng() * 90) | 0;
      const mid = x + (peakW >> 1);
      pts.push([x, baseY - ((rng() * 26) | 0)]);
      pts.push([mid - 8, baseY - peakH]);
      pts.push([mid + 12, baseY - peakH + ((rng() * 30) | 0) - 15]);
      x += peakW;
    } else {  // rolling
      const peakH = 30 + (rng() * 40) | 0;
      const peakW = 60 + (rng() * 50) | 0;
      for (let k = 0; k < 4; k++) {
        const fx = x + ((k * peakW / 4) | 0);
        const fy = baseY - ((peakH * Math.sin(k / 4 * Math.PI)) | 0);
        pts.push([fx, fy]);
      }
      x += peakW;
    }
  }
  pts.push([x, SCREEN_H]);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fill();
  // crystalline accents
  ctx.fillStyle = pal.wallHi;
  for (let i = 0; i < 200; i++) {
    const ax = (rng() * W) | 0;
    const ay = baseY - (rng() * 140) | 0;
    ctx.fillRect(ax, ay, 1, 1);
  }
  return c;
}

// ─── mid silhouette: gothic spires/columns with windows ─────────────────
function makeMidSilhouette(pal, seed) {
  const W = SCREEN_W * 2;
  const c = newCanvas(W, SCREEN_H);
  const ctx = c.getContext('2d');
  const sil = hexShift(pal.wallDark, -10);
  const accent = hexShift(pal.wallMid, -30);
  const rng = mulberry32(seed);
  let x = 30 + ((rng() * 50) | 0);
  while (x < W) {
    const h = 140 + (rng() * 140) | 0;
    const w = 18 + (rng() * 18) | 0;
    const topY = SCREEN_H - h;
    // column body
    ctx.fillStyle = sil;
    ctx.fillRect(x, topY, w, h);
    // battlement notches
    const notchW = Math.max(3, (w / 5) | 0);
    ctx.clearRect(x, topY, w, 6);
    ctx.fillStyle = sil;
    for (let k = 0; k < w; k += notchW * 2) ctx.fillRect(x + k, topY, notchW, 6);
    // window
    if (rng() < 0.55) {
      const wy = topY + 20 + (rng() * (h - 40)) | 0;
      ctx.fillStyle = accent;
      ctx.fillRect(x + (w >> 1) - 1, wy, 2, 4);
    }
    // base ledge
    ctx.fillStyle = accent;
    ctx.fillRect(x - 2, SCREEN_H - 4, w + 4, 3);
    x += w + 40 + (rng() * 100) | 0;
  }
  return c;
}

function makeGradientBg(pal) {
  const c = newCanvas(SCREEN_W, SCREEN_H);
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, SCREEN_H);
  g.addColorStop(0, pal.bgFar);
  g.addColorStop(1, pal.bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  return c;
}

// ─── glow orb sprite ────────────────────────────────────────────────────
function makeGlowOrb(color, radius = 22) {
  const d = radius * 2;
  const c = newCanvas(d, d);
  const ctx = c.getContext('2d');
  for (let r = radius; r > 0; r--) {
    const a = 0.7 * Math.pow((radius - r) / radius, 2);
    ctx.fillStyle = `${color}${Math.round(a * 255).toString(16).padStart(2, '0')}`;
    ctx.beginPath(); ctx.arc(radius, radius, r, 0, Math.PI * 2); ctx.fill();
  }
  return c;
}

// ─── decoration sprites: pre-rendered to a 40×36 canvas ──────────────────
function makeDecorationSprite(kind) {
  const W = 40, H = 36;
  const c = newCanvas(W, H);
  const ctx = c.getContext('2d');
  const cx = W >> 1, cy = (H >> 1) + 4;
  if (kind === 'mushroom') {
    ctx.fillStyle = '#dcdcb4';
    ctx.fillRect(cx - 2, cy - 1, 4, 6);
    ctx.fillStyle = '#c8323c';
    ctx.beginPath(); ctx.ellipse(cx, cy - 4, 6, 3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillRect(cx - 3, cy - 4, 1, 1);
    ctx.fillRect(cx + 2, cy - 5, 1, 1);
    ctx.fillRect(cx, cy - 3, 1, 1);
  } else if (kind === 'eggs') {
    ctx.fillStyle = '#dce6c8';
    for (const [ox, oy] of [[-4,0],[0,-2],[4,0],[-2,2],[2,2]]) {
      ctx.beginPath(); ctx.ellipse(cx + ox, cy + oy, 2, 2, 0, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === 'gems') {
    for (const [ox, oy, col] of [[-4,0,'#3cdcc8'], [0,-3,'#c850dc'], [4,1,'#ffc83c']]) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(cx + ox, cy + oy - 3);
      ctx.lineTo(cx + ox - 3, cy + oy);
      ctx.lineTo(cx + ox, cy + oy + 3);
      ctx.lineTo(cx + ox + 3, cy + oy);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillRect(cx + ox, cy + oy - 1, 1, 1);
    }
  } else if (kind === 'fossil') {
    ctx.fillStyle = '#d2c8b4';
    ctx.fillRect(cx - 6, cy, 13, 1);
    for (let r = -5; r <= 5; r += 2) ctx.fillRect(cx + r, cy - 4, 1, 5);
  } else if (kind === 'skull_pile') {
    ctx.fillStyle = '#dcdcc8';
    for (const [ox, oy] of [[-4,1],[0,-2],[4,1]]) {
      ctx.beginPath(); ctx.arc(cx + ox, cy + oy, 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000';
      ctx.fillRect(cx + ox - 1, cy + oy, 1, 1);
      ctx.fillRect(cx + ox + 1, cy + oy, 1, 1);
      ctx.fillStyle = '#dcdcc8';
    }
  } else if (kind === 'guitar_fossil') {
    ctx.fillStyle = '#b4a078';
    ctx.beginPath(); ctx.ellipse(cx - 2, cy + 1, 4, 3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillRect(cx, cy - 1, 12, 3);
    ctx.fillStyle = '#f0f0c8'; ctx.fillRect(cx + 8, cy - 2, 4, 5);
  } else if (kind === 'village') {
    for (const ox of [-12, 0, 12]) {
      ctx.fillStyle = '#5a3228';
      ctx.beginPath();
      ctx.moveTo(cx + ox - 5, cy);
      ctx.lineTo(cx + ox, cy - 6);
      ctx.lineTo(cx + ox + 5, cy);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#8c6e50';
      ctx.fillRect(cx + ox - 4, cy, 8, 6);
      ctx.fillStyle = '#3c1e14';
      ctx.fillRect(cx + ox - 1, cy + 2, 2, 4);
      ctx.fillStyle = '#ffdc64';
      ctx.fillRect(cx + ox - 3, cy + 1, 1, 1);
      ctx.fillRect(cx + ox + 2, cy + 1, 1, 1);
    }
  } else if (kind === 'road') {
    ctx.fillStyle = '#787068';
    for (let k = -12; k <= 12; k += 4) ctx.fillRect(cx + k, cy, 3, 2);
    ctx.fillStyle = '#5a5046';
    for (const px of [-14, -4, 6, 14]) ctx.fillRect(cx + px, cy - 4, 1, 4);
    ctx.fillStyle = '#8c826e';
    ctx.fillRect(cx - 14, cy - 3, 29, 1);
  } else if (kind === 'lantern') {
    ctx.fillStyle = '#503c28';
    ctx.fillRect(cx - 1, cy - 12, 2, 14);
    ctx.fillStyle = '#b48c3c';
    ctx.fillRect(cx - 3, cy - 16, 7, 5);
  } else if (kind === 'well') {
    ctx.fillStyle = '#787068';
    ctx.beginPath(); ctx.ellipse(cx, cy + 1, 6, 3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#000';
    ctx.beginPath(); ctx.ellipse(cx, cy + 1, 4, 2, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#644632';
    ctx.fillRect(cx - 6, cy - 10, 1, 8);
    ctx.fillRect(cx + 5, cy - 10, 1, 8);
    ctx.fillRect(cx - 6, cy - 10, 12, 1);
    ctx.fillStyle = '#50463c'; ctx.fillRect(cx - 1, cy - 10, 1, 6);
    ctx.fillStyle = '#785a50'; ctx.fillRect(cx - 2, cy - 4, 4, 3);
  } else if (kind === 'watchtower') {
    ctx.fillStyle = '#82786e';
    ctx.fillRect(cx - 4, cy - 22, 8, 24);
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(cx - 1, cy - 14, 2, 4);
    ctx.fillRect(cx - 1, cy - 6, 2, 4);
    ctx.fillStyle = '#a0968c';
    for (const ox of [-4, 0, 4]) ctx.fillRect(cx + ox - 1, cy - 24, 3, 3);
    ctx.fillStyle = '#5a4632'; ctx.fillRect(cx, cy - 30, 1, 6);
    ctx.fillStyle = '#dc323c';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 30); ctx.lineTo(cx + 6, cy - 28); ctx.lineTo(cx, cy - 26);
    ctx.closePath(); ctx.fill();
  } else if (kind === 'bell_tower') {
    ctx.fillStyle = '#82786e';
    ctx.fillRect(cx - 7, cy - 4, 14, 6);
    ctx.fillRect(cx - 7, cy - 16, 3, 12);
    ctx.fillRect(cx + 4, cy - 16, 3, 12);
    ctx.fillRect(cx - 7, cy - 16, 14, 2);
    ctx.fillStyle = '#b49632';
    ctx.beginPath();
    ctx.moveTo(cx - 3, cy - 14); ctx.lineTo(cx + 3, cy - 14);
    ctx.lineTo(cx + 4, cy - 8); ctx.lineTo(cx - 4, cy - 8); ctx.closePath(); ctx.fill();
  } else if (kind === 'banner') {
    ctx.fillStyle = '#5a4632'; ctx.fillRect(cx, cy - 14, 1, 18);
  } else if (kind === 'mineshaft') {
    ctx.fillStyle = '#0f0f14';
    ctx.fillRect(cx - 4, cy - 8, 8, 10);
    ctx.fillStyle = '#8c8270';
    ctx.fillRect(cx - 3, cy - 8, 1, 10);
    ctx.fillRect(cx + 3, cy - 8, 1, 10);
    for (const ty of [-7, -3]) {
      ctx.fillRect(cx - 3, cy + ty, 7, 1);
    }
    ctx.fillStyle = '#6e5032';
    ctx.fillRect(cx - 5, cy - 8, 11, 2);
    ctx.fillRect(cx - 5, cy - 8, 1, 11);
    ctx.fillRect(cx + 5, cy - 8, 1, 11);
  } else if (kind === 'campfire') {
    ctx.fillStyle = '#5a321e';
    ctx.fillRect(cx - 5, cy + 1, 11, 1);
    ctx.fillRect(cx - 4, cy + 3, 9, 1);
  } else if (kind === 'coffin') {
    ctx.fillStyle = '#6e4628';
    ctx.beginPath();
    ctx.moveTo(cx - 5, cy - 1);
    ctx.lineTo(cx - 3, cy - 4);
    ctx.lineTo(cx + 3, cy - 4);
    ctx.lineTo(cx + 5, cy - 1);
    ctx.lineTo(cx + 5, cy + 5);
    ctx.lineTo(cx - 5, cy + 5);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#3c2314'; ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#c8b482'; ctx.fillRect(cx, cy - 3, 1, 6);
    ctx.fillRect(cx - 2, cy, 5, 1);
  } else if (kind === 'graveyard') {
    for (const [ox, lean, h] of [[-10,-1,9], [-3,0,11], [4,1,8], [11,-1,10]]) {
      const x0 = cx + ox + lean;
      ctx.fillStyle = '#a09b96';
      ctx.fillRect(x0 - 2, cy - h, 4, h);
      ctx.beginPath(); ctx.ellipse(x0, cy - h, 2, 2, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#5a554c';
      ctx.fillRect(x0 + 1, cy - h + 2, 1, h - 3);
    }
    ctx.fillStyle = '#3c5032';
    ctx.fillRect(cx - 14, cy + 1, 29, 1);
  }
  return c;
}

// ─── pre-rendered enemy sprites ─────────────────────────────────────────
function makeBatSprite(flap) {
  const W = 56, H = 44;
  const c = newCanvas(W, H);
  const ctx = c.getContext('2d');
  const cx = W >> 1, cy = H >> 1;
  const span = (W >> 1) - 2;
  const tipDy = flap === 0 ? 12 : -14;
  const midDy = flap === 0 ? 8  : -6;
  // wings — main membrane
  ctx.fillStyle = '#3c283c';
  const drawWing = (sign) => {
    ctx.beginPath();
    ctx.moveTo(cx + sign * 6, cy - 2);
    ctx.lineTo(cx + sign * 12, cy - 4);
    ctx.lineTo(cx + sign * span, cy + tipDy);
    ctx.lineTo(cx + sign * (span - 4), cy + tipDy + 6);
    ctx.lineTo(cx + sign * 18, cy + midDy + 4);
    ctx.lineTo(cx + sign * 10, cy + 4);
    ctx.lineTo(cx + sign * 4, cy + 6);
    ctx.closePath(); ctx.fill();
  };
  drawWing(-1); drawWing(1);
  // jagged trailing edge notches
  ctx.fillStyle = '#180e1a';
  for (let k = 0; k < 4; k++) {
    for (const sign of [-1, 1]) {
      const nx = cx + sign * (span - 6 - k * 6);
      const ny = cy + tipDy + 4 + (k % 2) * 3;
      ctx.beginPath();
      ctx.moveTo(nx, ny);
      ctx.lineTo(nx + sign * 4, ny - 4);
      ctx.lineTo(nx + sign * 8, ny);
      ctx.closePath(); ctx.fill();
    }
  }
  // finger bones
  ctx.strokeStyle = '#8c6e82'; ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 6, cy - 2); ctx.lineTo(cx - span, cy + tipDy);
  ctx.moveTo(cx + 6, cy - 2); ctx.lineTo(cx + span, cy + tipDy);
  ctx.stroke();
  // body
  ctx.fillStyle = '#1c141e';
  ctx.beginPath(); ctx.ellipse(cx, cy, 8, 9, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#0c080e';
  ctx.beginPath(); ctx.ellipse(cx, cy + 4, 8, 7, 0, 0, Math.PI * 2); ctx.fill();
  // ears
  ctx.fillStyle = '#1c141e';
  ctx.beginPath();
  ctx.moveTo(cx - 6, cy - 8); ctx.lineTo(cx - 3, cy - 16); ctx.lineTo(cx - 1, cy - 8);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx + 1, cy - 8); ctx.lineTo(cx + 3, cy - 16); ctx.lineTo(cx + 6, cy - 8);
  ctx.fill();
  // glowing red eyes with yellow pupils
  ctx.fillStyle = '#ff1e1e';
  ctx.beginPath(); ctx.arc(cx - 3, cy - 4, 2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + 3, cy - 4, 2, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffdc3c';
  ctx.beginPath(); ctx.arc(cx - 3, cy - 4, 1, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + 3, cy - 4, 1, 0, Math.PI * 2); ctx.fill();
  // fangs
  ctx.strokeStyle = '#b41e1e'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx - 3, cy + 2); ctx.lineTo(cx + 3, cy + 2); ctx.stroke();
  ctx.fillStyle = '#f0f0e6';
  ctx.beginPath();
  ctx.moveTo(cx - 2, cy + 2); ctx.lineTo(cx - 1, cy + 5); ctx.lineTo(cx, cy + 2);
  ctx.moveTo(cx, cy + 2); ctx.lineTo(cx + 1, cy + 5); ctx.lineTo(cx + 2, cy + 2);
  ctx.fill();
  return c;
}

function makeSkullSprite(glow) {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  const cx = TILE >> 1, cy = TILE >> 1;
  // glow halo
  if (glow) {
    for (const r of [15, 12, 9]) {
      const a = (30 + (15 - r) * 8) / 255;
      ctx.fillStyle = `rgba(200,240,255,${a})`;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    }
  }
  // cranium
  ctx.fillStyle = '#f0f0e6';
  ctx.beginPath(); ctx.ellipse(cx, cy - 3, TILE/2 - 3, (TILE - 12)/2, 0, 0, Math.PI*2); ctx.fill();
  ctx.strokeStyle = '#5a5a50'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(cx, cy - 3, TILE/2 - 3, (TILE - 12)/2, 0, 0, Math.PI*2); ctx.stroke();
  // eye sockets
  ctx.fillStyle = '#0a0505';
  ctx.beginPath(); ctx.ellipse(cx - 4, cy - 1, 4, 3, 0, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(cx + 4, cy - 1, 4, 3, 0, 0, Math.PI*2); ctx.fill();
  // red glow
  ctx.fillStyle = '#ff3232';
  ctx.beginPath(); ctx.arc(cx - 3, cy, 1, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + 5, cy, 1, 0, Math.PI * 2); ctx.fill();
  // nasal cavity
  ctx.fillStyle = '#32201e';
  ctx.beginPath();
  ctx.moveTo(cx, cy + 4); ctx.lineTo(cx - 2, cy + 9); ctx.lineTo(cx + 2, cy + 9);
  ctx.closePath(); ctx.fill();
  // jaw + teeth
  ctx.fillStyle = '#f0f0e6';
  ctx.fillRect(cx - 9, cy + 9, TILE - 14, 7);
  ctx.fillStyle = '#5a5a50';
  for (let k = 0; k < 5; k++) {
    ctx.fillRect(cx - 8 + k * 4, cy + 9, 1, 7);
  }
  return c;
}

function makePuppetSprite() {
  const W = TILE, H = TILE + 8;
  const c = newCanvas(W, H);
  const ctx = c.getContext('2d');
  const cx = W >> 1;
  // body (lower half — head/string drawn at render time)
  ctx.fillStyle = '#9c2828';
  ctx.fillRect(cx - 6, 14, 12, 12);
  // legs
  ctx.fillStyle = '#5a3214';
  ctx.fillRect(cx - 5, 26, 3, 8);
  ctx.fillRect(cx + 2, 26, 3, 8);
  // head
  ctx.fillStyle = '#f0e0c8';
  ctx.beginPath(); ctx.arc(cx, 10, 6, 0, Math.PI * 2); ctx.fill();
  // strap / collar
  ctx.fillStyle = '#3c2014';
  ctx.fillRect(cx - 6, 13, 12, 2);
  // eyes
  ctx.fillStyle = '#000';
  ctx.fillRect(cx - 2, 9, 1, 2);
  ctx.fillRect(cx + 1, 9, 1, 2);
  // grim mouth
  ctx.fillRect(cx - 2, 12, 4, 1);
  return c;
}

// ─── snake head — slim, snake-shaped, fangs + tongue + glowing eye ──────
// Sprite is TILE wide x slim height (16px) centered vertically on the tile.
const HEAD_H = 16;
function makeHeadSprite() {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  const cy = TILE / 2;
  // forked tongue extending right
  ctx.strokeStyle = '#ff3030'; ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(28, cy); ctx.lineTo(TILE, cy - 2);
  ctx.moveTo(28, cy); ctx.lineTo(TILE, cy + 2);
  ctx.stroke();
  // head body — narrow elongated ellipse
  ctx.fillStyle = '#ffd848';
  ctx.beginPath();
  ctx.ellipse(TILE / 2, cy, TILE / 2 - 2, HEAD_H / 2 - 1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#785a00'; ctx.lineWidth = 1.5;
  ctx.stroke();
  // glossy top highlight along upper edge
  ctx.fillStyle = '#fff096';
  ctx.beginPath();
  ctx.ellipse(TILE / 2, cy - 2, TILE / 2 - 6, 2, 0, 0, Math.PI * 2);
  ctx.fill();
  // nostril
  ctx.fillStyle = '#3c1e00';
  ctx.fillRect(24, cy - 1, 2, 2);
  // glowing red eye
  ctx.fillStyle = '#000';
  ctx.fillRect(18, cy - 4, 4, 4);
  ctx.fillStyle = '#ff3030';
  ctx.fillRect(19, cy - 3, 2, 2);
  ctx.fillStyle = '#fff';
  ctx.fillRect(19, cy - 3, 1, 1);
  // fang
  ctx.fillStyle = '#fff8e0';
  ctx.beginPath();
  ctx.moveTo(24, cy + 3); ctx.lineTo(24, cy + 6); ctx.lineTo(26, cy + 3);
  ctx.closePath(); ctx.fill();
  return c;
}

// ─── tail body — slim ellipse with dramatic gradient + scale stripes ─────
function makeBodySprite(idx) {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  // 8-step gradient: bright near head, dark at tail tip
  const i = Math.min(idx, 19);
  const t = i / 19;
  const r = Math.round(255 * (1 - t * 0.85));
  const g = Math.round(200 * (1 - t * 0.95));
  const b = Math.round(40  * (1 - t));
  const fill = `rgb(${r},${g},${b})`;
  const dark = `rgb(${Math.max(0, r - 80)},${Math.max(0, g - 80)},${Math.max(0, b - 30)})`;
  const hi   = `rgb(${Math.min(255, r + 40)},${Math.min(255, g + 60)},${Math.min(255, b + 80)})`;
  const cy = TILE / 2;
  // slim ellipse body — narrower than tile
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(TILE / 2, cy, TILE / 2 - 3, HEAD_H / 2 - 1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = dark; ctx.lineWidth = 1.5;
  ctx.stroke();
  // top highlight
  ctx.fillStyle = hi;
  ctx.beginPath();
  ctx.ellipse(TILE / 2, cy - 2, TILE / 2 - 7, 1.5, 0, 0, Math.PI * 2);
  ctx.fill();
  // scale band — single vertical stripe
  ctx.fillStyle = dark;
  ctx.fillRect(TILE / 2 - 1, cy - 4, 2, 9);
  return c;
}

function makeBulletSprite() {
  const c = newCanvas(20, 10);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffa030';
  ctx.fillRect(0, 4, 12, 2);
  ctx.fillRect(2, 3, 10, 4);
  ctx.fillStyle = '#ffe060';
  ctx.fillRect(10, 2, 10, 6);
  ctx.fillStyle = '#fff';
  ctx.fillRect(14, 3, 6, 4);
  ctx.fillRect(16, 2, 4, 6);
  return c;
}

function makePelletSprite(phase) {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  const cx = TILE >> 1, cy = TILE >> 1;
  const r = 3 + Math.sin(phase) * 1.5;
  // glow halo
  for (let k = 4; k > 0; k--) {
    ctx.fillStyle = `rgba(255,224,96,${0.1 * k})`;
    ctx.beginPath(); ctx.arc(cx, cy, r + k, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#ffe060';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff8c8';
  ctx.beginPath(); ctx.arc(cx - 1, cy - 1, 1.5, 0, Math.PI * 2); ctx.fill();
  return c;
}

function makeBonusSprite(phase) {
  const c = newCanvas(TILE, TILE);
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.translate(TILE >> 1, TILE >> 1);
  ctx.rotate(phase);
  ctx.fillStyle = '#c050ff';
  ctx.beginPath();
  ctx.moveTo(0, -8); ctx.lineTo(6, 0); ctx.lineTo(0, 8); ctx.lineTo(-6, 0);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(0, -2, 1.5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  return c;
}

// ─── game ──────────────────────────────────────────────────────────────
class Game {
  constructor(canvas, music) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.music = music;       // { mop: HTMLAudioElement, fwtbt: HTMLAudioElement }

    this.world = new World();
    this.snake = [];
    this.maxTail = 36;
    this.headY = (GRID_H / 2) | 0;
    this.headCol = HEAD_COL;
    this.displayY = this.headY;
    this.displayCol = this.headCol;
    for (let i = 0; i < 6; i++) this.snake.push(this.headY);

    this.score = 0; this.kills = 0; this.escapees = 0;
    this.tailCuts = 0;
    this.tailCap = null;
    this.tailRegrowTimer = 0;
    this.scrollElapsed = 0;
    this.started = false;
    this.paused = false;
    this.gameOver = false;
    this.deathCause = '';
    this.deathTime = 0;
    this.highScore = parseInt(localStorage.getItem('deathadder_highscore') || '0', 10);
    this.top3 = this.loadTop3();
    if (this.top3.length && this.top3[0].score > this.highScore) {
      this.highScore = this.top3[0].score;
    }

    this.enemies = []; this.bullets = []; this.explosions = [];
    this.spawnTimer = 0; this.shootCooldown = 0; this.manualCooldown = 0;

    // difficulty: 'easy' (AI auto-pilot, lenient walls),
    //             'medium' (player, tail-loss walls),
    //             'hard'   (player, instant-death walls)
    this.difficulty = 'easy';
    this.aiMode = true;   // tied to difficulty: only EASY runs the AI
    this.muted  = false;

    // power-ups
    this.powerups = [];
    this.pool = ['rtl','ffwf','battery','snd']; shuffle(this.pool);
    this.nextPowerup = this.pool[0];
    this.powerupTimer = RTL_FIRST;
    this.rtlUntil = 0; this.ffwfUntil = 0; this.batteryUntil = 0; this.sndUntil = 0;
    this.rtlPickups = 0; this.ffwfPickups = 0; this.batteryPickups = 0; this.sndPickups = 0;
    this.rtlPulseT = 0; this.ffwfPulseT = 0;
    this.bannerT = -100; this.bannerKind = 'rtl';

    // lightning
    this.lightning = [];
    this.debris = [];
    this.screenFlash = 0;
    this.musicStartedAt = 0;
    this.lightningIdx = 0;
    this.lightningTriggers = [];
    this.sections = [[0, 1]];
    this.songLen = 60;
    this.curPalette = 1;
    this.lastTime = performance.now();
    this.now = 0;     // monotonic seconds since music started, or 0

    // victory wall (legacy single-tile gate at songLen-8 — DISABLED; replaced
    // by the level-end transition at songLen+1 below). Fields kept to avoid
    // wider churn; updateVictoryWall is now a no-op.
    this.victoryX = null; this.victoryY = 0; this.victoryWon = false;

    // ── level-end transition (level 1 → 2) ──
    // Fires `songLen + 1s` after music start: a thick black wall slides in
    // from the right at WALL_PX_PER_SEC, the music fades over LEVEL_END_FADE_S,
    // snake is "absorbed" as the wall passes through it. After the wall
    // covers the whole screen plus LEVEL_END_HOLD_S, levelEndDone flips and
    // the boot poller swaps the splash to LEVEL 2.
    this.levelEnding   = false;
    this.levelEndingT  = 0;
    this.levelEndWallX = 0;
    this.levelEndDone  = false;

    // finale barrage (last FINALE_LEAD_S of the song through level-end trigger)
    this.finaleActive    = false;
    this.finaleNextBolt  = 0;
    this.soloRtlSpawned  = false;   // guarantee one RTL powerup in the solo

    // ── sprite atlases (loaded async from sprites/*.png — these are
    //     pixel-identical dumps from the desktop pygame build) ──
    this.spritesByPal = PALETTES.map(() => ({
      grad: null, far: null, mid: null,
      walls: new Array(8).fill(null),
      edges: { ceiling: null, floor: null, left: null, right: null },
      orb: null,
    }));
    this.farScroll = 0;
    this.midScroll = 0;
    this.spr = {
      head: null,
      body: new Array(20).fill(null),
      bat: [null, null], skull: [null, null],
      puppet: null, bullet: null, pillar: null,
      pellet: new Array(6).fill(null),
      bonus: new Array(4).fill(null),
      deco: {},
    };
    this.decoKinds = ['mushroom','eggs','gems','fossil','skull_pile','guitar_fossil',
                      'village','road','lantern','well','watchtower','bell_tower','banner',
                      'mineshaft','campfire','coffin','graveyard'];
    for (const k of this.decoKinds) this.spr.deco[k] = null;
    this.spritesLoaded = false;
    this.decoWeights = [14,10,10,6,6,2, 20,18,14,8,10,5,10, 8,10, 15,8];

    // stars (parallax twinkles)
    this.stars = [];
    for (let i = 0; i < 120; i++) {
      this.stars.push({
        x: Math.random() * SCREEN_W,
        y: Math.random() * SCREEN_H,
        sz: Math.random() < 0.75 ? 1 : 2,
        layer: choice([0.3, 0.5, 0.8]),
      });
    }
    // glow orbs (mid-distance drift)
    this.orbs = [];
    for (let i = 0; i < 10; i++) {
      this.orbs.push({
        x: Math.random() * SCREEN_W,
        y: rand(SCREEN_H * 0.15, SCREEN_H * 0.75),
        vx: rand(-22, -6), vy: rand(-4, 4), ph: Math.random() * Math.PI * 2,
      });
    }
    // critters + decorations
    this.critters = [];
    this.critterSpawnT = 0.5;
    this.decorations = [];
    this.decoSpawnT = 1.0;

    // input
    this.keysDown = new Set();
  }

  async loadMeta() {
    try {
      const r = await fetch('music_meta.json' + (window.CACHE_BUST || ''));
      const m = await r.json();
      this.sections = m.sections;
      this.lightningTriggers = m.triggers;
      this.songLen = m.song_len;
    } catch (e) {
      console.warn('music_meta load failed', e);
    }
  }

  loadImg(path) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload  = () => res(img);
      img.onerror = (e) => rej(new Error(`failed: ${path}`));
      img.src = path + (window.CACHE_BUST || '');
    });
  }

  async loadSprites(onProgress) {
    const tasks = [];
    let done = 0;
    const tick = () => { done++; if (onProgress) onProgress(done, tasks.length); };
    const P = (path, set) => tasks.push(
      this.loadImg(path).then(img => { set(img); tick(); })
                        .catch(err => { tick(); throw err; })
    );
    for (let p = 0; p < 4; p++) {
      const slot = this.spritesByPal[p];
      P(`sprites/grad_p${p}.png`, img => slot.grad = img);
      P(`sprites/far_p${p}.png`,  img => slot.far  = img);
      P(`sprites/mid_p${p}.png`,  img => slot.mid  = img);
      P(`sprites/orb_p${p}.png`,  img => slot.orb  = img);
      for (let v = 0; v < 8; v++) {
        const vv = v;
        P(`sprites/wall_p${p}_v${vv}.png`, img => slot.walls[vv] = img);
      }
      for (const d of ['ceiling','floor','left','right']) {
        const dd = d;
        P(`sprites/edge_p${p}_${dd}.png`, img => slot.edges[dd] = img);
      }
    }
    P('sprites/head.png',   img => this.spr.head = img);
    P('sprites/bullet.png', img => this.spr.bullet = img);
    P('sprites/puppet.png', img => this.spr.puppet = img);
    P('sprites/pillar.png', img => this.spr.pillar = img);
    for (let i = 0; i < 20; i++) {
      const ii = i;
      P(`sprites/body_${ii}.png`, img => this.spr.body[ii] = img);
    }
    for (let i = 0; i < 6; i++) {
      const ii = i;
      P(`sprites/pellet_${ii}.png`, img => this.spr.pellet[ii] = img);
    }
    for (let i = 0; i < 4; i++) {
      const ii = i;
      P(`sprites/bonus_${ii}.png`, img => this.spr.bonus[ii] = img);
    }
    for (let i = 0; i < 2; i++) {
      const ii = i;
      P(`sprites/bat_${ii}.png`,   img => this.spr.bat[ii]   = img);
      P(`sprites/skull_${ii}.png`, img => this.spr.skull[ii] = img);
    }
    for (const k of this.decoKinds) {
      const kk = k;
      P(`sprites/deco_${kk}.png`, img => this.spr.deco[kk] = img);
    }
    await Promise.all(tasks);
    this.spritesLoaded = true;
    console.log(`[DEATHADDER] loaded ${tasks.length} sprites`);
  }

  start() {
    this.started = true;
    if (!this.muted) {
      this.music.mop.currentTime = 0;
      this.music.mop.volume = 0.7;
      this.music.mop.play().catch(()=>{});
      this.musicStartedAt = performance.now() / 1000;
    }
  }

  setDifficulty(d) {
    this.difficulty = d;
    this.aiMode = (d === 'easy');
    // sync the bottom-row pill button if it's there
    const el = document.getElementById('btn-mode');
    if (el) {
      el.textContent = d.toUpperCase();
      el.dataset.diff = d;
    }
  }
  cycleDifficulty() {
    const order = ['easy', 'medium', 'hard'];
    const next = order[(order.indexOf(this.difficulty) + 1) % 3];
    this.setDifficulty(next);
  }

  // Dev: jump to N seconds before the song ends. Used by `]` key and the
  // ?dev=1 SKIP button to test the level-end transition without sitting
  // through the whole song. Also advances lightningIdx past anything that
  // would otherwise stack into the skip window.
  debugSkipToEnd(secondsBeforeEnd = 5) {
    this._debugSkipTo(this.songLen - secondsBeforeEnd);
  }
  // Dev: jump to a couple of seconds before the guitar solo so the barrage
  // kicks in immediately. Bound to `[` and a button when ?dev=1.
  debugSkipToSolo(secondsBeforeSolo = 2) {
    this._debugSkipTo(SOLO_START_S - secondsBeforeSolo);
  }
  _debugSkipTo(targetSec) {
    if (!this.started || this.gameOver) return;
    const target = Math.max(0, targetSec);
    this.musicStartedAt = performance.now() / 1000 - target;
    try { this.music.mop.currentTime = target; } catch (e) {}
    // rewind or fast-forward the lightning cursor to match
    this.lightningIdx = 0;
    while (this.lightningIdx < this.lightningTriggers.length &&
           this.lightningTriggers[this.lightningIdx] < target) {
      this.lightningIdx++;
    }
  }

  reset() {
    // STOP all music before tearing down state — otherwise the death track
    // (fwtbt) keeps playing on top of the restarted gameplay track. Restore
    // mop volume in case the level-end fade left it at 0.
    try { this.music.mop.pause();   this.music.mop.currentTime   = 0; this.music.mop.volume = 0.7; } catch (e) {}
    try { this.music.fwtbt.pause(); this.music.fwtbt.currentTime = 0; } catch (e) {}
    const carry = {
      aiMode: this.aiMode, muted: this.muted, highScore: this.highScore,
      difficulty: this.difficulty,
      // preserve loaded assets so reset doesn't reload PNGs
      spritesByPal: this.spritesByPal, spr: this.spr,
      spritesLoaded: this.spritesLoaded,
      sections: this.sections, lightningTriggers: this.lightningTriggers,
      songLen: this.songLen,
      decoKinds: this.decoKinds, decoWeights: this.decoWeights,
    };
    Object.assign(this, new Game(this.cv, this.music));
    Object.assign(this, carry);
  }

  // ──── input ────
  onKey(ev, down) {
    const k = ev.key.toLowerCase();
    if (down) this.keysDown.add(k); else this.keysDown.delete(k);
    if (!down) return;
    if (k === 'p') this.cycleDifficulty();
    else if (k === 'r') { this.reset(); this.start(); }
    else if (k === ']') this.debugSkipToEnd();   // dev: jump near end of song
    else if (k === '[') this.debugSkipToSolo();  // dev: jump to guitar solo
    else if (k === 'm') { this.muted = !this.muted; this.applyMute(); }
    else if (k === ' ') { this.paused = !this.paused; this.applyPause(); ev.preventDefault(); }
    else if (k === 'x' || k === 'f') {
      if (this.started && !this.paused && !this.gameOver && this.manualCooldown <= 0) {
        this.fireBullet();
        this.manualCooldown = 0.08;
      }
    }
    else if (k === 'arrowleft'  || k === 'a') this.shiftHead(-1);
    else if (k === 'arrowright' || k === 'd') this.shiftHead(+1);
    else if (k === 'arrowup'    || k === 'w') this.shiftHeadY(-1);
    else if (k === 'arrowdown'  || k === 's') this.shiftHeadY(+1);
  }

  applyMute() {
    this.music.mop.muted   = this.muted;
    this.music.fwtbt.muted = this.muted;
  }
  applyPause() {
    if (this.paused) { this.music.mop.pause(); this.music.fwtbt.pause(); }
    else if (!this.gameOver) { this.music.mop.play().catch(()=>{}); }
    else                     { this.music.fwtbt.play().catch(()=>{}); }
  }

  shiftHead(dx) {
    if (!this.started || this.paused || this.gameOver) return;
    const nc = this.headCol + dx;
    if (nc < HEAD_COL_MIN || nc > HEAD_COL_MAX) return;
    if (SOLID.has(this.world.cell(nc, this.headY))) { this.headCol = nc; this.wallHit(); return; }
    this.headCol = nc;
  }
  shiftHeadY(dy) {
    if (!this.started || this.paused || this.gameOver) return;
    const ny = this.headY + dy;
    if (ny < 0 || ny >= GRID_H) return;
    if (SOLID.has(this.world.cell(this.headCol, ny))) { this.headY = ny; this.wallHit(); return; }
    this.headY = ny;
  }

  // ──── core tick + step ────
  tick(dt) {
    // belated FWTBT start
    if (this.gameOver && this.deathCause !== 'victory' && !this.muted) {
      if (this.music.mop.paused === false) this.music.mop.pause();
      if (this.music.fwtbt.paused) { this.music.fwtbt.currentTime = 0; this.music.fwtbt.play().catch(()=>{}); }
    }
    if (!this.started || this.paused || this.gameOver) return;
    // While the level-end wall is moving, freeze normal gameplay but keep
    // the wall + audio fade advancing (handled in updateLevelEnd).
    if (this.levelEnding) { this.updateLevelEnd(dt); return; }
    // Otherwise tick once to maybe enter level-end this frame, and run the
    // finale barrage while we're in its window.
    this.updateFinale(dt);
    this.updateLevelEnd(dt);
    if (this.levelEnding) return;
    // smooth head interp (lerp at ~22 units/sec)
    const k = Math.min(1, dt * 22);
    this.displayY   += (this.headY   - this.displayY)   * k;
    this.displayCol += (this.headCol - this.displayCol) * k;
    // age explosions
    this.explosions = this.explosions.filter(e => (e.a += dt) < 1);
    // section palette
    if (this.started) {
      const elapsed = (performance.now() / 1000 - this.musicStartedAt) % this.songLen;
      let idx = this.sections[0][1];
      for (const [t, p] of this.sections) { if (t <= elapsed) idx = p; else break; }
      this.curPalette = idx;
    }
    // tail cap regrow
    if (this.tailCap !== null) {
      this.tailRegrowTimer -= dt;
      while (this.tailRegrowTimer <= 0) {
        this.tailRegrowTimer += TAIL_REGROW_SEC;
        this.tailCap++;
        if (this.tailCap >= this.maxTail) { this.tailCap = null; break; }
      }
    }
    // screen flash decay
    if (this.screenFlash > 0) this.screenFlash = Math.max(0, this.screenFlash - dt * 3.5);
    // continuous: enemies, bullets, shoot, spawn, lightning, powerups, victory
    this.updateEnemies(dt);
    this.updateBullets(dt);
    this.updateLightning(dt);
    this.autoShoot(dt);
    this.spawnEnemies(dt);
    this.spawnLightning(dt);
    this.spawnPowerup(dt);
    this.updatePowerups(dt);
    this.updateCritters(dt);
    this.spawnCritter(dt);
    this.spawnDecoration(dt);
    this.updateVictoryWall(dt);
    this.collisions();
    // discrete: tile-step scroll
    this.scrollElapsed += dt;
    while (this.scrollElapsed >= SCROLL_SEC) {
      this.scrollElapsed -= SCROLL_SEC;
      this.step();
    }
  }

  step() {
    this.world.scroll();
    if (this.aiMode) {
      const dangerCols = new Set();
      if (this.lightningWarn() > 0) {
        const headPx = this.headCol * TILE;
        for (const e of this.enemies) {
          if (e.alive && e.kind === 'puppet' && e.x >= 0 && e.x <= headPx + TILE * 2) {
            dangerCols.add((e.x / TILE) | 0);
          }
        }
      }
      const [newY, dx] = aiDecideMove(this.world, this.headY, this.headCol,
                                       this.enemies, dangerCols, this.powerups);
      this.headCol = clamp(this.headCol + dx, HEAD_COL_MIN, HEAD_COL_MAX);
      this.headY = newY;
    }
    this.snake.unshift(this.headY);
    if (this.tailCap !== null) while (this.snake.length > this.tailCap) this.snake.pop();
    else if (this.snake.length > this.maxTail) this.snake.pop();
    // head-cell check
    const headCell = this.world.cell(this.headCol, this.headY);
    if (SOLID.has(headCell)) { this.wallHit(); return; }
    if (headCell === PELLET) {
      this.world.setCell(this.headCol, this.headY, EMPTY);
      this.score += 1;
      this.explosions.push({ x: (this.headCol + 0.5) * TILE, y: (this.headY + 0.5) * TILE, a: 0 });
    } else if (headCell === BONUS) {
      this.world.setCell(this.headCol, this.headY, EMPTY);
      this.score += 3;
      this.explosions.push({ x: (this.headCol + 0.5) * TILE, y: (this.headY + 0.5) * TILE, a: 0 });
    }
    // tail eats pellets
    for (let i = 1; i < this.snake.length; i++) {
      const col = this.headCol - i;
      const by = this.snake[i];
      if (col < 0 || col >= GRID_W) continue;
      const c = this.world.cell(col, by);
      if (c === PELLET) {
        this.world.setCell(col, by, EMPTY);
        this.score += 1;
      } else if (c === BONUS) {
        this.world.setCell(col, by, EMPTY);
        this.score += 3;
      }
    }
  }

  wallHit() {
    // HARD = any wall is instant death.
    if (this.difficulty === 'hard') { this.endGame('hit-wall'); return; }
    // EASY / MEDIUM — tail loss; only die when there's no tail left to lose.
    if (this.snake.length <= 1) { this.endGame('crashed-with-no-tail'); return; }
    this.screenFlash = Math.max(this.screenFlash, 1);
    const nLose = Math.min(6, Math.max(0, this.snake.length - 2));
    if (nLose > 0) {
      for (let j = 0; j < nLose; j++) {
        const by = this.snake.pop();
        const segCol = this.headCol - (this.snake.length + j);
        if (segCol >= -1 && segCol <= GRID_W) {
          this.debris.push(new Debris(segCol * TILE, by * TILE, Math.min(19, this.snake.length + j)));
        }
      }
      this.tailCap = this.snake.length;
      this.tailRegrowTimer = TAIL_REGROW_SEC;
      this.tailCuts++;
    }
    // push head to nearest empty row
    for (let d = 0; d < GRID_H; d++) {
      for (const ty of [this.headY - d, this.headY + d]) {
        if (ty >= 0 && ty < GRID_H && !SOLID.has(this.world.cell(this.headCol, ty))) {
          this.headY = ty; return;
        }
      }
    }
  }

  loadTop3() {
    try {
      const raw = localStorage.getItem('deathadder_top3');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(e => e && typeof e.initials === 'string' && Number.isFinite(e.score))
                   .slice(0, 3);
    } catch (e) { return []; }
  }
  saveTop3() {
    localStorage.setItem('deathadder_top3', JSON.stringify(this.top3.slice(0, 3)));
    if (this.top3.length) {
      this.highScore = this.top3[0].score;
      localStorage.setItem('deathadder_highscore', String(this.highScore));
    }
  }
  qualifiesForBoard(score) {
    if (score <= 0) return false;
    if (this.top3.length < 3) return true;
    return score > this.top3[this.top3.length - 1].score;
  }
  submitInitials(initials) {
    this.top3.push({ initials: initials.toUpperCase().slice(0, 3).padEnd(3, 'A'),
                     score: this.score });
    this.top3.sort((a, b) => b.score - a.score);
    this.top3 = this.top3.slice(0, 3);
    this.saveTop3();
  }

  endGame(cause) {
    if (this.gameOver) return;
    this.gameOver = true;
    this.deathCause = cause;
    this.deathTime = performance.now() / 1000;
    this.explosions.push({ x: (this.headCol + 0.5) * TILE, y: (this.headY + 0.5) * TILE, a: 0 });
    // legacy single high-score (still used by HUD)
    if (this.score > this.highScore) {
      this.highScore = this.score;
      localStorage.setItem('deathadder_highscore', String(this.highScore));
    }
    // top-3 qualification — only count human player runs (no AI demos)
    this.pendingHighScore = !this.aiMode && this.qualifiesForBoard(this.score);
    if (!this.muted) {
      this.music.mop.pause();
      this.music.fwtbt.currentTime = 0;
      this.music.fwtbt.play().catch(()=>{});
    }
  }

  // ──── enemies / spawn / collisions ────
  updateEnemies(dt) {
    for (const e of this.enemies) e.update(dt);
    const kept = [];
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (e.x <= -TILE) { this.score -= 1; this.escapees++; continue; }
      kept.push(e);
    }
    this.enemies = kept;
  }

  spawnEnemies(dt) {
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    this.spawnTimer = ENEMY_SPAWN_INT * (0.6 + Math.random() * 0.8);
    const ceiling = this.world.ceiling, floor = this.world.floor;
    const inHeavy = this.curPalette >= 2;
    const r = Math.random();
    const batP    = inHeavy ? 0.30 : 0.35;
    const puppetP = inHeavy ? 0.75 : 0.60;
    if (r < batP) {
      const yt = randInt(ceiling + 1, Math.max(ceiling + 2, floor - 1));
      this.enemies.push(new Bat(SCREEN_W + TILE, (yt + 0.5) * TILE));
    } else if (r < puppetP) {
      this.enemies.push(new Puppet(SCREEN_W + TILE, (ceiling + 1) * TILE));
    } else {
      const yt = randInt(ceiling + 1, Math.max(ceiling + 2, floor - 1));
      this.enemies.push(new Skull(SCREEN_W + TILE, (yt + 0.5) * TILE));
    }
  }

  updateBullets(dt) {
    const snd = this.now < this.sndUntil;
    for (const b of this.bullets) {
      if (snd && b.kind === 'snd' && this.enemies.length) {
        let near = null, nd2 = 1e9;
        for (const e of this.enemies) {
          if (!e.alive) continue;
          const d2 = (e.x - b.x) * (e.x - b.x) + (e.y - b.y) * (e.y - b.y);
          if (d2 < nd2) { near = e; nd2 = d2; }
        }
        if (near) {
          const tx = near.x - b.x, ty = near.y - b.y;
          const m = Math.max(1, Math.hypot(tx, ty));
          const dvx = (tx/m) * BULLET_SPEED, dvy = (ty/m) * BULLET_SPEED;
          b.vx = b.vx * (1 - SND_TURN_RATE) + dvx * SND_TURN_RATE;
          b.vy = b.vy * (1 - SND_TURN_RATE) + dvy * SND_TURN_RATE;
        }
      }
      b.update(dt);
    }
    this.bullets = this.bullets.filter(b => b.alive);
  }

  autoShoot(dt) {
    this.shootCooldown = Math.max(0, this.shootCooldown - dt);
    this.manualCooldown = Math.max(0, this.manualCooldown - dt);
    let firedPU = false;
    if (this.now < this.rtlUntil) {
      this.rtlPulseT -= dt;
      if (this.rtlPulseT <= 0) {
        this.rtlPulseT = RTL_PULSE_INT;
        this.fireRtlRadial();
      }
      firedPU = true;
    }
    if (this.now < this.ffwfUntil) {
      this.ffwfPulseT -= dt;
      if (this.ffwfPulseT <= 0) {
        this.ffwfPulseT = FFWF_PULSE_INT;
        this.fireFfwfFlames();
      }
      firedPU = true;
    }
    if (firedPU) return;
    if (this.shootCooldown > 0) return;
    const headPx = (this.headCol + 0.5) * TILE;
    for (const e of this.enemies) {
      if (e.alive && e.x > headPx && e.x < SCREEN_W + TILE) {
        this.fireBullet();
        this.shootCooldown = (this.now < this.batteryUntil)
          ? BULLET_COOLDOWN / BATTERY_MULT : BULLET_COOLDOWN;
        return;
      }
    }
  }

  fireBullet() {
    const hx = (this.headCol + 0.9) * TILE;
    const hy = (this.headY + 0.5) * TILE;
    const kind = (this.now < this.sndUntil) ? 'snd' : 'reg';
    this.bullets.push(new Bullet(hx, hy - 8, BULLET_SPEED, 0, kind));
    this.bullets.push(new Bullet(hx, hy + 8, BULLET_SPEED, 0, kind));
  }
  fireRtlRadial() {
    const cx = (this.headCol + 0.5) * TILE, cy = (this.headY + 0.5) * TILE;
    for (let i = 0; i < RTL_RAY_COUNT; i++) {
      const a = (i / RTL_RAY_COUNT) * Math.PI * 2;
      this.bullets.push(new Bullet(cx, cy,
        Math.cos(a) * RTL_BULLET_SPEED, Math.sin(a) * RTL_BULLET_SPEED, 'rtl'));
    }
  }
  fireFfwfFlames() {
    const hx = (this.headCol + 0.9) * TILE, hy = (this.headY + 0.5) * TILE;
    const half = FFWF_FAN >> 1;
    for (let k = -half; k <= half; k++) {
      const tilt = k * (Math.PI / 180) * 7;
      this.bullets.push(new Bullet(
        hx + rand(-4, 4), hy + rand(-6, 6),
        Math.cos(tilt) * FFWF_FIREBALL_SPD,
        Math.sin(tilt) * FFWF_FIREBALL_SPD, 'ffwf'));
    }
  }

  collisions() {
    const hr = [this.headCol * TILE + 4, this.headY * TILE + 4, TILE - 8, TILE - 8];
    const invincible = this.now < this.rtlUntil || this.now < this.ffwfUntil
                    || this.now < this.batteryUntil || this.now < this.sndUntil;
    // bullet ↔ enemy
    for (const b of this.bullets) {
      if (!b.alive) continue;
      const pierces = b.kind === 'rtl' || b.kind === 'ffwf';
      const br = b.rect();
      for (const e of this.enemies) {
        if (!e.alive) continue;
        if (overlap(br, e.rect())) {
          if (!pierces) b.alive = false;
          e.hp -= (b.kind === 'rtl') ? 2 : 1;
          if (e.hp <= 0) {
            e.alive = false; this.kills++; this.score += e.score;
            this.explosions.push({ x: e.x, y: e.y, a: 0 });
            if (e.kind === 'skull') this.skullDetonate(e);
          }
          if (!pierces) break;
        }
      }
    }
    // powerup pickup
    for (const p of this.powerups) {
      if (!p.alive) continue;
      if (overlap(hr, p.rect())) { p.alive = false; this.activatePowerup(p.kind); }
    }
    // enemy ↔ head
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (overlap(hr, e.rect())) {
        if (invincible) {
          e.alive = false; this.kills++; this.score += e.score;
          this.explosions.push({ x: e.x, y: e.y, a: 0 });
        } else {
          this.endGame('enemy:' + e.kind);
          return;
        }
      }
    }
  }

  skullDetonate(skull) {
    for (const e of this.enemies) {
      if (!e.alive || e === skull) continue;
      if (e.x > SCREEN_W + TILE) continue;
      e.alive = false; this.kills++; this.score += e.score;
      this.explosions.push({ x: e.x, y: e.y, a: 0 });
    }
    this.explosions.push({ x: skull.x, y: skull.y, a: 0 });
    for (const ang of [0, 60, 120, 180, 240, 300]) {
      const a = ang * Math.PI / 180;
      this.explosions.push({ x: skull.x + Math.cos(a) * 38, y: skull.y + Math.sin(a) * 38, a: 0 });
    }
    this.screenFlash = Math.max(this.screenFlash, 0.8);
  }

  // ──── lightning ────
  // Strikes are time-scheduled, not random: lightningTriggers holds cymbal
  // timestamps (seconds, from the start of the master-of-puppets track)
  // precomputed on desktop and shipped in music_meta.json. Each tick we walk
  // the cursor forward to keep visuals locked to the song; on loop wrap we
  // reset the cursor so subsequent plays stay in sync.
  lightningWarn() {
    if (!this.lightningTriggers.length || this.lightningIdx >= this.lightningTriggers.length) return 0;
    if (!this.started) return 0;
    const elapsed = (performance.now() / 1000 - this.musicStartedAt) % this.songLen;
    const nxt = this.lightningTriggers[this.lightningIdx];
    if (elapsed > nxt) return 0;
    const gap = nxt - elapsed;
    return gap >= LIGHTNING_WARN_SEC ? 0 : 1 - gap / LIGHTNING_WARN_SEC;
  }
  spawnLightning(dt) {
    if (!this.lightningTriggers.length || !this.started) return;
    if (this.lightningIdx >= this.lightningTriggers.length) return;
    const elapsed = (performance.now() / 1000 - this.musicStartedAt) % this.songLen;
    // wrap
    if (this.lightningIdx > 0 && elapsed < this.lightningTriggers[this.lightningIdx - 1]) {
      this.lightningIdx = 0;
    }
    while (this.lightningIdx < this.lightningTriggers.length &&
           elapsed >= this.lightningTriggers[this.lightningIdx]) {
      this.lightningIdx++;
      const puppets = this.enemies.filter(e => e.alive && e.kind === 'puppet'
                       && e.x >= 0 && e.x <= SCREEN_W);
      if (!puppets.length) continue;
      const src = puppets[Math.floor(Math.random() * puppets.length)];
      const maxCol = Math.max(1, this.headCol - 1);
      const tgtCol = randInt(1, maxCol);
      const tgtX = tgtCol * TILE + (TILE >> 1);
      this.lightning.push(new Lightning(src.x, src.stringTop, tgtX));
    }
  }
  updateLightning(dt) {
    for (const b of this.lightning) {
      b.update(dt);
      if (!b.struck && b.age >= b.preFlash) {
        b.struck = true;
        // Cosmetic bolts (finale barrage) flash + look pretty but don't
        // chop the tail — we don't want the climax to accidentally kill
        // the snake before the level-end wall arrives.
        if (!b.cosmetic) this.strikeTail(b.tgtX);
        this.screenFlash = b.cosmetic ? Math.max(this.screenFlash, 0.65) : 1;
      }
    }
    this.lightning = this.lightning.filter(b => b.alive);
    for (const d of this.debris) d.update(dt);
    this.debris = this.debris.filter(d => d.alive);
  }

  // ──── lightning barrages (guitar solo + finale) ────
  // Fires cosmetic bolts at FINALE_BOLT_INT cadence inside two windows:
  //   - the Kirk Hammett solo (SOLO_START_S → SOLO_END_S)
  //   - the last FINALE_LEAD_S of the song through the level-end trigger
  // Cosmetic bolts pulse screenFlash but don't chop the tail — we want the
  // climax to feel chaotic without accidentally killing the snake.
  updateFinale(dt) {
    if (!this.started || this.gameOver || this.levelEnding) return;
    const elapsed = performance.now() / 1000 - this.musicStartedAt;
    const inFinale = elapsed >= (this.songLen - FINALE_LEAD_S) &&
                     elapsed <  (this.songLen + LEVEL_END_TRIGGER_S);
    const inSolo   = elapsed >= SOLO_START_S && elapsed < SOLO_END_S;
    // Drop one guaranteed Ride The Lightning powerup at the start of the solo
    // (extra spawn — doesn't disturb the normal RTL_INTERVAL cadence).
    if (inSolo && !this.soloRtlSpawned) {
      this.soloRtlSpawned = true;
      this.spawnRtlPowerup();
    }
    if (!(inFinale || inSolo)) {
      if (this.finaleActive) this.finaleActive = false;   // exit cleanly
      return;
    }
    if (!this.finaleActive) { this.finaleActive = true; this.finaleNextBolt = 0; }
    this.finaleNextBolt -= dt;
    while (this.finaleNextBolt <= 0) {
      this.fireFinaleBolt();
      this.finaleNextBolt += FINALE_BOLT_INT;
    }
  }
  // Force-spawn a Ride The Lightning powerup at the right edge.  Used by
  // updateFinale to drop one in at the start of the solo.
  spawnRtlPowerup() {
    const ceiling = this.world.ceiling, floor = this.world.floor;
    if (floor - ceiling < 3) return;
    const yt = randInt(ceiling + 2, Math.max(ceiling + 2, floor - 2));
    this.powerups.push(new Powerup(SCREEN_W + TILE, (yt + 0.5) * TILE, 'rtl'));
  }

  fireFinaleBolt() {
    const srcX = rand(0, SCREEN_W);
    const tgtX = rand(0, SCREEN_W);
    const bolt = new Lightning(srcX, 0, tgtX);
    bolt.cosmetic = true;
    bolt.preFlash = 0.04;
    bolt.lifetime = 0.40;
    this.lightning.push(bolt);
    // briefly nudge the screen flash so it pulses with the barrage
    this.screenFlash = Math.max(this.screenFlash, 0.55);
  }
  strikeTail(tgtX) {
    const col = (tgtX / TILE) | 0;
    const cutIdx = this.headCol - col;
    if (cutIdx < 1 || cutIdx >= this.snake.length) return;
    const cut = this.snake.splice(cutIdx);
    cut.forEach((by, j) => {
      const segCol = this.headCol - (cutIdx + j);
      if (segCol >= -1 && segCol <= GRID_W) {
        this.debris.push(new Debris(segCol * TILE, by * TILE, Math.min(19, cutIdx + j - 1)));
      }
    });
    this.tailCuts++;
    this.tailCap = this.snake.length;
    this.tailRegrowTimer = TAIL_REGROW_SEC;
    this.explosions.push({ x: tgtX, y: SCREEN_H >> 1, a: 0 });
  }

  // ──── powerups ────
  spawnPowerup(dt) {
    this.powerupTimer -= dt;
    if (this.powerupTimer > 0) return;
    this.powerupTimer = RTL_INTERVAL;
    const ceiling = this.world.ceiling, floor = this.world.floor;
    if (floor - ceiling < 3) return;
    const yt = randInt(ceiling + 2, Math.max(ceiling + 2, floor - 2));
    this.powerups.push(new Powerup(SCREEN_W + TILE, (yt + 0.5) * TILE, this.nextPowerup));
    this.pool.push(this.pool.shift());
    this.nextPowerup = this.pool[0];
  }
  updatePowerups(dt) {
    for (const p of this.powerups) p.update(dt);
    this.powerups = this.powerups.filter(p => p.alive);
  }
  activatePowerup(kind) {
    this.score += 25;
    this.screenFlash = Math.max(this.screenFlash, 1);
    this.bannerT = this.now;
    this.bannerKind = kind;
    if (kind === 'rtl')     { this.rtlUntil = this.now + RTL_DURATION; this.rtlPickups++; }
    else if (kind === 'ffwf'){ this.ffwfUntil = this.now + FFWF_DURATION; this.ffwfPickups++; }
    else if (kind === 'battery'){ this.batteryUntil = this.now + BATTERY_DURATION; this.batteryPickups++; }
    else if (kind === 'snd') { this.sndUntil = this.now + SND_DURATION; this.sndPickups++; }
  }

  // ──── critters + decorations ────
  spawnCritter(dt) {
    this.critterSpawnT -= dt;
    if (this.critterSpawnT > 0) return;
    this.critterSpawnT = rand(0.25, 0.9);
    if (this.critters.length >= 18) return;
    const colIdx = randInt(GRID_W >> 1, GRID_W - 2);
    const col = this.world.columns[colIdx];
    const scrollPx = (this.scrollElapsed / SCROLL_SEC) * TILE;
    const xPx = colIdx * TILE - scrollPx + randInt(4, TILE - 4);
    const roll = Math.random();
    if (roll < 0.45) {
      // underground (below floor)
      const floor = this.world.floor;
      const tunnelRow = choice([floor + 1, floor + 2, floor + 3, GRID_H - 2]);
      const ty = Math.min(GRID_H - 1, Math.max(floor + 1, tunnelRow));
      const yPx = ty * TILE + randInt(4, TILE - 6);
      this.critters.push(new Critter(xPx, yPx));
    } else if (roll < 0.70) {
      // ABOVE the cave (in the ceiling wall mass)
      const ceil = this.world.ceiling;
      if (ceil > 0) {
        const tunnelRow = Math.max(0, choice([ceil - 1, ceil - 2, 0]));
        const yPx = tunnelRow * TILE + randInt(4, TILE - 6);
        this.critters.push(new Critter(xPx, yPx));
      }
    } else {
      // surface: at wall-opening boundary
      const candidates = [];
      for (let y = 1; y < GRID_H - 1; y++) {
        if (!SOLID.has(col[y]) && (SOLID.has(col[y - 1]) || SOLID.has(col[y + 1]))) {
          candidates.push(y);
        }
      }
      if (!candidates.length) return;
      const y = choice(candidates);
      const yPx = y * TILE + (SOLID.has(col[y - 1]) ? 4 : TILE - 6);
      this.critters.push(new Critter(xPx, yPx));
    }
  }

  updateCritters(dt) {
    const scrollPps = TILE / SCROLL_SEC;
    for (const c of this.critters) c.update(dt, scrollPps, this.critters);
    for (const d of this.decorations) d.update(dt, scrollPps);
    // combat: spiders eat grubs; same-kind older falls
    const alive = this.critters.filter(c => c.alive);
    for (let i = 0; i < alive.length; i++) {
      const a = alive[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < alive.length; j++) {
        const b = alive[j];
        if (!b.alive) continue;
        if (Math.abs(a.x - b.x) < 8 && Math.abs(a.y - b.y) < 8) {
          const set = new Set([a.kind, b.kind]);
          if (set.has('spider') && set.has('grub')) {
            const prey = a.kind === 'grub' ? a : b;
            const pred = a.kind === 'spider' ? a : b;
            prey.alive = false;
            pred.flash = 1;
          } else if (a.kind === b.kind) {
            const loser = a.age > b.age ? a : b;
            loser.alive = false;
            a.flash = 1; b.flash = 1;
          }
        }
      }
    }
    this.critters = this.critters.filter(c => c.alive);
    this.decorations = this.decorations.filter(d => d.alive);
  }

  spawnDecoration(dt) {
    this.decoSpawnT -= dt;
    if (this.decoSpawnT > 0) return;
    this.decoSpawnT = rand(0.4, 1.4);
    if (this.decorations.length >= 22) return;
    const floor = this.world.floor;
    const ceil  = this.world.ceiling;
    const xPx = SCREEN_W + 40;
    // alternate between floor area (60%) + ceiling area (40%)
    if (Math.random() < 0.6) {
      const tunnelRow = choice([floor + 1, floor + 2, floor + 3, GRID_H - 2]);
      const ty = Math.min(GRID_H - 1, Math.max(floor + 1, tunnelRow));
      const yPx = ty * TILE + randInt(8, TILE - 8);
      const kind = weightedChoice(this.decoKinds, this.decoWeights);
      this.decorations.push(new Decoration(xPx, yPx, kind));
    } else if (ceil > 0) {
      const tunnelRow = Math.max(0, choice([ceil - 1, ceil - 2, 0]));
      const yPx = tunnelRow * TILE + randInt(8, TILE - 8);
      const kind = weightedChoice(this.decoKinds, this.decoWeights);
      this.decorations.push(new Decoration(xPx, yPx, kind));
    }
  }

  // ──── victory wall (legacy — disabled, see level-end below) ────
  updateVictoryWall(dt) { /* replaced by updateLevelEnd */ }

  // ──── level-end transition (level 1 → 2) ────
  updateLevelEnd(dt) {
    // Don't use musicStartedAt > 0 as a "music has started" sentinel here:
    // debugSkipToEnd back-dates musicStartedAt to a negative value to fast-
    // forward the elapsed-time math, which would incorrectly trip the guard.
    if (!this.started || this.gameOver) return;
    const elapsed = performance.now() / 1000 - this.musicStartedAt;
    if (!this.levelEnding) {
      if (elapsed < this.songLen + LEVEL_END_TRIGGER_S) return;
      this.levelEnding = true;
      this.levelEndingT = 0;
      this.levelEndWallX = SCREEN_W + 32;
      if (this.music.mop) this.music.mop.loop = false;
      // drop any in-flight finale bolts so they don't freeze visible behind the wall
      this.lightning = [];
      return;
    }
    this.levelEndingT += dt;
    this.levelEndWallX -= LEVEL_END_WALL_PPS * dt;
    if (this.music.mop && !this.muted) {
      const v = Math.max(0, 0.7 * (1 - this.levelEndingT / LEVEL_END_FADE_S));
      this.music.mop.volume = v;
      if (v === 0 && !this.music.mop.paused) this.music.mop.pause();
    }
    // wall covers entire screen + held → splash trigger
    if (this.levelEndWallX <= -32 && !this.levelEndDone) {
      this._levelEndHoldT = (this._levelEndHoldT || 0) + dt;
      if (this._levelEndHoldT >= LEVEL_END_HOLD_S) this.levelEndDone = true;
    }
  }

  // ──── render ────
  draw() {
    const ctx = this.ctx, pal = PALETTES[this.curPalette];
    const sprs = this.spritesByPal[this.curPalette];
    const tempo = [0.5, 1, 1.6, 2.2][this.curPalette];
    // layer 0: gradient bg
    ctx.drawImage(sprs.grad, 0, 0);
    // layer 1: far silhouette parallax (wide, slow)
    this.farScroll = (this.farScroll + 0.35 * tempo) % (SCREEN_W * 2);
    ctx.drawImage(sprs.far, -this.farScroll, 0);
    // layer 1.5: mid silhouette (gothic spires, faster)
    this.midScroll = (this.midScroll + 0.9 * tempo) % SCREEN_W;
    ctx.drawImage(sprs.mid, -this.midScroll, 0);
    // layer 2: drifting glow orbs
    for (const o of this.orbs) {
      o.x += o.vx * (1 / FPS) * tempo;
      o.y += o.vy * (1 / FPS);
      o.ph += 0.04;
      if (o.x < -40) { o.x = SCREEN_W + 40; o.y = rand(SCREEN_H * 0.15, SCREEN_H * 0.75); }
      const alpha = 0.55 + 0.35 * Math.sin(o.ph);
      ctx.globalAlpha = clamp(alpha, 0.15, 1);
      ctx.drawImage(sprs.orb, (o.x - 22) | 0, (o.y - 22) | 0);
    }
    ctx.globalAlpha = 1;
    // layer 3: starfield
    ctx.fillStyle = pal.star;
    for (const s of this.stars) {
      s.x -= 0.5 * s.layer * tempo;
      if (s.x < 0) s.x += SCREEN_W;
      ctx.fillRect(s.x | 0, s.y | 0, s.sz, s.sz);
    }
    // warning overlay
    const warn = this.lightningWarn();
    if (warn > 0) {
      const pulseHz = 1.5 + 4.5 * warn;
      const pulse = 0.6 + 0.4 * Math.sin(this.now * Math.PI * 2 * pulseHz);
      ctx.fillStyle = `rgba(10,30,110,${0.7 * warn * pulse})`;
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    }
    // world tiles + edge bevels + pellets
    const scrollPx = (this.scrollElapsed / SCROLL_SEC) * TILE;
    for (let cx = 0; cx < this.world.columns.length; cx++) {
      const px = cx * TILE - scrollPx;
      if (px <= -TILE || px >= SCREEN_W) continue;
      const col = this.world.columns[cx];
      const wid = this.world.colIndex + cx;
      const colsL = cx > 0 ? this.world.columns[cx - 1] : null;
      const colsR = cx + 1 < this.world.columns.length ? this.world.columns[cx + 1] : null;
      for (let y = 0; y < GRID_H; y++) {
        const c = col[y];
        if (c === WALL) {
          const v = (wid * 7 + y * 13) % sprs.walls.length;
          ctx.drawImage(sprs.walls[v], px | 0, y * TILE);
          // edge bevels (drips/stubs on walls that face the cave opening)
          const downOpen  = y + 1 < GRID_H && !SOLID.has(col[y + 1]);
          const upOpen    = y > 0 && !SOLID.has(col[y - 1]);
          const leftOpen  = colsL && !SOLID.has(colsL[y]);
          const rightOpen = colsR && !SOLID.has(colsR[y]);
          if (downOpen)  ctx.drawImage(sprs.edges.ceiling, px | 0, y * TILE);
          if (upOpen)    ctx.drawImage(sprs.edges.floor,   px | 0, y * TILE);
          if (leftOpen)  ctx.drawImage(sprs.edges.left,    px | 0, y * TILE);
          if (rightOpen) ctx.drawImage(sprs.edges.right,   px | 0, y * TILE);
        } else if (c === PELLET) {
          const fr = ((this.now * 6) | 0) % this.spr.pellet.length;
          ctx.drawImage(this.spr.pellet[fr], px | 0, y * TILE);
        } else if (c === BONUS) {
          const fr = ((this.now * 4) | 0) % this.spr.bonus.length;
          ctx.drawImage(this.spr.bonus[fr], px | 0, y * TILE);
        }
      }
    }
    // decorations (pre-rendered sprites + tiny animated overlays)
    for (const d of this.decorations) {
      const dx = d.x | 0, dy = d.y | 0;
      if (dx < -24 || dx > SCREEN_W + 24) continue;
      const spr = this.spr.deco[d.kind];
      if (spr) ctx.drawImage(spr, dx - (spr.width >> 1), dy - (spr.height >> 1) - 4);
      // animated overlays
      if (d.kind === 'lantern') {
        const fl = 0.7 + 0.3 * Math.sin(this.now * 8 + d.phase);
        ctx.fillStyle = `rgba(255,220,100,${fl * 0.6})`;
        ctx.beginPath(); ctx.arc(dx, dy - 14, 7, 0, Math.PI * 2); ctx.fill();
      } else if (d.kind === 'campfire') {
        const sway = (Math.sin(this.now * 6 + d.phase) * 2) | 0;
        for (const [r, col] of [[8,'#dc501e'],[5,'#f0a028'],[3,'#ffe064']]) {
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(dx + sway, dy - r);
          ctx.lineTo(dx - (r >> 1) + sway, dy);
          ctx.lineTo(dx + (r >> 1) + sway, dy);
          ctx.closePath(); ctx.fill();
        }
      } else if (d.kind === 'bell_tower') {
        const sway = (Math.sin(d.phase) * 2) | 0;
        ctx.fillStyle = '#b49632';
        ctx.beginPath();
        ctx.moveTo(dx - 3 + sway, dy - 14);
        ctx.lineTo(dx + 3 + sway, dy - 14);
        ctx.lineTo(dx + 4 + sway, dy - 8);
        ctx.lineTo(dx - 4 + sway, dy - 8);
        ctx.closePath(); ctx.fill();
      } else if (d.kind === 'banner') {
        const wave = (Math.sin(d.phase * 2) * 2) | 0;
        ctx.fillStyle = '#3c1e78';
        ctx.beginPath();
        ctx.moveTo(dx + 1, dy - 14);
        ctx.lineTo(dx + 9 + wave, dy - 11);
        ctx.lineTo(dx + 1, dy - 8);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#f0f0dc';
        ctx.beginPath(); ctx.arc(dx + 5 + wave, dy - 11, 2, 0, Math.PI * 2); ctx.fill();
      }
    }
    // critter colony — tunnel network lines first
    const visible = this.critters.filter(c => c.x > -8 && c.x < SCREEN_W + 8);
    for (let i = 0; i < visible.length; i++) {
      const a = visible[i];
      for (let j = i + 1; j < visible.length; j++) {
        const b = visible[j];
        if (Math.abs(a.x - b.x) < 90 && Math.abs(a.y - b.y) < 60) {
          ctx.strokeStyle = 'rgba(28,22,32,0.8)';
          ctx.lineWidth = 4;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          ctx.strokeStyle = 'rgba(55,45,65,0.7)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    for (const c of this.critters) {
      const cx = c.x | 0, cy = c.y | 0;
      if (cx < -20 || cx > SCREEN_W + 20) continue;
      const col = c.flash > 0 ? '#fff' : c.color;
      if (c.kind === 'grub') {
        ctx.fillStyle = col;
        for (let k = 0; k < 4; k++) {
          const r = 5 - k;
          ctx.beginPath(); ctx.arc(cx - k * 5, cy, r, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = '#ffe064';
        ctx.beginPath(); ctx.arc(cx + 2, cy - 1, 1, 0, Math.PI * 2); ctx.fill();
      } else if (c.kind === 'spider') {
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.ellipse(cx, cy, 8, 5, 0, 0, Math.PI * 2); ctx.fill();
        const jit = (Math.sin(c.phase) * 3) | 0;
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        for (let k = 0; k < 4; k++) {
          const off = [-6, -3, 0, 3][k];
          // leg
          ctx.beginPath();
          ctx.moveTo(cx + off - 2, cy);
          ctx.lineTo(cx + off - 5, cy + jit + k - 2);
          ctx.lineTo(cx + off - 11, cy - 7 + jit + k);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx + off + 2, cy);
          ctx.lineTo(cx + off + 5, cy + jit + k - 2);
          ctx.lineTo(cx + off + 11, cy - 7 + jit + k);
          ctx.stroke();
        }
        ctx.fillStyle = '#ff3c3c';
        ctx.beginPath(); ctx.arc(cx + 6, cy - 2, 2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx + 6, cy + 2, 2, 0, Math.PI * 2); ctx.fill();
      } else if (c.kind === 'worm') {
        ctx.fillStyle = col;
        for (let k = 0; k < 12; k++) {
          const sx = cx - k * 3;
          const sy = cy + (Math.sin(c.phase + k * 0.4) * 5) | 0;
          const r = Math.max(1, 5 - ((k / 3) | 0));
          ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
        }
      } else if (c.kind === 'beetle') {
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.ellipse(cx, cy, 8, 5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5); ctx.stroke();
        ctx.fillStyle = '#3c8896';
        ctx.beginPath();
        ctx.moveTo(cx + 8, cy - 1); ctx.lineTo(cx + 14, cy); ctx.lineTo(cx + 8, cy + 1);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = col;
        for (let k = 0; k < 3; k++) {
          const ly = [-4, 0, 4][k];
          ctx.beginPath();
          ctx.moveTo(cx - 7, cy + ly); ctx.lineTo(cx - 12, cy + ly + 2 - k); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx + 7, cy + ly); ctx.lineTo(cx + 12, cy + ly + 2 - k); ctx.stroke();
        }
        ctx.fillStyle = '#ff3c3c';
        ctx.beginPath(); ctx.arc(cx + 7, cy - 3, 2, 0, Math.PI * 2); ctx.fill();
      }
      // flash sparks
      if (c.flash > 0) {
        ctx.fillStyle = '#ffff00';
        for (let k = 0; k < 4; k++) {
          ctx.fillRect(cx + randInt(-6, 6), cy + randInt(-6, 6), 1, 1);
        }
      }
    }
    // victory wall
    if (this.victoryX !== null && !this.victoryWon) {
      const wx = this.victoryX | 0;
      ctx.fillStyle = '#b4465a';
      for (let y = 0; y < GRID_H; y++) {
        if (y === this.victoryY) continue;
        ctx.fillRect(wx, y * TILE, TILE, TILE);
        ctx.strokeStyle = '#5a1e32';
        ctx.lineWidth = 2;
        ctx.strokeRect(wx, y * TILE, TILE, TILE);
      }
      const pulse = (180 + 70 * Math.sin(this.now * 6)) | 0;
      ctx.strokeStyle = `rgba(255,220,130,${pulse/255})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(wx - 4, this.victoryY * TILE - 4, TILE + 8, TILE + 8);
      ctx.fillStyle = `rgba(255,220,130,${pulse/255})`;
      ctx.font = '14px monospace';
      ctx.fillText('→ EXIT →', wx - 24, this.victoryY * TILE - 6);
    }
    // snake — head + tail (sprite-based, smooth interp positions)
    const headPx = this.displayCol * TILE;
    const headPy = this.displayY * TILE;
    for (let i = 1; i < this.snake.length && i < 20; i++) {
      const bx = (this.displayCol - i) * TILE;
      if (bx < -TILE) break;
      ctx.drawImage(this.spr.body[Math.min(i - 1, 19)], bx | 0, this.snake[i] * TILE);
    }
    ctx.drawImage(this.spr.head, headPx | 0, headPy | 0);
    // power-up aura
    if (this.now < this.rtlUntil || this.now < this.ffwfUntil
        || this.now < this.batteryUntil || this.now < this.sndUntil) {
      const cx = headPx + TILE/2, cy = headPy + TILE/2;
      const isRtl = this.now < this.rtlUntil;
      const ringCol = isRtl ? 'rgba(180,220,255,0.9)' : 'rgba(255,180,30,0.9)';
      for (let k = 0; k < 3; k++) {
        const r = TILE/2 + 6 + k * 5 + Math.sin(this.now * 14 + k) * 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = ringCol;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    // debris
    for (const d of this.debris) {
      ctx.fillStyle = '#aa7000';
      ctx.fillRect(d.x | 0, d.y | 0, TILE - 4, TILE - 4);
    }
    // bullets
    for (const b of this.bullets) {
      if (b.kind === 'rtl') {
        const m = Math.max(1, Math.hypot(b.vx, b.vy));
        const ux = b.vx / m, uy = b.vy / m;
        const tx = b.x - ux * 30, ty = b.y - uy * 30;
        ctx.strokeStyle = '#b4dcff';
        ctx.lineWidth = 6;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(b.x, b.y, 5, 0, Math.PI * 2); ctx.fill();
      } else if (b.kind === 'ffwf') {
        const m = Math.max(1, Math.hypot(b.vx, b.vy));
        const ux = b.vx / m, uy = b.vy / m;
        for (let k = 1; k < 4; k++) {
          const ex = b.x - ux * k * 6, ey = b.y - uy * k * 6;
          ctx.fillStyle = `rgba(255,120,30,${(200 - k * 60)/255})`;
          ctx.beginPath(); ctx.arc(ex, ey, 3, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = '#ff5018';
        ctx.beginPath(); ctx.arc(b.x, b.y, 7, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffb43c';
        ctx.beginPath(); ctx.arc(b.x, b.y, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff0b4';
        ctx.beginPath(); ctx.arc(b.x, b.y, 2, 0, Math.PI * 2); ctx.fill();
      } else if (b.kind === 'snd') {
        ctx.fillStyle = '#3cc850';
        ctx.beginPath(); ctx.arc(b.x, b.y, 6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#c8ffc8';
        ctx.beginPath(); ctx.arc(b.x, b.y, 3, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = '#ffe060';
        ctx.fillRect(b.x - 8, b.y - 3, 16, 6);
        ctx.fillStyle = '#fff';
        ctx.fillRect(b.x + 4, b.y - 3, 4, 6);
      }
    }
    // power-ups (flashing skulls)
    for (const p of this.powerups) {
      const ex = p.x | 0, ey = p.y | 0;
      const colors = {
        rtl:     ['#fff', '#78b4ff'],
        ffwf:    ['#fff082', '#ff5a1e'],
        battery: ['#fff050', '#ffb41e'],
        snd:     ['#c8ffc8', '#3cc850'],
      }[p.kind];
      const flash = Math.sin(p.phase) > 0;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(ex, ey, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000';
      ctx.fillRect(ex - 3, ey - 2, 2, 3);
      ctx.fillRect(ex + 1, ey - 2, 2, 3);
      // teeth gaps
      ctx.fillRect(ex - 4, ey + 5, 2, 3);
      ctx.fillRect(ex - 1, ey + 5, 2, 3);
      ctx.fillRect(ex + 2, ey + 5, 2, 3);
      // halo
      ctx.strokeStyle = flash ? colors[0] : colors[1];
      ctx.lineWidth = 1;
      for (let k = 0; k < 3; k++) {
        const r = TILE/2 + 2 + k * 3 + Math.sin(p.phase + k) * 2;
        ctx.beginPath(); ctx.arc(ex, ey, r, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // enemies (pre-rendered sprites)
    const flap = ((performance.now() / 125) | 0) % 2;
    const glow = ((performance.now() / 250) | 0) % 2;
    for (const e of this.enemies) {
      if (e.kind === 'bat') {
        const sp = this.spr.bat[flap];
        ctx.drawImage(sp, (e.x - sp.width / 2) | 0, (e.y - sp.height / 2) | 0);
      } else if (e.kind === 'skull') {
        const sp = this.spr.skull[glow];
        ctx.drawImage(sp, (e.x - TILE / 2) | 0, (e.y - TILE / 2) | 0);
      } else if (e.kind === 'puppet') {
        // taut string + crossbar
        ctx.strokeStyle = '#d2d2d2'; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(e.x | 0, e.stringTop | 0); ctx.lineTo(e.x | 0, (e.y - 4) | 0);
        ctx.stroke();
        ctx.fillStyle = '#8c5a1e';
        ctx.fillRect((e.x - 10) | 0, (e.stringTop - 2) | 0, 20, 3);
        // puppet body — sprite anchored above e.y
        const sp = this.spr.puppet;
        ctx.drawImage(sp, (e.x - sp.width / 2) | 0, (e.y - sp.height + 6) | 0);
      }
    }
    // lightning bolts
    for (const b of this.lightning) {
      if (b.age < b.preFlash) {
        ctx.strokeStyle = '#8c8cc8';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(b.srcX, b.srcY); ctx.lineTo(b.tgtX, SCREEN_H); ctx.stroke();
      } else {
        const t = (b.age - b.preFlash) / Math.max(0.001, b.lifetime - b.preFlash);
        const w = Math.max(1, 8 * (1 - t));
        ctx.strokeStyle = '#b4b4ff';
        ctx.lineWidth = w;
        ctx.beginPath();
        for (let i = 0; i < b.segments.length; i++) {
          const [x, y] = b.segments[i];
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = Math.max(1, w / 2);
        ctx.stroke();
      }
    }
    // explosions — concentric rings
    for (const e of this.explosions) {
      const phase = Math.min(1, e.a / 0.5);
      const r = (phase * 60) | 0;
      if (r > 2) {
        const colors = ['#fff', '#ffe060', '#ffb420', '#dc6418', '#b41410'];
        const ci = Math.min((phase * colors.length) | 0, colors.length - 1);
        ctx.strokeStyle = colors[ci];
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(e.x, e.y, r, 0, Math.PI * 2); ctx.stroke();
        if (r > 8) {
          ctx.strokeStyle = colors[Math.max(0, ci - 1)];
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(e.x, e.y, r / 2, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
    // HUD
    ctx.fillStyle = '#ffdc82';
    ctx.font = 'bold 18px monospace';
    const diffBadge = { easy: '🟢 EASY', medium: '🟠 MEDIUM', hard: '🔴 HARD' }[this.difficulty];
    ctx.fillText(`💀 DEATHADDER  ${diffBadge}  ♪ MASTER OF PUPPETS`, 8, 18);
    ctx.font = '14px monospace';
    const rtlLeft = Math.max(0, this.rtlUntil - this.now);
    const ffwfLeft = Math.max(0, this.ffwfUntil - this.now);
    const batLeft = Math.max(0, this.batteryUntil - this.now);
    const sndLeft = Math.max(0, this.sndUntil - this.now);
    let mode = '';
    if (rtlLeft > 0) mode += ` ⚡RTL ${rtlLeft.toFixed(0)}s`;
    if (ffwfLeft > 0) mode += ` 🔥FFwF ${ffwfLeft.toFixed(0)}s`;
    if (batLeft > 0) mode += ` 🔋BAT ${batLeft.toFixed(0)}s`;
    if (sndLeft > 0) mode += ` 🎯S&D ${sndLeft.toFixed(0)}s`;
    ctx.fillText(
      `SCORE ${this.score}  HI ${this.highScore}  KILLS ${this.kills}  MISS -${this.escapees}  CUTS ${this.tailCuts}` +
      `  R${this.rtlPickups} F${this.ffwfPickups} B${this.batteryPickups} S${this.sndPickups}${mode}`,
      8, SCREEN_H - 8);
    // pickup banner
    const pAge = this.now - this.bannerT;
    if (pAge >= 0 && pAge < 2.4) {
      const texts = {
        rtl: '⚡  RIDE  THE  LIGHTNING  ⚡',
        ffwf: '🔥  FIGHT  FIRE  WITH  FIRE  🔥',
        battery: '🔋  B A T T E R Y  🔋',
        snd: '🎯  SEEK  AND  DESTROY  🎯',
      };
      const cols = {
        rtl: ['#c8e6ff', 'rgba(140,180,255,'],
        ffwf: ['#ffc864', 'rgba(255,110,40,'],
        battery: ['#fff050', 'rgba(255,200,30,'],
        snd: ['#c8ffc8', 'rgba(60,200,80,'],
      };
      const txt = texts[this.bannerKind];
      const [col, washPre] = cols[this.bannerKind];
      let alpha = 1;
      if (pAge < 0.3) alpha = pAge / 0.3;
      else if (pAge > 1.7) alpha = Math.max(0, 1 - (pAge - 1.7) / 0.7);
      if (pAge < 0.4) {
        ctx.fillStyle = washPre + (0.6 * (1 - pAge / 0.4)).toFixed(2) + ')';
        ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
      }
      ctx.save();
      ctx.translate(SCREEN_W / 2, SCREEN_H / 2);
      const scale = 1 + (1 - alpha) * 0.35;
      ctx.scale(scale, scale);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(-260, -28, 520, 56);
      ctx.fillStyle = col;
      ctx.font = 'bold 28px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(txt, 0, 0);
      ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
      ctx.restore();
    }
    // screen flash
    if (this.screenFlash > 0.01) {
      ctx.fillStyle = `rgba(255,255,255,${0.55 * this.screenFlash})`;
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    }
    // pause / over overlay
    if (this.paused && !this.gameOver) {
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
      ctx.fillStyle = '#ffdc82';
      ctx.font = 'bold 48px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('PAUSED', SCREEN_W / 2, SCREEN_H / 2);
      ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
    }
    if (this.gameOver) this.drawCredits();
    if (this.levelEnding) this.drawLevelEnd();
  }

  // ──── level-end overlay ────
  // Thick black wall sliding in from the right with a glowing red edge.
  // Snake stays at HEAD_COL — wall scrolls through it, so visually it gets
  // "absorbed" with no skill required.
  drawLevelEnd() {
    const ctx = this.ctx;
    const wx = Math.max(-32, Math.round(this.levelEndWallX));
    // body
    ctx.fillStyle = '#000';
    ctx.fillRect(wx, 0, SCREEN_W - wx + 32, SCREEN_H);
    // glow band behind the leading edge
    if (wx > -60 && wx < SCREEN_W) {
      const grad = ctx.createLinearGradient(wx - 80, 0, wx, 0);
      grad.addColorStop(0, 'rgba(255, 64, 64, 0)');
      grad.addColorStop(1, 'rgba(255, 64, 64, 0.55)');
      ctx.fillStyle = grad;
      ctx.fillRect(wx - 80, 0, 80, SCREEN_H);
      // sharp red leading line
      ctx.strokeStyle = '#ff4040';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(wx, 0); ctx.lineTo(wx, SCREEN_H);
      ctx.stroke();
    }
  }

  drawCredits() {
    // Match desktop:
    //   - 90% dim overlay
    //   - font_big = bold 48px, font = 22px
    //   - lines fade in over 0.4s starting at scheduled delays
    //   - line gap = font height + 18px (matches desktop +18 in layout)
    //   - rising skulls = 10×10 pixel skulls with hollow eyes + tooth gaps
    //   - format: "SCORE        12345" (8 spaces, score right-padded to 5)
    const ctx = this.ctx;
    const t = this.now - this.deathTime;
    ctx.fillStyle = 'rgba(0,0,0,0.9)';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

    // ── floating skulls rising ──
    if (!this._risingSkulls) this._risingSkulls = [];
    if (Math.random() < 0.07) this._risingSkulls.push({
      x: rand(20, SCREEN_W - 20), y: SCREEN_H + 12,
      vy: -rand(18, 38), ph: Math.random() * Math.PI * 2,
    });
    for (const s of this._risingSkulls) {
      s.x += Math.sin(s.ph) * 0.4;
      s.y += s.vy * (1 / FPS);
      s.ph += 0.04;
      if (s.y < -20) continue;
      const alpha = Math.max(60, Math.min(200, Math.round(s.y / SCREEN_H * 220))) / 255;
      // 10×10 pixel skull, hollow eyes + tooth gaps (matches desktop sk = 10×10 SRCALPHA)
      const x = (s.x | 0) - 5, y = (s.y | 0) - 5;
      ctx.fillStyle = `rgba(220,220,210,${alpha})`;
      ctx.beginPath(); ctx.ellipse(x + 4.5, y + 4, 3.5, 3, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillRect(x + 2, y + 5, 6, 4);
      // hollow eye sockets
      ctx.clearRect(x + 3, y + 4, 1, 1);
      ctx.clearRect(x + 6, y + 4, 1, 1);
      ctx.clearRect(x + 4, y + 8, 1, 1);
      ctx.clearRect(x + 6, y + 8, 1, 1);
    }
    this._risingSkulls = this._risingSkulls.filter(s => s.y > -20);

    // ── credit lines — minimal (epitaph + score + high score) ──
    const colWhite = '#fafafa', colAmber = '#ffdc82',
          colRed   = '#eb505a', colDim   = '#a09a82';
    const fontBig = 'bold 48px monospace';
    const fontSm  = '22px monospace';
    const isVictory = this.deathCause === 'victory';
    const newHigh = this.score === this.highScore && this.score > 0;
    const pad5 = (n) => String(n).padStart(5);
    const lines = isVictory ? [
      [0.4, 'YOU MADE IT, CLIFF',                  colAmber, fontBig],
      [1.4, 'RIDE THE LIGHTNING ALL NIGHT',         colWhite, fontBig],
      [2.4, `SCORE        ${pad5(this.score)}`,     colAmber, fontBig],
      [3.0, `HIGH SCORE   ${pad5(this.highScore)}`, colAmber, fontBig],
    ] : [
      [0.4, 'SORRY CLIFF, YOUR DEAD',               colRed,   fontBig],
      [1.4, 'BETTER LUCK NEXT TIME',                colWhite, fontBig],
      [2.4, `SCORE        ${pad5(this.score)}`,     colAmber, fontBig],
      [3.0, `HIGH SCORE   ${pad5(this.highScore)}`, colAmber, fontBig],
    ];
    if (newHigh) lines.push([3.6, '★ NEW HIGH SCORE ★', colRed, fontSm]);
    lines.push([4.4, '[R] restart    [Q] quit', colDim, fontSm]);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // layout: each line takes (font height + 18) of space
    const lineH = (font) => parseInt(font.match(/(\d+)px/)[1], 10) + 18;
    let totalH = 0;
    for (const ln of lines) totalH += lineH(ln[3]);
    let y = ((SCREEN_H - totalH) / 2) | 0;
    for (const [delay, text, color, font] of lines) {
      const h = lineH(font);
      const sz = parseInt(font.match(/(\d+)px/)[1], 10);
      if (t < delay) { y += h; continue; }
      const fade = Math.min(1, (t - delay) / 0.4);
      ctx.globalAlpha = fade;
      ctx.fillStyle = color;
      ctx.font = font;
      ctx.fillText(text, SCREEN_W / 2, y + sz / 2);
      ctx.globalAlpha = 1;
      y += h;
    }
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
  }

  // ──── frame ────
  loop(t) {
    const dt = Math.min(0.1, (t - this.lastTime) / 1000);
    this.lastTime = t;
    this.now = this.started
      ? performance.now() / 1000 - this.musicStartedAt
      : t / 1000;
    // continuous player input (for hold-to-move feel)
    if (!this.aiMode && !this.gameOver && !this.paused && this.started) {
      // (covered by onKey; no continuous hold logic needed since key.set_repeat
      // analog is implicit in keypress events)
    }
    this.tick(dt);
    this.draw();
    requestAnimationFrame((tt) => this.loop(tt));
  }
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ─── boot ──────────────────────────────────────────────────────────────
(async () => {
  const canvas = document.getElementById('screen');
  const overlay = document.getElementById('overlay');
  const music = {
    mop:   document.getElementById('mop'),
    fwtbt: document.getElementById('fwtbt'),
  };
  const game = new Game(canvas, music);

  // ── splash / loader ──
  const fill = document.getElementById('loadfill');
  const txt  = document.getElementById('loadtxt');
  const setProgress = (done, total, label) => {
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (fill) fill.style.width = pct + '%';
    if (txt)  txt.textContent = (label || 'LOADING') + ` ${done} / ${total} • ${pct}%`;
  };
  // wait for both audio tracks to be ready enough to play
  const audioReady = (a) => new Promise(res => {
    if (a.readyState >= 3) return res();
    const ok = () => { a.removeEventListener('canplaythrough', ok); a.removeEventListener('error', ok); res(); };
    a.addEventListener('canplaythrough', ok, { once: true });
    a.addEventListener('error', ok, { once: true });
    try { a.load(); } catch (e) {}
  });

  await game.loadMeta();
  await game.loadSprites((d, t) => setProgress(d, t, 'SPRITES'));
  txt.textContent = 'BUFFERING AUDIO…';
  fill.style.width = '100%';
  await Promise.all([audioReady(music.mop), audioReady(music.fwtbt)]);
  txt.textContent = 'READY';
  overlay.classList.add('ready');

  // ── top score bar + leaderboard ──
  const sbScore = document.getElementById('sb-score');
  const sbHi    = document.getElementById('sb-hi');
  const sbHiIni = document.getElementById('sb-hi-ini');
  const board   = document.getElementById('board');
  const pad = (n, w = 5) => String(n).padStart(w, '0');
  const sanitizeInitials = (s) => {
    // strictly A-Z, max 3 chars — defends against tampered localStorage
    return String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3).padEnd(3, '-');
  };
  const mkSpan = (cls, txt) => {
    const e = document.createElement('span');
    if (cls) e.className = cls;
    e.textContent = txt;     // textContent, NOT innerHTML — defangs any tampered data
    return e;
  };
  const renderBoard = () => {
    if (!board) return;
    while (board.firstChild) board.removeChild(board.firstChild);
    const header = document.createElement('div');
    header.className = 'row';
    header.style.cssText = 'color:#ff4040;letter-spacing:0.15em;border-bottom:1px solid #5a2a2a;margin-bottom:4px;';
    header.appendChild(mkSpan('', 'HIGH SCORES'));
    header.appendChild(mkSpan('', ''));
    board.appendChild(header);
    for (let i = 0; i < 3; i++) {
      const e = game.top3[i];
      const ini = e ? sanitizeInitials(e.initials) : '---';
      const sc  = e ? pad(e.score) : '00000';
      const row = document.createElement('div');
      row.className = 'row';
      const left = document.createElement('span');
      left.appendChild(mkSpan('rank', `${i+1}.`));
      left.appendChild(document.createTextNode(' '));
      left.appendChild(mkSpan('ini', ini));
      row.appendChild(left);
      row.appendChild(mkSpan('sc', sc));
      board.appendChild(row);
    }
  };
  const refreshScoreBar = () => {
    sbScore.textContent = pad(game.score);
    const topEntry = game.top3[0];
    sbHi.textContent    = topEntry ? pad(topEntry.score) : pad(game.highScore);
    sbHiIni.textContent = topEntry ? sanitizeInitials(topEntry.initials) : '---';
  };
  renderBoard();
  refreshScoreBar();
  setInterval(refreshScoreBar, 100);

  // ── Space Invaders initials entry ──
  const entryEl   = document.getElementById('entry');
  const entryScore = document.getElementById('entry-score');
  const slots     = Array.from(document.querySelectorAll('#initials .slot'));
  const entryDone = document.getElementById('entry-done');
  let entryActive = false;
  let entryIdx    = 0;
  const cycleSlot = (slot, dir) => {
    const code = slot.textContent.charCodeAt(0);
    let next = code - 65 + dir;
    if (next < 0) next += 26;
    next = next % 26;
    slot.textContent = String.fromCharCode(65 + next);
  };
  const setActive = (i) => {
    entryIdx = (i + slots.length) % slots.length;
    slots.forEach((s, j) => s.classList.toggle('active', j === entryIdx));
  };
  const openEntry = () => {
    entryActive = true;
    entryScore.textContent = pad(game.score);
    slots.forEach(s => s.textContent = 'A');
    setActive(0);
    entryEl.classList.add('show');
  };
  const closeEntry = () => {
    const initials = slots.map(s => s.textContent).join('');
    game.submitInitials(initials);
    entryActive = false;
    entryEl.classList.remove('show');
    renderBoard();
    refreshScoreBar();
  };
  slots.forEach((s) => {
    s.addEventListener('click', () => {
      if (parseInt(s.dataset.i, 10) === entryIdx) cycleSlot(s, +1);
      else setActive(parseInt(s.dataset.i, 10));
    });
  });
  entryDone.addEventListener('click', closeEntry);
  entryDone.addEventListener('touchstart', (e) => { e.preventDefault(); closeEntry(); }, { passive: false });
  // keyboard
  window.addEventListener('keydown', (ev) => {
    if (!entryActive) return;
    const k = ev.key;
    if (/^[a-zA-Z]$/.test(k)) {
      ev.preventDefault();
      slots[entryIdx].textContent = k.toUpperCase();
      if (entryIdx < slots.length - 1) setActive(entryIdx + 1);
      return;
    }
    if (k === 'ArrowUp')    { ev.preventDefault(); cycleSlot(slots[entryIdx], +1); }
    if (k === 'ArrowDown')  { ev.preventDefault(); cycleSlot(slots[entryIdx], -1); }
    if (k === 'ArrowLeft')  { ev.preventDefault(); setActive(entryIdx - 1); }
    if (k === 'ArrowRight') { ev.preventDefault(); setActive(entryIdx + 1); }
    if (k === 'Enter' || k === ' ') { ev.preventDefault(); closeEntry(); }
  }, true);   // capture so it beats the game's keyhandler

  // ── metrics ──
  // Per-device play counter (localStorage) + anonymous visitor UUID for
  // server-side unique-player counting. The vid is sent to /ping once per
  // page load; the server aggregates and writes /_stats.json which we then
  // fetch and render. No IPs are stored or surfaced.
  let plays = parseInt(localStorage.getItem('deathadder_plays') || '0', 10);
  let vid = localStorage.getItem('deathadder_vid');
  if (!vid) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    vid = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('deathadder_vid', vid);
  }
  // bump device counter every page load — close enough to "plays" for a small site
  plays += 1;
  localStorage.setItem('deathadder_plays', String(plays));
  fetch(`/ping?vid=${encodeURIComponent(vid)}`, { cache: 'no-store' }).catch(() => {});

  const statsEl = document.getElementById('stats');
  const renderStats = (g) => {
    if (!statsEl) return;
    while (statsEl.firstChild) statsEl.removeChild(statsEl.firstChild);
    const add = (label, n) => {
      statsEl.appendChild(document.createTextNode(label + ' '));
      const numEl = document.createElement('span');
      numEl.className = 'num';
      numEl.textContent = String(n);
      statsEl.appendChild(numEl);
    };
    const sep = () => {
      const s = document.createElement('span');
      s.className = 'sep'; s.textContent = '·';
      statsEl.appendChild(s);
    };
    add('YOU:', plays);
    if (g) {
      sep(); add('TOTAL:',   g.total_plays   || 0);
      sep(); add('PLAYERS:', g.uniques_total || 0);
    }
  };
  renderStats(null);
  fetch('/_stats.json', { cache: 'no-store' })
    .then(r => r.ok ? r.json() : null)
    .then(renderStats)
    .catch(() => {});

  // Poll for game-over → maybe open the initials entry.
  // Delay opens so the on-canvas death sequence ("SORRY CLIFF, YOUR DEAD" →
  // score → high-score) finishes before the full-screen modal covers it.
  // Credit lines fade in across ~3.6s; 4.5s gives the player a beat to read.
  const ENTRY_DELAY_S = 4.5;
  let lastGameOver = false;
  let gameOverAt = 0;
  setInterval(() => {
    if (game.gameOver && !lastGameOver) gameOverAt = performance.now() / 1000;
    if (!game.gameOver) gameOverAt = 0;
    const elapsed = gameOverAt > 0 ? performance.now() / 1000 - gameOverAt : 0;
    if (game.gameOver && game.pendingHighScore && !entryActive && elapsed >= ENTRY_DELAY_S) {
      openEntry();
      game.pendingHighScore = false;
    }
    lastGameOver = game.gameOver;
  }, 200);

  // ── level-end → LEVEL 2 splash ──
  // When updateLevelEnd sets levelEndDone, swap the splash overlay to a
  // "LEVEL 2 — COMING SOON" message. Tap to restart level 1.
  const beginEl  = document.getElementById('begin');
  const titleEl  = overlay.querySelector('h1');
  const originalTitle = titleEl ? titleEl.textContent : '';
  const originalBegin = beginEl ? beginEl.textContent : 'CLICK / TAP TO BEGIN';
  let level2Shown = false;
  const showLevel2Splash = () => {
    if (level2Shown) return;
    level2Shown = true;
    if (titleEl) titleEl.textContent = 'L E V E L   2';
    if (beginEl) beginEl.textContent = 'COMING SOON — TAP TO REPLAY LEVEL 1';
    overlay.classList.remove('hidden');
  };
  const resetSplashCopy = () => {
    if (titleEl) titleEl.textContent = originalTitle;
    if (beginEl) beginEl.textContent = originalBegin;
    level2Shown = false;
  };
  setInterval(() => {
    if (game.levelEndDone && !level2Shown) showLevel2Splash();
  }, 150);
  // Wrap the begin handler so that when the splash is showing the level-2
  // copy, a tap restarts level 1 from scratch instead of just hiding the
  // overlay over a finished game.
  overlay.addEventListener('click', () => {
    if (level2Shown) {
      resetSplashCopy();
      game.reset();
      game.start();
    }
  });
  overlay.addEventListener('touchstart', () => {
    if (level2Shown) {
      resetSplashCopy();
      game.reset();
      game.start();
    }
  }, { passive: true });

  // ── dev mode (URL ?dev=1) ──
  // Adds body.dev so dev-only UI (SKIP button) becomes visible. The `]`
  // keyboard shortcut works regardless — this is a LAN-only dev box so
  // discoverability isn't a concern.
  if (new URLSearchParams(location.search).get('dev') === '1') {
    document.body.classList.add('dev');
    // Dev mode also stashes the live Game instance on window so the bots
    // in bots/*.js can introspect/poke state via page.evaluate. Never set
    // unless ?dev=1 — we don't want it on real visitors.
    window.__game = game;
  }
  const wireDevBtn = (id, fn) => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = (ev) => { ev.preventDefault(); fn(); };
    el.addEventListener('click', handler);
    el.addEventListener('touchstart', handler, { passive: false });
  };
  wireDevBtn('btn-skip', () => game.debugSkipToEnd());
  wireDevBtn('btn-solo', () => game.debugSkipToSolo());

  // input wiring
  window.addEventListener('keydown', (ev) => game.onKey(ev, true));
  window.addEventListener('keyup',   (ev) => game.onKey(ev, false));
  // touch / click to start (and to nudge AI demo to begin)
  const begin = () => {
    overlay.classList.add('hidden');
    if (!game.started) game.start();
  };
  overlay.addEventListener('click', begin);
  overlay.addEventListener('touchstart', begin, { passive: true });

  // ── phone touch controls — discrete buttons with hold-to-repeat ──
  const isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  if (isTouch) document.getElementById('touch').classList.add('show');
  // each button: fire action() once on touchstart, then every 60ms while held
  const bindBtn = (id, action) => {
    const el = document.getElementById(id);
    if (!el) return;
    let timer = null;
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    el.addEventListener('touchstart', (ev) => {
      ev.preventDefault();
      action();
      stop();
      timer = setInterval(action, 75);
    }, { passive: false });
    el.addEventListener('touchend',    stop, { passive: true });
    el.addEventListener('touchcancel', stop, { passive: true });
    // also bind click for desktop debugging
    el.addEventListener('click', (ev) => { ev.preventDefault(); action(); });
  };
  bindBtn('dpad-up',    () => game.shiftHeadY(-1));
  bindBtn('dpad-down',  () => game.shiftHeadY(+1));
  bindBtn('dpad-left',  () => game.shiftHead(-1));
  bindBtn('dpad-right', () => game.shiftHead(+1));
  // single-tap buttons
  const tapBtn = (id, action) => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = (ev) => { ev.preventDefault(); action(); };
    el.addEventListener('touchstart', handler, { passive: false });
    el.addEventListener('click', handler);
  };
  tapBtn('btn-pause',   () => {
    if (!game.started) return;
    game.paused = !game.paused;
    game.applyPause();
  });
  tapBtn('btn-mode', () => game.cycleDifficulty());
  // initial label sync
  game.setDifficulty(game.difficulty);
  tapBtn('btn-restart', () => { game.reset(); game.start(); });

  // also: tapping the canvas itself triggers fire (in addition to FIRE button)
  canvas.addEventListener('touchstart', (ev) => {
    if (!game.started || game.paused || game.gameOver) return;
    // only act on touches that DIDN'T hit a button
    if (ev.target !== canvas) return;
    if (game.manualCooldown <= 0) {
      game.fireBullet();
      game.manualCooldown = 0.08;
    }
    ev.preventDefault();
  }, { passive: false });

  // start render loop now (it will idle on title screen)
  game.lastTime = performance.now();
  requestAnimationFrame((t) => game.loop(t));
})();

})();
