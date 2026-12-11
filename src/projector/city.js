// City data + static geometry builders (buildings, roads, lake, Capitol, bridge).
import * as THREE from 'three';

const files = import.meta.glob('../data/downtown.json');

export async function loadCity() {
  const loader = files['../data/downtown.json'];
  if (loader) {
    try {
      const mod = await loader();
      const c = mod.default ?? mod;
      if (c?.cols?.length && c?.rows?.length && Array.isArray(c.buildings)) return { ...c, synthetic: false };
    } catch (e) { console.warn('downtown.json failed to load, using synthetic city', e); }
  }
  return syntheticCity();
}

function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

function syntheticCity() {
  const cols = Array.from({ length: 16 }, (_, i) => i * 95);
  const rows = Array.from({ length: 11 }, (_, i) => i * 95);
  const r = rng(7), buildings = [];
  for (let i = -1; i < 16; i++) for (let j = -1; j < 11; j++) {
    const x0 = i * 95 + 17, x1 = (i + 1) * 95 - 17, y0 = j * 95 + 17, y1 = (j + 1) * 95 - 17;
    const mx = (x0 + x1) / 2 + (r() - 0.5) * 8, my = (y0 + y1) / 2 + (r() - 0.5) * 8;
    const core = 1 - Math.hypot(i - 7, j - 5) / 11;
    for (const [ax, bx] of [[x0, mx - 3], [mx + 3, x1]]) for (const [ay, by] of [[y0, my - 3], [my + 3, y1]]) {
      if (r() < 0.12) continue;
      const h = 8 + Math.pow(r(), 2.2) * 150 * Math.max(0.15, core);
      const ix = r() * 6, iy = r() * 6;
      buildings.push([h, ax + ix, ay + iy, bx - r() * 6, ay + iy, bx - r() * 6, by - r() * 6, ax + ix, by - r() * 6]);
    }
  }
  const cx = cols[8], cy = rows[10] + 140;
  return {
    synthetic: true, origin: [-97.7431, 30.2672], rotation_deg: 0, cols, rows,
    bounds: [-120, -120, cols[15] + 120, rows[10] + 260],
    buildings, lake: null,
    capitol: [[cx - 60, cy - 18], [cx + 60, cy - 18], [cx + 60, cy + 18], [cx - 60, cy + 18]],
    source: { buildings: 'synthetic', streets: 'synthetic', fetched_at: null },
  };
}

// ---------------------------------------------------------------- facade textures
export function makeFacadeTextures(renderer) {
  const S = 128, cell = 32;
  const mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; return c; };
  const base = mk(), emi = mk(), bg = base.getContext('2d'), eg = emi.getContext('2d');
  bg.fillStyle = '#d6dbe2'; bg.fillRect(0, 0, S, S);
  eg.fillStyle = '#000'; eg.fillRect(0, 0, S, S);
  const r = rng(99);
  const lit = ['#ffd68a', '#ffe9b8', '#fff4dc', '#ffc46b', '#bfe0ff'];
  for (let cy = 0; cy < 4; cy++) for (let cx = 0; cx < 4; cx++) {
    const x = cx * cell + 6, y = cy * cell + 8, w = 20, h = 16;
    bg.fillStyle = r() < 0.5 ? '#3b4b63' : '#2d3b52'; bg.fillRect(x, y, w, h);
    bg.fillStyle = 'rgba(255,255,255,0.18)'; bg.fillRect(x, y, w, 4);
    if (r() < 0.38) { eg.fillStyle = lit[Math.floor(r() * lit.length)]; eg.fillRect(x, y, w, h); }
  }
  const tex = (cv) => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return t;
  };
  return { map: tex(base), emissiveMap: tex(emi) };
}

// ---------------------------------------------------------------- building extruder
function ringArea(p) { let a = 0; for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length]; a += x0 * y1 - x1 * y0; } return a / 2; }
function cleanRing(flat) {
  const p = [];
  for (let i = 1; i + 1 < flat.length; i += 2) {
    const pt = [flat[i], flat[i + 1]], q = p[p.length - 1];
    if (!q || Math.hypot(q[0] - pt[0], q[1] - pt[1]) > 0.05) p.push(pt);
  }
  if (p.length > 1 && Math.hypot(p[0][0] - p.at(-1)[0], p[0][1] - p.at(-1)[1]) <= 0.05) p.pop();
  return p;
}

/** Merge extruded footprints into one BufferGeometry. items: [{ring:[[x,y]..], h, tint:[r,g,b]}] */
export function extrudeMerged(items, seed = 1) {
  const pos = [], nor = [], uv = [], col = [];
  const r = rng(seed);
  const push = (x, y, z, nx, ny, nz, u, v, c) => { pos.push(x, y, z); nor.push(nx, ny, nz); uv.push(u, v); col.push(c[0], c[1], c[2]); };
  for (const it of items) {
    let p = it.ring; if (p.length < 3) continue;
    const area = ringArea(p); if (Math.abs(area) < 4) continue;
    if (area < 0) p = p.slice().reverse();
    const h = it.h, c = it.tint, uo = r(), vo = r();
    let dist = 0;
    for (let i = 0; i < p.length; i++) {
      const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length];
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy); if (len < 0.01) continue;
      const nx = dy / len, nz = dx / len;
      const u0 = dist / 12 + uo, u1 = (dist + len) / 12 + uo, v1 = h / 14 + vo;
      push(x0, 0, -y0, nx, 0, nz, u0, vo, c); push(x1, 0, -y1, nx, 0, nz, u1, vo, c); push(x1, h, -y1, nx, 0, nz, u1, v1, c);
      push(x0, 0, -y0, nx, 0, nz, u0, vo, c); push(x1, h, -y1, nx, 0, nz, u1, v1, c); push(x0, h, -y0, nx, 0, nz, u0, v1, c);
      dist += len;
    }
    const roof = [c[0] * 1.12, c[1] * 1.12, c[2] * 1.12];
    const tri = THREE.ShapeUtils.triangulateShape(p.map(([x, y]) => new THREE.Vector2(x, y)), []);
    for (const t of tri) for (const k of t) push(p[k][0], h, -p[k][1], 0, 1, 0, 0.01, 0.01, roof);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

const bbox = (ring) => ring.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);

// HQ: 800 Brazos St = the largest footprint fronting Brazos (col 9) between 8th (row 7) and 9th (row 8).
export function findHQ(city) {
  const bx = city.cols[9], y0 = city.rows[7], y1 = city.rows[8];
  let best = null;
  city.buildings.forEach((b, i) => {
    const ring = cleanRing(b); if (ring.length < 3) return;
    const bb = bbox(ring), cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    if (cy < y0 + 8 || cy > y1 - 8 || Math.abs(cx - bx) > 55) return;
    const area = Math.abs(ringArea(ring));
    if (!best || area > best.area) best = { i, ring, h: Math.max(b[0], 12), area, center: [cx, cy] };
  });
  return best;
}

export function buildBuildings(city, skip = -1) {
  const r = rng(3), items = [];
  const cap = city.capitol && city.capitol.length > 2 ? bbox(city.capitol) : null;
  for (const [bi, b] of city.buildings.entries()) {
    if (bi === skip) continue;
    const ring = cleanRing(b); if (ring.length < 3) continue;
    if (cap) { const bb = bbox(ring), cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2; if (cx > cap[0] && cx < cap[2] && cy > cap[1] && cy < cap[3]) continue; }
    const h = b[0] > 1 ? b[0] : 6 + r() * 6, k = 0.62 + r() * 0.3;
    items.push({ ring, h, tint: [k * 0.95, k, k * 1.06] });
  }
  return extrudeMerged(items, 11);
}

export function buildCapitol(city) {
  if (!city.capitol || city.capitol.length < 3) return null;
  const ring = city.capitol.map(([x, y]) => [x, y]);
  const bb = bbox(ring), cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
  const geo = extrudeMerged([{ ring, h: 30, tint: [1, 0.9, 0.78] }], 5);
  const group = new THREE.Group();
  const stone = new THREE.MeshLambertMaterial({ color: 0xe8d3b5, emissive: 0xffb36b, emissiveIntensity: 0 });
  const body = new THREE.Mesh(geo, stone); body.castShadow = body.receiveShadow = true; group.add(body);
  const add = (g, y) => { const m = new THREE.Mesh(g, stone); m.position.set(cx, y, -cy); m.castShadow = true; group.add(m); return m; };
  add(new THREE.CylinderGeometry(15, 17, 22, 32), 41);
  const dome = add(new THREE.SphereGeometry(15, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2), 52); dome.scale.y = 1.25;
  add(new THREE.CylinderGeometry(2.6, 3.4, 14, 12), 72);
  add(new THREE.SphereGeometry(2.2, 10, 8), 80);
  return { group, stone, center: [cx, cy], bbox: bb };
}

// ---------------------------------------------------------------- roads
function rect(pos, x0, y0, x1, y1, h, c, col) {
  const v = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (const k of [0, 1, 2, 0, 2, 3]) { pos.push(v[k][0], h, -v[k][1]); col.push(c[0], c[1], c[2]); }
}

export function lakeSouthAtCongress(city) {
  const cx = city.cols[8] ?? city.cols[0], y0 = city.rows[0];
  if (!city.lake) return y0 - 260;
  let last = y0 - 40;
  for (let y = y0 - 10; y > y0 - 900; y -= 6) if (inPoly(city.lake, cx, y)) last = y; else if (last < y0 - 60 && y < last - 40) break;
  return Math.max(last - 25, y0 - 900);
}
function inPoly(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function buildRoads(city, streets) {
  const pos = [], col = [];
  const [bx0, by0, bx1, by1] = city.bounds ?? [city.cols[0] - 200, city.rows[0] - 200, city.cols.at(-1) + 200, city.rows.at(-1) + 200];
  const nTop = Math.min(by1, city.rows.at(-1) + 400), nBot = city.rows[0] - 22;
  const sw = [0.3, 0.32, 0.36], as = [0.05, 0.055, 0.07], asM = [0.065, 0.07, 0.09], dash = [0.55, 0.52, 0.34];
  const isMajor = (axis, idx) => streets.some((s) => s.axis === axis && s.idx === idx && s.major);
  const strips = [];
  city.cols.forEach((x, i) => strips.push({ axis: 'x', i, x, major: isMajor('x', i) }));
  city.rows.forEach((y, j) => strips.push({ axis: 'y', i: j, y, major: isMajor('y', j) }));
  // layer 1 sidewalks, layer 2 asphalt, layer 3 dashes
  for (const s of strips) {
    const half = s.major ? 15 : 11;
    if (s.axis === 'x') rect(pos, s.x - half, nBot, s.x + half, nTop, 0.15, sw, col); else rect(pos, bx0, s.y - half, bx1, s.y + half, 0.15, sw, col);
  }
  for (const s of strips) {
    const half = s.major ? 11 : 7.5, c = s.major ? asM : as;
    if (s.axis === 'x') rect(pos, s.x - half, nBot, s.x + half, nTop, 0.3, c, col); else rect(pos, bx0, s.y - half, bx1, s.y + half, 0.3, c, col);
  }
  for (const s of strips) {
    const w = s.major ? 0.45 : 0.3;
    if (s.axis === 'x') for (let y = nBot + 6; y < nTop - 8; y += 14) rect(pos, s.x - w, y, s.x + w, y + 6, 0.45, dash, col);
    else for (let x = bx0 + 6; x < bx1 - 8; x += 14) rect(pos, x, s.y - w, x + 6, s.y + w, 0.45, dash, col);
  }
  // Congress Ave bridge deck
  const bx = city.cols[8], south = lakeSouthAtCongress(city);
  rect(pos, bx - 15, south, bx + 15, nBot + 1, 0.9, sw, col);
  rect(pos, bx - 11, south, bx + 11, nBot + 1, 1.0, asM, col);
  for (let y = south + 6; y < nBot - 8; y += 14) rect(pos, bx - 0.45, y, bx + 0.45, y + 6, 1.1, dash, col);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const n = new Float32Array(pos.length); for (let i = 1; i < n.length; i += 3) n[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  return { geometry: g, bridge: { x: bx, south, north: nBot } };
}

export function buildLake(city) {
  let pts = city.lake;
  if (!pts || pts.length < 3) {
    const y0 = city.rows[0] - 34, y1 = y0 - 330, x0 = city.cols[0] - 700, x1 = city.cols.at(-1) + 700;
    pts = [[x0, y1], [x1, y1], [x1, y0], [x0, y0]];
  }
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ShapeGeometry(shape); g.rotateX(-Math.PI / 2);
  return g;
}

/** Soft radial / beam textures shared by glows. */
export function glowTexture(kind = 'radial') {
  const c = document.createElement('canvas'); c.width = 128; c.height = kind === 'beam' ? 64 : 128;
  const g = c.getContext('2d');
  if (kind === 'radial') {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  } else { // beam: bright at x=0, widening and fading to x=1
    const img = g.createImageData(128, 64);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
      const u = x / 127, v = (y / 63 - 0.5) * 2, half = 0.25 + 0.75 * u;
      const a = Math.max(0, 1 - Math.abs(v) / half) * (1 - u) ** 1.4 * Math.min(1, u * 14 + 0.3);
      const k = (y * 128 + x) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = 255; img.data[k + 3] = Math.round(255 * a * a ** 0.3);
    }
    g.putImageData(img, 0, 0);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
