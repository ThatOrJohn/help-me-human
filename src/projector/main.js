import { connectWorld } from '../lib/world.js';
import { rpc } from '../lib/supabase.js';
import { createMap } from './map.js';
import { avatarSVG } from '../lib/avatars.js';
import { sfx } from '../lib/sfx.js';
import { loadCity } from './city.js';
import { makeLayout } from './layout.js';
import { renderQR } from './qr.js';

const $ = (id) => document.getElementById(id);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const godKey = new URLSearchParams(location.search).get('god');
const ac = new AbortController();
const { signal } = ac;

/** Build an element; text is always set via textContent (never HTML). */
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// ---- state ----------------------------------------------------------------
let world = null;
let ready = false;       // false while the connect backlog is replaying
let map = null;
let lastTickAt = 0, pollingUntil = 0, subscribed = false;
const events = [];       // newest first
let tickerDirty = false, tickerLast = 0, newestId = 0;

const joinUrl = new URL('/play', location.origin).href;
$('join-url').textContent = joinUrl.replace(/^https?:\/\//, '');
try { $('qr').replaceChildren(renderQR(joinUrl, `QR code to join: ${joinUrl}`)); } catch (e) { console.warn('QR failed', e); }
const timeMode = ['day', 'dusk', 'night'].includes(new URLSearchParams(location.search).get('time')) ? new URLSearchParams(location.search).get('time') : null;

// ---- sound ------------------------------------------------------------------
let soundOn = false;
try { soundOn = localStorage.getItem('hmh.sound') === 'on'; } catch { /* storage blocked */ }
let unlocked = false;
function renderSound() {
  const b = $('sound'); b.setAttribute('aria-pressed', String(soundOn)); b.textContent = soundOn ? 'Sound on' : 'Sound off';
  $('sound-hint').hidden = !(soundOn && !unlocked);
}
function setSound(on) {
  soundOn = on;
  try { localStorage.setItem('hmh.sound', on ? 'on' : 'off'); } catch { /* ignore */ }
  if (on && !unlocked) { sfx.unlock(); unlocked = true; }
  renderSound();
}
$('sound').addEventListener('click', (e) => { e.stopPropagation(); setSound(!soundOn); }, { signal });
document.addEventListener('pointerdown', () => { if (soundOn && !unlocked) { sfx.unlock(); unlocked = true; renderSound(); } }, { signal });
renderSound();

// ---- sidebar ----------------------------------------------------------------
const lbRows = new Map(); // callsign -> li
function setNum(id, v) {
  const n = $(id), s = String(v);
  if (n.textContent === s) return;
  n.textContent = s;
  if (!reduced) { n.classList.remove('bump'); void n.offsetWidth; n.classList.add('bump'); }
}
function renderBoard(lb) {
  const seen = new Set();
  lb.forEach(([name, score, , av], i) => {
    seen.add(name);
    let li = lbRows.get(name);
    if (!li) {
      li = el('li'); li.append(el('span', 'rk mono'), el('span', 'av'), el('span', 'nm'), el('span', 'sc'));
      li.style.setProperty('--i', 8); // enter from below
      $('lb').append(li); lbRows.set(name, li);
      li.querySelector('.nm').textContent = name;
      requestAnimationFrame(() => requestAnimationFrame(() => li.style.setProperty('--i', li.dataset.i)));
    }
    li.dataset.i = i;
    if (li.dataset.av !== String(av)) {
      li.dataset.av = String(av);
      li.querySelector('.av').replaceChildren(avatarSVG(av, { size: 36, title: name }));
    }
    li.querySelector('.rk').textContent = String(i + 1);
    const sc = li.querySelector('.sc');
    if (sc.textContent !== String(score)) {
      if (sc.textContent) { li.classList.remove('up'); void li.offsetWidth; li.classList.add('up'); }
      sc.textContent = String(score);
    }
    if (li.isConnected && li.style.getPropertyValue('--i') !== '8') li.style.setProperty('--i', i);
  });
  for (const [name, li] of lbRows) if (!seen.has(name)) { li.remove(); lbRows.delete(name); }
}

function carName(ev) {
  if (ev.data?.car) return ev.data.car;
  const c = world?.static.cars.find(([id]) => id === ev.car);
  return c ? c[1] : 'A car';
}
function tickerLine(ev) {
  const d = ev.data ?? {}, who = (ev.who ?? 'Someone').toUpperCase(), car = carName(ev), where = d.where ?? 'downtown';
  const li = el('li');
  const span = (c, t) => el('span', c, t);
  if (ev.av != null) {
    const a = span('tav', ''); a.append(avatarSVG(ev.av, { size: 20, title: ev.who ?? '' })); li.append(a);
  }
  if (ev.kind === 'outcome') {
    li.className = d.effect;
    li.append(span('who', who), span(`fx-${d.effect}`,
      d.effect === 'fix' ? ` fixed ${car} at ${where}: "${d.title}" +${d.points}`
      : d.effect === 'cascade' ? ` caused a CASCADE at ${where}`
      : ` made ${car} worse at ${where}: "${d.title}"`));
  } else if (ev.kind === 'stuck') {
    li.className = 'stuck';
    li.append(span('fx-stuck', `${car} stuck at ${where}: ${d.title}`));
  } else if (ev.kind === 'timeout') { li.append(`A ticket timed out and went back on the queue`); }
  else if (ev.kind === 'join') { li.append(span('who', ev.who ?? 'Someone'), ' clocked in'); }
  else if (ev.kind === 'god_cascade') { li.className = 'cascade'; li.append(span('fx-cascade', `GOD triggered a cascade at ${where}`)); }
  else if (ev.kind === 'shift_change') { li.append(`Shift ${d.shift ?? ''} began: city reset`); }
  else li.append(ev.kind);
  return li;
}
function renderTicker() {
  tickerDirty = false; tickerLast = performance.now();
  const ol = $('ticker');
  ol.replaceChildren(...events.slice(0, 12).map((ev) => {
    const li = tickerLine(ev);
    if (ev.id === newestId && ready) li.classList.add('new');
    return li;
  }));
}
function pushEvent(ev) {
  events.push(ev); events.sort((a, b) => b.id - a.id); events.length = Math.min(events.length, 12);
  newestId = Math.max(newestId, ev.id);
  tickerDirty = true;
}

// ---- connection indicator ----------------------------------------------------
function renderConn() {
  const now = performance.now(), dot = $('dot'), txt = $('conn-text');
  let state = 'wait', label = 'CONNECTING';
  if (lastTickAt) {
    if (now - lastTickAt > 4000) { state = 'off'; label = 'OFFLINE'; }
    else if (now < pollingUntil || !subscribed) { state = 'poll'; label = 'POLLING'; }
    else { state = 'live'; label = 'LIVE'; }
  }
  dot.dataset.state = state; txt.textContent = label;
}

// ---- tick -------------------------------------------------------------------
let healthPct = 100, lastLabel = 0;
function onTick(snap) {
  lastTickAt = performance.now();
  if (!reduced) { const d = $('dot'); d.classList.remove('beat'); void d.offsetWidth; d.classList.add('beat'); }
  $('shift').textContent = snap.shift;
  const counts = [0, 0, 0, 0];
  for (const c of snap.c) counts[c[6]]++;
  setNum('n-stuck', counts[1]); setNum('n-jammed', counts[2]); setNum('n-driving', counts[0] + counts[3]);
  setNum('n-open', snap.q?.open ?? 0); setNum('n-assigned', snap.q?.assigned ?? 0); setNum('n-online', snap.on ?? 0);
  renderBoard(snap.lb ?? []);
  $('paused').hidden = !snap.paused;
  $('god-pause').textContent = snap.paused ? 'Resume' : 'Pause';
  map?.setJam(snap.j);
  const total = (world?.static.cols ?? 16) * (world?.static.rows ?? 11);
  const blocked = snap.j.filter(([, j]) => j >= 3).length;
  const cars = world ? world.carPositions(performance.now()) : [];
  const moving = cars.length ? cars.filter((c) => c.status === 'driving' || c.status === 'recovering').length / cars.length : 1;
  healthPct = Math.round((0.7 * moving + 0.3 * ((total - blocked) / total)) * 100);
  $('health-fill').style.transform = `scaleX(${healthPct / 100})`;
  $('health-pct').textContent = `${healthPct}%`;
  $('health-fill').parentElement.dataset.level = healthPct >= 80 ? 'ok' : healthPct >= 50 ? 'warn' : 'bad';
  $('gridlock').hidden = healthPct >= 50;
  if (performance.now() - lastLabel > 5000) {
    lastLabel = performance.now();
    $('map').setAttribute('aria-label', `3D map of downtown Austin. City health ${healthPct} percent. ${counts[1]} cars stuck, ${counts[2]} jammed, ${counts[0] + counts[3]} driving.`);
  }
}

// ---- events -----------------------------------------------------------------
let bannerTimer = 0;
function onEvent(ev) {
  pushEvent(ev);
  if (!ready || !map) return;
  const d = ev.data ?? {}, who = (ev.who ?? '').toUpperCase();
  if (ev.kind === 'outcome') {
    const text = d.effect === 'fix' ? `+${d.points} ${who}` : d.effect === 'worse' ? `${who}: WORSE` : 'CASCADE';
    if (ev.node != null) map.addEffect(d.effect, ev.node, { text });
    if (d.effect === 'cascade') { flashVignette(); cascadeBanner(d.where, ev.who); if (soundOn && unlocked) sfx.cascade(1); }
  } else if (ev.kind === 'stuck' && ev.node != null) map.addEffect('stuck', ev.node);
  else if (ev.kind === 'god_cascade' && ev.node != null) { map.addEffect('cascade', ev.node); flashVignette(); cascadeBanner(ev.data?.where, null); if (soundOn && unlocked) sfx.cascade(1.6); }
  else if (ev.kind === 'shift_change') {
    const b = $('banner'); b.textContent = 'SHIFT CHANGE — city reset'; b.hidden = false;
    b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { b.hidden = true; }, 4000);
  }
}
function cascadeBanner(where, who) {
  const stage = $('map').parentElement;
  stage.querySelector('.gridlock')?.remove();
  const b = document.createElement('div'); b.className = 'gridlock go'; b.setAttribute('aria-hidden', 'true');
  const t = document.createElement('b'); t.textContent = 'GRIDLOCK';
  const s = document.createElement('span'); s.textContent = [where, who ? `thanks, ${who}` : null].filter(Boolean).join(' · ');
  b.append(t, s); stage.append(b);
  setTimeout(() => b.remove(), 3400);
}

function flashVignette() {
  if (reduced) return;
  const v = $('vignette'); v.classList.remove('go'); void v.offsetWidth; v.classList.add('go');
}

// ---- boot -------------------------------------------------------------------
world = await connectWorld({
  onTick, onEvent,
  onStatus(s) {
    if (s === 'SUBSCRIBED') subscribed = true;
    else if (s === 'POLLING') pollingUntil = performance.now() + 4000;
    else { subscribed = false; }
  },
});
ready = true;
const canvas = $('map');
const city = await loadCity();
const layout = makeLayout(city);
map = createMap(canvas, { city, layout, labelsEl: $('labels'), streets: world.static.streets, reduced, timeMode });
map.setJam(world.snapshot.j, true);
renderTicker();

const ro = new ResizeObserver(() => map.resize());
ro.observe(canvas);

let raf = 0;
function loop(now) {
  map.frame(now, world.carPositions(now));
  renderConn();
  if (tickerDirty && now - tickerLast > 1500) renderTicker();
  raf = requestAnimationFrame(loop);
}
const start = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); };
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAnimationFrame(raf); else start(); }, { signal });
start();
addEventListener('pagehide', () => { ac.abort(); cancelAnimationFrame(raf); ro.disconnect(); world.stop(); map.dispose(); }, { once: true });

// ---- god mode -----------------------------------------------------------------
if (godKey) {
  const toggle = $('god-toggle'), panel = $('god'), toast = $('toast');
  toggle.hidden = false;
  if (panel.showPopover) panel.showPopover();
  let toastTimer = 0;
  const say = (msg, err) => {
    toast.textContent = msg; toast.hidden = false; err ? toast.setAttribute('data-err', '') : toast.removeAttribute('data-err');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
  };
  const god = async (action, arg = null) => {
    try {
      const r = await rpc('god', { p_key: godKey, p_action: action, p_arg: arg });
      say(`${action}: ${typeof r === 'string' ? r : JSON.stringify(r ?? 'ok')}`);
    } catch (e) { say(`${action} failed: ${e.message}`, true); }
  };
  panel.addEventListener('click', (e) => {
    const a = e.target.closest('button[data-god]')?.dataset.god;
    if (a) god(a);
  }, { signal });
  $('god-rate').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Number($('rate').value);
    if (Number.isFinite(v)) god('rate', v);
  }, { signal });
  canvas.addEventListener('click', (e) => {
    const h = map.hit(e.clientX, e.clientY, world.carPositions(performance.now()));
    if (h?.car != null) god('stuck', h.car);
    else if (h?.node != null) god('cascade', h.node);
  }, { signal });
}
