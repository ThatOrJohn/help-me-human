// Synthesized sound effects (Web Audio, no files).
//
//   import { sfx } from '../lib/sfx.js';
//   sfx.unlock();          // call from a user gesture (click/tap) once; browsers block audio before that
//   sfx.cascade(1);        // gridlock: boom + crunch + a pile-up of car horns. intensity 0.5..2
//   sfx.enabled = false;   // mute
//
// Respects prefers-reduced-motion by shortening and softening (sound is not motion,
// but the cascade is deliberately startling).

let ctx = null;
let master = null;

function audio() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createDynamicsCompressor();
    master.threshold.value = -18;
    master.ratio.value = 6;
    const out = ctx.createGain();
    out.gain.value = 0.8;
    master.connect(out).connect(ctx.destination);
  }
  return ctx;
}

const gentle = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function noiseBuffer(c, seconds) {
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * seconds), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function env(c, node, t, attack, peak, decay) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  node.connect(g);
  return g;
}

function boom(c, t, level) {
  const o = c.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(140, t);
  o.frequency.exponentialRampToValueAtTime(38, t + 0.7);
  env(c, o, t, 0.01, 0.9 * level, 0.9).connect(master);
  o.start(t); o.stop(t + 1);
}

function crunch(c, t, level) {
  const n = c.createBufferSource();
  n.buffer = noiseBuffer(c, 0.5);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.7;
  n.connect(bp);
  env(c, bp, t, 0.005, 0.5 * level, 0.35).connect(master);
  n.start(t); n.stop(t + 0.5);
}

// A two-tone car horn (square waves through a lowpass), panned somewhere in the room.
function horn(c, t, dur, base, pan, level) {
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 2200;
  for (const f of [base, base * 1.26]) {
    const o = c.createOscillator();
    o.type = 'square';
    o.frequency.value = f;
    o.connect(lp);
    o.start(t); o.stop(t + dur + 0.05);
  }
  const g = env(c, lp, t, 0.02, 0.12 * level, dur);
  const p = c.createStereoPanner ? c.createStereoPanner() : null;
  if (p) { p.pan.value = pan; g.connect(p).connect(master); } else g.connect(master);
}

export const sfx = {
  enabled: true,

  /** Call from a click/tap handler. Returns true when audio is running. */
  unlock() {
    const c = audio();
    if (!c) return false;
    if (c.state === 'suspended') c.resume();
    return c.state !== 'closed';
  },

  get ready() { return !!ctx && ctx.state === 'running'; },

  cascade(intensity = 1) {
    const c = audio();
    if (!this.enabled || !c || c.state !== 'running') return;
    const k = Math.max(0.5, Math.min(2, intensity)) * (gentle() ? 0.5 : 1);
    const t = c.currentTime + 0.02;
    boom(c, t, k);
    crunch(c, t + 0.03, k);
    // the pile-up: horns join one after another, from all sides, and hold on
    const horns = Math.round((gentle() ? 4 : 9) * k);
    for (let i = 0; i < horns; i++) {
      const at = t + 0.15 + i * (0.09 + Math.random() * 0.12);
      const dur = 0.25 + Math.random() * (i > horns * 0.6 ? 0.9 : 0.4);
      horn(c, at, dur, 330 + Math.random() * 220, Math.random() * 1.6 - 0.8, k);
    }
  },
};
