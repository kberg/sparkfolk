// The population simulation. No DOM code here, so it can also run under Node
// for testing and tuning.

import { mulberry32 } from './rng.js';
import {
  T, TEX_SCALE, FOOD_MAX, ORE_MAX, isWalkable,
  classifyTiles, colorize, stampCrater, sampleTiles, computeFishCaps,
} from './world.js';

export const YEAR = 480; // ticks per year
export const DAYS_PER_YEAR = 120; // 30 days per season, 4 ticks per day

// Day of the year, 1..120.
export function dayOfYear(tick) {
  return Math.floor(((tick % YEAR) / YEAR) * DAYS_PER_YEAR) + 1;
}

// How years are written everywhere: 1α, 2α, ...
export function yearLabel(year) {
  return `${year}α`;
}
export const FOOD = 1;
export const ORE = 2;
export const FISH = 3;
export const ROAD = 4; // the job of clearing a road
export const ROAD_TO = { 1: 'food', 2: 'ore', 3: 'fishing shore' }; // where a road leads
export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];

const S_IDLE = 0;
const S_GOTO = 1;
const S_HARVEST = 2;
const S_RETURN = 3;
const S_MIGRATE = 4;
const S_WANDER = 5;
const S_PLAY = 6;
const S_BUILD = 7;
const S_TRADE = 8; // carrying goods to another settlement in a caravan
export const STATE = { IDLE: S_IDLE, GOTO: S_GOTO, HARVEST: S_HARVEST, RETURN: S_RETURN, MIGRATE: S_MIGRATE, WANDER: S_WANDER, PLAY: S_PLAY, BUILD: S_BUILD, TRADE: S_TRADE };
export const STATE_NAMES = ['Resting', 'Heading out', 'Harvesting', 'Hauling home', 'Migrating', 'Searching', 'Playing', 'Building road', 'Trading'];

// Morale (0-100). Play and a full belly raise it; work and hunger wear it down.
const MORALE_START = 70;
const SULK_BELOW = 40; // morale that starts a sulk
const SULK_RECOVER = 45; // morale needed before another sulk can start
const SULK_TICKS = 40; // a sulk lasts at most 10 days

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];
const FAR = 65535;
const BASE_SPEED = 0.15; // off-road walking is slow going
const TERRAIN_SPEED = [0.55, 1, 1, 0.75, 0.42, 0.3]; // water speed is for boats

// Roads. They belong to nobody: they're just cleared ground that is quicker
// (2.4x plains speed, whatever the terrain) and safe to cross. Each
// settlement remembers where its loads come from, and plans roads out to its
// busiest field, mine or fishing shore; idle people clear them, home first.
const ROAD_SPEED = 2.4;
// Searches count a step onto a road as 1 and anywhere else as 2, so routes
// bend toward roads. Distances in a settlement's field use the same units.
const STEP_COST = 2;
const ROAD_COST = 1;
const PLAN_MIN_LOADS = 6; // loads from around a spot before it's worth a road
const SPOT_FADE = 0.95; // every 10 days, older loads count for less
const CLAIM_TICKS = 120; // a tile someone set out to clear is theirs for a month
const ROAD_FADE = 0.02; // lost every 10 days unused: a road fades in ~4 years
const WEAR_FADE = 0.97; // footsteps are forgotten slowly
// Off a road and away from home, there's a small daily chance of being lost
// in the wilds (0.05% a day = 4 ticks).
const WILDS_RISK = 0.0005 / 4;
const FOOD_HUNGER = 24; // hunger removed by eating one unit of food
const FISH_HUNGER = 14; // fish are less filling
const FISH_VALUE = FISH_HUNGER / FOOD_HUNGER; // one fish counts as this much food
const HARVEST_TIME = [0, 6, 6, 3, 60]; // by job type; fishing is quick, clearing a road takes ~15 days
const MAX_CREATURES = 5000;
export const AGE_BANDS = 10; // age heatmap rows: 0..8 years, then 9+
const METEOR_R = 2; // meteor crater and blast radius, in tiles
const BLOOM_R = 3; // bloom radius, in tiles
const PARTY_AGE = 10 * YEAR; // a 10th birthday gets a party with fireworks
const HUNGRY = 55; // above this, people drop everything to go find food
// Trade caravans: a settlement with food to spare sends a few workers to carry
// it to a hungry neighbour, and they bring spare ore back.
const TRADE_EVERY = 40; // a settlement looks for someone to help every ~10 days
const TRADE_RICH = 8; // food per person to have some to spare
const TRADE_POOR = 2; // food per person below which a neighbour needs help
const TRADE_RANGE = 60; // the farthest a caravan goes, in steps over open ground
const BARTER_TICKS = 12; // 3 days at the neighbour's doing the trading (only this counts as practice)
// Skill from practice: time spent on a job (walking out, working, hauling
// home) makes people better at it. 1 year makes them good (1.25x), 3 years
// quite good (1.5x): they work faster and carry more. Trading counts only the
// bartering itself, so it has a much lower bar: 6 days good, 18 quite good.
const SKILL_JOBS = { [FOOD]: 'food', [FISH]: 'fish', [ORE]: 'ore', [ROAD]: 'roads' };
export const SKILL_NAMES = { food: 'Gathering food', fish: 'Fishing', ore: 'Mining ore', roads: 'Clearing roads', trade: 'Trading' };
const SKILL_GOOD = { trade: 6 * 4 }; // ticks of practice to be good, if not a year (trading: 6 days, about two trips)
// Practice in "good units": 1 = good, 3 = quite good.
function skillUnits(ticks, key) {
  return (ticks || 0) / (SKILL_GOOD[key] || YEAR);
}
export function skillLevel(ticks, key) {
  const y = skillUnits(ticks, key);
  return 1 + 0.25 * Math.min(1, y) + 0.25 * Math.max(0, Math.min(1, (y - 1) / 2));
}
export function skillName(ticks, key) {
  const y = skillUnits(ticks, key);
  return y >= 3 ? 'Quite good' : y >= 1 ? 'Good' : 'Learning';
}
// Practice time in words: days for trading, years for the rest.
export function practiceText(ticks, key) {
  return SKILL_GOOD[key] ? `${Math.round(ticks / 4)}d` : `${(ticks / YEAR).toFixed(1)}y`;
}

export const DEFAULT_PARAMS = {
  // creatures
  birthRate: 1,
  metabolism: 1,
  lifespan: 1,
  speed: 1,
  carry: 4,
  vision: 14,
  migration: 1,
  roads: 1,
  trade: 1,
  // planet
  regrowth: 1,
  seasons: 0.5,
  climate: 1,
  seaLevel: 0.3,
  abundance: 1,
  wilds: 1,
  spin: 1,
};

// Personal names: a start and an ending, e.g. "Vela", "Torin".
const NAME_A = ['Ve', 'To', 'Ma', 'Ka', 'Li', 'Ru', 'Sa', 'Ne', 'Do', 'Fi', 'Ga', 'Ho', 'Ja', 'Ze', 'Bo', 'Ari',
  'Elo', 'Ise', 'Oru', 'Ula', 'Pe', 'Qui', 'Ro', 'Ty', 'Wy', 'Mi', 'Da', 'Le', 'Su', 'Ny'];
const NAME_B = ['la', 'rin', 'ko', 'na', 'th', 'ra', 'vin', 'sa', 'do', 'mi', 'ren', 'lo', 'x', 'ne', 'ka', 'ris',
  'ta', 'ven', 'li', 'mo', 'dra', 'nn', 'sk', 'wen'];
const CAUSES = {
  starved: 'Died of hunger',
  old: 'Died of old age',
  drowned: 'Drowned',
  meteor: 'Killed by a meteor',
  wilds: 'Lost in the wilds',
};

export function personName(rand) {
  return NAME_A[Math.floor(rand() * NAME_A.length)] + NAME_B[Math.floor(rand() * NAME_B.length)];
}

const SYL = ['ar', 'be', 'cor', 'da', 'el', 'fen', 'ga', 'hal', 'is', 'jor', 'ka', 'lu', 'mar', 'nor', 'os',
  'pra', 'qui', 'ras', 'sol', 'tar', 'ul', 'vor', 'wen', 'xa', 'yr', 'zel', 'tho', 'mi', 'ven', 'ost', 'ri', 'dun'];

export class Simulation {
  constructor(world, params, seed) {
    this.world = world;
    this.params = params;
    this.rand = mulberry32((seed ^ 0x9e3779b9) >>> 0);
    this.tick = 0;
    this.creatures = [];
    this.clusters = [];
    this.groups = [];
    this.ruins = [];
    this.events = [];
    this.history = [];
    this.nextCreatureId = 1;
    this.nextClusterId = 1;
    this.usedNames = new Set();
    this.meteors = []; // remembered so a saved game can recreate the craters
    this.stats = { births: 0, deaths: 0, starved: 0, oldAge: 0, drowned: 0, killed: 0, lost: 0, roads: 0 };
    this.version = 0; // bumps whenever terrain changes, so the renderer can refresh

    const N = world.W * world.H;
    this.mark = new Int32Array(N);
    this.stamp = 0;
    this.prev = new Int32Array(N);
    this.dist = new Int32Array(N);
    this.queue = new Int32Array(N);
    // Three rotating work lists for the cheapest-first searches (costs are 1 or 2).
    this.buckets = [new Int32Array(N), new Int32Array(N), new Int32Array(N)];
    this.blen = new Int32Array(3);
    // Roads (0 = none, up to 1 = in fresh use) and footstep wear, per tile.
    if (!world.road) world.road = new Float32Array(N);
    if (!world.wear) world.wear = new Float32Array(N);
    // Which planned road each road tile was cleared for (0 = unknown), so the
    // drawing can tell one road from another where they meet.
    if (!world.roadId) world.roadId = new Float32Array(N);
    // The tile before each road tile on the route it was built along (+1; 0 =
    // unknown), so a road is drawn as the line it was planned as.
    if (!world.roadPrev) world.roadPrev = new Float32Array(N);
    this.nextRoadId = 1;
    this.roadVersion = 0; // bumps when roads appear or vanish
    this.parties = []; // fireworks waiting to be shown (not saved)
    this.fieldCursor = 0;
  }

  // ---------- helpers ----------

  log(msg, kind = 'info') {
    this.events.unshift({ t: this.tick, msg, kind });
    if (this.events.length > 500) this.events.pop();
  }

  timeLabel(t = this.tick) {
    const year = Math.floor(t / YEAR) + 1;
    const season = SEASONS[Math.floor(((t % YEAR) / YEAR) * 4)];
    return `${yearLabel(year)} ${season}`;
  }

  walkable(i) {
    return isWalkable(this.world.terrain[i]);
  }

  tileOf(c) {
    const { W, H } = this.world;
    const y = Math.min(H - 1, Math.max(0, Math.floor(c.y)));
    const x = ((Math.floor(c.x) % W) + W) % W;
    return y * W + x;
  }

  gridDist(x0, y0, x1, y1) {
    const W = this.world.W;
    let dx = Math.abs(x1 - x0);
    if (dx > W / 2) dx = W - dx;
    const dy = Math.abs(y1 - y0);
    return Math.max(dx, dy);
  }

  nearestCluster(x, y, maxDist = Infinity) {
    let best = null;
    let bd = maxDist;
    for (const cl of this.clusters) {
      if (!cl.alive) continue;
      const d = this.gridDist(x, y, cl.x, cl.y);
      if (d < bd) {
        bd = d;
        best = cl;
      }
    }
    return best;
  }

  newName() {
    for (let tries = 0; tries < 50; tries++) {
      const n = 2 + (this.rand() < 0.3 ? 1 : 0);
      let s = '';
      for (let k = 0; k < n; k++) s += SYL[Math.floor(this.rand() * SYL.length)];
      s = s[0].toUpperCase() + s.slice(1);
      if (!this.usedNames.has(s)) {
        this.usedNames.add(s);
        return s;
      }
    }
    return 'Settlement ' + this.nextClusterId;
  }

  // ---------- path finding ----------

  // Breadth-first search out to `radius` steps looking for a tile with at
  // least one unit of a resource. Returns { path, type } or null.
  // Cheapest-first search over tiles from start. A step onto a road costs
  // ROAD_COST and any other step STEP_COST, so routes bend toward roads.
  // Calls visit(i, cost) for each tile in order of cost; returning true
  // stops. Afterwards this.prev holds the routes (see buildPath).
  search(start, maxCost, allowWater, visit) {
    const { W, H, terrain, road } = this.world;
    const s = ++this.stamp;
    const { mark, prev, dist, buckets, blen } = this;
    blen[0] = blen[1] = blen[2] = 0;
    mark[start] = s;
    dist[start] = 0;
    prev[start] = -1;
    buckets[0][blen[0]++] = start;
    let pending = 1;
    for (let d = 0; pending > 0; d++) {
      const b = d % 3;
      const bucket = buckets[b];
      for (let j = 0; j < blen[b]; j++) {
        const i = bucket[j];
        if (dist[i] !== d) continue; // reached more cheaply since
        if (visit(i, d)) return;
        const x = i % W;
        const y = (i / W) | 0;
        for (let k = 0; k < 8; k++) {
          const ny = y + DY[k];
          if (ny < 0 || ny >= H) continue;
          const n = ny * W + ((x + DX[k] + W) % W);
          const t = terrain[n];
          if (t === T.ICE || (t === T.WATER && !allowWater)) continue;
          if (k >= 4 && !this.diagonalOk(x, y, k, allowWater)) continue;
          const nd = d + (road[n] > 0 ? ROAD_COST : STEP_COST);
          if (nd > maxCost || (mark[n] === s && dist[n] <= nd)) continue;
          mark[n] = s;
          dist[n] = nd;
          prev[n] = i;
          const nb = nd % 3;
          buckets[nb][blen[nb]++] = n;
          pending++;
        }
      }
      pending -= blen[b];
      blen[b] = 0;
    }
  }

  // Nearby tiles holding a resource (or, for fish, a shore with fish next to
  // it), within `radius` steps of open ground. Roads stretch the reach.
  findResource(start, type, radius) {
    const { terrain } = this.world;
    const store = type === FOOD ? this.world.food : this.world.ore;
    const fishing = type === FISH;
    const found = [];
    this.search(start, radius * STEP_COST, false, (i) => {
      if (fishing ? this.fishNear(i) >= 0 : store[i] >= 1 && isWalkable(terrain[i])) {
        found.push(i);
        if (found.length >= 4) return true;
      }
      return false;
    });
    if (!found.length) return null;
    const target = found[Math.floor(this.rand() * found.length)];
    return { path: this.buildPath(target), type };
  }

  // Cheapest path from start to goal. With allowWater, the walkers can use
  // boats and cross sea tiles.
  findPath(start, goal, allowWater, maxDepth = 400) {
    let ok = false;
    this.search(start, maxDepth * STEP_COST, allowWater, (i) => (ok = i === goal));
    return ok ? this.buildPath(goal) : null;
  }

  // ---------- road plans ----------
  // A settlement's best collecting spot to build a road to: lots of loads
  // brought home from around it (food, ore and fish alike), and far away -
  // roads reach out, they don't pave the doorstep. At least 4 tiles out.
  pickRoadTarget(cl) {
    const sp = cl.spots;
    if (!sp) return null;
    const { W, road } = this.world;
    const keys = Object.keys(sp).map(Number);
    const planned = (cl.roadPlans || []).map((pl) => pl.target);
    let best = null;
    let bs = 0;
    for (const i of keys) {
      if (road[i] > 0 || !this.walkable(i)) continue;
      const x = i % W;
      const y = (i / W) | 0;
      const far = this.gridDist(x, y, cl.x, cl.y);
      if (far < 4) continue;
      if (planned.some((t) => this.gridDist(x, y, t % W, (t / W) | 0) <= 2)) continue;
      let n = 0;
      for (const j of keys) if (this.gridDist(x, y, j % W, (j / W) | 0) <= 2) n += sp[j].n;
      if (n < PLAN_MIN_LOADS) continue;
      const score = n * far;
      if (score > bs) {
        bs = score;
        best = { target: i, type: sp[i].type };
      }
    }
    return best;
  }

  // Plan a road from home to the busiest spot, along the cheapest route
  // (which reuses roads already there, anyone's).
  makeRoadPlan(cl) {
    const t = this.pickRoadTarget(cl);
    if (!t) return null;
    const { road } = this.world;
    const path = this.findPath(cl.idx, t.target, false, Math.round(this.params.vision) * 2);
    if (!path || !path.length || path.every((i) => road[i] > 0)) {
      cl.spots[t.target].n = 0; // unreachable, or already connected
      return null;
    }
    const plan = { id: this.nextRoadId++, from: cl.idx, target: t.target, type: t.type, route: path, claims: {}, made: this.tick };
    cl.roadPlans.push(plan);
    return plan;
  }

  planCleared(plan) {
    const road = this.world.road;
    let n = 0;
    for (const i of plan.route) if (road[i] > 0) n++;
    return n;
  }

  // The first tile along the plan, from home, that still needs clearing and
  // nobody is already on. -1 if none.
  nextPlanTile(plan) {
    const road = this.world.road;
    for (let k = 0; k < plan.route.length; k++) {
      const i = plan.route[k];
      if (road[i] > 0) continue;
      const claimed = plan.claims[i];
      if (claimed !== undefined && this.tick - claimed < CLAIM_TICKS) continue;
      return k;
    }
    return -1;
  }

  buildPath(target) {
    const path = [];
    let i = target;
    while (this.prev[i] !== -1) {
      path.push(i);
      i = this.prev[i];
    }
    path.reverse();
    return path;
  }

  // A stocked sea tile next to land tile i (fishing from the shore), or -1.
  fishNear(i) {
    const { W, H, terrain, fish } = this.world;
    const x = i % W;
    const y = (i / W) | 0;
    let best = -1;
    let most = 1;
    for (let k = 0; k < 8; k++) {
      const ny = y + DY[k];
      if (ny < 0 || ny >= H) continue;
      const n = ny * W + ((x + DX[k] + W) % W);
      if (terrain[n] === T.WATER && fish[n] >= most) {
        most = fish[n];
        best = n;
      }
    }
    return best;
  }

  // Food a settlement can eat, counting fish at their lower value.
  edible(cl) {
    return cl.food + cl.fish * FISH_VALUE;
  }

  // Spend `amount` food-equivalents, food first, then fish.
  spendFood(cl, amount) {
    const fromFood = Math.min(cl.food, amount);
    cl.food -= fromFood;
    cl.fish = Math.max(0, cl.fish - (amount - fromFood) / FISH_VALUE);
  }

  eatFromStore(c, cl) {
    if (cl.food >= 1) {
      cl.food -= 1;
      c.hunger = Math.max(0, c.hunger - FOOD_HUNGER);
    } else if (cl.fish >= 1) {
      const n = cl.fish >= 2 && c.hunger > 60 ? 2 : 1;
      cl.fish -= n;
      c.hunger = Math.max(0, c.hunger - FISH_HUNGER * n);
    }
  }

  eatCarried(c) {
    if (c.carry < 1 || (c.carryType !== FOOD && c.carryType !== FISH)) return;
    c.carry--;
    c.hunger = Math.max(0, c.hunger - (c.carryType === FOOD ? FOOD_HUNGER : FISH_HUNGER));
    if (c.carry < 1) {
      c.carry = 0;
      c.carryType = 0;
    }
  }

  // A line in a creature's life story. Keeps the first few and the latest.
  story(c, text) {
    c.story.push({ t: this.tick, text });
    if (c.story.length > 16) c.story.splice(3, 1);
  }

  deposit(c, cl) {
    if (c.carry > 0 && c.done) c.done.trips++;
    // Remember where loads come from, so roads can be planned to the busiest spots.
    if (c.carry > 0 && c.harvestAt >= 0) {
      const sp = cl.spots || (cl.spots = {});
      const e = sp[c.harvestAt] || (sp[c.harvestAt] = { n: 0, type: c.carryType });
      e.n++;
      e.type = c.carryType;
    }
    c.harvestAt = -1;
    if (c.carryType === FOOD) cl.food += c.carry;
    else if (c.carryType === ORE) cl.ore += c.carry;
    else if (c.carryType === FISH) cl.fish += c.carry;
    c.carry = 0;
    c.carryType = 0;
  }

  // Each settlement keeps a distance map over all reachable land, so anyone
  // hauling goods home just walks "downhill" on it.
  // Cost of the cheapest way home from every tile (in search units: 2 a
  // step, 1 on a road). Creatures walk home downhill on it.
  computeField(cl) {
    const { W, H, terrain, road } = this.world;
    if (!cl.field) cl.field = new Uint16Array(W * H);
    const f = cl.field;
    f.fill(FAR);
    cl.fieldVersion = this.roadVersion;
    if (!isWalkable(terrain[cl.idx])) return;
    const { buckets, blen } = this;
    blen[0] = blen[1] = blen[2] = 0;
    f[cl.idx] = 0;
    buckets[0][blen[0]++] = cl.idx;
    let pending = 1;
    for (let d = 0; pending > 0; d++) {
      const b = d % 3;
      const bucket = buckets[b];
      for (let j = 0; j < blen[b]; j++) {
        const i = bucket[j];
        if (f[i] !== d) continue;
        const x = i % W;
        const y = (i / W) | 0;
        for (let k = 0; k < 8; k++) {
          const ny = y + DY[k];
          if (ny < 0 || ny >= H) continue;
          const n = ny * W + ((x + DX[k] + W) % W);
          if (!isWalkable(terrain[n])) continue;
          if (k >= 4 && !this.diagonalOk(x, y, k, false)) continue;
          const nd = d + (road[n] > 0 ? ROAD_COST : STEP_COST);
          if (f[n] <= nd || nd >= FAR) continue;
          f[n] = nd;
          const nb = nd % 3;
          buckets[nb][blen[nb]++] = n;
          pending++;
        }
      }
      pending -= blen[b];
      blen[b] = 0;
    }
  }

  // Roads changed: refresh one out-of-date settlement field (round robin).
  refreshAField() {
    const cs = this.clusters;
    for (let k = 0; k < cs.length; k++) {
      const cl = cs[(this.fieldCursor + k) % cs.length];
      if (cl.alive && cl.fieldVersion !== this.roadVersion) {
        this.computeField(cl);
        this.fieldCursor = (this.fieldCursor + k + 1) % cs.length;
        return;
      }
    }
  }

  // Unused roads fade away; old footsteps are forgotten.
  fadeRoads() {
    const { road, wear } = this.world;
    for (let i = 0; i < road.length; i++) {
      if (road[i] > 0) {
        road[i] -= ROAD_FADE;
        if (road[i] <= 0) {
          road[i] = 0;
          this.roadVersion++;
        }
      }
      if (wear[i] > 0) wear[i] *= WEAR_FADE;
    }
    for (const cl of this.clusters) {
      if (!cl.alive || !cl.spots) continue;
      for (const k in cl.spots) {
        const e = cl.spots[k];
        e.n *= SPOT_FADE;
        if (e.n < 0.3) delete cl.spots[k];
      }
    }
  }

  // Wipe every road and footpath off the planet, and all road plans.
  clearRoads() {
    this.world.road.fill(0);
    this.world.wear.fill(0);
    this.world.roadId.fill(0);
    this.world.roadPrev.fill(0);
    for (const cl of this.clusters) cl.roadPlans = [];
    for (const c of this.creatures) {
      if (c.alive && (c.state === S_BUILD || (c.state === S_GOTO && c.jobType === ROAD))) {
        c.state = S_RETURN;
        c.next = -1;
      }
    }
    this.roadVersion++;
    this.version++; // redraw
    this.log('Every road on the planet is wiped away.', 'info');
  }

  // A footstep on tile i: keeps a road fresh, or wears the ground.
  tread(i) {
    const { road, wear } = this.world;
    if (road[i] > 0) road[i] = 1;
    else wear[i] += 1;
  }

  // A diagonal step is only allowed if both tiles beside it can be crossed
  // too, so no one cuts a corner across water. k indexes DX/DY (4+ = diagonal).
  diagonalOk(x, y, k, allowWater) {
    if (k < 4) return true;
    const { W, H, terrain } = this.world;
    const ny = y + DY[k];
    const ok = (t) => t !== T.ICE && (t !== T.WATER || allowWater);
    return ny >= 0 && ny < H && ok(terrain[y * W + ((x + DX[k] + W) % W)]) && ok(terrain[ny * W + x]);
  }

  isRoad(i) {
    return this.world.road[i] > 0;
  }

  // Away from roads and from home, the wilds are a little dangerous.
  inWilds(c) {
    if (this.world.road[this.tileOf(c)] > 0) return false;
    const cl = c.cluster;
    return !(cl && cl.alive && this.gridDist(Math.floor(c.x), Math.floor(c.y), cl.x, cl.y) <= 2);
  }

  localResources(x, y, r = 4) {
    const { W, H, foodCap, oreCap, fishCap, terrain } = this.world;
    let food = 0;
    let ore = 0;
    let fish = 0;
    for (let dy = -r; dy <= r; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) continue;
      for (let dx = -r; dx <= r; dx++) {
        const n = ny * W + ((x + dx + W) % W);
        fish += fishCap[n];
        if (!isWalkable(terrain[n])) continue;
        food += foodCap[n];
        ore += oreCap[n];
      }
    }
    return { food, ore, fish };
  }

  // ---------- creation ----------

  createCluster(x, y, parent = null, name = null) {
    const id = this.nextClusterId++;
    const hue = (id * 137.508 + 190) % 360;
    if (name) this.usedNames.add(name);
    const cl = {
      id,
      name: name || this.newName(),
      x, y,
      idx: y * this.world.W + x,
      hue,
      color: `hsl(${hue.toFixed(0)} 85% 64%)`,
      food: 0,
      ore: 0,
      fish: 0,
      housing: 0,
      pop: 0,
      peak: 0,
      roadsBuilt: 0, // road tiles cleared by people living here
      births: 0,
      alive: true,
      founded: this.tick,
      parent: parent ? parent.name : null,
      scarcity: 0,
      lastMigration: this.tick,
      field: null,
    };
    this.computeField(cl);
    this.clusters.push(cl);
    return cl;
  }

  spawnCreature(cl, x, y, age = 0, firstLine = null) {
    if (this.creatures.length >= MAX_CREATURES) return null;
    const c = {
      id: this.nextCreatureId++,
      name: personName(this.rand),
      born: cl.name,
      bornAt: this.tick - age,
      done: { food: 0, fish: 0, ore: 0, trips: 0, dist: 0, roads: 0 },
      practice: { food: 0, fish: 0, ore: 0, roads: 0, trade: 0 }, // ticks spent on each job
      story: [],
      x: x + 0.5 + (this.rand() - 0.5) * 0.4,
      y: y + 0.5 + (this.rand() - 0.5) * 0.4,
      cluster: cl,
      age,
      maxAge: Math.floor((YEAR * 5 + this.rand() * YEAR * 4) * this.params.lifespan),
      hunger: 15 + this.rand() * 20,
      carry: 0,
      carryType: 0,
      jobType: 0,
      state: S_IDLE,
      timer: 1 + Math.floor(this.rand() * 8),
      path: null,
      pathI: 0,
      next: -1,
      group: null,
      order: null,
      morale: MORALE_START,
      sulk: 0, // ticks of sulking left
      sulked: false, // true until morale recovers enough to sulk again
      alive: true,
    };
    this.story(c, firstLine || `Born in ${cl.name}`);
    this.creatures.push(c);
    return c;
  }

  foundTribe(x, y, n, food, quiet = false, name = null) {
    const cl = this.createCluster(x, y, null, name);
    cl.food = food;
    for (let k = 0; k < n; k++) {
      this.spawnCreature(cl, x, y, Math.floor(this.rand() * YEAR * 2), `Arrived with the first settlers of ${cl.name}`);
    }
    cl.pop = n;
    if (!quiet) this.log(`A tribe of ${n} settles at ${cl.name}.`, 'found');
    return cl;
  }

  seedInitial(count = 3) {
    const { W, H } = this.world;
    const picks = [];
    for (let k = 0; k < 3000 && picks.length < count; k++) {
      const cands = [];
      for (let j = 0; j < 400; j++) {
        const x = Math.floor(this.rand() * W);
        const y = Math.floor(H * 0.15 + this.rand() * H * 0.7);
        const i = y * W + x;
        if (!this.walkable(i)) continue;
        if (picks.some((p) => this.gridDist(x, y, p.x, p.y) < 40)) continue;
        const r = this.localResources(x, y);
        cands.push({ x, y, s: r.food + r.fish * 0.5 + r.ore * 0.3 });
      }
      if (!cands.length) break;
      cands.sort((a, b) => b.s - a.s);
      picks.push(cands[0]);
    }
    for (const p of picks) this.foundTribe(p.x, p.y, 8, 40);
  }

  // ---------- main loop ----------

  step() {
    this.tick++;
    if (this.tick % 5 === 0) this.regrow();
    const cs = this.creatures;
    for (let k = 0; k < cs.length; k++) {
      const c = cs[k];
      if (!c.alive) continue;
      c.px = c.x; // previous position, for smooth drawing between ticks
      c.py = c.y;
      this.updateCreature(c);
    }
    if (this.tick % 10 === 0) {
      this.updateClusters();
      this.creatures = this.creatures.filter((c) => c.alive);
    }
    if (this.tick % 8 === 0) this.refreshAField();
    if (this.tick % 40 === 0) {
      this.fadeRoads();
      this.recordHistory();
    }
  }

  roadCount() {
    const road = this.world.road;
    let n = 0;
    for (let i = 0; i < road.length; i++) if (road[i] > 0) n++;
    return n;
  }

  // A snapshot every 40 ticks for the graphs.
  recordHistory() {
    let food = 0;
    let fish = 0;
    let ore = 0;
    let clusters = 0;
    for (const cl of this.clusters) {
      if (!cl.alive) continue;
      clusters++;
      food += cl.food;
      fish += cl.fish;
      ore += cl.ore;
    }
    const jobs = { farming: 0, fishing: 0, mining: 0, building: 0, trading: 0, migrating: 0, playing: 0, other: 0 };
    let moraleSum = 0;
    let sulking = 0;
    const ages = new Array(AGE_BANDS).fill(0); // people aged 0, 1, ... 9+ years
    for (const c of this.creatures) {
      if (!c.alive) continue;
      ages[Math.min(AGE_BANDS - 1, Math.floor(c.age / YEAR))]++;
      moraleSum += c.morale;
      if (c.sulk > 0) sulking++;
      if (c.state === S_MIGRATE) jobs.migrating++;
      else if (c.state === S_PLAY) jobs.playing++;
      else if (c.state === S_BUILD || (c.state === S_GOTO && c.jobType === ROAD)) jobs.building++;
      else if (c.state === S_TRADE) jobs.trading++;
      else if (c.state === S_GOTO || c.state === S_HARVEST || (c.state === S_RETURN && c.carry > 0)) {
        if (c.jobType === FOOD) jobs.farming++;
        else if (c.jobType === FISH) jobs.fishing++;
        else if (c.jobType === ORE) jobs.mining++;
        else jobs.other++;
      } else jobs.other++;
    }
    this.history.push({
      t: this.tick,
      pop: this.creatures.length,
      clusters,
      food,
      fish,
      ore,
      births: this.stats.births,
      deaths: this.stats.deaths,
      starved: this.stats.starved,
      lost: this.stats.lost,
      roads: this.roadCount(),
      morale: this.creatures.length ? moraleSum / this.creatures.length : 0,
      sulking,
      ages,
      ...jobs,
    });
    if (this.history.length > 1500) this.history.splice(0, this.history.length - 1500);
  }

  // ---------- climate ----------
  // Per-row climate effects, rebuilt when the harshness slider moves.
  //   cold: 0 at 40° latitude, 1 at 70°.   hot: 1 at the equator, 0 at 22°.
  // Both slow walking and work. Cold makes creatures hungrier, slows food
  // regrowth and keeps stores fresh. Heat spoils stores and dries the land.
  climate() {
    const h = this.params.climate;
    if (this._climateH === h && this._climate) return this._climate;
    const H = this.world.H;
    const c = {
      cold: new Float32Array(H),
      hot: new Float32Array(H),
      speed: new Float32Array(H),
      hunger: new Float32Array(H),
      spoil: new Float32Array(H),
      foodCap: new Float32Array(H),
      foodGrow: new Float32Array(H),
    };
    for (let y = 0; y < H; y++) {
      const lat = Math.abs(90 - ((y + 0.5) / H) * 180);
      const cold = Math.max(0, Math.min(1, (lat - 40) / 30));
      const hot = Math.max(0, Math.min(1, (22 - lat) / 22));
      c.cold[y] = cold;
      c.hot[y] = hot;
      c.speed[y] = Math.max(0.25, 1 - h * (0.45 * cold + 0.35 * hot));
      c.hunger[y] = 1 + h * 0.6 * cold;
      c.spoil[y] = Math.max(0.1, 1 + h * (1.5 * hot - 0.75 * cold));
      c.foodCap[y] = Math.max(0.1, 1 - h * 0.55 * hot);
      c.foodGrow[y] = Math.max(0.1, 1 - h * (0.6 * cold + 0.3 * hot));
    }
    this._climateH = h;
    this._climate = c;
    return c;
  }

  rowOf(c) {
    return Math.min(this.world.H - 1, Math.max(0, Math.floor(c.y)));
  }

  harvestTime(c, type) {
    return Math.ceil(HARVEST_TIME[type] / this.climate().speed[this.rowOf(c)] / this.skill(c, type));
  }

  // How good this person is at a job (1 = beginner, up to 1.5).
  skill(c, type) {
    const k = SKILL_JOBS[type];
    return k && c.practice ? skillLevel(c.practice[k], k) : 1;
  }

  // How much they can carry on this kind of job.
  carryFor(c, type) {
    return Math.max(1, Math.floor(this.params.carry * this.skill(c, type)));
  }

  practise(c, key = null) {
    const k = key || SKILL_JOBS[c.jobType];
    if (!k) return;
    const pr = c.practice || (c.practice = { food: 0, fish: 0, ore: 0, roads: 0 });
    const before = pr[k] || 0;
    pr[k] = before + 1;
    const was = skillName(before, k);
    const now = skillName(before + 1, k);
    if (now !== was) this.story(c, now === 'Good' ? `Got good at ${SKILL_NAMES[k].toLowerCase()}` : `Became quite good at ${SKILL_NAMES[k].toLowerCase()}`);
  }

  climateName(y) {
    const c = this.climate();
    const cold = c.cold[y];
    const hot = c.hot[y];
    if (cold > 0.66) return 'Frigid';
    if (cold > 0.2) return 'Cold';
    if (hot > 0.66) return 'Scorching';
    if (hot > 0.2) return 'Hot';
    return 'Temperate';
  }

  seasonFactor(y) {
    const phase = Math.sin(((this.tick % YEAR) / YEAR) * Math.PI * 2);
    const hemi = y < this.world.H / 2 ? 1 : -1;
    return Math.max(0, 1 + this.params.seasons * phase * hemi);
  }

  regrow() {
    const { W, H, food, foodCap, ore, oreCap, fish, fishCap, terrain } = this.world;
    const clim = this.climate();
    const g = 0.00022 * 5 * this.params.regrowth;
    const go = 0.00005 * 5 * this.params.regrowth;
    const gf = 0.0009 * 5 * this.params.regrowth; // fish breed about 4x faster than food regrows
    for (let y = 0; y < H; y++) {
      const season = this.seasonFactor(y);
      const sf = season * g * clim.foodGrow[y];
      const capMul = clim.foodCap[y]; // hot land is drier: less food grows there
      const sff = (0.5 + 0.5 * season) * gf; // seasons matter less at sea
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        if (terrain[i] === T.WATER) {
          const cap = fishCap[i];
          if (cap > 0 && fish[i] < cap) fish[i] = Math.min(cap, fish[i] + cap * sff);
          continue;
        }
        if (!isWalkable(terrain[i])) continue;
        const fc = foodCap[i] * capMul;
        if (fc > 0 && food[i] < fc) food[i] = Math.min(fc, food[i] + foodCap[i] * sf);
        else if (food[i] > fc) food[i] -= (food[i] - fc) * 0.02; // drying out
        const oc = oreCap[i];
        if (oc > 0 && ore[i] < oc) ore[i] = Math.min(oc, ore[i] + oc * go);
      }
    }
  }

  // A creature that was promised to a migration group but won't arrive.
  leaveGroup(c) {
    const g = c.order || c.group;
    if (g) g.remaining--;
    c.order = null;
    c.group = null;
  }

  kill(c, cause) {
    if (!c.alive) return;
    c.alive = false;
    c.cause = cause;
    c.diedAt = this.tick;
    if (c.story) this.story(c, CAUSES[cause] || 'Died');
    this.leaveGroup(c);
    this.stats.deaths++;
    if (cause === 'starved') this.stats.starved++;
    else if (cause === 'old') this.stats.oldAge++;
    else if (cause === 'drowned') this.stats.drowned++;
    else if (cause === 'wilds') this.stats.lost++;
    else this.stats.killed++;
  }

  // Moves toward the centre of tile idx. Returns true on arrival.
  moveTo(c, idx) {
    const { W, terrain } = this.world;
    const tx = (idx % W) + 0.5;
    const ty = ((idx / W) | 0) + 0.5;
    const at = this.tileOf(c);
    const ground = this.world.road[at] > 0 ? ROAD_SPEED : TERRAIN_SPEED[terrain[at]];
    const step = BASE_SPEED * this.params.speed * ground * this.climate().speed[this.rowOf(c)];
    let dx = tx - c.x;
    if (dx > W / 2) dx -= W;
    else if (dx < -W / 2) dx += W;
    const dy = ty - c.y;
    const d = Math.hypot(dx, dy);
    if (d <= step) {
      c.x = tx;
      c.y = ty;
      if (c.done) c.done.dist += d;
      if (terrain[idx] !== T.WATER) this.tread(idx);
      return true;
    }
    if (c.done) c.done.dist += step;
    c.x = (c.x + (dx / d) * step + W) % W;
    c.y += (dy / d) * step;
    return false;
  }

  updateCreature(c) {
    const p = this.params;
    c.age++;
    if (c.age === PARTY_AGE) this.party(c);
    c.hunger += 0.16 * p.metabolism * this.climate().hunger[this.rowOf(c)];
    this.updateMorale(c);
    if (c.hunger > (c.sulk > 0 ? 72 : 60) && !this.skipsMeal(c)) this.eatCarried(c);
    if (c.hunger >= 100) return this.kill(c, 'starved');
    if (c.age > c.maxAge) return this.kill(c, 'old');
    if (p.wilds > 0 && this.rand() < WILDS_RISK * p.wilds && this.inWilds(c)) return this.kill(c, 'wilds');

    if (
      c.state === S_GOTO || c.state === S_HARVEST || c.state === S_BUILD ||
      (c.state === S_RETURN && c.carry > 0 && c.carryType === c.jobType)
    ) this.practise(c);
    switch (c.state) {
      case S_IDLE: return this.doIdle(c);
      case S_GOTO: return this.doGoto(c);
      case S_HARVEST: return this.doHarvest(c);
      case S_RETURN: return this.doReturn(c);
      case S_MIGRATE: return this.doMigrate(c);
      case S_WANDER: return this.doWander(c);
      case S_PLAY: return this.doPlay(c);
      case S_BUILD: return this.doBuild(c);
      case S_TRADE: return this.doTrade(c);
    }
  }

  // Someone turned 10: their settlement throws a little party.
  party(c) {
    const cl = c.cluster;
    if (!cl || !cl.alive) return;
    this.story(c, `Turned 10, and ${cl.name} threw a party`);
    this.log(`${c.name} turns 10, and ${cl.name} throws a party! 🎆`, 'info');
    if (this.parties.length < 20) this.parties.push({ x: cl.x + 0.5, y: cl.y + 0.5, seed: c.id });
    // Everyone in town or close by joins the fun for a few days (and sparkles).
    for (const o of this.creatures) {
      if (!o.alive || o.state === S_MIGRATE) continue;
      if (this.gridDist(Math.floor(o.x), Math.floor(o.y), cl.x, cl.y) > 3) continue;
      this.startPlay(o);
      o.timer += 6;
      o.morale = Math.min(100, o.morale + 10);
    }
  }

  updateMorale(c) {
    let m = c.morale;
    if (c.state === S_PLAY) m += 1.2;
    else if (c.state === S_IDLE) m -= 0.01;
    else m -= 0.055; // working and travelling wear them down
    if (c.hunger < 35) m += 0.03;
    else if (c.hunger > 65) m -= 0.1;
    c.morale = m < 0 ? 0 : m > 100 ? 100 : m;
    // Low morale brings a short sulk. It ends by itself, and they can't sulk
    // again until their spirits have recovered.
    if (c.sulk > 0) c.sulk--;
    if (!c.sulked && c.morale < SULK_BELOW) {
      c.sulk = SULK_TICKS;
      c.sulked = true;
    } else if (c.sulked && c.morale > SULK_RECOVER) c.sulked = false;
  }

  // A sulking creature sometimes skips a meal - but never when really hungry.
  skipsMeal(c) {
    return c.sulk > 0 && c.hunger < 85 && this.rand() < 0.4;
  }

  startPlay(c) {
    c.state = S_PLAY;
    c.timer = 10 + Math.floor(this.rand() * 10);
    c.next = -1;
  }

  // Hop around near home until play time is over.
  doPlay(c) {
    const cl = c.cluster;
    if (!cl || !cl.alive) return this.rehome(c);
    if (--c.timer <= 0) {
      c.state = S_RETURN;
      c.next = -1;
      return;
    }
    if (c.next < 0) {
      // Hop to a neighbouring tile that stays within 2 of home.
      const { W, H } = this.world;
      const here = this.tileOf(c);
      const x = here % W;
      const y = (here / W) | 0;
      for (let tries = 0; tries < 4 && c.next < 0; tries++) {
        const k = Math.floor(this.rand() * 8);
        const ny = y + DY[k];
        if (ny < 0 || ny >= H) continue;
        const nx = (x + DX[k] + W) % W;
        const n = ny * W + nx;
        if (this.walkable(n) && this.diagonalOk(x, y, k, false) && this.gridDist(nx, ny, cl.x, cl.y) <= 2) c.next = n;
      }
      if (c.next < 0) c.next = here;
    }
    if (this.moveTo(c, c.next)) c.next = -1;
  }

  doIdle(c) {
    const cl = c.cluster;
    if (!cl || !cl.alive) return this.rehome(c);
    if (--c.timer > 0) return;
    if (c.hunger > 40 && !this.skipsMeal(c)) this.eatFromStore(c, cl);
    if (c.order) return this.departMigration(c);
    // Hungry people (still hungry after the store) go straight for food.
    if (c.hunger > HUNGRY) return this.chooseJob(c, true);
    // Play or work? The glummer they are, the likelier they play - unless
    // the settlement is close to running out of food and they're coping.
    const famine = this.edible(cl) < cl.pop && c.morale > 30;
    const pPlay = c.morale < 60 ? 0.15 + (60 - c.morale) / 60 : 0.04;
    if (!famine && this.rand() < pPlay) return this.startPlay(c);
    // When there's food to spare, some clear roads where people walk most.
    const p = this.params;
    if (!famine && p.roads > 0 && this.edible(cl) > cl.pop * 4 && this.rand() < 0.008 * p.roads && this.startBuild(c)) return;
    this.chooseJob(c);
  }

  startBuild(c) {
    const cl = c.cluster;
    if (this.tick < (cl.nextRoadLook || 0)) return false;
    const plans = cl.roadPlans || (cl.roadPlans = []);
    // Drop plans that are finished, too old, or lead somewhere gone.
    for (let j = plans.length - 1; j >= 0; j--) {
      const pl = plans[j];
      if (
        this.planCleared(pl) >= pl.route.length ||
        this.tick - pl.made > 3 * YEAR ||
        pl.route.some((i) => !this.walkable(i))
      ) plans.splice(j, 1);
    }
    let plan = null;
    let k = -1;
    for (const pl of plans) {
      k = this.nextPlanTile(pl);
      if (k >= 0) {
        plan = pl;
        break;
      }
    }
    // Camps and villages work on one road at a time, towns and cities two.
    if (!plan && plans.length < (cl.pop >= 30 ? 2 : 1)) {
      plan = this.makeRoadPlan(cl);
      if (plan) k = this.nextPlanTile(plan);
    }
    if (!plan || k < 0) {
      cl.nextRoadLook = this.tick + 40; // nothing to clear; look again in 10 days
      return false;
    }
    plan.claims[plan.route[k]] = this.tick;
    if (!plan.id) plan.id = this.nextRoadId++; // plans from older saves
    c.roadId = plan.id;
    c.roadPrev = k > 0 ? plan.route[k - 1] : plan.from ?? cl.idx;
    c.jobType = ROAD;
    c.roadTo = plan.type;
    c.path = plan.route.slice(0, k + 1);
    c.pathI = 0;
    c.next = -1;
    c.state = S_GOTO;
    return true;
  }

  // Clear the ground here into road, then head home.
  doBuild(c) {
    if (--c.timer > 0) return;
    const i = this.tileOf(c);
    if (this.world.road[i] <= 0 && this.walkable(i)) {
      this.world.road[i] = 1;
      this.world.wear[i] = 0;
      this.world.roadId[i] = c.roadId || 0;
      this.world.roadPrev[i] = c.roadPrev >= 0 ? c.roadPrev + 1 : 0;
      this.roadVersion++;
      this.stats.roads++;
      if (c.cluster) c.cluster.roadsBuilt = (c.cluster.roadsBuilt || 0) + 1;
      if (c.done) {
        if (!c.done.roads && c.cluster) this.story(c, `Cleared a first stretch of road near ${c.cluster.name}`);
        c.done.roads = (c.done.roads || 0) + 1;
      }
      const cl = c.cluster;
      for (const pl of (cl && cl.roadPlans) || []) {
        if (!pl.route.includes(i)) continue;
        delete pl.claims[i];
        if (this.planCleared(pl) >= pl.route.length) {
          const what = ROAD_TO[pl.type] || 'work';
          this.story(c, `Finished the road from ${cl.name} to the ${what}`);
          this.log(`${cl.name} finishes a road to its ${what}.`, 'info');
          cl.roadPlans.splice(cl.roadPlans.indexOf(pl), 1);
        }
        break;
      }
    }
    c.state = S_RETURN;
    c.next = -1;
  }

  chooseJob(c, hungry = false) {
    const cl = c.cluster;
    const ratio = this.edible(cl) / Math.max(1, cl.pop);
    let pFood = ratio < 3 ? 0.9 : ratio > 12 ? 0.3 : 0.65;
    // With plenty of ore in store, nobody mines - not even for lack of food.
    // Hungry people only look for food, and will go a bit farther for it.
    const noOre = hungry || cl.ore > 10 + cl.pop * 0.5;
    if (noOre) pFood = 1;
    const here = this.tileOf(c);
    const radius = Math.round(this.params.vision);
    const wantFood = this.rand() < pFood;
    const job = wantFood
      ? this.findMeal(here, radius) ||
        (hungry ? this.findMeal(here, Math.round(radius * 1.5)) : null) ||
        (noOre ? null : this.findResource(here, ORE, radius))
      : this.findResource(here, ORE, radius) || this.findMeal(here, radius);
    if (job) {
      c.jobType = job.type;
      c.path = job.path;
      c.pathI = 0;
      c.next = -1;
      if (job.path.length === 0) {
        c.state = S_HARVEST;
        c.timer = this.harvestTime(c, job.type);
      } else {
        c.state = S_GOTO;
      }
    } else {
      cl.scarcity += 1;
      c.state = S_WANDER;
      c.timer = 20 + Math.floor(this.rand() * 25);
      c.next = -1;
    }
  }

  // Food or fish, whichever is closer. Fishing wins ties because it is quicker.
  findMeal(here, radius) {
    const food = this.findResource(here, FOOD, radius);
    const fish = this.findResource(here, FISH, food ? Math.min(radius, food.path.length) : radius);
    if (fish && (!food || fish.path.length <= food.path.length)) return fish;
    return food;
  }

  doGoto(c) {
    const next = c.path[c.pathI];
    if (!this.walkable(next)) {
      c.state = S_RETURN;
      c.next = -1;
      return;
    }
    if (this.moveTo(c, next)) {
      c.pathI++;
      if (c.pathI >= c.path.length) {
        c.state = c.jobType === ROAD ? S_BUILD : S_HARVEST;
        c.timer = this.harvestTime(c, c.jobType);
        c.path = null;
      }
    }
  }

  doHarvest(c) {
    if (--c.timer > 0) return;
    const i = this.tileOf(c);
    const type = c.jobType;
    const room = Math.max(0, this.carryFor(c, type) - (c.carryType === type ? c.carry : 0));
    let amt = 0;
    if (type === FISH) {
      // Fish from the shore, working the neighbouring waters until full.
      const fish = this.world.fish;
      let w;
      while (amt < room && (w = this.fishNear(i)) >= 0) {
        const take = Math.min(room - amt, Math.floor(fish[w]));
        fish[w] -= take;
        amt += take;
      }
    } else {
      const store = type === FOOD ? this.world.food : this.world.ore;
      amt = Math.min(room, Math.floor(store[i]));
      store[i] -= amt;
    }
    if (amt > 0) {
      c.harvestAt = i;
      if (c.done) c.done[type === FOOD ? 'food' : type === FISH ? 'fish' : 'ore'] += amt;
      if (c.carryType !== type) c.carry = 0;
      c.carry += amt;
      c.carryType = type;
      if (c.hunger > 50) this.eatCarried(c);
    } else if (!c.retried) {
      // Someone beat us to it - look around once more from here.
      c.retried = true;
      const job = this.findResource(i, type, Math.ceil(this.params.vision / 2));
      if (job && job.path.length) {
        c.path = job.path;
        c.pathI = 0;
        c.state = S_GOTO;
        return;
      }
    }
    c.retried = false;
    c.state = S_RETURN;
    c.next = -1;
  }

  doReturn(c) {
    const cl = c.cluster;
    if (!cl || !cl.alive) return this.rehome(c);
    const f = cl.field;
    const here = this.tileOf(c);
    if (f[here] === 0) {
      if (this.moveTo(c, cl.idx)) {
        this.deposit(c, cl);
        c.state = S_IDLE;
        c.timer = 2 + Math.floor(this.rand() * 6);
        c.next = -1;
      }
      return;
    }
    if (f[here] === FAR) return this.rehome(c);
    if (c.next < 0 || !this.walkable(c.next)) {
      const { W, H } = this.world;
      const x = here % W;
      const y = (here / W) | 0;
      let best = -1;
      let bd = f[here];
      for (let k = 0; k < 8; k++) {
        const ny = y + DY[k];
        if (ny < 0 || ny >= H) continue;
        const n = ny * W + ((x + DX[k] + W) % W);
        if (f[n] < bd && this.diagonalOk(x, y, k, false)) {
          bd = f[n];
          best = n;
        }
      }
      if (best < 0) return this.rehome(c);
      c.next = best;
    }
    if (this.moveTo(c, c.next)) c.next = -1;
  }

  doWander(c) {
    const here = this.tileOf(c);
    if (this.walkable(here)) {
      const type = this.world.food[here] >= 1 ? FOOD : this.fishNear(here) >= 0 ? FISH : 0;
      if (type) {
        c.jobType = type;
        c.state = S_HARVEST;
        c.timer = this.harvestTime(c, type);
        return;
      }
    }
    if (--c.timer <= 0) {
      c.state = S_RETURN;
      c.next = -1;
      return;
    }
    if (c.next < 0) {
      const { W, H } = this.world;
      const x = here % W;
      const y = (here / W) | 0;
      const f = c.cluster && c.cluster.alive ? c.cluster.field : null;
      let best = -1;
      let bs = -Infinity;
      for (let k = 0; k < 8; k++) {
        const ny = y + DY[k];
        if (ny < 0 || ny >= H) continue;
        const n = ny * W + ((x + DX[k] + W) % W);
        if (!this.walkable(n) || !this.diagonalOk(x, y, k, false)) continue;
        // Prefer heading away from home, with some randomness.
        const s = (f ? f[n] - f[here] : 0) + this.rand() * 1.5;
        if (s > bs) {
          bs = s;
          best = n;
        }
      }
      if (best < 0) {
        c.state = S_RETURN;
        return;
      }
      c.next = best;
    }
    if (this.moveTo(c, c.next)) c.next = -1;
  }

  // A creature whose home is gone joins a nearby settlement, or founds one.
  rehome(c) {
    const here = this.tileOf(c);
    const { W } = this.world;
    const x = here % W;
    const y = (here / W) | 0;
    let best = null;
    let bd = 25 * STEP_COST; // within about 25 steps
    for (const cl of this.clusters) {
      if (!cl.alive) continue;
      const d = cl.field[here];
      if (d < bd) {
        bd = d;
        best = cl;
      }
    }
    this.leaveGroup(c);
    if (best) {
      if (c.cluster !== best) this.story(c, `Moved to ${best.name}`);
      c.cluster = best;
      c.state = S_RETURN;
      c.next = -1;
      return;
    }
    if (this.walkable(here)) {
      const cl = this.createCluster(x, y);
      cl.pop = 1;
      c.cluster = cl;
      this.story(c, `Founded ${cl.name} on their own`);
      this.deposit(c, cl);
      c.state = S_IDLE;
      c.timer = 3;
      this.log(`Survivors found a new home: ${cl.name}.`, 'found');
      return;
    }
    // Stranded in the water - nothing to do but drown.
    this.kill(c, 'drowned');
  }

  // ---------- migration ----------

  updateClusters() {
    const p = this.params;
    for (const cl of this.clusters) cl.pop = 0;
    for (const c of this.creatures) {
      if (c.alive && c.cluster && c.state !== S_MIGRATE) c.cluster.pop++;
    }
    for (const cl of this.clusters) {
      if (!cl.alive) continue;
      // Spoilage: faster in the heat, slower in the cold. Fish spoil faster than food.
      const spoil = this.climate().spoil[cl.y];
      cl.food *= 1 - 0.007 * spoil;
      cl.fish *= 1 - 0.015 * spoil;
      cl.scarcity *= 0.95;
      if (cl.pop > cl.peak) cl.peak = cl.pop;
      const cap = 8 + cl.housing;

      // Build more housing with ore when nearly full.
      if (cl.ore >= 6 && cl.pop >= cap - 3) {
        cl.ore -= 6;
        cl.housing += 2;
      }

      // Births.
      if (cl.pop >= 2 && cl.pop < cap && this.edible(cl) >= 8 + cl.pop * 1.5 && this.rand() < 0.18 * p.birthRate) {
        const c = this.spawnCreature(cl, cl.x, cl.y);
        if (c) {
          this.spendFood(cl, 6);
          cl.pop++;
          cl.births++;
          this.stats.births++;
        }
      }

      this.tryMigrate(cl);
      this.tryTrade(cl);

      if (cl.pop === 0 && this.tick - cl.founded > 30 && !this.groups.some((g) => g.cluster === cl && g.remaining > 0)) {
        this.destroyCluster(cl, `${cl.name} has been abandoned.`, 'death');
      }
    }
    this.groups = this.groups.filter((g) => g.remaining > 0);
  }

  clusterById(id) {
    for (const cl of this.clusters) if (cl.id === id) return cl;
    return null;
  }

  // Send a caravan of food (or fish) to the neighbour that needs it most.
  tryTrade(cl) {
    const p = this.params;
    if (p.trade <= 0 || cl.pop < 6 || this.tick < (cl.nextTrade || 0)) return;
    cl.nextTrade = this.tick + Math.round(TRADE_EVERY / p.trade) + Math.floor(this.rand() * 8);
    const spare = this.edible(cl) - TRADE_RICH * cl.pop;
    if (spare < 12) return;
    // Who is already getting a caravan from us?
    const busy = new Set();
    for (const c of this.creatures) if (c.alive && c.trade && c.trade.from === cl.id) busy.add(c.trade.to);
    let best = null;
    let bestScore = 0;
    for (const o of this.clusters) {
      if (!o.alive || o === cl || busy.has(o.id)) continue;
      const need = TRADE_POOR * o.pop - this.edible(o);
      if (need <= 0) continue;
      const d = cl.field[o.idx];
      if (d === FAR || d > TRADE_RANGE * STEP_COST) continue;
      const ties = (cl.ties && cl.ties[o.id]) || 0;
      const score = (need / (1 + d / (20 * STEP_COST))) * (1 + Math.min(ties, 20) * 0.1);
      if (score > bestScore) {
        bestScore = score;
        best = o;
      }
    }
    if (!best) return;
    const crew = this.creatures.filter((c) => c.alive && c.cluster === cl && c.state === S_IDLE && !c.order && c.sulk <= 0 && c.hunger < 50);
    if (crew.length < 2) return;
    const path = this.findPath(cl.idx, best.idx, false);
    if (!path || !path.length) return;
    const type = cl.food >= cl.fish ? FOOD : FISH;
    const n = Math.min(crew.length, 2 + (this.rand() < 0.5 ? 1 : 0));
    let sent = 0;
    for (let k = 0; k < n; k++) {
      const c = crew[k];
      const have = type === FOOD ? cl.food : cl.fish;
      // A double load, more for practised traders.
      const trader = c.practice ? skillLevel(c.practice.trade, 'trade') : 1;
      const load = Math.min(Math.floor(this.params.carry * 2 * trader), Math.floor(Math.min(have, spare - sent)));
      if (load < 1) break;
      if (type === FOOD) cl.food -= load;
      else cl.fish -= load;
      sent += load;
      c.carry = load;
      c.carryType = type;
      c.trade = { from: cl.id, to: best.id, back: false, lead: k === 0 };
      c.state = S_TRADE;
      c.path = path;
      c.pathI = 0;
      c.next = -1;
      c.harvestAt = -1;
      this.story(c, `Carried ${load} ${type === FOOD ? 'food' : 'fish'} to ${best.name} in a caravan`);
    }
    if (!sent) return;
    cl.tradeSent = (cl.tradeSent || 0) + 1;
    this.log(`A caravan leaves ${cl.name} for ${best.name} with ${sent} ${type === FOOD ? 'food' : 'fish'}.`, 'info');
  }

  doTrade(c) {
    const tr = c.trade;
    if (!tr || !c.path) return this.endTrade(c);
    if (c.pathI >= c.path.length) {
      if (tr.back) return this.tradeHome(c);
      // At the neighbour's: a few days of bartering before heading home.
      if (tr.barter === undefined) tr.barter = BARTER_TICKS;
      if (tr.barter > 0) {
        tr.barter--;
        this.practise(c, 'trade');
        return;
      }
      return this.tradeArrive(c);
    }
    const next = c.path[c.pathI];
    if (!this.walkable(next)) return this.endTrade(c); // the way is gone
    if (this.moveTo(c, next)) c.pathI++;
  }

  // At the neighbour's: hand over the goods, pick up spare ore, head home.
  tradeArrive(c) {
    const tr = c.trade;
    const to = this.clusterById(tr.to);
    const from = this.clusterById(tr.from);
    if (to && to.alive) {
      const amt = c.carry;
      if (c.carryType === FOOD) to.food += amt;
      else if (c.carryType === FISH) to.fish += amt;
      c.carry = 0;
      c.carryType = 0;
      to.tradeGot = (to.tradeGot || 0) + (tr.lead ? 1 : 0);
      // Friendship grows both ways.
      if (from) {
        (to.ties || (to.ties = {}))[from.id] = ((to.ties && to.ties[from.id]) || 0) + 1;
        (from.ties || (from.ties = {}))[to.id] = ((from.ties && from.ties[to.id]) || 0) + 1;
      }
      c.morale = Math.min(100, c.morale + 6); // it feels good to help
      if (tr.lead) {
        for (const o of this.creatures) {
          if (o.alive && o.cluster === to && o.state !== S_MIGRATE) o.morale = Math.min(100, o.morale + 8);
        }
        this.log(`${to.name} welcomes a caravan from ${from ? from.name : 'afar'}.`, 'info');
      }
      // Bring back ore they can spare.
      const extra = Math.floor(to.ore - (10 + to.pop * 0.5));
      if (extra >= 1) {
        const take = Math.min(extra, this.carryFor(c, ORE));
        to.ore -= take;
        c.carry = take;
        c.carryType = ORE;
      }
    }
    tr.back = true;
    c.path = c.path.slice().reverse();
    c.pathI = 0;
    c.next = -1;
  }

  tradeHome(c) {
    const home = c.cluster;
    if (home && home.alive) {
      this.deposit(c, home);
      c.trade = null;
      c.path = null;
      c.state = S_IDLE;
      c.timer = 4;
      return;
    }
    this.endTrade(c);
  }

  // Something went wrong (a town gone, the way cut): find a home nearby.
  endTrade(c) {
    c.trade = null;
    c.path = null;
    this.rehome(c);
  }

  tryMigrate(cl) {
    const p = this.params;
    if (p.migration <= 0 || cl.pop < 8) return;
    const cap = 8 + cl.housing;
    // Migration pressure: crowding, hunger, scarce land nearby, or sheer size.
    let pressure = 0;
    if (cl.pop >= cap - 2) pressure += 0.6;
    if (cl.scarcity > 6) pressure += 0.6;
    if (this.edible(cl) < cl.pop * 3) pressure += 0.4;
    if (cl.pop > 25) pressure += (cl.pop - 25) / 40;
    if (pressure <= 0) return;
    if (this.tick - cl.lastMigration < 350 / p.migration) return;
    if (this.edible(cl) < 12) return;
    if (this.rand() > 0.25 * p.migration * Math.min(1, pressure)) return;
    cl.lastMigration = this.tick;

    const boat = cl.ore >= 15;
    const site = this.chooseSite(cl, boat);
    if (!site) return;
    if (site.boat) cl.ore -= 10;

    const members = this.creatures.filter((c) => c.alive && c.cluster === cl && c.state !== S_MIGRATE && !c.order);
    const k = Math.min(Math.floor(cl.pop * 0.4), 3 + Math.floor(this.rand() * 5));
    if (k < 3) return;
    for (let j = members.length - 1; j > 0; j--) {
      const r = Math.floor(this.rand() * (j + 1));
      [members[j], members[r]] = [members[r], members[j]];
    }
    const group = {
      origin: cl,
      target: site.idx,
      tx: site.idx % this.world.W,
      ty: (site.idx / this.world.W) | 0,
      path: site.path,
      boat: site.boat,
      cluster: null,
      remaining: k,
      size: k,
    };
    this.groups.push(group);
    for (let j = 0; j < k; j++) members[j].order = group;
    this.log(`${k} settlers prepare to leave ${cl.name}${site.boat ? ' by boat' : ''}.`, 'migrate');
  }

  chooseSite(cl, boat) {
    const { W, H } = this.world;
    let best = -1;
    let bestScore = -Infinity;
    let bestLand = true;
    for (let k = 0; k < 250; k++) {
      const x = Math.floor(this.rand() * W);
      const y = Math.floor(H * 0.06 + this.rand() * H * 0.88);
      const i = y * W + x;
      if (!this.walkable(i)) continue;
      const d = cl.field[i];
      let travel;
      let land = true;
      if (d !== FAR) travel = d / STEP_COST; // in steps of open ground
      else if (boat) {
        travel = this.gridDist(cl.x, cl.y, x, y) * 1.5;
        land = false;
      } else continue;
      if (travel < 10 || travel > (land ? 90 : 140)) continue;
      if (this.nearestCluster(x, y, 10)) continue;
      if (this.groups.some((g) => g.remaining > 0 && this.gridDist(g.tx, g.ty, x, y) < 10)) continue;
      const r = this.localResources(x, y);
      // Coastal fishing spots count a bit less; harsh climates count against a site.
      const clim = this.climate();
      const meals = (r.food * clim.foodCap[y] + r.fish * 0.6) * (0.4 + 0.6 * clim.speed[y]);
      if (meals < 40) continue;
      const score = meals + r.ore * 0.4 - travel * 0.8 + this.rand() * 20;
      if (score > bestScore) {
        bestScore = score;
        best = i;
        bestLand = land;
      }
    }
    if (best < 0) return null;
    const path = this.findPath(cl.idx, best, !bestLand);
    if (!path) return null;
    const usesWater = path.some((i) => this.world.terrain[i] === T.WATER);
    return { idx: best, path, boat: usesWater };
  }

  departMigration(c) {
    const g = c.order;
    c.order = null;
    c.group = g;
    c.state = S_MIGRATE;
    c.path = g.path;
    c.pathI = 0;
    c.next = -1;
    const cl = c.cluster;
    this.story(c, `Left ${cl.name} with ${g.size || 'a group of'} settlers${g.boat ? ', by boat' : ''}`);
    const take = Math.min(4, Math.floor(cl.food * 0.12));
    cl.food -= take;
    c.carry = take;
    c.carryType = take > 0 ? FOOD : 0;
  }

  doMigrate(c) {
    const g = c.group;
    // Hungry with nothing left to eat: stop and gather or fish close by.
    if (c.forage > 0) {
      if (--c.forage === 0) this.forageOnRoute(c);
      return;
    }
    const boatLeaving = g.departAt !== undefined && g.boardAt === c.pathI;
    if (c.hunger > 60 && !boatLeaving && !this.hasMeal(c) && this.tick >= (c.nextForage || 0)) {
      c.nextForage = this.tick + 8; // don't look every tick
      if (this.forageSpot(this.tileOf(c))) {
        c.forage = 6;
        return;
      }
    }
    if (c.pathI >= c.path.length) return this.arrive(c);
    const next = c.path[c.pathI];
    const t = this.world.terrain[next];
    if (t === T.ICE || (t === T.WATER && !g.boat)) return this.arrive(c);
    // At the water's edge the group shares one boat: wait for everyone.
    if (t === T.WATER && c.aboard !== c.pathI && this.world.terrain[this.tileOf(c)] !== T.WATER && !this.readyToSail(c, g)) return;
    if (this.moveTo(c, next)) c.pathI++;
  }

  // Boarding: the boat waits at the shore until the whole group is aboard,
  // then they all set off on the same tick (so they travel together).
  // After 40 days it leaves without stragglers, who then head back.
  readyToSail(c, g) {
    const k = c.pathI;
    const gone = g.sailed && g.sailed.some((s) => s.k === k && this.tick > s.at);
    if (gone) {
      // Missed the boat.
      this.story(c, 'Missed the boat and turned back');
      c.path = null;
      this.rehome(c);
      return false;
    }
    if (g.departAt !== undefined && g.boardAt === k && this.tick >= g.departAt) {
      c.aboard = k; // on the boat: no more waiting at this shore
      return true;
    }
    if (g.departAt !== undefined && g.boardAt === k) return false;
    if (g.boardAt !== k) {
      g.boardAt = k;
      g.waitFrom = this.tick;
      g.departAt = undefined;
    }
    if (this.tick % 4 !== 0) return false;
    let all = true;
    for (const o of this.creatures) {
      if (!o.alive || (o.group !== g && o.order !== g)) continue;
      if (o.group !== g || o.state !== S_MIGRATE || o.pathI !== k || o.forage > 0) {
        all = false;
        break;
      }
    }
    if (all || this.tick - g.waitFrom > 160) {
      g.departAt = this.tick + 1;
      (g.sailed || (g.sailed = [])).push({ k, at: g.departAt });
    }
    return false;
  }

  hasMeal(c) {
    return c.carry >= 1 && (c.carryType === FOOD || c.carryType === FISH);
  }

  // Food on this tile or the 8 around it, or fish in the waters next to it.
  forageSpot(i) {
    const { W, H, food } = this.world;
    if (!this.walkable(i)) return null; // out on a boat
    const x = i % W;
    const y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const j = ny * W + ((x + dx + W) % W);
        if (this.walkable(j) && food[j] >= 1) return { type: FOOD, i: j };
      }
    }
    const w = this.fishNear(i);
    return w >= 0 ? { type: FISH, i: w } : null;
  }

  forageOnRoute(c) {
    const spot = this.forageSpot(this.tileOf(c));
    if (!spot) return;
    const store = spot.type === FOOD ? this.world.food : this.world.fish;
    const amt = Math.min(Math.max(1, Math.floor(this.params.carry)), Math.floor(store[spot.i]));
    if (amt < 1) return;
    store[spot.i] -= amt;
    if (c.carryType !== spot.type) c.carry = 0;
    c.carry += amt;
    c.carryType = spot.type;
    if (c.done) c.done[spot.type === FOOD ? 'food' : 'fish'] += amt;
    while (c.hunger > 30 && this.hasMeal(c)) this.eatCarried(c);
    if (!c.foraged) {
      c.foraged = true;
      this.story(c, spot.type === FISH ? 'Fished along the way to stay fed' : 'Foraged along the way to stay fed');
    }
  }

  arrive(c) {
    const g = c.group;
    const here = this.tileOf(c);
    const { W } = this.world;
    g.remaining--;
    c.group = null;
    c.path = null;
    let founder = false;
    if (!g.cluster || !g.cluster.alive) {
      const near = this.nearestCluster(here % W, (here / W) | 0, 5);
      if (near) g.cluster = near;
      else if (this.walkable(here)) {
        g.cluster = this.createCluster(here % W, (here / W) | 0, g.origin);
        g.newTown = true;
        founder = true;
        this.log(`Settlers from ${g.origin.name} found ${g.cluster.name}.`, 'found');
      }
    }
    if (!g.cluster) return this.rehome(c);
    this.story(
      c,
      founder ? `Founded ${g.cluster.name}` : g.newTown ? `Helped settle ${g.cluster.name}` : `Settled in ${g.cluster.name}`,
    );
    c.cluster = g.cluster;
    // Journey's end: settling in lifts their spirits (founding a town most of all).
    c.morale = Math.min(100, c.morale + (founder ? 30 : 20));
    this.deposit(c, g.cluster);
    c.state = S_RETURN;
    c.next = -1;
  }

  destroyCluster(cl, msg, kind = 'death') {
    for (const c of this.creatures) {
      if (c.alive && c.cluster === cl && c.story) this.story(c, `Lost their home when ${cl.name} was destroyed`);
    }
    cl.alive = false;
    cl.field = null; // no longer needed; frees memory
    this.ruins.push({ x: cl.x, y: cl.y, name: cl.name, t: this.tick });
    if (this.ruins.length > 200) this.ruins.shift();
    if (msg) this.log(msg, kind);
  }

  // ---------- planet changes & player tools ----------

  setSeaLevel(sea) {
    const w = this.world;
    classifyTiles(w, sea);
    this.refreshFish();
    colorize(w);
    this.afterTerrainChange('The sea swallows');
  }

  // Water changed shape: recompute where fish live. Newly flooded shallows
  // start partly stocked.
  refreshFish() {
    const w = this.world;
    computeFishCaps(w);
    for (let i = 0; i < w.fish.length; i++) {
      const cap = w.fishCap[i];
      w.fish[i] = Math.min(cap, w.fish[i] > 0 ? w.fish[i] : cap * 0.3);
    }
  }

  afterTerrainChange(floodVerb) {
    // Flooded or frozen ground loses its road.
    const { road, wear, terrain } = this.world;
    for (let i = 0; i < road.length; i++) {
      if ((road[i] > 0 || wear[i] > 0) && !isWalkable(terrain[i])) {
        road[i] = 0;
        wear[i] = 0;
      }
    }
    this.roadVersion++;
    for (const cl of this.clusters) {
      if (cl.alive && !this.walkable(cl.idx)) this.destroyCluster(cl, `${floodVerb} ${cl.name}.`, 'death');
    }
    for (const cl of this.clusters) if (cl.alive) this.computeField(cl);
    for (const c of this.creatures) {
      if (!c.alive) continue;
      const t = this.world.terrain[this.tileOf(c)];
      const boating = c.state === S_MIGRATE && c.group && c.group.boat && t === T.WATER;
      if (!isWalkable(t) && !boating) this.kill(c, 'drowned');
    }
    this.version++;
  }

  tilesInRadius(x, y, r, fn) {
    const { W, H } = this.world;
    for (let dy = -r; dy <= r; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) continue;
      for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > r + 0.3) continue;
        fn(ny * W + ((x + dx + W) % W), d / (r + 0.3));
      }
    }
  }

  // Why settlers can't land here, or null if they can.
  seedProblem(x, y) {
    const i = y * this.world.W + x;
    if (!this.walkable(i)) return 'Settlers need dry land.';
    if (this.nearestCluster(x, y, 3)) return 'Too close to another settlement.';
    return null;
  }

  // A fresh unused name to offer the player (doesn't touch the game's dice).
  suggestName() {
    for (let tries = 0; tries < 50; tries++) {
      const n = 2 + (Math.random() < 0.3 ? 1 : 0);
      let s = '';
      for (let k = 0; k < n; k++) s += SYL[Math.floor(Math.random() * SYL.length)];
      s = s[0].toUpperCase() + s.slice(1);
      if (!this.usedNames.has(s)) return s;
    }
    return 'Newhold';
  }

  toolSeed(x, y, name = null) {
    const err = this.seedProblem(x, y);
    if (err) return err;
    const cl = this.foundTribe(x, y, 6, 30, true, name);
    this.log(`A new tribe arrives from the sky at ${cl.name}.`, 'found');
    return null;
  }

  toolBloom(x, y) {
    const w = this.world;
    this.tilesInRadius(x, y, BLOOM_R, (i, t) => {
      if (!isWalkable(w.terrain[i])) return;
      w.foodCap[i] = Math.min(FOOD_MAX * 1.5, w.foodCap[i] + FOOD_MAX * 0.8 * (1 - t * 0.6));
      w.food[i] = w.foodCap[i];
    });
    this.log('Rain falls and the land blooms.', 'info');
    this.version++;
    return null;
  }

  // Carve a meteor crater into the terrain.
  applyMeteorTerrain(x, y, recolor, R = METEOR_R) {
    const w = this.world;
    const lat = Math.PI / 2 - ((y + 0.5) / w.H) * Math.PI;
    const lon = ((x + 0.5) / w.W) * Math.PI * 2 - Math.PI;
    const rad = ((R + 0.5) / w.H) * Math.PI;
    stampCrater(w, lat, lon, rad, 0.22, false);
    const pad = R + 4;
    sampleTiles(w, x - pad, y - pad, x + pad + 1, y + pad + 1);
    if (!recolor) return;
    classifyTiles(w, w.sea);
    colorize(w, (x - pad) * TEX_SCALE, (y - pad) * TEX_SCALE, (x + pad + 1) * TEX_SCALE, (y + pad + 1) * TEX_SCALE);
  }

  toolMeteor(x, y) {
    const w = this.world;
    const R = METEOR_R;
    let victims = 0;
    for (const c of this.creatures) {
      if (!c.alive) continue;
      if (this.gridDist(Math.floor(c.x), Math.floor(c.y), x, y) <= R) {
        this.kill(c, 'meteor');
        victims++;
      }
    }
    for (const cl of this.clusters) {
      if (cl.alive && this.gridDist(cl.x, cl.y, x, y) <= R) {
        this.destroyCluster(cl, `A meteor obliterates ${cl.name}!`, 'death');
      }
    }
    this.tilesInRadius(x, y, R + 2, (i, t) => {
      w.food[i] = 0;
      w.fish[i] = 0;
      w.road[i] = 0; // roads and footpaths are blasted away too
      w.wear[i] = 0;
      w.foodCap[i] *= Math.min(1, t * 0.8);
      // Meteors bring metal.
      w.oreCap[i] = Math.min(ORE_MAX * 1.5, w.oreCap[i] + ORE_MAX * (1 - t));
      w.ore[i] = w.oreCap[i];
    });
    this.meteors.push({ x, y, r: R });
    this.applyMeteorTerrain(x, y, true, R);
    computeFishCaps(w);
    for (let i = 0; i < w.fish.length; i++) w.fish[i] = Math.min(w.fish[i], w.fishCap[i]);
    this.log(`Meteor strike! ${victims} creature${victims === 1 ? '' : 's'} lost.`, 'death');
    this.afterTerrainChange('Crater waters drown');
    this.meteorFright(x, y);
  }

  // A strike near a settlement shakes the people who live there: up to 40
  // morale lost right beside the blast, fading to nothing 20 tiles away.
  meteorFright(x, y) {
    const REACH = 20;
    const shaken = new Map();
    for (const cl of this.clusters) {
      if (!cl.alive) continue;
      const d = this.gridDist(cl.x, cl.y, x, y);
      if (d < REACH) shaken.set(cl, 40 * (1 - d / REACH));
    }
    if (!shaken.size) return;
    for (const c of this.creatures) {
      const drop = c.alive && shaken.get(c.cluster);
      if (!drop) continue;
      c.morale = Math.max(0, c.morale - drop);
      if (drop >= 15) this.story(c, `Shaken by a meteor strike near ${c.cluster.name}`);
    }
    const names = [...shaken.keys()].sort((a, b) => shaken.get(b) - shaken.get(a)).map((cl) => cl.name);
    const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    this.log(`The strike shakes ${list}. Spirits fall.`, 'info');
    return null;
  }

  // ---------- saving and loading ----------

  // Everything needed to continue this game, as plain JSON-friendly data.
  // The planet itself is rebuilt from its seed; only what changed is stored.
  serialize() {
    const clIndex = new Map(this.clusters.map((cl, i) => [cl, i]));
    const gIndex = new Map(this.groups.map((g, i) => [g, i]));
    const ref = (m, v) => (v && m.has(v) ? m.get(v) : -1);
    const w = this.world;
    return {
      v: 1,
      tick: this.tick,
      rand: this.rand.getState(),
      nextCreatureId: this.nextCreatureId,
      nextClusterId: this.nextClusterId,
      nextRoadId: this.nextRoadId,
      usedNames: [...this.usedNames],
      stats: this.stats,
      events: this.events,
      history: this.history,
      ruins: this.ruins,
      meteors: this.meteors,
      world: {
        seed: w.seed,
        sea: w.sea,
        abundance: w.abundance ?? 1,
        food: packArray(w.food),
        foodCap: packArray(w.foodCap),
        ore: packArray(w.ore),
        oreCap: packArray(w.oreCap),
        fish: packArray(w.fish),
        fishCap: packArray(w.fishCap),
        road: packArray(w.road),
        wear: packArray(w.wear),
        roadId: packArray(w.roadId),
        roadPrev: packArray(w.roadPrev),
      },
      clusters: this.clusters.map((cl) => {
        const { field, ...rest } = cl;
        return rest;
      }),
      groups: this.groups.map((g) => ({
        ...g,
        origin: ref(clIndex, g.origin),
        cluster: ref(clIndex, g.cluster),
      })),
      creatures: this.creatures
        .filter((c) => c.alive)
        .map((c) => ({
          ...c,
          cluster: ref(clIndex, c.cluster),
          group: ref(gIndex, c.group),
          order: ref(gIndex, c.order),
          path: c.group && c.path === c.group.path ? 'group' : c.path,
        })),
    };
  }

  static restore(data, params, generate) {
    const wd = data.world;
    const world = generate(wd.seed, { seaLevel: wd.sea, abundance: wd.abundance });
    const sim = new Simulation(world, params, wd.seed);
    for (const m of data.meteors || []) sim.applyMeteorTerrain(m.x, m.y, false, m.r || 4); // older saves: radius 4
    classifyTiles(world, wd.sea);
    world.abundance = wd.abundance;
    colorize(world);
    for (const k of ['food', 'foodCap', 'ore', 'oreCap', 'fish', 'fishCap']) unpackArray(wd[k], world[k]);
    if (wd.road) unpackArray(wd.road, world.road); // saves from before roads have none
    if (wd.wear) unpackArray(wd.wear, world.wear);
    if (wd.roadId) unpackArray(wd.roadId, world.roadId); // older saves: roads of unknown origin
    if (wd.roadPrev) unpackArray(wd.roadPrev, world.roadPrev);

    sim.tick = data.tick;
    sim.rand.setState(data.rand);
    sim.nextCreatureId = data.nextCreatureId;
    sim.nextClusterId = data.nextClusterId;
    sim.nextRoadId = data.nextRoadId || 1;
    sim.usedNames = new Set(data.usedNames);
    sim.stats = { lost: 0, roads: 0, ...data.stats };
    sim.events = data.events;
    sim.history = data.history;
    sim.ruins = data.ruins;
    sim.meteors = data.meteors || [];
    sim.clusters = data.clusters.map((cl) => ({ ...cl, field: null }));
    for (const cl of sim.clusters) if (cl.alive) sim.computeField(cl);
    const clAt = (i) => (i >= 0 ? sim.clusters[i] : null);
    sim.groups = data.groups.map((g) => ({ ...g, origin: clAt(g.origin), cluster: clAt(g.cluster) }));
    const gAt = (i) => (i >= 0 ? sim.groups[i] : null);
    // Saves from before creatures had names get names now.
    for (const c of data.creatures) {
      if (!c.name) {
        c.name = personName(Math.random);
        c.born = c.cluster >= 0 ? data.clusters[c.cluster].name : 'parts unknown';
        c.bornAt = data.tick - c.age;
        c.done = { food: 0, fish: 0, ore: 0, trips: 0, dist: 0, roads: 0 };
        c.story = [];
      }
      // Saves from before skills: start everyone as a beginner.
      if (!c.practice) c.practice = { food: 0, fish: 0, ore: 0, roads: 0, trade: 0 };
    }
    for (const c of data.creatures) {
      if (c.morale === undefined) {
        c.morale = MORALE_START;
        c.sulk = 0;
        c.sulked = false;
      }
    }
    sim.creatures = data.creatures.map((c) => {
      const group = gAt(c.group);
      return {
        ...c,
        cluster: clAt(c.cluster),
        group,
        order: gAt(c.order),
        path: c.path === 'group' ? (group ? group.path : null) : c.path,
      };
    });
    return sim;
  }
}

// Resource arrays are stored exactly, as base64 of their raw float bytes.
function packArray(arr) {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function unpackArray(b64, out) {
  const bin = atob(b64);
  const bytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
}
