// Animated Sankey of ticket state flow. Own layout, stroked cubic Bezier ribbons,
// canvas overlay for particles (one draw call batch per frame).
import { h, svgEl, watchSize, reducedMotion } from './util.js';

const NODE_W = 14, GAP = 7, ML = 10, MT = 28, MB = 8, EPS = 0.004;
const RANK = { fix: 0, worse: 1, cascade: 2, timeout: 3 };
const KINDS = ['stuck', 'fix', 'worse', 'cascade', 'timeout', 'waiting', 'abandoned'];

function parseNode(name) {
  if (name === 'Stuck') return { col: 0, kind: 'stuck', rank: 0 };
  if (name === 'Waiting') return { col: -1, kind: 'waiting', rank: 0 };
  if (name === 'Abandoned') return { col: -1, kind: 'abandoned', rank: 1 };
  const m = /^T(\d+)\s+(\w+)/.exec(name);
  if (m) return { col: +m[1], kind: KINDS.includes(m[2]) ? m[2] : 'timeout', rank: RANK[m[2]] ?? 9 };
  return { col: -1, kind: 'abandoned', rank: 2 };
}
const kindLabel = (n) => (n.kind === 'stuck' ? 'Stuck' : n.kind === 'waiting' ? 'Waiting' : n.kind === 'abandoned' ? 'Abandoned' : n.kind);

export function sankeyFinding(data) {
  const N = data?.tickets || 0;
  if (!N) return 'No ticket journeys in this window yet.';
  const L = data.links;
  const pct = (x) => Math.round((100 * x) / N) + '%';
  let first = 0, fixTotal = 0, attemptSum = 0, waiting = 0, cascOut = 0, cascFixed = 0;
  for (const l of L) {
    if (l.target === 'T1 fix') first += l.value;
    const mf = /^T(\d+) fix$/.exec(l.target);
    if (mf) { fixTotal += l.value; attemptSum += +mf[1] * l.value; }
    if (l.target === 'Waiting') waiting += l.value;
    if (/ cascade$/.test(l.source)) {
      cascOut += l.value;
      if (/ fix$/.test(l.target)) cascFixed += l.value;
    }
  }
  const parts = [`${pct(first)} of tickets are fixed on the first try`];
  if (fixTotal) parts.push(`fixes take ${(attemptSum / fixTotal).toFixed(1)} attempts on average`);
  if (cascOut) parts.push(`only ${Math.round((100 * cascFixed) / cascOut)}% of cascaded tickets are fixed afterwards`);
  if (waiting) parts.push(`${pct(waiting)} are still waiting`);
  return parts.join('; ') + '.';
}

export function createSankey(host) {
  host.classList.add('sk');
  const reduced = reducedMotion();
  const svg = svgEl('svg', { class: 'sk-svg', role: 'img', 'aria-label': 'Sankey diagram of ticket state flow' });
  const gHead = svgEl('g'), gLinks = svgEl('g'), gHit = svgEl('g'), gNodes = svgEl('g'), gLabels = svgEl('g', { class: 'sk-labels' });
  svg.append(gHead, gLinks, gHit, gNodes, gLabels);
  const canvas = h('canvas', { class: 'sk-canvas', 'aria-hidden': 'true' });
  const tip = h('div', { class: 'tip sk-tip', hidden: true });
  const empty = h('p', { class: 'sk-empty', text: 'Waiting for flow data…' });
  host.append(svg, canvas, tip, empty);
  const ctx = canvas.getContext('2d');

  // resolve palette for canvas
  const colors = {};
  const probe = h('i', { class: 'sk-probe' });
  host.append(probe);
  for (const k of [...KINDS, 'spark']) {
    probe.style.color = k === 'spark' ? 'var(--text)' : `var(--o-${k})`;
    colors[k] = getComputedStyle(probe).color;
  }
  probe.remove();

  let W = 0, H = 0, dpr = 1, total = 0, ncols = 6, termCol = 5;
  const links = new Map();   // key -> state
  const nodes = new Map();   // name -> layout node
  const nodeEls = new Map();
  let hover = null, particles = [], bursts = [], raf = 0, last = 0, dirty = true;
  const pulses = new Map();

  function setData(data) {
    total = data.tickets || 0;
    const seen = new Set();
    for (const l of data.links) {
      if (!(l.value > 0)) continue;
      const key = `${l.source}>${l.target}`;
      seen.add(key);
      let s = links.get(key);
      if (!s) {
        s = { key, s: l.source, t: l.target, tgt: 0, cur: 0, acc: Math.random(), samples: [], w: 0, kind: parseNode(l.target).kind };
        s.vis = svgEl('path', { class: 'lk' }); s.vis.style.stroke = `var(--o-${s.kind})`;
        s.hit = svgEl('path', { class: 'lk-hit' });
        const on = (e) => showTip(e, { type: 'link', l: s });
        s.hit.addEventListener('pointermove', on);
        s.hit.addEventListener('pointerleave', hideTip);
        gLinks.append(s.vis); gHit.append(s.hit);
        links.set(key, s);
      }
      s.tgt = l.value;
    }
    for (const s of links.values()) if (!seen.has(s.key)) s.tgt = 0;
    empty.hidden = data.links.length > 0;
    if (reduced) { for (const s of links.values()) s.cur = s.tgt; layout(); drawStatic(); }
    dirty = true;
    svg.setAttribute('aria-label', `Sankey of ticket state flow. ${sankeyFinding(data)}`);
  }

  function layout() {
    if (!W || !H) return;
    const active = [...links.values()].filter((l) => l.cur > EPS);
    nodes.clear();
    const ensure = (name) => {
      let n = nodes.get(name);
      if (!n) { n = { name, ...parseNode(name), in: 0, out: 0, ins: [], outs: [] }; nodes.set(name, n); }
      return n;
    };
    for (const l of active) {
      const a = ensure(l.s), b = ensure(l.t);
      a.out += l.cur; a.outs.push(l); b.in += l.cur; b.ins.push(l);
      l.src = a; l.dst = b;
    }
    let maxAtt = 4;
    for (const n of nodes.values()) if (n.col > maxAtt) maxAtt = n.col;
    termCol = maxAtt + 1; ncols = termCol + 1;
    const cols = Array.from({ length: ncols }, () => []);
    for (const n of nodes.values()) {
      if (n.col < 0) n.col = termCol;
      n.val = Math.max(n.in, n.out);
      cols[Math.min(n.col, termCol)].push(n);
    }
    const MR = Math.min(120, Math.max(70, W * 0.14));
    const plotH = H - MT - MB, plotW = W - ML - MR;
    let ky = Infinity;
    for (const c of cols) {
      if (!c.length) continue;
      c.sort((a, b) => a.rank - b.rank);
      const sum = c.reduce((s, n) => s + n.val, 0);
      ky = Math.min(ky, (plotH - GAP * (c.length - 1)) / sum);
    }
    if (!isFinite(ky)) ky = 0;
    cols.forEach((c, ci) => {
      const hh = c.reduce((s, n) => s + n.val * ky, 0) + GAP * Math.max(0, c.length - 1);
      let y = MT + (plotH - hh) / 2;
      const x = ML + ci * ((plotW - NODE_W) / (ncols - 1));
      for (const n of c) { n.x = x; n.y = y; n.h = n.val * ky; y += n.h + GAP; }
    });
    for (const n of nodes.values()) {
      let o = 0;
      n.outs.sort((a, b) => a.dst.y - b.dst.y);
      for (const l of n.outs) { l.w = l.cur * ky; l.sy = n.y + o + l.w / 2; o += l.w; }
      let i = 0;
      n.ins.sort((a, b) => a.src.y - b.src.y);
      for (const l of n.ins) { l.w = l.cur * ky; l.ty = n.y + i + l.w / 2; i += l.w; }
    }
    for (const l of active) {
      const x0 = l.src.x + NODE_W, x1 = l.dst.x, xm = (x0 + x1) / 2;
      l.d = `M${x0.toFixed(1)},${l.sy.toFixed(1)}C${xm.toFixed(1)},${l.sy.toFixed(1)} ${xm.toFixed(1)},${l.ty.toFixed(1)} ${x1.toFixed(1)},${l.ty.toFixed(1)}`;
      l.dur = 1.4 + ((x1 - x0) / Math.max(1, plotW)) * 3.2;
      l.samples.length = 0;
      for (let i = 0; i <= 28; i++) {
        const t = i / 28, u = 1 - t;
        const x = u * u * u * x0 + 3 * u * u * t * xm + 3 * u * t * t * xm + t * t * t * x1;
        const y = u * u * u * l.sy + 3 * u * u * t * l.sy + 3 * u * t * t * l.ty + t * t * t * l.ty;
        l.samples.push(x, y);
      }
    }
    paintSvg(active, cols);
  }

  function paintSvg(active, cols) {
    for (const [k, l] of links) {
      if (l.cur <= EPS) {
        l.vis.style.display = 'none'; l.hit.style.display = 'none';
        if (l.tgt === 0) { l.vis.remove(); l.hit.remove(); links.delete(k); }
        continue;
      }
      l.vis.style.display = ''; l.hit.style.display = '';
      l.vis.setAttribute('d', l.d); l.hit.setAttribute('d', l.d);
      l.vis.style.strokeWidth = Math.max(l.w, 1.2).toFixed(2);
      l.hit.style.strokeWidth = Math.max(l.w, 10).toFixed(2);
    }
    for (const [name, e] of nodeEls) if (!nodes.has(name)) { e.rect.remove(); e.text.remove(); nodeEls.delete(name); }
    for (const n of nodes.values()) {
      let e = nodeEls.get(name2(n));
      if (!e) {
        e = { rect: svgEl('rect', { class: 'nd', rx: 2 }), text: svgEl('text', { class: 'nl' }) };
        e.rect.style.fill = `var(--o-${n.kind})`;
        e.rect.addEventListener('pointermove', (ev) => showTip(ev, { type: 'node', n: nodes.get(n.name) }));
        e.rect.addEventListener('pointerleave', hideTip);
        gNodes.append(e.rect); gLabels.append(e.text);
        nodeEls.set(n.name, e);
      }
      e.rect.setAttribute('x', n.x.toFixed(1)); e.rect.setAttribute('y', n.y.toFixed(1));
      e.rect.setAttribute('width', NODE_W); e.rect.setAttribute('height', Math.max(2, n.h).toFixed(1));
      e.text.setAttribute('x', (n.x + NODE_W + 6).toFixed(1));
      e.text.setAttribute('y', (n.y + Math.max(2, n.h) / 2 + 4.5).toFixed(1));
      e.text.textContent = n.h >= 15 ? `${kindLabel(n)} ${Math.round(n.val)}` : '';
    }
    // column headers
    if (gHead.childElementCount !== ncols) {
      gHead.replaceChildren();
      for (let c = 0; c < ncols; c++) gHead.append(svgEl('text', { class: 'ch' }));
    }
    const MR = Math.min(120, Math.max(70, W * 0.14));
    const step = (W - ML - MR - NODE_W) / (ncols - 1);
    [...gHead.children].forEach((t, c) => {
      t.setAttribute('x', ML + c * step); t.setAttribute('y', 16);
      t.textContent = c === 0 ? 'STUCK' : c === termCol ? 'UNRESOLVED' : `ATTEMPT ${c}`;
    });
  }
  const name2 = (n) => n.name;

  // ---- tooltip / hover ----
  function showTip(e, what) {
    const r = host.getBoundingClientRect();
    tip.replaceChildren();
    const pct = (v) => (total ? ` · ${((100 * v) / total).toFixed(1)}% of ${total} tickets` : '');
    if (what.type === 'link') {
      const l = what.l;
      tip.append(h('div', { class: 'tip-t', text: `${l.s} → ${l.t}` }), h('div', { class: 'tip-r' }, h('b', { class: 'mono', text: String(Math.round(l.tgt)) }), h('span', { text: ' tickets' + pct(l.tgt) })));
      hover = l.key;
    } else {
      const n = what.n;
      tip.append(h('div', { class: 'tip-t', text: n.name }), h('div', { class: 'tip-r' }, h('b', { class: 'mono', text: String(Math.round(n.val)) }), h('span', { text: ' tickets' + pct(n.val) })));
      hover = n.name;
    }
    svg.classList.add('dim');
    for (const l of links.values()) {
      const hot = what.type === 'link' ? l === what.l : l.s === what.n.name || l.t === what.n.name;
      l.vis.classList.toggle('hot', hot);
    }
    tip.hidden = false;
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const tw = tip.offsetWidth;
    tip.style.left = (x + 14 + tw > r.width ? Math.max(0, x - 14 - tw) : x + 14) + 'px';
    tip.style.top = Math.max(0, y - 10) + 'px';
  }
  function hideTip() {
    tip.hidden = true; hover = null;
    svg.classList.remove('dim');
    for (const l of links.values()) l.vis.classList.remove('hot');
  }

  // ---- live events ----
  const pick = (arr) => {
    const sum = arr.reduce((s, l) => s + l.cur, 0);
    let r = Math.random() * sum;
    for (const l of arr) { r -= l.cur; if (r <= 0) return l; }
    return arr[0];
  };
  function pulse(name) { pulses.set(name, performance.now()); if (reduced) { drawStatic(); setTimeout(drawStatic, 950); } }
  function fire(ev) {
    const d = ev.data || {};
    let name = null, mode = 'in';
    if (ev.kind === 'stuck') { name = 'Stuck'; mode = 'out'; }
    else if (ev.kind === 'outcome' || ev.kind === 'timeout') {
      const eff = ev.kind === 'timeout' ? 'timeout' : d.effect;
      let a = d.attempt ?? (d.attempts != null ? +d.attempts + 1 : 1);
      a = Math.max(1, Math.min(4, Math.round(+a) || 1));
      name = `T${a} ${eff}`;
      if (!nodes.has(name)) {
        const alt = [...nodes.values()].filter((n) => n.kind === eff && n.col > 0).sort((x, y) => x.col - y.col)[0];
        name = alt ? alt.name : null;
      }
    }
    if (!name || !nodes.has(name)) return;
    pulse(name);
    const n = nodes.get(name);
    const cand = (mode === 'out' ? n.outs : n.ins).filter((l) => l.samples.length);
    if (cand.length && !reduced) {
      const l = pick(cand);
      bursts.push({ key: l.key, t: 0, mode, to: mode === 'out' ? l.t : null });
    }
  }

  // ---- frame loop ----
  function tween(dt) {
    let changed = false;
    const k = 1 - Math.exp(-dt / 0.18);
    for (const l of links.values()) {
      if (l.cur === l.tgt) continue;
      l.cur += (l.tgt - l.cur) * k;
      if (Math.abs(l.tgt - l.cur) < EPS + 0.002 * l.tgt) l.cur = l.tgt;
      changed = true;
    }
    return changed;
  }
  function pointAt(l, t) {
    const s = l.samples, n = s.length / 2 - 1, f = Math.min(0.9999, Math.max(0, t)) * n, i = Math.floor(f), u = f - i;
    return [s[i * 2] + (s[i * 2 + 2] - s[i * 2]) * u, s[i * 2 + 1] + (s[i * 2 + 3] - s[i * 2 + 1]) * u];
  }
  function drawPulses(now) {
    for (const [name, t0] of pulses) {
      const age = (now - t0) / 900, n = nodes.get(name);
      if (age >= 1 || !n) { pulses.delete(name); continue; }
      ctx.globalAlpha = (1 - age) * 0.9;
      ctx.strokeStyle = colors.spark; ctx.fillStyle = colors[n.kind] ?? colors.spark;
      ctx.lineWidth = 2;
      const g = 2 + age * 6;
      ctx.fillRect(n.x - 2, n.y - 2, NODE_W + 4, Math.max(2, n.h) + 4);
      ctx.strokeRect(n.x - g, n.y - g, NODE_W + 2 * g, Math.max(2, n.h) + 2 * g);
    }
    ctx.globalAlpha = 1;
  }
  function drawStatic() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    let max = 0;
    for (const l of links.values()) max = Math.max(max, l.cur);
    for (const l of links.values()) {
      if (l.cur <= EPS || !l.samples.length) continue;
      const n = Math.min(14, 1 + Math.round((l.dur * 3 * l.cur) / (max || 1)));
      ctx.fillStyle = colors[l.kind]; ctx.globalAlpha = 0.7;
      for (let i = 0; i < n; i++) {
        const [x, y] = pointAt(l, (i + 0.5) / n);
        ctx.beginPath(); ctx.arc(x, y, 1.6, 0, 6.3); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    drawPulses(performance.now());
  }
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    if (tween(dt) || dirty) { layout(); dirty = false; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    let max = 0;
    for (const l of links.values()) max = Math.max(max, l.cur);
    if (max > 0 && particles.length < 700) {
      for (const l of links.values()) {
        if (l.cur <= EPS || !l.samples.length) continue;
        l.acc += (0.35 + (11 * l.cur) / max) * dt;
        while (l.acc >= 1) { l.acc -= 1; particles.push({ l, t: 0, lane: Math.random() - 0.5, v: 0.85 + Math.random() * 0.3 }); }
      }
    }
    let j = 0;
    for (const p of particles) {
      p.t += (dt / p.l.dur) * p.v;
      if (p.t >= 1 || p.l.cur <= EPS || !p.l.samples.length) continue;
      particles[j++] = p;
      const [x, y] = pointAt(p.l, p.t);
      ctx.globalAlpha = Math.sin(Math.PI * p.t) * 0.9;
      ctx.fillStyle = colors[p.l.kind];
      ctx.beginPath(); ctx.arc(x, y + p.lane * p.l.w * 0.8, 1.7, 0, 6.3); ctx.fill();
    }
    particles.length = j;
    // bursts
    let b = 0;
    for (const u of bursts) {
      const l = links.get(u.key);
      if (!l || !l.samples.length) continue;
      u.t += dt / 1.1;
      if (u.t >= 1) { pulse(u.mode === 'out' ? u.to : l.t); continue; }
      bursts[b++] = u;
      for (let k = 0; k < 7; k++) {
        const tt = u.t - k * 0.018;
        if (tt < 0) continue;
        const [x, y] = pointAt(l, tt);
        ctx.globalAlpha = (1 - k / 7) * 0.9;
        ctx.fillStyle = colors[l.kind];
        ctx.beginPath(); ctx.arc(x, y, (k === 0 ? 8 : 5) * (1 - k / 9), 0, 6.3); ctx.fill();
        if (k === 0) { ctx.globalAlpha = 1; ctx.fillStyle = colors.spark; ctx.beginPath(); ctx.arc(x, y, 3.2, 0, 6.3); ctx.fill(); }
      }
    }
    bursts.length = b;
    ctx.globalAlpha = 1;
    drawPulses(now);
  }

  watchSize('sankey', host, (w, hh) => {
    W = w; H = hh; dpr = Math.min(2, window.devicePixelRatio || 1);
    svg.setAttribute('width', w); svg.setAttribute('height', hh); svg.setAttribute('viewBox', `0 0 ${w} ${hh}`);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr);
    canvas.style.width = w + 'px'; canvas.style.height = hh + 'px';
    dirty = true; layout();
    if (reduced) drawStatic();
  });

  function start() { if (!reduced && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }
  start();
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

  return { setData, fire };
}
