'use strict';
// Crash replays. The last eight seconds of nearby cars are always being recorded; a big moment keeps its clip.
// Playback swaps recorded stand-ins into G.cars and G.traffic and sends the same impacts over the bus, so crumpling, sparks
// and sound are made again by the code that made them the first time. The game itself is untouched and picks up where it was.

const Replay = (() => {
  const RATE = 30, KEEP = 8 * RATE, SLOTS = 18, N = 9, KEY = 'hard-shoulder-clips', MAX = 6;
  const R = { clip: null, last: null, on: false, t: 0, len: 0, paused: false, orbit: 0, zoom: 1 };
  const buf = new Float32Array(KEEP * SLOTS * N), ids = new Int32Array(KEEP * SLOTS), times = new Float64Array(KEEP), who = new Map(); let events = [], n = 0, next = 0, due = null;

  R.clear = () => { n = 0; next = 0; events = []; who.clear(); due = null; };
  const flags = c => (c.loose ? 1 : 0) | (c.wrecked ? 2 : 0) | (c.surging ? 4 : 0) | (c.brake > 0.05 ? 8 : 0) | (c.sliding ? 16 : 0) | (c.slideDir > 0 ? 32 : 0);
  // Called after every batch of simulation steps.
  R.sample = () => {
    if (R.on || !/free|event|results/.test(G.state) || G.time < next) return; next = G.time + 1 / RATE; const p = G.player, f = n % KEEP; times[f] = G.time; let k = 0;
    const put = c => { if (k >= SLOTS || Math.abs(c.pos.x - p.pos.x) > 130 || Math.abs(c.pos.z - p.pos.z) > 130) return; const o = (f * SLOTS + k) * N; ids[f * SLOTS + k++] = c.id; if (!who.has(c.id)) who.set(c.id, { id: c.id, kind: c.kind, spec: c.specId, name: c.name, look: c.look || c.paint }); buf[o] = c.pos.x; buf[o + 1] = c.pos.y; buf[o + 2] = c.pos.z; buf[o + 3] = c.quat.x; buf[o + 4] = c.quat.y; buf[o + 5] = c.quat.z; buf[o + 6] = c.quat.w; buf[o + 7] = c.spin % (TAU * 8); buf[o + 8] = flags(c); };
    for (const c of G.cars) put(c); for (const c of G.traffic) if (c.loose) put(c); for (const c of G.traffic) if (!c.loose) put(c);
    while (k < SLOTS) ids[f * SLOTS + k++] = 0; n++;
    while (events.length && events[0].t < G.time - 9) events.shift();
    if (due && G.time > due.end) { keep(due); due = null; }
  };
  const note = (name, make) => bus.on(name, e => { if (!R.on && G.state !== 'menu') events.push(Object.assign({ n: name, t: G.time }, make(e))); });
  const at3 = v => [v.x, v.y, v.z].map(a => +a.toFixed(2));
  note('impact', e => ({ a: e.car.id, b: e.other ? e.other.id : 0, k: e.kind, p: at3(e.pos), d: at3(e.dir), s: +e.speed.toFixed(1) }));
  note('wreck', e => ({ a: e.car.id, h: e.how, s: +(e.car.wreckSpeed || 20).toFixed(1) })); note('blast', e => ({ a: e.car.id, p: at3(e.pos), z: e.size || 1 }));
  bus.on('clear', () => { if (!R.on) R.clear(); });
  // Worth keeping: your own wreck, a scrap by you, an explosion near you. A bigger moment just after stretches the clip.
  const moment = (c, title) => { if (R.on || G.state === 'menu') return; if (due) due.end = Math.min(due.start + 7.6, G.time + 2.6); else due = { start: G.time - 2.6, end: G.time + 2.8, focus: c.id, title }; };
  bus.on('wreck', e => { if (e.car === G.player) moment(e.car, 'Your wreck'); }); bus.on('scrap', e => { if (e.by === G.player) moment(e.victim, `${e.victim.name}: ${e.label.toLowerCase()}`); });

  bus.on('respawn', e => { if (!R.on && due && e.car.id === due.focus) due.end = Math.min(due.end, G.time - 0.02); });   // it ends where the wreck does, not back on the road
  const b64 = a => { const u = new Uint8Array(a.buffer); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); };
  const un64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Int16Array(u.buffer); };
  // Whole numbers to the centimetre around one origin: a clip takes about 100 KB.
  function keep(m) {
    const fr = []; for (let i = Math.max(0, n - KEEP); i < n; i++) { const f = i % KEEP; if (times[f] >= m.start && times[f] <= m.end) fr.push(f); } if (fr.length < 20) return;
    const o = fr[0] * SLOTS * N, org = [Math.round(buf[o]), Math.round(buf[o + 1]), Math.round(buf[o + 2])], pose = new Int16Array(fr.length * SLOTS * N), slot = [], used = new Map();
    fr.forEach((f, i) => { for (let k = 0; k < SLOTS; k++) { const id = ids[f * SLOTS + k]; if (id && !used.has(id)) used.set(id, used.size + 1); slot.push(id ? used.get(id) : 0); const a = (f * SLOTS + k) * N, b = (i * SLOTS + k) * N; for (let q = 0; q < 3; q++) pose[b + q] = clamp(Math.round((buf[a + q] - org[q]) * 100), -32000, 32000); for (let q = 3; q < 7; q++) pose[b + q] = Math.round(buf[a + q] * 32000); pose[b + 7] = Math.round(buf[a + 7] * 600); pose[b + 8] = buf[a + 8]; } });
    const t0 = times[fr[0]], ids2 = id => used.get(id) || 0;
    R.last = R.clip = { v: 1, title: m.title, when: Date.now(), circuit: G.event && G.event.circuit ? G.event.circuit.id : null, org, step: (times[fr[fr.length - 1]] - t0) / (fr.length - 1), frames: fr.length, focus: ids2(m.focus), hit: m.start + 2.6 - t0,
      cars: [...used].map(([id, i]) => Object.assign({}, who.get(id), { id: i })), slot, pose, events: events.filter(e => e.t >= t0 && e.t <= m.end).map(e => Object.assign({}, e, { t: +(e.t - t0).toFixed(3), a: ids2(e.a), b: ids2(e.b) })).filter(e => e.a) };
    bus.emit('clip', { title: m.title });
  }

  // ---- keeping clips -----------------------------------------------------------------------------------------
  const read = () => { try { const l = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(l) ? l.filter(c => c && c.v === 1 && c.frames > 1) : []; } catch (e) { return []; } };
  const write = l => { try { localStorage.setItem(KEY, JSON.stringify(l)); return true; } catch (e) { return false; } };
  R.list = () => read().map((c, i) => ({ i, title: c.title, when: c.when, seconds: +(c.frames * c.step).toFixed(1), circuit: c.circuit }));
  R.saved = c => read().some(o => o.when === (c || R.clip || {}).when);
  // Six at most, oldest out first. False when the browser has no room or keeps nothing.
  R.save = () => { const c = R.clip; if (!c || R.saved(c)) return !!c; const l = read(); while (l.length >= MAX) l.shift(); l.push(Object.assign({}, c, { pose: b64(c.pose), slot: b64(Int16Array.from(c.slot)) })); while (l.length && !write(l)) l.shift(); return R.saved(c); };
  R.remove = i => { const l = read(); l.splice(i, 1); write(l); };

  // ---- playback ----------------------------------------------------------------------------------------------
  let back = null, cast = [], done = 0;
  R.play = i => {
    if (R.on) return false; let c = R.last; if (i !== undefined) { const s = read()[i]; if (!s) return false; try { c = Object.assign({}, s, { pose: un64(s.pose), slot: [...un64(s.slot)] }); } catch (e) { return false; } }
    if (!c || !c.cars.every(k => CARS[k.spec] || TRAFFIC[k.spec])) return false;
    R.clip = c; back = { cars: G.cars, traffic: G.traffic, player: G.player, time: G.time, scale: G.timeScale, circuit: G.event && World.circuit.loop ? G.event.circuit.id : null, event: G.event, state: G.state };
    R.on = true; bus.emit('clear'); G.event = null; stage(c.circuit, back.circuit); rewind(); bus.emit('replay', { on: true }); return true;
  };
  const stage = (want, now) => { if (want === now) return; const k = CIRCUITS.find(o => o.id === want); if (k) World.close(k.nodes); else World.open(); bus.emit('circuit', { on: !!k, id: want }); };
  function rewind() {
    const c = R.clip; for (const o of cast) if (o.model) bus.emit('gone', { car: o }); bus.emit('clear'); R.t = 0; done = 0; R.len = (c.frames - 1) * c.step; R.paused = false;
    cast = c.cars.map(k => { const o = Physics.make(k.spec, k.kind, { name: k.name }); if (typeof k.look === 'object') o.look = k.look; else o.paint = k.look; o.on = false; return o; });
    G.player = cast.find(o => o.kind === 'player') || cast[0]; pose(0);
  }
  R.rewind = rewind;
  R.stop = () => {
    if (!R.on) return; bus.emit('clear'); const c = R.clip; stage(back.circuit, c.circuit); G.cars = back.cars; G.traffic = back.traffic; G.player = back.player; G.time = back.time; G.timeScale = back.scale; G.event = back.event; cast = []; R.on = false; bus.emit('replay', { on: false });
  };
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  function pose(dt) {
    const c = R.clip, f = Math.min(c.frames - 1.001, R.t / c.step), i = f | 0, u = f - i, P = c.pose, S = c.slot, cars = G.cars = [], traffic = G.traffic = [];
    for (let k = 0; k < SLOTS; k++) {
      const id = S[i * SLOTS + k]; if (!id) continue; const o = cast[id - 1]; o.seenAt = i; const a = (i * SLOTS + k) * N; let b = a; for (let q = 0; q < SLOTS; q++) if (S[(i + 1) * SLOTS + q] === id) { b = ((i + 1) * SLOTS + q) * N; break; }
      const x = c.org[0] + lerp(P[a], P[b], u) / 100, y = c.org[1] + lerp(P[a + 1], P[b + 1], u) / 100, z = c.org[2] + lerp(P[a + 2], P[b + 2], u) / 100;
      const d = c.step, jump = Math.hypot(P[b] - P[a], P[b + 2] - P[a + 2]) > 1200; o.vel.set((P[b] - P[a]) / 100 / d, (P[b + 1] - P[a + 1]) / 100 / d, (P[b + 2] - P[a + 2]) / 100 / d); if (jump) o.vel.set(0, 0, 0);
      o.pos.set(x, y, z); qa.set(P[a + 3], P[a + 4], P[a + 5], P[a + 6]).normalize(); qb.set(P[b + 3], P[b + 4], P[b + 5], P[b + 6]).normalize(); o.quat.slerpQuaternions(qa, qb, u); o.prevPos.copy(o.pos); o.prevQuat.copy(o.quat); o.yaw = Math.atan2(2 * (o.quat.x * o.quat.z + o.quat.w * o.quat.y), 1 - 2 * (o.quat.x * o.quat.x + o.quat.y * o.quat.y));
      o.spin = P[a + 7] / 600; o.speed = o.vel.length(); const w = P[a + 8], was = o.wrecked; o.loose = !!(w & 1); o.wrecked = !!(w & 2); o.surging = !!(w & 4); o.brake = w & 8 ? 1 : 0; o.sliding = !!(w & 16); o.slideDir = w & 32 ? 1 : -1; o.grounded = y - World.h(x, z) < 0.4; o.throttle = 1;
      if (was && !o.wrecked) bus.emit('respawn', { car: o }); (o.kind === 'traffic' ? traffic : cars).push(o);
    }
    for (const o of cast) if (o.model && o.seenAt !== i) bus.emit('gone', { car: o });   // out of the recorded area: take its body away
  }
  // Real seconds in, played seconds out. Slows down around the moment itself.
  R.step = rdt => {
    if (R.paused) return 0; const c = R.clip, off = R.t - c.hit, rate = off < -0.35 ? 0.9 : off < 0.9 ? 0.22 : 0.6, dt = Math.min(rdt * rate, R.len - R.t); G.timeScale = rate;
    if (dt <= 0) { R.paused = true; bus.emit('replay', { on: true, end: true }); return 0; }
    R.t += dt; G.time += dt; pose(dt);
    for (; done < c.events.length && c.events[done].t <= R.t; done++) {
      const e = c.events[done], car = cast[e.a - 1], v = a => new THREE.Vector3(a[0], a[1], a[2]); if (!car) continue;
      if (e.n === 'impact') bus.emit('impact', { car, other: cast[e.b - 1] || null, kind: e.k, pos: v(e.p), dir: v(e.d), speed: e.s }); else if (e.n === 'blast') bus.emit('blast', { car, pos: v(e.p), size: e.z });
      else { car.wreckSpeed = e.s; bus.emit('wreck', { car, by: null, how: e.h, pos: car.pos }); }
    }
    return dt;
  };
  R.subject = () => cast[R.clip.focus - 1] || G.player;
  R.focus = way => { const l = cast.filter(o => o.kind !== 'traffic'), i = l.indexOf(R.subject()); R.clip.focus = cast.indexOf(l[(i + way + l.length) % l.length]) + 1; };
  return R;
})();
