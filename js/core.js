'use strict';
// Shared state, the event bus and small helpers. Loaded first. No browser calls here: the bot tests run it in Node.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// Frame-rate independent easing: how far to move toward a target in dt at the given rate per second.
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);
const approach = (v, target, step) => (v < target ? Math.min(target, v + step) : Math.max(target, v - step));
// Shortest signed angle from a to b.
const angleTo = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU; return d; };

// Seeded random numbers, so the city and the bot tests come out the same every time.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const bus = {
  map: {},
  on(name, fn) { (this.map[name] = this.map[name] || []).push(fn); },
  emit(name, data) { const l = this.map[name]; if (l) for (const fn of l) fn(data || {}); },
};

const G = {
  state: 'menu',        // menu | free | countdown | event | results ; `paused` is separate
  paused: false,
  time: 0,              // simulated seconds
  timeScale: 1,         // slow motion, set by rules.js
  rnd: seeded(7),       // randomness that affects play
  cars: [],             // player and rivals
  traffic: [],          // active traffic cars
  player: null,
  event: null,          // the running event, see rules.js
  input: { steer: 0, throttle: 0, brake: 0, surge: false, slide: false, back: false },
  settings: {
    master: 0.8, music: 0.55, sfx: 0.9,
    camFx: 1,           // 0 to 1: shake, view widening and edge blur
    quality: 'medium', showFps: false,
  },
};
