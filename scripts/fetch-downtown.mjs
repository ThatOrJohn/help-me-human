#!/usr/bin/env node
// Builds src/data/downtown.json (see CONTRACT.md "City data").
//   node scripts/fetch-downtown.mjs
// Sources: OpenStreetMap via Overpass (streets, lake, Capitol) and the City of Austin
// Building Footprints 2023 ArcGIS layer. Raw responses are cached so reruns are offline.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src/data/downtown.json');
const CACHE = process.env.DOWNTOWN_CACHE || '/private/tmp/claude-501/s/703963572674/scratchpad/downtown-cache';
fs.mkdirSync(CACHE, { recursive: true });
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const UA = 'help-me-human-hackathon/1.0';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const ARCGIS = 'https://maps.austintexas.gov/arcgis/rest/services/Shared/PlanimetricsSurvey_1/MapServer/0/query';
const BBOX = { s: 30.255, w: -97.759, n: 30.283, e: -97.730 }; // generous; downtown span is ~30.258..30.280
const FT = 0.3048;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STREETS_X = ['Lamar Blvd', 'West Ave', 'Rio Grande St', 'Nueces St', 'San Antonio St', 'Guadalupe St', 'Lavaca St',
  'Colorado St', 'Congress Ave', 'Brazos St', 'San Jacinto Blvd', 'Trinity St', 'Neches St', 'Red River St', 'Sabine St', 'I-35 Frontage'];
const STREETS_Y = ['Cesar Chavez St', '2nd St', '3rd St', '4th St', '5th St', '6th St', '7th St', '8th St', '9th St', '10th St', '11th St'];
// OSM name patterns per street
const PAT_X = [
  /^(North |South )?Lamar Boulevard$/, /^West Avenue$/, /^Rio Grande Street$/, /^Nueces Street$/, /^San Antonio Street$/,
  /^Guadalupe Street$/, /^Lavaca Street$/, /^Colorado Street$/, /^(North |South )?Congress Avenue$/, /^Brazos Street$/,
  /^San Jacinto Boulevard$/, /^Trinity Street$/, /^Neches Street$/, /^Red River Street$/, /^Sabine Street$/,
  /^North Interstate 35( Service Road)?$/,
];
const PAT_Y = [/^(West |East )Cesar Chavez Street$/, ...Array.from({ length: 10 }, (_, i) => {
  const n = i + 2, suf = n === 2 ? 'nd' : n === 3 ? 'rd' : 'th';
  return new RegExp(`^(West |East )${n}${suf} Street$`);
})];
const PEDESTRIAN_OK = false; // plazas/pedestrian ways are not street centerlines

// ---------- fetch helpers with cache ----------
async function cached(name, fn) {
  const f = path.join(CACHE, name);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const data = await fn();
  fs.writeFileSync(f, JSON.stringify(data));
  return data;
}

async function overpass(query) {
  let wait = 5000;
  for (let attempt = 0; attempt < 8; attempt++) {
    const url = OVERPASS[attempt % OVERPASS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      const text = await res.text();
      if (res.ok && text.trim().startsWith('{')) return JSON.parse(text);
      console.warn(`Overpass ${url} -> ${res.status}; retry in ${wait / 1000}s`);
    } catch (e) {
      console.warn(`Overpass ${url} error ${e.message}; retry in ${wait / 1000}s`);
    }
    await sleep(wait);
    wait = Math.min(wait * 2, 60000);
  }
  throw new Error('Overpass failed after retries');
}

async function arcgisPage(params) {
  const body = new URLSearchParams(params);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(ARCGIS, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      const j = await res.json();
      if (!j.error) return j;
      console.warn('ArcGIS error', JSON.stringify(j.error));
    } catch (e) {
      console.warn('ArcGIS fetch error', e.message);
    }
    await sleep(3000 * (attempt + 1));
  }
  throw new Error('ArcGIS failed');
}

// ---------- geometry helpers ----------
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function simplifyDP(pts, tol) {
  if (pts.length <= 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = L === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * (px - ax) - dx * (py - ay)) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
// simplify a closed ring (no repeated closing point): split at the point farthest from the first
function simplifyRing(ring, tol) {
  if (ring.length <= 4) return ring;
  let fi = 0, fd = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > fd) { fd = d; fi = i; }
  }
  const a = simplifyDP(ring.slice(0, fi + 1), tol);
  const b = simplifyDP([...ring.slice(fi), ring[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
const area = (r) => { let s = 0; for (let i = 0; i < r.length; i++) { const [x0, y0] = r[i], [x1, y1] = r[(i + 1) % r.length]; s += x0 * y1 - x1 * y0; } return s / 2; };

function clipRect(poly, minx, miny, maxx, maxy) {
  const edges = [
    [(p) => p[0] >= minx, (a, b) => { const t = (minx - a[0]) / (b[0] - a[0]); return [minx, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[0] <= maxx, (a, b) => { const t = (maxx - a[0]) / (b[0] - a[0]); return [maxx, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[1] >= miny, (a, b) => { const t = (miny - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), miny]; }],
    [(p) => p[1] <= maxy, (a, b) => { const t = (maxy - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), maxy]; }],
  ];
  let out = poly;
  for (const [inside, inter] of edges) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length];
      if (inside(cur)) { if (!inside(prev)) out.push(inter(prev, cur)); out.push(cur); }
      else if (inside(prev)) out.push(inter(prev, cur));
    }
    if (!out.length) break;
  }
  return out;
}

// Join way geometries (arrays of [lon,lat]) end to end into closed rings.
function assembleRings(ways) {
  const key = (p) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;
  const rest = ways.map((w) => w.slice()).filter((w) => w.length > 1);
  const rings = [];
  while (rest.length) {
    let cur = rest.shift();
    let grew = true;
    while (grew && key(cur[0]) !== key(cur[cur.length - 1])) {
      grew = false;
      for (let i = 0; i < rest.length; i++) {
        const w = rest[i], head = key(cur[0]), tail = key(cur[cur.length - 1]);
        if (key(w[0]) === tail) cur = cur.concat(w.slice(1));
        else if (key(w[w.length - 1]) === tail) cur = cur.concat(w.slice(0, -1).reverse());
        else if (key(w[w.length - 1]) === head) cur = w.concat(cur.slice(1));
        else if (key(w[0]) === head) cur = w.slice().reverse().concat(cur.slice(1));
        else continue;
        rest.splice(i, 1); grew = true; break;
      }
    }
    rings.push(cur);
  }
  return rings;
}

// ---------- 1. Overpass ----------
const bb = `${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e}`;
const query = `[out:json][timeout:90];(
way["highway"]["name"](${bb});
way["natural"="water"](${bb});
way["waterway"="riverbank"](${bb});
relation["natural"="water"](${bb});
nwr["building"]["name"~"Capitol"](${bb});
);out geom;`;
const osm = await cached('overpass.json', () => overpass(query));
console.log(`Overpass elements: ${osm.elements.length}`);

const highways = osm.elements.filter((e) => e.type === 'way' && e.tags?.highway && e.tags?.name && e.geometry
  && !/^(footway|cycleway|path|steps|construction|proposed|service|motorway|motorway_link|trunk)$/.test(e.tags.highway)
  && (PEDESTRIAN_OK || e.tags.highway !== 'pedestrian'));

// Origin: Congress Ave x Cesar Chavez intersection = closest node pair between the two sets
const nodesOf = (re) => highways.filter((w) => re.test(w.tags.name)).flatMap((w) => w.geometry.map((p) => [p.lon, p.lat]));
const congress = nodesOf(PAT_X[8]), cesar = nodesOf(PAT_Y[0]);
const LAT0_GUESS = 30.2625, LON0_GUESS = -97.7430;
let best = Infinity, origin = null;
for (const a of congress) for (const b of cesar) {
  const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (d < best) { best = d; origin = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
}
if (!origin || best > 1e-4) throw new Error(`Could not locate Congress x Cesar Chavez (gap ${best})`);
const [lon0, lat0] = origin;
const R = 6371008.8, kx = (Math.PI / 180) * R * Math.cos((lat0 * Math.PI) / 180), ky = (Math.PI / 180) * R;
const toEN = (lon, lat) => [(lon - lon0) * kx, (lat - lat0) * ky];
console.log(`Origin (Congress & Cesar Chavez): lon ${lon0.toFixed(6)}, lat ${lat0.toFixed(6)}`);

// Rotation: length-weighted bearing of the N-S streets (folded to near-north), using the central ones.
{
  let sx = 0, sy = 0;
  for (const i of [5, 6, 7, 8, 9, 10]) {
    for (const w of highways.filter((w) => PAT_X[i].test(w.tags.name))) {
      for (let k = 1; k < w.geometry.length; k++) {
        const [e0, n0] = toEN(w.geometry[k - 1].lon, w.geometry[k - 1].lat), [e1, n1] = toEN(w.geometry[k].lon, w.geometry[k].lat);
        let de = e1 - e0, dn = n1 - n0;
        if (dn < 0) { de = -de; dn = -dn; }
        if (Math.hypot(de, dn) < 5 || Math.abs(de) > Math.abs(dn)) continue;
        sx += de; sy += dn; // vector sum = length-weighted mean direction
      }
    }
  }
  var rotRad = Math.atan2(sx, sy); // bearing of grid north east of true north
}
const rotation_deg = +((rotRad * 180) / Math.PI).toFixed(3);
const cb = Math.cos(rotRad), sb = Math.sin(rotRad);
const toXY = (lon, lat) => { const [e, n] = toEN(lon, lat); return [e * cb - n * sb, e * sb + n * cb]; };
console.log(`rotation_deg (grid north east of true north): ${rotation_deg}`);

// Collect frame points per street
const wayPts = (re) => highways.filter((w) => re.test(w.tags.name))
  .map((w) => ({ name: w.tags.name, hw: w.tags.highway, pts: w.geometry.map((p) => toXY(p.lon, p.lat)) }));
const matched = (re) => [...new Set(highways.filter((w) => re.test(w.tags.name)).map((w) => w.tags.name))];

// pass 1 to get rough spans, pass 2 refines
function densify(pts, step = 5) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
const dens = (re) => wayPts(re).flatMap((w) => densify(w.pts));
const xs = PAT_X.map((re) => dens(re)), ys = PAT_Y.map((re) => dens(re));
let cols = xs.map((p) => median(p.filter((q) => q[1] > -20 && q[1] < 1150).map((q) => q[0])));
let rows = ys.map((p) => median(p.filter((q) => q[0] > cols[0] - 20 && q[0] < cols[15] + 20).map((q) => q[1])));
// refine spans using the first-pass rows/cols
cols = xs.map((p, i) => median(p.filter((q) => q[1] >= rows[0] && q[1] <= rows[10]).map((q) => q[0])));
rows = ys.map((p) => median(p.filter((q) => q[0] >= cols[0] && q[0] <= cols[15]).map((q) => q[1])));

console.log('\nStreet matches:');
STREETS_X.forEach((n, i) => console.log(`  col ${String(i).padStart(2)} ${n.padEnd(17)} x=${cols[i]?.toFixed(1)}  <- ${matched(PAT_X[i]).join(' | ') || 'NO MATCH'}  (${xs[i].length} pts)`));
STREETS_Y.forEach((n, i) => console.log(`  row ${String(i).padStart(2)} ${n.padEnd(17)} y=${rows[i]?.toFixed(1)}  <- ${matched(PAT_Y[i]).join(' | ') || 'NO MATCH'}  (${ys[i].length} pts)`));

const bad = [];
for (let i = 1; i < 16; i++) if (!(cols[i] > cols[i - 1])) bad.push(`cols[${i}] ${STREETS_X[i]} (${cols[i]}) <= cols[${i - 1}] ${STREETS_X[i - 1]} (${cols[i - 1]})`);
for (let i = 1; i < 11; i++) if (!(rows[i] > rows[i - 1])) bad.push(`rows[${i}] ${STREETS_Y[i]} (${rows[i]}) <= rows[${i - 1}] ${STREETS_Y[i - 1]} (${rows[i - 1]})`);
if (cols.some((v) => !Number.isFinite(v)) || rows.some((v) => !Number.isFinite(v))) bad.push('non-finite col/row');
if (bad.length) { console.error('\n!!! NOT STRICTLY INCREASING / MISSING:\n  ' + bad.join('\n  ')); process.exit(1); }
cols = cols.map((v) => +v.toFixed(1)); rows = rows.map((v) => +v.toFixed(1));
const gaps = (a) => a.slice(1).map((v, i) => +(v - a[i]).toFixed(0));
console.log('\ncols', JSON.stringify(cols), '\n col gaps', gaps(cols).join(' '));
console.log('rows', JSON.stringify(rows), '\n row gaps', gaps(rows).join(' '));

const bounds = [Math.round(cols[0] - 120), Math.round(rows[0] - 250), Math.round(cols[15] + 120), Math.round(rows[10] + 350)];
const [bx0, by0, bx1, by1] = bounds;
console.log('bounds', JSON.stringify(bounds));

// ---------- 3. Lake ----------
let lake = null;
try {
  const rel = osm.elements.find((e) => e.type === 'relation' && e.tags?.name === 'Lady Bird Lake');
  let outer = [];
  if (rel) outer = assembleRings(rel.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat])));
  else console.warn('Lady Bird Lake relation not found; falling back to water ways');
  if (!outer.length) outer = assembleRings(osm.elements.filter((e) => e.type === 'way' && (e.tags?.natural === 'water' || e.tags?.waterway === 'riverbank') && e.geometry).map((w) => w.geometry.map((p) => [p.lon, p.lat])));
  // ring closed? else close it (open chains are clipped data at the query edge)
  const frameRings = outer.map((r) => {
    const open = r.length > 1 && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]);
    const rr = open ? r : r.slice(0, -1);
    if (open) console.warn('  lake ring is open; closing straight');
    return rr.map(([lo, la]) => toXY(lo, la));
  });
  // choose ring with most area inside the bounds
  let bestRing = null, bestA = 0;
  for (const fr of frameRings) {
    const c = clipRect(fr, bx0, by0, bx1, by1);
    const a = c.length > 2 ? Math.abs(area(c)) : 0;
    if (a > bestA) { bestA = a; bestRing = c; }
  }
  if (!bestRing) throw new Error('no water ring intersects bounds');
  let ring = simplifyRing(bestRing, 1.5).map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)]);
  lake = ring;
  console.log(`Lake: ${frameRings.length} outer ring(s), clipped ring ${ring.length} pts, area ${(bestA / 1e4).toFixed(1)} ha`);
} catch (e) { console.warn('Lake FAILED:', e.message); lake = null; }

// ---------- 4. Capitol ----------
let capitol = null;
try {
  const cap = osm.elements.find((e) => e.type === 'way' && e.tags?.name === 'Texas State Capitol' && e.geometry);
  if (!cap) throw new Error('OSM way "Texas State Capitol" not found');
  let ring = cap.geometry.map((p) => toXY(p.lon, p.lat));
  const f = ring[0], l = ring[ring.length - 1];
  if (f[0] === l[0] && f[1] === l[1]) ring = ring.slice(0, -1);
  ring = simplifyRing(ring, 0.4).map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)]);
  capitol = ring;
  const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  console.log(`Capitol: ${ring.length} pts, area ${Math.abs(area(ring)).toFixed(0)} m2, centroid (${cx.toFixed(0)}, ${cy.toFixed(0)}) [Congress col x=${cols[8]}, 11th row y=${rows[10]}]`);
} catch (e) { console.warn('Capitol FAILED:', e.message); capitol = null; }

// ---------- 2. Buildings ----------
// Envelope in WGS84 covering bounds + ~150 m margin: invert the frame at the four corners.
const fromXY = (x, y) => { const e = x * cb + y * sb, n = -x * sb + y * cb; return [lon0 + e / kx, lat0 + n / ky]; };
const M = 150;
const corners = [[bx0 - M, by0 - M], [bx1 + M, by0 - M], [bx1 + M, by1 + M], [bx0 - M, by1 + M]].map(([x, y]) => fromXY(x, y));
const env = {
  xmin: Math.min(...corners.map((c) => c[0])), xmax: Math.max(...corners.map((c) => c[0])),
  ymin: Math.min(...corners.map((c) => c[1])), ymax: Math.max(...corners.map((c) => c[1])),
};
console.log('\nArcGIS envelope', JSON.stringify(env));
const features = await cached('buildings.json', async () => {
  const all = [];
  const PAGE = 2000;
  for (let offset = 0; ; offset += PAGE) {
    const j = await arcgisPage({
      f: 'geojson', where: '1=1', geometry: JSON.stringify({ ...env, spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryEnvelope',
      inSR: '4326', outSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: 'OBJECTID,MAX_HEIGHT,ELEVATION,BASE_ELEVATION',
      returnGeometry: 'true', orderByFields: 'OBJECTID', resultOffset: String(offset), resultRecordCount: String(PAGE),
    });
    const fs_ = j.features || [];
    all.push(...fs_);
    console.log(`  ArcGIS page offset ${offset}: ${fs_.length} (exceeded=${j.exceededTransferLimit || j.properties?.exceededTransferLimit || false})`);
    const more = j.exceededTransferLimit || j.properties?.exceededTransferLimit || fs_.length === PAGE;
    if (!more || !fs_.length) break;
    await sleep(800);
  }
  return all;
});
console.log(`Building features fetched: ${features.length}`);

// Height units: MAX_HEIGHT equals ELEVATION - BASE_ELEVATION, in US survey feet (ground ~ 480 ft here), so *0.3048.
const buildings = [];
let dropped = { small: 0, low: 0, outside: 0, nogeom: 0 };
const outerRings = (g) => g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : [];
for (const f of features) {
  if (!f.geometry) { dropped.nogeom++; continue; }
  const h = (f.properties.MAX_HEIGHT ?? 0) * FT;
  if (h < 2) { dropped.low++; continue; }
  for (const r of outerRings(f.geometry)) {
    let ring = r.map(([lo, la]) => toXY(lo, la));
    if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring = ring.slice(0, -1);
    if (ring.length < 3) continue;
    const a = Math.abs(area(ring));
    if (a < 25) { dropped.small++; continue; }
    let cx = 0, cy = 0; for (const p of ring) { cx += p[0]; cy += p[1]; } cx /= ring.length; cy /= ring.length;
    if (cx < bx0 || cx > bx1 || cy < by0 || cy > by1) { dropped.outside++; continue; }
    const s = simplifyRing(ring, 0.6).map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)]);
    if (s.length < 3 || Math.abs(area(s)) < 1) continue;
    buildings.push({ h: Math.round((h * 2)) / 2, ring: s, c: [cx, cy], a });
  }
}
console.log('dropped', JSON.stringify(dropped));

// Sanity: tallest + footprint-vs-street check
const tallest = [...buildings].sort((p, q) => q.h - p.h).slice(0, 5);
console.log('\n5 tallest (height m, centroid in frame, area m2):');
for (const b of tallest) console.log(`  ${b.h} m at (${b.c[0].toFixed(0)}, ${b.c[1].toFixed(0)})  ${b.a.toFixed(0)} m2`);
const hs = buildings.map((b) => b.h).sort((a, b) => a - b);
const pct = (p) => hs[Math.min(hs.length - 1, Math.floor(hs.length * p))];
console.log(`height stats: n=${hs.length} min=${hs[0]} median=${pct(0.5)} p90=${pct(0.9)} p99=${pct(0.99)} max=${hs[hs.length - 1]}`);

// % of centroids within 8 m of any street centerline segment (grid lines + OSM ways of our streets)
{
  const lines = [];
  for (let i = 0; i < 16; i++) lines.push([cols[i], by0, cols[i], by1]);
  for (let i = 0; i < 11; i++) lines.push([bx0, rows[i], bx1, rows[i]]);
  const near = (lns) => buildings.filter((b) => lns.some(([x0, y0, x1, y1]) => {
    const dx = x1 - x0, dy = y1 - y0, t = Math.max(0, Math.min(1, ((b.c[0] - x0) * dx + (b.c[1] - y0) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(b.c[0] - (x0 + t * dx), b.c[1] - (y0 + t * dy)) < 8;
  })).length;
  console.log(`centroids within 8 m of a grid centerline: ${((100 * near(lines)) / buildings.length).toFixed(1)}%`);
  const real = [];
  PAT_X.concat(PAT_Y).forEach((re) => wayPts(re).forEach((w) => { for (let k = 1; k < w.pts.length; k++) real.push([...w.pts[k - 1], ...w.pts[k]]); }));
  console.log(`centroids within 8 m of an actual OSM centerline of our streets: ${((100 * near(real)) / buildings.length).toFixed(1)}%`);
}

// ---------- write ----------
const out = {
  origin: [+lon0.toFixed(7), +lat0.toFixed(7)],
  rotation_deg,
  cols, rows, bounds,
  buildings: buildings.map((b) => [b.h, ...b.ring.flat()]),
  lake, capitol,
  source: {
    buildings: 'City of Austin Building Footprints 2023 (maps.austintexas.gov PlanimetricsSurvey_1 MapServer layer 0); MAX_HEIGHT in feet converted to meters',
    streets: 'OpenStreetMap contributors (ODbL) via Overpass API, https://overpass-api.de; lake and Capitol also from OSM',
    fetched_at: new Date().toISOString(),
  },
};
fs.writeFileSync(OUT, JSON.stringify(out));
const size = fs.statSync(OUT).size;
console.log(`\nWrote ${path.relative(ROOT, OUT)}: ${(size / 1024).toFixed(0)} KB, ${out.buildings.length} buildings, lake ${lake ? lake.length + ' pts' : 'null'}, capitol ${capitol ? capitol.length + ' pts' : 'null'}`);
if (size > 2e6) console.warn('WARNING: over 2 MB target');
