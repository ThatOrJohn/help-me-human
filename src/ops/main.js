import { rpc } from '../lib/supabase.js';
import { connectWorld } from '../lib/world.js';
import { h, svgEl, fmtNum, fmtBytes, fmtMs, fmtTick, fmtClock, percentile, watchSize } from './util.js';
import { createTimeChart, sparkline } from './charts.js';
import { createSankey, sankeyFinding } from './sankey.js';
import { createLogs } from './logs.js';

const $ = (id) => document.getElementById(id);
const WINDOW = 300000, KEEP = 600000;
const TABLE_COLORS = {
  cars: 'var(--o-t-cars)', intersections: 'var(--o-t-intersections)', tickets: 'var(--o-t-tickets)',
  events: 'var(--o-t-events)', players: 'var(--o-t-players)', world: 'var(--o-t-world)',
};
const tcolor = (n) => TABLE_COLORS[n] ?? 'var(--o-t-world)';

// ---------------------------------------------------------------- state
const samples = [];   // {t, s}
const rows = [];      // derived rates per poll
const tickMap = new Map();
let latest = null, prevSql = null, hotRatio = null, sqlRate = new Map();
let range = 15;
const live = { ready: false, events: 0, tick: null, lastAt: 0, status: 'connecting', byKind: {} };

// ---------------------------------------------------------------- panels
const sankey = createSankey($('sankey'));
const logs = createLogs($('b-logs'));

// heartbeat
const beatChart = createTimeChart($('c-beat'), 'beat', {
  label: 'sim.tick duration per run', mode: 'bars', series: [{ key: 'dur', label: 'duration', color: 'var(--o-beat)' }],
  fmt: fmtMs, budget: { v: 1000, label: '1000 ms budget' }, windowMs: WINDOW,
});
const chipEls = {};
for (const k of ['p50', 'p95', 'max', 'runs', 'failures']) {
  chipEls[k] = h('span', { class: 'stat' }, h('i', { text: k === 'failures' ? 'failures 10m' : k }), h('b', { class: 'mono', text: '–' }));
  $('beat-chips').append(chipEls[k]);
}
const setChip = (k, text, level = '') => { chipEls[k].lastChild.textContent = text; chipEls[k].dataset.level = level; };

// churn
let tableNames = [];
let updChart = null, insChart = null;
function ensureChurn(names) {
  if (updChart && names.join() === tableNames.join()) return;
  tableNames = names;
  const series = names.map((n) => ({ key: n, label: n, color: tcolor(n) }));
  const mk = (id, name, label) => { $(id).replaceChildren(); return createTimeChart($(id), name, { label, mode: 'stack', series, fmt: (v) => fmtNum(v) + '/s', windowMs: WINDOW }); };
  updChart = mk('c-upd', 'upd', 'Row updates per second by table, stacked');
  insChart = mk('c-ins', 'ins', 'Row inserts per second by table, stacked');
  $('churn-lg').replaceChildren(...names.map((n) => h('span', { class: 'lg' }, h('i', { style: `background:${tcolor(n)}` }), n)),
    h('span', { class: 'stat hot' }, h('i', { text: 'HOT ratio' }), h('b', { class: 'mono', id: 'hot-v', text: '–' })));
}

// db tiles
const tiles = {};
for (const [k, label] of [['commits', 'commits / s'], ['returned', 'tuples returned / s'], ['cache', 'cache hit ratio'], ['wal', 'WAL / s'], ['size', 'database size']]) {
  const v = h('div', { class: 'tile-v mono', text: '–' });
  const sub = h('div', { class: 'tile-s mono' });
  const sp = svgEl('svg', { class: 'spark', 'aria-hidden': 'true' });
  const el = h('div', { class: 'tile' }, h('div', { class: 'tile-l', text: label }), v, sub, sp);
  $('b-db').append(el);
  tiles[k] = { el, v, sub, sp, ys: [] };
}
function setTile(k, text, ys, level = 'ok', sub = '', opts = {}) {
  const t = tiles[k];
  t.v.textContent = text; t.sub.textContent = sub; t.el.dataset.level = level; t.ys = ys; t.opts = opts;
  sparkline(t.sp, ys, { color: level === 'crit' ? 'var(--jammed)' : level === 'warn' ? 'var(--stuck)' : 'var(--o-spark)', ...opts });
}
watchSize('db', $('b-db'), () => { for (const k in tiles) if (tiles[k].ys.length) sparkline(tiles[k].sp, tiles[k].ys, { color: tiles[k].el.dataset.level === 'crit' ? 'var(--jammed)' : tiles[k].el.dataset.level === 'warn' ? 'var(--stuck)' : 'var(--o-spark)', ...tiles[k].opts }); });

// realtime
const rt = {
  led: h('span', { class: 'led', 'data-level': 'crit' }),
  age: h('b', { class: 'mono', text: '–' }), tick: h('b', { class: 'mono big', text: '–' }),
  ev: h('b', { class: 'mono big', text: '0' }), evk: h('div', { class: 'tile-s mono' }),
  bc: h('b', { class: 'mono big', text: '–' }), sp: svgEl('svg', { class: 'spark', 'aria-hidden': 'true' }), st: h('span', { class: 'mono', text: 'connecting' }),
};
$('b-rt').append(h('div', { class: 'rt' },
  h('div', { class: 'rt-pulse' }, rt.led, h('div', {}, h('div', { class: 'tile-l', text: 'world tick' }), rt.tick), h('div', {}, h('div', { class: 'tile-l', text: 'since last broadcast' }), rt.age)),
  h('div', { class: 'rt-grid' },
    h('div', {}, h('div', { class: 'tile-l', text: 'live events seen' }), rt.ev, rt.evk),
    h('div', {}, h('div', { class: 'tile-l', text: 'DB broadcasts / min' }), rt.bc, rt.sp))));
let rtSpark = [];
watchSize('rt', $('b-rt'), () => sparkline(rt.sp, rtSpark, { color: 'var(--o-spark)', min: 0 }));
setInterval(() => {
  if (document.hidden) return;
  const age = live.lastAt ? performance.now() - live.lastAt : null;
  rt.age.textContent = age == null ? '–' : age < 10000 ? `${Math.round(age)} ms` : `${(age / 1000).toFixed(0)} s`;
  rt.led.dataset.level = age == null ? 'crit' : age < 1800 ? 'ok' : age < 4000 ? 'warn' : 'crit';
  rt.led.classList.toggle('flash', age != null && age < 250);
}, 100);

// game
const game = h('div', { class: 'game' });
$('b-game').append(game);

// ---------------------------------------------------------------- live world
connectWorld({
  onTick(snap) { live.tick = snap.t; live.lastAt = performance.now(); rt.tick.textContent = '#' + snap.t; },
  onEvent(ev) {
    logs.push(ev);
    if (!live.ready) return;
    live.events++; live.byKind[ev.kind] = (live.byKind[ev.kind] || 0) + 1;
    rt.ev.textContent = String(live.events);
    rt.evk.textContent = Object.entries(live.byKind).map(([k, n]) => `${k} ${n}`).join(' · ');
    sankey.fire(ev);
  },
  onStatus(s) { live.status = String(s); rt.st.textContent = live.status; $('m-rt').textContent = live.status.toLowerCase(); },
}).then(() => { live.ready = true; }).catch((e) => { $('m-rt').textContent = 'offline: ' + e.message; });

// ---------------------------------------------------------------- stats ingestion
function ingest(s) {
  const prev = samples[samples.length - 1];
  samples.push({ t: s.now_ms, s });
  while (samples[0].t < s.now_ms - KEEP) samples.shift();
  latest = s;
  if (prev && s.now_ms > prev.t) {
    const dt = (s.now_ms - prev.t) / 1000, p = prev.s;
    const rate = (a, b) => (a == null || b == null || b < a ? null : (b - a) / dt);
    const row = { t: s.now_ms, upd: {}, ins: {}, bc: s.broadcasts_1m };
    const pt = new Map(p.tables.map((x) => [x.name, x]));
    for (const tb of s.tables) {
      const o = pt.get(tb.name);
      row.upd[tb.name] = o ? rate(o.upd, tb.upd) ?? 0 : 0;
      row.ins[tb.name] = o ? rate(o.ins, tb.ins) ?? 0 : 0;
    }
    row.commits = rate(p.db.commits, s.db.commits);
    row.returned = rate(p.db.returned, s.db.returned);
    row.wal = rate(p.wal.bytes, s.wal.bytes);
    const dh = s.db.blks_hit - p.db.blks_hit, dr = s.db.blks_read - p.db.blks_read;
    row.cache = dh >= 0 && dr >= 0 && dh + dr > 0 ? (100 * dh) / (dh + dr) : null;
    row.size = s.db.bytes;
    rows.push(row);
    while (rows[0].t < s.now_ms - KEEP) rows.shift();
    // sql call rates
    sqlRate = new Map();
    const pq = new Map(p.statements.map((x) => [x.q, x]));
    for (const st of s.statements) { const o = pq.get(st.q); if (o && st.calls >= o.calls) sqlRate.set(st.q, (st.calls - o.calls) / dt); }
  }
  // HOT ratio over ~30s
  let ref = samples[0];
  for (const x of samples) { if (s.now_ms - x.t >= 30000) ref = x; else break; }
  const sum = (arr, k) => arr.reduce((a, t) => a + (t[k] || 0), 0);
  const du = sum(s.tables, 'upd') - sum(ref.s.tables, 'upd'), dhot = sum(s.tables, 'hot') - sum(ref.s.tables, 'hot');
  const tu = sum(s.tables, 'upd');
  hotRatio = du > 0 ? dhot / du : tu > 0 ? sum(s.tables, 'hot') / tu : null;
  for (const [st, d, ok] of s.ticks) tickMap.set(st, [d, ok]);
  for (const k of tickMap.keys()) if (k < s.now_ms - KEEP) tickMap.delete(k);
}

const recent = () => rows.filter((r) => r.t >= latest.now_ms - WINDOW);
const last = (k) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i][k] != null) return rows[i][k]; return null; };

function renderAll() {
  const s = latest;
  // heartbeat
  const keys = [...tickMap.keys()].sort((a, b) => a - b).filter((k) => k >= s.now_ms - WINDOW - 3000);
  const durs = keys.map((k) => tickMap.get(k)[0]);
  beatChart.setData({ times: keys, vals: { dur: durs }, flags: keys.map((k) => !!tickMap.get(k)[1]) }, s.now_ms);
  const sorted = [...durs].sort((a, b) => a - b);
  const p95 = percentile(sorted, 0.95);
  setChip('p50', fmtMs(percentile(sorted, 0.5)));
  setChip('p95', fmtMs(p95), p95 > 1000 ? 'crit' : p95 > 700 ? 'warn' : '');
  setChip('max', fmtMs(sorted[sorted.length - 1]), sorted[sorted.length - 1] > 1000 ? 'crit' : '');
  setChip('runs', String(durs.length));
  setChip('failures', String(s.cron_failures_10m ?? 0), s.cron_failures_10m > 0 ? 'crit' : 'ok');
  $('m-beat').textContent = `last tick ${fmtMs(s.world.last_tick_ms)}`;

  // churn
  ensureChurn(s.tables.map((t) => t.name).filter((n) => n in TABLE_COLORS));
  const rr = recent();
  const mkd = (field) => ({ times: rr.map((r) => r.t), vals: Object.fromEntries(tableNames.map((n) => [n, rr.map((r) => r[field][n] ?? 0)])) });
  updChart.setData(mkd('upd'), s.now_ms);
  insChart.setData(mkd('ins'), s.now_ms);
  const hv = $('hot-v');
  if (hv) { hv.textContent = hotRatio == null ? '–' : (hotRatio * 100).toFixed(0) + '%'; hv.parentElement.dataset.level = hotRatio == null ? '' : hotRatio < 0.5 ? 'warn' : 'ok'; }
  $('m-churn').textContent = `${fmtNum(tableNames.reduce((a, n) => a + (rows.at(-1)?.upd[n] ?? 0), 0))} upd/s`;

  // db
  const ys = (k) => rows.filter((r) => r.t >= s.now_ms - WINDOW).map((r) => r[k]);
  const cache = last('cache');
  const cumul = s.db.blks_hit + s.db.blks_read > 0 ? (100 * s.db.blks_hit) / (s.db.blks_hit + s.db.blks_read) : null;
  const cv = cache ?? cumul;
  setTile('commits', fmtNum(last('commits')), ys('commits'), 'ok', `${fmtNum(s.db.rollbacks, 0)} rollbacks`);
  setTile('returned', fmtNum(last('returned')), ys('returned'), 'ok', `${fmtNum(last('returned') && last('commits') ? last('returned') / last('commits') : null)} per commit`);
  setTile('cache', cv == null ? '–' : cv.toFixed(1) + '%', ys('cache'), cv == null ? 'ok' : cv < 90 ? 'crit' : cv < 97 ? 'warn' : 'ok', cumul == null ? '' : `lifetime ${cumul.toFixed(2)}%`, { min: 80, max: 100 });
  setTile('wal', fmtBytes(last('wal')) + '/s', ys('wal'), 'ok', `${fmtBytes(s.wal.bytes)} total`);
  setTile('size', fmtBytes(s.db.bytes), rows.map((r) => r.size), 'ok', `${s.db.deadlocks} deadlocks`);
  $('m-db').textContent = `${s.db.deadlocks} deadlocks`;

  // realtime
  rt.bc.textContent = String(s.broadcasts_1m ?? '–');
  rtSpark = rows.filter((r) => r.t >= s.now_ms - WINDOW).map((r) => r.bc);
  sparkline(rt.sp, rtSpark, { color: 'var(--o-spark)', min: 0 });

  renderGame(s);
  renderSql(s);
  renderConns(s);
  logs.setHistogram(s.events_per_min);
}

function renderGame(s) {
  const f = { driving: 0, stuck: 0, jammed: 0, recovering: 0, ...s.fleet }; s.tickets = { open: 0, assigned: 0, resolved: 0, abandoned: 0, ...s.tickets }; s.players = { online: 0, total: 0, ...s.players }; s.jam = { blocked: 0, hot: 0, total: 0, ...s.jam }; const tot = f.driving + f.stuck + f.jammed + f.recovering || 1;
  const seg = h('div', { class: 'fleet', role: 'img', 'aria-label': `Fleet: ${f.driving} driving, ${f.stuck} stuck, ${f.jammed} jammed, ${f.recovering} recovering` });
  for (const k of ['driving', 'stuck', 'jammed', 'recovering']) seg.append(h('i', { class: `seg ${k}`, style: `flex:${f[k]} 1 0` }));
  const nums = h('div', { class: 'fleet-n' });
  for (const k of ['driving', 'stuck', 'jammed', 'recovering']) nums.append(h('div', { class: 'fn' }, h('i', { class: `sw-s ${k}` }), h('b', { class: 'mono', text: String(f[k]) }), h('span', { text: k })));
  const kpi = (l, v, sub = '') => h('div', { class: 'kpi' }, h('div', { class: 'tile-l', text: l }), h('b', { class: 'mono', text: String(v) }), sub && h('span', { class: 'mono', text: sub }));
  const kn = s.world;
  const tbl = h('table', { class: 'kv mono' }, h('caption', { class: 'visually-hidden', text: 'Simulation knobs' }));
  for (const k of ['stuck_rate', 'grow_rate', 'spread_rate', 'decay_rate', 'jammed_weight', 'jam_block']) tbl.append(h('tr', {}, h('th', { scope: 'row', text: k }), h('td', { text: String(kn[k]) })));
  game.replaceChildren(
    seg, nums,
    h('div', { class: 'kpis' },
      kpi('tickets open / assigned', `${s.tickets.open} / ${s.tickets.assigned}`, `${s.tickets.resolved} resolved · ${s.tickets.abandoned} abandoned`),
      kpi('players online', `${s.players.online}`, `${s.players.total} total`),
      kpi('blocked intersections', s.jam.blocked, `${s.jam.hot} hot of ${s.jam.total}`),
      kpi('avg secs to fix (10m)', s.fix_secs_10m == null ? '–' : (+s.fix_secs_10m).toFixed(1) + ' s', `tick #${kn.tick}${kn.paused ? ' · PAUSED' : ''}`)),
    tbl);
  $('m-game').textContent = `shift ${kn.shift}`;
}

function renderSql(s) {
  const sumMs = s.statements.reduce((a, x) => a + x.total_ms, 0) || 1;
  const tb = h('tbody');
  for (const st of s.statements) {
    const isTick = /\bsim\.tick\s*\(/i.test(st.q);
    const r = sqlRate.get(st.q);
    const share = st.total_ms / sumMs;
    tb.append(h('tr', { class: isTick ? 'hl' : '' },
      h('td', { class: 'q mono', title: st.q, text: st.q.replace(/\s+/g, ' ').trim() }),
      h('td', { class: 'n mono', text: r == null ? '–' : fmtNum(r) }),
      h('td', { class: 'n mono', text: fmtMs(st.mean_ms) }),
      h('td', { class: 'sh' }, h('span', { class: 'bar' }, h('i', { style: `width:${(share * 100).toFixed(1)}%` })), h('span', { class: 'mono', text: (share * 100).toFixed(0) + '%' }))));
  }
  const table = h('table', { class: 'sql' },
    h('thead', {}, h('tr', {}, h('th', { text: 'query' }), h('th', { class: 'n', text: 'calls/s' }), h('th', { class: 'n', text: 'mean' }), h('th', { text: 'total share' }))), tb);
  $('b-sql').replaceChildren(table);
}

function renderConns(s) {
  const cs = [...s.conns].sort((a, b) => b.n - a.n), mx = Math.max(1, ...cs.map((c) => c.n));
  const ul = h('ul', { class: 'conns' });
  for (const c of cs) {
    const st = c.state || 'none';
    ul.append(h('li', { title: `${c.app || '(none)'} · ${st}` },
      h('span', { class: 'cl', text: `${c.app || '(none)'} · ${st}` }),
      h('span', { class: `bar st-${st === 'active' ? 'active' : st.startsWith('idle in') ? 'tx' : 'idle'}` }, h('i', { style: `width:${((c.n / mx) * 100).toFixed(1)}%` })),
      h('b', { class: 'mono', text: String(c.n) })));
  }
  $('b-conn').replaceChildren(ul);
  $('m-conn').textContent = `${cs.reduce((a, c) => a + c.n, 0)} total`;
}

// ---------------------------------------------------------------- polling
const poll = { stats: { nextAt: 0, every: 2000, err: null, wake: null }, flow: { nextAt: 0, every: 10000, err: null, wake: null } };
let ctl = null;
function sleep(st, ms, signal) {
  return new Promise((res) => {
    const done = () => { clearTimeout(id); signal.removeEventListener('abort', done); st.wake = null; res(); };
    const id = setTimeout(done, ms);
    st.wake = done;
    signal.addEventListener('abort', done, { once: true });
  });
}
async function loop(st, fn, signal) {
  while (!signal.aborted) {
    let retry = false;
    try { retry = (await fn()) === 'retry'; st.err = null; } catch (e) { st.err = e.message; }
    if (signal.aborted) return;
    if (retry) continue;
    st.nextAt = performance.now() + st.every;
    await sleep(st, st.every, signal);
  }
}
async function fetchStats() {
  const s = await rpc('ops_stats');
  if (!s) return;
  ingest(s); renderAll();
}
async function fetchFlow() {
  const minutes = range;
  const data = await rpc('ops_flow', { p_minutes: minutes });
  if (minutes !== range) return 'retry';
  sankey.setData(data);
  $('finding').textContent = sankeyFinding(data);
}
function start() {
  stop();
  ctl = new AbortController();
  loop(poll.stats, fetchStats, ctl.signal);
  loop(poll.flow, fetchFlow, ctl.signal);
}
function stop() { ctl?.abort(); ctl = null; }
document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

for (const b of document.querySelectorAll('.range button')) {
  b.addEventListener('click', () => {
    range = +b.dataset.min;
    document.querySelectorAll('.range button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('m-hero').textContent = range === 60 ? 'last 1h' : `last ${range}m`;
    poll.flow.wake?.();
  });
}

// refresh indicator
const ring = $('ring'), rtxt = $('refresh-txt');
setInterval(() => {
  if (document.hidden) return;
  const now = performance.now();
  const sRem = Math.max(0, poll.stats.nextAt - now), fRem = Math.max(0, poll.flow.nextAt - now);
  ring.style.strokeDashoffset = String(100 * (sRem / poll.stats.every));
  rtxt.textContent = poll.stats.err ? `stats error: ${poll.stats.err}` : poll.flow.err ? `flow error: ${poll.flow.err}` : `auto 2s · ${(sRem / 1000).toFixed(1)}s · flow ${Math.ceil(fRem / 1000)}s`;
  rtxt.classList.toggle('err', !!(poll.stats.err || poll.flow.err));
}, 100);

start();
