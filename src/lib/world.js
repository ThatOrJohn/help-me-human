// Live world feed shared by every surface.
//
//   const world = await connectWorld({ onTick, onEvent, onStatus });
//   world.static          -> { cols, rows, streets[], cars: [[id, name]] }
//   world.snapshot        -> latest snapshot (see CONTRACT.md)
//   world.carPositions(t) -> [{ id, name, x, y, heading, status, node }]  (t = performance.now())
//   world.stop()
//
// Postgres broadcasts a snapshot every second on the public 'world' topic and pushes
// every event as it happens. If broadcasts stall (or nobody has marked the world as
// watched yet) we fall back to polling world_snapshot(), which also re-arms broadcasting.

import { supabase, rpc } from './supabase.js';

export const COLS = 16;
export const ROWS = 11;
export const STATUS = ['driving', 'stuck', 'jammed', 'recovering'];

export const nodeXY = (id) => ({ x: id % COLS, y: Math.floor(id / COLS) });

const EASE_MS = 400; // blend away the correction when a new tick disagrees with our extrapolation

export async function connectWorld({ onTick = () => {}, onEvent = () => {}, onStatus = () => {} } = {}) {
  const stat = await rpc('world_static');
  const names = new Map(stat.cars.map(([id, name]) => [id, name]));

  const cars = new Map();     // id -> { a, b, n, p, speed, status, t0, ox, oy, oAt }
  let snapshot = null;
  let lastTickAt = 0;
  let seenEvent = 0;

  function ingest(snap, t = performance.now()) {
    if (snapshot && snap.t < snapshot.t) return; // stale
    for (const [id, a, b, n, p, speed, s] of snap.c) {
      const prev = cars.get(id);
      const next = { a, b, n, p, speed, status: STATUS[s], t0: t, ox: 0, oy: 0, oAt: t };
      if (prev) {
        // keep the car where it is on screen, then ease toward the new truth
        const shown = position(prev, t);
        const truth = position(next, t);
        if (Math.hypot(shown.x - truth.x, shown.y - truth.y) < 1.5) {
          next.ox = shown.x - truth.x;
          next.oy = shown.y - truth.y;
        }
      }
      cars.set(id, next);
    }
    snapshot = snap;
    lastTickAt = t;
    onTick(snap);
  }

  function ingestEvent(ev) {
    if (ev.id <= seenEvent) return;
    seenEvent = ev.id;
    onEvent(ev);
  }

  // initial state + backlog
  const first = await rpc('world_snapshot');
  for (const ev of first.events ?? []) ingestEvent(ev);
  ingest(first);

  const channel = supabase
    .channel('world', { config: { private: false } })
    .on('broadcast', { event: 'tick' }, ({ payload }) => ingest(payload))
    .on('broadcast', { event: 'event' }, ({ payload }) => ingestEvent(payload))
    .subscribe((status) => onStatus(status));

  // heartbeat keeps the server broadcasting; fallback poll when broadcasts stall
  let stopped = false;
  const heartbeat = setInterval(async () => {
    const stale = performance.now() - lastTickAt > 2500;
    if (!stale && Math.random() > 0.15) return; // ~every 7s while healthy
    try {
      const snap = await rpc('world_snapshot');
      if (stopped) return;
      for (const ev of snap.events ?? []) ingestEvent(ev);
      ingest(snap);
      if (stale) onStatus('POLLING');
    } catch (e) {
      onStatus('ERROR', e);
    }
  }, 1000);

  return {
    static: stat,
    get snapshot() { return snapshot; },
    carPositions(t = performance.now()) {
      const out = [];
      for (const [id, c] of cars) {
        const pos = position(c, t);
        const k = Math.max(0, 1 - (t - c.oAt) / EASE_MS);
        out.push({ id, name: names.get(id), status: c.status, node: c.b,
                   x: pos.x + c.ox * k, y: pos.y + c.oy * k, heading: pos.heading });
      }
      return out;
    },
    stop() { stopped = true; clearInterval(heartbeat); supabase.removeChannel(channel); },
  };
}

// Extrapolate along a -> b -> n at `speed` legs/second while driving.
function position(c, t) {
  let p = c.p;
  if (c.status === 'driving') p += (c.speed * (t - c.t0)) / 1000;
  let from = c.a, to = c.b;
  if (p >= 1) {
    if (c.n >= 0) { from = c.b; to = c.n; p = Math.min(p - 1, 1); }
    else p = 1;
  }
  const A = nodeXY(from), B = nodeXY(to);
  return { x: A.x + (B.x - A.x) * p, y: A.y + (B.y - A.y) * p,
           heading: Math.atan2(B.y - A.y, B.x - A.x) };
}
