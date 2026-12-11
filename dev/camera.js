import '../src/styles/tokens.css';
import { renderCamera } from '../src/player/camera.js';
import sql from '../supabase/migrations/20261211004503_seed_world.sql?raw';

// Pull the 25 scenarios straight from the seed file.
const re = /\(\d+, '(\w+)', '((?:[^']|'')*)', '\w+',\s*'(?:[^']|'')*',\s*'(\{"props".*?\})',/gs;
const rows = [...sql.matchAll(re)].map((m) => ({ slug: m[1], title: m[2].replace(/''/g, "'"), art: JSON.parse(m[3]) }));

const grid = document.getElementById('grid');
for (const row of rows) {
  const fig = document.createElement('figure');
  const view = document.createElement('div');
  const cap = document.createElement('figcaption');
  const t = document.createElement('span');
  t.textContent = row.title;
  const s = document.createElement('span');
  s.className = 'mono';
  s.textContent = row.slug;
  const tm = document.createElement('span');
  tm.className = `mono tag ${row.art.time}`;
  tm.textContent = row.art.time;
  cap.append(t, s, tm);
  fig.append(view, cap);
  grid.append(fig);
  renderCamera(view, { ...row, id: row.slug, attempts: 0, car: 'Brisket', where: 'Congress Ave & 6th St' });
}
document.title = `Camera feed review sheet (${rows.length})`;

// Escalation row: one scenario at attempts 0, 1, 2, 4 (same ticket id, so the crowd grows in place).
const esc = document.getElementById('esc');
const base = rows.find((r) => r.slug === 'cone') ?? rows[0];
for (const attempts of [0, 1, 2, 4]) {
  const fig = document.createElement('figure');
  const view = document.createElement('div');
  const cap = document.createElement('figcaption');
  cap.textContent = `${base.title}: attempts ${attempts} (crowd ${Math.min(14, 2 + 3 * attempts)})`;
  fig.append(view, cap);
  esc.append(fig);
  renderCamera(view, { ...base, id: 'esc-demo', attempts, car: 'Brisket', where: 'Congress Ave & 6th St' });
}
