// Wires the simulation, the globe and the side panel together.

import { makeZip, readZip, isZip } from './zip.js';
import { generateWorld, TERRAIN_NAMES, FOOD_MAX, ORE_MAX, FISH_MAX, T } from './world.js';
import { Simulation, DEFAULT_PARAMS, STATE_NAMES, STATE, FOOD, FISH, ORE, ROAD, ROAD_TO, YEAR, AGE_BANDS, SKILL_NAMES, skillName, skillLevel, practiceText, SEASONS, yearLabel, dayOfYear } from './sim.js';
import { Globe } from './globe.js';
import { hashSeed } from './rng.js';
import { LEVEL_NAMES, levelName, levelOf, shapeSvg } from './shapes.js';

const TICKS_PER_SEC = 2; // at 1x; a year is 480 ticks, so 4 minutes at 1x
const MAX_TICKS_PER_FRAME = 60;
const SIM_BUDGET_MS = 9; // simulation time allowed per frame, so drawing stays smooth

const SLIDERS = [
  { group: 'creature', key: 'birthRate', label: 'Birth rate', min: 0, max: 3, step: 0.1, fmt: (v) => v.toFixed(1) + '×', help: 'How eagerly well-fed settlements have young.' },
  { group: 'creature', key: 'metabolism', label: 'Hunger', min: 0.3, max: 3, step: 0.1, fmt: (v) => v.toFixed(1) + '×', help: 'How fast creatures get hungry.' },
  { group: 'creature', key: 'lifespan', label: 'Lifespan', min: 0.3, max: 3, step: 0.1, fmt: (v) => (v * 7).toFixed(0) + ' yrs avg', help: 'Applies to creatures born from now on.' },
  { group: 'creature', key: 'speed', label: 'Walking speed', min: 0.3, max: 3, step: 0.1, fmt: (v) => v.toFixed(1) + '×' },
  { group: 'creature', key: 'carry', label: 'Carry capacity', min: 1, max: 12, step: 1, fmt: (v) => v + ' units', help: 'How much one trip can bring home.' },
  { group: 'creature', key: 'vision', label: 'Forage range', min: 4, max: 30, step: 1, fmt: (v) => v + ' tiles', help: 'How far they will search for resources.' },
  { group: 'creature', key: 'migration', label: 'Wanderlust', min: 0, max: 3, step: 0.1, fmt: (v) => (v === 0 ? 'never leave' : v.toFixed(1) + '×'), help: 'Willingness to leave and found new settlements.' },
  { group: 'creature', key: 'trade', label: 'Trade', min: 0, max: 2, step: 0.1, fmt: (v) => (v === 0 ? 'none' : v.toFixed(1) + '×'), help: 'How often settlements with food to spare send caravans to hungry neighbours.' },
  { group: 'creature', key: 'roads', label: 'Road building', min: 0, max: 2, step: 0.1, fmt: (v) => (v === 0 ? 'none' : v.toFixed(1) + '×'), help: 'How eagerly people with food to spare clear roads where many feet go.' },
  { group: 'planet', key: 'regrowth', label: 'Resource regrowth', min: 0, max: 4, step: 0.1, fmt: (v) => v.toFixed(1) + '×', help: 'How fast food and ore come back after harvest.' },
  { group: 'planet', key: 'seasons', label: 'Season strength', min: 0, max: 1, step: 0.05, fmt: (v) => Math.round(v * 100) + '%', help: 'Growth swings between summer and winter.' },
  { group: 'planet', key: 'climate', label: 'Climate harshness', min: 0, max: 2, step: 0.1, fmt: (v) => (v === 0 ? 'off' : v.toFixed(1) + '×'), help: 'Cold poles and a hot equator slow everyone down. Cold makes them hungrier; heat spoils food and dries the land.' },
  { group: 'planet', key: 'seaLevel', label: 'Sea level', min: 0.05, max: 0.65, step: 0.01, fmt: (v) => Math.round(v * 100) + '% water', help: 'Rising seas flood coastal settlements.' },
  { group: 'planet', key: 'abundance', label: 'Resource abundance', min: 0.3, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) + '×', help: 'Takes effect on the next New planet.' },
  { group: 'planet', key: 'wilds', label: 'Wilds danger', min: 0, max: 3, step: 0.1, fmt: (v) => (v === 0 ? 'safe' : (v * 0.05).toFixed(2) + '%/day'), help: 'Daily chance of being lost when away from roads and home.' },
];

const TOOLS = {
  inspect: { radius: 0 },
  seed: { radius: 1.5, color: 'rgba(160,255,160,0.9)' },
  bloom: { radius: 3, color: 'rgba(120,230,110,0.9)' },
  meteor: { radius: 2, color: 'rgba(255,120,80,0.95)' },
};

const $ = (id) => document.getElementById(id);

const state = {
  params: { ...DEFAULT_PARAMS },
  seed: 0,
  world: null,
  sim: null,
  running: true,
  speed: 1,
  tool: 'inspect',
  selected: null, // { kind: 'cluster', cl } | { kind: 'tile', x, y }
  overlay: 'resources',
  cursor: null,
  effects: [],
  lastOverlayTick: -1,
  lastOverlayVersion: -1,
  lastOverlayTime: 0,
};

const globe = new Globe($('globeBase'), $('globeOverlay'));

// ---------- planet creation ----------

function newPlanet(seedText) {
  const seed = hashSeed(seedText);
  $('loading').classList.add('show');
  // Let the "Forming planet" message paint before the heavy work.
  setTimeout(() => {
    state.seed = seed;
    state.world = generateWorld(seed, { seaLevel: state.params.seaLevel, abundance: state.params.abundance });
    state.sim = new Simulation(state.world, state.params, seed);
    state.sim.seedInitial(3);
    state.selected = null;
    state.effects = [];
    state.lastOverlayTick = -1;
    globe.setWorld(state.world);
    showSeed(seedText);
    showName(pendingName || randomPlanetName());
    pendingName = null;
    setTimeout(autosave, 0); // save at once, so an early reload keeps this planet
    $('loading').classList.remove('show');
    refreshPanel(true);
  }, 30);
}

// ---------- sliders ----------

// Spin speed lives with Auto-rotate in the globe's view bar.
function showSpin() {
  $('spinSpeed').value = state.params.spin;
  $('spinVal').textContent = state.params.spin.toFixed(1) + '×';
}

// Auto-rotate on or off is remembered in this browser across refreshes.
const SPIN_KEY = 'sparkfolk-autospin';
function setAutoSpin(on) {
  $('autoSpin').checked = on;
  rememberAutoSpin();
}
function rememberAutoSpin() {
  try {
    localStorage.setItem(SPIN_KEY, $('autoSpin').checked ? '1' : '0');
  } catch {
    // Storage can be blocked; it just won't be remembered.
  }
}

function wireSpin() {
  try {
    const saved = localStorage.getItem(SPIN_KEY);
    if (saved !== null) $('autoSpin').checked = saved === '1';
  } catch {
    // Storage can be blocked; keep the default.
  }
  $('autoSpin').addEventListener('change', rememberAutoSpin);
  $('spinSpeed').addEventListener('input', (e) => {
    state.params.spin = Number(e.target.value);
    showSpin();
  });
  showSpin();
}

function buildSliders() {
  for (const s of SLIDERS) {
    const wrap = document.createElement('div');
    wrap.className = 'slider';
    wrap.innerHTML = `<div class="row"><label for="sl-${s.key}">${s.label}</label><span class="val"></span></div>
      <input type="range" id="sl-${s.key}" min="${s.min}" max="${s.max}" step="${s.step}">
      ${s.help ? `<div class="help">${s.help}</div>` : ''}`;
    const input = wrap.querySelector('input');
    const val = wrap.querySelector('.val');
    s.input = input;
    s.show = () => {
      input.value = state.params[s.key];
      val.textContent = s.fmt(state.params[s.key]);
    };
    input.addEventListener('input', () => {
      state.params[s.key] = Number(input.value);
      val.textContent = s.fmt(state.params[s.key]);
      if (s.key === 'seaLevel') scheduleSeaLevel();
    });
    s.show();
    $(s.group === 'creature' ? 'creatureSliders' : 'planetSliders').appendChild(wrap);
  }
  document.querySelectorAll('[data-reset]').forEach((b) =>
    b.addEventListener('click', () => {
      for (const s of SLIDERS) {
        if (s.group !== b.dataset.reset) continue;
        state.params[s.key] = DEFAULT_PARAMS[s.key];
        s.show();
        if (s.key === 'seaLevel') scheduleSeaLevel();
      }
    }),
  );
}

let seaTimer = 0;
function scheduleSeaLevel() {
  clearTimeout(seaTimer);
  seaTimer = setTimeout(() => {
    if (!state.sim || state.world.sea === state.params.seaLevel) return;
    state.sim.setSeaLevel(state.params.seaLevel);
  }, 150);
}

// ---------- controls ----------

function setRunning(r) {
  state.running = r;
  $('playBtn').textContent = r ? 'Pause' : 'Play';
}

function setSpeed(v) {
  state.speed = v;
  document.querySelectorAll('#speedSeg button').forEach((x) => x.classList.toggle('on', Number(x.dataset.speed) === v));
}

function setTool(t) {
  state.tool = t;
  document.querySelectorAll('#toolbar button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  $('globeOverlay').classList.toggle('tool', t !== 'inspect');
}

function toast(msg, ok = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('ok', ok);
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2200);
}

function wireControls() {
  $('playBtn').addEventListener('click', () => setRunning(!state.running));
  document.querySelectorAll('#speedSeg button').forEach((b) =>
    b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))),
  );
  wireTribeDialog();
  // New planet asks first, in a popup with a name, the seed and dice to roll them.
  const newDlg = $('newDialog');
  $('newBtn').addEventListener('click', () => {
    $('newName').value = randomPlanetName();
    $('newSeed').value = randomSeedText();
    newDlg.showModal();
    $('newName').select();
  });
  $('nameRollBtn').addEventListener('click', () => {
    $('newName').value = randomPlanetName();
    $('newName').focus();
  });
  $('rollBtn').addEventListener('click', () => {
    $('newSeed').value = randomSeedText();
    $('newSeed').focus();
  });
  $('newCancel').addEventListener('click', () => newDlg.close());
  $('newForm').addEventListener('submit', (e) => {
    e.preventDefault();
    newDlg.close();
    pendingName = $('newName').value.trim() || randomPlanetName();
    newPlanet($('newSeed').value.trim() || randomSeedText());
  });
  document.querySelectorAll('#toolbar button').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('overlaySel').addEventListener('change', (e) => {
    state.overlay = e.target.value;
    state.lastOverlayTick = -1;
  });
  $('clearRoads').addEventListener('click', () => {
    if (!state.sim) return;
    state.sim.clearRoads();
    state.lastOverlayTick = -1;
    toast('All roads removed.', true);
    refreshPanel(true);
  });
  $('resetView').addEventListener('click', () => {
    globe.anim = null;
    globe.zoom = 1;
    globe.setView(0.32);
    globe.spinVel = 0;
    globe.tiltVel = 0;
    globe.dirty = true;
  });

  const help = $('helpDialog');
  $('helpBtn').addEventListener('click', () => help.showModal());
  // Clicking the dimmed backdrop closes the help.
  help.addEventListener('click', (e) => {
    if (e.target === help) help.close();
  });
  // Show the help automatically on a first visit.
  try {
    if (!localStorage.getItem('sparkfolk-help-seen') && !localStorage.getItem('rpc-help-seen')) {
      localStorage.setItem('sparkfolk-help-seen', '1');
      help.showModal();
    }
  } catch {
    // Storage can be blocked; just skip the auto-open.
  }

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type === 'text') return;
    if ($('newDialog').open || $('tribeDialog').open) return;
    if (e.key === '?' || e.key === 'h') {
      if (help.open) help.close();
      else help.showModal();
      return;
    }
    if (help.open || $('newDialog').open) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setRunning(!state.running);
    } else if (e.key >= '1' && e.key <= '4') {
      setTool(['inspect', 'seed', 'bloom', 'meteor'][Number(e.key) - 1]);
    } else if (e.key === '+' || e.key === '=') globe.setZoom(globe.zoom * 1.2);
    else if (e.key === '-') globe.setZoom(globe.zoom / 1.2);
  });

  window.addEventListener('resize', () => globe.resize());
}

// The current planet's seed and name, shown in the top bar.
function showSeed(text) {
  state.seedText = text;
  $('seedShow').textContent = text;
}

function showName(name) {
  state.planetName = name || '';
  $('planetShow').textContent = state.planetName ? `🪐 ${state.planetName}` : '';
  document.title = state.planetName ? `${state.planetName} — Sparkfolk` : 'Sparkfolk — a planet population simulator';
}

let pendingName = null; // the name chosen in the New planet popup

const PLANET_A = ['Ver', 'Ost', 'Kal', 'Mir', 'Tor', 'Zan', 'Eld', 'Qua', 'Run', 'Sil', 'Bry', 'Ix', 'Ul', 'Dra', 'Nem', 'Ora'];
const PLANET_B = ['ana', 'ion', 'ara', 'eth', 'is', 'onia', 'ux', 'ora', 'yn', 'ella', 'os', 'ith', 'une', 'ax', 'ea', 'ar'];
function randomPlanetName() {
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  return pick(PLANET_A) + pick(PLANET_B);
}

function randomSeedText() {
  return String(Math.floor(Math.random() * 1e6));
}

// ---------- globe interaction (drag, zoom, click) ----------

function wirePointer() {
  const el = $('globeOverlay');
  const pointers = new Map();
  let drag = null;
  let pinch = null;

  const local = (e) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      drag = { sx: p.x, sy: p.y, lx: p.x, ly: p.y, lt: performance.now(), moved: false, vx: 0, vy: 0 };
      globe.anim = null;
      globe.spinVel = 0;
      globe.tiltVel = 0;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: globe.zoom };
      if (drag) drag.moved = true;
    }
  });

  el.addEventListener('pointermove', (e) => {
    const p = local(e);
    state.cursor = { x: p.x, y: p.y };
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, p);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      globe.setZoom(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) > 4) {
      drag.moved = true;
      state.follow = null;
      el.classList.add('dragging');
    }
    if (drag.moved) {
      const R = globe.radius;
      const dx = p.x - drag.lx;
      const dy = p.y - drag.ly;
      // Trackball: the globe rolls the way the pointer moves, so it can go
      // straight over a pole.
      globe.turn(dx / R, dy / R);
      const now = performance.now();
      const dt = Math.max(1, now - drag.lt) / 1000;
      drag.vx = 0.7 * drag.vx + 0.3 * (dx / R / dt);
      drag.vy = 0.7 * drag.vy + 0.3 * (dy / R / dt);
      drag.lt = now;
    }
    drag.lx = p.x;
    drag.ly = p.y;
  });

  const end = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0 && drag) {
      el.classList.remove('dragging');
      if (!drag.moved && e.type === 'pointerup') handleClick(drag.sx, drag.sy);
      else if (performance.now() - drag.lt < 80) {
        globe.spinVel = drag.vx;
        globe.tiltVel = drag.vy;
      }
      drag = null;
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('pointerleave', () => {
    if (!pointers.size) state.cursor = null;
  });
  el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      globe.setZoom(globe.zoom * Math.exp(-e.deltaY * 0.0015));
    },
    { passive: false },
  );

  globe.isDragging = () => !!(drag && drag.moved) || !!pinch;
}

function handleClick(sx, sy) {
  const t = globe.pick(sx, sy);
  if (!t || !state.sim) return;
  const sim = state.sim;
  if (state.tool === 'inspect') {
    // A settlement circle first, then a creature dot, then the land itself.
    const hitCl = globe.hitCluster(sim, sx, sy);
    const hitC = hitCl ? null : globe.hitCreature(sim, sx, sy);
    if (hitCl || hitC) {
      state.selected = hitCl ? { kind: 'cluster', cl: hitCl } : { kind: 'creature', c: hitC };
      if (state.follow && state.follow !== hitC) state.follow = null;
      refreshPanel(true);
      return;
    }
    let best = null;
    let bd = 2.5;
    for (const cl of sim.clusters) {
      if (!cl.alive) continue;
      const d = sim.gridDist(t.x, t.y, cl.x, cl.y);
      if (d < bd) {
        bd = d;
        best = cl;
      }
    }
    state.selected = best ? { kind: 'cluster', cl: best } : { kind: 'tile', x: t.x, y: t.y };
    refreshPanel(true);
    return;
  }
  let err = null;
  if (state.tool === 'seed') {
    // Ask for the tribe's name first (the game suggests one).
    err = sim.seedProblem(t.x, t.y);
    if (!err) {
      askTribeName(t);
      return;
    }
  } else if (state.tool === 'bloom') err = sim.toolBloom(t.x, t.y);
  else if (state.tool === 'meteor') err = sim.toolMeteor(t.x, t.y);
  if (err) {
    toast(err);
    return;
  }
  state.effects.push({ x: t.x + 0.5, y: t.y + 0.5, t: 0, kind: state.tool });
  state.lastOverlayTick = -1;
  refreshPanel(true);
}

// The Seed tool's popup: name the tribe, then they land.
let tribeSpot = null;
function askTribeName(t) {
  tribeSpot = t;
  $('tribeName').value = state.sim.suggestName();
  $('tribeDialog').showModal();
  $('tribeName').select();
}

function wireTribeDialog() {
  const dlg = $('tribeDialog');
  $('tribeRollBtn').addEventListener('click', () => {
    $('tribeName').value = state.sim.suggestName();
    $('tribeName').focus();
  });
  $('tribeCancel').addEventListener('click', () => dlg.close());
  $('tribeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    dlg.close();
    const t = tribeSpot;
    tribeSpot = null;
    if (!t) return;
    const name = $('tribeName').value.trim().slice(0, 30) || state.sim.suggestName();
    const err = state.sim.toolSeed(t.x, t.y, name);
    if (err) {
      toast(err);
      return;
    }
    state.effects.push({ x: t.x + 0.5, y: t.y + 0.5, t: 0, kind: 'seed' });
    state.lastOverlayTick = -1;
    refreshPanel(true);
  });
}

// ---------- saving and loading ----------
// The game autosaves to this browser every few seconds and resumes on reload.
// Save/Load also write and read a file you can keep or share.

const SAVE_KEY = 'sparkfolk-save-v1';
const OLD_SAVE_KEY = 'rpc-save-v1'; // from when the app was called Red Planet Colonies
const APP_IDS = ['sparkfolk', 'red-planet-colonies'];
const AUTOSAVE_MS = 10000;
let saving = false;
let warnedQuota = false;

function gameSnapshot() {
  return {
    app: 'sparkfolk',
    v: 1,
    seedText: state.seedText,
    planetName: state.planetName,
    params: state.params,
    speed: state.speed,
    overlay: state.overlay,
    view: { rot: globe.rot, m: globe.M.slice(), zoom: globe.zoom },
    chartRange: Number($('chartRange').value),
    sim: state.sim.serialize(),
  };
}

async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipToText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function autosave() {
  if (!state.sim || saving || $('loading').classList.contains('show')) return;
  saving = true;
  try {
    const bytes = await gzip(JSON.stringify(gameSnapshot()));
    localStorage.setItem(SAVE_KEY, bytesToBase64(bytes));
    localStorage.removeItem(OLD_SAVE_KEY);
  } catch (err) {
    if (!warnedQuota) {
      warnedQuota = true;
      toast('Could not autosave in this browser: ' + err.message);
    }
  } finally {
    saving = false;
  }
}

async function saveToFile() {
  if (!state.sim) return;
  // A .zip holding one .json file with the whole game.
  const year = Math.floor(state.sim.tick / YEAR) + 1;
  const base = `sparkfolk-${(state.planetName || state.seedText || 'planet').replace(/[^\w-]+/g, '_')}-year${year}`;
  const json = new TextEncoder().encode(JSON.stringify(gameSnapshot(), null, 2)); // readable: 2-space indents
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await makeZip(base + '.json', json));
  a.download = base + '.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Game saved to a file.', true);
}

async function loadFromFile(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // A .zip (saves now), a gzipped .sparkfolk (older saves), or plain JSON.
    const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const text = isZip(bytes)
      ? new TextDecoder().decode(await readZip(bytes))
      : isGzip
        ? await gunzipToText(bytes)
        : new TextDecoder().decode(bytes);
    await loadGame(JSON.parse(text));
    toast('Game loaded.', true);
  } catch (err) {
    toast("That file isn't a saved game this app can read.");
    console.error(err);
  }
}

function loadGame(snap) {
  if (!snap || !APP_IDS.includes(snap.app) || !snap.sim) throw new Error('not a save');
  $('loading').classList.add('show');
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        // Keep defaults for any slider added since the game was saved.
        Object.assign(state.params, DEFAULT_PARAMS, snap.params);
        for (const sl of SLIDERS) sl.show();
        showSpin();
        state.sim = Simulation.restore(snap.sim, state.params, generateWorld);
        state.world = state.sim.world;
        state.seed = state.world.seed;
        state.selected = null;
        state.effects = [];
        state.lastOverlayTick = -1;
        globe.setWorld(state.world);
        if (snap.view) {
          if (Array.isArray(snap.view.m) && snap.view.m.length === 9) {
            globe.rot = snap.view.rot;
            globe.M = snap.view.m.slice();
            globe.tiltDirty = true;
          } else {
            globe.setView(snap.view.tilt ?? 0.32, snap.view.rot); // older saves
          }
          globe.zoom = snap.view.zoom;
          globe.anim = null;
          globe.dirty = true;
        }
        if (snap.chartRange !== undefined) setChartRange(snap.chartRange);
        if (snap.overlay) {
          state.overlay = snap.overlay;
          $('overlaySel').value = snap.overlay;
        }
        if (snap.speed) setSpeed(snap.speed);
        const seedText = snap.seedText || String(state.seed);
        showSeed(seedText);
        showName(snap.planetName || '');
        refreshPanel(true);
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        $('loading').classList.remove('show');
      }
    }, 30);
  });
}

async function readAutosave() {
  try {
    const b64 = localStorage.getItem(SAVE_KEY) || localStorage.getItem(OLD_SAVE_KEY);
    if (!b64) return null;
    return JSON.parse(await gunzipToText(base64ToBytes(b64)));
  } catch {
    return null;
  }
}

function wireSaving() {
  $('saveBtn').addEventListener('click', saveToFile);
  $('loadBtn').addEventListener('click', () => $('loadInput').click());
  $('loadInput').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) loadFromFile(f);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') autosave();
  }, AUTOSAVE_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') autosave();
  });
}

// ---------- main loop ----------

let last = performance.now();
let panelTimer = 0;
let tickAcc = 0;

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const sim = state.sim;
  if (sim) {
    if (state.running) {
      tickAcc += dt * TICKS_PER_SEC * state.speed;
      let n = 0;
      const t0 = performance.now();
      while (tickAcc >= 1 && n < MAX_TICKS_PER_FRAME) {
        sim.step();
        tickAcc -= 1;
        n++;
        if (performance.now() - t0 > SIM_BUDGET_MS) break;
      }
      if (tickAcc > 2) tickAcc = 0; // can't keep up; run slower instead of stuttering
    }
    followCreature(dt);
    globe.update(dt, $('autoSpin').checked && !state.follow, state.params.spin, globe.isDragging());

    // Refresh the resource/territory tint at most ~4 times a second.
    if (
      state.lastOverlayTick < 0 ||
      sim.version !== state.lastOverlayVersion ||
      (sim.tick !== state.lastOverlayTick && now - state.lastOverlayTime > 250)
    ) {
      globe.updateOverlay(sim, state.overlay);
      state.lastOverlayTick = sim.tick;
      state.lastOverlayVersion = sim.version;
      state.lastOverlayTime = now;
    }

    // Parties in the sim become fireworks on screen.
    for (const pt of sim.parties.splice(0)) {
      state.effects.push({ x: pt.x, y: pt.y, t: 0, kind: 'party', life: 2.6, seed: pt.seed });
    }
    // Fireworks keep pace with the game: 2.6 s at 1x, quicker when sped up
    // (never shorter than about half a second, so they still show).
    for (const fx of state.effects) fx.t += fx.kind === 'party' ? dt * Math.min(state.speed, 5) : dt;
    state.effects = state.effects.filter((fx) => fx.t < (fx.life || 1.2));

    updateHoverCursor();
    const tool = TOOLS[state.tool];
    globe.render(sim, {
      blend: state.running ? Math.min(1, tickAcc) : 1, // smooth motion between ticks
      overlay: state.overlay,
      names: $('showNames').checked,
      selectedCluster: state.selected && state.selected.kind === 'cluster' ? state.selected.cl : null,
      selectedCreature: state.selected && state.selected.kind === 'creature' ? state.selected.c : null,
      cursor: state.cursor && tool.radius ? { ...state.cursor, radius: tool.radius, color: tool.color } : null,
    });
    drawEffects();

    panelTimer += dt;
    if (panelTimer > 0.25) {
      panelTimer = 0;
      refreshPanel(false);
    }
  }
  requestAnimationFrame(frame);
}

function drawEffects() {
  if (!state.effects.length) return;
  const ctx = globe.octx;
  const p = { x: 0, y: 0, w: 0 };
  const pxPerTile = (Math.PI * 2 * globe.radius) / state.world.W;
  for (const fx of state.effects) {
    globe.project(fx.x, fx.y, p);
    if (p.w < 0.05) continue;
    if (fx.kind === 'party') {
      drawFireworks(ctx, p.x, p.y, fx.t, fx.seed, Math.max(1, Math.min(1.8, Math.sqrt(globe.zoom))));
      continue;
    }
    const k = fx.t / 1.2;
    const color = fx.kind === 'meteor' ? '255,150,80' : fx.kind === 'bloom' ? '140,255,120' : '255,255,255';
    if (fx.kind === 'meteor' && k < 0.25) {
      ctx.fillStyle = `rgba(255,230,180,${0.9 * (1 - k / 0.25)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pxPerTile * 1.5 * (0.5 + k * 3), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = `rgba(${color},${1 - k})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const reach = (TOOLS[fx.kind] && TOOLS[fx.kind].radius) || 4;
    ctx.arc(p.x, p.y, pxPerTile * (1 + k * reach * 1.7), 0, Math.PI * 2);
    ctx.stroke();
  }
}

// A little fireworks show over a settlement: a few rockets rise, burst into
// coloured sparks that fall and fade. t is seconds since it started.
function drawFireworks(ctx, x, y, t, seed, scale) {
  let r = (seed * 2654435761) >>> 0;
  const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  const rockets = 3 + Math.floor(rnd() * 2);
  ctx.save();
  for (let k = 0; k < rockets; k++) {
    const start = k * 0.45 + rnd() * 0.2;
    const hue = Math.floor(rnd() * 360);
    const bx = x + (rnd() - 0.5) * 40 * scale;
    const by = y - (34 + rnd() * 22) * scale;
    const sparks = 12 + Math.floor(rnd() * 6);
    const lt = t - start;
    if (lt < 0) continue;
    if (lt < 0.35) {
      // rising trail
      const f = lt / 0.35;
      const rx = x + (bx - x) * f;
      const ry = y + (by - y) * f;
      ctx.fillStyle = 'rgba(255,240,200,0.9)';
      ctx.beginPath();
      ctx.arc(rx, ry, 1.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    const bt = lt - 0.35; // seconds since the burst
    if (bt > 1.3) continue;
    const fade = 1 - bt / 1.3;
    if (bt < 0.12) {
      ctx.globalCompositeOperation = 'lighter'; // a bright flash as it bursts
      ctx.fillStyle = `hsla(${hue},100%,70%,${0.8 * (1 - bt / 0.12)})`;
      ctx.beginPath();
      ctx.arc(bx, by, 10 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    for (let s = 0; s < sparks; s++) {
      const a = (s / sparks) * Math.PI * 2 + k;
      const speed = (28 + (s % 3) * 6) * scale;
      const d = speed * (1 - Math.exp(-bt * 3));
      const sx = bx + Math.cos(a) * d;
      const sy = by + Math.sin(a) * d + 14 * scale * bt * bt; // a little gravity
      ctx.fillStyle = `hsla(${(hue + s * 9) % 360},100%,${55 + 12 * fade}%,${Math.min(1, fade * 1.4)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, (1.4 + 1.4 * fade) * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

// ---------- side panel ----------


function fmt(n) {
  n = Math.floor(n);
  return n >= 10000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function refreshPanel(force) {
  const sim = state.sim;
  if (!sim) return;
  const alive = sim.clusters.filter((c) => c.alive);
  const migrating = sim.creatures.filter((c) => c.alive && c.state === 4).length;
  let food = 0;
  for (const cl of alive) food += cl.food;
  const year = Math.floor(sim.tick / YEAR) + 1;
  const season = SEASONS[Math.floor(((sim.tick % YEAR) / YEAR) * 4)];

  const day = dayOfYear(sim.tick);
  $('clockMain').textContent = `${yearLabel(year)} · Day ${day}`;
  $('clockSub').textContent = `${season} in the north · day ${((day - 1) % 30) + 1} of 30`;
  drawDial(sim.tick);
  let stored = 0;
  for (const cl of alive) stored += sim.edible(cl);
  const stats = [
    [fmt(sim.creatures.length), 'Population'],
    [fmt(alive.length), 'Settlements'],
    [fmt(sim.stats.births), 'Births'],
    [fmt(sim.stats.deaths), `Deaths · ${fmt(sim.stats.starved)} starved · ${fmt(sim.stats.lost || 0)} lost`],
    [fmt(migrating), 'Migrating'],
    [fmt(stored), 'Food stored'],
  ];
  const statsEl = $('stats');
  statsEl.replaceChildren(
    ...stats.map(([v, l]) => {
      const d = el('div', 'stat');
      d.append(el('div', 'v', v), el('div', 'l', l));
      return d;
    }),
  );

  drawChart(sim);
  renderInspector(sim);

  // Settlement list: every settlement, biggest first, under a count of each size.
  // Only rebuilt when a name, size or colour actually changed.
  const list = $('clusterList');
  const top = alive.slice().sort((a, b) => b.pop - a.pop);
  const sig = top.map((cl) => `${cl.id}:${cl.pop}`).join(',');
  if (sig !== list.dataset.sig) {
    list.dataset.sig = sig;
    const counts = [0, 0, 0, 0];
    for (const cl of top) counts[levelOf(cl.pop)]++;
    const plural = ['Camps', 'Villages', 'Towns', 'Cities'];
    $('clusterCounts').innerHTML = [3, 2, 1, 0]
      .map((i) => `<span>${shapeSvg(i, '#d9c8bd', 11)}<b>${counts[i]}</b> ${counts[i] === 1 ? LEVEL_NAMES[i] : plural[i]}</span>`)
      .join('');
    list.replaceChildren(
      ...top.map((cl) => {
        const li = el('li');
        const dot = el('span', 'dot');
        dot.innerHTML = shapeSvg(levelOf(cl.pop), cl.color, 12);
        li.append(dot, el('span', '', cl.name), el('span', 'lvl', levelName(cl.pop)), el('span', 'pop', String(cl.pop)));
        li.addEventListener('click', () => selectCluster(cl));
        return li;
      }),
    );
    if (!top.length) list.replaceChildren(el('li', 'muted', 'No one is left. Drop a tribe with the 👣 tool.'));
  }

  // Chronicle
  const logVisible = !$('viewLog').hidden;
  if (logVisible && (force || sim.events.length !== refreshPanel.lastEvents || sim.events[0] !== refreshPanel.firstEvent)) {
    $('logCount').textContent = `${sim.events.length} events, newest first`;
    refreshPanel.lastEvents = sim.events.length;
    refreshPanel.firstEvent = sim.events[0];
    $('log').replaceChildren(
      ...sim.events.map((ev) => {
        const li = el('li');
        li.append(el('span', 't', sim.timeLabel(ev.t)), el('span', ev.kind, ev.msg));
        return li;
      }),
    );
  }
}

// A year dial: four season quarters, with a hand at today's date.
const SEASON_COLORS = ['#7fd36b', '#f4c84a', '#e0814a', '#8fc4ff'];
function drawDial(tick) {
  const c = $('dial');
  const dpr = window.devicePixelRatio || 1;
  const size = 40;
  if (c.width !== size * dpr) {
    c.width = size * dpr;
    c.height = size * dpr;
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const r = size / 2 - 3;
  const start = -Math.PI / 2; // spring begins at the top
  for (let q = 0; q < 4; q++) {
    ctx.beginPath();
    ctx.arc(cx, cx, r, start + (q * Math.PI) / 2 + 0.06, start + ((q + 1) * Math.PI) / 2 - 0.06);
    ctx.strokeStyle = SEASON_COLORS[q];
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  const frac = (tick % YEAR) / YEAR;
  const a = start + frac * Math.PI * 2;
  ctx.beginPath();
  ctx.moveTo(cx, cx);
  ctx.lineTo(cx + Math.cos(a) * (r - 4), cx + Math.sin(a) * (r - 4));
  ctx.strokeStyle = '#f1e6df';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cx, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = '#f1e6df';
  ctx.fill();
}

// Pointing-hand cursor over a creature or settlement you could click.
let hoverFrame = 0;
function updateHoverCursor() {
  const el = $('globeOverlay');
  if (++hoverFrame % 3) return; // checking every few frames is plenty
  const over =
    state.tool === 'inspect' &&
    state.cursor &&
    !globe.isDragging() &&
    !!(globe.hitCluster(state.sim, state.cursor.x, state.cursor.y) || globe.hitCreature(state.sim, state.cursor.x, state.cursor.y));
  el.classList.toggle('over-thing', over);
}

// Keep the followed creature in the middle of the view.
function followCreature(dt) {
  const c = state.follow;
  if (!c) return;
  if (!c.alive) {
    state.follow = null;
    return;
  }
  if (globe.anim || globe.isDragging()) return;
  const W = state.world.W;
  const H = state.world.H;
  const lon = (c.x / W) * Math.PI * 2 - Math.PI;
  const lat = Math.PI / 2 - (c.y / H) * Math.PI;
  globe.easeTo(lat, lon, Math.min(1, dt * 4));
}

function selectCreature(c, follow = false) {
  state.selected = { kind: 'creature', c };
  if (follow) {
    state.follow = c;
    globe.spinVel = 0;
    globe.tiltVel = 0;
    if (globe.zoom < 2) globe.setZoom(2.5);
  }
  refreshPanel(true);
}

function selectCluster(cl) {
  state.follow = null;
  state.selected = { kind: 'cluster', cl };
  const lat = Math.PI / 2 - ((cl.y + 0.5) / state.world.H) * Math.PI;
  const lon = ((cl.x + 0.5) / state.world.W) * Math.PI * 2 - Math.PI;
  globe.flyTo(lat, lon);
  setAutoSpin(false);
  refreshPanel(true);
}

function bar(frac, color) {
  const b = el('div', 'bar');
  const i = el('i');
  i.style.width = Math.max(0, Math.min(100, frac * 100)) + '%';
  i.style.background = color;
  b.append(i);
  return b;
}

function table(rows) {
  const t = el('table');
  for (const [k, v] of rows) {
    const tr = el('tr');
    tr.append(el('td', 'muted', k), el('td', '', v));
    t.append(tr);
  }
  return t;
}

// Age in days and years (120 days a year, 4 simulation steps a day).
function ageText(ticks) {
  const days = Math.max(0, Math.floor(ticks / 4));
  const y = Math.floor(days / 120);
  const d = days % 120;
  const dd = `${d} day${d === 1 ? '' : 's'}`;
  return y ? `${y} year${y === 1 ? '' : 's'}, ${dd}` : dd;
}

function shortAge(ticks) {
  const days = Math.floor(ticks / 4);
  return days >= 120 ? `${Math.floor(days / 120)}y` : `${days}d`;
}

const RES_NAME = { [FOOD]: 'food', [FISH]: 'fish', [ORE]: 'ore' };

function activity(c) {
  const home = c.cluster ? c.cluster.name : 'nowhere';
  const res = RES_NAME[c.jobType] || 'food';
  switch (c.state) {
    case STATE.IDLE:
      return c.order ? `Getting ready to leave ${home}` : `Resting at home in ${home}`;
    case STATE.GOTO:
      if (c.jobType === ROAD) return `Heading out to clear the road to the ${ROAD_TO[c.roadTo] || 'fields'}`;
      return c.jobType === FISH ? 'Heading to the shore to fish' : `Heading out to gather ${res}`;
    case STATE.HARVEST:
      return c.jobType === FISH ? 'Fishing' : c.jobType === ORE ? 'Mining ore' : 'Gathering food';
    case STATE.RETURN:
      return c.carry > 0 ? `Hauling ${c.carry} ${RES_NAME[c.carryType]} home to ${home}` : `Walking home to ${home}`;
    case STATE.MIGRATE:
      if (c.forage > 0) return 'Stopping to find food on the way';
      return c.group && c.group.boat ? 'Migrating by boat with settlers' : 'Migrating with settlers';
    case STATE.WANDER:
      return 'Searching for food';
    case STATE.PLAY:
      return `Playing in ${home} ✨`;
    case STATE.BUILD:
      return `Clearing the road from ${home} to the ${ROAD_TO[c.roadTo] || 'fields'} ⛏`;
    case STATE.TRADE: {
      const tr = c.trade;
      const other = tr && state.sim.clusterById(tr.to);
      const there = other ? other.name : 'a neighbour';
      if (tr && !tr.back && tr.barter > 0) return `Caravan: trading in ${there} 🤝`;
      if (tr && tr.back) return c.carry > 0 ? `Caravan: bringing ${c.carry} ${RES_NAME[c.carryType]} home from ${there}` : `Caravan: walking home from ${there}`;
      return `Caravan: taking ${c.carry} ${RES_NAME[c.carryType]} to ${there} 🎒`;
    }
    default:
      return '';
  }
}

function moraleWord(m) {
  if (m >= 75) return 'Cheerful';
  if (m >= 50) return 'Content';
  if (m >= 25) return 'Glum';
  return 'Miserable';
}

function moraleColor(m) {
  return m >= 50 ? '#ffb27d' : m >= 25 ? '#e0a04a' : '#ff7a6b';
}

function personLabel(c) {
  return `${c.name} of ${c.born}`;
}

function renderCreature(sim, c, box) {
  const title = el('div', 'title');
  const sw = el('span', 'swatch');
  sw.style.background = c.cluster ? c.cluster.color : '#999';
  title.append(sw, el('span', '', personLabel(c)));
  const age = c.alive ? sim.tick - c.bornAt : c.diedAt - c.bornAt;
  const parts = [title];
  if (c.alive) {
    parts.push(el('div', 'doing', activity(c)));
  } else {
    parts.push(el('div', 'doing dead', `Died ${sim.timeLabel(c.diedAt)}, aged ${ageText(age)}`));
  }
  parts.push(
    table([
      ['Age', ageText(age)],
      ['Home', c.cluster ? c.cluster.name + (c.cluster.alive ? '' : ' (gone)') : '—'],
    ]),
  );
  if (c.alive) {
    parts.push(table([['Fullness', `${Math.round(100 - c.hunger)}%`]]), bar((100 - c.hunger) / 100, c.hunger > 75 ? '#ff7a6b' : '#7fd36b'));
    const mood = c.sulk > 0 ? 'Sulking' : moraleWord(c.morale);
    parts.push(table([['Morale', `${mood} (${Math.round(c.morale)})`]]), bar(c.morale / 100, moraleColor(c.morale)));
    if (c.sulk > 0) parts.push(el('div', 'muted', `Sulking: may skip meals for up to ${Math.ceil(c.sulk / 4)} more days.`));
  }
  const d = c.done;
  parts.push(
    el('div', 'subhead', 'Lifetime'),
    table([
      ['Food gathered', fmt(d.food)],
      ['Fish caught', fmt(d.fish)],
      ['Ore mined', fmt(d.ore)],
      ['Road tiles cleared', fmt(d.roads || 0)],
      ['Loads brought home', fmt(d.trips)],
      ['Distance walked', `${fmt(d.dist)} tiles`],
    ]),
  );
  // Skills: practice at each job, best first (only jobs they've done).
  const pr = c.practice || {};
  const skills = Object.keys(SKILL_NAMES)
    .filter((k) => pr[k] > 0)
    .sort((a, b) => pr[b] - pr[a])
    .map((k) => [
      SKILL_NAMES[k],
      `${skillName(pr[k], k)} · ${practiceText(pr[k], k)} · ${skillLevel(pr[k], k).toFixed(2)}×`,
    ]);
  parts.push(
    el('div', 'subhead', 'Skills'),
    skills.length ? table(skills) : el('div', 'muted', 'No practice at any job yet.'),
    el('div', 'subhead', 'Life story'),
  );
  const story = el('ul', 'story');
  for (const s of c.story) {
    const li = el('li');
    li.append(el('span', 't', sim.timeLabel(s.t)), el('span', '', s.text));
    story.append(li);
  }
  if (!c.story.length) story.append(el('li', 'muted', 'Their earlier life was not recorded (from an older save).'));
  parts.push(story);
  const btns = el('div', 'btnrow');
  if (c.alive) {
    const follow = el('button', '', state.follow === c ? 'Stop following' : 'Follow');
    follow.addEventListener('click', () => {
      if (state.follow === c) state.follow = null;
      else selectCreature(c, true);
      refreshPanel(true);
    });
    btns.append(follow);
  }
  if (c.cluster && c.cluster.alive) {
    const home = el('button', '', `Go to ${c.cluster.name}`);
    home.addEventListener('click', () => selectCluster(c.cluster));
    btns.append(home);
  }
  parts.push(btns);
  box.replaceChildren(...parts);
}

function renderResidents(sim, cl) {
  const people = sim.creatures
    .filter((c) => c.alive && c.cluster === cl && c.state !== STATE.MIGRATE)
    .sort((a, b) => a.bornAt - b.bornAt);
  const list = el('ul', 'residents');
  for (const c of people) {
    const li = el('li');
    li.append(el('span', 'rn', c.name), el('span', 'ra', shortAge(sim.tick - c.bornAt)), el('span', 'rd', activity(c)));
    li.title = 'Show ' + personLabel(c);
    li.addEventListener('click', () => selectCreature(c, true)); // show them and follow them
    list.append(li);
  }
  return [el('div', 'subhead', `Residents (${people.length}), oldest first`), list];
}

// A settlement's closest trade partners (by caravans between them).
function tradePartners(cl) {
  const ties = Object.entries(cl.ties || {})
    .map(([id, n]) => [state.sim.clusterById(Number(id)), n])
    .filter(([o]) => o && o.alive)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  if (!ties.length) return [];
  return [['Trade partners', ties.map(([o, n]) => `${o.name} (${n})`).join(', ')]];
}

let lastInspected = null;

function renderInspector(sim) {
  const box = $('inspector');
  const sel = state.selected;
  if (!sel) return;
  box.classList.remove('muted');
  const w = state.world;
  // Something new was picked: bring the inspector back into view at the top.
  const target = sel.c || sel.cl || `${sel.x},${sel.y}`;
  const isNew = target !== lastInspected;
  lastInspected = target;
  if (isNew) document.querySelector('.panel-scroll').scrollTop = 0;
  const oldList = isNew ? null : box.querySelector('.residents, .story');
  const keepScroll = oldList ? oldList.scrollTop : 0;
  const restoreScroll = () => {
    const l = box.querySelector('.residents, .story');
    if (l) l.scrollTop = keepScroll;
  };
  if (sel.kind === 'creature') {
    renderCreature(sim, sel.c, box);
    restoreScroll();
    return;
  }
  if (sel.kind === 'cluster') {
    const cl = sel.cl;
    const title = el('div', 'title');
    const sw = el('span', 'swatch');
    sw.style.background = cl.color;
    sw.style.background = 'none';
    sw.innerHTML = shapeSvg(levelOf(cl.pop), cl.color, 14);
    title.append(sw, el('span', '', cl.name), el('span', 'muted', cl.alive ? levelName(cl.pop) : 'Ruins'));
    const counts = new Array(STATE_NAMES.length).fill(0);
    let inbound = 0;
    let moraleSum = 0;
    let members = 0;
    for (const c of sim.creatures) {
      if (!c.alive) continue;
      if (c.cluster === cl) {
        counts[c.state]++;
        moraleSum += c.morale;
        members++;
      }
    }
    const avgMorale = members ? moraleSum / members : 0;
    for (const g of sim.groups) if (g.origin === cl) inbound += g.remaining;
    const cap = 8 + cl.housing;
    const rows = [
      ['Population', `${cl.pop} / ${cap} homes`],
    ];
    const parts = [
      title,
      table(rows),
      bar(cl.pop / cap, cl.color),
      table([
        ['Food stored', fmt(cl.food)],
        ['Fish stored', fmt(cl.fish)],
        ['Ore stored', fmt(cl.ore)],
        ['Climate', sim.climateName(cl.y)],
        ['Morale', members ? `${moraleWord(avgMorale)} (${Math.round(avgMorale)})` : '—'],
        ['Founded', sim.timeLabel(cl.founded) + (cl.parent ? ` by ${cl.parent}` : '')],
        ['Born here', String(cl.births)],
        ['Peak population', String(cl.peak)],
        ['Road tiles cleared', String(cl.roadsBuilt || 0)],
        ['Caravans sent · received', `${cl.tradeSent || 0} · ${cl.tradeGot || 0}`],
        ...tradePartners(cl),
        ...((cl.roadPlans || []).length
          ? cl.roadPlans.map((pl) => [
              `Road to ${ROAD_TO[pl.type] || 'fields'}`,
              `${sim.planCleared(pl)} of ${pl.route.length} tiles cleared`,
            ])
          : [['Road plans', 'None right now']]),
      ]),
      el('div', 'muted', 'Right now: ' + STATE_NAMES.map((n, i) => (counts[i] ? `${counts[i]} ${n.toLowerCase()}` : null)).filter(Boolean).join(', ')),
    ];
    if (inbound) parts.push(el('div', 'muted', `${inbound} settler${inbound === 1 ? '' : 's'} leaving to found a new home`));
    if (!cl.alive) parts.push(el('div', 'muted', 'This settlement is gone.'));
    else parts.push(...renderResidents(sim, cl));
    box.replaceChildren(...parts);
    restoreScroll();
  } else {
    const i = sel.y * w.W + sel.x;
    const lat = 90 - ((sel.y + 0.5) / w.H) * 180;
    const lon = ((sel.x + 0.5) / w.W) * 360 - 180;
    let here = 0;
    for (const c of sim.creatures) if (c.alive && Math.floor(c.x) === sel.x && Math.floor(c.y) === sel.y) here++;
    let owner = null;
    let od = 12 * 2; // field distances count 2 a step (1 on a road)
    for (const cl of sim.clusters) {
      if (cl.alive && cl.field[i] < od) {
        od = cl.field[i];
        owner = cl;
      }
    }
    const title = el('div', 'title', TERRAIN_NAMES[w.terrain[i]]);
    if (w.terrain[i] === T.WATER) {
      box.replaceChildren(
        title,
        table([
          ['Location', `${Math.abs(lat).toFixed(0)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(0)}°${lon >= 0 ? 'E' : 'W'}`],
          ['Depth', `${Math.round((w.sea - w.tileElev[i]) * 8000)} m`],
          ['Climate', sim.climateName(sel.y)],
          ['Fish', `${w.fish[i].toFixed(1)} / ${w.fishCap[i].toFixed(0)}`],
        ]),
        bar(w.fishCap[i] ? w.fish[i] / FISH_MAX : 0, '#78e1ff'),
        el('div', 'muted', w.fishCap[i] ? 'Creatures fish here from the shore.' : 'Too deep or barren for fish.'),
      );
      return;
    }
    box.replaceChildren(
      title,
      table([
        ['Location', `${Math.abs(lat).toFixed(0)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(0)}°${lon >= 0 ? 'E' : 'W'}`],
        ['Elevation', `${Math.round((w.tileElev[i] - w.sea) * 8000)} m`],
        ['Climate', sim.climateName(sel.y)],
        ['Food', `${w.food[i].toFixed(1)} / ${w.foodCap[i].toFixed(0)}`],
      ]),
      bar(w.foodCap[i] ? w.food[i] / FOOD_MAX : 0, '#60c846'),
      table([['Ore', `${w.ore[i].toFixed(1)} / ${w.oreCap[i].toFixed(0)}`]]),
      bar(w.oreCap[i] ? w.ore[i] / ORE_MAX : 0, '#fad246'),
      table([
        ['Creatures here', String(here)],
        ['Road', w.road[i] > 0 ? (w.road[i] > 0.6 ? 'Yes, in use' : 'Yes, fading') : w.wear[i] >= 3 ? 'No, but well trodden' : 'No'],
        ['Nearest settlement', owner ? `${owner.name} (${Math.round(od / 2)} steps)` : '—'],
      ]),
    );
  }
}

// Graph tabs. Rate series are turned into "per year" from running totals.
const CHARTS = {
  pop: [
    { key: 'pop', label: 'Population', color: '#ffb27d', fill: true },
    { key: 'clusters', label: 'Settlements', color: '#c9b8ff', right: true },
  ],
  stores: [
    { key: 'food', label: 'Food', color: '#60c846' },
    { key: 'fish', label: 'Fish', color: '#78e1ff' },
    { key: 'ore', label: 'Ore', color: '#fad246', right: true },
  ],
  life: [
    { key: 'births', label: 'Births/yr', color: '#7fd36b', rate: true },
    { key: 'deaths', label: 'Deaths/yr', color: '#ff7a6b', rate: true },
    { key: 'starved', label: 'Starved/yr', color: '#ff5fb0', rate: true },
    { key: 'lost', label: 'Lost/yr', color: '#d9a066', rate: true },
  ],
  jobs: [
    { key: 'farming', label: 'Farming', color: '#60c846' },
    { key: 'fishing', label: 'Fishing', color: '#78e1ff' },
    { key: 'mining', label: 'Mining', color: '#fad246' },
    { key: 'building', label: 'Building', color: '#e6c89a' },
    { key: 'trading', label: 'Trading', color: '#c9a2ff' },
    { key: 'migrating', label: 'Migrating', color: '#ffffff' },
    { key: 'playing', label: 'Playing', color: '#ff8ad8' },
  ],
  morale: [
    { key: 'morale', label: 'Avg morale', color: '#ffb27d', fill: true, fixedMax: 100 },
    { key: 'sulking', label: 'Sulking', color: '#c9b8ff', right: true },
  ],
  roads: [
    { key: 'roads', label: 'Road tiles', color: '#e6c89a', fill: true },
    { key: 'building', label: 'Building now', color: '#ffb27d', right: true },
  ],
};
let chartTab = 'pop';

function wirePanelTabs() {
  document.querySelectorAll('.panel-tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      const isLog = b.dataset.panel === 'log';
      document.querySelectorAll('.panel-tabs button').forEach((x) => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-selected', x === b);
      });
      $('viewOverview').hidden = isLog;
      $('viewLog').hidden = !isLog;
      if (state.sim) refreshPanel(true);
    }),
  );
}

// How many years the graphs show, from "all time" on the left down to the
// last year on the right.
const RANGE_YEARS = [Infinity, 50, 20, 10, 5, 3, 2, 1];
let chartYears = Infinity;

function setChartRange(index) {
  const i = Math.max(0, Math.min(RANGE_YEARS.length - 1, index | 0));
  chartYears = RANGE_YEARS[i];
  $('chartRange').value = i;
  $('chartRange').style.setProperty('--pos', `${(i / (RANGE_YEARS.length - 1)) * 100}%`);
  $('chartRangeVal').textContent =
    chartYears === Infinity ? 'All time' : `Last ${chartYears} year${chartYears === 1 ? '' : 's'}`;
  if (state.sim) drawChart(state.sim);
}

function wireChartTabs() {
  $('chartRange').addEventListener('input', (e) => setChartRange(Number(e.target.value)));
  document.querySelectorAll('#chartTabs button').forEach((b) =>
    b.addEventListener('click', () => {
      chartTab = b.dataset.chart;
      document.querySelectorAll('#chartTabs button').forEach((x) => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-selected', x === b);
      });
      if (state.sim) drawChart(state.sim);
    }),
  );
}

function seriesValues(hist, s) {
  if (!s.rate) return hist.map((p) => p[s.key] ?? 0);
  // Per-year rate over a short moving window, to smooth out the noise.
  const k = 6;
  return hist.map((p, i) => {
    const j = Math.max(0, i - k);
    const dt = p.t - hist[j].t;
    return dt > 0 ? (((p[s.key] ?? 0) - (hist[j][s.key] ?? 0)) * YEAR) / dt : 0;
  });
}

// Graph scale: linear, or logarithmic (log(1 + v), so zero still sits on the
// bottom line) when Log scale is ticked. Remembered in this browser.
const LOG_KEY = 'sparkfolk-chartlog';
let chartLog = false;
function chartY(val, max, top, bottom) {
  const f = chartLog ? Math.log1p(Math.max(0, val)) / Math.log1p(max) : val / max;
  return bottom - f * (bottom - top);
}
function wireChartLog() {
  try {
    chartLog = localStorage.getItem(LOG_KEY) === '1';
  } catch {
    // Storage can be blocked; start linear.
  }
  $('chartLog').checked = chartLog;
  $('chartLog').addEventListener('change', (e) => {
    chartLog = e.target.checked;
    try {
      localStorage.setItem(LOG_KEY, chartLog ? '1' : '0');
    } catch {
      // Not remembered, but still works.
    }
  });
}

function drawChart(sim) {
  const c = $('chart');
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const all = sim.history;
  const defs = CHARTS[chartTab];
  // Only the chosen time window. Rates are worked out on the full history
  // first so the window's first points are still smoothed correctly.
  let from = 0;
  if (chartYears !== Infinity) {
    const since = sim.tick - chartYears * YEAR;
    while (from < all.length && all[from].t < since) from++;
  }
  const hist = all.slice(from);
  const top = 14;
  const bottom = h - 14;

  ctx.strokeStyle = '#3a2a2a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, bottom + 0.5);
  ctx.lineTo(w, bottom + 0.5);
  ctx.stroke();

  const series = defs.map((d) => ({ ...d, vals: all.length ? seriesValues(all, d).slice(from) : [] }));
  let maxL = 1;
  let maxR = 1;
  for (const s of series) {
    if (s.fixedMax && !s.right) maxL = Math.max(maxL, s.fixedMax);
    for (const v of s.vals) {
      if (s.right) maxR = Math.max(maxR, v);
      else maxL = Math.max(maxL, v);
    }
  }

  // Legend with the latest values.
  $('chartKey').replaceChildren(
    ...series.map((s) => {
      const span = el('span');
      const sw = el('i');
      sw.style.background = s.color;
      const last = s.vals.length ? s.vals[s.vals.length - 1] : 0;
      span.append(sw, s.label, el('b', '', fmt(last)));
      return span;
    }),
  );

  if (chartTab === 'pop') {
    const span = el('span');
    const sw = el('i');
    sw.style.background = `linear-gradient(90deg, ${heatColor(0)}, ${heatColor(0.5)}, ${heatColor(1)})`;
    sw.style.width = '22px';
    span.append(sw, 'Share of people by age (0 at bottom → 9+ at top)');
    $('chartKey').append(span);
  }

  if (hist.length < 2) {
    chartView = null;
    $('chartTip').hidden = true;
    ctx.fillStyle = '#a8948b';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('Collecting data…', 6, h / 2);
    return;
  }
  const t0 = hist[0].t;
  const t1 = hist[hist.length - 1].t;
  const span = Math.max(1, t1 - t0);
  const X = (t) => ((t - t0) / span) * (w - 2) + 1;
  const heat = chartTab === 'pop';
  if (heat) drawAgeHeatmap(ctx, hist, X, top, bottom);
  if (chartLog) {
    // Faint guide lines at 10, 100, 1000... on the left scale.
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'left';
    for (let g = 10; g < maxL; g *= 10) {
      const gy = Math.round(chartY(g, maxL, top, bottom)) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
      ctx.fillStyle = 'rgba(232,216,206,0.45)';
      ctx.fillText(fmt(g), 3, gy - 2);
    }
  }
  for (const s of series) {
    const max = s.right ? maxR : maxL;
    const Y = (v) => chartY(v, max, top, bottom);
    ctx.beginPath();
    s.vals.forEach((v, i) => {
      const x = X(hist[i].t);
      if (i === 0) ctx.moveTo(x, Y(v));
      else ctx.lineTo(x, Y(v));
    });
    if (heat) {
      // a dark outline keeps the line readable over the heatmap
      ctx.strokeStyle = 'rgba(15, 6, 8, 0.85)';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
    } else {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1.75;
    }
    ctx.stroke();
    if (s.fill && !heat) {
      ctx.lineTo(X(t1), bottom);
      ctx.lineTo(X(t0), bottom);
      ctx.closePath();
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = s.color;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  chartView = { hist, series, maxL, maxR, X, top, bottom, t0, span, w, h };
  drawChartHover(ctx);

  ctx.fillStyle = '#a8948b';
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`max ${fmt(maxL)}`, 3, 10);
  const right = series.find((s) => s.right);
  if (right) {
    ctx.textAlign = 'right';
    ctx.fillText(`${right.label.toLowerCase()} max ${fmt(maxR)}`, w - 3, 10);
  }
  ctx.textAlign = 'left';
  ctx.fillText(yearLabel(Math.floor(t0 / YEAR) + 1), 3, h - 2);
  ctx.textAlign = 'right';
  ctx.fillText(yearLabel(Math.floor(t1 / YEAR) + 1), w - 3, h - 2);
  ctx.textAlign = 'left';
}

// Behind the population line: who's alive and how old, over time. Columns are
// moments, rows are ages (0 at the bottom, 9+ at the top). Colour shows each
// age's share of everyone alive at that moment: dark = few, yellow = many.
const HEAT = [[24, 10, 40], [90, 20, 90], [170, 40, 80], [230, 90, 50], [250, 170, 50], [255, 235, 140]];
function heatColor(f) {
  const x = Math.max(0, Math.min(1, f)) * (HEAT.length - 1);
  const k = Math.min(HEAT.length - 2, Math.floor(x));
  const u = x - k;
  const c = HEAT[k].map((v, n) => Math.round(v + (HEAT[k + 1][n] - v) * u));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function drawAgeHeatmap(ctx, hist, X, top, bottom) {
  // The largest share any age ever had, so the brightest cell is yellow.
  let maxShare = 0.05;
  for (const p of hist) {
    if (!p.ages || !p.pop) continue;
    for (const n of p.ages) maxShare = Math.max(maxShare, n / p.pop);
  }
  const rowH = (bottom - top) / AGE_BANDS;
  for (let i = 0; i < hist.length; i++) {
    const p = hist[i];
    if (!p.ages || !p.pop) continue;
    const x0 = i === 0 ? X(p.t) : (X(hist[i - 1].t) + X(p.t)) / 2;
    const x1 = i === hist.length - 1 ? X(p.t) + 1 : (X(p.t) + X(hist[i + 1].t)) / 2;
    for (let b = 0; b < AGE_BANDS; b++) {
      if (!p.ages[b]) continue; // nobody this age: leave it blank
      ctx.fillStyle = heatColor(Math.sqrt(p.ages[b] / p.pop / maxShare));
      ctx.fillRect(Math.floor(x0), bottom - (b + 1) * rowH, Math.ceil(x1 - x0) + 1, rowH + 0.5);
    }
  }
  ctx.fillStyle = 'rgba(255, 245, 235, 0.8)';
  ctx.font = '9px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('age 0', 3, bottom - 3);
  ctx.fillText('age 9+', 3, top + rowH - 2);
}

// ---------- graph hover ----------
// Pointing at a graph shows the nearest line's name and value at that moment.
let chartView = null; // layout of the last drawn graph
let chartHover = null; // pointer position over the graph, in CSS px

function chartPick() {
  const v = chartView;
  if (!v || !chartHover) return null;
  const { hist, series, X, top, bottom, t0, span, w } = v;
  // The history point nearest the pointer's x.
  const t = t0 + ((chartHover.x - 1) / (w - 2)) * span;
  let lo = 0;
  let hi = hist.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (hist[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const i = lo > 0 && Math.abs(hist[lo - 1].t - t) < Math.abs(hist[lo].t - t) ? lo - 1 : lo;
  // The line closest to the pointer's y there.
  let best = null;
  for (const s of series) {
    const val = s.vals[i];
    if (val === undefined) continue;
    const max = s.right ? v.maxR : v.maxL;
    const y = chartY(val, max, top, bottom);
    const d = Math.abs(y - chartHover.y);
    if (!best || d < best.d) best = { s, val, y, d };
  }
  return best && { ...best, i, x: X(hist[i].t), t: hist[i].t };
}

function drawChartHover(ctx) {
  const tip = $('chartTip');
  const p = chartPick();
  if (!p) {
    tip.hidden = true;
    return;
  }
  const v = chartView;
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.round(p.x) + 0.5, v.top);
  ctx.lineTo(Math.round(p.x) + 0.5, v.bottom);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = p.s.color;
  ctx.fill();
  ctx.strokeStyle = '#140c0c';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const value = p.s.key === 'morale' ? p.val.toFixed(0) : fmt(Math.round(p.val));
  const when = `${yearLabel(Math.floor(p.t / YEAR) + 1)} · Day ${dayOfYear(p.t)}`;
  tip.innerHTML = '';
  const line = el('div');
  const sw = el('i');
  sw.style.background = p.s.color;
  line.append(sw, `${p.s.label} `, el('b', '', value));
  tip.append(line);
  const pt = v.hist[p.i];
  if (chartTab === 'pop' && pt && pt.ages) {
    const b = Math.max(0, Math.min(AGE_BANDS - 1, Math.floor(((v.bottom - chartHover.y) / (v.bottom - v.top)) * AGE_BANDS)));
    const n = pt.ages[b];
    const ageText = b === AGE_BANDS - 1 ? `Aged ${b}+` : `Aged ${b}`;
    tip.append(el('div', 'when', `${ageText}: ${n} ${n === 1 ? 'person' : 'people'}`));
  }
  tip.append(el('div', 'when', when));
  tip.hidden = false;
  // Beside the pointer, kept inside the graph.
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let left = p.x + 10;
  if (left + tw > v.w) left = p.x - tw - 10;
  const topPx = Math.max(0, Math.min(v.h - th, p.y - th - 6));
  tip.style.left = `${Math.max(0, left)}px`;
  tip.style.top = `${topPx}px`;
}

function wireChartHover() {
  const c = $('chart');
  c.addEventListener('pointermove', (e) => {
    const r = c.getBoundingClientRect();
    chartHover = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (state.sim) drawChart(state.sim);
  });
  c.addEventListener('pointerleave', () => {
    chartHover = null;
    $('chartTip').hidden = true;
    if (state.sim) drawChart(state.sim);
  });
}

// ---------- start ----------

buildSliders();
wireSpin();
$('shapeLegend').innerHTML = LEVEL_NAMES.map((n, i) => `<span>${shapeSvg(i, '#d9c8bd', 11)}${n}</span>`).join('');
wireControls();
wireChartTabs();
wireChartLog();
wireChartHover();
wirePanelTabs();
wirePointer();
globe.resize();
wireSaving();
startUp();
requestAnimationFrame(frame);

// Resume the autosaved game, unless the address asks for a different planet
// (old links carried a #seed=; it's used once and then cleared from the address).
async function startUp() {
  const hashSeedText = new URLSearchParams(location.hash.slice(1)).get('seed');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  const saved = await readAutosave();
  if (saved && (!hashSeedText || hashSeedText === saved.seedText)) {
    try {
      await loadGame(saved);
      toast('Welcome back. Your planet was saved where you left it.', true);
      return;
    } catch (err) {
      console.error('Could not resume the saved game', err);
    }
  }
  newPlanet(hashSeedText || randomSeedText());
}
