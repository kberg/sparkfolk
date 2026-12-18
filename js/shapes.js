// Settlement size levels and the shape each one is drawn with. The same
// outlines are used on the globe (canvas) and in the side panel (SVG).

export const LEVEL_NAMES = ['Camp', 'Village', 'Town', 'City'];

export function levelOf(pop) {
  if (pop < 10) return 0;
  if (pop < 30) return 1;
  if (pop < 70) return 2;
  return 3;
}

export function levelName(pop) {
  return LEVEL_NAMES[levelOf(pop)];
}

const hexagon = [];
for (let k = 0; k < 6; k++) {
  const a = Math.PI / 6 + (k * Math.PI) / 3;
  hexagon.push([Math.cos(a), Math.sin(a)]);
}

// Outlines in a unit box (y points down), roughly radius 1.
const OUTLINES = [
  // Camp: a tent
  [[0, -1.15], [1.1, 0.85], [-1.1, 0.85]],
  // Village: a little house
  [[0, -1.1], [1, -0.2], [1, 0.95], [-1, 0.95], [-1, -0.2]],
  // Town: a hexagon
  hexagon,
  // City: a castle with battlements
  [
    [-1, 1], [-1, -1.05], [-0.6, -1.05], [-0.6, -0.6], [-0.2, -0.6], [-0.2, -1.05], [0.2, -1.05],
    [0.2, -0.6], [0.6, -0.6], [0.6, -1.05], [1, -1.05], [1, 1],
  ],
];

// Traces the outline for a level, centred on (x, y) with radius r.
export function traceShape(ctx, level, x, y, r) {
  const pts = OUTLINES[level];
  ctx.beginPath();
  ctx.moveTo(x + pts[0][0] * r, y + pts[0][1] * r);
  for (let k = 1; k < pts.length; k++) ctx.lineTo(x + pts[k][0] * r, y + pts[k][1] * r);
  ctx.closePath();
}

// A small inline SVG of a level's shape, for lists and legends.
export function shapeSvg(level, color, size = 12) {
  const pts = OUTLINES[level].map(([px, py]) => `${(px * 0.85).toFixed(2)},${(py * 0.85).toFixed(2)}`).join(' ');
  return (
    `<svg class="shape" width="${size}" height="${size}" viewBox="-1.1 -1.1 2.2 2.2" aria-hidden="true">` +
    `<polygon points="${pts}" fill="${color}" stroke="rgba(20,8,4,0.85)" stroke-width="0.18" stroke-linejoin="round"/></svg>`
  );
}
