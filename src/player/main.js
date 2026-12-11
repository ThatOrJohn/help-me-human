import './player.css';
import { supabase, rpc } from '../lib/supabase.js';
import { connectWorld } from '../lib/world.js';
import { renderCamera } from './camera.js';
import { avatarSVG } from '../lib/avatars.js';
import { sfx } from '../lib/sfx.js';

// Audio needs a user gesture; every tap (Start shift, a choice) keeps it unlocked.
document.addEventListener('pointerdown', () => sfx.unlock(), { passive: true });

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
const announceEl = document.getElementById('announce');
const SEEN_KEY = 'hmh.seen';
const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => reducedQuery.matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Build an element. All text goes through textContent, never innerHTML. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}

const state = {
  mode: 'boot',            // boot | callsign | queue | ticket | outcome
  callsign: '', avatar: null, score: 0,
  world: null, worldStarting: false,
  queue: null, online: null,
  events: [],
  claiming: false,
  ac: null,                // AbortController for the current screen
  wakeLock: null,
};

let toastTimer;
function toast(msg, kind = '', ms = 2600) {
  toastEl.textContent = msg;
  toastEl.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.className = ''), ms);
}

/** Swap the single screen. Aborts the previous screen's listeners/timers. */
function screen(cls, children, after) {
  state.ac?.abort();
  const ac = (state.ac = new AbortController());
  const el = h('section', { class: `screen ${cls}` }, children);
  const apply = () => { if (ac.signal.aborted) return; app.replaceChildren(el); after?.(el, ac.signal); };
  if (document.startViewTransition && !reduced()) document.startViewTransition(apply);
  else apply();
  return ac.signal;
}

/* ---------- boot ---------- */
async function boot() {
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      const { error } = await supabase.auth.signInAnonymously();
      if (error) throw error;
    }
    applyIdentity(await rpc('join_shift'));
  } catch (e) { return fatal(e); }
  startWorld();
  acquireWakeLock();
  let seen = false;
  try { seen = !!localStorage.getItem(SEEN_KEY); } catch { /* storage blocked */ }
  if (seen) showQueue(); else showIdentity();
}

function applyIdentity(r) {
  state.callsign = r.callsign; state.avatar = r.avatar ?? null; state.score = r.score ?? 0;
}

function fatal(e) {
  screen('', [
    h('h1', { class: 'title', text: 'HELP ME HUMAN' }),
    h('p', { class: 'err', role: 'alert', text: e.message || String(e) }),
    h('button', { class: 'btn primary', type: 'button', text: 'Retry', on: { click: () => boot() } }),
  ]);
}

function showIdentity() {
  state.mode = 'identity';
  const avWrap = h('div', { class: 'id-av' });
  const nameEl = h('div', { class: 'id-name mono' });
  const err = h('div', { class: 'err', role: 'alert' });
  const paint = () => {
    avWrap.replaceChildren(avatarSVG(state.avatar, { size: 120, title: state.callsign }));
    nameEl.textContent = state.callsign;
  };
  const reroll = h('button', { class: 'btn', type: 'button', text: 'Reroll', style: 'text-align:center' });
  const go = h('button', { class: 'btn primary', type: 'button', text: 'Start shift' });
  screen('identity', [
    h('h1', { class: 'title', text: 'HELP ME HUMAN' }),
    h('p', { class: 'pitch', text: 'Robotaxis are stuck all over downtown Austin. They need a human.' }),
    h('div', { class: 'id-card', 'aria-live': 'polite' }, avWrap, h('div', { class: 'label', text: 'Your callsign' }), nameEl),
    err,
    h('div', { class: 'id-actions' }, reroll, go),
  ], (el, signal) => {
    paint();
    reroll.addEventListener('click', async () => {
      reroll.disabled = true; err.textContent = '';
      try {
        applyIdentity(await rpc('reroll_identity'));
        if (signal.aborted) return;
        avWrap.classList.remove('swap'); void avWrap.offsetWidth; avWrap.classList.add('swap');
        paint();
      } catch (e) { err.textContent = e.message || 'Network error, try again.'; }
      reroll.disabled = false;
    }, { signal });
    go.addEventListener('click', () => {
      try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* ignore */ }
      showQueue();
    }, { signal });
    go.focus();
  });
}

function playerHeader() {
  return h('div', { class: 'status player' },
    avatarSVG(state.avatar, { size: 24, title: state.callsign }),
    h('b', { class: 'pname', text: state.callsign }),
    h('span', { class: 'pscore', text: `· score ${state.score}` }));
}

/* ---------- world feed ---------- */
async function startWorld() {
  if (state.world || state.worldStarting) return;
  state.worldStarting = true;
  try {
    state.world = await connectWorld({
      onTick(s) { state.queue = s.q; state.online = s.on; updateQueueBits(); },
      onEvent(ev) {
        state.events = [...state.events, ev].slice(-3);
        updateQueueBits();
        if (ev.kind === 'stuck' && state.mode === 'queue') tryClaim();
      },
    });
    state.queue = state.world.snapshot?.q; state.online = state.world.snapshot?.on;
    updateQueueBits();
  } catch {
    toast('Live feed unavailable, retrying…', 'warn');
    setTimeout(startWorld, 4000);
  } finally { state.worldStarting = false; }
}

function evLine(ev) {
  const d = ev.data || {};
  switch (ev.kind) {
    case 'stuck': return `${d.car ?? 'Car'} stuck at ${d.where ?? '?'}`;
    case 'outcome': return `${ev.who ?? '?'}: ${d.effect === 'fix' ? 'unstuck' : d.effect === 'cascade' ? 'GRIDLOCK' : 'made it worse'} ${d.car ?? ''}`;
    case 'timeout': return `${ev.who ?? 'A human'} was too slow`;
    case 'join': return `${ev.who ?? '?'} joined the shift`;
    case 'god_cascade': return `Gridlock at ${d.where ?? '?'}`;
    case 'shift_change': return 'Shift change: city reset';
    default: return String(ev.kind);
  }
}

function updateQueueBits() {
  if (state.mode !== 'queue') return;
  const q = app.querySelector('#qc'), t = app.querySelector('#ticker');
  if (q) q.replaceChildren(h('b', { text: String(state.queue?.open ?? '–') }), ` stuck in queue · ${state.online ?? '–'} on shift`);
  if (t) t.replaceChildren(...state.events.slice().reverse().map((e) => h('div', { class: 'ev' },
    e.av != null ? avatarSVG(e.av, { size: 16, title: e.who ?? '' }) : null, h('span', { text: evLine(e) }))));
}

/* ---------- queue ---------- */
function showQueue() {
  state.mode = 'queue';
  screen('queue', [
    playerHeader(),
    h('div', { class: 'radar-wrap' }, h('div', {},
      h('div', { class: 'radar', 'aria-hidden': 'true' }),
      h('div', { class: 'wait', text: 'Waiting for a stuck car…' }),
      h('div', { class: 'qcount', id: 'qc' }))),
    h('div', { class: 'foot' },
      h('div', { class: 'ticker', id: 'ticker', 'aria-live': 'polite', 'aria-label': 'Recent events' }),
      newIdentityControl()),
  ], (el, signal) => {
    updateQueueBits();
    const iv = setInterval(tryClaim, 2000);
    signal.addEventListener('abort', () => clearInterval(iv));
    tryClaim();
  });
}

function newIdentityControl() {
  const box = h('div', { class: 'newid' });
  const show = () => {
    box.replaceChildren(h('button', { class: 'linkbtn', type: 'button', text: 'New identity', on: { click: confirm } }));
  };
  const confirm = () => {
    const msg = h('span', { class: 'newid-msg', text: "You'll keep your score. " });
    const yes = h('button', { class: 'linkbtn', type: 'button', text: 'Reroll' });
    const no = h('button', { class: 'linkbtn', type: 'button', text: 'Cancel', on: { click: show } });
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      try {
        applyIdentity(await rpc('reroll_identity'));
        if (state.mode === 'queue') showQueue();
      } catch { toast('Could not reroll, try again', 'bad'); show(); }
    });
    box.replaceChildren(msg, yes, no);
    yes.focus();
  };
  show();
  return box;
}

async function tryClaim() {
  if (state.mode !== 'queue' || state.claiming || document.hidden) return;
  state.claiming = true;
  try {
    const t = await rpc('claim_ticket');
    if (t && state.mode === 'queue') showTicket(t);
  } catch (e) {
    if (/join|not found|callsign/i.test(e.message)) { try { applyIdentity(await rpc('join_shift')); } catch { /* next poll */ } }
    else toast('Connection hiccup, retrying…', 'warn', 1800);
  } finally { state.claiming = false; }
}

// pause polling while hidden, resume (and claim immediately) when visible again
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { acquireWakeLock(); tryClaim(); }
});

async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || state.wakeLock || document.hidden || state.mode === 'boot') return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
  } catch { /* not allowed, ignore */ }
}

/* ---------- ticket ---------- */
function showTicket(t) {
  state.mode = 'ticket';
  const remainMs = Math.max(0, t.expires_in != null ? t.expires_in * 1000 : new Date(t.expires_at) - new Date(t.assigned_at));
  const deadline = performance.now() + remainMs;
  const ruled = t.choices.map((c) => !!c.ruled_out);

  const bar = h('i');
  const timer = h('div', { class: 'timer', role: 'timer', 'aria-label': 'Time left on ticket' }, bar);
  const cam = h('div', { class: 'cam', role: 'img', 'aria-label': `Camera view from ${t.car}` });
  const btns = t.choices.map((c, i) => h('button', { class: `btn${ruled[i] ? ' ruled' : ''}`, type: 'button', disabled: ruled[i], 'data-i': String(i) },
    c.label, ruled[i] ? h('small', { text: 'already tried' }) : null));
  const n = t.attempts;

  screen('ticket', [
    playerHeader(),
    h('div', { class: 'topbar' }, h('span', { class: 'car', text: t.car }), h('span', { class: 'where', text: '· ' + t.where })),
    timer,
    h('div', { class: 'ticket-card' }, cam,
      h('h2', { class: 'tk-title', text: t.title }),
      h('p', { class: 'tk-problem', text: t.problem }),
      n > 0 ? h('div', { class: 'tried', text: `${n} human${n === 1 ? '' : 's'} already tried. Don't make it worse.` }) : null),
    h('fieldset', { class: 'choices' }, h('legend', { class: 'sr-only', text: 'Choose an action' }), btns),
  ], (el, signal) => {
    try { renderCamera(cam, t); } catch (e) { console.error(e); }
    let done = false, raf;
    const stop = () => { done = true; cancelAnimationFrame(raf); };
    signal.addEventListener('abort', stop);
    const tick = () => {
      if (done) return;
      const left = deadline - performance.now();
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, left / Math.max(remainMs, 1)))})`;
      timer.className = 'timer' + (left < 4000 ? ' crit' : left < 8000 ? ' warn' : '');
      if (left <= 0) { stop(); toast('Too slow — ticket handed to another human', 'warn', 3200); showQueue(); return; }
      raf = requestAnimationFrame(tick);
    };
    tick();
    btns.forEach((b) => b.addEventListener('click', async () => {
      if (done) return;
      stop();
      btns.forEach((x) => (x.disabled = true));
      b.classList.add('picked');
      buzz(10);
      await submit(t, Number(b.dataset.i), () => {
        // invalid choice: let the player pick again
        if (signal.aborted) return;
        b.classList.remove('picked');
        btns.forEach((x, i) => (x.disabled = ruled[i] || i === Number(b.dataset.i)));
        done = false; tick();
      });
    }, { signal }));
  });
}

function buzz(p) { if (!reduced() && navigator.vibrate) navigator.vibrate(p); }

async function submit(t, choice, onInvalid) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await rpc('answer_ticket', { p_ticket: t.id, p_choice: choice });
      state.score = r.score ?? state.score;
      return showOutcome(r);
    } catch (e) {
      if (/invalid choice/i.test(e.message)) { toast('That option is not available', 'warn'); return onInvalid?.(); }
      if (/network|fetch|failed to|load failed/i.test(e.message) && !/expired|yours/i.test(e.message)) {
        toast('Network error, retrying…', 'bad'); await sleep(900); continue;
      }
      toast('Too slow — ticket handed to another human', 'warn', 3200);
      return showQueue();
    }
  }
  toast('Network trouble. Back to queue.', 'bad');
  showQueue();
}

/* ---------- outcome ---------- */
const STAMP = { fix: 'UNSTUCK', worse: 'WORSE', cascade: 'GRIDLOCK' };

function showOutcome(r) {
  state.mode = 'outcome';
  const effect = STAMP[r.effect] ? r.effect : 'worse';
  const pts = Number(r.points) || 0;
  const sign = pts < 0 ? '−' : '+';
  const ptsEl = h('div', { class: 'o-pts mono', text: `${sign}0` });
  announceEl.textContent = `${STAMP[effect]}. ${r.outcome ?? ''}${r.correct ? ` Right call: ${r.correct.label}.` : ''} ${sign}${Math.abs(pts)} points. Score ${r.score}.`;
  buzz(effect === 'cascade' ? [200, 80, 200] : effect === 'fix' ? [30] : [60]);
  if (effect === 'cascade') sfx.cascade(1);

  screen(`outcome ${effect}`, [
    h('div', { class: 'fx', 'aria-hidden': 'true' }),
    h('div', { class: 'stamp', text: STAMP[effect] }),
    h('div', { class: 'o-text', text: r.outcome ?? '' }),
    ...(r.correct ? [h('div', { class: 'o-correct' },
      h('span', { class: 'o-correct-k', text: 'Right call' }),
      h('strong', { text: r.correct.label ?? '' }),
      h('span', { text: r.correct.outcome ?? '' }))] : []),
    ptsEl,
    h('div', { class: 'o-score', text: `score ${r.score}` }),
    h('div', { class: 'o-hint', text: 'tap to continue' }),
  ], (el, signal) => {
    const abs = Math.abs(pts), t0 = performance.now(), dur = reduced() ? 1 : 700;
    const count = (now) => {
      if (signal.aborted) return;
      const k = Math.min(1, (now - t0) / dur);
      ptsEl.textContent = `${sign}${Math.round(abs * k)}`;
      if (k < 1) requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
    const timeout = setTimeout(leave, r.correct ? 7000 : 3500);
    signal.addEventListener('abort', () => clearTimeout(timeout));
    el.addEventListener('click', leave, { signal });
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') leave(); }, { signal });
    function leave() { if (!signal.aborted) showQueue(); }
  });
}

boot();
