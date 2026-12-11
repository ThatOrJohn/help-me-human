// Robotaxi forward-camera PERCEPTION FEED. Pure inline SVG, no deps.
// renderCamera(containerEl, ticket) -> fills the container with one responsive SVG.
// All DB-derived text goes through esc() before it touches markup.
import './camera.css';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const n = (v) => Math.round(v * 10) / 10;

// ---------- palette (CSS vars: tokens.css + camera.css) ----------
const P = {
  sil: 'var(--cam-sil)', dark: 'var(--cam-dark)', org: 'var(--cam-orange)', pink: 'var(--cam-pink)',
  brown: 'var(--cam-brown)', duck: 'var(--cam-duck)', water: 'var(--cam-water)', paper: 'var(--cam-paper)',
  card: 'var(--cam-card)', led: 'var(--cam-led)', amber: 'var(--stuck)', cyan: 'var(--driving)',
  red: 'var(--jammed)', green: 'var(--recovering)', text: 'var(--text)', muted: 'var(--muted)', faint: 'var(--faint)',
};

// ---------- tiny SVG string helpers ----------
const at = (o) => Object.entries(o).map(([k, v]) => ` ${k}="${v}"`).join('');
const rect = (x, y, w, h, fill, o = {}) => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${at(o)}/>`;
const circ = (x, y, r, fill, o = {}) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}"${at(o)}/>`;
const path = (d, fill, o = {}) => `<path d="${d}" fill="${fill}"${at(o)}/>`;
const stroke = (d, col, w = 1.5, o = {}) => `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}"${at(o)}/>`;
const text = (x, y, s, o = {}) => `<text x="${n(x)}" y="${n(y)}"${at(o)}>${esc(s)}</text>`;
const poly = (pts, fill, o = {}) => path('M' + pts.map((p) => p.join(' ')).join('L') + 'Z', fill, o);

// seeded random for stable variation
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

// shared <defs> shapes referenced with <use>
const sym = (c, id, inner) => c.defs.push(`<g id="${c.uid}-${id}">${inner}</g>`);
const use = (c, id, x, y, s = 1, o = {}) =>
  `<use href="#${c.uid}-${id}" transform="translate(${n(x)} ${n(y)}) scale(${n(s)} ${n(Math.abs(s))})"${at(o)}/>`;
const flipUse = (c, id, x, y, s, dir, o = {}) => use(c, id, x, y, s * dir, o);

const HY = 170; // horizon
const hw = (y) => 12 + (y - HY) * 1.513; // road half width at y
const hoodY = (x) => 388 - 64 * (x / 640) * (1 - x / 640);

// person silhouette, feet at (0,0), ~12 tall
const PERSON = 'M-2.2 -10a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0zM-3 -7.4h6v7.4h-6z';
const hatPath = (x, y, s) =>
  `M${n(x - 7 * s)} ${n(y)}a${n(7 * s)} ${n(2 * s)} 0 1 0 ${n(14 * s)} 0a${n(7 * s)} ${n(2 * s)} 0 1 0 ${n(-14 * s)} 0zM${n(x - 3 * s)} ${n(y - 0.5 * s)}l${n(0.5 * s)} ${n(-4 * s)}h${n(5 * s)}l${n(0.5 * s)} ${n(4 * s)}z`;

// ---------- perception boxes ----------
function box(x, y, w, h, label, blocking = false, xmax = 636) {
  const col = blocking ? P.amber : P.cyan;
  const tw = label.length * 6.6 + 10;
  const tx = Math.max(4, Math.min(x, xmax - tw));
  const ty = y >= 18 ? y - 15 : y + h + 1;
  return (
    `<g class="bb${blocking ? ' blk' : ''}">` +
    rect(x, y, w, h, col, { 'fill-opacity': 0.07, stroke: col, 'stroke-width': 1.5 }) +
    rect(tx, ty, tw, 15, col) +
    text(tx + 5, ty + 11, label, { class: 'bl', fill: 'var(--bg)' }) +
    '</g>'
  );
}

// ---------- base scene ----------
function baseScene(c) {
  const { uid, time: T, r } = c;
  let s = '';
  // sky + ground
  s += rect(0, 0, 640, HY + 2, `url(#${uid}-sky)`);
  if (T === 'night') {
    let d = '';
    for (let i = 0; i < 16; i++) d += `M${n(r() * 640)} ${n(r() * 130)}h1.4v1.4h-1.4z`;
    s += path(d, P.text, { opacity: 0.5 });
  }
  s += rect(0, HY, 640, 230, 'var(--cam-walk)');
  // buildings
  const L = [[-5, 70, 60, 238], [70, 135, 95, 216], [135, 195, 120, 200], [195, 245, 140, 190], [245, 292, 152, 182]];
  const Rr = [[570, 645, 75, 238], [505, 570, 105, 216], [445, 505, 128, 200], [395, 445, 145, 190], [348, 395, 155, 182]];
  let win = '';
  [...L, ...Rr].forEach(([x0, x1, top, base], i) => {
    s += rect(x0, top, x1 - x0, base - top, i % 2 ? 'var(--cam-bld2)' : 'var(--cam-bld)');
    for (let wy = top + 8; wy < base - 12; wy += 14)
      for (let wx = x0 + 7; wx < x1 - 9; wx += 12) if (r() < 0.45) win += `M${n(wx)} ${n(wy)}h5v6h-5z`;
  });
  s += rect(296, 150, 14, 22, 'var(--cam-bld)') + rect(330, 144, 12, 28, 'var(--cam-bld2)');
  s += path(win, 'var(--cam-win)', { class: 'win' });
  // road
  s += poly([[308, HY], [332, HY], [680, 400], [-40, 400]], P.dark);
  s += stroke(`M308 ${HY}L-40 400M332 ${HY}L680 400`, P.muted, 1.2, { opacity: 0.5 });
  let dash = '';
  for (let i = 0; i < 6; i++) {
    const y1 = HY + 8 + 230 * Math.pow(i / 6.2, 1.7), y2 = HY + 8 + 230 * Math.pow((i + 0.5) / 6.2, 1.7);
    const w1 = 0.5 + (y1 - HY) * 0.045, w2 = 0.5 + (y2 - HY) * 0.045;
    dash += `M${n(320 - w1)} ${n(y1)}L${n(320 + w1)} ${n(y1)}L${n(320 + w2)} ${n(y2)}L${n(320 - w2)} ${n(y2)}z`;
  }
  s += path(dash, P.muted, { opacity: 0.55 });
  // streetlights
  if (T !== 'day') {
    let poles = '', glow = '';
    [[300, 174], [250, 186], [170, 208], [40, 262]].forEach(([x, b]) => {
      const k = (b - HY) / 230, h = 24 + 150 * k;
      [x, 640 - x].forEach((px) => {
        poles += `M${px} ${b}V${n(b - h)}`;
        glow += circ(px, b - h, 8 + 34 * k, `url(#${uid}-glow)`);
      });
    });
    s += stroke(poles, P.faint, 1.4) + `<g class="lamps ${T}">${glow}</g>`;
  }
  return s + hood();
}

const hood = () =>
  path('M-10 400V388Q320 356 650 388V400Z', 'var(--cam-hood)') +
  stroke('M-10 388Q320 356 650 388', P.muted, 1, { opacity: 0.45 });

// ---------- scenario drawings (each its own small function) ----------
const S = {};

S.bats = (c) => {
  const r = c.r;
  sym(c, 'bat', path('M-8 -2Q-4 -5 0 0Q4 -5 8 -2Q5 2 0 1Q-5 2 -8 -2Z', 'currentColor'));
  let a = '', b = '';
  for (let i = 0; i < 34; i++) {
    const x = 320 + (r() + r() - 1) * 170, y = 175 + (r() + r() - 1) * 105, s = 0.7 + r() * 1.1;
    if (i % 2) a += use(c, 'bat', x, y, s); else b += use(c, 'bat', x, y, s);
  }
  return (
    `<ellipse cx="320" cy="175" rx="165" ry="110" fill="${P.dark}" opacity=".5"/>` +
    `<g color="${P.dark}" stroke="${P.muted}" stroke-width=".5" class="flutter">${a}</g><g color="${P.dark}" stroke="${P.muted}" stroke-width=".5" class="flutter b">${b}</g>` +
    box(150, 62, 340, 230, 'WALL 97%', true) +
    box(450, 235, 120, 50, 'WALL (MOVING) 94%') +
    box(60, 300, 100, 50, 'WEATHER 3%')
  );
};

S.grackles = (c) => {
  const r = c.r;
  sym(c, 'bird', path('M-7 -5a7 4.5 0 1 0 14 0a7 4.5 0 1 0 -14 0zM4 -10a3 3 0 1 0 6 0a3 3 0 1 0 -6 0zM10 -10.5l5 1.3l-5 1.3zM-5 -6l-12 5l1 2z', 'currentColor'));
  let birds = '';
  for (let i = 0; i < 11; i++) {
    const x = 40 + i * 55 + r() * 20, d = r() < 0.5 ? 1 : -1;
    birds += flipUse(c, 'bird', x, hoodY(x) + 8, 1.5 + r() * 0.4, d);
  }
  let eyes = '';
  for (let i = 0; i < 11; i++) eyes += `M${60 + i * 54} ${n(hoodY(60 + i * 54) - 6)}h1.5v1.5h-1.5z`;
  return (
    `<ellipse cx="30" cy="70" rx="80" ry="45" fill="${P.dark}" opacity=".85"/><ellipse cx="620" cy="95" rx="70" ry="40" fill="${P.dark}" opacity=".8"/>` +
    `<g color="${P.dark}" stroke="${P.muted}" stroke-width=".6">${birds}</g>` +
    use(c, 'bird', 470, 130, 1.4, { color: P.dark, class: 'flutter' }) +
    box(20, 335, 600, 58, 'HOOD ORNAMENT ×200 96%', true) +
    box(430, 100, 80, 50, 'GLITTER (ANGRY) 78%') +
    box(2, 40, 150, 62, 'ROOF: RESIDENTIAL 100%')
  );
};

S.cone = () =>
  poly([[320, 328], [339, 388], [301, 388]], P.org) +
  poly([[316, 346], [324, 346], [327, 358], [313, 358]], P.text, { opacity: 0.9 }) +
  poly([[308, 370], [332, 370], [334, 378], [306, 378]], P.text, { opacity: 0.9 }) +
  rect(292, 388, 56, 6, P.org) +
  box(280, 322, 80, 76, 'CONSTRUCTION_ZONE (SELF) 88%', true) +
  box(235, 190, 170, 60, 'SPEED LIMIT: 3 (NEW) 91%');

S.pedicabs = (c) => {
  sym(c, 'pc', stroke('M-14 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0M8 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0M-8 -6L2 -14H14L14 -6', P.sil, 1.4) +
    path('M-12 -16Q2 -26 18 -16Z', 'currentColor') + path('M-9 -17h2v2h-2zM-1 -20h2v2h-2zM7 -19h2v2h-2zM14 -17h2v2h-2z', P.led));
  const spots = [[90, 300, 1.7, 'pink'], [60, 235, 1.2, 'cyan'], [560, 305, 1.7, 'cyan'], [590, 240, 1.2, 'pink'], [220, 215, 0.9, 'cyan'], [320, 205, 0.8, 'pink'], [420, 215, 0.9, 'cyan'], [170, 360, 2, 'pink']];
  const g = spots.map(([x, y, s, col], i) => use(c, 'pc', x, y, i % 3 === 2 ? -s : s, { color: col === 'pink' ? P.pink : P.cyan })).join('');
  return (
    `<g>${g}</g>` +
    box(165, 160, 310, 76, 'TAXI_RANK 91%', true) +
    box(20, 190, 140, 160, 'COMPETITOR ×14 100%') +
    box(500, 215, 130, 110, 'FRIEND? 23%')
  );
};

S.ducks = (c) => {
  sym(c, 'duck', path('M-6 -4a6 4 0 1 0 12 0a6 4 0 1 0 -12 0zM3 -9a3 3 0 1 0 6 0a3 3 0 1 0 -6 0zM9 -9l4 1l-4 1z', 'currentColor'));
  let d = '';
  for (let i = 0; i < 10; i++) {
    const x = 455 - i * 38 - (i ? 14 : 0);
    d += use(c, 'duck', x, 305 + Math.sin(i * 2) * 5, i ? 1.4 : 2.4, { color: i ? P.duck : P.org });
  }
  return (
    `<g>${d}</g>` +
    box(120, 275, 365, 46, 'PEDESTRIAN ×10 (SMALL) 99%', true) +
    box(430, 255, 70, 62, 'SUPERVISOR 74%') +
    box(240, 345, 130, 30, 'PUDDLE (LOUD) 40%')
  );
};

S.bachelorettes = (c) => {
  sym(c, 'pp', path(PERSON, 'currentColor'));
  let people = '', hats = '', sash = '';
  [[120, 360, 5], [210, 345, 5.3], [300, 365, 5.6], [400, 350, 5.2], [490, 362, 5.4], [575, 345, 4.8]].forEach(([x, y, s], i) => {
    people += use(c, 'pp', x, y, s, { color: i % 2 ? P.sil : P.muted });
    hats += hatPath(x, y - 11 * s, s * 0.85);
    sash += `M${n(x - 3 * s)} ${n(y - 7.4 * s)}l${n(6 * s)} ${n(5 * s)}h${n(-2 * s)}l${n(-4 * s)} ${n(-4 * s)}z`;
  });
  return (
    people + path(sash, P.pink, { opacity: 0.85 }) + path(hats, P.pink) +
    circ(210, 150, 40, `url(#${c.uid}-glow)`, { class: 'lamps night' }) +
    box(60, 255, 560, 140, 'PASSENGER ×6 (RESERVED: 1) 98%', true) +
    box(80, 275, 530, 60, 'HAT ×6 (PINK) 100%') +
    box(195, 205, 70, 35, 'TIARA 71%')
  );
};

S.band = (c) => {
  sym(c, 'pp', path(PERSON, 'currentColor'));
  let z = '';
  for (let i = -4; i <= 4; i++) {
    const f1 = i * 0.2 - 0.07, f2 = i * 0.2 + 0.07;
    z += `M${n(320 + f1 * hw(262))} 262L${n(320 + f2 * hw(262))} 262L${n(320 + f2 * hw(310))} 310L${n(320 + f1 * hw(310))} 310z`;
  }
  return (
    path(z, P.text, { opacity: 0.35 }) +
    circ(200, 250, 70, `url(#${c.uid}-glow)`, { class: 'lamps night', style: 'color:var(--cam-pink)' }) +
    // amps, kit, players
    rect(150, 262, 28, 34, P.dark, { stroke: P.faint }) + rect(462, 262, 28, 34, P.dark, { stroke: P.faint }) +
    circ(320, 280, 17, P.dark, { stroke: P.sil, 'stroke-width': 2 }) + stroke('M296 258h22M326 258h22M310 240V290', P.sil, 1.6) +
    use(c, 'pp', 320, 268, 3, { color: P.muted }) +
    use(c, 'pp', 222, 312, 3.6, { color: P.sil }) + stroke('M222 290L250 280', P.sil, 2) +
    use(c, 'pp', 420, 312, 3.6, { color: P.sil }) + stroke('M420 290L394 276', P.sil, 2) +
    use(c, 'pp', 325, 340, 4, { color: P.muted }) + stroke('M360 345V300M360 300h-8', P.sil, 1.5) +
    box(140, 235, 360, 125, 'CROSSWALK: OCCUPIED (12 MIN) 96%', true) +
    box(297, 262, 46, 36, 'ROUNDABOUT 73%') +
    box(200, 285, 245, 28, 'PEDESTRIAN ×4 (TUNING) 97%')
  );
};

S.dachshunds = (c) => {
  sym(c, 'dog', path('M0 -6h22v6h-22zM22 -8h7v4h-7zM29 -6h4v2.5h-4zM23 -9h3v5h-3zM2 0h2v4h-2zM6 0h2v4h-2zM16 0h2v4h-2zM20 0h2v4h-2zM-5 -8l5 3v2l-5 -3z', 'currentColor'));
  let d = '', cape = '', hats = '';
  const cols = [P.org, P.pink, P.cyan, P.green, P.amber];
  for (let i = 0; i < 14; i++) {
    const row = i % 2, x = 40 + Math.floor(i / 2) * 78 + row * 30, y = row ? 255 : 300, s = row ? 1.2 : 1.7;
    d += use(c, 'dog', x, y, s, { color: P.brown });
    cape += rect(x + 5 * s, y - 8 * s, 9 * s, 2.5 * s, cols[i % 5]);
    if (i % 3 === 0) hats += `M${n(x + 24 * s)} ${n(y - 9 * s)}h${n(3 * s)}l${n(-1.5 * s)} ${n(-4 * s)}z`;
  }
  return (
    `<g stroke="${P.dark}" stroke-width=".5">${d}</g>` + cape + path(hats, P.amber) +
    box(15, 215, 610, 120, 'CONVEYOR_BELT (ORGANIC) 87%', true) +
    box(480, 285, 120, 50, 'HOT_DOG ×400 96%')
  );
};

S.sign = (c) => {
  const x = 440, y = 100;
  return (
    rect(x + 60, y + 60, 4, 130, P.faint) +
    rect(x, y, 124, 60, P.dark, { stroke: P.muted }) +
    rect(x + 3, y + 3, 118, 54, `url(#${c.uid}-dots)`) +
    `<g class="flipA">${text(x + 62, y + 38, 'ROAD CLOSED', { fill: P.amber, 'text-anchor': 'middle', class: 'flip' })}</g>` +
    `<g class="flipB">${text(x + 62, y + 38, 'ROAD OPEN', { fill: P.green, 'text-anchor': 'middle', class: 'flip' })}</g>` +
    `<g class="flipA">${box(x - 8, y - 8, 140, 76, 'ROAD: CLOSED 100%', true)}</g>` +
    `<g class="flipB">${box(x - 8, y - 8, 140, 76, 'ROAD: OPEN 100%')}</g>` +
    box(250, 250, 140, 60, 'SIGN (RELIABLE) 3%')
  );
};

S.scooters = (c) => {
  const r = c.r;
  sym(c, 'sc', stroke('M-10 0H8M8 0L11 -16M7 -16H15M-12 2a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M6 2a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'currentColor', 1.6));
  let s = '';
  for (let i = 0; i < 14; i++) {
    const x = 320 + (r() - 0.5) * 220, y = 270 + (r() - 0.5) * 70, rot = (r() - 0.5) * 140;
    s += `<use href="#${c.uid}-sc" transform="translate(${n(x)} ${n(y)}) rotate(${n(rot)}) scale(${n(1.5 + r() * 0.6)})" color="${i % 3 ? P.sil : P.cyan}"/>`;
  }
  return (
    s + text(395, 205, '"please park properly"', { fill: P.muted, 'font-size': 10, 'font-style': 'italic' }) +
    box(190, 220, 260, 110, 'CURB ×14 (ROAD-SHAPED) 92%', true) +
    box(430, 188, 160, 24, 'SCOOTER (TALKING) 100%')
  );
};

S.flood = (c) => {
  const r = c.r;
  let rain = '';
  for (let i = 0; i < 28; i++) {
    const x = r() * 640, y = r() * 330;
    rain += `M${n(x)} ${n(y)}l-5 14`;
  }
  return (
    poly([[70, 232], [570, 232], [700, 400], [-60, 400]], P.water, { opacity: 0.9 }) +
    `<g class="ripple">${stroke('M120 262q20 -6 40 0t40 0t40 0t40 0M330 300q20 -6 40 0t40 0t40 0t40 0M60 350q20 -6 40 0t40 0t40 0', P.text, 1.2, { opacity: 0.3 })}</g>` +
    rect(522, 130, 4, 110, P.faint) + rect(470, 100, 110, 42, P.paper) +
    text(525, 118, 'TURN AROUND', { 'text-anchor': 'middle', class: 'sg', fill: P.dark }) +
    text(525, 133, "DON'T DROWN", { 'text-anchor': 'middle', class: 'sg', fill: P.dark }) +
    stroke(rain, P.muted, 1, { opacity: 0.35, class: 'rain' }) +
    box(95, 222, 490, 130, 'ROAD (VERY SHINY) 94%', true) +
    box(462, 92, 126, 56, 'SUGGESTION 41%') +
    box(260, 300, 100, 38, 'BOAT (OURS) 58%')
  );
};

S.tacotruck = (c) => {
  sym(c, 'pp', path(PERSON, 'currentColor'));
  let q = '';
  for (let i = 0; i < 11; i++) q += use(c, 'pp', 55 + i * 26, 238 + i * 8, 1.4 + i * 0.12, { color: i % 2 ? P.sil : P.muted });
  return (
    q +
    rect(235, 150, 250, 130, P.sil, { rx: 6 }) + rect(235, 150, 250, 22, P.org) +
    rect(265, 188, 110, 46, P.amber, { opacity: 0.85 }) + poly([[255, 180], [385, 180], [395, 190], [245, 190]], P.red) +
    text(425, 215, 'TACOS', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 20, 'font-weight': 700 }) +
    circ(285, 282, 18, P.dark, { stroke: P.muted }) + circ(435, 282, 18, P.dark, { stroke: P.muted }) +
    text(360, 167, 'BREAKFAST ALL DAY', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 10, 'font-weight': 700 }) +
    box(225, 140, 270, 160, 'BUILDING (MOVABLE) 90%', true) +
    box(40, 225, 215, 130, 'QUEUE ×40 · WE ARE IN IT 87%') +
    box(500, 230, 120, 40, 'TIME: 14:00 (?) 63%')
  );
};

S.trackstand = (c) =>
  `<g class="wobble">` +
  stroke('M290 330a26 26 0 1 0 52 0a26 26 0 1 0 -52 0M356 330a26 26 0 1 0 52 0a26 26 0 1 0 -52 0M316 330L340 296L388 296L382 330M340 296L330 278M388 296L378 270', P.sil, 3) +
  path('M326 274Q340 250 372 262L384 276L346 288Z', P.cyan, { opacity: 0.9 }) +
  circ(388, 252, 9, P.sil) + path('M380 248h16l2 5h-20z', P.cyan) +
  `</g>` +
  rect(310, 212, 2, 40, P.faint) + circ(311, 215, 5, P.red) +
  box(268, 238, 156, 126, 'ABOUT TO MOVE 100% (T+240s)', true) +
  box(130, 270, 110, 50, 'INTENT: UNKNOWABLE 12%');

S.sticker = (c) =>
  `<g class="lens">` +
  `<g transform="rotate(-6 300 160)">` +
  rect(160, 70, 290, 180, P.paper, { rx: 10 }) + rect(170, 80, 270, 160, P.org, { rx: 6 }) +
  text(305, 140, 'KEEP', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 38, 'font-weight': 700 }) +
  text(305, 180, 'AUSTIN', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 38, 'font-weight': 700 }) +
  text(305, 222, 'WEIRD', { 'text-anchor': 'middle', fill: P.paper, 'font-size': 38, 'font-weight': 700 }) +
  poly([[450, 230], [450, 250], [430, 250]], P.dark, { opacity: 0.5 }) +
  `</g></g>` +
  box(140, 60, 330, 205, 'WEIRD 100%', true) +
  box(470, 215, 140, 70, 'ROAD (ALSO WEIRD) 44%') +
  box(30, 215, 100, 70, 'LENS: FINE 88%');

S.armadillo = (c) =>
  `<g class="lamps night">` + poly([[270, 400], [180, 230], [330, 230]], `url(#${c.uid}-beam)`) + poly([[370, 400], [310, 230], [460, 230]], `url(#${c.uid}-beam)`) + `</g>` +
  path('M270 320a50 34 0 0 1 100 0z', P.card, { opacity: 0.9 }) +
  stroke('M285 320a35 34 0 0 1 4 -28M303 320a20 34 0 0 1 3 -34M322 320V286M340 320a-20 34 0 0 0 -3 -34M356 320a-35 34 0 0 0 -4 -28', P.dark, 1.5) +
  path('M366 316l22 -6l4 8l-24 6zM266 322l-26 6l4 -8l22 -2z', P.card) +
  circ(380, 312, 2, P.amber) + circ(388, 313, 2, P.amber) +
  rect(284, 320, 5, 9, P.card) + rect(345, 320, 5, 9, P.card) +
  box(232, 270, 170, 68, 'BOULDER (THINKING) 85%', true) +
  box(380, 296, 100, 30, 'SMALL TANK 77%');

S.afteryou = (c) =>
  rect(160, 130, 8, 270, P.dark, { opacity: 0.8 }) + rect(472, 130, 8, 270, P.dark, { opacity: 0.8 }) +
  rect(250, 235, 140, 72, 'var(--cam-bld2)', { rx: 10, stroke: P.muted }) +
  poly([[266, 240], [374, 240], [366, 264], [274, 264]], P.dark) +
  rect(304, 224, 32, 12, P.dark, { rx: 4, stroke: P.muted }) + circ(320, 230, 2.5, P.cyan, { class: 'blinkled' }) +
  circ(270, 284, 8, P.text) + circ(370, 284, 8, P.text) +
  circ(270, 284, 22, `url(#${c.uid}-glow)`) + circ(370, 284, 22, `url(#${c.uid}-glow)`) +
  rect(298, 276, 44, 14, P.dark) + rect(300, 294, 40, 10, P.paper) +
  text(320, 302, 'HMH-07', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 8, 'font-weight': 700 }) +
  box(240, 218, 160, 96, 'ONCOMING: MYSELF 99%', true) +
  box(400, 290, 200, 30, 'THEIR_INTENT: YIELD 100%') +
  box(30, 300, 110, 30, 'MY_INTENT: YIELD 100%');

S.cowboy = (c) =>
  rect(15, 138, 200, 125, 'var(--cam-bld2)', { stroke: P.faint }) + poly([[10, 138], [220, 138], [210, 156], [20, 156]], P.red, { opacity: 0.8 }) +
  text(115, 190, 'BOOTS', { 'text-anchor': 'middle', fill: P.amber, 'font-size': 28, 'font-weight': 700 }) +
  rect(95, 205, 40, 58, P.dark) +
  // easel back brace
  stroke('M170 275L195 335M230 275L205 335', P.faint, 2) +
  // cutout, scale 1.6
  path(hatPath(200, 215, 1.9), P.card) + circ(200, 230, 8, P.card) +
  rect(184, 238, 32, 36, P.card) + rect(184, 238, 5, 36, P.brown) + rect(211, 238, 5, 36, P.brown) +
  rect(196, 262, 8, 5, P.amber) + rect(186, 274, 12, 38, P.card) + rect(202, 274, 12, 38, P.card) +
  rect(180, 308, 18, 10, P.brown) + rect(202, 308, 18, 10, P.brown) +
  box(168, 195, 64, 130, 'PEDESTRIAN · INTENT: UNKNOWN 64%', true) +
  box(18, 128, 195, 140, 'RETAIL (BOOTS) 88%') +
  box(240, 270, 150, 50, 'WILL_NOT_CROSS 100%');

S.mariachi = (c) => {
  sym(c, 'pp', path(PERSON, 'currentColor'));
  let people = '', hats = '', studs = '', horns = '', waves = '';
  [[455, 290], [495, 296], [535, 290], [575, 296]].forEach(([x, y], i) => {
    people += use(c, 'pp', x, y, 4, { color: P.dark, stroke: P.sil, 'stroke-width': 0.4 });
    hats += hatPath(x, y - 44, 3.2);
    studs += `M${x - 6} ${y - 24}h1.5v1.5h-1.5zM${x + 4} ${y - 24}h1.5v1.5h-1.5zM${x - 6} ${y - 14}h1.5v1.5h-1.5zM${x + 4} ${y - 14}h1.5v1.5h-1.5z`;
    horns += `M${x - 6} ${y - 30}L${x - 40} ${y - 36}L${x - 40} ${y - 24}z`;
    if (i < 3) waves += `M${x - 48} ${y - 52}a28 28 0 0 0 0 44M${x - 60} ${y - 62}a42 42 0 0 0 0 64`;
  });
  return (
    stroke('M600 238V190M612 242V200M624 238V195', P.faint, 1) +
    circ(600, 182, 9, P.pink) + circ(612, 192, 9, P.sil) + circ(624, 187, 9, P.pink) +
    people + path(hats, P.dark, { stroke: P.sil, 'stroke-width': 0.8 }) + path(studs, P.sil) + path(horns, P.amber) +
    `<g class="wave">${stroke(waves, P.amber, 2)}</g>` +
    box(375, 215, 250, 95, 'EMERGENCY_VEHICLE 82%', true) +
    box(590, 168, 48, 40, 'STROBE 54%', false) +
    box(250, 255, 120, 30, 'SIREN ×3 (IN KEY) 91%')
  );
};

S.mirage = (c) => {
  let heat = '';
  for (let i = 0; i < 5; i++) heat += `M${150 + i * 20} ${190 + i * 25}q20 -5 40 0t40 0t40 0t40 0t40 0t40 0`;
  return (
    circ(320, 168, 26, P.amber, { opacity: 0.85 }) + circ(320, 168, 52, `url(#${c.uid}-glow)`, { style: 'color:var(--cam-orange)' }) +
    `<ellipse cx="320" cy="212" rx="120" ry="24" fill="${P.water}" opacity=".85"/>` +
    `<g class="shimmer">${stroke(heat, P.text, 1.2, { opacity: 0.28 })}</g>` +
    path('M300 262q20 -8 40 0q-6 10 -40 6z', P.dark) +
    text(618, 384, 'EXT 108°F', { 'text-anchor': 'end', fill: P.amber, 'font-size': 12 }) +
    box(190, 184, 260, 56, 'LAKE 77%', true) +
    box(285, 244, 70, 30, 'KAYAK 31%')
  );
};

S.snowflake = () => {
  let f = '';
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3, ca = Math.cos(a), sa = Math.sin(a);
    f += `M320 150L${n(320 + ca * 44)} ${n(150 + sa * 44)}`;
    [0.5, 0.75].forEach((t) => {
      const bx = 320 + ca * 44 * t, by = 150 + sa * 44 * t;
      [-1, 1].forEach((sg) => {
        const b = a + sg * 0.9;
        f += `M${n(bx)} ${n(by)}l${n(Math.cos(b) * 11)} ${n(Math.sin(b) * 11)}`;
      });
    });
  }
  return (
    `<g class="drift">${stroke(f, P.text, 2.4, { 'stroke-linecap': 'round' })}</g>` +
    rect(540, 150, 74, 24, P.dark, { stroke: P.faint }) + text(577, 166, 'OUT OF BREAD', { 'text-anchor': 'middle', fill: P.amber, 'font-size': 7 }) +
    box(262, 98, 116, 104, 'BLIZZARD 100%', true) +
    box(150, 245, 340, 85, 'ROADS: CLOSED (CITY) 100%') +
    box(530, 140, 94, 40, 'PANIC 96%')
  );
};

S.cedar = (c) => {
  const r = c.r;
  let dots = '', trees = '';
  for (let i = 0; i < 70; i++) dots += `M${n(r() * 640)} ${n(r() * 400)}h2v2h-2z`;
  [[80, 250, 1.1], [560, 255, 1.3], [30, 280, 0.8]].forEach(([x, y, s]) => {
    trees += `M${x} ${y - 90 * s}l${34 * s} ${40 * s}h${-14 * s}l${26 * s} ${34 * s}h${-18 * s}l${24 * s} ${30 * s}h${-124 * s}l${24 * s} ${-30 * s}h${-18 * s}l${26 * s} ${-34 * s}h${-14 * s}z`;
  });
  return (
    path(trees, P.green, { opacity: 0.4 }) +
    circ(250, 230, 120, P.org, { opacity: 0.18 }) + circ(420, 190, 140, P.org, { opacity: 0.16 }) +
    path(dots, P.org, { opacity: 0.6, class: 'drift' }) +
    rect(0, 0, 640, 400, P.org, { opacity: 0.12 }) +
    box(190, 120, 270, 150, 'MARS 89%', true) +
    box(520, 150, 110, 120, 'CEDAR (SUSPECT) 100%') +
    box(40, 330, 190, 40, 'SENSOR: ALLERGIC 100%')
  );
};

S.brisket = (c) =>
  box(255, 190, 130, 60, 'ROUTE: SMOKER, 40 MI 31%') +
  rect(400, 205, 220, 160, P.dark, { stroke: P.cyan, 'stroke-width': 1.5 }) +
  text(410, 221, 'CAM_R2 · CABIN', { fill: P.cyan, 'font-size': 9, 'aria-hidden': 'true' }) +
  rect(415, 262, 190, 90, 'var(--cam-bld2)', { rx: 8 }) + rect(480, 232, 60, 34, 'var(--cam-bld2)', { rx: 6 }) +
  rect(458, 262, 110, 56, P.brown, { rx: 16 }) + rect(466, 266, 94, 10, P.card, { rx: 5, opacity: 0.6 }) +
  path('M476 290h4v3h-4zM500 300h4v3h-4zM524 288h4v3h-4zM540 303h4v3h-4zM490 308h4v3h-4z', P.dark) +
  stroke('M420 250L560 345', P.muted, 7) + rect(496, 296, 14, 12, P.sil, { rx: 2 }) +
  box(450, 255, 126, 70, 'PASSENGER (RESTING) 93%', true, 618);

S.outoforder = (c) =>
  `<g transform="rotate(-4 320 150)">` +
  rect(200, 70, 240, 170, P.paper, { rx: 2 }) +
  text(320, 130, 'OUT OF', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 34, 'font-weight': 700 }) +
  text(320, 172, 'ORDER', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 34, 'font-weight': 700 }) +
  text(320, 214, '- MGMT', { 'text-anchor': 'middle', fill: P.dark, 'font-size': 18 }) +
  rect(190, 64, 34, 12, P.amber, { opacity: 0.6 }) + rect(416, 64, 34, 12, P.amber, { opacity: 0.6 }) +
  rect(190, 232, 34, 12, P.amber, { opacity: 0.6 }) + rect(416, 232, 34, 12, P.amber, { opacity: 0.6 }) +
  `</g>` +
  box(180, 54, 280, 200, 'OFFICIAL NOTICE 97%', true) +
  box(470, 215, 150, 40, 'SELF: OUT_OF_ORDER 100%') +
  box(20, 215, 130, 40, 'MGMT: UNREACHABLE 100%');

S.trafficlight = (c) =>
  rect(560, 100, 5, 180, P.faint) + rect(548, 90, 29, 56, P.dark, { stroke: P.muted }) + circ(562, 103, 6, P.red) +
  circ(328, 258, 70, `url(#${c.uid}-glow)`, { style: 'color:var(--jammed)', class: 'lamps night' }) +
  rect(270, 232, 12, 50, P.dark, { transform: 'rotate(18 276 232)' }) + rect(374, 232, 12, 50, P.dark, { transform: 'rotate(-18 380 232)' }) +
  rect(298, 214, 60, 110, P.dark, { rx: 6, stroke: P.amber, 'stroke-width': 2 }) +
  circ(328, 200, 11, P.sil) + rect(316, 196, 24, 4, P.dark) +
  circ(328, 238, 12, P.red) + circ(328, 266, 12, P.faint) + circ(328, 294, 12, P.faint) +
  rect(308, 324, 14, 38, P.dark) + rect(334, 324, 14, 38, P.dark) + rect(303, 360, 22, 8, P.sil) + rect(331, 360, 22, 8, P.sil) +
  box(262, 185, 134, 142, 'SIGNAL: RED 99%', true) +
  box(296, 326, 66, 46, 'SIGNAL (HAS LEGS) 41%');

S.gameday = (c) => {
  const r = c.r;
  sym(c, 'pp', path(PERSON, 'currentColor'));
  let g = '';
  for (let row = 0; row < 4; row++)
    for (let i = 0; i < 9; i++) {
      const y = 232 + row * 36, s = 2 + row * 0.7, x = 20 + i * (640 / 9) + ((row % 2) * 34) + r() * 14;
      g += use(c, 'pp', x, y, s, { color: P.org, opacity: 0.55 + row * 0.12 });
    }
  return (
    g +
    stroke('M90 250V200M470 250V190', P.faint, 2) + poly([[90, 200], [150, 210], [90, 225]], P.org) + poly([[470, 190], [540, 200], [470, 215]], P.org) +
    box(10, 190, 620, 205, 'PEDESTRIAN ×10000 99%', true) +
    box(215, 255, 210, 50, 'CONE ×10000 (HUMAN) 62%') +
    box(40, 105, 160, 55, 'ORANGE (LOTS) 100%')
  );
};


// ---------- gawkers: onlookers on both curbs, escalating with ticket.attempts ----------
const GL = { LAB: {
  gf: ['PEDESTRIAN · FILMING 99%', 'INFLUENCER 71%'],
  gl: ['PEDESTRIAN · LAUGHING (AT ME?) 87%'],
  gp: ['PEDESTRIAN · POINTING 94%'],
  gs: ['INFLUENCER 71%', 'PEDESTRIAN · SELFIE (BACK TO ME) 90%'],
} };

function gawkers(c, ticket) {
  const att = Math.max(0, Math.min(20, Math.floor(Number(ticket.attempts) || 0)));
  const count = Math.min(14, 2 + 3 * att);
  const phone = (x, y) =>
    circ(x + 1.5, y + 2.5, 4.5, `url(#${c.uid}-glow)`, { color: P.cyan, opacity: 0.7 }) +
    rect(x, y, 3, 5, P.led) + circ(x + 2.4, y + 0.7, 0.55, P.red);
  const body = path(PERSON, 'currentColor');
  sym(c, 'gf', body + stroke('M2 -6L4.5 -11', 'currentColor', 1) + phone(3.4, -16));
  sym(c, 'gl', path('M-3 -7.4h6v7.4h-6z', 'currentColor') + circ(-1.4, -10, 2.2, 'currentColor') + stroke('M-3 -6L2 -3', 'currentColor', 1) + path('M-2.6 -9.4h1.6v1h-1.6z', P.dark));
  sym(c, 'gp', body + stroke('M2 -6L9.5 -8.5', 'currentColor', 1) + circ(10, -8.6, 0.8, 'currentColor'));
  sym(c, 'gs', path('M-3 -7.4h6v7.4h-6z', 'currentColor') + circ(0, -10, 2.4, P.dark) + stroke('M2 -6L3 -13', 'currentColor', 1) + phone(2.4, -18));
  const r = rng(hash(String(ticket.id ?? ticket.slug ?? '')) + 17);
  const tones = [P.sil, P.muted, P.faint, P.card, P.brown, P.pink];
  const list = [];
  for (let i = 0; i < count; i++) {
    const side = i % 2 ? 1 : -1;
    const y = 252 + r() * 80;
    const s = (2 + ((y - HY) / 230) * 2.6) * (0.88 + r() * 0.28);
    const xedge = 320 - hw(y) - 8 - r() * 50;
    const x = Math.max(10, Math.min(630, side < 0 ? xedge : 640 - xedge));
    const p = r(), tone = tones[Math.floor(r() * tones.length)];
    let t = p < 0.55 ? 'gf' : p < 0.78 ? 'gl' : p < 0.9 ? 'gp' : 'gs';
    if (i === 0) t = 'gf'; else if (i === 2 && count > 3) t = 'gp'; else if (i === 3) t = 'gl'; else if (i === 5) t = 'gs';
    list.push({ i, side, x, y, s, t, tone, dir: -side });
  }
  const persons = [...list].sort((a, b) => a.y - b.y).map((g) => {
    const u = flipUse(c, g.t, g.x, g.y, g.s, g.dir, { color: g.tone });
    return g.t === 'gl' ? `<g class="shake">${u}</g>` : u;
  }).join('');
  const nb = Math.min(count, att === 0 ? 1 : att === 1 ? 2 : 3);
  const picks = [0, 1, 2].slice(0, nb).map((k) => list[k]);
  const boxes = picks.map((g, k) => {
    const labs = GL.LAB[g.t];
    const lab = labs[(g.i + k) % labs.length];
    return box(g.x - 5 * g.s, g.y - 19 * g.s, 12 * g.s, 19.5 * g.s, lab);
  }).join('');
  const front = att >= 2
    ? `<g class="selfie">` +
      path('M255 400L262 350L300 335H340L378 350L385 400Z', P.dark, { opacity: 0.9 }) +
      rect(272, 318, 96, 100, P.dark, { rx: 10, stroke: P.sil, 'stroke-width': 2, transform: 'rotate(-5 320 370)' }) +
      rect(280, 328, 80, 84, P.led, { rx: 5, opacity: 0.55, transform: 'rotate(-5 320 370)' }) +
      circ(344, 336, 3.5, P.red, { class: 'rec' }) + circ(300, 345, 7, P.dark, { stroke: P.sil }) + `</g>`
    : '';
  return { persons, boxes, front, count };
}

// plain-words description for the aria-label, per slug
const ALT = {
  bats: 'bats pouring across the road; the car classifies the swarm as a wall',
  grackles: 'grackles perched along the hood edge; the car sees them as a hood ornament',
  cone: 'an orange traffic cone on the hood; the car thinks it is a construction zone',
  pedicabs: 'a ring of pedicabs around the car; classified as a taxi rank',
  ducks: 'a mother duck and nine ducklings crossing; classified as ten small pedestrians',
  bachelorettes: 'partygoers in pink cowboy hats crowding the car; classified as passengers',
  band: 'a band set up in the crosswalk; the drum kit is classified as a roundabout',
  dachshunds: 'a stream of costumed dachshunds crossing; classified as a conveyor belt',
  sign: 'a flip-dot sign alternating between ROAD CLOSED and ROAD OPEN',
  scooters: 'a heap of abandoned scooters across the lane; classified as a curb',
  flood: 'flood water over the road beside a TURN AROUND DON\'T DROWN sign; the car sees a shiny road',
  tacotruck: 'a food truck in the lane with a long line of people; classified as a building',
  trackstand: 'a cyclist balancing motionless; the car thinks they are about to move',
  sticker: 'a KEEP AUSTIN WEIRD sticker covering part of the camera lens; classified as weird',
  armadillo: 'an armadillo frozen in the headlights; classified as a boulder',
  afteryou: 'another robotaxi nose to nose in a one-lane alley; the car identifies it as itself',
  cowboy: 'a cardboard cowboy cutout by a boot store; classified as a pedestrian of unknown intent',
  mariachi: 'mariachi trumpets with sound waves; classified as an emergency vehicle',
  mirage: 'heat shimmer on the road; classified as a lake',
  snowflake: 'a single snowflake in view; classified as a blizzard',
  cedar: 'orange cedar pollen haze; classified as Mars',
  brisket: 'rear cabin camera shows a brisket on the back seat; classified as a resting passenger',
  outoforder: 'a paper OUT OF ORDER sign on the windshield; treated as an official notice',
  trafficlight: 'a person in a traffic light costume showing red; classified as signal red',
  gameday: 'a huge crowd in burnt orange walking up the road; classified as ten thousand pedestrians and cones',
};
const FALLBACK_ALT = 'an ordinary street ahead; the car cannot classify what is blocking it';

S._fallback = () => box(250, 215, 140, 90, 'UNCLASSIFIED 51%', true);

export const SLUGS = Object.keys(S).filter((k) => k !== '_fallback');

// ---------- HUD ----------
function hud(c, ticket) {
  const d = new Date(), pad = (v) => String(v).padStart(2, '0');
  const sec = d.getSeconds();
  const trunc = (s, m) => (s.length > m ? s.slice(0, m - 1) + '…' : s);
  const readout = `CAM_F1 · ${String(ticket.car ?? 'CAR').toUpperCase()} · ${ticket.where ?? ''}`;
  const strip = (len) => Array.from({ length: len }, (_, i) => text(0, 11 + i * 14, i, { class: 'tcd' })).join('');
  const chip = 'STATE: STUCK · REQUESTING HUMAN';
  const cw = chip.length * 6.1 + 26;
  return (
    `<g aria-hidden="true">` +
    rect(0, 0, 640, 400, `url(#${c.uid}-vig)`) +
    rect(0, 0, 640, 400, P.cyan, { opacity: 0.06, class: 'tint' }) +
    rect(0, 0, 640, 400, `url(#${c.uid}-scan)`) +
    `<rect class="scanbar" x="0" y="0" width="640" height="26" fill="${P.cyan}" opacity=".05"/>` +
    stroke('M14 36V14H36M604 14H626V36M626 364V386H604M36 386H14V364', P.cyan, 1.5, { opacity: 0.8 }) +
    text(24, 34, trunc(readout, 52), { class: 'hud', fill: P.text }) +
    text(558.4, 34, `${pad(d.getHours())}:${pad(d.getMinutes())}:`, { class: 'hud', fill: P.text }) +
    `<svg x="601.6" y="22" width="7.2" height="14" overflow="hidden"><g class="tc6" style="animation-delay:-${sec}s">${strip(6)}</g></svg>` +
    `<svg x="608.8" y="22" width="7.2" height="14" overflow="hidden"><g class="tc10" style="animation-delay:-${sec % 10}s">${strip(10)}</g></svg>` +
    circ(574, 49, 3.5, P.red, { class: 'rec' }) + text(582, 53, 'REC', { class: 'hud small', fill: P.red }) +
    rect(20, 360, cw, 22, P.dark, { rx: 4, 'fill-opacity': 0.8 }) +
    `<g class="chip">` + rect(20, 360, cw, 22, 'none', { rx: 4, stroke: P.amber }) + circ(32, 371, 3.5, P.amber) +
    text(42, 375, chip, { class: 'hud small', fill: P.amber }) + `</g></g>`
  );
}

function defs(c) {
  const sk = `<linearGradient id="${c.uid}-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--sk1)"/><stop offset=".6" style="stop-color:var(--sk2)"/><stop offset="1" style="stop-color:var(--sk3)"/></linearGradient>`;
  const glow = `<radialGradient id="${c.uid}-glow"><stop offset="0" stop-color="currentColor" stop-opacity=".85"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient>`;
  const beam = `<linearGradient id="${c.uid}-beam" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${P.amber}" stop-opacity=".5"/><stop offset="1" stop-color="${P.amber}" stop-opacity=".05"/></linearGradient>`;
  const vig = `<radialGradient id="${c.uid}-vig" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></radialGradient>`;
  const scan = `<pattern id="${c.uid}-scan" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="1.4" fill="#000" opacity=".22"/></pattern>`;
  const dots = `<pattern id="${c.uid}-dots" width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="2.2" fill="${P.faint}" opacity=".5"/></pattern>`;
  return `<defs>${sk}${glow}${beam}${vig}${scan}${dots}${c.defs.join('')}</defs>`;
}

let UID = 0;
export function renderCamera(container, ticket = {}) {
  const slug = String(ticket.slug ?? '');
  const known = Object.prototype.hasOwnProperty.call(S, slug) && slug !== '_fallback';
  const time = ['day', 'dusk', 'night'].includes(ticket.art?.time) ? ticket.art.time : 'day';
  const c = { uid: `cam${++UID}`, time, r: rng(hash(slug)), defs: [] };
  const base = baseScene(c);
  const subject = (known ? S[slug] : S._fallback)(c);
  const g = gawkers(c, ticket);
  const alt = `Front camera, ${time}: ${known ? ALT[slug] : FALLBACK_ALT}; ${g.count} onlookers filming`;
  container.innerHTML =
    `<svg class="cam t-${time}" viewBox="0 0 640 400" width="100%" role="img" aria-label="${esc(alt)}" xmlns="http://www.w3.org/2000/svg">` +
    // build subject before defs so symbols are registered
    defs(c) + base + g.persons + subject + g.boxes + g.front + hud(c, ticket) +
    `</svg>`;
}
