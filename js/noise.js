// Seeded 3D value noise. Sampling on the unit sphere gives a seamless planet
// with no wrap-around seam and no pinching at the poles.

export class Noise3 {
  constructor(rand) {
    this.perm = new Uint8Array(512);
    this.values = new Float32Array(256);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      p[i] = i;
      this.values[i] = rand();
    }
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  noise(x, y, z) {
    const perm = this.perm;
    const vals = this.values;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = x - xi;
    const yf = y - yi;
    const zf = z - zi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const w = zf * zf * (3 - 2 * zf);
    const X = xi & 255;
    const Y = yi & 255;
    const Z = zi & 255;
    const a = perm[X] + Y;
    const aa = perm[a] + Z;
    const ab = perm[a + 1] + Z;
    const b = perm[X + 1] + Y;
    const ba = perm[b] + Z;
    const bb = perm[b + 1] + Z;

    const x1 = vals[perm[aa]] + (vals[perm[ba]] - vals[perm[aa]]) * u;
    const x2 = vals[perm[ab]] + (vals[perm[bb]] - vals[perm[ab]]) * u;
    const x3 = vals[perm[aa + 1]] + (vals[perm[ba + 1]] - vals[perm[aa + 1]]) * u;
    const x4 = vals[perm[ab + 1]] + (vals[perm[bb + 1]] - vals[perm[ab + 1]]) * u;
    const y1 = x1 + (x2 - x1) * v;
    const y2 = x3 + (x4 - x3) * v;
    return y1 + (y2 - y1) * w;
  }

  // Fractal sum of octaves, returned in roughly [0, 1].
  fbm(x, y, z, octaves = 4, lacunarity = 2.0, gain = 0.5) {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.noise(x * f + o * 17.3, y * f + o * 31.7, z * f + o * 7.1);
      norm += amp;
      amp *= gain;
      f *= lacunarity;
    }
    return sum / norm;
  }
}
