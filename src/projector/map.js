// Canvas map renderer: static city layer, jam heat, cars, consequence effects.
import { makeLayout, CAP_Z } from './layout.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeOut = (p) => 1 - (1 - p) ** 3;

function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  const ramp = [1, 2, 3, 4, 5].map((i) => {
    const m = v(`--jam-${i}`).match(/[\d.]+/g).map(Number);
    return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 };
  });
  return {
    bg: v('--bg'), panel: v('--panel'), panel2: v('--panel-2'), line: v('--line'), road: v('--road'),
    roadMajor: v('--road-major'), block: v('--block'), water: v('--water'), text: v('--text'),
    muted: v('--muted'), faint: v('--faint'), driving: v('--driving'), stuck: v('--stuck'),
    jammed: v('--jammed'), recovering: v('--recovering'), fix: v('--fix'), worse: v('--worse'),
    cascade: v('--cascade'), mono: v('--mono'), font: v('--font'), ramp,
  };
}

export function createMap(canvas, { cols, rows, streets, reduced }) {
  const ctx = canvas.getContext('2d');
  const stat = document.createElement('canvas');
  const sctx = stat.getContext('2d');
  let C = readColors();
  let L = makeLayout(canvas.clientWidth || 1, canvas.clientHeight || 1, cols, rows);
  let dpr = 1;
  const jamNow = new Float32Array(cols * rows);
  const jamTarget = new Float32Array(cols * rows);
  const fx = [];
  const recoverAt = new Map(); // car id -> start ms of green burst
  const lastStatus = new Map();
  let shakeUntil = 0, shakeAmp = 0;
  let lastFrame = performance.now();

  const nodePoint = (id) => L.project(id % cols, Math.floor(id / cols));

  function drawStatic() {
    const { W, H, cell, s, x0, project } = L;
    stat.width = Math.round(W * dpr); stat.height = Math.round(H * dpr);
    const g = sctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
    const yN = project(0, rows - 1).y, yS = project(0, 0).y;
    const left = x0 - 0.25 * cell, right = project(cols - 1, 0).x + 0.25 * cell;
    const cityTop = yN - 0.3 * cell, cityBot = yS + 0.3 * cell;
    // city blocks
    g.fillStyle = C.block; g.fillRect(left, cityTop, right - left, cityBot - cityTop);
    // lake
    g.fillStyle = C.water; g.fillRect(0, cityBot, W, H - cityBot);
    g.strokeStyle = C.line; g.globalAlpha = 0.35; g.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      const y = cityBot + (i + 1) * ((H - cityBot) / 7);
      g.beginPath();
      for (let x = 0; x <= W; x += 12) { const yy = y + Math.sin(x / 38 + i) * 2.5; x ? g.lineTo(x, yy) : g.moveTo(x, yy); }
      g.stroke();
    }
    g.globalAlpha = 1;
    g.fillStyle = C.faint; g.font = `${11 * s}px ${C.mono}`; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.letterSpacing = `${6 * s}px`;
    g.fillText('LADY BIRD LAKE', left + 10 * s, cityBot + (H - cityBot) * 0.5);
    g.letterSpacing = '0px';
    // streets
    const dashed = [];
    for (const st of streets) {
      g.lineCap = 'butt';
      g.lineWidth = (st.major ? 0.13 : 0.07) * cell;
      g.strokeStyle = st.major ? C.roadMajor : C.road;
      g.beginPath();
      if (st.axis === 'x') { const x = project(st.idx, 0).x; g.moveTo(x, cityTop); g.lineTo(x, cityBot); }
      else { const y = project(0, st.idx).y; g.moveTo(left, y); g.lineTo(right, y); }
      g.stroke();
      if (st.major) dashed.push(st);
    }
    g.setLineDash([6 * s, 8 * s]); g.lineWidth = 1; g.strokeStyle = C.faint; g.globalAlpha = 0.5;
    for (const st of dashed) {
      g.beginPath();
      if (st.axis === 'x') { const x = project(st.idx, 0).x; g.moveTo(x, cityTop); g.lineTo(x, cityBot); }
      else { const y = project(0, st.idx).y; g.moveTo(left, y); g.lineTo(right, y); }
      g.stroke();
    }
    g.setLineDash([]); g.globalAlpha = 1;
    // Congress Ave bridge (col 8) across the lake
    const bx = project(8, 0).x, bw = 0.2 * cell;
    g.fillStyle = C.roadMajor; g.fillRect(bx - bw / 2, cityBot - 1, bw, H - cityBot + 1);
    g.strokeStyle = C.faint; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(bx - bw / 2, cityBot); g.lineTo(bx - bw / 2, H); g.moveTo(bx + bw / 2, cityBot); g.lineTo(bx + bw / 2, H); g.stroke();
    g.fillStyle = C.faint; g.font = `${9 * s}px ${C.mono}`; g.textAlign = 'left';
    g.fillText('CONGRESS AVE BRIDGE', bx + bw / 2 + 8 * s, cityBot + (H - cityBot) * 0.5 + 18 * s);
    // Capitol grounds + dome
    const cx = bx, gTop = yN - CAP_Z * cell + 4, gBot = yN - 0.65 * cell, gw = 2.8 * cell;
    g.fillStyle = C.panel; g.strokeStyle = C.line; g.lineWidth = 1;
    g.beginPath(); g.roundRect(cx - gw / 2, gTop, gw, gBot - gTop, 8 * s); g.fill(); g.stroke();
    g.fillStyle = C.roadMajor; g.fillRect(cx - bw / 2, gTop, bw, gBot - gTop); // Congress through grounds
    const u = (gBot - gTop) / 100;
    g.fillStyle = C.panel2; g.strokeStyle = C.faint; g.lineWidth = 1.2;
    g.beginPath(); g.rect(cx - 30 * u, gBot - 28 * u, 60 * u, 24 * u); g.fill(); g.stroke(); // building
    g.beginPath(); g.rect(cx - 9 * u, gBot - 44 * u, 18 * u, 16 * u); g.fill(); g.stroke(); // drum
    g.beginPath(); g.arc(cx, gBot - 44 * u, 11 * u, Math.PI, TAU); g.fill(); g.stroke(); // dome
    g.beginPath(); g.moveTo(cx, gBot - 55 * u); g.lineTo(cx, gBot - 66 * u); g.stroke(); // lantern/statue
    g.fillStyle = C.faint; g.font = `${8.5 * s}px ${C.mono}`; g.textAlign = 'left';
    g.fillText('TEXAS STATE', cx + 36 * u * 1.1, gBot - 20 * u); g.fillText('CAPITOL', cx + 36 * u * 1.1, gBot - 8 * u);
    // labels
    g.textBaseline = 'middle';
    const fit = (txt, maxW, base) => { g.font = `${base}px ${C.mono}`; const w = g.measureText(txt).width; if (w > maxW) g.font = `${Math.max(7, base * maxW / w)}px ${C.mono}`; };
    for (const st of streets) {
      g.fillStyle = st.major ? C.muted : C.faint;
      if (st.axis === 'x') {
        g.textAlign = 'center'; fit(st.name, cell - 6 * s, 10.5 * s);
        g.fillText(st.name, project(st.idx, 0).x, yN - 0.5 * cell);
      } else {
        g.textAlign = 'right'; fit(st.name, left - 10 * s - 6, 10.5 * s);
        g.fillText(st.name, left - 8 * s, project(0, st.idx).y);
      }
    }
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    L = makeLayout(W, H, cols, rows);
    drawStatic();
  }
  function refreshStatic() { C = readColors(); drawStatic(); }

  // ---- effects -------------------------------------------------------------
  function ring(x, y, r, color, width, t0, dur, delay = 0) { fx.push({ k: 'ring', x, y, r, color, width, t0: t0 + delay, dur }); }
  function addEffect(kind, nodeId, o = {}) {
    const now = performance.now();
    const gx = nodeId % cols, gy = Math.floor(nodeId / cols);
    const p = nodePoint(nodeId), cell = L.cell;
    if (kind === 'fix') {
      ring(p.x, p.y, cell * 1.3, C.fix, 4, now, 1200);
      ring(p.x, p.y, cell * 0.8, C.fix, 2, now, 900, 150);
      fx.push({ k: 'flash', x: p.x, y: p.y, r: cell * 0.7, color: C.fix, t0: now, dur: 700 });
      if (o.text) fx.push({ k: 'text', x: p.x, y: p.y, text: o.text, color: C.fix, size: 17, t0: now, dur: 2200 });
    } else if (kind === 'worse') {
      fx.push({ k: 'flash', x: p.x, y: p.y, r: cell * 0.9, color: C.worse, t0: now, dur: 650 });
      ring(p.x, p.y, cell * 0.9, C.worse, 4, now, 700);
      ring(p.x, p.y, cell * 0.55, C.worse, 2, now, 500, 120);
      if (!reduced) { shakeUntil = now + 450; shakeAmp = 6; }
      if (o.text) fx.push({ k: 'text', x: p.x, y: p.y, text: o.text, color: C.worse, size: 16, t0: now, dur: 2200 });
    } else if (kind === 'cascade') {
      fx.push({ k: 'flash', x: p.x, y: p.y, r: cell * 1.6, color: C.cascade, t0: now, dur: 900 });
      ring(p.x, p.y, cell * 2.6, C.cascade, 7, now, 1100);
      ring(p.x, p.y, cell * 1.8, C.cascade, 4, now, 900, 120);
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const d = Math.hypot(dx, dy), nx = gx + dx, ny = gy + dy;
        if (!d || d > 3.2 || nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const q = L.project(nx, ny), delay = reduced ? 0 : d * 230;
        ring(q.x, q.y, cell * (1.1 - d * 0.18), C.cascade, 3, now, 700, delay);
        fx.push({ k: 'flash', x: q.x, y: q.y, r: cell * 0.7, color: C.cascade, t0: now + delay, dur: 600 });
      }
      if (!reduced) { shakeUntil = now + 600; shakeAmp = 9; }
      fx.push({ k: 'text', x: p.x, y: p.y, text: o.text || 'CASCADE', color: C.cascade, size: 22, t0: now, dur: 2400 });
    } else if (kind === 'stuck') {
      ring(p.x, p.y, cell * 0.9, C.stuck, 3, now, 1000);
      ring(p.x, p.y, cell * 0.9, C.stuck, 2, now, 1000, 350);
      fx.push({ k: 'text', x: p.x, y: p.y, text: '!', color: C.stuck, size: 24, t0: now, dur: 1400 });
    }
  }

  function drawFx(g, now) {
    for (let i = fx.length - 1; i >= 0; i--) {
      const e = fx[i], p = (now - e.t0) / e.dur;
      if (p >= 1) { fx.splice(i, 1); continue; }
      if (p < 0) continue;
      if (e.k === 'ring') {
        const rp = reduced ? 0.6 : easeOut(p);
        g.globalAlpha = (1 - p) * (reduced ? 0.8 : 1);
        g.strokeStyle = e.color; g.lineWidth = e.width * (1 - p * 0.6);
        g.beginPath(); g.arc(e.x, e.y, Math.max(1, e.r * rp), 0, TAU); g.stroke();
      } else if (e.k === 'flash') {
        g.globalAlpha = (1 - p) * 0.55;
        const gr = g.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r);
        gr.addColorStop(0, e.color); gr.addColorStop(1, 'transparent');
        g.fillStyle = gr; g.beginPath(); g.arc(e.x, e.y, e.r, 0, TAU); g.fill();
      } else if (e.k === 'text') {
        const rise = reduced ? 0 : easeOut(p) * L.cell * 0.9;
        g.globalAlpha = p < 0.7 ? 1 : 1 - (p - 0.7) / 0.3;
        g.font = `700 ${e.size * L.s}px ${C.mono}`; g.textAlign = 'center'; g.textBaseline = 'middle';
        const w = g.measureText(e.text).width / 2 + 6;
        const x = clamp(e.x, w, L.W - w), y = e.y - L.cell * 0.4 - rise;
        g.lineWidth = 4; g.strokeStyle = C.bg; g.lineJoin = 'round'; g.strokeText(e.text, x, y);
        g.fillStyle = e.color; g.fillText(e.text, x, y);
      }
    }
    g.globalAlpha = 1;
  }

  // ---- heat + cars ---------------------------------------------------------
  function rampColor(l, pulse) {
    const R = C.ramp, i = Math.min(4, Math.floor(l)), f = l - i;
    const a = i === 0 ? { ...R[0], a: 0 } : R[i - 1], b = R[Math.min(4, i)];
    const lerp = (k) => a[k] + (b[k] - a[k]) * f;
    return `rgba(${lerp('r') | 0},${lerp('g') | 0},${lerp('b') | 0},${lerp('a') * pulse})`;
  }
  function drawHeat(g, dt, now) {
    for (let id = 0; id < jamNow.length; id++) {
      jamNow[id] += (jamTarget[id] - jamNow[id]) * Math.min(1, dt * 2.5);
      const l = jamNow[id];
      if (l < 0.03) continue;
      const p = nodePoint(id), r = L.cell * (0.45 + 0.1 * l);
      const pulse = l >= 3 && !reduced ? 0.85 + 0.15 * Math.sin(now / 350 + id) : 1;
      const gr = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      gr.addColorStop(0, rampColor(Math.min(5, l), pulse)); gr.addColorStop(1, rampColor(Math.min(5, l), 0));
      g.fillStyle = gr; g.beginPath(); g.arc(p.x, p.y, r, 0, TAU); g.fill();
    }
  }

  function drawCar(g, car, now) {
    const p = L.project(car.x, car.y);
    const len = clamp(L.cell * 0.3, 11, 30), wid = len * 0.5;
    const st = car.status;
    if (st === 'recovering') {
      if (lastStatus.get(car.id) !== 'recovering') recoverAt.set(car.id, now);
      const rp = (now - (recoverAt.get(car.id) ?? now)) / 2000;
      if (rp < 1) {
        g.globalAlpha = 1 - rp; g.strokeStyle = C.recovering; g.lineWidth = 3 * (1 - rp) + 1;
        g.beginPath(); g.arc(p.x, p.y, len * 0.6 + (reduced ? 0.8 : easeOut(rp)) * L.cell * 0.8, 0, TAU); g.stroke(); g.globalAlpha = 1;
      }
    }
    lastStatus.set(car.id, st);
    if (st === 'stuck') {
      const ph = reduced ? 0.5 : (now % 1200) / 1200;
      g.globalAlpha = 1 - ph; g.strokeStyle = C.stuck; g.lineWidth = 2.5;
      g.beginPath(); g.arc(p.x, p.y, len * 0.7 + ph * len * 1.3, 0, TAU); g.stroke(); g.globalAlpha = 1;
    }
    g.save(); g.translate(p.x, p.y); g.rotate(-car.heading);
    g.fillStyle = C[st] ?? C.driving;
    if (st === 'jammed') g.globalAlpha = 0.5;
    g.beginPath(); g.roundRect(-len / 2, -wid / 2, len, wid, wid / 2); g.fill();
    g.globalAlpha = 1; g.lineWidth = 1; g.strokeStyle = C.bg; g.stroke();
    if (st === 'jammed') { g.fillStyle = C.jammed; g.fillRect(len / 2 - 3, -wid / 2 - 3, 3.5, wid + 6); }
    g.restore();
    if (st === 'stuck') {
      const bx = p.x + len * 0.55, by = p.y - len * 0.65, br = clamp(L.cell * 0.09, 6, 9);
      g.fillStyle = C.stuck; g.beginPath(); g.arc(bx, by, br, 0, TAU); g.fill();
      g.fillStyle = C.bg; g.font = `700 ${br * 1.5}px ${C.mono}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('!', bx, by + 0.5);
      g.fillStyle = C.stuck; g.font = `${10.5 * L.s}px ${C.mono}`; g.textAlign = 'center';
      g.fillText(car.name ?? '', p.x, p.y + wid + 11 * L.s);
    }
  }

  function frame(now, cars) {
    const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, L.W, L.H);
    ctx.save();
    if (now < shakeUntil) {
      const k = (shakeUntil - now) / 450 * shakeAmp;
      ctx.translate((Math.random() - 0.5) * k, (Math.random() - 0.5) * k);
    }
    ctx.drawImage(stat, 0, 0, L.W, L.H);
    drawHeat(ctx, dt, now);
    const order = cars.slice().sort((a, b) => (a.status === 'stuck') - (b.status === 'stuck'));
    for (const c of order) drawCar(ctx, c, now);
    drawFx(ctx, now);
    ctx.restore();
  }

  return {
    resize, refreshStatic, frame, addEffect, nodePoint,
    setJam(list) { jamTarget.fill(0); for (const [id, j] of list) jamTarget[id] = j; },
    get layout() { return L; },
    hit(cx, cy, cars) { // client coords -> {car} | {node}
      const r = canvas.getBoundingClientRect(), x = cx - r.left, y = cy - r.top;
      let best = null, bd = L.cell * 0.4;
      for (const c of cars) { const p = L.project(c.x, c.y), d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = { car: c.id }; } }
      if (best) return best;
      let bn = null; bd = L.cell * 0.5;
      for (let id = 0; id < cols * rows; id++) { const p = nodePoint(id), d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; bn = { node: id }; } }
      return bn;
    },
  };
}
