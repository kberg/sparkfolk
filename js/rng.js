// Small seeded random number helpers so a planet seed always produces the same world.

export function mulberry32(seed) {
  let a = seed >>> 0;
  const next = function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // So a saved game continues with exactly the same random sequence.
  next.getState = () => a;
  next.setState = (v) => {
    a = v | 0;
  };
  return next;
}

// Turns any text (or number) into a 32-bit seed.
export function hashSeed(value) {
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
