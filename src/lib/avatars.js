// 16 animal avatars as pure inline SVG built with createElementNS.
// Index = avatar number stored in the DB. Never uses innerHTML.

const NS = 'http://www.w3.org/2000/svg';

export const AVATARS = [
  { key: 'bat', name: 'Bat' },
  { key: 'grackle', name: 'Grackle' },
  { key: 'armadillo', name: 'Armadillo' },
  { key: 'longhorn', name: 'Longhorn' },
  { key: 'duck', name: 'Duck' },
  { key: 'dachshund', name: 'Dachshund' },
  { key: 'possum', name: 'Possum' },
  { key: 'cat', name: 'Cat' },
  { key: 'fox', name: 'Fox' },
  { key: 'owl', name: 'Owl' },
  { key: 'deer', name: 'Deer' },
  { key: 'turtle', name: 'Turtle' },
  { key: 'raccoon', name: 'Raccoon' },
  { key: 'frog', name: 'Frog' },
  { key: 'rabbit', name: 'Rabbit' },
  { key: 'coyote', name: 'Coyote' },
];

const INK = '#14110f';
const WHITE = '#ffffff';
const PINK = '#f9a8c9';

/* ---------- tiny drawing helpers (all take the parent node first) ---------- */

function node(parent, tag, attrs) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, String(attrs[k]));
  parent.appendChild(n);
  return n;
}
const circle = (g, cx, cy, r, fill) => node(g, 'circle', { cx, cy, r, fill });
const ellipse = (g, cx, cy, rx, ry, fill) => node(g, 'ellipse', { cx, cy, rx, ry, fill });
const path = (g, d, fill) => node(g, 'path', { d, fill });
const line = (g, d, stroke, w = 2.5) =>
  node(g, 'path', { d, fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });

const fmt = (n) => String(Math.round(n * 100) / 100);
// Mirror an absolute M/L/Q/C/Z path across x = 32.
function mirror(d) {
  return d.replace(/([MLQCZ])([^MLQCZ]*)/g, (_, cmd, args) => {
    const t = args.trim();
    if (!t) return cmd;
    return cmd + t.split(/[\s,]+/).map((n, i) => (i % 2 === 0 ? fmt(64 - Number(n)) : n)).join(' ');
  });
}
function symPath(g, d, fill) { path(g, d, fill); path(g, mirror(d), fill); }
function symLine(g, d, stroke, w) { line(g, d, stroke, w); line(g, mirror(d), stroke, w); }
function symCircle(g, cx, cy, r, fill) { circle(g, cx, cy, r, fill); circle(g, 64 - cx, cy, r, fill); }
function symEllipse(g, cx, cy, rx, ry, fill) { ellipse(g, cx, cy, rx, ry, fill); ellipse(g, 64 - cx, cy, rx, ry, fill); }

// Shared eye style: dark pupil r3.6 + white glint. Optional ring behind it.
function eyes(g, y, dx = 8, ring) {
  for (const x of [32 - dx, 32 + dx]) {
    if (ring) circle(g, x, y, ring.r, ring.fill);
    circle(g, x, y, 3.6, INK);
    circle(g, x + 1.3, y - 1.4, 1.2, WHITE);
  }
}

/* ---------- the animals ---------- */

const FACES = {
  bat(g) {
    symPath(g, 'M15 38 L9 9 L31 25 Z', '#3b3350');
    symPath(g, 'M17 31 L14 17 L25 26 Z', PINK);
    circle(g, 32, 39, 17, '#4a4263');
    eyes(g, 37);
    ellipse(g, 32, 43, 3, 2, PINK);
    symPath(g, 'M27 47 L30 47 L28.5 52 Z', WHITE);
  },
  grackle(g) {
    path(g, 'M26 22 Q32 12 40 20 L36 26 Z', '#1d2433');
    circle(g, 32, 37, 18, '#1d2433');
    ellipse(g, 32, 26, 9, 3.5, '#3d4d73');
    eyes(g, 34, 8.5, { r: 5.6, fill: '#facc15' });
    path(g, 'M25 40 L39 40 L32 58 Z', '#4b4f58');
  },
  armadillo(g) {
    symCircle(g, 15, 33, 4.5, '#8d7a6a');
    ellipse(g, 32, 43, 15, 13, '#dcc7a8');
    path(g, 'M13 36 A19 19 0 0 1 51 36 Z', '#8d7a6a');
    line(g, 'M17 29 Q32 21 47 29 M14.5 34 Q32 26 49.5 34', '#5e4e42', 2.4);
    ellipse(g, 32, 51, 7, 5, '#c4a984');
    ellipse(g, 32, 49, 2.6, 2, INK);
    eyes(g, 43);
  },
  longhorn(g) {
    symLine(g, 'M22 24 Q6 26 4 10', '#f3e9d2', 5);
    symEllipse(g, 15, 31, 6.5, 3.5, '#6b3a20');
    ellipse(g, 32, 38, 15, 17, '#8b4a2b');
    ellipse(g, 32, 27, 5, 7, '#f3e9d2');
    ellipse(g, 32, 51, 10.5, 7, '#f0c9a8');
    symCircle(g, 27.5, 51, 1.6, '#7a4a30');
    eyes(g, 37);
  },
  duck(g) {
    circle(g, 32, 35, 19, '#fde047');
    line(g, 'M30 17 Q31 9 38 12', '#fde047', 3.5);
    symCircle(g, 17, 42, 3.2, '#fdba74');
    eyes(g, 31);
    ellipse(g, 32, 46, 13, 7.5, '#fb923c');
    line(g, 'M22 46 Q32 50 42 46', '#c2410c', 2);
  },
  dachshund(g) {
    symPath(g, 'M20 24 Q6 26 7 48 Q8 57 16 55 Q23 51 23 36 Z', '#6b3f24');
    ellipse(g, 32, 36, 14, 16, '#b9743f');
    ellipse(g, 32, 47, 8.5, 7, '#dba670');
    ellipse(g, 32, 43, 4.2, 3, INK);
    line(g, 'M32 46 L32 49 M27 50 Q32 53 37 50', INK, 2);
    eyes(g, 32);
  },
  possum(g) {
    symCircle(g, 16, 21, 8, '#7b8494');
    symCircle(g, 16, 21, 4.2, PINK);
    ellipse(g, 32, 38, 16, 17, '#eceef2');
    symEllipse(g, 23, 34, 6.5, 6, '#a3abb8');
    eyes(g, 34);
    ellipse(g, 32, 49, 4.5, 3.4, '#f472b6');
    line(g, 'M32 52 L32 54 M28 56 Q32 53 36 56', '#7b8494', 2);
  },
  cat(g) {
    symPath(g, 'M14 34 L12 9 L30 22 Z', '#f2a65a');
    symPath(g, 'M17 29 L16 17 L25 23 Z', PINK);
    ellipse(g, 32, 38, 18, 16, '#f2a65a');
    eyes(g, 36);
    path(g, 'M29.5 42 L34.5 42 L32 45.5 Z', '#ec4899');
    line(g, 'M32 45.5 L32 48 M32 48 Q29.5 51 27 49 M32 48 Q34.5 51 37 49', INK, 2);
    symLine(g, 'M19 45 L5 43 M19 49 L6 53', WHITE, 2);
  },
  fox(g) {
    path(g, 'M32 55 L9 34 L11 12 L26 23 Q32 21 38 23 L53 12 L55 34 Z', '#f97316');
    symPath(g, 'M14 24 L14.5 17 L21 22 Z', '#3a2418');
    symPath(g, 'M10 35 Q21 40 32 55 L17 52 Q9 46 10 35 Z', '#fff7ed');
    circle(g, 32, 53, 3.2, INK);
    eyes(g, 34);
  },
  owl(g) {
    symPath(g, 'M16 28 L12 9 L29 20 Z', '#5a3b22');
    circle(g, 32, 38, 20, '#a0714a');
    eyes(g, 35, 10, { r: 9, fill: '#f5e6c8' });
    path(g, 'M28.5 42 L35.5 42 L32 50 Z', '#fb923c');
  },
  deer(g) {
    symLine(g, 'M24 23 L20 6 M21.5 15 L13 11', '#e8cfa4', 3.2);
    symPath(g, 'M20 31 Q5 24 5 33 Q9 42 20 39 Z', '#c68a52');
    symPath(g, 'M18 33 Q10 29 9 33 Q12 37 18 36 Z', PINK);
    ellipse(g, 32, 40, 14.5, 17, '#c68a52');
    ellipse(g, 32, 51, 8.5, 6, '#f1d9b8');
    ellipse(g, 32, 49, 3.6, 2.7, INK);
    eyes(g, 37);
  },
  turtle(g) {
    ellipse(g, 32, 43, 16, 15, '#9be16a');
    path(g, 'M12 37 A20 20 0 0 1 52 37 Z', '#2f8f4e');
    line(g, 'M19 37 L25 28 L39 28 L45 37 M25 28 L27 20 M39 28 L37 20', '#86e0a0', 2.2);
    eyes(g, 44);
    symCircle(g, 20, 51, 2.6, '#f9a8a8');
    line(g, 'M28 52 Q32 55 36 52', INK, 2);
  },
  raccoon(g) {
    symCircle(g, 16, 21, 7, '#6b7280');
    ellipse(g, 32, 38, 19, 16, '#9aa3b0');
    symEllipse(g, 23, 35, 9, 7, '#2b3038');
    path(g, 'M32 22 L27.5 33 L36.5 33 Z', '#f3f4f6');
    ellipse(g, 32, 49, 9.5, 7, '#f3f4f6');
    ellipse(g, 32, 46, 3.6, 2.7, INK);
    eyes(g, 35, 9, { r: 5, fill: '#f3f4f6' });
  },
  frog(g) {
    symCircle(g, 20, 25, 10, '#5fcf5f');
    ellipse(g, 32, 43, 22, 15, '#5fcf5f');
    eyes(g, 24, 12, { r: 6.4, fill: WHITE });
    line(g, 'M14 47 Q32 59 50 47', '#1f6b2f', 2.6);
    symCircle(g, 28, 38, 1.5, '#1f6b2f');
  },
  rabbit(g) {
    symEllipse(g, 23, 16, 6, 13.5, '#f5f5f4');
    symEllipse(g, 23, 17, 3, 9.5, PINK);
    ellipse(g, 32, 43, 17, 15, '#f5f5f4');
    eyes(g, 41);
    ellipse(g, 32, 47, 3, 2.2, '#ec4899');
    line(g, 'M32 49 L32 51 M28 52 Q32 55 36 52', '#9a8f8f', 2);
    symCircle(g, 20, 48, 3, '#fbcfe0');
  },
  coyote(g) {
    symPath(g, 'M14 34 L12 6 L30 22 Z', '#b08a5e');
    symPath(g, 'M17 28 L16 15 L25 22 Z', '#3a2a1c');
    path(g, 'M11 28 Q32 16 53 28 Q52 40 40 50 Q32 56 24 50 Q12 40 11 28 Z', '#c9a06b');
    ellipse(g, 32, 48, 7.5, 9, '#efe0c4');
    ellipse(g, 32, 55, 4, 3, INK);
    eyes(g, 33);
  },
};

const ORDER = AVATARS.map((a) => FACES[a.key]);

function placeholder(g) {
  circle(g, 32, 32, 30, '#3a4556');
  line(g, 'M32 16 L32 9', '#8a99ad', 2.4);
  circle(g, 32, 8, 3, '#38bdf8');
  node(g, 'rect', { x: 13, y: 22, width: 38, height: 22, rx: 11, fill: '#121821' });
  circle(g, 24, 33, 4, '#38bdf8');
  circle(g, 40, 33, 4, '#38bdf8');
  line(g, 'M25 52 L39 52', '#8a99ad', 2.6);
}

/**
 * Build an avatar badge.
 * @param {number|null|undefined} index avatar number (0..15)
 * @param {{size?: number, title?: string}} [opts] title is untrusted text (player name)
 * @returns {SVGSVGElement}
 */
export function avatarSVG(index, { size = 40, title } = {}) {
  const valid = Number.isInteger(index) && index >= 0 && index < ORDER.length;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('role', 'img');
  svg.setAttribute('focusable', 'false');
  const label = (typeof title === 'string' && title) ? title : valid ? AVATARS[index].name : 'No avatar';
  svg.setAttribute('aria-label', label);
  const t = document.createElementNS(NS, 'title');
  t.textContent = label;
  svg.appendChild(t);

  if (!valid) {
    placeholder(svg);
    return svg;
  }
  const hue = (index * 22.5 + 25) % 360;
  node(svg, 'circle', {
    cx: 32, cy: 32, r: 30,
    fill: `oklch(0.64 0.17 ${hue})`,
    stroke: `oklch(0.46 0.12 ${hue})`,
    'stroke-width': 2,
  });
  ORDER[index](svg);
  return svg;
}
