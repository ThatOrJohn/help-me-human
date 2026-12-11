// Sumo-style live log search: tiny query language, events/min histogram, log lines.
import { h, svgEl, watchSize, fmtClock, pad2 } from './util.js';

const KNOWN = ['stuck', 'outcome', 'timeout', 'join', 'god_cascade', 'shift_change'];
const kindClass = (k) => (KNOWN.includes(k) ? k : 'other');
const MAX_STORE = 600, MAX_LINES = 120;

export function levelOf(ev) {
  const k = ev.kind;
  if (k === 'outcome') {
    const e = ev.data?.effect;
    return e === 'cascade' ? 'ERROR' : e === 'worse' ? 'WARN' : 'INFO';
  }
  if (k === 'stuck' || k === 'timeout') return 'WARN';
  if (k === 'god_cascade') return 'ERROR';
  return 'INFO';
}

function tokenize(s) {
  const out = [];
  const re = /([\w.]+)\s*(!=|=)\s*(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) out.push({ key: m[1].toLowerCase(), neg: m[2] === '!=', val: m[3] ?? m[4] });
    else out.push({ text: (m[5] ?? m[6]).toLowerCase() });
  }
  return out;
}

export function parseQuery(q) {
  const filters = [], texts = [];
  let countBy = null;
  for (const seg of q.split('|').map((s) => s.trim()).filter(Boolean)) {
    const cb = /^count\s+by\s+([\w.]+)/i.exec(seg);
    if (cb) { countBy = cb[1].toLowerCase(); continue; }
    if (/^count\s*$/i.test(seg)) continue;
    for (const tk of tokenize(seg.replace(/^where\s+/i, ''))) {
      if (tk.text != null) {
        if (!['and', 'where'].includes(tk.text)) texts.push(tk.text);
      } else if (!tk.key.startsWith('_source')) {
        const re = new RegExp('^' + tk.val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
        filters.push({ key: tk.key, neg: tk.neg, re });
      }
    }
  }
  return { filters, texts, countBy };
}

function field(r, key) {
  if (key === 'level') return r.level;
  if (key === 'kind') return r.ev.kind;
  if (key === 'effect') return r.ev.data?.effect ?? '';
  if (key === 'who') return r.ev.who ?? '';
  const v = r.ev[key] ?? r.ev.data?.[key];
  return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
}
const matches = (r, q) =>
  q.filters.every((f) => f.re.test(String(field(r, f.key))) !== f.neg) && q.texts.every((t) => r.text.includes(t));

function bodyOf(ev) {
  const o = {};
  for (const k of ['car', 'node', 'ticket', 'who']) if (ev[k] != null) o[k] = ev[k];
  for (const [k, v] of Object.entries(ev.data || {})) if (v != null && o[k] === undefined) o[k] = v;
  return o;
}
function parseAt(at) {
  if (typeof at === 'number') return at;
  const t = Date.parse(at);
  return Number.isFinite(t) ? t : Date.now();
}

export function createLogs(root) {
  const store = [];
  let q = parseQuery('');
  const input = h('input', { class: 'q-in mono', id: 'q-in', type: 'text', spellcheck: 'false', autocomplete: 'off', value: '_sourceCategory=hmh/world', placeholder: '_sourceCategory=hmh/world | where kind="outcome" | count by effect' });
  const form = h('form', { class: 'q-bar', role: 'search' },
    h('label', { class: 'visually-hidden', for: 'q-in', text: 'Log query' }), h('span', { class: 'q-prompt mono', 'aria-hidden': 'true', text: '›' }), input,
    h('button', { type: 'submit', class: 'btn', text: 'Search' }));
  const presets = h('div', { class: 'q-presets' });
  for (const [label, qq] of [['all', '_sourceCategory=hmh/world'], ['cascades', '_sourceCategory=hmh/world | where effect=cascade'], ['stuck', 'kind=stuck'], ['outcomes by effect', 'kind=outcome | count by effect'], ['who=*taco*', 'who=*taco*']]) {
    presets.append(h('button', { type: 'button', class: 'chip-btn mono', text: label, onclick: () => { input.value = qq; apply(); } }));
  }
  const hist = h('div', { class: 'hist' });
  const histLegend = h('div', { class: 'hist-lg' });
  const counts = h('div', { class: 'q-counts mono' });
  const status = h('div', { class: 'visually-hidden', role: 'status' });
  const list = h('div', { class: 'loglist mono', role: 'log', 'aria-live': 'off', tabindex: '0', 'aria-label': 'Live event log' });
  root.append(form, hist, h('div', { class: 'q-row' }, presets, histLegend), counts, status, list);

  for (const k of KNOWN) histLegend.append(h('span', { class: 'lg' }, h('i', { class: `k-${k}` }), k));

  form.addEventListener('submit', (e) => { e.preventDefault(); apply(); });
  input.addEventListener('input', () => apply());
  function apply() { q = parseQuery(input.value); render(); }

  let scheduled = false;
  const schedule = () => { if (!scheduled) { scheduled = true; setTimeout(() => { scheduled = false; render(); }, 200); } };

  function push(ev) {
    if (store.some((r) => r.ev.id === ev.id)) return;
    const at = parseAt(ev.at);
    store.push({ ev, at, level: levelOf(ev), text: JSON.stringify([ev.kind, ev.who, bodyOf(ev)]).toLowerCase() });
    store.sort((a, b) => b.ev.id - a.ev.id);
    if (store.length > MAX_STORE) store.length = MAX_STORE;
    schedule();
  }

  function line(r) {
    const lv = r.level.toLowerCase();
    const body = h('span', { class: 'lb' });
    body.append('{');
    const entries = Object.entries(bodyOf(r.ev));
    entries.forEach(([k, v], i) => {
      let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (s.length > 70) s = s.slice(0, 69) + '…';
      body.append(h('span', { class: 'jk', text: k }), ':', h('span', { class: typeof v === 'number' ? 'jn' : 'jv', text: typeof v === 'number' ? s : JSON.stringify(s) }));
      if (i < entries.length - 1) body.append(', ');
    });
    body.append('}');
    return h('div', { class: `ln lv-${lv}` },
      h('time', { class: 'lt', text: fmtClock(r.at, true) }),
      h('b', { class: 'lv', text: r.level.padEnd(5, ' ') }),
      h('span', { class: `lk2 k-t-${kindClass(r.ev.kind)}`, text: r.ev.kind }), body);
  }

  function render() {
    const m = store.filter((r) => matches(r, q));
    status.textContent = `${m.length} of ${store.length} events match`;
    list.replaceChildren(...m.slice(0, MAX_LINES).map(line));
    if (!m.length) list.append(h('div', { class: 'ln empty', text: store.length ? 'No events match this query.' : 'Waiting for events on the world channel…' }));
    counts.replaceChildren(h('span', { class: 'qc-n', text: `${m.length} / ${store.length} events` }));
    if (q.countBy) {
      const g = new Map();
      for (const r of m) { const v = String(field(r, q.countBy) || '(none)'); g.set(v, (g.get(v) || 0) + 1); }
      counts.append(h('span', { class: 'qc-by', text: `count by ${q.countBy}:` }));
      for (const [v, n] of [...g].sort((a, b) => b[1] - a[1]).slice(0, 8)) counts.append(h('span', { class: 'qc', text: `${v} ${n}` }));
    }
  }

  // ---- histogram ----
  let rows = [], HW = 0, HH = 0;
  const hsvg = svgEl('svg', { class: 'hist-svg', role: 'img', 'aria-label': 'Events per minute, stacked by kind, last 30 minutes' });
  hist.append(hsvg);
  function drawHist() {
    if (HW < 40 || HH < 20) return;
    hsvg.replaceChildren();
    const mins = [...new Set(rows.map((r) => r[0]))].sort((a, b) => a - b);
    const end = mins.length ? mins[mins.length - 1] : Math.floor(Date.now() / 60000) * 60000;
    const by = new Map();
    for (const [m, k, n] of rows) { if (!by.has(m)) by.set(m, []); by.get(m).push([k, n]); }
    let mx = 1;
    for (const a of by.values()) mx = Math.max(mx, a.reduce((s, x) => s + x[1], 0));
    const ML = 34, plotW = HW - ML - 4, bw = plotW / 30, base = HH - 14, ph = base - 4;
    hsvg.append(svgEl('line', { class: 'gl', x1: ML, x2: HW - 4, y1: base, y2: base }));
    const t1 = svgEl('text', { class: 'ax', x: ML - 4, y: 14, 'text-anchor': 'end' }); t1.textContent = String(mx);
    const t2 = svgEl('text', { class: 'ax', x: ML, y: HH - 1 }); t2.textContent = '-30m';
    const t3 = svgEl('text', { class: 'ax', x: HW - 4, y: HH - 1, 'text-anchor': 'end' }); t3.textContent = 'now';
    hsvg.append(t1, t2, t3);
    for (let i = 0; i < 30; i++) {
      const m = end - (29 - i) * 60000, a = by.get(m);
      if (!a) continue;
      let y = base;
      const g = svgEl('g');
      const tt = svgEl('title'); tt.textContent = `${pad2(new Date(m).getHours())}:${pad2(new Date(m).getMinutes())}  ` + a.map(([k, n]) => `${k} ${n}`).join(', ');
      g.append(tt);
      for (const [k, n] of a.sort((x, y2) => KNOWN.indexOf(x[0]) - KNOWN.indexOf(y2[0]))) {
        const hh = (n / mx) * ph;
        y -= hh;
        g.append(svgEl('rect', { class: `k-${kindClass(k)}`, x: (ML + i * bw + 1).toFixed(1), y: y.toFixed(1), width: Math.max(1, bw - 2).toFixed(1), height: Math.max(1, hh).toFixed(1) }));
      }
      hsvg.append(g);
    }
  }
  watchSize('hist', hist, (w, hh) => { HW = w; HH = hh; hsvg.setAttribute('width', w); hsvg.setAttribute('height', hh); drawHist(); });

  apply();
  return { push, setHistogram(r) { rows = r || []; drawHist(); } };
}
