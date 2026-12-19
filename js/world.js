// Planet generation: a high-resolution surface texture (for drawing the globe)
// and a coarser tile grid (for the simulation). Both use an equirectangular
// layout: x is longitude (wraps around), y is latitude (row 0 = north pole).

import { mulberry32 } from './rng.js';
import { Noise3 } from './noise.js';

export const T = { WATER: 0, LOWLAND: 1, PLAINS: 2, HIGHLAND: 3, MOUNTAIN: 4, ICE: 5 };
export const TERRAIN_NAMES = ['Sea', 'Lowland', 'Plains', 'Highland', 'Mountains', 'Polar ice'];
export const TEX_SCALE = 4; // texture pixels per tile, per axis
export const FOOD_MAX = 20;
export const ORE_MAX = 30;
export const FISH_MAX = 10;

const TAU = Math.PI * 2;

export function isWalkable(t) {
  return t !== T.WATER && t !== T.ICE;
}

export function tileLat(world, y) {
  return Math.PI / 2 - (y / world.H) * Math.PI;
}
export function tileLon(world, x) {
  return (x / world.W) * TAU - Math.PI;
}

export function generateWorld(seed, opts = {}) {
  const W = opts.W ?? 256;
  const H = opts.H ?? 128;
  const sea = opts.seaLevel ?? 0.3;
  const abundance = opts.abundance ?? 1;
  const TW = W * TEX_SCALE;
  const TH = H * TEX_SCALE;
  const rand = mulberry32(seed);

  const elevN = new Noise3(rand);
  const ridgeN = new Noise3(rand);
  const detailN = new Noise3(rand);
  const albedoN = new Noise3(rand);
  const iceN = new Noise3(rand);
  const fertN = new Noise3(rand);
  const oreN = new Noise3(rand);

  const texElev = new Float32Array(TW * TH);
  const texTone = new Float32Array(TW * TH);
  const texIce = new Float32Array(TW * TH);

  const cosLon = new Float32Array(TW);
  const sinLon = new Float32Array(TW);
  for (let x = 0; x < TW; x++) {
    const lon = ((x + 0.5) / TW) * TAU - Math.PI;
    cosLon[x] = Math.cos(lon);
    sinLon[x] = Math.sin(lon);
  }

  for (let y = 0; y < TH; y++) {
    const lat = Math.PI / 2 - ((y + 0.5) / TH) * Math.PI;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    const latDeg = Math.abs(lat) * (180 / Math.PI);
    for (let x = 0; x < TW; x++) {
      const px = cl * cosLon[x];
      const py = sl;
      const pz = cl * sinLon[x];
      const i = y * TW + x;
      let e = elevN.fbm(px * 1.3 + 11, py * 1.3, pz * 1.3, 6);
      const r = 1 - Math.abs(ridgeN.fbm(px * 2.4, py * 2.4, pz * 2.4, 4) * 2 - 1);
      e += r * r * r * 0.22;
      texElev[i] = e;

      const detail = detailN.fbm(px * 14, py * 14, pz * 14, 3);
      const alb = albedoN.fbm(px * 2.2, py * 2.2, pz * 2.2, 3);
      // Dark basaltic regions where albedo noise is low, plus fine grain.
      let tone = 0.86 + (detail - 0.5) * 0.5;
      if (alb < 0.47) tone *= 1 - 0.3 * Math.min(1, (0.47 - alb) * 20);
      texTone[i] = tone;

      const iceLine = 70 + (iceN.fbm(px * 3, py * 3, pz * 3, 3) - 0.5) * 18;
      texIce[i] = Math.max(0, Math.min(1, (latDeg - iceLine) / 2.5));
    }
  }

  equalize(texElev);

  const world = {
    seed, W, H, TW, TH, sea,
    texElev, texTone, texIce,
    colorTex: new Uint32Array(TW * TH),
    tileElev: new Float32Array(W * H),
    tileIce: new Uint8Array(W * H),
    terrain: new Uint8Array(W * H),
    food: new Float32Array(W * H),
    foodCap: new Float32Array(W * H),
    fish: new Float32Array(W * H),
    fishCap: new Float32Array(W * H),
    ore: new Float32Array(W * H),
    oreCap: new Float32Array(W * H),
    fert: new Float32Array(W * H),
    oreness: new Float32Array(W * H),
  };

  // Impact craters, big and small.
  const craterCount = 140 + Math.floor(rand() * 60);
  for (let k = 0; k < craterCount; k++) {
    const lat = Math.asin(rand() * 2 - 1);
    const lon = rand() * TAU - Math.PI;
    const rad = 0.008 + 0.07 * Math.pow(rand(), 3.2);
    const depth = 0.05 + rad * 1.6;
    stampCrater(world, lat, lon, rad, depth, false);
  }

  sampleTiles(world, 0, 0, W, H);

  // Fertility and mineral fields on the tile grid.
  for (let y = 0; y < H; y++) {
    const lat = Math.PI / 2 - ((y + 0.5) / H) * Math.PI;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let x = 0; x < W; x++) {
      const lon = ((x + 0.5) / W) * TAU - Math.PI;
      const px = cl * Math.cos(lon);
      const pz = cl * Math.sin(lon);
      const i = y * W + x;
      world.fert[i] = fertN.fbm(px * 3.4 + 5, sl * 3.4, pz * 3.4, 4);
      world.oreness[i] = oreN.fbm(px * 4.2, sl * 4.2 + 9, pz * 4.2, 4);
    }
  }

  classifyTiles(world, sea);
  computeCaps(world, abundance);
  computeFishCaps(world, abundance);
  world.food.set(world.foodCap);
  world.fish.set(world.fishCap);
  world.ore.set(world.oreCap);
  colorize(world);
  return world;
}

// Histogram-equalize so elevation is spread evenly over [0, 1]; this makes
// "sea level 0.3" mean roughly "30% of the planet is under water".
function equalize(arr) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] < min) min = arr[i];
    if (arr[i] > max) max = arr[i];
  }
  const BINS = 4096;
  const hist = new Float64Array(BINS);
  const scale = (BINS - 1) / (max - min || 1);
  for (let i = 0; i < arr.length; i++) hist[Math.floor((arr[i] - min) * scale)]++;
  let acc = 0;
  for (let b = 0; b < BINS; b++) {
    acc += hist[b];
    hist[b] = acc / arr.length;
  }
  for (let i = 0; i < arr.length; i++) {
    const f = (arr[i] - min) * scale;
    const b = Math.floor(f);
    const lo = b > 0 ? hist[b - 1] : 0;
    arr[i] = lo + (hist[b] - lo) * (f - b);
  }
}

// Carves a crater into the texture elevation. Returns the affected texture
// rectangle(s) so callers can resample and recolor just that region.
export function stampCrater(world, lat, lon, rad, depth, rimOnly) {
  const { TW, TH, texElev } = world;
  const reach = rad * 1.5;
  const y0 = Math.max(0, Math.floor(((Math.PI / 2 - (lat + reach)) / Math.PI) * TH));
  const y1 = Math.min(TH - 1, Math.ceil(((Math.PI / 2 - (lat - reach)) / Math.PI) * TH));
  const sLat = Math.sin(lat);
  const cLat = Math.cos(lat);
  for (let y = y0; y <= y1; y++) {
    const plat = Math.PI / 2 - ((y + 0.5) / TH) * Math.PI;
    const cp = Math.cos(plat);
    const sp = Math.sin(plat);
    const dLonMax = cp > 0.02 ? Math.min(Math.PI, reach / cp) : Math.PI;
    const span = Math.ceil((dLonMax / TAU) * TW);
    const cx = Math.floor(((lon + Math.PI) / TAU) * TW);
    for (let dx = -span; dx <= span; dx++) {
      const x = (((cx + dx) % TW) + TW) % TW;
      const plon = ((x + 0.5) / TW) * TAU - Math.PI;
      const c = sLat * sp + cLat * cp * Math.cos(plon - lon);
      const d = Math.acos(Math.max(-1, Math.min(1, c)));
      const t = d / rad;
      if (t > 1.5) continue;
      let delta = depth * 0.45 * Math.exp(-((t - 1) * (t - 1)) / 0.03);
      if (t < 1 && !rimOnly) delta -= depth * (1 - t * t);
      const i = y * TW + x;
      texElev[i] = Math.max(0, Math.min(1, texElev[i] + delta));
    }
  }
}

// Recompute tile elevation/ice for a tile rectangle (x may wrap).
export function sampleTiles(world, tx0, ty0, tx1, ty1) {
  const { W, TW, texElev, texIce } = world;
  const S = TEX_SCALE;
  for (let ty = Math.max(0, ty0); ty < Math.min(world.H, ty1); ty++) {
    for (let txr = tx0; txr < tx1; txr++) {
      const tx = ((txr % W) + W) % W;
      let sum = 0;
      for (let sy = 0; sy < S; sy++) {
        const row = (ty * S + sy) * TW + tx * S;
        for (let sx = 0; sx < S; sx++) sum += texElev[row + sx];
      }
      const i = ty * W + tx;
      world.tileElev[i] = sum / (S * S);
      world.tileIce[i] = texIce[(ty * S + 2) * TW + tx * S + 2] > 0.5 ? 1 : 0;
    }
  }
}

export function classifyTiles(world, sea) {
  world.sea = sea;
  const { terrain, tileElev, tileIce } = world;
  for (let i = 0; i < terrain.length; i++) {
    const e = tileElev[i];
    let t;
    if (tileIce[i]) t = T.ICE;
    else if (e < sea) t = T.WATER;
    else if (e < sea + 0.05) t = T.LOWLAND;
    else if (e < 0.74) t = T.PLAINS;
    else if (e < 0.88) t = T.HIGHLAND;
    else t = T.MOUNTAIN;
    terrain[i] = t;
  }
}

const FOOD_MULT = [0, 1.15, 1, 0.5, 0.1, 0];
const ORE_MULT = [0, 0.3, 0.55, 1, 1.25, 0];

// Fish live in shallow water near the coast, in patches.
export function computeFishCaps(world, abundance = world.abundance ?? 1) {
  world.abundance = abundance;
  const { terrain, tileElev, fert, oreness, fishCap, sea } = world;
  for (let i = 0; i < terrain.length; i++) {
    if (terrain[i] !== T.WATER) {
      fishCap[i] = 0;
      continue;
    }
    const depth = sea - tileElev[i];
    const shallow = Math.max(0, 1 - depth / 0.12);
    // A different mix of the noise fields than food/ore, so schools sit in their own patches.
    const patch = Math.max(0, Math.min(1, ((fert[i] + (1 - oreness[i])) * 0.5 - 0.42 + 0.06 * (abundance - 1)) / 0.12));
    const f = shallow * patch * FISH_MAX;
    fishCap[i] = f < 1.5 ? 0 : f;
  }
}

export function computeCaps(world, abundance) {
  const { W, H, terrain, fert, oreness, foodCap, oreCap } = world;
  const fTh = 0.6 - 0.07 * (abundance - 1);
  const oTh = 0.63 - 0.06 * (abundance - 1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const t = terrain[i];
      // Land near water is more fertile.
      let coast = 0;
      if (isWalkable(t)) {
        outer: for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            if (terrain[ny * W + ((x + dx + W) % W)] === T.WATER) {
              coast = 0.08;
              break outer;
            }
          }
        }
      }
      const f = Math.max(0, Math.min(1, (fert[i] + coast - fTh) / 0.1)) * FOOD_MAX * FOOD_MULT[t];
      foodCap[i] = f < 2 ? 0 : f;
      const o = Math.max(0, Math.min(1, (oreness[i] - oTh) / 0.08)) * ORE_MAX * ORE_MULT[t];
      oreCap[i] = o < 3 ? 0 : o;
    }
  }
}

// ---- Coloring the surface texture ----

const LAND_STOPS = [
  [0.0, [92, 44, 30]],
  [0.12, [128, 56, 34]],
  [0.4, [178, 88, 50]],
  [0.7, [204, 132, 84]],
  [0.9, [220, 170, 128]],
  [1.0, [236, 206, 176]],
];
const LAND_LUT = buildLut(LAND_STOPS);

function buildLut(stops) {
  const lut = new Uint8Array(256 * 3);
  for (let k = 0; k < 256; k++) {
    const t = k / 255;
    let j = 0;
    while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
    const [t0, c0] = stops[j];
    const [t1, c1] = stops[j + 1];
    const f = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
    for (let c = 0; c < 3; c++) lut[k * 3 + c] = Math.round(c0[c] + (c1[c] - c0[c]) * f);
  }
  return lut;
}

// Colors texture rows [y0, y1) for texture columns [x0, x1) (x may wrap).
// The coastline is drawn 4x finer than the tiles people walk on, so a land
// tile can be partly sea in the picture. Its middle, and the way to each
// walkable neighbour, are always drawn as land so no one seems to walk on water.
export function mustShowLand(world, x, y) {
  const { W, H, terrain } = world;
  if (!terrain) return false;
  const S = TEX_SCALE;
  const tx = Math.floor(x / S);
  const ty = Math.floor(y / S);
  if (!isWalkable(terrain[ty * W + tx])) return false;
  const sx = x - tx * S;
  const sy = y - ty * S;
  const lo = S / 2 - 1;
  const hi = S / 2;
  const midX = sx >= lo && sx <= hi;
  const midY = sy >= lo && sy <= hi;
  if (midX && midY) return true;
  const walk = (dx, dy) => {
    const ny = ty + dy;
    return ny >= 0 && ny < H && isWalkable(terrain[ny * W + ((tx + dx + W) % W)]);
  };
  const dx = sx < lo ? -1 : sx > hi ? 1 : 0;
  const dy = sy < lo ? -1 : sy > hi ? 1 : 0;
  if (midY) return walk(dx, 0);
  if (midX) return walk(0, dy);
  return walk(dx, 0) && walk(0, dy) && walk(dx, dy); // a corner, crossed diagonally
}

export function colorize(world, x0 = 0, y0 = 0, x1 = world.TW, y1 = world.TH) {
  const { TW, TH, texElev, texTone, texIce, colorTex, sea } = world;
  for (let y = Math.max(0, y0); y < Math.min(TH, y1); y++) {
    const up = Math.max(0, y - 1) * TW;
    const dn = Math.min(TH - 1, y + 1) * TW;
    const row = y * TW;
    for (let xr = x0; xr < x1; xr++) {
      const x = ((xr % TW) + TW) % TW;
      const i = row + x;
      let e = texElev[i];
      if (e < sea && mustShowLand(world, x, y)) e = sea; // shown as low shore
      const tone = texTone[i];
      let r, g, b;
      if (e < sea) {
        const d = Math.min(1, (sea - e) / Math.max(0.05, sea) * 2.2);
        r = 64 + (14 - 64) * d;
        g = 112 + (36 - 112) * d;
        b = 122 + (66 - 122) * d;
        const shimmer = 0.94 + (tone - 0.86) * 0.25;
        r *= shimmer;
        g *= shimmer;
        b *= shimmer;
      } else {
        const h = Math.min(255, Math.floor(((e - sea) / (1 - sea)) * 255));
        r = LAND_LUT[h * 3];
        g = LAND_LUT[h * 3 + 1];
        b = LAND_LUT[h * 3 + 2];
        // Relief shading from the local slope (light from the north-west).
        const xl = row + ((x - 1 + TW) % TW);
        const xr2 = row + ((x + 1) % TW);
        const slope = (texElev[xl] - texElev[xr2]) + (texElev[up + x] - texElev[dn + x]);
        const relief = Math.max(0.6, Math.min(1.45, 1 + slope * 9));
        const k = tone * relief;
        r *= k;
        g *= k;
        b *= k;
      }
      const ice = texIce[i];
      if (ice > 0) {
        const it = 0.9 + (tone - 0.86) * 0.3;
        r += (236 * it - r) * ice;
        g += (234 * it - g) * ice;
        b += (230 * it - b) * ice;
      }
      colorTex[i] =
        0xff000000 |
        (Math.max(0, Math.min(255, b | 0)) << 16) |
        (Math.max(0, Math.min(255, g | 0)) << 8) |
        Math.max(0, Math.min(255, r | 0));
    }
  }
}
