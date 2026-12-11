// Hand-rolled SVG time series with a shared (Grafana-style) crosshair, plus sparklines.
import { h, svgEl, niceScale, fmtTick, fmtClock, watchSize, nearest } from './util.js';

export const crosshair = (() => {
  const subs = new Set();
  let t = null;
  return {
    get t() { return t; },
    set(v) { t = v; subs.forEach((f) => f(v)); },
    subscribe(f) { subs.add(f); return () => subs.delete(f); },
  };
})();

const ML = 46, MR = 10, MT = 8, MB = 22;

/**
 * o: { series:[{key,label,color}], mode:'stack'|'bars', fmt(v), budget:{v,label}, windowMs, label }
 * data: { times:[ms], vals:{key:[v]}, flags:[ok] }
 */
export function createTimeChart(host, name, o) {
  const { series, mode = 'stack', fmt = fmtTick, budget = null, windowMs = 300000 } = o;
  host.classList.add('tc');
  const svg = svgEl('svg', { class: 'tc-svg', role: 'img', 'aria-label': o.label });
  const body = svgEl('g');
  const cross = svgEl('line', { class: 'cross' });
  cross.style.display = 'none';
  svg.append(body, cross);
  const tip = h('div', { class: 'tip', hidden: true });
  host.append(svg, tip);

  let W = 0, H = 0, D = { times: [], vals: {}, flags: [] }, tEnd = Date.now();
  const sx = (t) => ML + ((t - (tEnd - windowMs)) / windowMs) * (W - ML - MR);

  function draw() {
    const pw = W - ML - MR, ph = H - MT - MB;
    if (pw < 20 || ph < 20) { body.replaceChildren(); return; }
    const n = D.times.length, t0 = tEnd - windowMs;
    let mx = 0;
    for (let i = 0; i < n; i++) {
      if (D.times[i] < t0) continue;
      let s = 0;
      for (const sr of series) {
        const v = D.vals[sr.key]?.[i] ?? 0;
        if (mode === 'stack') s += v; else s = Math.max(s, v);
      }
      mx = Math.max(mx, s);
    }
    if (budget) mx = Math.max(mx, budget.v * 1.15);
    const sc = niceScale((mx || 1) * 1.05, Math.max(2, Math.floor(ph / 40)));
    const sy = (v) => MT + ph - (v / sc.top) * ph;
    let g = '';
    for (const tk of sc.ticks) {
      const y = sy(tk).toFixed(1);
      g += `<line class="gl" x1="${ML}" x2="${W - MR}" y1="${y}" y2="${y}"/><text class="ax" x="${ML - 6}" y="${(+y + 4).toFixed(1)}" text-anchor="end">${fmtTick(tk)}</text>`;
    }
    const stepMin = pw < 340 ? 2 : 1;
    for (let k = 0; k * stepMin * 60000 <= windowMs; k++) {
      const x = sx(tEnd - k * stepMin * 60000).toFixed(1);
      g += `<line class="gl v" x1="${x}" x2="${x}" y1="${MT}" y2="${MT + ph}"/><text class="ax" x="${x}" y="${H - 6}" text-anchor="${k === 0 ? 'end' : 'middle'}">${k === 0 ? 'now' : '-' + k * stepMin + 'm'}</text>`;
    }
    const idx = [];
    for (let i = 0; i < n; i++) if (D.times[i] >= t0 - 3000) idx.push(i);
    if (mode === 'stack') {
      const base = idx.map(() => 0);
      for (const sr of series) {
        const top = idx.map((i, j) => base[j] + (D.vals[sr.key]?.[i] ?? 0));
        if (idx.length > 1) {
          let up = '', dn = '';
          idx.forEach((i, j) => { up += `${j ? 'L' : 'M'}${sx(D.times[i]).toFixed(1)},${sy(top[j]).toFixed(1)}`; });
          for (let j = idx.length - 1; j >= 0; j--) dn += `L${sx(D.times[idx[j]]).toFixed(1)},${sy(base[j]).toFixed(1)}`;
          g += `<path d="${up}${dn}Z" style="fill:${sr.color};fill-opacity:.5"/><path d="${up}" style="fill:none;stroke:${sr.color};stroke-width:1.5"/>`;
        }
        top.forEach((v, j) => { base[j] = v; });
      }
    } else {
      const bw = Math.max(1.5, (pw * 1000 / windowMs) * 0.85);
      const key = series[0].key;
      for (const i of idx) {
        const v = D.vals[key][i] ?? 0;
        const ok = D.flags[i] !== false;
        const col = !ok ? 'var(--jammed)' : budget && v > budget.v ? 'var(--stuck)' : series[0].color;
        const y = sy(v);
        g += `<rect x="${(sx(D.times[i]) - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, MT + ph - y).toFixed(1)}" style="fill:${col}"/>`;
      }
    }
    if (budget) {
      const y = sy(budget.v).toFixed(1);
      g += `<line class="budget" x1="${ML}" x2="${W - MR}" y1="${y}" y2="${y}"/><text class="ax bl" x="${W - MR - 2}" y="${(+y - 4).toFixed(1)}" text-anchor="end">${budget.label}</text>`;
    }
    body.innerHTML = g;
    cross.setAttribute('y1', MT);
    cross.setAttribute('y2', MT + ph);
    onCross(crosshair.t);
  }

  function onCross(t) {
    if (t == null || !W || t < tEnd - windowMs || t > tEnd + 1000) {
      cross.style.display = 'none';
      tip.hidden = true;
      return;
    }
    const x = sx(t);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x);
    cross.style.display = '';
    const i = nearest(D.times, t);
    const tol = mode === 'bars' ? 1200 : 3500;
    tip.replaceChildren(h('div', { class: 'tip-t mono', text: fmtClock(t) }));
    if (i < 0 || Math.abs(D.times[i] - t) > tol) {
      tip.append(h('div', { class: 'tip-r', text: 'no sample' }));
    } else if (mode === 'bars') {
      const ok = D.flags[i] !== false;
      tip.append(h('div', { class: 'tip-r' }, h('span', { class: 'sw', style: `background:${ok ? series[0].color : 'var(--jammed)'}` }),
        h('span', { text: `${series[0].label}: ` }), h('b', { class: 'mono', text: fmt(D.vals[series[0].key][i]) }),
        h('span', { class: 'mono', text: ok ? '' : ' FAILED' })));
    } else {
      let tot = 0;
      for (const sr of [...series].reverse()) {
        const v = D.vals[sr.key]?.[i] ?? 0;
        tot += v;
        tip.append(h('div', { class: 'tip-r' }, h('span', { class: 'sw', style: `background:${sr.color}` }), h('span', { text: sr.label }), h('b', { class: 'mono', text: fmt(v) })));
      }
      if (series.length > 1) tip.append(h('div', { class: 'tip-r tot' }, h('span', { text: 'total' }), h('b', { class: 'mono', text: fmt(tot) })));
    }
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = (x + 12 + tw > W ? Math.max(0, x - 12 - tw) : x + 12) + 'px';
    tip.style.top = MT + 'px';
  }

  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const px = e.clientX - r.left;
    if (px < ML || px > W - MR) { crosshair.set(null); return; }
    crosshair.set(tEnd - windowMs + ((px - ML) / (W - ML - MR)) * windowMs);
  });
  svg.addEventListener('pointerleave', () => crosshair.set(null));
  crosshair.subscribe(onCross);

  watchSize(`chart:${name}`, host, (w, hh) => {
    W = w; H = hh;
    svg.setAttribute('width', w); svg.setAttribute('height', hh);
    svg.setAttribute('viewBox', `0 0 ${w} ${hh}`);
    draw();
  });

  return {
    setData(d, end) { D = d; tEnd = end; draw(); },
  };
}

export function sparkline(svg, ys, { color = 'var(--driving)', min = null, max = null } = {}) {
  const w = svg.clientWidth, hh = svg.clientHeight;
  const vals = ys.filter((v) => v != null && isFinite(v));
  if (!w || !hh || vals.length < 2) { svg.replaceChildren(); return; }
  let lo = min ?? Math.min(...vals), hi = max ?? Math.max(...vals);
  if (hi - lo < 1e-9) { hi = lo + 1; }
  const n = ys.length;
  let d = '', last = null;
  ys.forEach((v, i) => {
    if (v == null || !isFinite(v)) return;
    const x = (i / (n - 1)) * (w - 3) + 1;
    const y = hh - 3 - ((v - lo) / (hi - lo)) * (hh - 6);
    d += `${d ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    last = [x, y];
  });
  svg.setAttribute('viewBox', `0 0 ${w} ${hh}`);
  svg.innerHTML = `<path d="${d}L${last[0].toFixed(1)},${hh}L1,${hh}Z" style="fill:${color};fill-opacity:.16"/><path d="${d}" style="fill:none;stroke:${color};stroke-width:1.5"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.5" style="fill:${color}"/>`;
}
