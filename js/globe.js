// Draws the planet as a lit, rotating 3D globe on a 2D canvas.
//
// How it works: the view is an orientation matrix M (how the globe has been
// turned by dragging, like a trackball) followed by a spin `rot` around the
// planet's own axis. For the current M and zoom we precompute, for every
// pixel inside the disc, which latitude it shows and its longitude relative
// to the spin. Spinning then only shifts longitudes, so each frame is a cheap
// table lookup into the surface texture. Creatures and settlements are drawn
// on a second, full-resolution canvas on top.

import { TEX_SCALE, FOOD_MAX, ORE_MAX, FISH_MAX, isWalkable, T } from './world.js';
import { mulberry32 } from './rng.js';
import { levelOf, traceShape } from './shapes.js';

const TAU = Math.PI * 2;
const INV_TAU = 1 / TAU;
const LIGHT = normalize([-0.55, 0.42, 0.72]);
const PIXEL_BUDGET = 480000; // max globe-canvas pixels
const LUT_SIZE = 1 << 16;

// --- Small rotation helpers. Matrices are row-major 3x3 arrays. ---

// Tilt about the screen's horizontal axis: north leans toward the viewer.
function rotX(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [1, 0, 0, 0, c, s, 0, -s, c];
}

// Turn about the planet's own axis (adds `a` to longitudes).
function rotY(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

function mul(a, b) {
  const o = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return o;
}

// Keep a matrix a clean rotation despite rounding (Gram-Schmidt on rows).
function orthonormalize(m) {
  let l = Math.hypot(m[0], m[1], m[2]);
  m[0] /= l; m[1] /= l; m[2] /= l;
  const d = m[3] * m[0] + m[4] * m[1] + m[5] * m[2];
  m[3] -= d * m[0]; m[4] -= d * m[1]; m[5] -= d * m[2];
  l = Math.hypot(m[3], m[4], m[5]);
  m[3] /= l; m[4] /= l; m[5] /= l;
  m[6] = m[1] * m[5] - m[2] * m[4];
  m[7] = m[2] * m[3] - m[0] * m[5];
  m[8] = m[0] * m[4] - m[1] * m[3];
  return m;
}

function toQuat(m) {
  const tr = m[0] + m[4] + m[8];
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s; x = (m[7] - m[5]) / s; y = (m[2] - m[6]) / s; z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s; x = 0.25 * s; y = (m[1] + m[3]) / s; z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s; x = (m[1] + m[3]) / s; y = 0.25 * s; z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s; x = (m[2] + m[6]) / s; y = (m[5] + m[7]) / s; z = 0.25 * s;
  }
  return [w, x, y, z];
}

function fromQuat([w, x, y, z]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) {
    b = b.map((v) => -v);
    d = -d;
  }
  let ka, kb;
  if (d > 0.9995) {
    ka = 1 - t;
    kb = t;
  } else {
    const th = Math.acos(d);
    const sn = Math.sin(th);
    ka = Math.sin((1 - t) * th) / sn;
    kb = Math.sin(t * th) / sn;
  }
  const q = [0, 1, 2, 3].map((i) => a[i] * ka + b[i] * kb);
  const l = Math.hypot(...q);
  return q.map((v) => v / l);
}

// atan2 approximation, max error ~0.0002 rad (a surface texel is ~0.006 rad).
function fastAtan2(y, x) {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const mx = ax > ay ? ax : ay;
  const mn = ax > ay ? ay : ax;
  const a = mn / (mx + 1e-12);
  const s = a * a;
  let r = ((-0.0464964749 * s + 0.15931422) * s - 0.327622764) * s * a + a;
  if (ay > ax) r = 1.5707963267948966 - r;
  if (x < 0) r = 3.141592653589793 - r;
  return y < 0 ? -r : r;
}

function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

export class Globe {
  constructor(baseCanvas, overlayCanvas) {
    this.base = baseCanvas;
    this.overlay = overlayCanvas;
    this.bctx = baseCanvas.getContext('2d');
    this.octx = overlayCanvas.getContext('2d');
    this.rot = 0.4; // spin around the planet's axis
    this.M = rotX(0.32); // how the globe has been turned (trackball)
    this.zoom = 1;
    // Drag momentum, in radians per second about the screen's vertical
    // (spinVel) and horizontal (tiltVel) axes.
    this.spinVel = 0;
    this.tiltVel = 0;
    this.dirty = true;
    this.anim = null;
    this.world = null;
  }

  setWorld(world) {
    this.world = world;
    this.overlayTex = new Uint32Array(world.W * world.H);
    this.surface = null;
    this.dirty = true;
  }

  resize() {
    const rect = this.base.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.cssW = Math.max(50, rect.width);
    this.cssH = Math.max(50, rect.height);
    this.dpr = dpr;
    // Globe pixels per CSS pixel. The surface texture only has ~512 texels
    // across a hemisphere, so a modest pixel budget loses no real detail and
    // keeps dragging smooth. Creatures and labels stay crisp on the overlay.
    this.ls = Math.min(dpr, 1.25, Math.sqrt(PIXEL_BUDGET / (this.cssW * this.cssH)));
    this.bw = Math.round(this.cssW * this.ls);
    this.bh = Math.round(this.cssH * this.ls);
    this.base.width = this.bw;
    this.base.height = this.bh;
    this.overlay.width = Math.round(this.cssW * dpr);
    this.overlay.height = Math.round(this.cssH * dpr);
    this.img = this.bctx.createImageData(this.bw, this.bh);
    this.buf32 = new Uint32Array(this.img.data.buffer);
    this.bg = new Uint32Array(this.bw * this.bh);
    const n = this.bw * this.bh;
    this.tPix = new Int32Array(n);
    this.tU = new Float32Array(n);
    this.tV = new Float32Array(n);
    this.tW = new Float32Array(n);
    this.tLon = new Float32Array(n);
    this.tRow = new Int32Array(n);
    this.tShade = new Float32Array(n);
    this.tHaze = new Float32Array(n);
    this.dirty = true;
  }

  get radius() {
    return Math.min(this.cssW, this.cssH) * 0.43 * this.zoom;
  }

  // Zoom/size changed: which pixels are on the disc, their lighting, and the
  // star background. None of this depends on how the planet is turned.
  rebuildGeometry() {
    this.geomZoom = this.zoom;
    const { bw: w, bh: h } = this;
    const R = this.radius * this.ls;
    const cx = w / 2;
    const cy = h / 2;
    const [L0, L1, L2] = LIGHT;
    let n = 0;
    const y0 = Math.max(0, Math.floor(cy - R));
    const y1 = Math.min(h, Math.ceil(cy + R));
    for (let py = y0; py < y1; py++) {
      const v = (cy - (py + 0.5)) / R;
      if (Math.abs(v) >= 1) continue;
      const span = Math.sqrt(1 - v * v) * R;
      const x0 = Math.max(0, Math.floor(cx - span));
      const x1 = Math.min(w, Math.ceil(cx + span));
      for (let px = x0; px < x1; px++) {
        const u = (px + 0.5 - cx) / R;
        const rr = u * u + v * v;
        if (rr >= 1) continue;
        const wz = Math.sqrt(1 - rr);
        this.tPix[n] = py * w + px;
        this.tU[n] = u;
        this.tV[n] = v;
        this.tW[n] = wz;
        const d = u * L0 + v * L1 + wz * L2;
        // Soft terminator between day and night sides.
        const day = Math.max(0, Math.min(1, (d + 0.12) / 0.5));
        this.tShade[n] = 0.06 + 1.05 * day * (0.55 + 0.45 * Math.max(0, d));
        const edge = 1 - wz;
        this.tHaze[n] = edge * edge * Math.sqrt(edge) * 0.6 * (0.15 + 0.85 * day);
        n++;
      }
    }
    this.n = n;
    this.buildBackground(R, cx, cy);
    this.geomDirty = false;
    this.tiltDirty = true;
  }

  // Tilt changed: recompute latitude row and relative longitude per pixel,
  // with a latitude lookup table and a fast arctangent (no slow trig).
  rebuildTilt() {
    this.tiltDirty = false;
    const { TW, TH } = this.world;
    if (!this.rowLut || this.rowLutTH !== TH) {
      this.rowLut = new Int32Array(LUT_SIZE);
      for (let k = 0; k < LUT_SIZE; k++) {
        const lat = Math.asin((k / (LUT_SIZE - 1)) * 2 - 1);
        this.rowLut[k] = Math.min(TH - 1, Math.max(0, Math.floor((0.5 - lat / Math.PI) * TH))) * TW;
      }
      this.rowLutTH = TH;
    }
    const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = this.M;
    const { tU, tV, tW, tLon, tRow, rowLut } = this;
    const half = (LUT_SIZE - 1) / 2;
    for (let k = 0, n = this.n; k < n; k++) {
      const u = tU[k];
      const v = tV[k];
      const wz = tW[k];
      const X = m0 * u + m1 * v + m2 * wz;
      let Y = m3 * u + m4 * v + m5 * wz;
      const Z = m6 * u + m7 * v + m8 * wz;
      if (Y > 1) Y = 1;
      else if (Y < -1) Y = -1;
      tRow[k] = rowLut[((Y + 1) * half) | 0];
      tLon[k] = fastAtan2(X, Z) * INV_TAU + 0.5;
    }
  }

  buildBackground(R, cx, cy) {
    const { bw: w, bh: h, bg } = this;
    bg.fill(0xff0d0709);
    const rand = mulberry32(99);
    const stars = Math.floor((w * h) / 700);
    for (let k = 0; k < stars; k++) {
      const x = Math.floor(rand() * w);
      const y = Math.floor(rand() * h);
      const b = Math.floor(60 + Math.pow(rand(), 3) * 195);
      const tint = rand();
      const r = Math.min(255, b + (tint > 0.8 ? 30 : 0));
      const bl = Math.min(255, b + (tint < 0.2 ? 35 : 0));
      bg[y * w + x] = 0xff000000 | (bl << 16) | (b << 8) | r;
    }
    // Thin dusty atmosphere glow around the limb.
    const [L0, L1] = LIGHT;
    const outer = R * 1.09;
    const gy0 = Math.max(0, Math.floor(cy - outer));
    const gy1 = Math.min(h, Math.ceil(cy + outer));
    const gx0 = Math.max(0, Math.floor(cx - outer));
    const gx1 = Math.min(w, Math.ceil(cx + outer));
    for (let y = gy0; y < gy1; y++) {
      for (let x = gx0; x < gx1; x++) {
        const dx = x + 0.5 - cx;
        const dy = cy - (y + 0.5);
        const r = Math.hypot(dx, dy) / R;
        if (r < 1 || r > 1.09) continue;
        const t = (r - 1) / 0.09;
        const lit = 0.25 + 0.75 * Math.max(0, ((dx / R) * L0 + (dy / R) * L1) / r + 0.3);
        const a = Math.min(1, (1 - t) * (1 - t) * 0.75 * lit);
        const i = y * w + x;
        const c = bg[i];
        const br = c & 255;
        const bgc = (c >> 8) & 255;
        const bb = (c >> 16) & 255;
        const nr = br + (232 - br) * a;
        const ng = bgc + (138 - bgc) * a;
        const nb = bb + (96 - bb) * a;
        bg[i] = 0xff000000 | ((nb | 0) << 16) | ((ng | 0) << 8) | (nr | 0);
      }
    }
  }

  // Per-tile tint drawn over the surface: resources or territory.
  // Per-tile tint (resources or territory), blended smoothly into a copy of
  // the surface texture. Done a few times a second, not every frame.
  updateOverlay(sim, mode) {
    const w = this.world;
    const tex = this.overlayTex;
    tex.fill(0);
    if (mode === 'resources') {
      const { food, ore, fish, terrain } = w;
      for (let i = 0; i < tex.length; i++) {
        if (terrain[i] === 0) {
          // Sea: show fish schools in pale cyan.
          const fr = fish[i] / FISH_MAX;
          if (fr > 0.08) {
            const a = Math.min(120, 25 + fr * 100) | 0;
            tex[i] = (a << 24) | (255 << 16) | (225 << 8) | 120;
          }
          continue;
        }
        if (!isWalkable(terrain[i])) continue;
        const f = food[i] / FOOD_MAX;
        const o = ore[i] / ORE_MAX;
        if (f <= 0.04 && o <= 0.04) continue;
        if (o * 1.2 > f) {
          const a = Math.min(220, 60 + o * 200) | 0;
          tex[i] = (a << 24) | (70 << 16) | (210 << 8) | 250;
        } else {
          const a = Math.min(200, 40 + f * 170) | 0;
          tex[i] = (a << 24) | (70 << 16) | (200 << 8) | 96;
        }
      }
    } else if (mode === 'climate') {
      const clim = sim.climate();
      const { W, H } = w;
      for (let y = 0; y < H; y++) {
        const cold = clim.cold[y];
        const hot = clim.hot[y];
        let col = 0;
        if (cold > 0) col = ((Math.min(170, cold * 170) | 0) << 24) | (255 << 16) | (190 << 8) | 120;
        else if (hot > 0) col = ((Math.min(160, hot * 160) | 0) << 24) | (40 << 16) | (90 << 8) | 255;
        if (!col || sim.params.climate === 0) continue;
        tex.fill(col, y * W, (y + 1) * W);
      }
    } else if (mode === 'territory') {
      const best = new Uint16Array(tex.length).fill(65535);
      for (const cl of sim.clusters) {
        if (!cl.alive) continue;
        const reach = 4 + Math.sqrt(cl.pop) * 1.6;
        const [r, g, b] = hslToRgb(cl.hue, 0.85, 0.6);
        const col = (150 << 24) | (b << 16) | (g << 8) | r;
        const f = cl.field;
        for (let i = 0; i < f.length; i++) {
          const d = f[i];
          if (d <= reach * 2 && d < best[i]) { // field counts 2 a step
            best[i] = d;
            tex[i] = col;
          }
        }
      }
    }
    this.composite(mode !== 'none');
    this.collectRoads(sim);
  }

  // Roads as a list of segments joining the middles of neighbouring road
  // tiles (each pair once), drawn as smooth lines every frame.
  collectRoads(sim) {
    const { road, roadId: rid, roadPrev, W, H } = this.world;
    const segs = [];
    if (road) {
      const towns = new Set();
      for (const cl of (sim && sim.clusters) || []) if (cl.alive) towns.add(cl.y * W + cl.x);
      // Roads built along a plan know the tile before them on their route:
      // draw that link, so each road is the line it was planned as, and a new
      // road branching off an old one joins it where it starts.
      const known = (i) => roadPrev && roadPrev[i] > 0;
      for (let i = 0; i < road.length; i++) {
        if (road[i] <= 0 || !known(i)) continue;
        const pi = roadPrev[i] - 1;
        const x = i % W;
        const y = (i / W) | 0;
        if (road[pi] > 0 || towns.has(pi)) {
          let px = pi % W;
          if (px - x > 1) px -= W; // across the date line
          else if (x - px > 1) px += W;
          segs.push(x + 0.5, y + 0.5, px + 0.5, ((pi / W) | 0) + 0.5, road[i]);
        } else segs.push(x + 0.5, y + 0.5, x + 0.5, y + 0.5, road[i]);
      }
      // Older roads (from before routes were remembered): join neighbouring
      // tiles, skipping diagonals that would make little triangles.
      const touchesTown = (x, y) => {
        let hit = false;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = (x + dx + W) % W;
            if (towns.has(ny * W + nx) && road[ny * W + nx] <= 0) {
              segs.push(x + 0.5, y + 0.5, x + dx + 0.5, ny + 0.5, road[y * W + x]);
              hit = true;
            }
          }
        }
        return hit;
      };
      const DXS = [1, 1, 0, -1];
      const DYS = [0, 1, 1, 1];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const v = road[y * W + x];
          if (v <= 0 || known(y * W + x)) continue;
          let joined = touchesTown(x, y);
          for (let k = 0; k < 4; k++) {
            const ny = y + DYS[k];
            if (ny >= H) continue;
            const nx = (x + DXS[k] + W) % W;
            const nv = road[ny * W + nx];
            if (nv <= 0 || known(ny * W + nx)) continue;
            if (k === 1 || k === 3) {
              const a = y * W + x;
              const b = ny * W + nx;
              const c1 = y * W + nx;
              const c2 = ny * W + x;
              const same = (i, j) => !rid || rid[i] === rid[j];
              if (same(a, b)) {
                if ((road[c1] > 0 && same(a, c1)) || (road[c2] > 0 && same(a, c2))) continue;
              } else if (road[c1] > 0 && road[c2] > 0) continue;
            }
            segs.push(x + 0.5, y + 0.5, x + DXS[k] + 0.5, ny + 0.5, Math.min(v, nv));
            joined = true;
          }
          if (!joined) segs.push(x + 0.5, y + 0.5, x + 0.5, y + 0.5, v); // a lone tile: a dot
        }
      }
    }
    this.roadSegs = segs;
  }

  composite(useOverlay) {
    const { colorTex, TW, TH, W, H } = this.world;
    if (!this.surface || this.surface.length !== colorTex.length) this.surface = new Uint32Array(colorTex.length);
    const out = this.surface;
    if (!useOverlay) {
      out.set(colorTex);
      return;
    }
    const ov = this.overlayTex;
    const S = TEX_SCALE;
    // Bilinear weights between tile centres, per texel column/row within a tile.
    for (let ty = 0; ty < TH; ty++) {
      const gy = (ty + 0.5) / S - 0.5;
      const y0 = Math.max(0, Math.floor(gy));
      const y1 = Math.min(H - 1, y0 + 1);
      const fy = Math.max(0, Math.min(1, gy - y0));
      const r0 = y0 * W;
      const r1 = y1 * W;
      const row = ty * TW;
      for (let tx = 0; tx < TW; tx++) {
        const i = row + tx;
        const col = colorTex[i];
        const gx = (tx + 0.5) / S - 0.5;
        let x0 = Math.floor(gx);
        const fx = gx - x0;
        if (x0 < 0) x0 += W;
        const x1 = x0 + 1 === W ? 0 : x0 + 1;
        const o00 = ov[r0 + x0];
        const o10 = ov[r0 + x1];
        const o01 = ov[r1 + x0];
        const o11 = ov[r1 + x1];
        if ((o00 | o10 | o01 | o11) === 0) {
          out[i] = col;
          continue;
        }
        const w00 = (1 - fx) * (1 - fy) * (o00 >>> 24);
        const w10 = fx * (1 - fy) * (o10 >>> 24);
        const w01 = (1 - fx) * fy * (o01 >>> 24);
        const w11 = fx * fy * (o11 >>> 24);
        const wsum = w00 + w10 + w01 + w11;
        let r = col & 255;
        let g = (col >> 8) & 255;
        let b = (col >> 16) & 255;
        if (wsum > 0) {
          const or = ((o00 & 255) * w00 + (o10 & 255) * w10 + (o01 & 255) * w01 + (o11 & 255) * w11) / wsum;
          const og = (((o00 >> 8) & 255) * w00 + ((o10 >> 8) & 255) * w10 + ((o01 >> 8) & 255) * w01 + ((o11 >> 8) & 255) * w11) / wsum;
          const ob = (((o00 >> 16) & 255) * w00 + ((o10 >> 16) & 255) * w10 + ((o01 >> 16) & 255) * w01 + ((o11 >> 16) & 255) * w11) / wsum;
          const a = wsum / 255;
          r += (or - r) * a;
          g += (og - g) * a;
          b += (ob - b) * a;
        }
        out[i] = 0xff000000 | (b << 16) | (g << 8) | r;
      }
    }
  }


  // The full orientation (spin included) as a quaternion, and the one that
  // puts (lat, lon) in the middle with north up.
  orientation() {
    return toQuat(mul(rotY(this.rot), this.M));
  }

  static target(lat, lon) {
    return toQuat(mul(rotY(lon), rotX(lat)));
  }

  // Sets M so the full orientation is q, keeping the current spin.
  setOrientation(q) {
    this.M = orthonormalize(mul(rotY(-this.rot), fromQuat(q)));
    this.tiltDirty = true;
  }

  // Put (lat, lon) in the middle, north up.
  setView(lat, lon = this.rot) {
    this.rot = lon;
    this.M = rotX(lat);
    this.tiltDirty = true;
  }

  // Trackball turn: `a` about the screen's vertical axis (drag right),
  // `b` about its horizontal axis (drag down).
  turn(a, b) {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const turnV = [ca, 0, -sa, 0, 1, 0, sa, 0, ca];
    this.M = orthonormalize(mul(mul(this.M, turnV), rotX(b)));
    this.tiltDirty = true;
  }

  // Move a fraction k of the way toward (lat, lon) in the middle, north up.
  easeTo(lat, lon, k) {
    this.setOrientation(slerp(this.orientation(), Globe.target(lat, lon), k));
  }

  flyTo(lat, lon) {
    this.anim = {
      t: 0,
      from: this.orientation(),
      to: Globe.target(lat, lon),
      lat,
      lon,
      fromZoom: this.zoom,
      toZoom: Math.max(this.zoom, 1.8),
    };
    this.spinVel = 0;
    this.tiltVel = 0;
  }

  update(dt, autoSpin, spinSpeed, dragging) {
    if (this.anim) {
      const a = this.anim;
      a.t = Math.min(1, a.t + dt / 1.1);
      const e = a.t < 0.5 ? 4 * a.t ** 3 : 1 - (-2 * a.t + 2) ** 3 / 2;
      this.zoom = a.fromZoom + (a.toZoom - a.fromZoom) * e;
      if (a.t >= 1) {
        this.setView(a.lat, a.lon);
        this.anim = null;
      } else {
        this.setOrientation(slerp(a.from, a.to, e));
      }
      return;
    }
    if (dragging) return;
    if (Math.abs(this.spinVel) > 0.0005 || Math.abs(this.tiltVel) > 0.0005) {
      this.turn(this.spinVel * dt, this.tiltVel * dt);
      const decay = Math.exp(-dt * 3);
      this.spinVel *= decay;
      this.tiltVel *= decay;
    } else if (autoSpin) {
      this.rot += spinSpeed * 0.05 * dt;
    }
  }

  setZoom(z) {
    const nz = Math.max(0.6, Math.min(6, z));
    if (nz !== this.zoom) {
      this.zoom = nz;
      this.dirty = true;
    }
  }

  // Screen (CSS px) -> tile {x, y} or null.
  pick(sx, sy) {
    const R = this.radius;
    const u = (sx - this.cssW / 2) / R;
    const v = (this.cssH / 2 - sy) / R;
    const rr = u * u + v * v;
    if (rr >= 1) return null;
    const wz = Math.sqrt(1 - rr);
    const m = this.M;
    const X = m[0] * u + m[1] * v + m[2] * wz;
    const Y = m[3] * u + m[4] * v + m[5] * wz;
    const Z = m[6] * u + m[7] * v + m[8] * wz;
    const lat = Math.asin(Math.max(-1, Math.min(1, Y)));
    const lon = Math.atan2(X, Z) + this.rot;
    const { W, H } = this.world;
    let f = (lon + Math.PI) / TAU;
    f -= Math.floor(f);
    return {
      x: Math.min(W - 1, Math.floor(f * W)),
      y: Math.min(H - 1, Math.max(0, Math.floor((0.5 - lat / Math.PI) * H))),
    };
  }

  // Tile-space coordinates (floats) -> screen point in CSS px, plus depth w (>0 = front).
  project(tx, ty, out) {
    const { W, H } = this.world;
    const lat = Math.PI / 2 - (ty / H) * Math.PI;
    const lonRel = (tx / W) * TAU - Math.PI - this.rot;
    const cl = Math.cos(lat);
    const X = cl * Math.sin(lonRel);
    const Y = Math.sin(lat);
    const Z = cl * Math.cos(lonRel);
    const m = this._M;
    const u = m[0] * X + m[3] * Y + m[6] * Z;
    const v = m[1] * X + m[4] * Y + m[7] * Z;
    out.w = m[2] * X + m[5] * Y + m[8] * Z;
    out.x = this.cssW / 2 + u * this._R;
    out.y = this.cssH / 2 - v * this._R;
    return out;
  }

  // Where a creature is drawn: between its last and current position, so it
  // glides smoothly even when the simulation steps only a few times a second.
  projectCreature(c, t, out) {
    if (c.px === undefined || t >= 1) return this.project(c.x, c.y, out);
    const W = this.world.W;
    let dx = c.x - c.px;
    if (dx > W / 2) dx -= W;
    else if (dx < -W / 2) dx += W;
    if (Math.abs(dx) > 3 || Math.abs(c.y - c.py) > 3) return this.project(c.x, c.y, out);
    return this.project(c.px + dx * t, c.py + (c.y - c.py) * t, out);
  }

  // Which settlement circle (if any) is under a screen point.
  hitCluster(sim, sx, sy) {
    if (!this._R) return null;
    const p = { x: 0, y: 0, w: 0 };
    const zs = Math.sqrt(this.zoom);
    let best = null;
    let bd = Infinity;
    for (const cl of sim.clusters) {
      if (!cl.alive) continue;
      this.project(cl.x + 0.5, cl.y + 0.5, p);
      if (p.w < 0.05) continue;
      const r = (2.5 + Math.sqrt(cl.pop) * 0.75) * zs + 3;
      const d = Math.hypot(p.x - sx, p.y - sy);
      if (d <= r && d < bd) {
        bd = d;
        best = cl;
      }
    }
    return best;
  }

  // The creature nearest to a screen point, within maxPx.
  hitCreature(sim, sx, sy, maxPx = 8) {
    if (!this._R) return null;
    const p = { x: 0, y: 0, w: 0 };
    let best = null;
    let bd = maxPx;
    for (const c of sim.creatures) {
      if (!c.alive) continue;
      this.project(c.x, c.y, p);
      if (p.w < 0.02) continue;
      const d = Math.hypot(p.x - sx, p.y - sy);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  }

  render(sim, opts) {
    if (!this.world) return;
    if (this.dirty || this.geomZoom !== this.zoom) {
      this.dirty = false;
      this.geomDirty = true;
    }
    if (this.geomDirty) this.rebuildGeometry();
    if (this.tiltDirty) this.rebuildTilt();
    const surface = this.surface || this.world.colorTex;
    const TW = this.world.TW;
    const buf = this.buf32;
    buf.set(this.bg);
    const { tPix, tLon, tRow, tShade, tHaze } = this;
    let rotF = this.rot / TAU;
    rotF -= Math.floor(rotF);
    const n = this.n;
    for (let k = 0; k < n; k++) {
      let f = tLon[k] + rotF;
      if (f >= 1) f -= 1;
      const col = surface[tRow[k] + ((f * TW) | 0)];
      const s = tShade[k];
      const hz = tHaze[k];
      const r = (col & 255) * s + 235 * hz;
      const g = ((col >> 8) & 255) * s + 150 * hz;
      const b = ((col >> 16) & 255) * s + 110 * hz;
      buf[tPix[k]] =
        0xff000000 | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r);
    }
    this.bctx.putImageData(this.img, 0, 0);
    this.drawOverlay(sim, opts);
  }


  drawOverlay(sim, opts) {
    const ctx = this.octx;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    this._R = this.radius;
    this._M = this.M;
    const p = { x: 0, y: 0, w: 0 };
    const zs = Math.sqrt(this.zoom);

    // Roads: pale, smooth lines a quarter of a tile wide, fading with disuse.
    const segs = this.roadSegs;
    if (segs && segs.length) {
      const q = { x: 0, y: 0, w: 0 };
      const pxPerTile = (TAU * this._R) / this.world.W;
      const rw = Math.max(1.2, pxPerTile * 0.24); // road width
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Three passes by freshness, so each is one path.
      for (const [lo, hi, alpha] of [[0, 0.34, 0.35], [0.34, 0.67, 0.55], [0.67, 2, 0.75]]) {
        ctx.beginPath();
        let any = false;
        for (let k = 0; k < segs.length; k += 5) {
          const v = segs[k + 4];
          if (v <= lo || v > hi) continue;
          this.project(segs[k], segs[k + 1], p);
          if (p.w < 0.02) continue;
          this.project(segs[k + 2], segs[k + 3], q);
          if (q.w < 0.02) continue;
          if (Math.abs(p.x - q.x) > pxPerTile * 3) continue; // wrapped across the date line
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x === p.x && q.y === p.y ? q.x + 0.01 : q.x, q.y);
          any = true;
        }
        if (!any) continue;
        // A packed-earth track: a soft dark shoulder, a muted earthy bed, and a
        // faint broken line down the middle where feet wear it smooth.
        ctx.strokeStyle = `rgba(48, 28, 16, ${(0.3 * alpha).toFixed(3)})`;
        ctx.lineWidth = rw * 1.9;
        ctx.stroke();
        ctx.strokeStyle = `rgba(150, 112, 78, ${(0.7 * alpha).toFixed(3)})`;
        ctx.lineWidth = rw;
        ctx.stroke();
        if (rw > 2.2) {
          ctx.setLineDash([rw * 0.9, rw * 1.1]);
          ctx.strokeStyle = `rgba(222, 196, 156, ${(0.5 * alpha).toFixed(3)})`;
          ctx.lineWidth = rw * 0.3;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      ctx.lineCap = 'butt';
    }

    // Ruins
    ctx.strokeStyle = 'rgba(40,20,15,0.55)';
    ctx.lineWidth = 1;
    for (const r of sim.ruins) {
      this.project(r.x + 0.5, r.y + 0.5, p);
      if (p.w < 0.05) continue;
      const s = 2 * zs;
      ctx.beginPath();
      ctx.moveTo(p.x - s, p.y - s);
      ctx.lineTo(p.x + s, p.y + s);
      ctx.moveTo(p.x + s, p.y - s);
      ctx.lineTo(p.x - s, p.y + s);
      ctx.stroke();
    }

    // Migration targets
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    for (const g of sim.groups) {
      if (g.cluster) continue;
      this.project(g.tx + 0.5, g.ty + 0.5, p);
      if (p.w < 0.05) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5 * zs, 0, TAU);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Creatures
    const blend = opts.blend ?? 1;
    const ds = Math.max(2.2, 1.9 * Math.pow(this.zoom, 0.6));
    let lastColor = null;
    // Settlers out on the water share a boat: draw one per group, crew aboard.
    const { W: tw, terrain } = sim.world;
    const afloat = (c) =>
      c.state === 4 && c.group && c.group.boat && terrain[Math.floor(c.y) * tw + (Math.floor(c.x) % tw)] === T.WATER;
    const boats = new Map();
    for (const c of sim.creatures) {
      if (!c.alive || !afloat(c)) continue;
      const b = boats.get(c.group);
      if (b) b.crew++;
      else boats.set(c.group, { c, crew: 1 });
    }
    for (const b of boats.values()) {
      this.projectCreature(b.c, blend, p);
      if (p.w < 0.02) continue;
      drawBoat(ctx, p.x, p.y, ds, b.crew);
    }

    // Dark backing so the dots read against bright terrain.
    ctx.fillStyle = 'rgba(15,6,4,0.75)';
    for (const c of sim.creatures) {
      if (!c.alive || afloat(c)) continue;
      this.projectCreature(c, blend, p);
      if (p.w < 0.02) continue;
      ctx.fillRect(p.x - ds / 2 - 0.8, p.y - ds / 2 - 0.8, ds + 1.6, ds + 1.6);
    }
    for (const c of sim.creatures) {
      if (!c.alive || afloat(c)) continue;
      this.projectCreature(c, blend, p);
      if (p.w < 0.02) continue;
      let color;
      if (c.state === 4) color = '#ffffff';
      else color = c.cluster ? c.cluster.color : '#ccc';
      if (color !== lastColor) {
        ctx.fillStyle = color;
        lastColor = color;
      }
      ctx.fillRect(p.x - ds / 2, p.y - ds / 2, ds, ds);
    }

    // The creature being inspected: a ring and their name.
    const sc = opts.selectedCreature;
    if (sc && sc.alive) {
      this.projectCreature(sc, blend, p);
      if (p.w > 0.02) {
        const pulse = 6 + Math.sin(performance.now() / 180) * 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, pulse, 0, TAU);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = '600 12px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.strokeText(sc.name, p.x + 10, p.y - 8);
        ctx.fillStyle = '#fff';
        ctx.fillText(sc.name, p.x + 10, p.y - 8);
      }
    }

    // Settlements
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const cl of sim.clusters) {
      if (!cl.alive) continue;
      this.project(cl.x + 0.5, cl.y + 0.5, p);
      if (p.w < 0.05) continue;
      const r = (2.5 + Math.sqrt(cl.pop) * 0.75) * zs;
      ctx.globalAlpha = Math.min(1, p.w * 4);
      // Shape shows the size: tent, house, hexagon, castle.
      traceShape(ctx, levelOf(cl.pop), p.x, p.y, r * 1.1);
      ctx.fillStyle = cl.color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(20,8,4,0.85)';
      ctx.stroke();
      if (opts.selectedCluster === cl) {
        const pulse = 4 + Math.sin(performance.now() / 200) * 2;
        traceShape(ctx, levelOf(cl.pop), p.x, p.y, r * 1.1 + pulse);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (opts.names && (cl.pop >= 6 || this.zoom > 1.6 || opts.selectedCluster === cl)) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(cl.name, p.x, p.y - r - 4);
        ctx.fillStyle = '#fff';
        ctx.fillText(cl.name, p.x, p.y - r - 4);
      }
      ctx.globalAlpha = 1;
    }

    // Playing creatures give off a little twinkling, colour-shifting spark.
    // Drawn above the settlements, since play happens right next to home.
    const now = performance.now() / 1000;
    for (const c of sim.creatures) {
      if (!c.alive || c.state !== 6) continue;
      this.projectCreature(c, blend, p);
      if (p.w < 0.05) continue;
      drawSpark(ctx, p.x, p.y, now + c.id * 0.61, Math.max(1, Math.min(1.8, zs)), c.id);
    }

    // Caravan traders carry a pack on their backs: food green, fish blue, ore gold.
    const packColor = ['#ccc', '#8fd46b', '#ffd25a', '#6cc3ff'];
    for (const c of sim.creatures) {
      if (!c.alive || c.state !== 8) continue;
      this.projectCreature(c, blend, p);
      if (p.w < 0.05) continue;
      const s = Math.max(3.4, ds * 1.3);
      const bob = Math.sin(now * 8 + c.id) * 0.5;
      ctx.fillStyle = 'rgba(15,6,4,0.9)';
      ctx.fillRect(p.x - s / 2 - 0.8, p.y - ds / 2 - s - 1.6 + bob, s + 1.6, s + 1.6);
      ctx.fillStyle = packColor[c.carryType] || '#d8b48a';
      ctx.fillRect(p.x - s / 2, p.y - ds / 2 - s - 0.8 + bob, s, s);
    }

    // Road builders get a little pick that swings as they work.
    const pk = Math.max(1, Math.min(1.7, zs));
    for (const c of sim.creatures) {
      if (!c.alive || c.state !== 7) continue;
      this.projectCreature(c, blend, p);
      if (p.w < 0.05) continue;
      drawPick(ctx, p.x + 3 * pk, p.y - 7 * pk, Math.sin(now * 6 + c.id) * 0.6, pk);
    }

    // Tool cursor
    if (opts.cursor) {
      const { x, y, radius } = opts.cursor;
      const pxPerTile = (TAU * this._R) / this.world.W;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(4, radius * pxPerTile), 0, TAU);
      ctx.strokeStyle = opts.cursor.color || 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
}

// A little sailing boat with its crew as dots on deck. `ds` is the dot size.
function drawBoat(ctx, x, y, dot, crew) {
  const ds = Math.max(3.6, dot * 1.4); // the boat's unit size: visible even zoomed out
  const n = Math.min(crew, 7);
  const gap = ds * 1.25;
  const half = Math.max(ds * 2.2, ((n - 1) * gap) / 2 + ds * 1.6);
  const hullH = ds * 1.3;
  const deck = y + ds * 0.3;
  ctx.save();
  ctx.lineJoin = 'round';
  // hull
  ctx.beginPath();
  ctx.moveTo(x - half - ds * 0.7, deck);
  ctx.lineTo(x + half + ds * 0.7, deck);
  ctx.lineTo(x + half - ds * 0.3, deck + hullH);
  ctx.lineTo(x - half + ds * 0.3, deck + hullH);
  ctx.closePath();
  ctx.fillStyle = '#8a5a34';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(20,8,4,0.9)';
  ctx.stroke();
  // mast and sail
  const mastH = ds * 4.2;
  ctx.beginPath();
  ctx.moveTo(x, deck);
  ctx.lineTo(x, deck - mastH);
  ctx.strokeStyle = '#3a2414';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 0.6, deck - mastH);
  ctx.lineTo(x + 0.6 + mastH * 0.62, deck - ds * 1.1);
  ctx.lineTo(x + 0.6, deck - ds * 1.1);
  ctx.closePath();
  ctx.fillStyle = '#f4ece0';
  ctx.fill();
  ctx.strokeStyle = 'rgba(20,8,4,0.7)';
  ctx.lineWidth = 1;
  ctx.stroke();
  // crew, standing in a row on deck
  const cs = ds * 0.8; // crew dot size
  for (let k = 0; k < n; k++) {
    const cx = x + (k - (n - 1) / 2) * gap;
    ctx.fillStyle = 'rgba(15,6,4,0.85)';
    ctx.fillRect(cx - cs / 2 - 0.7, deck - cs - 0.7, cs + 1.4, cs + 1.4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - cs / 2, deck - cs, cs, cs);
  }
  ctx.restore();
}

// A little four-pointed star that twinkles, circles and shifts colour, with a
// soft glow and two motes circling it.
function drawSpark(ctx, x, y, t, scale, seed) {
  const hue = (t * 90 + seed * 47) % 360;
  const tw = 0.65 + 0.35 * Math.sin(t * 7.3);
  const r = (5.5 + 2 * Math.sin(t * 5.1)) * scale;
  // Drifting round a small circle just above them.
  const spin = t * 2.4;
  x += Math.cos(spin) * 3.5 * scale;
  const yy = y - 7 * scale + Math.sin(spin) * 2.5 * scale;
  // glow
  const g = ctx.createRadialGradient(x, yy, 0, x, yy, r * 1.8);
  g.addColorStop(0, `hsla(${hue}, 100%, 75%, ${0.55 * tw})`);
  g.addColorStop(1, `hsla(${hue}, 100%, 60%, 0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, yy, r * 1.8, 0, TAU);
  ctx.fill();
  // star
  ctx.save();
  ctx.translate(x, yy);
  ctx.rotate(t * 1.7);
  ctx.beginPath();
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const rr = k % 2 === 0 ? r : r * 0.3;
    ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fillStyle = `hsl(${hue}, 100%, 72%)`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.22, 0, TAU);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.restore();
  // motes
  for (let k = 0; k < 2; k++) {
    const a = t * 3 + k * Math.PI;
    ctx.fillStyle = `hsla(${(hue + 120 + k * 60) % 360}, 100%, 78%, ${0.9 * tw})`;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * 8 * scale, yy + Math.sin(a) * 4 * scale, 1.6 * scale, 0, TAU);
    ctx.fill();
  }
}

// A tiny pickaxe: wooden handle, grey curved head. `swing` tilts it.
function drawPick(ctx, x, y, swing, scale) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.6 + swing);
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  // dark outline so it reads on bright ground
  ctx.strokeStyle = 'rgba(15,6,4,0.85)';
  ctx.lineWidth = 3.4;
  ctx.beginPath();
  ctx.moveTo(0, 5);
  ctx.lineTo(0, -4);
  ctx.moveTo(-5, -2.5);
  ctx.quadraticCurveTo(0, -6.5, 5, -2.5);
  ctx.stroke();
  ctx.strokeStyle = '#c8955a';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, 5);
  ctx.lineTo(0, -4);
  ctx.stroke();
  ctx.strokeStyle = '#e8eef2';
  ctx.beginPath();
  ctx.moveTo(-5, -2.5);
  ctx.quadraticCurveTo(0, -6.5, 5, -2.5);
  ctx.stroke();
  ctx.restore();
}

export function hslToRgb(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}
