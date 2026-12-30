'use strict';
// All sound: engines, crashes, tyres, Surge and an original score. Nothing is recorded: short sounds are computed into buffers
// once, a few per frame after the first click, and engines run as live oscillators.
// Sound.make(ctx) builds the whole graph on any audio context, live or offline.

const Sound = (() => {
  const rand = (a, b) => a + Math.random() * (b - a), noise = () => Math.random() * 2 - 1, pick = a => a[Math.random() * a.length | 0];
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);

  // ---- engines -------------------------------------------------------------------------------------------------
  // fire: strength of each cylinder's pulse over one engine cycle. lag: how late every second bank arrives, as a share of the cycle.
  // soft and hard: harmonic (in firing orders) where the tone starts to roll off, off and on the throttle.
  // pipe: exhaust resonances [Hz, dB]. whine: a turbo that spools, or gears that follow the revs.
  const ENGINES = {
    hatch: { fire: [1, 0.84, 0.95, 0.78], lag: 0, idle: 950, red: 8200, soft: 1.3, hard: 5, pipe: [[430, 6], [2100, 7]], top: 7200, drive: 2.4, vol: 0.95, whine: 'turbo' },
    coupe: { fire: [1, 0.97, 1, 0.96, 1, 0.98], lag: 0, idle: 850, red: 7600, soft: 1.1, hard: 3, pipe: [[330, 5], [1250, 5]], top: 5600, drive: 1.6, vol: 1, whine: 'turbo' },
    muscle: { fire: [1, 0.45, 1, 1, 0.5, 1, 0.42, 0.5], lag: 0.035, idle: 700, red: 5900, soft: 0.9, hard: 3, pipe: [[150, 6], [620, 6]], top: 4200, drive: 2.6, vol: 0.98, whine: 'gear' },
    pickup: { fire: [1, 0.5, 0.95, 1, 0.42, 0.95, 0.5, 0.42], lag: 0.045, idle: 600, red: 4700, soft: 0.8, hard: 2.4, pipe: [[115, 7], [480, 6]], top: 3200, drive: 2.8, vol: 0.92, whine: 'turbo' },
    wedge: { fire: [1, 0.8, 1, 0.8, 1, 0.8, 1, 0.8], lag: 0.012, idle: 1150, red: 8900, soft: 1.2, hard: 4, pipe: [[900, 6], [2700, 6]], top: 8200, drive: 1.9, vol: 0.95, whine: 'gear' },
    saloon: { fire: [1, 0.94, 0.98, 0.95, 1, 0.93, 0.97, 0.95], lag: 0.008, idle: 720, red: 6900, soft: 0.9, hard: 2.8, pipe: [[190, 6], [900, 5]], top: 4800, drive: 1.9, vol: 0.98, whine: 'turbo' },
    estate: { fire: [1, 0.7, 0.96, 1, 0.68], lag: 0.02, idle: 820, red: 7400, soft: 1.1, hard: 3.6, pipe: [[260, 6], [1500, 6]], top: 5800, drive: 2.2, vol: 0.97, whine: 'turbo' },
    roadster: { fire: [1, 0.92, 0.97, 0.9], lag: 0.01, idle: 980, red: 8400, soft: 1.2, hard: 4.4, pipe: [[520, 6], [1900, 6]], top: 7000, drive: 1.7, vol: 0.94, whine: 'gear' },
    suv: { fire: [1, 0.55, 0.97, 1, 0.5, 0.97, 0.52, 0.5], lag: 0.04, idle: 620, red: 5400, soft: 0.8, hard: 2.6, pipe: [[130, 7], [540, 6]], top: 3600, drive: 2.5, vol: 0.95, whine: 'turbo' },
    gt: { fire: [1, 0.95, 0.99, 0.96, 1, 0.94, 0.98, 0.95, 1, 0.94, 0.98, 0.96], lag: 0.006, idle: 780, red: 7800, soft: 1, hard: 3.2, pipe: [[380, 5], [1600, 6]], top: 7200, drive: 1.5, vol: 0.96, whine: 'gear' },
    hyper: { fire: [1, 0.9, 1, 0.9, 1, 0.9, 1, 0.9, 1, 0.9], lag: 0.01, idle: 1200, red: 9400, soft: 1.3, hard: 4.2, pipe: [[1000, 6], [3000, 6]], top: 8800, drive: 1.8, vol: 0.95, whine: 'gear' },
    everyday: { fire: [1, 0.95, 1, 0.93], lag: 0, idle: 800, red: 5200, soft: 1, hard: 1.8, top: 2600 },
    diesel: { fire: [1, 0.85, 0.95, 0.9, 1, 0.8], lag: 0, idle: 520, red: 2600, soft: 1.4, hard: 3, top: 1900 },
  };
  // Additive tone for one engine cycle: every pulse adds its own set of harmonics, so an uneven firing order gives the uneven beat.
  function engineWave(ctx, e, knee, rough) {
    const n = 384, re = new Float32Array(n), im = new Float32Array(n), cyl = e.fire.length, rnd = seeded(cyl * 31 + 5);
    const amp = e.fire.map(a => a * (1 + (rnd() - 0.5) * rough));
    for (let k = 1; k < n; k++) {
      const roll = 1 / (1 + Math.pow(k / (knee * cyl), 1.8));
      for (let i = 0; i < cyl; i++) { const a = TAU * k * (i / cyl + (i % 2) * e.lag); re[k] += amp[i] * roll * Math.cos(a); im[k] += amp[i] * roll * Math.sin(a); }
    }
    return ctx.createPeriodicWave(re, im);
  }

  // ---- score ---------------------------------------------------------------------------------------------------
  // Sections are eight bars of sixteen steps. Tunes are 'note:steps', r is a rest. Patterns: x hit, X accent, g ghost, - hold.
  // Bass digits: 0 root, 3 third, 5 fifth, 6 sixth, b flat seventh, 8 octave.
  const DRUMS = {
    rock: { k: 'x.....x.x.......', s: '....X..g....X..g', h: 'X.x.X.x.X.x.X.x.' },
    push: { k: 'x...x.x.x.x.x...', s: '....X.......X..g', h: 'X.x.X.x.X.x.X.x.' },
    half: { k: 'x.....x.........', s: '........X.....g.', h: 'X...x...X...x...' },
    boogie: { k: 'x.....x.x.....g.', s: '....X.g.....X.g.', h: 'X.g.X.x.X.g.X.x.' },
  };
  const SONGS = [
    { // Long Light: a shuffle with organ out in front. Free driving starts here.
      bpm: 132, swing: true, scale: [69, 71, 73, 76, 78], form: 'GVGCVCBC',
      G: { ch: 'A7 A7 D A7 A7 G D A7', dr: 'boogie', ba: '0-0-3-5-6-b-6-5-', gt: '..X...X...X.x.X.', org: '..X...X...X...X.', br: '......X-......XX', lead: 'g',
        mel: 'r:4 C5:2 C#5:2 E5:4 r:4 r:4 G5:2 E5:2 C#5:2 A4:2 r:4 r:4 A4:2 C5:2 D5:4 F#5:4 E5:8 r:8 r:4 C5:2 C#5:2 E5:4 A5:4 G5:6 D5:2 B4:8 A4:4 D5:4 F#5:4 D5:4 E5:2 C#5:2 A4:8 r:4' },
      V: { ch: 'A G D A A G D E', dr: 'boogie', ba: '0-0-5-0-3-5-6-5-', gt: 'x.x.X...x.x.X.x.', org: 'X-------------..', br: '............X-..', lead: 'o',
        mel: 'E5:6 C#5:2 A4:4 C#5:4 D5:6 B4:2 G4:8 F#4:4 A4:4 D5:4 F#5:4 E5:12 r:4 A5:6 E5:2 C#5:4 E5:4 G5:6 D5:2 B4:4 D5:4 F#5:4 E5:2 D5:2 F#5:4 A5:4 G#5:8 E5:8' },
      C: { ch: 'F#m D A E F#m D G E', dr: 'push', ba: '0-0-0-5-8-8-5-3-', gt: 'X-----X-X---X-x.', org: 'X---------------', br: 'X-....X-........', lead: 'g',
        mel: 'A5:6 F#5:2 C#5:4 F#5:4 A5:4 B5:4 A5:4 F#5:4 E5:6 C#5:2 A4:4 C#5:4 B4:12 C#5:2 D5:2 C#5:4 F#5:4 A5:4 C#6:4 B5:6 A5:2 F#5:8 G5:4 B5:4 D6:4 B5:4 B5:4 G#5:4 E5:8' },
      B: { ch: 'Bm Bm D D F F G E', dr: 'half', ba: '0-----0-5---8---', gt: 'X---------------', org: 'X---------------', br: 'X-------........', lead: 'o',
        mel: 'D5:8 F#5:8 B5:12 A5:4 A5:8 F#5:8 D5:16 C5:8 F5:8 A5:12 G5:4 B5:8 D6:8 E5:4 G#5:4 B5:4 D6:4' },
    },
    { // Hard Shoulder: straight, riff-led and in a hurry. Events start here.
      bpm: 146, swing: false, scale: [64, 67, 69, 71, 74], form: 'RVCRVCBC',
      R: { ch: 'Em Em Em Em Em Em Em A', dr: 'rock', org: 'X-........X-....', br: '............X.X.', lead: '-',
        riff: 'E2:2 E2:2 G2:2 E2:2 A2:2 E2:2 A#2:2 A2:2 E2:2 E2:2 G2:2 E2:2 D3:2 B2:2 A2:2 G2:2 E2:2 E2:2 G2:2 E2:2 A2:2 E2:2 A#2:2 A2:2 G2:2 A2:4 D3:2 E3:6 r:2 E2:2 E2:2 G2:2 E2:2 A2:2 E2:2 A#2:2 A2:2 E2:2 E2:2 G2:2 E2:2 D3:2 B2:2 A2:2 G2:2 E2:2 E2:2 G2:2 E2:2 A2:2 E2:2 A#2:2 A2:2 A2:6 C#3:2 D3:2 E3:6',
        mel: 'r:16 r:16 r:16 r:16 B4:4 D5:2 B4:2 E5:8 D5:4 B4:2 A4:2 B4:8 B4:4 D5:2 B4:2 E5:4 G5:4 A5:6 G5:2 E5:8' },
      V: { ch: 'Em Em C D Em Em G A', dr: 'rock', ba: '0-0-0-0-0-0-5-8-', gt: 'x-x-X---x-x-X-x-', org: 'X-------------..', br: '..............X.', lead: 'g',
        mel: 'r:2 B4:2 D5:2 E5:4 D5:2 B4:4 A4:2 B4:6 r:8 r:2 G4:2 A4:2 C5:4 B4:2 A4:2 G4:2 A4:4 F#4:4 D4:6 r:2 r:2 B4:2 D5:2 E5:4 D5:2 E5:4 G5:4 E5:2 D5:2 B4:6 r:2 D5:4 B4:4 G4:4 B4:4 C#5:6 A4:2 E5:8' },
      C: { ch: 'G D Em C G D C B7', dr: 'push', ba: '0-0-8-0-0-0-5-6-', gt: 'X-----X---X-X-x-', org: 'X---------------', br: 'X-....X-........', lead: 'g',
        mel: 'D5:6 B4:2 G5:6 F#5:2 F#5:4 E5:2 D5:6 A4:4 G5:6 F#5:2 E5:4 D5:4 E5:10 r:2 D5:2 E5:2 G5:6 A5:2 B5:6 A5:2 A5:4 F#5:4 D5:4 E5:2 F#5:2 G5:6 E5:2 C5:4 E5:4 D#5:8 F#5:4 B5:4' },
      B: { ch: 'Am Am C C D D B7 B7', dr: 'half', ba: '0-------0---5-8-', gt: 'X-------x-x-X---', org: 'X---------------', br: 'X-----------....', lead: 'o',
        mel: 'C5:8 E5:8 A5:12 G5:4 G5:8 E5:8 C5:12 D5:4 F#5:8 A5:8 D5:12 E5:4 D#5:4 F#5:4 A5:4 B5:4 B5:16' },
    },
  ];
  const QUALITY = { '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10] }, PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const pc = s => PC[s[0]] + (s[1] === '#' ? 1 : 0);
  // Tune text to a table: step -> [midi, length].
  function tune(text) {
    const out = [];
    let at = 0;
    for (const tok of (text || '').split(' ')) if (tok) {
      const [n, len] = tok.split(':');
      if (n !== 'r') out[at] = [pc(n) + 12 * (+n.slice(-1) + 1), +len];
      at += +len;
    }
    if (at && at !== 128) throw new Error('tune is ' + at + ' steps, not 128');
    return out;
  }
  for (const s of SONGS) for (const k of new Set(s.form)) {
    const p = s[k];
    p.mel = tune(p.mel); p.riff = p.riff && tune(p.riff);
    p.ch = p.ch.split(' ').map(c => { const m = /^([A-G]#?)(.*)$/.exec(c); return { root: pc(m[1]), notes: QUALITY[m[2]] }; });
  }
  const held = (pat, s) => { let n = 1; while (pat[s + n] === '-') n++; return n; };

  // ---- one-shot recipes ------------------------------------------------------------------------------------------
  // Each returns samples; bake() brings them to a common peak, so a gain means the same thing for every sound.
  function recipes(sr) {
    const fill = (dur, f) => { const d = new Float32Array(dur * sr | 0); for (let i = 0; i < d.length; i++) d[i] = f(i / sr, i); return d; };
    const lp = fc => { const a = 1 - Math.exp(-TAU * fc / sr); let y = 0; return x => (y += a * (x - y)); };
    // One struck mode: a two-pole resonator that decays by 60 dB in t60 seconds.
    const ring = (f, t60) => { const r = Math.pow(0.001, 1 / (t60 * sr)), w = TAU * f / sr, a = 2 * r * Math.cos(w), b = r * r, g = Math.sin(w); let y1 = 0, y2 = 0; return x => { const y = a * y1 - b * y2 + x * g; y2 = y1; y1 = y; return y; }; };
    const bank = (freqs, t60) => { const l = freqs.map(f => ring(f, t60 * Math.pow(freqs[0] / f, 0.5))); return x => { let s = 0; for (const r of l) s += r(x); return s; }; };
    // Band-pass whose centre can move every sample.
    const sweep = q => { let l = 0, b = 0; return (x, f) => { const k = 2 * Math.sin(Math.PI * Math.min(f, sr / 7) / sr); l += k * b; b += k * (x - l - q * b); return b; }; };
    // Overlaps the end with the start so a loop has no seam.
    const loop = (dur, f) => { const x = 0.25, d = fill(dur + x, f), n = dur * sr | 0, m = x * sr | 0; for (let i = 0; i < m; i++) { const t = i / m; d[i] = d[i] * Math.sqrt(t) + d[n + i] * Math.sqrt(1 - t); } return d.subarray(0, n); };
    const sin = (f, t) => Math.sin(TAU * f * t);
    const hits = (times, dur, make) => { const d = new Float32Array(dur * sr | 0); for (const t0 of times) { const f = make(t0), o = t0 * sr | 0; for (let i = 0; i + o < d.length; i++) d[i + o] += f(i / sr); } return d; };
    const times = (n, spread, first = 0) => Array.from({ length: n }, () => first - Math.log(1 - Math.random() * 0.97) * spread);
    // Plucked string. The true pitch comes back with the samples, so the player can correct for whole-sample lengths.
    function pluck(f, dur, bright, decay, drive) {
      const n = Math.max(2, Math.round(sr / f - 0.5)), line = new Float32Array(n), soft = lp(bright), k = Math.pow(0.001, 1 / (decay * f));
      const nose = Math.max(1, n * 0.17 | 0), raw = Float32Array.from({ length: n }, () => soft(noise()));
      for (let i = 0; i < n; i++) line[i] = raw[i] - raw[(i + nose) % n];
      let p = 0, prev = 0, top = 0;
      for (const v of line) top = Math.max(top, Math.abs(v));
      const d = fill(dur, () => { const y = line[p] / top; line[p] = k * 0.5 * (line[p] + prev); prev = y * top; p = (p + 1) % n; return drive ? Math.tanh(y * drive) : y; });
      d.base = sr / (n + 0.5);
      return d;
    }
    const R = {
      // crashes
      thump: () => { let p = 0; const c = lp(900); return fill(0.65, t => { p += TAU * (36 + 100 * Math.exp(-t * 24)) / sr; return Math.tanh(2.4 * Math.sin(p) * Math.exp(-t * 6.5) + 2 * c(noise()) * Math.exp(-t * 70)); }); },
      crunch: () => { const b = bank([rand(160, 260), rand(380, 560), rand(800, 1100), rand(1500, 2300)], 0.07), l = lp(3200); return fill(0.8, t => { const e = Math.exp(-t * 6.5), hit = Math.random() < 700 * e / sr ? noise() * 9 : 0; return Math.tanh(2.2 * (b(hit * (0.4 + e)) + l(noise()) * (Math.exp(-t * 16) + 0.12 * e))); }); },
      clang: () => { const f = rand(190, 380), b = bank([1, 1.47, 2.09, 2.56, 3.14, 4.21, 5.43, 6.8].map(m => f * m * rand(0.96, 1.05)), 1.3), knocks = times(4, 0.03); return fill(1.5, t => { let x = 0; for (const k of knocks) if (t > k) x += Math.exp((k - t) * 500); return b(x * noise()); }); },
      glass: () => hits(times(34, 0.13), 1, t0 => { const f = rand(2600, 9000), a = rand(0.2, 1) * Math.exp(-t0 * 2), d = rand(25, 110); return t => a * sin(f, t) * Math.exp(-t * d); }),
      scrape: () => { const b = bank([rand(600, 760), 1180, 1930, 3150, 4400], 0.018), g = lp(14); return loop(2, () => { const grab = Math.max(0, 0.25 + 40 * g(noise()) * 0.6); return Math.tanh(b(noise() * grab) * 0.8 + (Math.random() < 60 / sr ? noise() * 0.5 : 0)); }); },
      panel: () => { const b = bank([110, 187, 290, 455], 0.16), l = lp(1500); return fill(0.4, t => b(l(noise()) * Math.exp(-t * 80) * 6)); },
      splash: () => { const b = sweep(0.9); return fill(1.6, t => b(noise(), 3200 * Math.exp(-t * 2) + 350) * Math.min(1, t * 25) * Math.exp(-t * 2.6)); },
      boom: () => { let p = 0; const r = lp(150); return fill(3.2, t => { p += TAU * (27 + 38 * Math.exp(-t * 1.6)) / sr; return Math.tanh(2.6 * Math.sin(p) * Math.min(1, t * 60) * Math.exp(-t * 1.15) + 5 * r(noise()) * Math.exp(-t * 1.5)); }); },
      rush: () => { const b = sweep(0.7); return fill(0.75, t => b(noise(), 250 + 5200 * Math.pow(t / 0.6, 2.4)) * Math.pow(Math.min(1, t / 0.55), 2.2) * (t > 0.55 ? Math.exp((0.55 - t) * 22) : 1)); },
      // things to smash
      splinter: () => { const cr = times(22, 0.07), b = bank([410, 760, 1240, 2100], 0.03); return fill(0.7, t => { let x = 0; for (const k of cr) if (t > k && t < k + 0.012) x += noise() * Math.exp((k - t) * 300); return Math.tanh(3 * b(x) + 0.4 * noise() * Math.exp(-t * 40)); }); },
      clatter: () => hits([0, rand(0.09, 0.13), rand(0.19, 0.24), rand(0.29, 0.34), rand(0.37, 0.42), rand(0.44, 0.5)], 0.9, t0 => { const f = rand(480, 640), g = Math.exp(-t0 * 3.4); return t => g * (sin(f, t) * 0.8 + sin(f * 1.83, t) * 0.6 + sin(f * 3.4, t) * 0.4 + noise() * Math.exp(-t * 200)) * Math.exp(-t * 26); }),
      pop: () => { let p = 0; return fill(0.12, t => { p += TAU * (420 + 1700 * Math.exp(-t * 90)) / sr; return Math.sin(p) * Math.exp(-t * 45) + noise() * Math.exp(-t * 130); }); },
      zap: () => { let p = 0, on = 0; return fill(0.55, (t, i) => { if (i % 260 === 0) on = Math.random() < 0.55 ? rand(0.3, 1) : 0; p += TAU * (900 + 6200 * Math.exp(-t * 9)) / sr; return on * noise() * Math.exp(-t * 9) + 0.35 * Math.sin(p) * Math.exp(-t * 7); }); },
      gate: () => { const b = bank([146, 337, 610, 905, 1490], 0.5), links = times(26, 0.16, 0.02); return fill(1, t => { let x = Math.exp(-t * 500) * 3; for (const k of links) if (t > k) x += 0.5 * Math.exp((k - t) * 900); return b(x * noise()); }); },
      // car
      crackle: () => { const b = bank([95, 210, 480], 0.05), l = lp(2600); return fill(0.14, t => Math.tanh(5 * b(noise() * Math.exp(-t * 170)) + 1.5 * l(noise()) * Math.exp(-t * 60))); },
      shift: () => { const b = bank([240, 610, 1350], 0.05); return fill(0.12, t => b(noise() * Math.exp(-t * 260))); },
      valve: () => { const b = sweep(0.5); return fill(0.45, t => b(noise(), 5200 * Math.exp(-t * 3.5)) * Math.min(1, t * 120) * Math.exp(-t * 9) * (1 + 0.5 * sin(31, t))); },
      ground: () => { let p = 0; const l = lp(420), sp = ring(310, 0.09); return fill(0.55, t => { p += TAU * (46 + 60 * Math.exp(-t * 30)) / sr; const again = Math.max(0, t - 0.13); return Math.tanh(2 * Math.sin(p) * Math.exp(-t * 10) + 3 * l(noise()) * Math.exp(-t * 24) + (again > 0 ? 1.4 * sp(noise() * Math.exp(-again * 40)) : 0)); }); },
      skid: () => { const drift = [lp(3), lp(4), lp(5)], b = [ring(690, 0.03), ring(935, 0.03), ring(1420, 0.02)], h = lp(1800); return loop(2, () => { const x = noise(); let s = 0; for (let i = 0; i < 3; i++) s += b[i](x) * (0.5 + 30 * drift[i](noise())); return s * 2 + 0.25 * (x - h(x)); }); },
      whoosh: () => { const b = sweep(0.8); return fill(0.6, t => b(noise(), t < 0.2 ? 1500 - 500 * t : 700 + 700 * Math.exp((0.2 - t) * 16)) * (t < 0.2 ? Math.pow(t / 0.2, 2.5) : Math.exp((0.2 - t) * 9))); },
      horn: () => fill(1.3, t => Math.tanh([1, 2, 3, 4, 5, 6].reduce((s, k) => s + (sin(415 * k, t) + sin(523 * k, t)) / k * 0.6, 0)) * Math.min(1, t * 60) * Math.min(1, (1.3 - t) * 16)),
      airhorn: () => fill(1.5, t => Math.tanh([1, 2, 3, 4, 5, 6, 7, 8].reduce((s, k) => s + (sin(185 * k, t) + sin(233 * k, t) + sin(277 * k, t)) / k * 0.5, 0)) * Math.min(1, t * 25) * Math.min(1, (1.5 - t) * 14)),
      // surge
      ignite: () => { let p = 0; const b = sweep(0.7); return fill(1, t => { p += TAU * (45 + 130 * Math.exp(-t * 14)) / sr; return Math.tanh(2 * Math.sin(p) * Math.exp(-t * 7) + 2 * b(noise(), 400 + 3800 * Math.exp(-t * 5)) * Math.min(1, t * 200) * Math.exp(-t * 4)); }); },
      roar: () => { const a = lp(700), b = lp(700), f = lp(26), r = ring(240, 0.02); return loop(2.5, () => { const x = noise(); return Math.tanh((b(a(x)) * 4 + r(x)) * (0.8 + 9 * f(noise()))); }); },
      // Shepard-Risset glissando: octave-spaced voices rise one octave per loop while the outer ones fade, so it climbs for ever.
      rise: () => {
        const T = 4, n = T * sr | 0, d = new Float32Array(n), V = 6, f0 = 55, up = Math.pow(2, 1 / n);
        const cycle = Float32Array.from({ length: 4096 }, (_, i) => { const p = TAU * i / 4096, s = Math.sin(p); return s + 0.5 * Math.sin(2 * p + s) + 0.25 * Math.sin(3 * p); });
        let p = 0;     // in cycles. Each voice picks up exactly where the one below it ends, which is what hides the seam
        for (let v = 0; v < V; v++) {
          let step = f0 * Math.pow(2, v) / sr, w = 0;
          for (let i = 0; i < n; i++) { if (i % 32 === 0) w = Math.sin(Math.PI * (v + i / n) / V); d[i] += w * w * cycle[(p % 1) * 4096 | 0]; p += step; step *= up; }
        }
        return d;
      },
      tail: () => { const b = sweep(0.8); return fill(0.9, t => b(noise(), 2600 * Math.exp(-t * 5) + 180) * Math.exp(-t * 4.5)); },
      // interface: `base` is the pitch the buffer holds
      tick: () => { const d = fill(0.3, t => (sin(660, t) * Math.exp(-t * 20) + 0.28 * sin(2640, t) * Math.exp(-t * 55) + 0.1 * noise() * Math.exp(-t * 400)) * Math.min(1, t * 900)); d.base = 660; return d; },
      bell: () => { const d = fill(1.4, t => (sin(660, t) * Math.exp(-t * 4) + 0.4 * sin(1320, t) * Math.exp(-t * 6) + 0.3 * sin(1822, t) * Math.exp(-t * 9) + 0.14 * sin(3564, t) * Math.exp(-t * 14)) * Math.min(1, t * 500)); d.base = 660; return d; },
      // drums
      kick: () => { let p = 0; const l = lp(2500); return fill(0.34, t => { p += TAU * (48 + 150 * Math.exp(-t * 42)) / sr; return Math.tanh(1.9 * Math.sin(p) * Math.exp(-t * 11) + 0.9 * l(noise()) * Math.exp(-t * 190)); }); },
      snare: () => { const l = lp(1500); return fill(0.3, t => { const x = noise(); return Math.tanh(1.3 * (sin(188, t) + 0.6 * sin(331, t)) * Math.exp(-t * 26) + 1.5 * (x - 0.6 * l(x)) * Math.exp(-t * 17)); }); },
      stick: () => { const b = bank([820, 1740, 2600], 0.03); return fill(0.09, t => b(noise() * Math.exp(-t * 500))); },
      hat: () => { const l = lp(7500); return fill(0.07, t => { const x = noise(); return (x - l(x)) * Math.exp(-t * 70); }); },
      open: () => { const l = lp(6500); return fill(0.4, t => { const x = noise(); return (x - l(x)) * Math.exp(-t * 11); }); },
      crash: () => { const l = lp(4200), b = bank([3170, 4230, 5310, 7040], 0.7); return fill(1.7, t => { const x = noise(); return ((x - l(x)) + 0.3 * b(x)) * Math.exp(-t * 3); }); },
      tom: () => { let p = 0; return fill(0.4, t => { p += TAU * (92 + 60 * Math.exp(-t * 22)) / sr; return Math.tanh(1.7 * Math.sin(p) * Math.exp(-t * 10) + 0.4 * noise() * Math.exp(-t * 90)); }); },
      shake: () => { const l = lp(6000); return fill(0.09, t => { const x = noise(); return (x - l(x) + 0.4 * sin(7300, t)) * Math.min(1, t * 90) * Math.exp(-t * 55); }); },
    };
    // Pitched instruments, sampled every few semitones and stretched in between.
    const drawbars = [[0.5, 0.7], [1, 1], [1.5, 0.45], [2, 0.6], [3, 0.35], [4, 0.28], [6, 0.12]];
    const tuned = {
      bass: { from: 28, to: 52, by: 4, make: f => { const l = lp(1100), d = pluck(f, 1.5, 1300, 2.2, 1.3), out = d.map((x, i) => l(x) + 0.45 * sin(d.base, i / sr) * Math.exp(-1.6 * i / sr)); out.base = d.base; return out; } },
      string: { from: 40, to: 88, by: 6, make: f => pluck(f, 2.6, 6000, 4.5, 0) },
      mute: { from: 40, to: 58, by: 6, make: f => { const d = pluck(f, 0.22, 2200, 0.3, 0); return d; } },
      organ: { from: 54, to: 90, by: 9, make: f => { const d = fill(2.4, t => { const spin = 0.0011 * sin(6.3, t), u = t + spin * 0.12; let s = 0; for (const [m, a] of drawbars) s += a * sin(f * m, u); return s * (1 + 0.14 * sin(6.3, t)) * Math.min(1, t * 160) + 0.5 * noise() * Math.exp(-t * 260); }); d.base = f; return d; } },
      brass: { from: 50, to: 86, by: 6, make: f => { const a = lp(1), ph = [0, 0.3, 0.7]; let y1 = 0, y2 = 0; const d = fill(1.5, t => { let s = 0; for (let i = 0; i < 3; i++) { ph[i] = (ph[i] + f * (1 + (i - 1) * 0.0035) * (1 - 0.03 * Math.exp(-t * 45)) / sr) % 1; s += ph[i] * 2 - 1; } const k = 1 - Math.exp(-TAU * (300 + 3000 * (1 - Math.exp(-t * 32)) * (0.45 + 0.55 * Math.exp(-t * 4))) / sr); y1 += k * (s - y1); y2 += k * (y1 - y2); return (y2 - a(y2)) * Math.min(1, t * 70); }); d.base = f; return d; } },
    };
    for (const k in tuned) for (let m = tuned[k].from; m <= tuned[k].to; m += tuned[k].by) R[k + m] = () => tuned[k].make(hz(m));
    return { R, tuned };
  }
  const TAKES = { thump: 2, crunch: 4, clang: 4, glass: 3, splinter: 2, clatter: 3, crackle: 3 };   // sounds that repeat a lot get several versions
  const LOUD = 0.9;

  // ==== the graph =================================================================================================
  function make(ctx) {
    const sr = ctx.sampleRate, { R, tuned } = recipes(sr), bufs = {}, count = { fixed: 0, shots: 0, notes: 0, nodes: 0, peak: 0 };
    const node = (kind, set, into) => {
      const n = ctx['create' + kind](); count.nodes++;
      for (const k in set) if (n[k] instanceof AudioParam) n[k].value = set[k]; else n[k] = set[k];
      if (into) n.connect(into);
      return n;
    };
    const gain = (v, into) => node('Gain', { gain: v }, into);
    const filter = (type, f, q, into, db) => node('BiquadFilter', { type, frequency: f, Q: q, gain: db || 0 }, into);
    // Glide a parameter. Repeats of the same target are skipped, so steady values cost nothing.
    const to = (p, v, tau) => { v = v || 0; if (p.aim !== undefined && Math.abs(p.aim - v) <= Math.abs(v) * 0.002) return; p.aim = v; p.setTargetAtTime(v, ctx.currentTime, tau); };

    function bake(key) {
      const d = R[key.split('/')[0]](), b = ctx.createBuffer(1, d.length, sr), loops = /^(scrape|skid|roar|rise)/.test(key);
      let top = 0;
      for (const v of d) top = Math.max(top, Math.abs(v));
      const tail = Math.min(d.length, 0.006 * sr | 0);
      for (let i = 0; i < d.length; i++) d[i] *= LOUD / top * (loops ? 1 : Math.min(1, (d.length - i) / tail));
      b.copyToChannel(d, 0);
      b.base = d.base;
      for (const [name, s] of waiting) if (name === key) s.buffer = b;
      return (bufs[key] = b);
    }
    const buf = key => bufs[key] || bake(key);
    const queue = [];
    for (const k of ['skid', 'scrape', 'roar', 'rise', ...Object.keys(R)]) for (let i = 0; i < (TAKES[k] || 1); i++) queue.push(TAKES[k] ? k + '/' + i : k);
    const take = k => (TAKES[k] ? k + '/' + (Math.random() * TAKES[k] | 0) : k);

    // ---- mix bus: everything -> limiter -> soft ceiling -> master volume
    const master = gain(0, ctx.destination);
    const ceiling = node('WaveShaper', {}, master);   // folds anything the limiter lets through, so the output cannot reach full scale
    ceiling.curve = Float32Array.from({ length: 2049 }, (_, i) => { const v = (i / 1024 - 1) * 2, a = Math.abs(v); return Math.sign(v) * (a < 0.6 ? a : 0.6 + 0.35 * Math.tanh((a - 0.6) / 0.35)); });
    const trim = gain(0.46, ceiling);                 // half for the curve's range of 2, the rest takes back the limiter's make-up gain
    const pre = node('DynamicsCompressor', { threshold: -5, knee: 5, ratio: 14, attack: 0.002, release: 0.16 }, trim);
    const sfx = gain(0, pre), clear = gain(1, sfx);   // `clear` skips the slow-motion filter: interface, scrap and boom
    const worldLP = filter('lowpass', 20000, 0.5, sfx), world = gain(0, worldLP);
    const shots = gain(1, world), motor = gain(0.76, world);
    const musicVol = gain(0, pre), musicLP = filter('lowpass', 18000, 0.5, musicVol), music = gain(1, musicLP), songGain = gain(1, music);
    const room = node('Convolver', {}, pre);
    {
      const n = 0.9 * sr | 0, ir = ctx.createBuffer(2, n, sr);
      for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); let y = 0; for (let i = 0; i < n; i++) { y += 0.35 * (noise() - y); d[i] = y * Math.exp(-i / sr * 6.5); } }
      room.buffer = ir;
    }
    shots.connect(gain(0.22, room)); songGain.connect(gain(0.12, room));

    // ---- one-shots
    // o: { gain, rate, pos, pan, delay, bus, dur (fade out after), min (quietest worth playing) }
    const place = { gain: 1, pan: 0, dist: 0 };
    function locate(pos) {   // distance fade and left/right around the player's car
      place.gain = 1; place.pan = 0; place.dist = 0;
      const p = G.player;
      if (!pos || !p) return place;
      const dx = pos.x - p.pos.x, dz = pos.z - p.pos.z, d = place.dist = Math.hypot(dx, dz);
      place.gain = 1 / (1 + Math.pow(d / 20, 1.7));
      place.pan = clamp((dz * Math.sin(p.yaw) - dx * Math.cos(p.yaw)) / Math.max(d, 5), -1, 1) * 0.8;
      return place;
    }
    let pitch = 1;   // drops in slow motion and drags every sound in the world down with it
    function shot(name, o = {}) {
      const at = locate(o.pos), v = (o.gain === undefined ? 0.5 : o.gain) * at.gain;
      if (v < 0.006 || count.shots > 44 || (count.shots > 26 && v < 0.12)) return null;   // a pile-up asks for far more than anyone can hear
      const t = ctx.currentTime + (o.delay || 0), bus = o.bus || shots, b = buf(take(name));
      const pn = node('StereoPanner', { pan: o.pan === undefined ? at.pan : o.pan }, bus), g = gain(v, pn), s = node('BufferSource', { buffer: b }, g);
      s.playbackRate.value = (o.rate || 1) * (bus === shots ? pitch : 1);
      if (o.dur) { s.loop = true; g.gain.setValueAtTime(v, t); g.gain.setTargetAtTime(0, t + o.dur * 0.5, o.dur * 0.16); }
      count.shots++; count.peak = Math.max(count.peak, count.nodes);
      s.onended = () => { s.disconnect(); g.disconnect(); pn.disconnect(); count.shots--; count.nodes -= 3; };
      s.start(t);
      if (o.dur) s.stop(t + o.dur * 1.4);
      return s;
    }
    // A pitched interface sound.
    const chime = (name, midi, v, delay, bus) => shot(name, { gain: v, rate: hz(midi) / buf(name).base, delay, bus: bus || clear });
    // A held note on a sampled instrument.
    function note(inst, midi, t, dur, v, bus) {
      const k = tuned[inst], m = clamp(k.from + Math.round((midi - k.from) / k.by) * k.by, k.from, k.to), b = buf(inst + m), g = gain(v, bus), s = node('BufferSource', { buffer: b }, g);
      s.playbackRate.value = hz(midi) / b.base;
      g.gain.setTargetAtTime(0, t + dur, 0.035);
      const sing = bus === lead && dur > 0.3;
      if (sing) vibrato.connect(s.detune);
      count.notes++; count.peak = Math.max(count.peak, count.nodes);
      s.onended = () => { if (sing) vibrato.disconnect(s.detune); s.disconnect(); g.disconnect(); count.notes--; count.nodes -= 2; };
      s.start(t); s.stop(t + dur + 0.2);
    }
    function hit(name, t, v, rate) {
      const g = gain(v, drums), s = node('BufferSource', { buffer: buf(name) }, g);
      s.playbackRate.value = (rate || 1) * rand(0.985, 1.015);
      count.notes++;
      s.onended = () => { s.disconnect(); g.disconnect(); count.notes--; count.nodes -= 2; };
      s.start(t);
    }

    // ---- sources that never stop
    const forever = (b, into, rate) => { const s = node('BufferSource', { buffer: b, loop: true }, into); s.playbackRate.value = rate || 1; s.start(0, Math.random() * b.duration); return s; };
    const hiss = ctx.createBuffer(2, sr * 3, sr);
    for (let c = 0; c < 2; c++) { const d = hiss.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = noise() * 0.5; }
    const wobbleBuf = ctx.createBuffer(1, sr * 4, sr);   // slow random drift: no two engine cycles are alike
    { const d = wobbleBuf.getChannelData(0); let y = 0; for (let i = 0; i < d.length; i++) { y += 0.0022 * (noise() - y); d[i] = clamp(y * 32, -1, 1); } }

    // ---- player's engine: two additive tones (off and on throttle) and pulsed breath -> drive -> exhaust pipe -> level
    const waves = {};
    const wave = (shape, on) => waves[shape + on] || (waves[shape + on] = engineWave(ctx, ENGINES[shape], ENGINES[shape][on ? 'hard' : 'soft'], on ? 0.06 : 0.55));
    const eng = {};
    {
      eng.level = gain(0, motor); eng.cut = gain(1, eng.level);
      eng.top = filter('lowpass', 2000, 0.6, eng.cut);
      eng.pipe2 = filter('peaking', 1500, 1.4, eng.top, 5); eng.pipe1 = filter('peaking', 300, 1.1, eng.pipe2, 5);
      eng.low = filter('highpass', 38, 0.7, eng.pipe1);
      eng.shape = node('WaveShaper', {}, eng.low);
      eng.shape.curve = Float32Array.from({ length: 1025 }, (_, i) => { const v = (i / 512 - 1) * 3; return (Math.tanh(v + 0.25) - Math.tanh(0.25)) * 0.8; });
      eng.drive = gain(0.3, eng.shape);
      eng.offG = gain(1, eng.drive); eng.onG = gain(0, eng.drive);
      eng.off = node('Oscillator', {}, eng.offG); eng.on = node('Oscillator', {}, eng.onG);
      eng.breath = gain(0, eng.pipe1); eng.puff = gain(0.2, eng.breath.gain); eng.on.connect(eng.puff);
      forever(hiss, filter('bandpass', 1300, 0.5, eng.breath));
      const drift = gain(14, null); drift.connect(eng.off.detune); drift.connect(eng.on.detune);
      forever(wobbleBuf, drift);
      eng.off.start(); eng.on.start();
      eng.whine = node('Oscillator', { type: 'triangle' }, eng.whineG = gain(0, motor)); eng.whine.start();
    }
    function fit(shape) {   // give the engine graph the voice of another car
      const e = ENGINES[shape];
      eng.shapeId = shape; eng.spec = e;
      eng.off.setPeriodicWave(wave(shape, 0)); eng.on.setPeriodicWave(wave(shape, 1));
      eng.pipe1.frequency.value = e.pipe[0][0]; eng.pipe1.gain.value = e.pipe[0][1]; eng.pipe2.frequency.value = e.pipe[1][0]; eng.pipe2.gain.value = e.pipe[1][1];
    }
    fit('coupe');

    // ---- road, air and tyres
    const air = {};
    for (const [k, type, f, q] of [['road', 'lowpass', 170, 0.8], ['wind', 'bandpass', 620, 0.45], ['wet', 'highpass', 3600, 0.5], ['wall', 'bandpass', 1500, 0.7]]) {
      const pn = k === 'wall' ? node('StereoPanner', {}, motor) : null;
      air[k] = { g: gain(0, pn || motor), pan: pn }; air[k].f = filter(type, f, q, air[k].g);
    }
    { const s = forever(hiss, air.road.f); for (const k of ['wind', 'wet', 'wall']) s.connect(air[k].f); }
    // A loop starts empty and gets its samples when they are ready, so the first click does not stall on them.
    const loops = {}, waiting = [];
    const loopVoice = (k, name, bus) => { const g = gain(0, bus), s = node('BufferSource', { loop: true }, g); s.start(); loops[k] = { g, s }; waiting.push([name, s]); };
    loopVoice('skid', 'skid', motor); loopVoice('brake', 'scrape', motor); loopVoice('scrape', 'scrape', world);
    loopVoice('roar', 'roar', motor); loopVoice('rise', 'rise', motor);

    // ---- other cars
    const voices = Array.from({ length: 5 }, () => {
      const pan = node('StereoPanner', {}, motor), g = gain(0, pan), f = filter('lowpass', 1200, 0.7, g), o = node('Oscillator', {}, f);
      o.start();
      return { pan, g, f, o, car: null, free: 0 };
    });
    const near = new Array(5).fill(null), nearD = new Float32Array(5);
    const voiceOf = c => (c.spec && ENGINES[c.spec.shape] ? c.spec.shape : c.spec && c.spec.mass > 4000 ? 'diesel' : 'everyday');
    const heavy = c => !!(c.spec && c.spec.mass > 2000 && c.kind === 'traffic');

    // ---- the band
    const drums = gain(0.5, songGain), bassBus = gain(0.42, songGain);
    const organ = gain(0.25, songGain), brass = gain(0.32, songGain), clean = gain(1, songGain);
    const grit = k => Float32Array.from({ length: 1025 }, (_, i) => { const v = i / 512 - 1; return Math.tanh(v * k + 0.15) - Math.tanh(0.15); });
    // Rhythm guitar: overdrive, speaker, and a short delay to one side so it sounds like two players.
    const cab = filter('lowpass', 3600, 0.9), gtOut = gain(0.22, null), gtBody = filter('highpass', 110, 0.7, gtOut), rhythm = node('WaveShaper', { curve: grit(7) }, filter('peaking', 1500, 0.8, cab, 4));
    cab.connect(gtBody);
    gtOut.connect(node('StereoPanner', { pan: -0.7 }, songGain)); { const d = node('Delay', { delayTime: 0.019 }, node('StereoPanner', { pan: 0.7 }, songGain)); gtOut.connect(d); }
    // Lead guitar: its own overdrive, so chords and tune do not growl at each other, and an echo.
    const ldOut = gain(0.25, songGain), lead = node('WaveShaper', { curve: grit(5) }, filter('peaking', 1100, 0.8, filter('lowpass', 3400, 0.8, ldOut), 4));
    const echo = node('Delay', { delayTime: 0.31 }, gain(0.3, songGain)), again = gain(0.3, echo);
    ldOut.connect(echo); echo.connect(again);
    const vib = node('Oscillator', { frequency: 5.4 }), vibrato = gain(13, null); vib.connect(vibrato); vib.start();

    let song = 0, sec = 0, step = 0, nextAt = 0, heat = 0, hotT = 0, lastLeg = false;
    // How much of the band plays: 0 menu, 1 free driving, 2 events, 3 Surge or the last stretch.
    function wanted() {
      if (G.state === 'menu') return 0;
      if (G.state !== 'event' && G.state !== 'countdown') return G.player && G.player.surging ? 2 : 1;
      const e = G.event || {}, left = e.timeLeft === undefined ? e.left : e.timeLeft;
      return (G.player && G.player.surging) || lastLeg || (left > 0 && left <= 20) ? 3 : 2;
    }
    function changeSong(n) {   // a short gap hides the change of key
      song = n % SONGS.length; sec = 0; step = 0; nextAt = ctx.currentTime + 0.25;
      songGain.gain.cancelScheduledValues(ctx.currentTime);
      songGain.gain.setTargetAtTime(0, ctx.currentTime, 0.04); songGain.gain.setValueAtTime(1, nextAt - 0.01);
    }
    function playStep(t) {
      const S = SONGS[song], P = S[S.form[sec]], bar = step >> 4, s = step % 16, six = 15 / S.bpm, ch = P.ch[bar], D = DRUMS[P.dr], I = heat, last = bar === 7;
      const hum = () => t + rand(0, 0.007), vel = (c, v) => (c === 'X' ? v : c === 'x' ? v * 0.74 : c === 'g' ? v * 0.3 : 0) * rand(0.9, 1.06), low = 40 + (ch.root + 8) % 12;
      // drums
      const fillBar = last && s >= 8 && I > 0, k = vel(D.k[s], 0.95), sn = vel(D.s[s], 0.8), h = vel(D.h[s], 0.3);
      if (k) hit('kick', t, k * (I ? 1 : 0.55));
      if (fillBar) { if (s % 2 === 0 || I > 1) hit(s < 12 ? 'snare' : 'tom', hum(), rand(0.4, 0.75) * (s % 2 ? 0.6 : 1), s < 12 ? 1 : 1.5 - (s - 12) * 0.17); }
      else if (sn) hit(I ? 'snare' : 'stick', hum(), sn * (I ? 1 : 0.4));
      if (h && !fillBar) { if (I > 2 && s % 4 === 0) hit('open', t, 0.28); else hit('hat', hum(), h * (I ? 1 : 0.5)); }
      if (I > 2 && s % 2 === 0) hit('shake', hum(), s % 8 === 4 ? 0.3 : 0.13);
      if (I > 0 && step === 0) hit('crash', t, 0.16 + 0.08 * I);
      if (I > 2 && step === 64) hit('crash', t, 0.3, 1.1);
      // bass and rhythm guitar: a shared riff, or patterns over the chord
      if (P.riff) {
        const r = P.riff[step];
        if (r) {
          note('bass', r[0] - 12, t, r[1] * six * 0.9, 0.8, bassBus);
          if (I > 0) for (const up of I > 1 ? [0, 7, 12] : [0, 12]) note(r[1] > 2 || I > 2 ? 'string' : 'mute', r[0] + up, hum(), r[1] * six * 0.92, I > 1 ? 0.26 : 0.09, rhythm);
        }
      } else {
        const b = P.ba[s], up = { 0: 0, 3: ch.notes[1], 5: 7, 6: 9, b: 10, 8: 12 }[last && s === 14 ? 'b' : b];
        if (b !== '-' && b !== '.') note('bass', low - 12 + up, t, held(P.ba, s) * six * 0.92, s % 4 ? 0.62 : 0.8, bassBus);
        const g = P.gt[s];
        if (I > 0 && (g === 'X' || g === 'x')) for (const n of [0, 7, 12]) note(g === 'x' ? 'mute' : 'string', low + n, t + n * 0.0009, held(P.gt, s) * six * 0.95, I > 1 ? 0.27 : 0.09, rhythm);
      }
      // organ and brass chords, voiced close to middle C so they hardly move
      const voiced = n => 57 + (ch.root + n + 3) % 12;
      if (P.org[s] === 'X') for (const n of ch.notes) note('organ', voiced(n), hum(), held(P.org, s) * six * (P.swing ? 0.6 : 0.9), 0.55, organ);
      if (P.br[s] === 'X' && (I > 2 || (I > 1 && bar % 2))) for (const n of ch.notes) note('brass', voiced(n), hum(), held(P.br, s) * six * 0.8, 0.8, brass);
      // tune
      const m = P.mel[step];
      if (m) {
        const len = m[1] * six * 0.96;
        if (P.lead === 'o') note('organ', m[0], t, len, I > 1 ? 1.5 : 1.15, organ);
        if (P.lead !== 'o' && I < 2) note('string', m[0], t, len, 0.75, clean);
        if (I > 1) note('string', m[0], t, len, P.lead === 'o' ? 0.12 : 0.55, lead);
        if (I > 2) note('brass', m[0] - 12, t, len, 0.75, brass);
      }
    }
    function playMusic(now) {
      if (queue.length || !(G.settings.music > 0)) return;   // instruments still being made, or nobody listening
      const w = wanted();
      if (w >= heat) { heat = w; hotT = now + 3; } else if (now > hotT) heat = w;   // hold a peak, so tapping Surge does not flicker the band
      if (nextAt < now) nextAt = now + 0.04;
      while (nextAt < now + 0.16) {
        const S = SONGS[song], six = 15 / S.bpm, q = step % 4;
        playStep(nextAt + (S.swing ? [0, 0.4, 0.66, 0.3][q] * six : 0));   // swing: the second eighth lands on the last triplet
        nextAt += six;
        if (++step === 128) { step = 0; if (++sec === SONGS[song].form.length) changeSong(song + 1); }
      }
    }
    const tone = i => { const l = SONGS[song].scale; return l[i % l.length] + 12 * (i / l.length | 0); };   // a note that fits whatever is playing

    // ---- events
    const lastHit = new WeakMap(), lastPass = new WeakMap(), lastHorn = new WeakMap();
    let scrapeT = 0, scrapePos = null, duck = 0, streak = 0, streakT = 0, riskT = 0, oldPlace = 0, hornT = 0, passT = 0, burble = 0, popT = 0, postM = 0;
    let gear = 1, blip = 0, load = 0, spool = 0, revs = 0, slow = 0, slowMix = 0, surging = false, wallSide = 0, assignT = 0, prev = ctx.currentTime;

    // v: strength 0 to 1. Every layer picks its own version, speed and delay, so no two hits match.
    function crash(pos, v, soft) {
      shot('thump', { pos, gain: 0.8 * v, rate: rand(0.9, 1.15) * (1.3 - 0.45 * v) });
      if (soft) { shot('panel', { pos, gain: 0.7 * v, rate: rand(0.8, 1.1) }); return; }
      shot('crunch', { pos, gain: 0.7 * v, rate: rand(0.75, 1.15) * (1.2 - 0.3 * v) });
      shot('panel', { pos, gain: 0.15 + 0.3 * v, rate: rand(0.85, 1.3) });
      if (v > 0.2) shot('clang', { pos, gain: 0.42 * v, rate: rand(0.7, 1.35), delay: rand(0, 0.02) });
      if (v > 0.45) shot('glass', { pos, gain: 0.32 * v, rate: rand(0.8, 1.2), delay: rand(0.02, 0.07) });
      if (v > 0.6) { shot('crunch', { pos, gain: 0.5 * v, rate: rand(0.55, 0.75), delay: rand(0.09, 0.16) }); shot('clang', { pos, gain: 0.3 * v, rate: rand(0.45, 0.65), delay: rand(0.06, 0.14) }); }
      const l = locate(pos).gain * v;
      if (l > 0.3) duck = Math.max(duck, l);
    }
    const chord = (inst, notes, t, dur, v) => { for (const n of notes) note(inst, n, t, dur, v, clear); };
    const on = {
      impact(e) {
        const now = ctx.currentTime, key = e.car || e, was = lastHit.get(key), v = clamp((e.speed || 0) / 32, 0, 1), pos = e.pos || (e.car && e.car.pos);
        if (v < 0.11) { scrapeT = now + 0.12; scrapePos = pos; return; }                      // leaning on a wall: a grind, not a string of bangs
        if (was && now - was.t < 0.14 && v < was.v * 1.4) return;
        lastHit.set(key, { t: now, v });
        if (e.kind === 'ground') shot('ground', { pos, gain: 0.8 * v + 0.1 });
        else if (e.kind === 'prop') shot('panel', { pos, gain: 0.3 });
        else crash(pos, 0.14 + 0.86 * Math.pow(v, 1.3));
      },
      wreck(e) {
        const pos = e.pos || (e.car && e.car.pos), mine = e.car === G.player;
        if (e.how === 'water') { shot('thump', { pos, gain: 0.45, rate: 0.7 }); return; }   // the water itself comes from `splash`
        crash(pos, mine ? 1 : 0.8);
        shot('glass', { pos, gain: 0.4, rate: rand(0.7, 0.9), delay: 0.03 });
        shot('scrape', { pos, gain: 0.35, rate: rand(0.7, 1), dur: rand(0.6, 1), delay: 0.08 });
        if (mine) { burble = 0; oldPlace = 0; }
      },
      splash(e) { shot('splash', { pos: e.pos, gain: 0.9 }); },
      // Gridlock's fireball. The slow motion that follows adds the long boom.
      blast(e) {
        const pos = e.pos;
        crash(pos, 1);
        shot('ignite', { pos, gain: 0.9, rate: 0.6 }); shot('crunch', { pos, gain: 0.7, rate: 0.5, delay: 0.05 }); shot('glass', { pos, gain: 0.5, rate: 0.7, delay: 0.12 });
        if (e.size > 1) { shot('boom', { pos, gain: 1, rate: 0.8 }); shot('ignite', { pos, gain: 0.8, rate: 0.4, delay: 0.1 }); }   // a tanker
      },
      // Yours: a tight anvil hit, then the slam with a brass stab on it. Never filtered, so it reads as a reward even in slow motion.
      scrap(e) {
        if (e.by !== G.player) return;
        shot('clang', { bus: clear, gain: 0.5, rate: 1.5 }); shot('panel', { bus: clear, gain: 0.7, rate: 1.4 }); shot('pop', { bus: clear, gain: 0.35, rate: 0.7 });
        shot('thump', { bus: clear, gain: 0.95, rate: 0.85, delay: 0.15 }); shot('crunch', { bus: clear, gain: 0.55, rate: 0.8, delay: 0.15 });
        const t = ctx.currentTime + 0.15, r = tone(0) - 12;
        chord('brass', [r, r + 7, r + 12, r + 19], t, 0.32, 0.17);
        duck = 1;
      },
      respawn(e) { if (e.car === G.player) { shot('rush', { bus: clear, gain: 0.2, rate: 1.3 }); chime('tick', tone(2), 0.12, 0.3); } },
      smash(e) {
        const i = e.item || {}, pos = i.x === undefined ? e.car && e.car.pos : i, mine = !e.car || e.car === G.player;
        if (e.kind === 'snitch') { shot('pop', { pos, gain: 0.55 }); shot('glass', { pos, gain: 0.4, rate: 1.2 }); shot('zap', { pos, gain: 0.4, delay: 0.03 }); shot('clatter', { pos, gain: 0.3, delay: 0.08, rate: 0.8 }); }
        else if (e.kind === 'board') { shot('splinter', { pos, gain: 0.8 }); shot('splinter', { pos, gain: 0.5, rate: 0.7, delay: 0.05 }); shot('thump', { pos, gain: 0.5, rate: 1.3 }); }
        else if (e.kind === 'gate') { shot('gate', { pos, gain: 0.7, rate: rand(0.9, 1.1) }); shot('thump', { pos, gain: 0.2, rate: 1.5 }); }
        else {
          const wood = i.kind === 'crate' || i.kind === 'table' || i.kind === 'bench', stone = i.kind === 'planter' || i.kind === 'bollard';
          shot(wood ? 'splinter' : 'clatter', { pos, gain: 0.34, rate: stone ? 0.6 : rand(0.85, 1.4) }); shot('panel', { pos, gain: 0.3, rate: rand(1, 1.5) });
        }
        if (e.first && mine) { chime('bell', tone(5), 0.1, 0.1); chime('bell', tone(7), 0.1, 0.2); }
      },
      // A soft marimba that climbs while the streak lasts. Held risks may report every frame, so they tick at a walking pace.
      risk(e) {
        const now = ctx.currentTime, quick = e.kind === 'shave' || e.kind === 'shunt';
        if (now < riskT) return;
        if (now - streakT > 2.2) streak = 0;
        riskT = now + (quick ? 0.09 : 0.42); streakT = now;
        const i = streak < 9 ? streak : 6 + (streak * 2) % 5;   // near the top it circles instead of squeaking
        streak++;
        chime('tick', tone(i) + (e.kind === 'shunt' ? 0 : 12), quick ? 0.3 : 0.16, 0);   // an octave above the engine's busiest range
        if (e.kind === 'shave') chime('tick', tone(i + 2) + 12, 0.22, 0.07);
      },
      surge(e) {
        const mine = e.car === G.player, pos = mine ? null : e.car && e.car.pos;
        if (mine) surging = !!e.on;
        if (e.on) { shot('ignite', { pos, gain: mine ? 0.75 : 0.35, rate: rand(0.95, 1.05) }); if (mine) shot('crackle', { gain: 0.4, delay: 0.03 }); }
        else if (mine) { shot('tail', { gain: 0.4 }); burble = 1; }
      },
      secondwind(e) { const up = Math.min(4, (e.count || 1) - 1); [0, 2, 3, 5, 7].forEach((n, i) => chime('bell', tone(n + up), 0.17, i * 0.07)); shot('rush', { bus: clear, gain: 0.22, rate: 1.5 }); },
      land(e) {
        const v = clamp((e.air || 0) / 1.6, 0.15, 1), pos = e.car === G.player ? null : e.car && e.car.pos;
        shot('ground', { pos, gain: 0.35 + 0.5 * v, rate: 1.15 - 0.35 * v });
        if (v > 0.4) { shot('panel', { pos, gain: 0.35 * v, rate: 0.7 }); shot('clatter', { pos, gain: 0.12 * v, rate: 0.7, delay: 0.05 }); }
      },
      countdown(e) {
        if (e.n > 0) { chime('bell', tone(0), 0.3, 0); chime('tick', tone(0) - 12, 0.3, 0); return; }
        for (const n of [0, 2, 3, 5]) chime('bell', tone(n), 0.24, 0);
        shot('crash', { bus: clear, gain: 0.25 });
      },
      checkpoint(e) {
        if (e.car !== G.player) return;
        chime('bell', tone(3), 0.24, 0); chime('bell', tone(5), 0.26, 0.09); shot('crash', { bus: clear, gain: 0.12, rate: 1.2 });
        lastLeg = e.left === 1;
      },
      lap(e) {
        if (e.left < 1) return; chime('bell', tone(3), 0.22, 0); if (e.best) chime('bell', tone(7), 0.2, 0.1);
        if (e.left === 1) { for (const [i, n] of [0, 3, 5].entries()) chime('bell', tone(n), 0.24, 0.12 + i * 0.09); lastLeg = true; }
      },
      cash(e) {   // spending rings the till; the scrap itself is loud enough
        if (/car|part|style|sale/.test(e.why)) { chime('tick', 88, 0.2, 0); chime('bell', 91, 0.16, 0.07); }
        else if (e.why === 'taken') chime('tick', 52, 0.2, 0.25);
      },
      // A driver who has seen you coming and is not happy about it.
      horn(e) {
        const c = e.car, now = ctx.currentTime; if (!c || now < hornT || now - (lastHorn.get(c) || -9) < 4) return; lastHorn.set(c, now); hornT = now + 0.35;
        shot(heavy(c) ? 'airhorn' : 'horn', { pos: c.pos, gain: 0.3, rate: rand(0.9, 1.12) });
      },
      place(e) {
        if (oldPlace && e.place !== oldPlace) { const up = e.place < oldPlace; chime('tick', tone(up ? 2 : 3), 0.2, 0); chime('tick', tone(up ? 4 : 1), 0.2, 0.09); }
        oldPlace = e.place;
      },
      state(e) {
        const s = e.state || G.state;
        if (s !== on.last) {
          if (s === 'countdown') { changeSong(on.events++ % 2 ? 0 : 1); lastLeg = false; oldPlace = 0; streak = 0; }
          if (s === 'results') lastLeg = false;
          on.last = s;
        }
        fade();
      },
      results(e) {
        const r = (e && e.medal !== undefined ? e : G.event && G.event.result) || {}, m = { gold: 3, silver: 2, bronze: 1, 1: 3, 2: 2, 3: 1 }[r.medal] || 0, t = ctx.currentTime + 0.12, k = tone(0) - 12;
        const play = (list, inst, v) => { for (const [at, dur, ...n] of list) chord(inst, n.map(x => k + x), t + at, dur, v); };
        if (m === 3) { play([[0, 0.14, 0, 4, 7], [0.18, 0.14, 0, 4, 7], [0.36, 0.3, 5, 9, 12], [0.72, 0.3, 7, 11, 14], [1.08, 1.3, 7, 12, 16, 19]], 'brass', 0.2); shot('crash', { bus: clear, gain: 0.3, delay: 1.2 }); [0, 2, 4, 5, 7].forEach((n, i) => chime('bell', tone(n + 2), 0.13, 1.25 + i * 0.09)); }
        else if (m === 2) { play([[0, 0.16, 0, 4, 7], [0.24, 0.3, 5, 9, 12], [0.6, 1.1, 4, 7, 12, 16]], 'brass', 0.19); shot('crash', { bus: clear, gain: 0.2, delay: 0.72 }); }
        else if (m === 1) play([[0, 0.24, 0, 4, 7], [0.32, 0.9, 2, 7, 11]], 'brass', 0.18);
        else play([[0, 0.28, 3, 7], [0.32, 0.28, 2, 6], [0.64, 0.9, 0, 3]], 'organ', 0.14);
      },
      ui(e) {
        if (e.kind === 'move') chime('tick', 76, 0.12, 0);
        else if (e.kind === 'back') { chime('tick', 71, 0.15, 0); chime('tick', 64, 0.15, 0.06); }
        else { chime('tick', 76, 0.17, 0); chime('tick', 83, 0.19, 0.06); }
      },
      events: 0,
    };

    // ---- levels
    function apply() {
      const s = G.settings, now = ctx.currentTime;
      for (const [p, v] of [[master.gain, s.master], [sfx.gain, s.sfx], [musicVol.gain, s.music]]) p.setTargetAtTime(clamp(+v || 0, 0, 1), now, 0.03);
      room.normalize = true;
    }
    function fade() {   // called on `state` too, because a paused game may stop calling update()
      const live = !G.paused && G.state !== 'menu';
      to(world.gain, live ? (G.state === 'results' ? 0.35 : 1) : 0, G.paused ? 0.05 : 0.15);
      to(music.gain, (0.5 + 0.06 * heat) * (G.paused ? 0.06 : lerp(1 - 0.35 * duck, 0.22, slowMix)), 0.06);
    }

    // ---- every frame
    function drive(p, dt, now) {   // the player's car
      if (p.spec && ENGINES[p.spec.shape] && p.spec.shape !== eng.shapeId) fit(p.spec.shape);
      const E = eng.spec, v = Math.abs(p.speed || 0), dead = p.wrecked, thr = dead ? 0 : p.surging ? 1 : p.throttle || 0, k = clamp(v / 80, 0, 1.15);
      // The physics hold about 0.4 rpm at a standstill, where a real engine idles; on the grid the throttle revs it.
      const want = Math.max((p.rpm || 0) * lerp(0.1, 1, smooth(0, 14, v)), G.state === 'countdown' ? thr * 0.75 : 0);
      if (p.gear !== gear) {
        const up = p.gear > gear, c = eng.cut.gain; gear = p.gear;
        if (up && thr > 0.3) { c.setTargetAtTime(0.22, now, 0.012); c.setTargetAtTime(1, now + 0.085, 0.03); shot('shift', { gain: 0.16 }); shot('crackle', { gain: 0.1 + 0.12 * thr, delay: 0.07, rate: rand(0.8, 1.1) }); if (E.whine === 'turbo') shot('valve', { gain: 0.07 * spool, rate: 1.3 }); }
        else if (!up && v > 8) { blip = 0.16; shot('shift', { gain: 0.1, rate: 0.85 }); }
      }
      if (thr < 0.12 && load > 0.55 && revs > 0.4) { burble = 1; if (E.whine === 'turbo') shot('valve', { gain: 0.16 * spool }); }
      blip *= Math.exp(-7 * dt); burble *= Math.exp(-1.5 * dt);
      load += (thr - load) * ease(thr > load ? 16 : 11, dt); revs += (want - revs) * ease(26, dt);
      spool += (load * revs - spool) * ease(load > spool ? 2.4 : 5, dt);
      if (burble > 0.12 && thr < 0.2 && revs > 0.25 && now > popT) { popT = now + rand(0.04, 0.17) / (0.5 + burble); shot('crackle', { gain: rand(0.08, 0.34) * burble, rate: rand(0.65, 1.2) * (E.fire.length > 6 ? 0.8 : 1), pan: rand(-0.15, 0.15) }); }
      const r = clamp(revs + blip, 0, 1.1), rpm = lerp(E.idle, E.red, Math.pow(r, 0.7)) * pitch * (dead ? 0.5 : 1), f = rpm / 120;
      to(eng.off.frequency, f, 0.014); to(eng.on.frequency, f, 0.014);
      to(eng.offG.gain, 0.75 * (1 - load) + 0.12, 0.025); to(eng.onG.gain, 0.2 + 0.8 * load, 0.025);
      to(eng.drive.gain, (0.2 + 0.36 * load) * E.drive * 0.42, 0.03);
      to(eng.puff.gain, 0.12 + 0.5 * load, 0.04); to(eng.breath.gain, 0.03 + 0.1 * load * r, 0.04);
      to(eng.top.frequency, E.top * (0.2 + 0.32 * r + 0.48 * load), 0.03);
      to(eng.level.gain, (dead ? 0 : 1) * E.vol * (0.2 + 0.13 * load + 0.07 * r + 0.12 * (1 - smooth(0, 14, v)) * (1 - load)) * (1 - 0.6 * duck), dead ? 0.12 : 0.03);
      const gears = E.whine === 'gear';
      to(eng.whine.frequency, (gears ? rpm / 60 * 11 : 1900 + 5600 * spool) * (gears ? 1 : pitch), 0.03);
      to(eng.whineG.gain, dead ? 0 : gears ? 0.012 * r * (0.35 + 0.65 * load) : 0.016 * spool * spool, 0.05);
      // road and air
      const grip = p.grounded === false ? 0 : 1, slide = grip * Math.max(p.sliding ? 0.45 : 0, smooth(4, 16, Math.abs(p.slip || 0))) * smooth(5, 20, v), stop = grip * (p.brake || 0) * smooth(4, 30, v), calm = 1 - 0.5 * duck;
      to(air.road.g.gain, grip * 0.3 * Math.pow(k, 0.8) * calm, 0.05); to(air.road.f.frequency, 90 + 190 * k, 0.08);
      to(air.wind.g.gain, 0.27 * k * k * calm, 0.08); to(air.wind.f.frequency, (380 + 700 * k) * pitch, 0.08);
      to(air.wet.g.gain, grip * 0.1 * k * calm, 0.06);
      to(loops.skid.g.gain, dead ? 0 : 0.6 * slide + 0.16 * stop, 0.05); to(loops.skid.s.playbackRate, (0.72 + 0.28 * k + 0.12 * slide) * pitch, 0.06);
      to(loops.brake.g.gain, dead ? 0 : 0.045 * stop, 0.04); to(loops.brake.s.playbackRate, (0.4 + 0.5 * k) * pitch, 0.06);
      // surge
      const s = surging && !dead ? 1 : 0;
      to(loops.roar.g.gain, 0.3 * s * calm, s ? 0.06 : 0.14); to(loops.rise.g.gain, 0.085 * s * calm, s ? 0.35 : 0.1);
      to(loops.roar.s.playbackRate, (0.85 + 0.35 * k) * pitch, 0.1); to(loops.rise.s.playbackRate, pitch, 0.1);
      walls(p, v, k, dt);
    }
    // Close walls hiss on their own side, with a post flicking past every couple of car lengths.
    function walls(p, v, k, dt) {
      let c = 0;
      if (typeof World !== 'undefined' && World.sdf && v > 20) {
        const rx = -Math.cos(p.yaw) * 2, rz = Math.sin(p.yaw) * 2, a = World.sdf(p.pos.x + rx, p.pos.z + rz), b = World.sdf(p.pos.x - rx, p.pos.z - rz);
        c = smooth(-7, -0.5, Math.max(a, b)) * smooth(20, 60, v); wallSide += ((a > b ? 1 : -1) * 0.75 - wallSide) * ease(10, dt);
        postM += v * dt;
        if (postM > 23) { postM = rand(-3, 3); if (c > 0.15) shot('whoosh', { gain: 0.24 * c, rate: 1.6 + k, pan: wallSide }); }
      }
      to(air.wall.g.gain, 0.12 * c, 0.04); if (c) to(air.wall.pan.pan, wallSide, 0.05);
    }
    function rank(list) {
      const p = G.player;
      for (const c of list) {
        if (c === p || c.wrecked || !c.pos) continue;
        const d = Math.hypot(c.pos.x - p.pos.x, c.pos.z - p.pos.z) * (c.kind === 'rival' ? 0.6 : 1);   // rivals matter more than a passing van
        if (d > 90) continue;
        for (let i = 0; i < 5; i++) if (!near[i] || d < nearD[i]) { for (let j = 4; j > i; j--) { near[j] = near[j - 1]; nearD[j] = nearD[j - 1]; } near[i] = c; nearD[i] = d; break; }
      }
    }
    function others(p, now) {
      if (now > assignT) {
        assignT = now + 0.12; near.fill(null); rank(G.cars); rank(G.traffic);
        for (const v of voices) if (v.car && !near.includes(v.car)) { v.car = null; v.free = now + 0.12; to(v.g.gain, 0, 0.03); }
        for (const c of near) {
          if (!c || voices.some(v => v.car === c)) continue;
          const v = voices.find(x => !x.car && now >= x.free);   // a voice fades out before it changes car
          if (!v) break;
          v.car = c; v.id = voiceOf(c); v.o.setPeriodicWave(wave(v.id, 1)); v.o.frequency.aim = undefined;
        }
      }
      for (const v of voices) if (v.car) {
        const c = v.car, at = locate(c.pos), E = ENGINES[v.id], racer = c.kind === 'rival', s = Math.abs(c.speed || 0), r = clamp(racer && c.rpm ? c.rpm : 0.15 + (s % 12) / 12 * 0.3 + s / 60, 0, 1);
        to(v.o.frequency, lerp(E.idle, E.red, Math.pow(r, 0.7)) / 120 * doppler(p, c) * pitch, 0.03);
        to(v.g.gain, at.gain * (racer ? 0.09 + (c.surging ? 0.04 : 0) : v.id === 'diesel' ? 0.1 : 0.055), 0.05);
        to(v.pan.pan, at.pan, 0.05);
        to(v.f.frequency, clamp((racer ? 3600 : 1700) * (c.surging ? 1.5 : 1) / (1 + at.dist / 28), 250, 6000), 0.06);
      }
    }
    function doppler(p, c) {
      if (!p.vel || !c.vel) return 1;
      const dx = c.pos.x - p.pos.x, dz = c.pos.z - p.pos.z, d = Math.hypot(dx, dz);
      return d < 0.5 ? 1 : clamp(1 + ((p.vel.x - c.vel.x) * dx + (p.vel.z - c.vel.z) * dz) / d / 320, 0.7, 1.45);
    }
    function passing(p, list, now) {
      if (!p.vel) return;
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      for (const c of list) {
        if (c === p || !c.vel || !c.pos) continue;
        const dx = c.pos.x - p.pos.x, dz = c.pos.z - p.pos.z, along = dx * fx + dz * fz, side = dz * fx - dx * fz;
        if (Math.abs(along) > 120 || Math.abs(side) > 7) continue;
        const rel = (p.vel.x - c.vel.x) * fx + (p.vel.z - c.vel.z) * fz, eta = along / rel;
        // The whoosh peaks 0.2 s in, falling in pitch as it does, so it starts that long before the cars are level.
        if (Math.abs(rel) > 13 && eta > 0 && eta < 0.2 && now > passT && !(now - lastPass.get(c) < 1)) {
          lastPass.set(c, now); passT = now + 0.11;
          const k = clamp(Math.abs(rel) / 90, 0, 1), big = heavy(c);
          shot('whoosh', { gain: (0.16 + 0.46 * k) * (big ? 1.3 : 1) * (1 - Math.abs(side) / 10), rate: (0.75 + 0.6 * k) * (big ? 0.7 : 1), pan: clamp(side / 4, -0.85, 0.85) });
        }
        // Head-on, close and closing: most drivers lean on the horn once.
        if (c.kind === 'traffic' && !c.wrecked && along > 0 && Math.abs(side) < 4.5 && rel > 18 && eta < 1.1 && now > hornT && Math.cos(c.yaw - p.yaw) < -0.5 && !(now - lastHorn.get(c) < 6)) {
          lastHorn.set(c, now); hornT = now + 0.45;
          if (Math.random() < 0.8) {
            const s = shot(heavy(c) ? 'airhorn' : 'horn', { gain: 0.23, pan: clamp(side / 6, -0.6, 0.6), rate: rand(0.9, 1.12) * (1 + rel / 320) });
            if (s) s.playbackRate.setTargetAtTime(s.playbackRate.value * (1 - rel / 320) / (1 + rel / 320), now + Math.max(0, eta - 0.05), 0.06);
          }
        }
      }
    }
    function slowMotion(p, dt) {
      const is = G.timeScale < 0.6 && !G.paused, deep = G.timeScale < 0.32;
      if (is && !slow) shot('boom', { bus: clear, gain: deep ? 0.95 : 0.5, rate: deep ? 1 : 1.5 });
      if (!is && slow > 0.25 && !G.paused) shot('rush', { bus: clear, gain: 0.6 });   // the world comes back in on this
      slow = is ? slow + dt : 0;
      slowMix += ((is ? (deep ? 1 : 0.7) : 0) - slowMix) * ease(is ? 11 : 4.5, dt);
      if (!is && slowMix < 0.004) slowMix = 0;
      pitch = 1 - 0.5 * slowMix;
      to(worldLP.frequency, 20000 * Math.pow(0.02, slowMix), 0.03); to(musicLP.frequency, 18000 * Math.pow(0.03, slowMix), 0.03);
    }
    function update() {
      const now = ctx.currentTime, dt = clamp(now - prev, 0, 0.1), p = G.player;   // the audio clock, because game time slows down
      prev = now;
      if (queue.length) { const t0 = performance.now(); while (queue.length && performance.now() - t0 < 5) { const k = queue.shift(); if (!bufs[k]) bake(k); } }
      duck *= Math.exp(-3.2 * dt); if (duck < 0.01) duck = 0;
      slowMotion(p, dt); fade();
      if (!G.paused) playMusic(now);
      if (G.paused || G.state === 'menu') return;
      if (p && p.pos) { surging = !!p.surging; drive(p, dt, now); others(p, now); passing(p, G.traffic, now); passing(p, G.cars, now); }
      // One grinding loop, for whoever is sliding on bare metal nearest to you.
      let g = now < scrapeT ? 0.16 * locate(scrapePos).gain : 0, sp = p ? Math.abs(p.speed || 0) : 0;
      for (const c of G.cars) if (c.wrecked && c.pos) { const s = c.vel ? Math.hypot(c.vel.x, c.vel.z) : Math.abs(c.speed || 0), q = 0.34 * smooth(1.5, 26, s) * locate(c.pos).gain * (c.grounded === false ? 0.15 : 1); if (q > g) { g = q; sp = s; } }
      to(loops.scrape.g.gain, g, 0.05); to(loops.scrape.s.playbackRate, (0.6 + 0.5 * clamp(sp / 50, 0, 1)) * pitch, 0.08);
    }

    // From here every added node belongs to a one-shot.
    count.fixed = count.nodes;
    apply(); on.last = G.state;
    return {
      ctx, update, apply, count,
      fire(name, data) { on[name](data || {}); },
      ready: () => !queue.length,
      warm() { while (queue.length) { const k = queue.shift(); if (!bufs[k]) bake(k); } },   // finish the buffers now, for offline renders
      heat: () => heat, song: n => { changeSong(n); }, section: n => { sec = n; step = 0; }, buf,
      buses: { drums, bass: bassBus, organ, brass, clean, guitar: gtOut, lead: ldOut },
    };
  }

  // ==== the live instance =========================================================================================
  let live = null;
  const awake = () => live && live.ctx.state === 'running';
  function init() {
    if (live) { if (!document.hidden) live.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    live = make(new AC({ latencyHint: 'interactive' }));
    live.ctx.resume();
    document.addEventListener('visibilitychange', () => { if (document.hidden) live.ctx.suspend(); else live.ctx.resume(); });   // engines would drone on in a hidden tab
  }
  for (const n of ['impact', 'wreck', 'scrap', 'respawn', 'smash', 'risk', 'surge', 'secondwind', 'land', 'splash', 'blast', 'countdown', 'checkpoint', 'place', 'lap', 'cash', 'horn', 'state', 'results', 'ui']) bus.on(n, d => { if (awake()) live.fire(n, d); });

  return {
    init, make,
    update() { if (awake()) live.update(); },
    apply() { if (live) live.apply(); },
    stats: () => (live ? { ...live.count } : null),
  };
})();
